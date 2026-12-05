import { z } from 'zod';
import { db, transaction } from '../../../database/src/index.js';
import { ExecutionError } from '../../../shared/src/errors.js';
import { boundedJson, uuid, type Json } from '../../../shared/src/schemas.js';
import { lockOwnedExecution } from '../../../workflow-engine/src/context/ownership.js';
import type {
  ExecutionContext,
  NodeExecutor,
  Registry,
} from '../../../workflow-engine/src/registry/index.js';
import { generate, llmConfig } from '../llm/index.js';
import { chunkPages, extractText } from './documents.js';
import {
  dimension,
  embed,
  embeddingConfig,
  vectorParameter,
} from './embedding.js';

export const searchOptions = z.strictObject({
  topK: z.number().int().min(1).max(10).default(4),
  minSimilarity: z.number().min(0).max(1).default(0.25),
  metadata: z
    .record(
      z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/),
      z.union([z.string().max(128), z.number().finite(), z.boolean()]),
    )
    .optional(),
});
type SearchOptions = z.output<typeof searchOptions>;
type Source = {
  chunkId: string;
  documentId: string;
  version: number;
  filename: string;
  page: number | null;
  offset: number;
  text: string;
  similarity: number;
};

export async function searchKnowledge(
  workspaceId: string,
  baseId: string,
  identity: { provider: string; model: string },
  vector: unknown,
  options: SearchOptions,
) {
  const parameter = vectorParameter(vector);
  return db.$queryRaw<Source[]>`
    SELECT c.id AS "chunkId", d.id AS "documentId", c.version, d.filename, c.page,
      c.text_offset AS "offset", c.text, 1 - (c.embedding <=> ${parameter}::vector) AS similarity
    FROM knowledge_chunks c
    JOIN knowledge_documents d ON d.id=c.document_id AND d.version=c.version
    JOIN knowledge_bases b ON b.id=d.base_id AND b.workspace_id=d.workspace_id
    WHERE c.workspace_id=${workspaceId}::uuid AND c.base_id=${baseId}::uuid AND d.indexed_at IS NOT NULL
      AND b.provider=${identity.provider} AND b.model=${identity.model} AND b.dimension=${dimension}
      AND d.metadata @> ${JSON.stringify(options.metadata ?? {})}::jsonb
      AND 1 - (c.embedding <=> ${parameter}::vector) >= ${options.minSimilarity}
    ORDER BY c.embedding <=> ${parameter}::vector, c.id LIMIT ${options.topK}`;
}

async function ingest(ctx: ExecutionContext) {
  const document = await db.knowledgeDocument.findFirst({
    where: {
      runId: ctx.runId,
      workspaceId: ctx.workspaceId,
      base: { versionId: ctx.versionId },
    },
    include: { base: true },
  });
  if (!document)
    throw new ExecutionError('PERMANENT', 'DOCUMENT_INGESTION_NOT_AUTHORIZED');
  if (document.indexedAt)
    return { documentId: document.id, version: document.version };
  const { base } = document;
  const configuration = embeddingConfig.parse({
    provider: base.provider,
    model: base.model,
    ...(base.credential && { credential: base.credential }),
  });
  const pages = await extractText(
    document.source,
    document.mediaType,
    ctx.signal,
  );
  const chunks = chunkPages(pages, base.chunkSize, base.overlap);
  const embeddings: number[][] = [];
  for (let i = 0; i < chunks.length; i += 4) {
    embeddings.push(
      ...(await embed(
        ctx,
        configuration,
        chunks.slice(i, i + 4).map((c) => c.text),
        `ingest:${i}`,
        { id: document.id, version: document.version },
      )),
    );
  }
  await transaction(async (tx) => {
    await lockOwnedExecution(tx, ctx);
    const current = await tx.knowledgeDocument.findFirst({
      where: {
        id: document.id,
        workspaceId: ctx.workspaceId,
        runId: ctx.runId,
        version: document.version,
      },
      select: { indexedAt: true },
    });
    if (!current)
      throw new ExecutionError('CANCELLED', 'DOCUMENT_INGESTION_SUPERSEDED');
    if (current.indexedAt) return;
    for (const [index, chunk] of chunks.entries())
      await tx.$executeRaw`
        INSERT INTO knowledge_chunks(document_id,base_id,workspace_id,version,chunk_index,text_offset,page,text,embedding)
        VALUES (${document.id}::uuid,${base.id}::uuid,${ctx.workspaceId}::uuid,${document.version},
          ${index},${chunk.offset},${chunk.page ?? null},${chunk.text},${vectorParameter(embeddings[index])}::vector)`;
    await tx.knowledgeDocument.update({
      where: { id: document.id },
      data: { indexedAt: new Date() },
    });
  });
  return { documentId: document.id, version: document.version };
}

