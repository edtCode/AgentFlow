import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { Wallet } from 'lucide-react';
import { useWorkspace } from '../app/workspace';
import { useCommand } from '../components/command';
import { Button, Loading, Problem } from '../components/ui';
import { api, type Schema } from '../lib/api';
import { usdMicros } from '../lib/format';

export function useBudget(workspaceId: string) {
  return useQuery({
    queryKey: ['workspace', workspaceId, 'budget'],
    queryFn: ({ signal }) =>
      api('/api/v1/workspaces/{workspaceId}/ai-budget', 'get', {
        params: { workspaceId },
        signal,
      }),
  });
}
export function BudgetUsage({ data }: { data: Schema<'BudgetStatus'> }) {
  const used = Number(data.todayCommittedOrReservedMicros);
  const limit = Number(data.dailyMicros);
  const showMeter =
    data.todayCommittedOrReservedMicros != null &&
    Number.isSafeInteger(used) &&
    Number.isSafeInteger(limit) &&
    used >= 0 &&
    limit > 0;
  return (
    <section className="panel stack budget-usage">
      <h2>
        <Wallet size={17} /> UTC daily AI budget
      </h2>
      <p>
        <strong>{usdMicros(data.todayCommittedOrReservedMicros)}</strong> /{' '}
        {usdMicros(data.dailyMicros)}
      </p>
      {showMeter && (
        <meter
          aria-label="Daily budget committed or reserved"
          min={0}
          max={limit}
          value={Math.min(used, limit)}
        />
      )}
      <p className="muted">
        Estimated cost committed or reserved today. Independent of analytics
        filters.
      </p>
    </section>
  );
}
const fields = [
  ['requestTokens', 'Tokens per request', 1, 1000000],
  ['nodeTokens', 'Tokens per node', 1, 10000000],
  ['workflowMicros', 'Run spending limit (USD millionths)', 0, 1000000000],
  ['dailyMicros', 'UTC daily limit (USD millionths)', 0, 1000000000000],
  ['concurrent', 'Concurrent AI requests', 1, 100],
] as const;
export function Budget() {
  const { id } = useWorkspace();
  const query = useBudget(id);
  return (
    <section className="panel stack">
      <h2>AI budget</h2>
      <p className="muted">
        AgentFlow accounts for estimated cost. Its limits do not guarantee a
        provider invoice cap.
      </p>
      <Problem error={query.error} />
      {query.isPending && <Loading />}
      {query.data && (
        <BudgetForm
          key={JSON.stringify(fields.map(([key]) => query.data[key]))}
          data={query.data}
        />
      )}
    </section>
  );
}
function BudgetForm({ data }: { data: Schema<'BudgetStatus'> }) {
  const { id, can } = useWorkspace();
  const cache = useQueryClient();
  const command = useCommand<void>();
  const form = useForm<Schema<'Budget'>>({
    defaultValues: Object.fromEntries(fields.map(([key]) => [key, data[key]])),
  });
  return (
    <>
      <p>
        Committed or reserved today:{' '}
        <strong>{usdMicros(data.todayCommittedOrReservedMicros)}</strong> of{' '}
        <strong>{usdMicros(data.dailyMicros)}</strong>
      </p>
      <form
        className="form"
        onSubmit={form.handleSubmit((body) =>
          command.run(async () => {
            await api('/api/v1/workspaces/{workspaceId}/ai-budget', 'put', {
              params: { workspaceId: id },
              body,
            });
            await cache.invalidateQueries({
              queryKey: ['workspace', id, 'budget'],
            });
          }),
        )}
      >
        {fields.map(([key, title, min, max]) => (
          <label key={key}>
            {title}
            <input
              type="number"
              min={min}
              max={max}
              required
              readOnly={!can('OWNER')}
              {...form.register(key, { valueAsNumber: true })}
            />
          </label>
        ))}
        {can('OWNER') && (
          <Button variant="primary" type="submit" disabled={command.pending}>
            Replace budget policy
          </Button>
        )}
      </form>
      <Problem error={command.error} />
    </>
  );
}
