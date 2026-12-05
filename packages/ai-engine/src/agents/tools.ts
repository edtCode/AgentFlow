import { z } from 'zod';
import { db, type Tx } from '../../../database/src/index.js';
import { ExecutionError } from '../../../shared/src/errors.js';
import { boundedJson, uuid, type Json } from '../../../shared/src/schemas.js';
import { path } from '../../../workflow-engine/src/context/variables.js';
import type { ExecutionContext } from '../../../workflow-engine/src/registry/index.js';
import { mockEmbedding } from '../rag/embedding.js';
import { searchKnowledge } from '../rag/index.js';
import { credentialReference } from '../../../database/src/credentials.js';

const recordKey = z
  .string()
  .min(1)
  .max(200)
  .refine((key) => !key.includes('{{'));
const bindings = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('data_path') }),
  z.strictObject({ type: z.literal('record_get'), key: recordKey }),
  z.strictObject({ type: z.literal('record_upsert'), key: recordKey }),
  z.strictObject({ type: z.literal('knowledge_search'), baseId: uuid }),
  z.strictObject({
    type: z.literal('http_get'),
    url: z
      .url()
      .regex(/^https:\/\//)
      .max(2048),
  }),
  z.strictObject({
    type: z.literal('github_review'),
    repository: z
      .string()
      .regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/)
      .max(170),
    pullNumber: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    credential: credentialReference,
  }),
]);
export const toolBinding = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,29}$/),
  binding: bindings,
});
type Binding = z.output<typeof bindings>;
export type AllowedTool = z.output<typeof toolBinding>;
type ToolContext = { ctx: ExecutionContext; input: Json };
type HttpRead = (url: string, ctx: ExecutionContext) => Promise<Json>;
type GitHubReview = (
  binding: Extract<Binding, { type: 'github_review' }>,
  body: string,
  ctx: ExecutionContext,
) => Promise<Json>;
type Tool<B extends Binding> = {
  description: string;
  version: 1;
  permission: 'workflow-execution';
  effect: 'READ_ONLY' | 'IDEMPOTENT_WRITE' | 'NON_IDEMPOTENT_WRITE';
  credentialKind?: 'github';
  approval: boolean;
  timeoutMs: number;
  input: z.ZodType<Record<string, Json>>;
  output: (raw: unknown) => Json;
  execute: (
    binding: B,
    args: Record<string, Json>,
    scope: ToolContext,
    tx?: Tx,
  ) => Promise<Json>;
};
const output = (raw: unknown) => boundedJson(raw, 8192);
const base = {
  version: 1,
  permission: 'workflow-execution',
  timeoutMs: 5000,
  output,
} as const;

export function createTools(httpRead: HttpRead, githubReview: GitHubReview) {
  const tools: { [T in Binding['type']]: Tool<Extract<Binding, { type: T }>> } =
    {
      data_path: {
        ...base,
        effect: 'READ_ONLY',
        approval: false,
        description: 'Read an own-property path from the workflow input.',
        input: z.strictObject({ path: z.string().min(1).max(256) }),
        execute: async (_b, args, { input }) => path(input, String(args.path)),
      },
      record_get: {
        ...base,
        effect: 'READ_ONLY',
        approval: false,
        description: 'Read the configured workspace record.',
        input: z.strictObject({}),
        execute: async ({ key }, _args, { ctx }) =>
          output(
            (
              await db.workflowRecord.findUnique({
                where: {
                  workspaceId_key: { workspaceId: ctx.workspaceId, key },
                },
              })
            )?.value ?? null,
          ),
      },
      record_upsert: {
        ...base,
        effect: 'IDEMPOTENT_WRITE',
        approval: true,
        description: 'Write a string value to the configured workspace record.',
        input: z.strictObject({ value: z.string().max(2000) }),
        execute: async ({ key }, args, { ctx }, tx) => {
          if (!tx)
            throw new ExecutionError('PERMANENT', 'TOOL_TRANSACTION_REQUIRED');
          const workspaceId = ctx.workspaceId;
          const value = String(args.value);
          await tx.workflowRecord.upsert({
            where: { workspaceId_key: { workspaceId, key } },
            update: { value, updatedAt: new Date() },
            create: { workspaceId, key, value },
          });
          return { stored: true };
        },
      },
      knowledge_search: {
        ...base,
        effect: 'READ_ONLY',
        approval: false,
        description: 'Search the configured mock-embedding knowledge base.',
        input: z.strictObject({ query: z.string().trim().min(1).max(500) }),
        execute: async ({ baseId }, args, { ctx }) => {
          const base = await db.knowledgeBase.findFirst({
            where: {
              id: baseId,
              workspaceId: ctx.workspaceId,
              provider: 'mock',
              model: 'hash-words-v1',
            },
          });
          if (!base)
            throw new ExecutionError(
              'PERMANENT',
              'TOOL_KNOWLEDGE_BASE_UNAVAILABLE',
            );
          const sources = await searchKnowledge(
            ctx.workspaceId,
            baseId,
            base,
            mockEmbedding(String(args.query)),
            { topK: 3, minSimilarity: 0.25 },
          );
          return sources.map((source) => ({
            ...source,
            text: source.text.slice(0, 700),
          }));
        },
      },
      http_get: {
        ...base,
        effect: 'READ_ONLY',
        approval: false,
        description: 'Read from the configured allowlisted HTTPS endpoint.',
        input: z.strictObject({}),
        execute: async ({ url }, _args, { ctx }) => httpRead(url, ctx),
      },
      github_review: {
        ...base,
        effect: 'NON_IDEMPOTENT_WRITE',
        approval: true,
        credentialKind: 'github',
        description:
          'Publish an approved review to the configured repository and pull request.',
        timeoutMs: 12000,
        input: z.strictObject({ body: z.string().trim().min(1).max(4000) }),
        execute: async (binding, args, { ctx }) =>
          githubReview(binding, String(args.body), ctx),
      },
    };
  return {
    list: () =>
      Object.entries(tools).map(([id, t]) => ({
        id,
        version: t.version,
        approval: t.approval,
        effect: t.effect,
        description: t.description,
        permission: t.permission,
        timeoutMs: t.timeoutMs,
        input: z.toJSONSchema(t.input, { io: 'input' }),
        credentialKind: t.credentialKind,
      })),
    resolve(tool: AllowedTool, raw: unknown) {
      const entry = tools[tool.binding.type] as Tool<Binding>;
      const parsed = entry.input.safeParse(raw);
      if (!parsed.success)
        throw new ExecutionError('PERMANENT', 'TOOL_INVALID_ARGUMENTS');
      const binding = tool.binding;
      const action = {
        id: binding.type,
        version: entry.version,
        parameters: { binding, arguments: parsed.data },
        policy: entry.approval
          ? 'workspace-admin-exact-action'
          : 'workflow-allowlisted-read',
      };
      return {
        entry,
        action,
        execute: async (scope: ToolContext, tx?: Tx) =>
          entry.output(await entry.execute(binding, parsed.data, scope, tx)),
      };
    },
  };
}
export type Tools = ReturnType<typeof createTools>;
