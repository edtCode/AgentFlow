import { createHash, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { db, transaction } from '../../../packages/database/src/index.js';
import {
  dimension,
  embeddingConfig,
  mockEmbedding,
} from '../../../packages/ai-engine/src/rag/embedding.js';
import {
  searchKnowledge,
  searchOptions,
} from '../../../packages/ai-engine/src/rag/index.js';
import { AppError } from '../../../packages/shared/src/errors.js';
import { uuid, workflowSchema } from '../../../packages/shared/src/schemas.js';
import type { Engine } from '../../../packages/workflow-engine/src/index.js';
import { terminal } from '../../../packages/workflow-engine/src/state-machine/index.js';
import { membership } from './auth/index.js';
import { pagination } from './middleware/pagination.js';
import { isDemo } from '../../../packages/shared/src/deployment.js';

const collection = '/workspaces/:workspaceId/knowledge-bases';
const resource = `${collection}/:baseId`;
const docs = `${resource}/documents`;
const document = `${docs}/:documentId`;
export const baseCreate = z
  .strictObject({
    name: z.string().trim().min(1).max(100),
    ingestionVersionId: uuid,
    embedding: embeddingConfig,
    chunkSize: z.number().int().min(256).max(4096).default(1000),
    overlap: z.number().int().min(0).max(1024).default(100),
  })
  .refine((c) => c.overlap < c.chunkSize);
export const baseUpdate = z.strictObject({
  name: z.string().trim().min(1).max(100),
});
export const documentUpload = z.strictObject({
  filename: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u)
    .refine((v) => !v.includes('..')),
  mediaType: z.enum(['text/plain', 'text/markdown', 'application/pdf']),
  contentBase64: z.base64().min(4).max(245760),
  metadata: searchOptions.shape.metadata,
});
export const knowledgeSearch = z.strictObject({
  query: z.string().trim().min(1).max(2000).optional(),
  vector: z.array(z.number().finite()).length(dimension).optional(),
  embedding: z
    .strictObject({
      provider: z.enum(['mock', 'openai']),
      model: z.string().min(1).max(100),
    })
    .optional(),
  ...searchOptions.shape,
});
const baseSelect = {
  id: true,
  workspaceId: true,
  name: true,
  provider: true,
  model: true,
  dimension: true,
  chunkSize: true,
  overlap: true,
  versionId: true,
  workflowId: true,
  createdAt: true,
} as const;
const docSelect = {
  id: true,
  workspaceId: true,
  baseId: true,
  runId: true,
  filename: true,
  mediaType: true,
  metadata: true,
  version: true,
  createdAt: true,
  indexedAt: true,
  run: { select: { status: true } },
} as const;

