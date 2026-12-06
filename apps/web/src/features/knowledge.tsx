import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Database, FileText } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useWorkspace } from '../app/workspace';
import { useCommand } from '../components/command';
import {
  Button,
  Empty,
  Json,
  Loading,
  Modal,
  Page,
  Problem,
  Status,
  formError,
} from '../components/ui';
import { api, pages, type Schema } from '../lib/api';
import { date } from '../lib/format';
import { useVersions } from './versions';
import type { Definition } from './graph';

const documentSize = 180 * 1024;
const fileTypes = {
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  pdf: 'application/pdf',
} as const;
export async function uploadBody(
  file: File,
): Promise<Schema<'DocumentUpload'>> {
  if (file.size === 0 || file.size > documentSize)
    throw formError('Choose a nonempty file at most 180 KiB.');
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,127}$/u.test(file.name))
    throw formError(
      'Use a filename with up to 128 letters, numbers, spaces, dots, underscores or hyphens, starting with a letter or number.',
    );
  const extension = file.name.split('.').at(-1)?.toLowerCase() ?? '';
  const mediaType = fileTypes[extension as keyof typeof fileTypes];
  if (
    !mediaType ||
    (file.type &&
      file.type !== mediaType &&
      file.type !== 'application/octet-stream' &&
      !(mediaType === 'text/markdown' && file.type === 'text/plain'))
  )
    throw formError('Choose a plain text, Markdown, or text-based PDF file.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (
    mediaType === 'application/pdf' &&
    new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-'
  )
    throw formError('This file does not have a PDF header.');
  let binary = '';
  for (let index = 0; index < bytes.length; index += 8192)
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
  return { filename: file.name, mediaType, contentBase64: btoa(binary) };
}
export function useBases(workspaceId: string) {
  return useQuery({
    queryKey: ['workspace', workspaceId, 'knowledge-bases'],
    queryFn: ({ signal }) =>
      pages((offset) =>
        api('/api/v1/workspaces/{workspaceId}/knowledge-bases', 'get', {
          params: { workspaceId },
          signal,
          query: { limit: 100, offset },
        }),
      ),
  });
}
export default function Knowledge() {
  const { id, can } = useWorkspace();
  const bases = useBases(id);
  const [creating, setCreating] = useState(false);
  return (
    <Page
      title="Knowledge bases"
      description="Index workspace documents and inspect the sources a workflow can retrieve."
      actions={
        can('ADMIN') && (
          <Button variant="primary" onClick={() => setCreating(true)}>
            Create knowledge base
          </Button>
        )
      }
    >
      <Problem error={bases.error} />
      {bases.isPending && <Loading />}
      {bases.data?.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Knowledge base</th>
                <th>Embedding model</th>
                <th>Chunk size</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {bases.data.map((base) => (
                <tr key={base.id}>
                  <td>
                    <Link to={String(base.id)}>{base.name}</Link>
                  </td>
                  <td>
                    {base.provider} · {base.model}
                  </td>
                  <td>
                    {base.chunkSize} · overlap {base.overlap}
                  </td>
                  <td>{date(base.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        bases.data && (
          <Empty title="No knowledge bases" icon={Database}>
            Import and publish the{' '}
            <Link to="../templates?template=ingestion">
              knowledge ingestion template
            </Link>{' '}
            to create a base.
          </Empty>
        )
      )}
      {creating && <CreateBase close={() => setCreating(false)} />}
    </Page>
  );
}
function CreateBase({ close }: { close: () => void }) {
  const { id } = useWorkspace();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [workflowId, setWorkflow] = useState('');
  const [provider, setProvider] = useState<'mock' | 'openai'>('mock');
  const command = useCommand<void>();
  const options = useQuery({
    queryKey: ['workspace', id, 'workflow-options'],
    queryFn: ({ signal }) =>
      pages((offset) =>
        api('/api/v1/workspaces/{workspaceId}/workflows', 'get', {
          params: { workspaceId: id },
          signal,
          query: { limit: 100, offset },
        }),
      ),
  });
  const versions = useVersions(id, workflowId, !!workflowId);
  const valid = versions.data?.filter((item) => {
    const nodes = (item.definition as Definition | undefined)?.nodes;
    return (
      nodes?.length === 2 &&
      nodes.some((node) => node.type === 'knowledge_ingest') &&
      nodes.some((node) => node.type === 'manual_trigger')
    );
  });
  const credentials = useQuery({
    queryKey: ['workspace', id, 'credentials'],
    enabled: provider === 'openai',
    queryFn: ({ signal }) =>
      pages((offset) =>
        api('/api/v1/workspaces/{workspaceId}/credentials', 'get', {
          params: { workspaceId: id },
          signal,
          query: { limit: 100, offset },
        }),
      ),
  });
  return (
    <Modal
      title="Create knowledge base"
      description="Pin the base to a published version of the dedicated ingestion workflow."
      onClose={close}
      locked={command.pending}
    >
      <Link to={`/w/${id}/templates?template=ingestion`}>
        Open the knowledge ingestion template
      </Link>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          void command.run(async () => {
            let embedding: Schema<'KnowledgeBaseCreate'>['embedding'] = {
              provider: 'mock',
              model: 'hash-words-v1',
            };
            if (provider === 'openai') {
              const credential = credentials.data?.find(
                (item) => item.id === data.get('credential'),
              );
              if (!credential?.id || !credential.version)
                throw formError(
                  'Choose an active embedding credential granted to the ingestion workflow.',
                );
              embedding = {
                provider,
                model: String(data.get('model')),
                credential: { id: credential.id, version: credential.version },
              };
            }
            const chunkSize = Number(data.get('chunkSize'));
            const overlap = Number(data.get('overlap'));
            if (overlap >= chunkSize)
              throw formError(
                'Chunk overlap must be smaller than the chunk size.',
              );
            const body = {
              name: String(data.get('name')).trim(),
              ingestionVersionId: String(data.get('version')),
              embedding,
              chunkSize,
              overlap,
            };
            const created = await api(
              '/api/v1/workspaces/{workspaceId}/knowledge-bases',
              'post',
              { params: { workspaceId: id }, body },
            );
            await cache.invalidateQueries({
              queryKey: ['workspace', id, 'knowledge-bases'],
            });
            navigate(`/w/${id}/knowledge/${created.id}`);
          });
        }}
      >
        <label>
          Name
          <input name="name" required maxLength={100} />
        </label>
        <label>
          Ingestion workflow
          <select
            required
            value={workflowId}
            onChange={(event) => setWorkflow(event.target.value)}
          >
            <option value="">Choose published workflow</option>
            {options.data
              ?.filter((item) => item.latest_version)
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
          </select>
        </label>
        <label>
          Ingestion version
          <select key={workflowId} name="version" required defaultValue="">
            <option value="">Choose ingestion version</option>
            {valid?.map((item) => (
              <option key={item.id} value={item.id}>
                Version {item.version}
              </option>
            ))}
          </select>
        </label>
        {valid?.length === 0 && workflowId && (
          <small>
            This workflow has no compatible published ingestion version.
          </small>
        )}
        <label>
          Embedding provider
          <select
            value={provider}
            onChange={(event) =>
              setProvider(event.target.value as 'mock' | 'openai')
            }
          >
            <option value="mock">Mock · hash-words-v1</option>
            <option value="openai">OpenAI embedding</option>
          </select>
        </label>
        {provider === 'openai' && (
          <>
            <label>
              Compatible model ID
              <input required name="model" />
            </label>
            <label>
              Embedding credential
              <select required name="credential" defaultValue="">
                <option value="">Choose credential</option>
                {credentials.data
                  ?.filter(
                    (item) =>
                      item.kind === 'embedding' &&
                      !item.revokedAt &&
                      item.workflowIds?.includes(workflowId),
                  )
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · v{item.version}
                    </option>
                  ))}
              </select>
            </label>
          </>
        )}
        <label>
          Chunk size
          <input
            required
            type="number"
            name="chunkSize"
            min={256}
            max={4096}
            defaultValue={1000}
          />
        </label>
        <label>
          Chunk overlap
          <input
            required
            type="number"
            name="overlap"
            min={0}
            max={1024}
            defaultValue={100}
          />
        </label>
        <Problem
          error={
            command.error ||
            options.error ||
            versions.error ||
            credentials.error
          }
        />
        <Button
          type="submit"
          variant="primary"
          disabled={command.pending || !valid?.length}
        >
          Create knowledge base
        </Button>
      </form>
    </Modal>
  );
}

const documentRoute =
  '/api/v1/workspaces/{workspaceId}/knowledge-bases/{baseId}/documents' as const;
export function KnowledgeDetails() {
  const { id, can } = useWorkspace();
  const { baseId = '' } = useParams();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const params = { workspaceId: id, baseId };
  const baseKey = ['workspace', id, 'knowledge', baseId];
  const docKey = [...baseKey, 'documents'];
  const base = useQuery({
    queryKey: baseKey,
    queryFn: ({ signal }) =>
      api('/api/v1/workspaces/{workspaceId}/knowledge-bases/{baseId}', 'get', {
        params,
        signal,
      }),
  });
  const documents = useQuery({
    queryKey: docKey,
    enabled: !!base.data,
    queryFn: ({ signal }) =>
      pages((offset) =>
        api(documentRoute, 'get', {
          params,
          signal,
          query: { limit: 100, offset },
        }),
      ),
    refetchInterval: (query) =>
      query.state.data?.some((item) =>
        ['QUEUED', 'RUNNING', 'WAITING'].includes(item.run?.status ?? ''),
      )
        ? 1800
        : false,
  });
  const [selected, setSelected] = useState('');
  const detail = useQuery({
    queryKey: [...docKey, selected],
    enabled: !!selected,
    queryFn: ({ signal }) =>
      api(`${documentRoute}/{documentId}`, 'get', {
        params: { ...params, documentId: selected },
        signal,
      }),
  });
  const command = useCommand<void>();
  const upload = useCommand<Schema<'DocumentAccepted'>>();
  const search = useCommand<Schema<'KnowledgeSource'>[]>();
  const refresh = async () => {
    await cache.invalidateQueries({ queryKey: docKey });
  };
  const mock = base.data?.provider === 'mock';
  return (
    <Page
      title={base.data?.name ?? 'Knowledge base'}
      description="Manage ingestion and inspect matching indexed excerpts."
      actions={
        <Link className="button" to={`/w/${id}/knowledge`}>
          All knowledge bases
        </Link>
      }
    >
      <Problem error={base.error || documents.error || command.error} />
      {base.isPending && <Loading />}
      {base.data && (
        <>
          <section className="panel stack">
            <h2>Configuration</h2>
            <p>
              Embedding:{' '}
              <code>
                {base.data.provider} / {base.data.model}
              </code>{' '}
              · {base.data.dimension} dimensions
            </p>
            <p>
              Ingestion version: <code>{base.data.versionId}</code>
            </p>
            {can('ADMIN') && (
              <form
                className="actions"
                key={base.data.name}
                onSubmit={(event) => {
                  event.preventDefault();
                  const name = String(
                    new FormData(event.currentTarget).get('name'),
                  ).trim();
                  void command.run(async () => {
                    await api(
                      '/api/v1/workspaces/{workspaceId}/knowledge-bases/{baseId}',
                      'patch',
                      { params, body: { name } },
                    );
                    await Promise.all([
                      cache.invalidateQueries({ queryKey: baseKey }),
                      cache.invalidateQueries({
                        queryKey: ['workspace', id, 'knowledge-bases'],
                      }),
                    ]);
                  });
                }}
              >
                <label>
                  Name
                  <input
                    name="name"
                    required
                    maxLength={100}
                    defaultValue={base.data.name}
                  />
                </label>
                <Button type="submit" disabled={command.pending}>
                  Rename base
                </Button>
                <Button
                  variant="danger"
                  disabled={command.pending}
                  onClick={() => {
                    if (
                      window.confirm(
                        'Delete this knowledge base and all its documents and chunks?',
                      )
                    )
                      void command.run(async () => {
                        await api(
                          '/api/v1/workspaces/{workspaceId}/knowledge-bases/{baseId}',
                          'delete',
                          { params },
                        );
                        await cache.invalidateQueries({
                          queryKey: ['workspace', id, 'knowledge-bases'],
                        });
                        navigate(`/w/${id}/knowledge`);
                      });
                  }}
                >
                  Delete base
                </Button>
              </form>
            )}
          </section>
          <section className="panel stack">
            <h2>Documents</h2>
            {can('ADMIN') && (
              <form
                className="form"
                onSubmit={(event) => {
                  event.preventDefault();
                  const form = event.currentTarget;
                  const file = new FormData(form).get('document');
                  void upload.run(async () => {
                    if (!(file instanceof File))
                      throw formError('Choose a document.');
                    const result = await api(documentRoute, 'post', {
                      params,
                      body: await uploadBody(file),
                    });
                    form.reset();
                    await refresh();
                    return result;
                  });
                }}
              >
                <label>
                  Document file
                  <input
                    type="file"
                    required
                    name="document"
                    accept=".txt,.md,.markdown,.pdf,text/plain,text/markdown,application/pdf"
                  />
                </label>
                <small>
                  Up to 180 KiB. PDFs must contain extractable text.
                </small>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={upload.pending}
                >
                  Upload and ingest
                </Button>
                <Problem error={upload.error} />
                {upload.result && (
                  <p role="status">
                    {upload.result.duplicate
                      ? 'This document already exists.'
                      : 'Document accepted for ingestion.'}
                  </p>
                )}
              </form>
            )}
            {documents.isPending && <Loading />}
            {documents.data?.length ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>File</th>
                      <th>Ingestion run</th>
                      <th>Indexed at</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {documents.data.map((item) => (
                      <tr key={item.id}>
                        <td>
                          <Button
                            variant="ghost"
                            onClick={() => setSelected(item.id ?? '')}
                          >
                            {item.filename}
                          </Button>
                          <small> v{item.version}</small>
                        </td>
                        <td>
                          <Link to={`/w/${id}/runs/${item.runId}`}>
                            <Status value={item.run?.status} />
                          </Link>
                        </td>
                        <td>{date(item.indexedAt)}</td>
                        <td>
                          <div className="actions">
                            {can('ADMIN') && item.id && (
                              <>
                                {[
                                  'FAILED',
                                  'CANCELLED',
                                  'REQUIRES_RECONCILIATION',
                                ].includes(item.run?.status ?? '') && (
                                  <Button
                                    disabled={command.pending}
                                    onClick={() => {
                                      void command.run(async () => {
                                        await api(
                                          `${documentRoute}/{documentId}/retry`,
                                          'post',
                                          {
                                            params: {
                                              ...params,
                                              documentId: item.id!,
                                            },
                                          },
                                        );
                                        await refresh();
                                      });
                                    }}
                                  >
                                    Retry ingestion
                                  </Button>
                                )}
                                <Button
                                  variant="danger"
                                  disabled={command.pending}
                                  onClick={() => {
                                    if (
                                      window.confirm(
                                        `Delete ${item.filename} and its indexed chunks?`,
                                      )
                                    )
                                      void command.run(async () => {
                                        await api(
                                          `${documentRoute}/{documentId}`,
                                          'delete',
                                          {
                                            params: {
                                              ...params,
                                              documentId: item.id!,
                                            },
                                          },
                                        );
                                        await refresh();
                                      });
                                  }}
                                >
                                  Delete
                                </Button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              documents.data && (
                <Empty title="No documents uploaded" icon={FileText}>
                  Upload a text-based document to start ingestion.
                </Empty>
              )
            )}
          </section>
          <section className="panel stack">
            <h2>Semantic retrieval</h2>
            <p className="muted">
              {mock
                ? 'Search the mock embeddings for indexed passages.'
                : 'For server-side text embedding, use the knowledge_search node with this base. This form accepts only a compatible model-tagged vector.'}
            </p>
            <form
              className="form"
              onSubmit={(event) => {
                event.preventDefault();
                const data = new FormData(event.currentTarget);
                void search.run(async () => {
                  let body: Schema<'KnowledgeSearch'>;
                  if (mock)
                    body = {
                      query: String(data.get('query')).trim(),
                      topK: 5,
                      minSimilarity: 0.2,
                    };
                  else {
                    let vector: unknown;
                    try {
                      vector = JSON.parse(String(data.get('query')));
                    } catch {
                      throw formError('Enter a JSON array of numbers.');
                    }
                    if (
                      !Array.isArray(vector) ||
                      vector.length !== base.data?.dimension ||
                      !vector.every(
                        (value) =>
                          typeof value === 'number' && Number.isFinite(value),
                      )
                    )
                      throw formError(
                        `Enter exactly ${base.data?.dimension} finite numbers.`,
                      );
                    body = {
                      vector,
                      embedding: {
                        provider: 'openai',
                        model: base.data?.model ?? '',
                      },
                      topK: 5,
                      minSimilarity: 0.2,
                    };
                  }
                  return api(
                    '/api/v1/workspaces/{workspaceId}/knowledge-bases/{baseId}/search',
                    'post',
                    { params, body },
                  );
                });
              }}
            >
              <label>
                {mock ? 'Search text' : 'Query vector JSON'}
                <textarea
                  name="query"
                  rows={3}
                  maxLength={mock ? 2000 : undefined}
                  required
                />
              </label>
              <Button type="submit" disabled={search.pending}>
                Search indexed sources
              </Button>
            </form>
            <Problem error={search.error} />
            {search.result?.length === 0 && (
              <Empty title="Insufficient evidence">
                No indexed chunks met the similarity threshold.
              </Empty>
            )}
            {search.result?.map((item) => (
              <article className="knowledge-source" key={item.chunkId}>
                <h3>
                  {item.filename} · v{item.version}
                </h3>
                <p>
                  Page {item.page ?? '—'} · text offset {item.offset} ·
                  similarity {item.similarity?.toFixed(3)}
                </p>
                <code>{item.chunkId}</code>
                <blockquote>{item.text}</blockquote>
              </article>
            ))}
          </section>
        </>
      )}
      {selected && (
        <Modal
          title={detail.data?.filename ?? 'Document details'}
          description="Persisted ingestion and indexing metadata."
          onClose={() => setSelected('')}
        >
          <Problem error={detail.error} />
          {detail.isPending && <Loading />}
          <Json value={detail.data} />
        </Modal>
      )}
    </Page>
  );
}
