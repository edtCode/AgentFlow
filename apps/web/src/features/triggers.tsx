import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useWorkspace } from '../app/workspace';
import { useCommand } from '../components/command';
import { Button, Empty, Loading, Problem } from '../components/ui';
import { api, type Schema } from '../lib/api';
import { date } from '../lib/format';
import { object } from './schema';

export function Triggers({
  workflowId,
  versions,
  editable,
}: {
  workflowId: string;
  versions: Schema<'Version'>[];
  editable: boolean;
}) {
  const { id } = useWorkspace();
  const cache = useQueryClient();
  const key = ['workspace', id, 'triggers', workflowId];
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      api('/api/v1/workflows/{workflowId}/triggers', 'get', {
        params: { workflowId },
        signal,
        query: { limit: 100 },
      }),
  });
  const command = useCommand<void>();
  const [version, setVersion] = useState('');
  const [edit, setEdit] = useState<Schema<'TriggerEntity'>>();
  const [cron, setCron] = useState('*/15 * * * *');
  const [timezone, setTimezone] = useState('UTC');
  const versionOptions = versions.filter((item) =>
    item.definition?.nodes.some((node) =>
      ['webhook_trigger', 'schedule_trigger'].includes(node.type),
    ),
  );
  const chosen = versionOptions.find(
    (item) => String(item.version) === version,
  );
  const kind = chosen?.definition?.nodes.some(
    (node) => node.type === 'schedule_trigger',
  )
    ? 'schedule'
    : 'webhook';
  const refresh = async () => {
    await cache.invalidateQueries({ queryKey: key });
  };
  return (
    <section className="panel stack">
      <h2>Triggers</h2>
      <p className="muted">
        Manual executions use the Execute action. Webhooks require
        operator-managed signing. To change a trigger’s pinned version, create a
        replacement and deactivate the old trigger.
      </p>
      {query.isPending && <Loading />}
      <Problem error={query.error || command.error} />
      {query.data?.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Trigger</th>
                <th>Version</th>
                <th>Next occurrence</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {query.data.map((item) => (
                <tr key={item.id}>
                  <td>
                    {item.kind} · {item.enabled ? 'Enabled' : 'Disabled'}
                    <br />
                    <code>
                      {item.kind === 'webhook'
                        ? `/api/v1/webhooks/${item.id}`
                        : item.id}
                    </code>
                  </td>
                  <td>
                    {versions.find((value) => value.id === item.version_id)
                      ?.version ?? '—'}
                  </td>
                  <td>{date(item.next_at)}</td>
                  <td>
                    <div className="actions">
                      {editable && item.id && (
                        <>
                          <Button
                            disabled={command.pending}
                            onClick={() => {
                              void command.run(async () => {
                                await api(
                                  '/api/v1/triggers/{triggerId}',
                                  'patch',
                                  {
                                    params: { triggerId: item.id! },
                                    body: { enabled: !item.enabled },
                                  },
                                );
                                await refresh();
                              });
                            }}
                          >
                            {item.enabled ? 'Disable' : 'Enable'}
                          </Button>
                          {item.kind === 'schedule' && (
                            <Button
                              disabled={command.pending}
                              onClick={() => {
                                setEdit(item);
                                const config = object(item.config)
                                  ? item.config
                                  : {};
                                setCron(String(config.cron ?? ''));
                                setTimezone(String(config.timezone ?? 'UTC'));
                              }}
                            >
                              Edit schedule
                            </Button>
                          )}
                          <Button
                            variant="danger"
                            disabled={command.pending}
                            onClick={() => {
                              if (
                                window.confirm(
                                  'Deactivate this trigger? Its history will be retained.',
                                )
                              )
                                void command.run(async () => {
                                  await api(
                                    '/api/v1/triggers/{triggerId}',
                                    'delete',
                                    { params: { triggerId: item.id! } },
                                  );
                                  await refresh();
                                });
                            }}
                          >
                            Deactivate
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
        query.data && (
          <Empty title="No configured triggers">
            Publish a webhook or schedule workflow to configure a trigger.
          </Empty>
        )
      )}
      {editable && versionOptions.length > 0 && (
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault();
            void command.run(async () => {
              const config =
                kind === 'schedule' || edit
                  ? { cron, timezone, missedPolicy: 'coalesce' }
                  : {};
              if (edit?.id)
                await api('/api/v1/triggers/{triggerId}', 'patch', {
                  params: { triggerId: edit.id },
                  body: { enabled: edit.enabled ?? false, config },
                });
              else if (chosen?.version)
                await api('/api/v1/workflows/{workflowId}/triggers', 'post', {
                  params: { workflowId },
                  body: { version: chosen.version, kind, config },
                });
              setEdit(undefined);
              setVersion('');
              await refresh();
            });
          }}
        >
          {edit ? (
            <p>Editing {edit.id}</p>
          ) : (
            <label>
              Pin to published version
              <select
                required
                value={version}
                onChange={(event) => setVersion(event.target.value)}
              >
                <option value="">Select version</option>
                {versionOptions.map((item) => (
                  <option key={item.id} value={item.version}>
                    Version {item.version} ·{' '}
                    {
                      item.definition?.nodes.find((node) =>
                        node.type.endsWith('_trigger'),
                      )?.type
                    }
                  </option>
                ))}
              </select>
            </label>
          )}
          {(edit || (chosen && kind === 'schedule')) && (
            <>
              <label>
                Cron expression
                <input
                  required
                  value={cron}
                  onChange={(event) => setCron(event.target.value)}
                />
              </label>
              <label>
                IANA time zone
                <input
                  required
                  value={timezone}
                  onChange={(event) => setTimezone(event.target.value)}
                />
              </label>
            </>
          )}
          <div className="actions">
            <Button
              type="submit"
              variant="primary"
              disabled={command.pending || (!version && !edit)}
            >
              {edit ? 'Save schedule' : 'Create trigger'}
            </Button>
            {edit && (
              <Button onClick={() => setEdit(undefined)}>Cancel edit</Button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
