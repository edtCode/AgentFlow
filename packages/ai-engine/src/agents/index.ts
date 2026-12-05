import { z } from 'zod';
import { db, transaction, type Tx } from '../../../database/src/index.js';
import { ExecutionError } from '../../../shared/src/errors.js';
import { boundedJson, type Json } from '../../../shared/src/schemas.js';
import { approvalDigest } from '../../../workflow-engine/src/approvals.js';
import { lockOwnedExecution } from '../../../workflow-engine/src/context/ownership.js';
import type {
  ApprovalRequest,
  ExecutionContext,
  NodeExecutor,
  NodeResult,
  Registry,
} from '../../../workflow-engine/src/registry/index.js';
import { fingerprint } from '../../../workflow-engine/src/retry/index.js';
import { event } from '../../../workflow-engine/src/scheduler/index.js';
import { generate, llmConfig } from '../llm/index.js';
import { parseStructured, structuredSchema } from '../llm/schema.js';
import { type Tools, toolBinding } from './tools.js';

const maxApproval = z
  .number()
  .int()
  .min(1000)
  .max(86_400_000)
  .default(3_600_000);
const approvalConfig = z.strictObject({
  label: z.string().trim().min(1).max(300),
  expiresInMs: maxApproval,
});
const decision = z.strictObject({
  kind: z.enum(['tool', 'final']),
  tool: z.string().max(40),
  payload: z.string().max(8192),
});
const entrySchema = z.strictObject({
  decision,
  result: z.unknown().optional(),
  completed: z.boolean().default(false),
  dispatched: z.boolean().optional(),
});
const agentConfig = z
  .strictObject({
    llm: llmConfig,
    tools: z
      .array(toolBinding)
      .max(12)
      .refine(
        (tools) => new Set(tools.map((t) => t.name)).size === tools.length,
      ),
    iterations: z.number().int().min(1).max(12).default(6),
    toolCalls: z.number().int().min(0).max(10).default(4),
    tokens: z.number().int().min(1000).max(1000000).default(40000),
    costMicros: z.number().int().min(0).max(1_000_000_000).default(0),
    activeMs: z.number().int().min(100).max(240000).default(90000),
    approvalExpiresInMs: maxApproval,
    mockDecisions: z.array(decision).max(12).optional(),
  })
  .superRefine((c, ctx) => {
    if (c.mockDecisions && c.llm.provider !== 'mock')
      ctx.addIssue({
        code: 'custom',
        message: 'Mock decisions require mock provider',
      });
  });
type AgentConfig = z.output<typeof agentConfig>;

async function approved(
  ctx: ExecutionContext,
  request: ApprovalRequest,
  dbClient: Tx = db,
) {
  const row = await dbClient.approval.findUnique({
    where: {
      nodeRunId_actionKey: { nodeRunId: ctx.nodeRunId, actionKey: request.key },
    },
  });
  if (!row) return false;
  const digest = approvalDigest({
    ...row,
    versionId: ctx.versionId,
    action: request.action,
    agentRunId: request.agentRunId,
  });
  if (
    row.digest !== digest ||
    row.status !== 'APPROVED' ||
    Date.now() >= row.expiresAt.getTime()
  )
    throw new ExecutionError('PERMANENT', 'APPROVAL_INVALID_OR_EXPIRED');
  return true;
}

const decisionOutput = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['tool', 'final'] },
    tool: { type: 'string' },
    payload: { type: 'string' },
  },
  required: ['kind', 'tool', 'payload'],
  additionalProperties: false,
};