const query = z.strictObject({
  knowledgeBaseId: uuid,
  query: z.string().min(1).max(2000).optional(),
  search: searchOptions.default({ topK: 4, minSimilarity: 0.25 }),
  credential: embeddingConfig.options[1].shape.credential.optional(),
});

async function retrieve(
  input: Json,
  config: z.output<typeof query>,
  ctx: ExecutionContext,
) {
  const base = await db.knowledgeBase.findFirst({
    where: { id: config.knowledgeBaseId, workspaceId: ctx.workspaceId },
  });
  if (!base)
    throw new ExecutionError('PERMANENT', 'KNOWLEDGE_BASE_UNAVAILABLE');
  const parsed = embeddingConfig.safeParse({
    provider: base.provider,
    model: base.model,
    ...(config.credential && { credential: config.credential }),
  });
  if (!parsed.success)
    throw new ExecutionError('PERMANENT', 'EMBEDDING_CONFIGURATION_REQUIRED');
  const text =
    config.query ?? (typeof input === 'string' ? input : JSON.stringify(input));
  const [vector] = await embed(ctx, parsed.data, [text], 'query-embedding');
  return searchKnowledge(
    ctx.workspaceId,
    base.id,
    parsed.data,
    vector,
    config.search,
  );
}

export function registerKnowledgeNodes(registry: Registry) {
  function add<C>(
    type: string,
    schema: z.ZodType<C>,
    execute: NodeExecutor<C>['execute'],
  ) {
    registry.register({
      type,
      validate: (v) => schema.parse(v),
      execute,
      safeToRetry: () => true,
      metadata: {
        description: type.replaceAll('_', ' '),
        ports: ['default'],
        config: boundedJson(z.toJSONSchema(schema, { io: 'input' })) as Record<
          string,
          Json
        >,
      },
    });
  }
  add('knowledge_ingest', z.strictObject({}), async (_input, _config, ctx) => ({
    output: await ingest(ctx),
  }));
  add('document_text', z.strictObject({}), async (input, _config, ctx) => {
    const raw = z
      .object({
        mediaType: z.enum(['text/plain', 'text/markdown', 'application/pdf']),
        contentBase64: z.base64().min(4).max(245760),
      })
      .safeParse(input);
    if (!raw.success)
      throw new ExecutionError('PERMANENT', 'DOCUMENT_INVALID_CONTENT');
    const source = Buffer.from(raw.data.contentBase64, 'base64');
    if (
      raw.data.mediaType === 'application/pdf' &&
      !source.subarray(0, 5).equals(Buffer.from('%PDF-'))
    )
      throw new ExecutionError('PERMANENT', 'DOCUMENT_INVALID_CONTENT');
    const sections = await extractText(source, raw.data.mediaType, ctx.signal);
    const text = sections
      .map((page) => page.text)
      .join('\n')
      .trim()
      .replaceAll('\u0000', '');
    if (!text || Buffer.byteLength(text) > 12000)
      throw new ExecutionError('PERMANENT', 'DOCUMENT_TEXT_LIMIT');
    return { output: { text } };
  });
  add(
    'embedding',
    z.strictObject({
      embedding: embeddingConfig,
      text: z.string().min(1).max(2000).optional(),
    }),
    async (input, c, ctx) => ({
      output: {
        model: c.embedding.model,
        provider: c.embedding.provider,
        dimension,
        vector: (
          await embed(
            ctx,
            c.embedding,
            [
              c.text ??
                (typeof input === 'string' ? input : JSON.stringify(input)),
            ],
            'embedding',
          )
        )[0]!,
      },
    }),
  );
  add('knowledge_search', query, async (input, c, ctx) => ({
    output: await retrieve(input, c, ctx),
  }));
  add(
    'rag_response',
    query.extend({ llm: llmConfig }),
    async (input, c, ctx) => {
      const candidates = await retrieve(input, c, ctx);
      if (candidates.length === 0)
        return {
          output: {
            status: 'INSUFFICIENT_EVIDENCE',
            answer: null,
            citations: [],
          },
        };
      const sources = candidates.slice(0, 5).map(({ text, ...citation }) => ({
        ...citation,
        text: text.slice(0, 1200),
      }));
      const answer = await generate(
        ctx,
        c.llm,
        {
          question:
            c.query ??
            (typeof input === 'string' ? input : JSON.stringify(input)),
          sources: sources.map(({ chunkId, text }) => ({ chunkId, text })),
        },
        'rag-generation',
        `${c.llm.prompt}\nBase your answer only on the supplied evidence. Indicate when the evidence does not answer the question.`,
      );
      return {
        output: {
          status: 'ANSWERED',
          answer,
          citations: sources.map(({ text: _text, ...citation }) => citation),
        },
      };
    },
  );
}
