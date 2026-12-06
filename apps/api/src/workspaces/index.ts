import { Router } from 'express';
import { z } from 'zod';
import { db, transaction } from '../../../../packages/database/src/index.js';
import { uuid } from '../../../../packages/shared/src/schemas.js';
import { AppError } from '../../../../packages/shared/src/errors.js';
import { membership } from '../auth/index.js';
import { pagination } from '../middleware/pagination.js';
import { isDemo } from '../../../../packages/shared/src/deployment.js';
const name = z.object({ name: z.string().min(1).max(200) }).strict();
const roleSchema = z.enum(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER']);
export function workspaceRouter() {
  const r = Router();
  r.post('/', async (req, res) => {
    const body = name.parse(req.body);
    const result = await transaction(async (tx) => {
      if (isDemo()) {
        await tx.$queryRaw`SELECT id FROM users WHERE id=${String(res.locals.userId)}::uuid FOR UPDATE`;
        const count = await tx.workspaceMember.count({
          where: { userId: String(res.locals.userId) },
        });
        if (count >= 1) throw new AppError(429, 'DEMO_WORKSPACE_LIMIT');
      }
      const w = await tx.workspace.create({ data: body });
      await tx.$executeRaw`INSERT INTO workspace_members VALUES (${w.id}::uuid,${String(res.locals.userId)}::uuid,'OWNER')`;
      return w;
    });
    res.status(201).json(result);
  });
  r.get('/', async (req, res) => {
    const p = pagination(req);
    res.json(
      await db.$queryRaw`SELECT w.* FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id WHERE m.user_id=${String(res.locals.userId)}::uuid ORDER BY w.created_at ${p.direction},w.id ${p.direction} LIMIT ${p.limit} OFFSET ${p.offset}`,
    );
  });
  r.get('/:workspaceId', async (req, res) => {
    const id = uuid.parse(req.params.workspaceId);
    await membership(db, id, String(res.locals.userId));
    res.json(await db.workspace.findUnique({ where: { id } }));
  });
  r.patch('/:workspaceId', async (req, res) => {
    const id = uuid.parse(req.params.workspaceId);
    const b = z
      .object({
        name: z.string().min(1).max(200).optional(),
        concurrency: z.number().int().min(1).max(100).optional(),
        maxRuns: z.number().int().min(1).max(10000).optional(),
      })
      .strict()
      .parse(req.body);
    if (isDemo() && (b.concurrency !== undefined || b.maxRuns !== undefined))
      throw new AppError(403, 'DEMO_POLICY');
    const role = await membership(db, id, String(res.locals.userId), 'ADMIN');
    if (
      (b.concurrency !== undefined || b.maxRuns !== undefined) &&
      role !== 'OWNER'
    )
      throw new AppError(403, 'FORBIDDEN');
    res.json(await db.workspace.update({ where: { id }, data: b }));
  });
  r.get('/:workspaceId/members', async (req, res) => {
    const id = uuid.parse(req.params.workspaceId);
    const p = pagination(req);
    await membership(db, id, String(res.locals.userId));
    res.json(
      await db.$queryRaw`SELECT m.user_id,m.role,u.email FROM workspace_members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=${id}::uuid ORDER BY m.user_id ${p.direction} LIMIT ${p.limit} OFFSET ${p.offset}`,
    );
  });
  r.post('/:workspaceId/members', async (req, res) => {
    if (isDemo()) throw new AppError(403, 'DEMO_POLICY');
    const id = uuid.parse(req.params.workspaceId);
    const b = z.object({ userId: uuid, role: roleSchema }).parse(req.body);
    await transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM workspaces WHERE id=${id}::uuid FOR UPDATE`;
      const role = await membership(tx, id, String(res.locals.userId), 'ADMIN');
      if (b.role === 'OWNER' && role !== 'OWNER')
        throw new AppError(403, 'FORBIDDEN');
      await tx.$executeRaw`INSERT INTO workspace_members VALUES (${id}::uuid,${b.userId}::uuid,${b.role})`;
      await tx.$executeRaw`INSERT INTO audit_logs(workspace_id,user_id,action,resource_id) VALUES (${id}::uuid,${String(res.locals.userId)}::uuid,'MEMBER_ADDED',${b.userId}::uuid)`;
    });
    res.status(201).json({ added: true });
  });
  for (const method of ['patch', 'delete'] as const)
    r[method]('/:workspaceId/members/:userId', async (req, res) => {
      if (isDemo()) throw new AppError(403, 'DEMO_POLICY');
      const id = uuid.parse(req.params.workspaceId),
        target = uuid.parse(req.params.userId);
      const newRole =
        method === 'patch' ? roleSchema.parse(req.body.role) : null;
      await transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM workspaces WHERE id=${id}::uuid FOR UPDATE`;
        const actor = await membership(
          tx,
          id,
          String(res.locals.userId),
          'ADMIN',
        );
        const old = await membership(tx, id, target);
        if (
          (old === 'OWNER' ||
            newRole === 'OWNER' ||
            old === 'ADMIN' ||
            newRole === 'ADMIN') &&
          actor !== 'OWNER'
        )
          throw new AppError(403, 'FORBIDDEN');
        if (old === 'OWNER' && newRole !== 'OWNER') {
          const owners = await tx.$queryRaw<
            { count: bigint }[]
          >`SELECT count(*) FROM workspace_members WHERE workspace_id=${id}::uuid AND role='OWNER'`;
          if (Number(owners[0]!.count) <= 1)
            throw new AppError(409, 'LAST_OWNER');
        }
        if (newRole)
          await tx.$executeRaw`UPDATE workspace_members SET role=${newRole} WHERE workspace_id=${id}::uuid AND user_id=${target}::uuid`;
        else
          await tx.$executeRaw`DELETE FROM workspace_members WHERE workspace_id=${id}::uuid AND user_id=${target}::uuid`;
        await tx.$executeRaw`INSERT INTO audit_logs(workspace_id,user_id,action,resource_id) VALUES (${id}::uuid,${String(res.locals.userId)}::uuid,'MEMBER_CHANGED',${target}::uuid)`;
      });
      res.status(204).end();
    });
  return r;
}