async function runAgent(
  tools: Tools,
  input: Json,
  config: AgentConfig,
  ctx: ExecutionContext,
): Promise<NodeResult> {
  const agent = await transaction(async (tx) => {
    const run = await lockOwnedExecution(tx, ctx);
    const existing = await tx.agentRun.findUnique({
      where: { nodeRunId: ctx.nodeRunId },
    });
    if (existing) return existing;
    const created = await tx.agentRun.create({
      data: {
        nodeRunId: ctx.nodeRunId,
        runId: ctx.runId,
        workspaceId: ctx.workspaceId,
        versionId: ctx.versionId,
      },
    });
    await event(tx, run, 'AGENT_STARTED', ctx.nodeId, {
      agentRunId: created.id,
    });
    return created;
  });
  if (agent.final !== null) return { output: boundedJson(agent.final) };
  const history = z.array(entrySchema).max(12).parse(agent.context);
  let { iteration, activeMs } = agent;
  const { id } = agent;
  const agentCtx: ExecutionContext = {
    ...ctx,
    agentBudget: {
      id,
      tokens: config.tokens,
      micros: BigInt(config.costMicros),
    },
  };
  async function charge(desired: number, model: boolean) {
    const allocation = Math.floor(
      Math.min(
        desired,
        config.activeMs - activeMs,
        ctx.deadline.getTime() - Date.now(),
      ),
    );
    if (allocation < 50)
      throw new ExecutionError('PERMANENT', 'AGENT_TIME_LIMIT');
    if (model && iteration >= config.iterations)
      throw new ExecutionError('PERMANENT', 'AGENT_ITERATION_LIMIT');
    activeMs += allocation;
    if (model) iteration++;
    await transaction(async (tx) => {
      await lockOwnedExecution(tx, ctx);
      await tx.agentRun.update({
        where: { id },
        data: {
          iteration,
          activeMs,
          activeFence: ctx.fence,
          updatedAt: new Date(),
        },
      });
    });
    const started = performance.now();
    return {
      scope: {
        ...agentCtx,
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(allocation)]),
        deadline: new Date(
          Math.min(ctx.deadline.getTime(), Date.now() + allocation),
        ),
      },
      refund: () => {
        activeMs -= Math.max(
          0,
          allocation - Math.ceil(performance.now() - started),
        );
      },
    };
  }
  function checkpoint(final?: Json) {
    return {
      context: boundedJson(history, 196608)!,
      activeMs,
      updatedAt: new Date(),
      ...(final !== undefined && final !== null && { final }),
    };
  }

  for (let step = 0; step <= config.iterations; step++) {
    let item = history.at(-1);
    if (!item || item.completed) {
      const timing = await charge(config.llm.timeoutMs, true);
      const script = config.mockDecisions?.[history.length];
      const listing = config.tools.map((item) => {
        const tool = tools.list().find((t) => t.id === item.binding.type)!;
        return {
          name: item.name,
          description: tool.description,
          input: tool.input,
        };
      });
      const result = await generate(
        timing.scope,
        {
          ...config.llm,
          outputSchema: decisionOutput,
          repair: false,
          mockResponse:
            script === undefined
              ? config.llm.mockResponse
              : JSON.stringify(script),
        },
        {
          workflowInput: JSON.stringify(input).slice(0, 4000),
          recentToolResults: JSON.stringify(history.slice(-3)).slice(-8000),
        },
        `agent-model:${iteration}`,
        `${config.llm.prompt}\nAvailable tools: ${JSON.stringify(listing)}.\n` +
          'Return kind=tool with the exact allowlisted name and payload as JSON-encoded arguments, or kind=final with tool="" and the answer in payload.',
      );
      const validated = decision.safeParse(result.data);
      if (!validated.success)
        throw new ExecutionError('PERMANENT', 'AGENT_INVALID_DECISION');
      item = { decision: validated.data, completed: false };
      history.push(item);
      timing.refund();
      await transaction(async (tx) => {
        const run = await lockOwnedExecution(tx, ctx);
        await tx.agentRun.update({ where: { id }, data: checkpoint() });
        await event(tx, run, 'AGENT_DECISION', ctx.nodeId, {
          agentRunId: id,
          iteration,
          kind: item!.decision.kind,
        });
      });
    }

    if (item.decision.kind === 'final') {
      const answer = config.llm.outputSchema
        ? parseStructured(
            item.decision.payload,
            structuredSchema(config.llm.outputSchema),
          )
        : item.decision.payload;
      const final = { agentRunId: id, answer };
      await transaction(async (tx) => {
        const run = await lockOwnedExecution(tx, ctx);
        await tx.agentRun.update({ where: { id }, data: checkpoint(final) });
        await event(tx, run, 'AGENT_COMPLETED', ctx.nodeId, {
          agentRunId: id,
          iteration,
        });
      });
      return { output: final };
    }

    const binding = config.tools.find((t) => t.name === item!.decision.tool);
    if (!binding) throw new ExecutionError('PERMANENT', 'TOOL_NOT_ALLOWLISTED');
    if (history.length > config.toolCalls)
      throw new ExecutionError('PERMANENT', 'AGENT_TOOL_CALL_LIMIT');
    let args: Json;
    try {
      args = boundedJson(JSON.parse(item.decision.payload), 8192);
    } catch {
      throw new ExecutionError('PERMANENT', 'TOOL_INVALID_ARGUMENTS');
    }
    const tool = tools.resolve(binding, args);
    const actionKey = `tool:${history.length}`;
    if (item.dispatched && !item.completed)
      throw new ExecutionError('UNCERTAIN', 'TOOL_OUTCOME_UNCERTAIN');
    if (
      history
        .slice(0, -1)
        .some(
          (previous) =>
            previous.decision.tool === item!.decision.tool &&
            fingerprint(JSON.parse(previous.decision.payload)) ===
              fingerprint(args),
        )
    )
      throw new ExecutionError('PERMANENT', 'AGENT_NO_PROGRESS');
    const request = tool.entry.approval
      ? {
          key: actionKey,
          action: tool.action,
          agentRunId: id,
          ttlMs: config.approvalExpiresInMs,
        }
      : undefined;
    if (request && !(await approved(ctx, request)))
      return { output: null, approval: request };
    const timing = await charge(tool.entry.timeoutMs, false);
    const scope = { ctx: timing.scope, input };
    const persist = async (
      run: Awaited<ReturnType<typeof lockOwnedExecution>>,
      tx: Parameters<typeof lockOwnedExecution>[0],
      result: Json,
    ) => {
      item!.result = result;
      item!.completed = true;
      timing.refund();
      await tx.agentRun.update({ where: { id }, data: checkpoint() });
      await event(tx, run, 'TOOL_COMPLETED', ctx.nodeId, {
        agentRunId: id,
        actionKey,
        tool: tool.action.id,
      });
    };
    if (tool.entry.effect === 'IDEMPOTENT_WRITE') {
      await transaction(async (tx) => {
        const run = await lockOwnedExecution(tx, timing.scope);
        if (request && !(await approved(ctx, request, tx)))
          throw new ExecutionError('PERMANENT', 'APPROVAL_REQUIRED');
        await event(tx, run, 'TOOL_STARTED', ctx.nodeId, {
          agentRunId: id,
          actionKey,
          tool: tool.action.id,
        });
        await persist(run, tx, await tool.execute(scope, tx));
      });
    } else {
      const externalWrite = tool.entry.effect === 'NON_IDEMPOTENT_WRITE';
      await transaction(async (tx) => {
        const run = await lockOwnedExecution(tx, timing.scope);
        if (request && !(await approved(ctx, request, tx)))
          throw new ExecutionError('PERMANENT', 'APPROVAL_REQUIRED');
        if (externalWrite) {
          item!.dispatched = true;
          await tx.agentRun.update({ where: { id }, data: checkpoint() });
        }
        await event(tx, run, 'TOOL_STARTED', ctx.nodeId, {
          agentRunId: id,
          actionKey,
          tool: tool.action.id,
        });
      });
      try {
        const result = await tool.execute(scope);
        await transaction(async (tx) => {
          const run = await lockOwnedExecution(tx, timing.scope);
          await persist(run, tx, result);
        });
      } catch (error) {
        if (
          externalWrite &&
          !(error instanceof ExecutionError && error.kind === 'PERMANENT')
        )
          throw new ExecutionError('UNCERTAIN', 'TOOL_OUTCOME_UNCERTAIN');
        throw error;
      }
    }
  }
  throw new ExecutionError('PERMANENT', 'AGENT_ITERATION_LIMIT');
}

