import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { execFileSync } from 'node:child_process';
import {
  db,
  transaction,
  configureDatabase,
} from '../../packages/database/src/index.js';
import { createApplicationRegistry } from '../../packages/integrations/src/index.js';
import { Engine } from '../../packages/workflow-engine/src/index.js';
import { basic } from '../fixtures/workflow.js';
import type { Workflow } from '../../packages/shared/src/schemas.js';
let container: StartedPostgreSqlContainer | undefined;
export async function setup() {
  if (!process.env.TEST_DATABASE_URL) {
    container = await new PostgreSqlContainer('pgvector/pgvector:pg16').start();
    process.env.TEST_DATABASE_URL = container.getConnectionUri();
  }
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  await configureDatabase(process.env.DATABASE_URL!);
  process.env.JWT_SECRET = 'test-secret-must-be-at-least-32-characters';
  process.env.WEBHOOK_SECRET = 'test-webhook-secret-at-least-32-characters';
  execFileSync(
    process.execPath,
    [
      'node_modules/prisma/build/index.js',
      'migrate',
      'deploy',
      '--schema',
      'packages/database/prisma/schema.prisma',
    ],
    { env: process.env, stdio: 'pipe', timeout: 30000 },
  );
  await db.$connect();
}
export async function reset() {
  await db.$executeRawUnsafe('TRUNCATE workspaces,users CASCADE');
}
export async function teardown() {
  await db.$disconnect();
  if (container) {
    await container.stop();
    delete process.env.TEST_DATABASE_URL;
    container = undefined;
  }
}
export async function fixture(definition: Workflow = basic()) {
  const result = await transaction(async (tx) => {
    const w = await tx.workspace.create({ data: { name: 'Integration' } });
    const workflows = await tx.$queryRaw<
      { id: string }[]
    >`INSERT INTO workflows(workspace_id,name,draft,latest_version) VALUES (${w.id}::uuid,'Integration',${JSON.stringify(definition)}::jsonb,1) RETURNING id`;
    const versions = await tx.$queryRaw<
      { id: string }[]
    >`INSERT INTO workflow_versions(workspace_id,workflow_id,version,definition) VALUES (${w.id}::uuid,${workflows[0]!.id}::uuid,1,${JSON.stringify(definition)}::jsonb) RETURNING id`;
    return {
      workspaceId: w.id,
      workflowId: workflows[0]!.id,
      versionId: versions[0]!.id,
    };
  });
  return {
    ...result,
    engine: new Engine(createApplicationRegistry(), { leaseMs: 1000 }),
  };
}
