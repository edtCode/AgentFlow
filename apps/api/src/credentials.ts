import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { db, transaction } from '../../../packages/database/src/index.js';
import {
  credentialKind,
  credentialMetadata,
  encryptCredential,
} from '../../../packages/database/src/credentials.js';
import { AppError } from '../../../packages/shared/src/errors.js';
import { uuid } from '../../../packages/shared/src/schemas.js';
import { membership } from './auth/index.js';
import { pagination } from './middleware/pagination.js';
import { isDemo } from '../../../packages/shared/src/deployment.js';

const collection = '/workspaces/:workspaceId/credentials';
const resource = `${collection}/:credentialId`;
const fields = z
  .object({
    name: z.string().trim().min(1).max(100),
    workflowIds: z
      .array(uuid)
      .max(100)
      .refine((ids) => new Set(ids).size === ids.length),
    secret: z.record(z.string(), z.unknown()),
  })
  .strict();
export const credentialCreate = fields.extend({ kind: credentialKind });
export const credentialUpdate = fields.extend({
  version: z.number().int().min(1).max(2147483646),
});

export function credentialRouter() {
  const r = Router();
  r.get(collection, async (req, res) => {
    const workspaceId = uuid.parse(req.params.workspaceId);
    await membership(db, workspaceId, String(res.locals.userId), 'ADMIN');
    const p = pagination(req);
    const direction = p.direction.sql === 'asc' ? 'asc' : 'desc';
    res.json(
      await db.workspaceCredential.findMany({
        where: { workspaceId },
        select: credentialMetadata,
        orderBy: [{ createdAt: direction }, { id: direction }],
        skip: p.offset,
        take: p.limit,
      }),
    );
  });
  r.get(resource, async (req, res) => {
    const workspaceId = uuid.parse(req.params.workspaceId);
    const id = uuid.parse(req.params.credentialId);
    await membership(db, workspaceId, String(res.locals.userId), 'ADMIN');
    const row = await db.workspaceCredential.findFirst({
      where: { id, workspaceId },
      select: credentialMetadata,
    });
    if (!row) throw new AppError(404, 'NOT_FOUND');
    res.json(row);
  });
  for (const operation of ['create', 'update', 'revoke', 'delete'] as const) {
    const method = (
      {
        create: 'post',
        update: 'put',
        revoke: 'post',
        delete: 'delete',
      } as const
    )[operation];
    const route: string =
      operation === 'create'
        ? collection
        : operation === 'revoke'
          ? `${resource}/revoke`
          : resource;
    r[method](route, async (req, res) => {
      if (isDemo() && (operation === 'create' || operation === 'update'))
        throw new AppError(403, 'DEMO_POLICY');
      const workspaceId = uuid.parse(req.params.workspaceId);
      const id =
        operation === 'create'
          ? randomUUID()
          : uuid.parse(req.params.credentialId);
      const userId = String(res.locals.userId);
      const result = await transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM workspaces WHERE id=${workspaceId}::uuid FOR UPDATE`;
        await membership(tx, workspaceId, userId, 'ADMIN');
        const existing =
          operation === 'create'
            ? null
            : await tx.workspaceCredential.findFirst({
                where: { id, workspaceId },
                select: credentialMetadata,
              });
        if (operation !== 'create' && !existing)
          throw new AppError(404, 'NOT_FOUND');
        if (operation === 'update' && existing?.revokedAt)
          throw new AppError(409, 'CREDENTIAL_REVOKED');
        let row;
        if (operation === 'delete') {
          await tx.workspaceCredential.delete({
            where: { id },
            select: { id: true },
          });
        } else if (operation === 'revoke') {
          if (existing!.revokedAt) return existing;
          row = await tx.workspaceCredential.update({
            where: { id },
            select: credentialMetadata,
            data: {
              revokedAt: new Date(),
              updatedAt: new Date(),
              nonce: null,
              ciphertext: null,
              tag: null,
            },
          });
        } else {
          const body =
            operation === 'create'
              ? { ...credentialCreate.parse(req.body), version: 0 }
              : {
                  ...credentialUpdate.parse(req.body),
                  kind: credentialKind.parse(existing!.kind),
                };
          if (existing && existing.version !== body.version)
            throw new AppError(409, 'CREDENTIAL_VERSION_CONFLICT');
          const count = await tx.workflow.count({
            where: { workspaceId, id: { in: body.workflowIds } },
          });
          if (count !== body.workflowIds.length)
            throw new AppError(400, 'INVALID_REFERENCE');
          const identity = {
            id,
            workspaceId,
            kind: body.kind,
            version: body.version + 1,
            workflowIds: body.workflowIds,
          };
          const encrypted = encryptCredential(identity, body.secret);
          const data = {
            ...identity,
            ...encrypted,
            name: body.name,
            updatedAt: new Date(),
          };
          row = existing
            ? await tx.workspaceCredential.update({
                where: { id },
                data,
                select: credentialMetadata,
              })
            : await tx.workspaceCredential.create({
                data,
                select: credentialMetadata,
              });
        }
        await tx.auditLog.create({
          data: {
            workspaceId,
            userId,
            resourceId: id,
            action: `CREDENTIAL_${operation.toUpperCase()}`,
          },
        });
        return row;
      });
      if (operation === 'delete') res.status(204).end();
      else res.status(operation === 'create' ? 201 : 200).json(result);
    });
  }
  return r;
}