export function registerAgentNodes(registry: Registry, tools: Tools) {
  function add<C>(
    type: string,
    schema: z.ZodType<C>,
    execute: NodeExecutor<C>['execute'],
    recoverySafe?: NodeExecutor<C>['recoverySafe'],
  ) {
    registry.register({
      type,
      validate: (v) => schema.parse(v),
      execute,
      safeToRetry: () => true,
      recoverySafe,
      metadata: {
        description: type.replaceAll('_', ' '),
        ports: ['default'],
        config: boundedJson(z.toJSONSchema(schema, { io: 'input' })) as Record<
          string,
          Json
        >,
      },
    });
  }
  add('human_approval', approvalConfig, async (input, c, ctx) => {
    const request = {
      key: 'workflow-gate',
      ttlMs: c.expiresInMs,
      action: {
        id: 'workflow_gate',
        version: 1,
        policy: 'workspace-admin-exact-action',
        parameters: { label: c.label, input: boundedJson(input, 12000) },
      },
    };
    return (await approved(ctx, request))
      ? { output: input }
      : { output: null, approval: request };
  });
  add(
    'ai_agent',
    agentConfig,
    (input, c, ctx) => runAgent(tools, input, c, ctx),
    async (tx, nodeRunId) => {
      const agent = await tx.agentRun.findUnique({
        where: { nodeRunId },
        select: { context: true },
      });
      return (
        !agent ||
        !z
          .array(entrySchema)
          .parse(agent.context)
          .some((item) => item.dispatched && !item.completed)
      );
    },
  );
}