export function knowledgeRouter(engine: Engine) {
  const r = Router();
  r.post(collection, async (req, res) => {
    const workspaceId = uuid.parse(req.params.workspaceId);
    const userId = String(res.locals.userId);
    const body = baseCreate.parse(req.body);
    if (isDemo() && body.embedding.provider !== 'mock')
      throw new AppError(403, 'DEMO_POLICY');
    const row = await transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM workspaces WHERE id=${workspaceId}::uuid FOR UPDATE`;
      await membership(tx, workspaceId, userId, 'ADMIN');
      if (
        isDemo() &&
        (await tx.knowledgeBase.count({ where: { workspaceId } })) >= 2
      )
        throw new AppError(429, 'DEMO_KNOWLEDGE_BASE_LIMIT');
      const version = await tx.workflowVersion.findFirst({
        where: {
          id: body.ingestionVersionId,
          workspaceId,
          workflow: { archivedAt: null },
        },
      });
      if (!version) throw new AppError(404, 'NOT_FOUND');
      const definition = workflowSchema.parse(version.definition);
      if (
        definition.nodes.length !== 2 ||
        !definition.nodes.some((n) => n.type === 'manual_trigger') ||
        !definition.nodes.some((n) => n.type === 'knowledge_ingest')
      )
        throw new AppError(400, 'INVALID_INGESTION_WORKFLOW');
      return tx.knowledgeBase.create({
        select: baseSelect,
        data: {
          workspaceId,
          workflowId: version.workflowId,
          versionId: version.id,
          name: body.name,
          provider: body.embedding.provider,
          model: body.embedding.model,
          dimension,
          chunkSize: body.chunkSize,
          overlap: body.overlap,
          ...(body.embedding.provider === 'openai' && {
            credential: body.embedding.credential,
          }),
        },
      });
    });
    res.status(201).json(row);
  });
  r.get(collection, async (req, res) => {
    const workspaceId = uuid.parse(req.params.workspaceId);
    await membership(db, workspaceId, String(res.locals.userId));
    const p = pagination(req);
    const direction = p.direction.sql === 'asc' ? 'asc' : 'desc';
    res.json(
      await db.knowledgeBase.findMany({
        where: { workspaceId },
        select: baseSelect,
        orderBy: [{ createdAt: direction }, { id: direction }],
        skip: p.offset,
        take: p.limit,
      }),
    );
  });
  r.get(resource, async (req, res) => {
    const workspaceId = uuid.parse(req.params.workspaceId),
      id = uuid.parse(req.params.baseId);
    await membership(db, workspaceId, String(res.locals.userId));
    const row = await db.knowledgeBase.findFirst({
      where: { workspaceId, id },
      select: baseSelect,
    });
    if (!row) throw new AppError(404, 'NOT_FOUND');
    res.json(row);
  });
  for (const method of ['patch', 'delete'] as const) {
    r[method](resource, async (req, res) => {
      const workspaceId = uuid.parse(req.params.workspaceId),
        id = uuid.parse(req.params.baseId);
      const result = await transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM workspaces WHERE id=${workspaceId}::uuid FOR UPDATE`;
        await membership(tx, workspaceId, String(res.locals.userId), 'ADMIN');
        const row = await tx.knowledgeBase.findFirst({
          where: { workspaceId, id },
          select: { id: true },
        });
        if (!row) throw new AppError(404, 'NOT_FOUND');
        if (method === 'delete') {
          await tx.knowledgeBase.delete({
            where: { id },
            select: { id: true },
          });
          return null;
        }
        return tx.knowledgeBase.update({
          where: { id },
          data: baseUpdate.parse(req.body),
          select: baseSelect,
        });
      });
      if (result) res.json(result);
      else res.status(204).end();
    });
  }
  r.post(docs, async (req, res) => {
    const workspaceId = uuid.parse(req.params.workspaceId),
      baseId = uuid.parse(req.params.baseId);
    const body = documentUpload.parse(req.body);
    const source = Buffer.from(body.contentBase64, 'base64');
    if (
      !source.length ||
      source.length > 184320 ||
      Object.keys(body.metadata ?? {}).length > 20
    )
      throw new AppError(400, 'DOCUMENT_LIMIT');
    if (
      body.mediaType === 'application/pdf'
        ? !source.subarray(0, 5).equals(Buffer.from('%PDF-'))
        : source.includes(0)
    )
      throw new AppError(400, 'DOCUMENT_INVALID_CONTENT');
    const sha256 = createHash('sha256').update(source).digest('hex');
    const result = await transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM workspaces WHERE id=${workspaceId}::uuid FOR UPDATE`;
      await membership(tx, workspaceId, String(res.locals.userId), 'ADMIN');
      const base = await tx.knowledgeBase.findFirst({
        where: { id: baseId, workspaceId },
        select: { versionId: true },
      });
      if (!base) throw new AppError(404, 'NOT_FOUND');
      const duplicate = await tx.knowledgeDocument.findUnique({
        where: { baseId_sha256: { baseId, sha256 } },
        select: docSelect,
      });
      if (duplicate) return { document: duplicate, duplicate: true };
      if (
        (await tx.knowledgeDocument.count({
          where: { baseId, workspaceId },
        })) >= (isDemo() ? 5 : 1000)
      )
        throw new AppError(429, 'KNOWLEDGE_DOCUMENT_LIMIT');
      const id = randomUUID();
      const run = await engine.startIn(
        tx,
        base.versionId,
        { documentId: id },
        `knowledge:${id}:1`,
      );
      const row = await tx.knowledgeDocument.create({
        select: docSelect,
        data: {
          id,
          workspaceId,
          baseId,
          runId: run.id,
          sha256,
          source,
          filename: body.filename,
          mediaType: body.mediaType,
          metadata: body.metadata ?? {},
        },
      });
      return { document: row, duplicate: false };
    });
    res.status(202).json(result);
  });
  r.get(docs, async (req, res) => {
    const workspaceId = uuid.parse(req.params.workspaceId),
      baseId = uuid.parse(req.params.baseId);
    await membership(db, workspaceId, String(res.locals.userId));
    const p = pagination(req);
    const direction = p.direction.sql === 'asc' ? 'asc' : 'desc';
    res.json(
      await db.knowledgeDocument.findMany({
        where: { workspaceId, baseId },
        select: docSelect,
        orderBy: [{ createdAt: direction }, { id: direction }],
        skip: p.offset,
        take: p.limit,
      }),
    );
  });
  r.get(document, async (req, res) => {
    const workspaceId = uuid.parse(req.params.workspaceId),
      baseId = uuid.parse(req.params.baseId);
    const id = uuid.parse(req.params.documentId);
    await membership(db, workspaceId, String(res.locals.userId));
    const row = await db.knowledgeDocument.findFirst({
      where: { workspaceId, baseId, id },
      select: docSelect,
    });
    if (!row) throw new AppError(404, 'NOT_FOUND');
    res.json(row);
  });
  for (const operation of ['retry', 'delete'] as const) {
    const method = operation === 'retry' ? 'post' : 'delete';
    const route: string =
      operation === 'retry' ? `${document}/retry` : document;
    r[method](route, async (req, res) => {
      const workspaceId = uuid.parse(req.params.workspaceId),
        baseId = uuid.parse(req.params.baseId);
      const id = uuid.parse(req.params.documentId);
      const result = await transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM workspaces WHERE id=${workspaceId}::uuid FOR UPDATE`;
        await membership(tx, workspaceId, String(res.locals.userId), 'ADMIN');
        const row = await tx.knowledgeDocument.findFirst({
          where: { workspaceId, baseId, id },
          select: {
            version: true,
            run: { select: { status: true } },
            base: { select: { versionId: true } },
          },
        });
        if (!row) throw new AppError(404, 'NOT_FOUND');
        if (operation === 'delete') {
          await tx.knowledgeDocument.delete({
            where: { id },
            select: { id: true },
          });
          return null;
        }
        if (!terminal.has(row.run.status))
          throw new AppError(409, 'DOCUMENT_INGESTION_ACTIVE');
        const version = row.version + 1;
        const run = await engine.startIn(
          tx,
          row.base.versionId,
          { documentId: id },
          `knowledge:${id}:${version}`,
        );
        await tx.knowledgeChunk.deleteMany({
          where: { documentId: id, baseId, workspaceId },
        });
        return tx.knowledgeDocument.update({
          where: { id },
          select: docSelect,
          data: { version, indexedAt: null, runId: run.id },
        });
      });
      if (result) res.status(202).json(result);
      else res.status(204).end();
    });
  }
  r.post(`${resource}/search`, async (req, res) => {
    const workspaceId = uuid.parse(req.params.workspaceId),
      baseId = uuid.parse(req.params.baseId);
    await membership(db, workspaceId, String(res.locals.userId));
    const base = await db.knowledgeBase.findFirst({
      where: { id: baseId, workspaceId },
      select: baseSelect,
    });
    if (!base) throw new AppError(404, 'NOT_FOUND');
    const body = knowledgeSearch.parse(req.body);
    const vector =
      body.query && base.provider === 'mock' && !body.vector
        ? mockEmbedding(body.query)
        : body.vector;
    if (
      !vector ||
      (!body.query &&
        (body.embedding?.provider !== base.provider ||
          body.embedding.model !== base.model)) ||
      (body.query &&
        (base.provider !== 'mock' || body.vector || body.embedding)) ||
      !vector.some((v) => Math.abs(v) >= 1e-8) ||
      vector.some((v) => Math.abs(v) > 1_000_000)
    )
      throw new AppError(400, 'EMBEDDING_MISMATCH');
    res.json(await searchKnowledge(workspaceId, baseId, base, vector, body));
  });
  return r;
}
