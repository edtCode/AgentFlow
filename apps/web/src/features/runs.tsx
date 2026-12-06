import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, GitBranch, ListTree } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useWorkspace } from '../app/workspace';
import { useCommand } from '../components/command';
import {
  Button,
  Empty,
  Json,
  Loading,
  Modal,
  PAGE_SIZE,
  Page,
  Pagination,
  Problem,
  Status,
} from '../components/ui';
import {
  ApiError,
  api,
  pages,
  workspaceResource,
  type Schema,
} from '../lib/api';
import { date, duration, label, usdMicros } from '../lib/format';
import { followRun, type ExecutionEvent } from '../lib/sse';
import { Canvas } from './canvas';
import { useVersions } from './versions';
import { RunTable } from './run-table';
import { toCanvas } from './graph';
import { object } from './schema';

const statuses = [
  'QUEUED',
  'RUNNING',
  'WAITING',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
  'REQUIRES_RECONCILIATION',
];
const terminal = [
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
  'REQUIRES_RECONCILIATION',
];
export default function Runs() {
  const { id } = useWorkspace();
  const [search, setSearch] = useSearchParams();
  const scope = search.get('workflow') ?? '';
  const status = statuses.includes(search.get('status') ?? '')
    ? search.get('status')!
    : '';
  const offset = Math.min(
    100_000,
    Math.max(0, Math.floor(Number(search.get('offset')) || 0)),
  );
  const workflows = useQuery({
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
  const query = useQuery({
    queryKey: ['workspace', id, 'runs', scope, status, offset],
    queryFn: async ({ signal }) => {
      const query = { status, offset, limit: PAGE_SIZE };
      const rows = await (scope
        ? api('/api/v1/workflows/{workflowId}/runs', 'get', {
            params: { workflowId: scope },
            query,
            signal,
          })
        : api('/api/v1/workspaces/{workspaceId}/runs', 'get', {
            params: { workspaceId: id },
            query,
            signal,
          }));
      return rows.map((run) => workspaceResource(id, run));
    },
  });
  const matching = query.data;
  return (
    <Page
      title="Executions"
      description="Inspect persisted workflow runs and filter by status or workflow."
    >
      <div className="filters">
        <label>
          Status
          <select
            value={status}
            onChange={(event) =>
              setSearch({ workflow: scope, status: event.target.value })
            }
          >
            <option value="">All statuses</option>
            {statuses.map((item) => (
              <option key={item} value={item}>
                {label(item)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Workflow
          <select
            value={scope}
            onChange={(event) =>
              setSearch({ workflow: event.target.value, status })
            }
          >
            <option value="">All workflows</option>
            {scope && !workflows.data?.some((item) => item.id === scope) && (
              <option value={scope}>{scope}</option>
            )}
            {workflows.data?.map((item) => (
              <option value={item.id} key={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Problem error={query.error || workflows.error} />
      {query.isPending && <Loading />}
      {matching?.length ? (
        <RunTable entries={matching} workflows={workflows.data} />
      ) : (
        matching && (
          <Empty
            icon={Activity}
            title={
              scope || status || offset
                ? 'No matching executions'
                : 'No executions yet'
            }
            actions={
              scope || status || offset ? (
                <Button onClick={() => setSearch({})}>Clear filters</Button>
              ) : (
                <Link
                  className="button"
                  to={`../templates?template=conditional`}
                >
                  Preview conditional routing
                </Link>
              )
            }
          >
            {scope || status || offset
              ? 'Try another workflow or status.'
              : 'Runs appear here after you execute a published workflow.'}
          </Empty>
        )
      )}
      {query.data && (offset > 0 || query.data.length >= PAGE_SIZE) && (
        <Pagination
          offset={offset}
          count={query.data.length}
          change={(value) =>
            setSearch({ workflow: scope, status, offset: String(value) })
          }
        />
      )}
    </Page>
  );
}

export function RunDetails() {
  const { id } = useWorkspace();
  const { runId = '' } = useParams();
  const run = useQuery({
    queryKey: ['workspace', id, 'run', runId],
    queryFn: async ({ signal }) => {
      const snapshot = await api('/api/v1/runs/{runId}', 'get', {
        params: { runId },
        signal,
      });
      return workspaceResource(id, snapshot);
    },
  });
  if (run.isPending) return <Loading />;
  if (run.error || run.data.workspace_id !== id)
    return (
      <Page
        title="Execution unavailable"
        description="This run could not be opened in the selected workspace."
      >
        <Problem error={run.error} />
        <Link to="../runs">Back to executions</Link>
      </Page>
    );
  return <RunView key={runId} run={run.data} runId={runId} />;
}
function RunView({ run, runId }: { run: Schema<'Run'>; runId: string }) {
  const { id, can } = useWorkspace();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [selected, setSelected] = useState('');
  const [events, setEvents] = useState<ExecutionEvent[]>([]);
  const [state, setState] = useState('reconnecting');
  const [dialog, setDialog] = useState<'retry' | 'cancel'>();
  const [acknowledged, setAcknowledged] = useState(false);
  const retryKey = useRef<string | undefined>(undefined);
  const command = useCommand<void>();
  const workflowId = run.workflow_id ?? '';
  const versions = useVersions(id, workflowId, !!workflowId);
  const version = versions.data?.find((value) => value.id === run.version_id);
  const graph = useMemo(
    () => (version?.definition ? toCanvas(version.definition) : undefined),
    [version?.definition],
  );
  const nodes = useQuery({
    queryKey: ['workspace', id, 'nodes', runId],
    queryFn: ({ signal }) =>
      api('/api/v1/runs/{runId}/nodes', 'get', { params: { runId }, signal }),
  });
  const active = nodes.data?.find((node) => node.node_id === selected);
  const executionGraph = useMemo(() => {
    if (!graph) return;
    const snapshot = new Map(nodes.data?.map((node) => [node.node_id, node]));
    return {
      nodes: graph.nodes.map((node) => ({
        ...node,
        selected: node.id === selected,
        data: { ...node.data, status: nodeStatus(snapshot.get(node.id)) },
      })),
      edges: graph.edges.map((edge) => {
        const source = snapshot.get(edge.source);
        const target = snapshot.get(edge.target);
        const active =
          source?.status === 'SUCCEEDED' &&
          source.ports?.includes(edge.sourceHandle ?? 'default') &&
          target?.status === 'RUNNING';
        return active
          ? { ...edge, animated: true, className: 'edge-executing' }
          : edge;
      }),
    };
  }, [graph, nodes.data, selected]);
  const attempts = useQuery({
    queryKey: ['workspace', id, 'attempts', runId, selected],
    enabled: !!selected,
    queryFn: ({ signal }) =>
      pages((offset) =>
        api('/api/v1/runs/{runId}/nodes/{nodeId}/attempts', 'get', {
          params: { runId, nodeId: selected },
          signal,
          query: { offset, limit: 100 },
        }),
      ),
  });

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let invalidating = false;
    let queued = false;
    const reconcile = () => {
      queued = true;
      if (invalidating || timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        queued = false;
        invalidating = true;
        void Promise.all(
          ['run', 'nodes', 'attempts'].map((scope) =>
            cache.invalidateQueries(
              { queryKey: ['workspace', id, scope, runId] },
              { cancelRefetch: false },
            ),
          ),
        ).finally(() => {
          invalidating = false;
          if (queued && !controller.signal.aborted) reconcile();
        });
      }, 150);
    };
    void followRun({
      workspaceId: id,
      runId,
      signal: controller.signal,
      onState: (value) => {
        setState(value);
        if (value === 'live') reconcile();
      },
      onEvent: (event) => {
        setEvents((current) => [...current.slice(-199), event]);
        reconcile();
      },
    });
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [cache, id, runId]);

  const agentOutput = object(active?.output) ? active.output : {};
  const agentId =
    typeof agentOutput.agentRunId === 'string'
      ? agentOutput.agentRunId
      : events
          .filter((event) => event.node_id === selected)
          .map((event) => event.metadata?.agentRunId)
          .find((value): value is string => typeof value === 'string');
  const agent = useQuery({
    queryKey: ['workspace', id, 'agent', agentId],
    enabled: !!agentId,
    queryFn: ({ signal }) =>
      api('/api/v1/workspaces/{workspaceId}/agents/{agentId}', 'get', {
        params: { workspaceId: id, agentId: agentId! },
        signal,
      }),
  });
  const retryable =
    terminal.includes(run.status ?? '') && run.status !== 'SUCCEEDED';
  function submit() {
    void command.run(async () => {
      if (dialog === 'cancel') {
        await api('/api/v1/runs/{runId}/cancel', 'post', { params: { runId } });
        await cache.invalidateQueries({
          queryKey: ['workspace', id, 'run', runId],
        });
      } else if (acknowledged) {
        retryKey.current ??= crypto.randomUUID();
        const result = await api('/api/v1/runs/{runId}/retry', 'post', {
          params: { runId },
          body: { acknowledgeSideEffects: true },
          headers: { 'Idempotency-Key': retryKey.current },
        });
        navigate(`/w/${id}/runs/${result.id}`);
      }
      setDialog(undefined);
    });
  }
  return (
    <Page
      title={version?.definition?.name ?? 'Execution details'}
      description={`Run ${runId}`}
      actions={
        <div className="actions">
          <Status value={run.status} />
          <span aria-live="polite">
            <Status value={state.toUpperCase()} />
          </span>
          {can('MEMBER') && !terminal.includes(run.status ?? '') && (
            <Button
              variant="danger"
              disabled={run.cancel_requested}
              onClick={() => setDialog('cancel')}
            >
              {run.cancel_requested ? 'Cancellation requested' : 'Cancel run'}
            </Button>
          )}
          {can('MEMBER') && retryable && (
            <Button onClick={() => setDialog('retry')}>Retry as new run</Button>
          )}
        </div>
      }
    >
      <div className="panel run-summary">
        <dl>
          <div>
            <dt>Published version</dt>
            <dd>{version?.version ?? '—'}</dd>
          </div>
          <div>
            <dt>Created</dt>
            <dd>{date(run.created_at)}</dd>
          </div>
          <div>
            <dt>Finished</dt>
            <dd>{date(run.finished_at)}</dd>
          </div>
          <div>
            <dt>Elapsed</dt>
            <dd>
              {duration(
                Date.parse(run.finished_at ?? '') -
                  Date.parse(run.created_at ?? ''),
                '—',
              )}
            </dd>
          </div>
        </dl>
        <div className="actions">
          {run.parent_run_id && (
            <Link to={`/w/${id}/runs/${run.parent_run_id}`}>Parent run</Link>
          )}
          {can('ADMIN') && (
            <Link to={`/w/${id}/approvals?runId=${runId}&status=ALL`}>
              Run approvals
            </Link>
          )}
        </div>
      </div>
      {run.status === 'REQUIRES_RECONCILIATION' && (
        <p className="problem">
          An external outcome is uncertain and requires operator investigation.
        </p>
      )}
      <Problem
        error={
          nodes.error ||
          (!(
            versions.error instanceof ApiError && versions.error.status === 404
          ) &&
            versions.error)
        }
      />
      {versions.isPending && <Loading />}
      {!graph && !versions.isPending && (
        <p className="muted">
          Published graph unavailable. Archived workflows retain run snapshots,
          but their versions are no longer exposed by the API.
        </p>
      )}
      {executionGraph && (
        <section className="run-graph">
          <h2>
            <GitBranch size={17} /> Execution graph
          </h2>
          <div className="canvas run-canvas">
            <Canvas
              readOnly
              nodes={executionGraph.nodes}
              edges={executionGraph.edges}
              onNodeClick={(_, node) => setSelected(node.id)}
            />
          </div>
        </section>
      )}
      <section className="panel stack">
        <h2>Node details</h2>
        <div className="actions node-picker">
          {nodes.data?.map((node) => (
            <Button
              key={node.id}
              aria-pressed={selected === node.node_id}
              onClick={() => setSelected(node.node_id ?? '')}
            >
              {node.node_id} <Status value={nodeStatus(node)} />
            </Button>
          ))}
        </div>
        {active ? (
          <div className="stack">
            <p>
              <strong>{active.node_id}</strong> ·{' '}
              {label(nodeStatus(active) ?? 'unknown')} · Attempt{' '}
              {active.attempt ?? '—'}
            </p>
            <details open>
              <summary>Output JSON</summary>
              <Json value={active.output} />
            </details>
            {Array.isArray(agentOutput.citations) && (
              <section className="stack">
                <h3>Source citations</h3>
                <Json value={agentOutput.citations} />
                <p className="muted">
                  Citations identify retrieved sources; they do not verify each
                  generated claim.
                </p>
              </section>
            )}
            <details className="inspection-section">
              <summary>Result metadata</summary>
              <Json value={active.result_metadata} />
            </details>
            {active.error != null && (
              <details className="inspection-section" open>
                <summary>Error details</summary>
                <Json value={active.error} />
              </details>
            )}
            <details open>
              <summary>Attempts</summary>
              <Problem error={attempts.error} />
              {attempts.isPending && <Loading />}
              {attempts.data?.length ? (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Attempt</th>
                        <th>Started</th>
                        <th>Duration</th>
                        <th>Outcome details</th>
                        <th>Retry at</th>
                      </tr>
                    </thead>
                    <tbody>
                      {attempts.data.map((item) => (
                        <tr key={item.id}>
                          <td>{item.attempt}</td>
                          <td>{date(item.started_at)}</td>
                          <td>{duration(item.duration_ms, '—')}</td>
                          <td>
                            {[item.error_class, item.failure_reason]
                              .filter(Boolean)
                              .join(' · ') || '—'}
                          </td>
                          <td>{date(item.retry_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                attempts.data && <p className="muted">No attempts recorded.</p>
              )}
            </details>
            {agentId && (
              <details open>
                <summary>Agent decisions and usage</summary>
                <Problem error={agent.error} />
                {agent.isPending && <Loading />}
                {agent.data && (
                  <p>
                    Estimated cost:{' '}
                    {usdMicros(agent.data.usage?.estimatedCostMicros)}
                  </p>
                )}
                <Json value={agent.data} />
              </details>
            )}
          </div>
        ) : (
          <p className="muted">
            Select a node to inspect output, errors and attempts.
          </p>
        )}
      </section>
      <details className="panel">
        <summary>Run input JSON</summary>
        <Json value={run.input} />
      </details>
      <section className="panel stack">
        <h2 className="icon-heading">
          <ListTree size={18} /> Execution events
        </h2>
        <p className="muted">
          Latest {events.length} events received from the persisted event
          history.
        </p>
        {events.length > 0 && (
          <ol className="event-timeline">
            {events
              .slice()
              .reverse()
              .map((event) => (
                <li key={event.id}>
                  <div className="section-heading">
                    <strong>{label(event.type)}</strong>
                    <time dateTime={event.created_at}>
                      {date(event.created_at)}
                    </time>
                  </div>
                  <div className="actions muted">
                    <code>#{event.id}</code>
                    {event.node_id && <code>{event.node_id}</code>}
                  </div>
                  <details>
                    <summary>View metadata</summary>
                    <Json value={event.metadata} />
                  </details>
                </li>
              ))}
          </ol>
        )}
      </section>
      {dialog && (
        <Modal
          title={
            dialog === 'cancel'
              ? 'Request cancellation?'
              : 'Retry as a new run?'
          }
          description={
            dialog === 'cancel'
              ? 'This records cancellation intent. Active external work may still have to settle.'
              : 'The retry uses the original published version and receives new external idempotency keys.'
          }
          onClose={() => setDialog(undefined)}
          locked={command.pending}
        >
          {dialog === 'retry' && (
            <label className="actions">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
              />
              I understand this may repeat external side effects.
            </label>
          )}
          <Problem error={command.error} />
          <Button
            variant="danger"
            disabled={command.pending || (dialog === 'retry' && !acknowledged)}
            onClick={submit}
          >
            {dialog === 'cancel'
              ? 'Request cancellation'
              : 'Create linked retry'}
          </Button>
        </Modal>
      )}
    </Page>
  );
}
function nodeStatus(node?: Schema<'NodeRun'>) {
  return node?.status === 'WAITING' && node.waiting_kind === 'APPROVAL'
    ? 'APPROVAL'
    : node?.status;
}
