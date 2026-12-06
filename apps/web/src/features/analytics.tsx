import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Check,
  Circle,
  Clock3,
  GitBranch,
  ShieldCheck,
  Sparkles,
  Wallet,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useWorkspace } from '../app/workspace';
import {
  Empty,
  Loading,
  PAGE_SIZE,
  Page,
  Pagination,
  Problem,
} from '../components/ui';
import { api, pages, type Schema } from '../lib/api';
import { duration, usdMicros } from '../lib/format';
import { BudgetUsage, useBudget } from './budget';
import { RunTable } from './run-table';

const OutcomeChart = lazy(() => import('./outcome-chart'));

const day = 86_400_000;
function useAnalytics(
  id: string,
  options: Record<string, string | number> = {},
  enabled = true,
) {
  return useQuery({
    queryKey: ['workspace', id, 'analytics', options],
    enabled,
    queryFn: ({ signal }) =>
      api('/api/v1/workspaces/{workspaceId}/analytics', 'get', {
        params: { workspaceId: id },
        signal,
        query: options,
      }),
  });
}
function integer(value: unknown) {
  if (typeof value === 'string' && /^\d+$/.test(value))
    return BigInt(value).toLocaleString();
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? value.toLocaleString()
    : 'Unknown';
}
function ratio(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value)
    ? new Intl.NumberFormat(undefined, {
        style: 'percent',
        maximumFractionDigits: 1,
      }).format(value)
    : 'Unknown';
}
function usageDisplay(usage?: Record<string, unknown>) {
  if (usage?.requests === '0' || usage?.requests === 0)
    return { tokens: 'Not applicable', cost: 'Not applicable' };
  const missing = integer(usage?.missing_token_usage);
  return {
    tokens: `${integer(usage?.total_tokens)}${missing !== '0' && missing !== 'Unknown' && usage?.total_tokens != null ? ' reported (partial)' : ''}`,
    cost: usdMicros(usage?.estimated_usd_micros),
  };
}
function Metrics({ metrics }: { metrics: [string, string, LucideIcon][] }) {
  return (
    <dl className="metrics" data-count={metrics.length}>
      {metrics.map(([title, value, Icon]) => (
        <div key={title}>
          <dt>
            <Icon size={16} aria-hidden /> {title}
          </dt>
          <dd
            key={value}
            data-unavailable={value === 'Unknown' || value === 'Not applicable'}
          >
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
function ExecutionOutcomes({ totals }: { totals?: Record<string, unknown> }) {
  const bars = outcomeData(totals);
  return (
    <section className="panel stack">
      <h2>Execution outcomes</h2>
      <p className="muted">Terminal runs in the selected period.</p>
      {bars.some((item) => item.value > 0) ? (
        <Suspense fallback={<Loading label="Loading outcome chart" />}>
          <OutcomeChart data={bars} />
        </Suspense>
      ) : (
        <p className="muted">
          {bars.length === 4
            ? 'No terminal outcomes in this window.'
            : 'Outcome counts are unavailable for charting.'}
        </p>
      )}
    </section>
  );
}
export function Overview() {
  const { id, workspace, can } = useWorkspace();
  const overview = useAnalytics(id);
  const budget = useBudget(id);
  const recent = useQuery({
    queryKey: ['workspace', id, 'runs', 'recent'],
    queryFn: ({ signal }) =>
      api('/api/v1/workspaces/{workspaceId}/runs', 'get', {
        params: { workspaceId: id },
        signal,
        query: { limit: 6 },
      }),
  });
  const workflows = useQuery({
    queryKey: ['workspace', id, 'workflows', 'onboarding'],
    queryFn: ({ signal }) =>
      api('/api/v1/workspaces/{workspaceId}/workflows', 'get', {
        params: { workspaceId: id },
        signal,
        query: { limit: 1 },
      }),
  });
  const execution = overview.data?.execution?.[0];
  const usage = usageDisplay(overview.data?.usage?.[0]);
  const noOutcomes = noTerminalOutcomes(execution);
  const root = `/w/${id}`;
  const pending = integer(overview.data?.pending?.[0]?.pending_approvals);
  return (
    <Page
      title="Overview"
      description={`Workflows, executions, and AI usage for ${workspace.name}.`}
      actions={
        <Link
          className="button button-primary"
          to={can('MEMBER') ? `${root}/workflows?new=1` : `${root}/workflows`}
        >
          <Workflow size={16} />{' '}
          {can('MEMBER') ? 'New workflow' : 'Open workflows'}
        </Link>
      }
    >
      <Problem
        error={
          recent.error || workflows.error || overview.error || budget.error
        }
      />
      {(recent.isPending || workflows.isPending) && <Loading />}
      {recent.data?.length === 0 && (
        <section className="onboarding panel">
          <div className="stack">
            <h2>No executions yet</h2>
            <p className="muted">
              Your run history and execution metrics will appear here after a
              workflow runs.
            </p>
            <ol className="setup-steps">
              <li>
                {workflows.data?.length ? (
                  <Check aria-label="Complete" size={16} />
                ) : (
                  <Circle size={16} aria-hidden />
                )}{' '}
                {can('MEMBER') ? (
                  <Link to={`${root}/workflows?new=1`}>Create a workflow</Link>
                ) : (
                  'Create a workflow'
                )}{' '}
              </li>
              <li>
                <Circle size={16} aria-hidden /> Publish a version and execute
                it
              </li>
              <li>
                <Circle size={16} aria-hidden /> Inspect node results and the
                event history
              </li>
            </ol>
          </div>
          <div className="sample-card stack">
            <GitBranch size={25} aria-hidden />
            <h3>Conditional routing</h3>
            <p className="muted">
              Explore branching with a manual input and no external network
              dependencies. Import the template, publish it, and choose Execute.
            </p>
            <Link
              className="button"
              to={`${root}/templates?template=conditional`}
            >
              Preview sample <ArrowRight size={15} />
            </Link>
          </div>
        </section>
      )}
      {!!recent.data?.length && (
        <>
          <div className="section-heading">
            <span className="muted">Last 7 days</span>
            <Link to={`${root}/analytics`}>Explore analytics</Link>
          </div>
          {overview.isPending && <Loading />}
          {overview.data && (
            <Metrics
              metrics={[
                ['Executions', integer(execution?.total), Activity],
                [
                  'Succeeded among finished runs',
                  noOutcomes
                    ? 'Not applicable'
                    : ratio(execution?.success_rate),
                  Check,
                ],
                ['Failed executions', integer(execution?.failed), AlertCircle],
                ['Estimated AI cost', usage.cost, Sparkles],
              ]}
            />
          )}
          <div className="overview-grid">
            <section className="stack">
              <div className="section-heading">
                <h2>Recent executions</h2>
                <Link to={`${root}/runs`}>All executions</Link>
              </div>
              <RunTable entries={recent.data} />
              {overview.data && <ExecutionOutcomes totals={execution} />}
            </section>
            <aside className="stack overview-aside">
              <section className="panel stack">
                <h2>
                  <ShieldCheck size={17} /> Pending approvals
                </h2>
                <strong className="summary-count">{pending}</strong>
                {can('ADMIN') && (
                  <Link to={`${root}/approvals`}>
                    Review approvals <ArrowRight size={14} />
                  </Link>
                )}
              </section>
              {budget.data && <BudgetUsage data={budget.data} />}
            </aside>
          </div>
        </>
      )}
      <section className="quick-links" aria-label="Quick links">
        <Link to={`${root}/templates`}>
          <Workflow size={19} /> Workflow templates <ArrowRight size={15} />
        </Link>
        <Link to={`${root}/templates?template=support`}>
          <Sparkles size={19} /> AI support automation <ArrowRight size={15} />
        </Link>
        <Link to={`${root}/templates?template=invoice`}>
          <ShieldCheck size={19} /> Invoice approval example{' '}
          <ArrowRight size={15} />
        </Link>
      </section>
    </Page>
  );
}
function outcomeData(data?: Record<string, unknown>) {
  return (
    [
      ['Succeeded', 'successful'],
      ['Failed', 'failed'],
      ['Cancelled', 'cancelled'],
      ['Reconciliation', 'reconciliation'],
    ] as const
  ).flatMap(([name, key]) => {
    const raw = data?.[key];
    const value =
      typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw))
        ? Number(raw)
        : NaN;
    return Number.isSafeInteger(value) && value >= 0 ? [{ name, value }] : [];
  });
}
function noTerminalOutcomes(data?: Record<string, unknown>) {
  const counts = outcomeData(data);
  return counts.length === 4 && counts.every(({ value }) => value === 0);
}
function AggregateTable({
  title,
  data,
  columns,
}: {
  title: string;
  data: Record<string, unknown>[];
  columns: [string, string, ((value: unknown) => string)?][];
}) {
  return (
    <section className="stack">
      <h2>{title}</h2>
      {data.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {columns.map(([key, label]) => (
                  <th key={key}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((row, index) => (
                <tr key={index}>
                  {columns.map(([key, , format]) => (
                    <td key={key}>
                      {format ? format(row[key]) : String(row[key] ?? '—')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title="No aggregate rows">
          There is no data for these filters.
        </Empty>
      )}
    </section>
  );
}
export default function Analytics() {
  const { id } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const [now] = useState(() => Date.now());
  const defaultTo = new Date(now + day).toISOString().slice(0, 10);
  const defaultFrom = new Date(now - 6 * day).toISOString().slice(0, 10);
  const from = params.get('from') ?? defaultFrom;
  const to = params.get('to') ?? defaultTo;
  const workflowId = params.get('workflow') ?? '';
  const offset = Math.min(
    100_000,
    Math.max(0, Math.floor(Number(params.get('offset')) || 0)),
  );
  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  const valid =
    Number.isFinite(fromMs) &&
    Number.isFinite(toMs) &&
    fromMs < toMs &&
    toMs - fromMs <= 31 * day;
  const analytics = useAnalytics(
    id,
    {
      from: valid ? new Date(fromMs).toISOString() : '',
      to: valid ? new Date(toMs).toISOString() : '',
      workflowId,
      offset,
      limit: PAGE_SIZE,
    },
    valid,
  );
  const budget = useBudget(id);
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
  const data: Schema<'Analytics'> | undefined = analytics.data;
  const totals = data?.execution?.[0];
  const noOutcomes = noTerminalOutcomes(totals);
  const usage = usageDisplay(data?.usage?.[0]);
  const modelColumns: [string, string, ((value: unknown) => string)?][] = [
    ['requests', 'Requests', integer],
    ['total_tokens', 'Reported tokens', integer],
    ['missing_token_usage', 'Missing usage', integer],
    ['estimated_usd_micros', 'Estimated cost', usdMicros],
    ['committed_or_reserved_usd_micros', 'Committed or reserved', usdMicros],
  ];
  return (
    <Page
      title="Analytics"
      description="Execution and AI usage aggregates. Date filters are UTC; the end date is exclusive."
    >
      <div className="filters">
        <label>
          From
          <input
            type="date"
            value={from}
            onChange={(event) =>
              setParams({ from: event.target.value, to, workflow: workflowId })
            }
          />
        </label>
        <label>
          End (exclusive)
          <input
            type="date"
            value={to}
            onChange={(event) =>
              setParams({ from, to: event.target.value, workflow: workflowId })
            }
          />
        </label>
        <label>
          Workflow
          <select
            value={workflowId}
            onChange={(event) =>
              setParams({ from, to, workflow: event.target.value })
            }
          >
            <option value="">All workflows</option>
            {workflows.data?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!valid && (
        <p className="problem" role="alert">
          Choose an increasing date range of 31 days or less.
        </p>
      )}
      <Problem error={analytics.error || workflows.error || budget.error} />
      {valid && analytics.isPending && <Loading />}
      {data && (
        <>
          <Metrics
            metrics={[
              ['Total runs', integer(totals?.total), Activity],
              [
                'Success rate',
                noOutcomes ? 'Not applicable' : ratio(totals?.success_rate),
                Check,
              ],
              [
                'Average duration',
                noOutcomes
                  ? 'Not applicable'
                  : duration(totals?.average_duration_ms),
                Clock3,
              ],
              [
                'P95 duration',
                noOutcomes ? 'Not applicable' : duration(totals?.p95_ms),
                Clock3,
              ],
              ['Tokens', usage.tokens, Sparkles],
              ['Estimated AI cost', usage.cost, Wallet],
            ]}
          />
          <div className="overview-grid">
            <ExecutionOutcomes totals={totals} />
            {budget.data && <BudgetUsage data={budget.data} />}
          </div>
          <AggregateTable
            title="Nodes"
            data={data.nodes ?? []}
            columns={[
              ['node_id', 'Node ID'],
              ['total', 'Total', integer],
              ['failed', 'Failed', integer],
              ['reconciliation', 'Reconciliation', integer],
              ['additional_attempts', 'Additional attempts', integer],
              ['scheduled_retries', 'Scheduled retries', integer],
            ]}
          />
          <AggregateTable
            title="Models"
            data={data.byModel ?? []}
            columns={[
              ['provider', 'Provider'],
              ['model', 'Model'],
              ...modelColumns,
            ]}
          />
          <AggregateTable
            title="Workflow usage"
            data={data.byWorkflow ?? []}
            columns={[
              [
                'workflow_id',
                'Workflow',
                (value) =>
                  workflows.data?.find((item) => item.id === value)?.name ??
                  String(value ?? '—'),
              ],
              ...modelColumns,
            ]}
          />
          {(offset > 0 ||
            [data.nodes, data.byModel, data.byWorkflow].some(
              (rows) => (rows?.length ?? 0) >= PAGE_SIZE,
            )) && (
            <Pagination
              count={Math.max(
                data.nodes?.length ?? 0,
                data.byModel?.length ?? 0,
                data.byWorkflow?.length ?? 0,
              )}
              offset={offset}
              change={(value) =>
                setParams({
                  from,
                  to,
                  workflow: workflowId,
                  offset: String(value),
                })
              }
            />
          )}
        </>
      )}
    </Page>
  );
}
