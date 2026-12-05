import { Client } from 'pg';
import { z } from 'zod';
import { credentialReference } from '../../../database/src/credentials.js';
import { ExecutionError } from '../../../shared/src/errors.js';
import { boundedJson, uuid } from '../../../shared/src/schemas.js';
import { destination } from '../http/index.js';
import { integrationCredential, integrationNode } from './sdk.js';

const operationName = z.string().regex(/^[a-z][a-z0-9_-]{0,49}$/);
const config = z
  .strictObject({
    mode: z.enum(['postgres', 'mock']).default('postgres'),
    operation: operationName,
    values: z
      .array(
        z.union([
          z.string().max(4096),
          z.number().finite(),
          z.boolean(),
          z.null(),
        ]),
      )
      .max(20)
      .default([]),
    credential: credentialReference.optional(),
  })
  .refine((c) => (c.mode === 'postgres') === !!c.credential);
const policies = z
  .array(
    z.strictObject({
      workspaceId: uuid,
      name: operationName,
      host: z.string().regex(/^[a-z0-9](?:[a-z0-9.-]{1,251})[a-z0-9]$/),
      port: z.number().int().min(1).max(65535).default(5432),
      database: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,62}$/),
      sql: z.string().min(10).max(4000),
      parameters: z.number().int().min(0).max(20),
      write: z.boolean().default(false),
    }),
  )
  .max(100);
let connections = 0;

export function postgresNode(hosts: string[]) {
  // Real operations are always conservative during queue recovery. The current
  // server policy might differ from the one used by an interrupted dispatch.
  return integrationNode(
    'external_postgres',
    config,
    (c) => c.mode === 'mock',
    async (c, ctx) => {
      if (c.mode === 'mock') {
        if (c.operation === 'lookup_vendor')
          return {
            rows: [{ verified: c.values[0] === 'VENDOR-1' }],
            rowCount: 1,
            mocked: true,
          };
        if (c.operation === 'persist_invoice')
          return { rows: [], rowCount: 1, mocked: true };
        throw new ExecutionError('PERMANENT', 'DATABASE_OPERATION_NOT_ALLOWED');
      }
      const candidates = (() => {
        try {
          return policies.parse(
            JSON.parse(process.env.EXTERNAL_POSTGRES_OPERATIONS || '[]'),
          );
        } catch {
          throw new ExecutionError('PERMANENT', 'DATABASE_POLICY_INVALID');
        }
      })().filter(
        (p) => p.workspaceId === ctx.workspaceId && p.name === c.operation,
      );
      const policy = candidates[0];
      if (
        candidates.length !== 1 ||
        !policy ||
        policy.parameters !== c.values.length ||
        (!policy.write &&
          !/^SELECT\b[\s\S]+\bLIMIT\s+(?:[1-9]\d?|100)\s*$/i.test(policy.sql))
      )
        throw new ExecutionError('PERMANENT', 'DATABASE_OPERATION_NOT_ALLOWED');
      if (connections >= 4)
        throw new ExecutionError('PERMANENT', 'DATABASE_CONNECTION_LIMIT');
      const duration = Math.min(15000, ctx.deadline.getTime() - Date.now());
      if (duration <= 0)
        throw new ExecutionError('CANCELLED', 'DATABASE_CANCELLED');
      const signal = AbortSignal.any([
        ctx.signal,
        AbortSignal.timeout(duration),
      ]);
      connections++;
      let client: Client | undefined;
      let closing: Promise<void> | undefined;
      const close = () => {
        if (client) closing ??= client.end().catch(() => {});
      };
      let committing = false;
      try {
        const pinned = await destination(
          new URL(`https://${policy.host}`),
          hosts,
          signal,
        );
        const secret = await integrationCredential(
          ctx,
          c.credential!,
          'postgres',
        );
        signal.throwIfAborted();
        client = new Client({
          host: pinned.address,
          port: policy.port,
          database: policy.database,
          user: secret.username,
          password: secret.password,
          ssl: { rejectUnauthorized: true, servername: policy.host },
          connectionTimeoutMillis: 3500,
          statement_timeout: 5000,
          query_timeout: 7000,
        });
        client.on('error', () => {
          close();
        });
        signal.addEventListener('abort', close, { once: true });
        await client.connect();
        await client.query(policy.write ? 'BEGIN' : 'BEGIN READ ONLY');
        // Naming the statement forces PostgreSQL's single-statement extended protocol
        // even when the operation has zero bound parameters.
        const result = await client.query({
          text: policy.sql,
          values: c.values,
          name: 'agentflow-configured-operation',
        });
        const rows = boundedJson(
          { rows: result.rows, rowCount: result.rowCount },
          65536,
        );
        if (
          result.rows.length > 100 ||
          JSON.stringify(rows).includes(secret.password)
        )
          throw new ExecutionError('PERMANENT', 'DATABASE_RESULT_REJECTED');
        signal.throwIfAborted();
        committing = policy.write;
        await client.query('COMMIT');
        return rows;
      } catch (error) {
        if (committing)
          throw new ExecutionError('UNCERTAIN', 'DATABASE_COMMIT_UNCERTAIN');
        if (error instanceof ExecutionError) throw error;
        throw new ExecutionError('PERMANENT', 'DATABASE_OPERATION_FAILED');
      } finally {
        signal.removeEventListener('abort', close);
        close();
        await closing;
        connections--;
      }
    },
  );
}
