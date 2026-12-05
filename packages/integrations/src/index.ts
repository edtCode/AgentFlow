import { z } from 'zod';
import { compareStrings } from '../../shared/src/utils/ordering.js';
import {
  Registry,
  type NodeExecutor,
} from '../../workflow-engine/src/registry/index.js';
import { path } from '../../workflow-engine/src/context/variables.js';
import { boundedJson, json, type Json } from '../../shared/src/schemas.js';
import { ExecutionError } from '../../shared/src/errors.js';
import { transaction } from '../../database/src/index.js';
import { httpExecutor } from './http/index.js';
import { canonical } from '../../workflow-engine/src/retry/index.js';
import { registerLlmNodes } from '../../ai-engine/src/llm/index.js';
import { registerKnowledgeNodes } from '../../ai-engine/src/rag/index.js';
import { registerAgentNodes } from '../../ai-engine/src/agents/index.js';
import { createTools } from '../../ai-engine/src/agents/tools.js';
import { github, githubNode } from './services/github.js';
import { emailNode, slackNode } from './services/messages.js';
import { postgresNode } from './services/postgres.js';
import { credentialedHttpNode } from './services/http.js';

export function integrationTools(hosts: string[]) {
  const http = httpExecutor(hosts);
  return createTools(
    async (url, ctx) =>
      (
        await http.execute(
          null,
          http.validate({
            url,
            method: 'GET',
            timeoutMs: 4500,
            maxResponseBytes: 7000,
          }),
          ctx,
        )
      ).output,
    ({ repository, pullNumber, credential }, body, ctx) =>
      github(
        {
          mode: 'github',
          operation: 'review',
          repository,
          pullNumber,
          credential,
          body,
        },
        ctx,
      ),
  );
}
type Rule =
  | { op: 'and' | 'or'; rules: Rule[] }
  | {
      op: 'eq' | 'neq' | 'gt' | 'lt' | 'contains' | 'exists' | 'empty';
      path: string;
      value?: Json;
    };
export const conditionSchema: z.ZodType<Rule> = z.lazy(() =>
  z.union([
    z
      .object({
        op: z.enum(['and', 'or']),
        rules: z.array(conditionSchema).min(1).max(20),
      })
      .strict(),
    z
      .object({
        op: z.enum(['eq', 'neq', 'gt', 'lt', 'contains', 'exists', 'empty']),
        path: z.string().max(256),
        value: json.optional(),
      })
      .strict(),
  ]),
);
export function evaluate(rule: Rule, input: Json, depth = 0): boolean {
  if (depth > 16)
    throw new ExecutionError('PERMANENT', 'Condition depth limit');
  if ('rules' in rule)
    return rule.op === 'and'
      ? rule.rules.every((r) => evaluate(r, input, depth + 1))
      : rule.rules.some((r) => evaluate(r, input, depth + 1));
  const v = path(input, rule.path);
  switch (rule.op) {
    case 'eq':
      return (
        typeof v === typeof rule.value && canonical(v) === canonical(rule.value)
      );
    case 'neq':
      return (
        typeof v !== typeof rule.value || canonical(v) !== canonical(rule.value)
      );
    case 'gt':
      return (
        typeof v === 'number' &&
        typeof rule.value === 'number' &&
        v > rule.value
      );
    case 'lt':
      return (
        typeof v === 'number' &&
        typeof rule.value === 'number' &&
        v < rule.value
      );
    case 'contains':
      return typeof v === 'string' && typeof rule.value === 'string'
        ? v.includes(rule.value)
        : Array.isArray(v) &&
            v.some((x) => JSON.stringify(x) === JSON.stringify(rule.value));
    case 'exists':
      return v !== null;
    case 'empty':
      return (
        v === null ||
        v === '' ||
        (Array.isArray(v) && !v.length) ||
        (typeof v === 'object' && !Object.keys(v).length)
      );
  }
}
const transformSchema = z
  .object({
    mappings: z
      .record(
        z.string(),
        z.union([
          z.string().max(512),
          z
            .object({
              path: z.string().max(256),
              default: json.optional(),
              op: z
                .enum(['identity', 'upper', 'lower', 'string', 'number'])
                .default('identity'),
            })
            .strict(),
        ]),
      )
      .refine(
        (v) =>
          Object.keys(v).length <= 200 &&
          !Object.keys(v).some((k) =>
            ['__proto__', 'constructor', 'prototype'].includes(k),
          ),
      ),
  })
  .strict()
  .superRefine((config, ctx) => {
    for (const expression of Object.values(config.mappings)) {
      const expressionPath =
        typeof expression === 'string'
          ? expression.startsWith('$')
            ? expression
            : null
          : expression.path;
      if (expressionPath) {
        try {
          path({}, expressionPath);
        } catch {
          ctx.addIssue({
            code: 'custom',
            message: 'Invalid or unsafe transform path',
          });
        }
      }
    }
  });
