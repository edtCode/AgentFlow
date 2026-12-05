import { readFileSync, readdirSync } from 'node:fs';
import argon2 from 'argon2';
import { z } from 'zod';
import { db, transaction } from '../src/index.js';
import { createRegistry } from '../../integrations/src/index.js';
import { validateWorkflow } from '../../workflow-engine/src/graph/index.js';
async function main() {
  const email = z
    .string()
    .email()
    .transform((v) => v.toLowerCase())
    .parse(process.env.SEED_EMAIL ?? 'developer@example.com');
  const password = z.string().min(12).max(128).parse(process.env.SEED_PASSWORD);
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  await transaction(async (tx) => {
    const user = await tx.user.upsert({
      where: { email },
      create: { email, passwordHash },
      update: {},
    });
    const previous = await tx.$queryRaw<
      { workspace_id: string }[]
    >`SELECT workspace_id FROM workspace_members WHERE user_id=${user.id}::uuid LIMIT 1`;
    if (previous.length) {
      console.log(
        'Development workspace already exists; seed left existing data unchanged.',
      );
      return;
    }
    const w = await tx.workspace.create({ data: { name: 'Development' } });
    await tx.workflowRecord.create({
      data: {
        workspaceId: w.id,
        key: 'ORD-1',
        value: {
          customer: 'synthetic',
          shipping: 'express',
          status: 'dispatched',
        },
      },
    });
    await tx.$executeRaw`INSERT INTO workspace_members VALUES (${w.id}::uuid,${user.id}::uuid,'OWNER')`;
    for (const filename of readdirSync('examples/workflows')
      .filter((s) => s.endsWith('.json'))
      .sort()) {
      const definition = validateWorkflow(
        JSON.parse(readFileSync(`examples/workflows/${filename}`, 'utf8')),
        createRegistry(),
      );
      const rows = await tx.$queryRaw<
        { id: string }[]
      >`INSERT INTO workflows(workspace_id,name,draft,latest_version) VALUES (${w.id}::uuid,${definition.name},${JSON.stringify(definition)}::jsonb,1) RETURNING id`;
      await tx.$executeRaw`INSERT INTO workflow_versions(workspace_id,workflow_id,version,definition) VALUES (${w.id}::uuid,${rows[0]!.id}::uuid,1,${JSON.stringify(definition)}::jsonb)`;
    }
    console.log({ email, workspaceId: w.id, workflows: 4 });
  });
}
void main()
  .finally(() => db.$disconnect())
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Seed failed');
    process.exitCode = 1;
  });
