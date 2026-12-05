import { z } from 'zod';
import { credentialReference } from '../../../database/src/credentials.js';
import { ExecutionError } from '../../../shared/src/errors.js';
import type { Json } from '../../../shared/src/schemas.js';
import { fingerprint } from '../../../workflow-engine/src/retry/index.js';
import type { ExecutionContext } from '../../../workflow-engine/src/registry/index.js';
import {
  allowlisted,
  checkedResult,
  integrationCredential,
  integrationNode,
  requestService,
} from './sdk.js';

export const repositoryName = z
  .string()
  .max(170)
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/);
const positive = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const config = z
  .strictObject({
    mode: z.enum(['github', 'mock']).default('github'),
    repository: repositoryName,
    operation: z.enum([
      'repository',
      'pull_request',
      'files',
      'checks',
      'comment',
      'review',
    ]),
    pullNumber: z
      .union([
        positive,
        z
          .string()
          .regex(
            /^\{\{(?:trigger\.input|nodes\.[\w-]+\.output)(?:\.[\w-]+)+\}\}$/,
          ),
      ])
      .optional(),
    body: z.string().trim().min(1).max(12000).optional(),
    credential: credentialReference.optional(),
  })
  .superRefine((c, ctx) => {
    if (
      (!c.credential && c.mode === 'github') ||
      (c.credential && c.mode === 'mock') ||
      (c.operation !== 'repository' && c.pullNumber === undefined) ||
      (['comment', 'review'].includes(c.operation) && !c.body)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Invalid GitHub operation configuration',
      });
  });
type Config = z.output<typeof config>;
const id = z.union([positive, z.string().min(1).max(100)]);
const repo = z.object({
  full_name: repositoryName,
  default_branch: z.string().max(200),
  private: z.boolean(),
});
const pull = z.object({
  number: positive,
  title: z.string().max(500),
  body: z.string().max(65536).nullable(),
  head: z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/) }),
});
const files = z
  .array(
    z.object({
      filename: z.string().max(500),
      status: z.string().max(40),
      additions: positive.or(z.literal(0)),
      deletions: positive.or(z.literal(0)),
      patch: z.string().max(100000).optional(),
    }),
  )
  .max(20);
const checks = z.object({
  check_runs: z
    .array(
      z.object({
        name: z.string().max(300),
        status: z.string().max(50),
        conclusion: z.string().max(50).nullable(),
      }),
    )
    .max(30),
});

export function repositoryAllowed(workspaceId: string, repository: string) {
  return allowlisted(
    'GITHUB_REPOSITORIES',
    `${workspaceId}:${repository.toLowerCase()}`,
  );
}

const safe = (c: Config) =>
  c.mode === 'mock' || !['comment', 'review'].includes(c.operation);
export async function github(c: Config, ctx: ExecutionContext): Promise<Json> {
  if (c.mode === 'mock') {
    switch (c.operation) {
      case 'repository':
        return { repository: c.repository, branch: 'main', private: true };
      case 'pull_request':
        return {
          number: c.pullNumber!,
          title: 'Validate invoice totals',
          body: 'Synthetic review fixture',
          sha: '0'.repeat(40),
        };
      case 'files':
        return {
          files: [
            {
              filename: 'invoice.ts',
              status: 'modified',
              additions: 1,
              deletions: 1,
              patch: '-return total;\n+return Math.round(total);',
            },
          ],
        };
      case 'checks':
        return {
          checks: [
            { name: 'unit', status: 'completed', conclusion: 'success' },
          ],
        };
      case 'comment':
      case 'review':
        return {
          id: `mock-${fingerprint([ctx.idempotencyKey, c.operation]).slice(0, 16)}`,
          outcome: 'mock',
        };
    }
  }
  if (!repositoryAllowed(ctx.workspaceId, c.repository))
    throw new ExecutionError('PERMANENT', 'GITHUB_REPOSITORY_NOT_ALLOWED');
  if (c.operation !== 'repository' && typeof c.pullNumber !== 'number')
    throw new ExecutionError('PERMANENT', 'GITHUB_PULL_NUMBER_UNRESOLVED');
  const secret = await integrationCredential(ctx, c.credential!, 'github');
  const [owner, repository] = c.repository.split('/');
  const base = `https://api.github.com/repos/${encodeURIComponent(owner!)}/${encodeURIComponent(repository!)}`;
  const pr = `${base}/pulls/${c.pullNumber}`;
  const headers = {
    authorization: `Bearer ${secret.token}`,
    'user-agent': 'AgentFlow',
  };
  const get = (url: string) =>
    requestService(ctx, new URL(url), 'GET', headers);
  switch (c.operation) {
    case 'repository': {
      const data = checkedResult(repo, await get(base), [secret.token]);
      return {
        repository: data.full_name,
        branch: data.default_branch,
        private: data.private,
      };
    }
    case 'pull_request': {
      const data = checkedResult(pull, await get(pr), [secret.token]);
      return {
        number: data.number,
        title: data.title,
        body: data.body?.slice(0, 12000) ?? null,
        sha: data.head.sha,
      };
    }
    case 'files': {
      const data = checkedResult(files, await get(`${pr}/files?per_page=20`), [
        secret.token,
      ]);
      return {
        files: data.map((file) => ({
          ...file,
          patch: file.patch?.slice(0, 4000) ?? null,
        })),
      };
    }
    case 'checks': {
      const data = checkedResult(pull, await get(pr), [secret.token]);
      const result = checkedResult(
        checks,
        await get(`${base}/commits/${data.head.sha}/check-runs?per_page=30`),
        [secret.token],
      );
      return { checks: result.check_runs };
    }
    case 'comment':
    case 'review': {
      const url =
        c.operation === 'review'
          ? `${pr}/reviews`
          : `${base}/issues/${c.pullNumber}/comments`;
      const body: Json =
        c.operation === 'review'
          ? { body: c.body!, event: 'COMMENT' }
          : { body: c.body! };
      const result = checkedResult(
        z.object({ id }),
        await requestService(ctx, new URL(url), 'POST', headers, body),
        [secret.token],
        true,
      );
      return { id: String(result.id), outcome: 'published' };
    }
  }
}
export const githubNode = () => integrationNode('github', config, safe, github);