function executor<C>(
  type: string,
  schema: z.ZodType<C>,
  execute: NodeExecutor<C>['execute'],
  ports = ['default'],
): NodeExecutor<C> {
  return {
    type,
    metadata: {
      description: type.replaceAll('_', ' '),
      ports,
      config: boundedJson(
        z.toJSONSchema(schema, { io: 'input' }),
        262144,
      ) as Record<string, Json>,
    },
    validate: (c) => schema.parse(c),
    safeToRetry: () => true,
    execute,
  };
}
export function createRegistry(hosts: string[] = []) {
  const r = new Registry();
  for (const type of ['manual_trigger', 'webhook_trigger', 'schedule_trigger'])
    r.register(
      executor(type, z.object({}).strict(), async (_i, _c, ctx) => ({
        output: ctx.trigger,
      })),
    );
  r.register(httpExecutor(hosts));
  r.register(
    executor('json_transform', transformSchema, async (input, c) => ({
      output: boundedJson(
        Object.fromEntries(
          Object.entries(c.mappings).map(([key, expression]) => {
            if (typeof expression === 'string')
              return [
                key,
                expression.startsWith('$')
                  ? path(input, expression)
                  : expression,
              ];
            const value =
              path(input, expression.path) ?? expression.default ?? null;
            switch (expression.op) {
              case 'upper':
                return [key, String(value).toUpperCase()];
              case 'lower':
                return [key, String(value).toLowerCase()];
              case 'number': {
                const n = Number(value);
                if (!Number.isFinite(n))
                  throw new ExecutionError('PERMANENT', 'Invalid number');
                return [key, n];
              }
              case 'string':
                return [key, String(value)];
              default:
                return [key, value];
            }
          }),
        ),
      ),
    })),
  );
  r.register(
    executor(
      'condition',
      z
        .object({ condition: conditionSchema })
        .strict()
        .superRefine((c, ctx) => {
          const walk = (v: Rule, d = 0): void => {
            if (d > 16) {
              ctx.addIssue({
                code: 'custom',
                message: 'Condition depth limit',
              });
              return;
            }
            if ('rules' in v) v.rules.forEach((r) => walk(r, d + 1));
            else {
              try {
                path({}, v.path);
              } catch {
                ctx.addIssue({
                  code: 'custom',
                  message: 'Invalid or unsafe condition path',
                });
              }
              if (
                ['eq', 'neq', 'gt', 'lt', 'contains'].includes(v.op) &&
                v.value === undefined
              )
                ctx.addIssue({
                  code: 'custom',
                  message: 'Comparison value required',
                });
              if (
                (v.op === 'gt' || v.op === 'lt') &&
                typeof v.value !== 'number' &&
                !(typeof v.value === 'string' && v.value.startsWith('{{'))
              )
                ctx.addIssue({
                  code: 'custom',
                  message: 'Numeric comparison requires a number',
                });
            }
          };
          walk(c.condition);
        }),
      async (input, c) => ({
        output: input,
        ports: [evaluate(c.condition, input) ? 'true' : 'false'],
      }),
      ['true', 'false'],
    ),
  );
  r.register(
    executor(
      'merge',
      z
        .object({
          policy: z
            .enum(['ALL_SUCCESS', 'ALL_ACTIVE_SUCCESS'])
            .default('ALL_ACTIVE_SUCCESS'),
          mode: z.enum(['array', 'object']).default('array'),
        })
        .strict(),
      async (_i, c, ctx) => {
        const entries = Object.entries(ctx.dependencies).sort(([a], [b]) =>
          compareStrings(a, b),
        );
        return {
          output:
            c.mode === 'array'
              ? entries.map(([, v]) => v)
              : Object.fromEntries(entries),
        };
      },
    ),
  );
  r.register(
    executor(
      'delay',
      z.object({ durationMs: z.number().int().min(0).max(86400000) }).strict(),
      async (input, c) => ({
        output: input,
        resumeAt: new Date(Date.now() + c.durationMs),
      }),
    ),
  );
  r.register(
    executor(
      'database_operation',
      z
        .object({
          operation: z.enum(['insert', 'get', 'update', 'upsert']),
          key: z.string().min(1).max(200),
          value: json.optional(),
        })
        .strict(),
      async (_i, c, ctx) => {
        const output = await transaction(async (tx) => {
          // The same lock order as orchestration prevents stale internal side effects.
          await tx.$queryRaw`SELECT id FROM workspaces WHERE id=${ctx.workspaceId}::uuid FOR UPDATE`;
          await tx.$queryRaw`SELECT id FROM workflow_runs WHERE id=${ctx.runId}::uuid FOR UPDATE`;
          const owned = await tx.$queryRaw<
            { id: string }[]
          >`SELECT id FROM node_runs WHERE id=${ctx.nodeRunId}::uuid AND worker_id=${ctx.workerId}::uuid AND fence=${ctx.fence} AND status='RUNNING' AND lease_until>clock_timestamp() FOR UPDATE`;
          if (!owned.length)
            throw new ExecutionError('CANCELLED', 'Lease lost');
          const previous = await tx.$queryRaw<
            { result: Json }[]
          >`SELECT result FROM record_operations WHERE node_run_id=${ctx.nodeRunId}::uuid`;
          if (previous[0]) return previous[0].result;
          const value = JSON.stringify(c.value ?? null);
          let result: { value: Json }[];
          switch (c.operation) {
            case 'get':
              result =
                await tx.$queryRaw`SELECT value FROM workflow_records WHERE workspace_id=${ctx.workspaceId}::uuid AND key=${c.key}`;
              break;
            case 'insert':
              result =
                await tx.$queryRaw`INSERT INTO workflow_records(workspace_id,key,value) VALUES (${ctx.workspaceId}::uuid,${c.key},${value}::jsonb) RETURNING value`;
              break;
            case 'update':
              result =
                await tx.$queryRaw`UPDATE workflow_records SET value=${value}::jsonb,updated_at=now() WHERE workspace_id=${ctx.workspaceId}::uuid AND key=${c.key} RETURNING value`;
              break;
            case 'upsert':
              result =
                await tx.$queryRaw`INSERT INTO workflow_records(workspace_id,key,value) VALUES (${ctx.workspaceId}::uuid,${c.key},${value}::jsonb) ON CONFLICT(workspace_id,key) DO UPDATE SET value=excluded.value,updated_at=now() RETURNING value`;
              break;
          }
          if (!result[0] && c.operation === 'update')
            throw new ExecutionError('PERMANENT', 'Record not found');
          const output = result[0]?.value ?? null;
          await tx.$executeRaw`INSERT INTO record_operations VALUES (${ctx.nodeRunId}::uuid,${ctx.workspaceId}::uuid,${JSON.stringify(output)}::jsonb)`;
          return output;
        });
        return { output };
      },
    ),
  );
  return r;
}

export function createApplicationRegistry(hosts: string[] = []) {
  const r = createRegistry(hosts);
  registerLlmNodes(r);
  registerKnowledgeNodes(r);
  registerAgentNodes(r, integrationTools(hosts));
  r.register(githubNode())
    .register(emailNode())
    .register(slackNode())
    .register(postgresNode(hosts))
    .register(credentialedHttpNode(hosts));
  return r;
}
