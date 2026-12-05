import { z } from 'zod';
import { db, transaction, type Tx } from '../../database/src/index.js';
import { ExecutionError } from '../../shared/src/errors.js';
import { lockOwnedExecution } from '../../workflow-engine/src/context/ownership.js';
import type { ExecutionContext } from '../../workflow-engine/src/registry/index.js';

export const budgetSchema = z
  .object({
    requestTokens: z.number().int().min(1).max(1_000_000),
    nodeTokens: z.number().int().min(1).max(10_000_000),
    workflowMicros: z.number().int().min(0).max(1_000_000_000),
    dailyMicros: z.number().int().min(0).max(1_000_000_000_000),
    concurrent: z.number().int().min(1).max(100),
  })
  .strict()
  .refine((policy) => policy.nodeTokens >= policy.requestTokens, {
    path: ['nodeTokens'],
    message: 'Must be at least requestTokens',
  });
export const defaultBudget = {
  requestTokens: 32768,
  nodeTokens: 131072,
  workflowMicros: 0n,
  dailyMicros: 0n,
  concurrent: 4,
};

type Reservation = {
  invocation: string;
  provider: string;
  model: string;
  tokens: number;
  micros: bigint;
};

/** One transaction per billable dispatch; authorization and reservation linearize together. */
export async function reserveUsage<T>(
  ctx: ExecutionContext,
  request: Reservation,
  authorize: (tx: Tx) => Promise<T>,
) {
  return transaction(async (tx) => {
    await lockOwnedExecution(tx, ctx);
    const policy =
      (await tx.aiBudget.findUnique({
        where: { workspaceId: ctx.workspaceId },
      })) ?? defaultBudget;
    const day = (
      await tx.$queryRaw<{ start: Date }[]>`
      SELECT date_trunc('day', clock_timestamp(), 'UTC') AS start`
    )[0]!.start;
    const alreadyReserved = await tx.aiUsage.findUnique({
      where: {
        nodeRunId_invocation_attempt: {
          nodeRunId: ctx.nodeRunId,
          invocation: request.invocation,
          attempt: ctx.attempt,
        },
      },
      select: { id: true },
    });
    if (alreadyReserved)
      throw new ExecutionError('PERMANENT', 'AI_ATTEMPT_ALREADY_RESERVED');
    const { workflow, daily, node, active } = (
      await tx.$queryRaw<
        {
          workflow: bigint;
          daily: bigint;
          node: bigint;
          active: bigint;
        }[]
      >`
      SELECT
        COALESCE(sum(COALESCE(cost_micros,reserved_micros)) FILTER (WHERE run_id=${ctx.runId}::uuid),0)::bigint AS workflow,
        COALESCE(sum(COALESCE(cost_micros,reserved_micros)) FILTER (WHERE created_at>=${day}),0)::bigint AS daily,
        COALESCE(sum(COALESCE(total_tokens,reserved_tokens)) FILTER (WHERE node_run_id=${ctx.nodeRunId}::uuid),0)::bigint AS node,
        count(*) FILTER (WHERE outcome='RESERVED' AND stale_at>clock_timestamp()) AS active
      FROM ai_usage WHERE workspace_id=${ctx.workspaceId}::uuid
        AND (run_id=${ctx.runId}::uuid OR created_at>=${day} OR outcome='RESERVED')
    `
    )[0]!;
    if (
      request.tokens > policy.requestTokens ||
      node + BigInt(request.tokens) > policy.nodeTokens ||
      workflow + request.micros > policy.workflowMicros ||
      daily + request.micros > policy.dailyMicros
    )
      throw new ExecutionError('PERMANENT', 'AI_BUDGET_EXCEEDED');
    if (active >= policy.concurrent)
      throw new ExecutionError('RETRYABLE', 'AI_CONCURRENCY_LIMIT', 1000);
    if (ctx.agentBudget) {
      const agent = await tx.aiUsage.aggregate({
        where: { nodeRunId: ctx.nodeRunId, agentRunId: ctx.agentBudget.id },
        _sum: { reservedMicros: true, reservedTokens: true },
      });
      if (
        (agent._sum.reservedTokens ?? 0) + request.tokens >
          ctx.agentBudget.tokens ||
        (agent._sum.reservedMicros ?? 0n) + request.micros >
          ctx.agentBudget.micros
      )
        throw new ExecutionError('PERMANENT', 'AI_AGENT_BUDGET_EXCEEDED');
    }
    const authorization = await authorize(tx);
    const { id } = await tx.aiUsage.create({
      select: { id: true },
      data: {
        workspaceId: ctx.workspaceId,
        runId: ctx.runId,
        nodeRunId: ctx.nodeRunId,
        attempt: ctx.attempt,
        agentRunId: ctx.agentBudget?.id,
        invocation: request.invocation,
        provider: request.provider,
        model: request.model,
        reservedTokens: request.tokens,
        reservedMicros: request.micros,
        staleAt: new Date(ctx.deadline.getTime() + 60000),
      },
    });
    return { id, authorization };
  });
}

export function expireUsageReservations() {
  return db.$executeRaw`UPDATE ai_usage SET outcome='UNKNOWN' WHERE id IN (
    SELECT id FROM ai_usage WHERE outcome='RESERVED' AND stale_at<=clock_timestamp()
    ORDER BY stale_at LIMIT 100 FOR UPDATE SKIP LOCKED
  )`;
}

export type TokenUsage = { input: number; output: number; total: number };
export type Price = { input: bigint; output: bigint };
export function costMicros(usage: TokenUsage, price: Price) {
  const missing = BigInt(Math.max(0, usage.total - usage.input - usage.output));
  const expensive = price.input > price.output ? price.input : price.output;
  const total =
    BigInt(usage.input) * price.input +
    BigInt(usage.output) * price.output +
    missing * expensive;
  return (total + 999999n) / 1000000n;
}

/** Only changes this attempt's accounting receipt; does not mutate execution state. */
export async function settleUsage(
  id: string,
  outcome: 'SUCCEEDED' | 'REJECTED' | 'UNKNOWN',
  latencyMs: number,
  price: Price,
  usage?: TokenUsage,
) {
  await db.aiUsage.updateMany({
    where: { id, outcome: { in: ['RESERVED', 'UNKNOWN'] } },
    data: {
      outcome,
      latencyMs,
      inputTokens: usage?.input,
      outputTokens: usage?.output,
      totalTokens: outcome === 'REJECTED' ? 0 : usage?.total,
      costMicros:
        outcome === 'REJECTED' ? 0n : usage && costMicros(usage, price),
    },
  });
}
