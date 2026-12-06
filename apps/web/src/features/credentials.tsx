import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useSearchParams } from 'react-router';
import { useWorkspace } from '../app/workspace';
import { useCommand } from '../components/command';
import {
  Button,
  Empty,
  Loading,
  Modal,
  Page,
  Problem,
  Status,
  formError,
} from '../components/ui';
import { api, pages, type Schema } from '../lib/api';
import { date } from '../lib/format';

type Kind = Schema<'CredentialCreate'>['kind'];
const fields = {
  openai: ['apiKey'],
  gemini: ['apiKey'],
  embedding: ['apiKey'],
  github: ['token'],
  slack: ['token'],
  email: ['apiKey'],
  postgres: ['username', 'password'],
  http: ['token'],
} as const satisfies Record<Kind, readonly string[]>;
const titles: Record<Kind, string> = {
  openai: 'OpenAI',
  gemini: 'Gemini',
  embedding: 'Embedding API',
  github: 'GitHub',
  slack: 'Slack',
  email: 'Resend email',
  postgres: 'External PostgreSQL',
  http: 'Credentialed HTTP',
};
export function credentialSecret(kind: Kind, form: FormData) {
  return Object.fromEntries(
    fields[kind].map((key) => {
      const field = form.get(key);
      if (typeof field !== 'string' || !field.trim())
        throw formError('Enter all required secret fields.');
      return [key, field];
    }),
  );
}
type Item = Schema<'CredentialMetadata'>;
function isKind(value: string | null | undefined): value is Kind {
  return !!value && Object.hasOwn(fields, value);
}
export default function Credentials() {
  const { id, can } = useWorkspace();
  const [search, setSearch] = useSearchParams();
  const [selected, setSelected] = useState<Item>();
  const [operation, setOperation] = useState<{
    action: 'revoke' | 'delete';
    credential: Item;
  }>();
  const cache = useQueryClient();
  const command = useCommand<void>();
  const key = ['workspace', id, 'credentials'];
  const query = useQuery({
    queryKey: key,
    enabled: can('ADMIN'),
    queryFn: ({ signal }) =>
      pages((offset) =>
        api('/api/v1/workspaces/{workspaceId}/credentials', 'get', {
          params: { workspaceId: id },
          signal,
          query: { limit: 100, offset },
        }),
      ),
  });
  const newKind = search.get('new');
  if (!can('ADMIN'))
    return (
      <Page
        title="Credentials"
        description="Credential metadata is restricted to workspace administrators."
      >
        <Empty title="Administrator access required">
          Existing credential references in workflows remain visible to
          authorized editors.
        </Empty>
      </Page>
    );
  return (
    <Page
      title="Credentials"
      description="Manage versioned secrets and the workflows that are allowed to use them."
      actions={
        <Button variant="primary" onClick={() => setSearch({ new: 'openai' })}>
          Add credential
        </Button>
      }
    >
      <Problem error={query.error} />
      {query.isPending && <Loading />}
      {query.data?.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Credential</th>
                <th>Kind</th>
                <th>Version</th>
                <th>Grants</th>
                <th>Updated</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {query.data.map((item) => (
                <tr key={item.id}>
                  <td>
                    <strong>{item.name}</strong>
                    <br />
                    <code>{item.id}</code>
                  </td>
                  <td>
                    {isKind(item.kind) ? titles[item.kind] : (item.kind ?? '—')}
                  </td>
                  <td>
                    v{item.version}{' '}
                    {item.revokedAt && <Status value="REVOKED" />}
                  </td>
                  <td>{item.workflowIds?.length ?? 0} workflows</td>
                  <td>{date(item.updatedAt)}</td>
                  <td>
                    <div className="actions">
                      <Button onClick={() => setSelected(item)}>Replace</Button>
                      {!item.revokedAt && (
                        <Button
                          onClick={() =>
                            setOperation({ action: 'revoke', credential: item })
                          }
                        >
                          Revoke
                        </Button>
                      )}
                      <Button
                        variant="danger"
                        onClick={() =>
                          setOperation({ action: 'delete', credential: item })
                        }
                      >
                        Delete
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        query.data && (
          <Empty
            title="No credentials"
            icon={KeyRound}
            actions={
              <Button onClick={() => setSearch({ new: 'openai' })}>
                Set up a credential
              </Button>
            }
          >
            Mock providers do not require credentials. Add one when configuring
            a real provider or integration.
          </Empty>
        )
      )}
      {(newKind || selected) && (
        <CredentialForm
          item={selected}
          initialKind={
            isKind(selected?.kind)
              ? selected.kind
              : isKind(newKind)
                ? newKind
                : 'openai'
          }
          close={() => {
            setSelected(undefined);
            setSearch({});
          }}
        />
      )}
      {operation && (
        <Modal
          title={`${operation.action === 'revoke' ? 'Revoke' : 'Delete'} ${operation.credential.name}?`}
          description="Existing references will fail future authorization. Previously authorized requests can finish."
          onClose={() => setOperation(undefined)}
          locked={command.pending}
        >
          <Problem error={command.error} />
          <Button
            variant="danger"
            disabled={command.pending}
            onClick={() => {
              void command.run(async () => {
                if (!operation.credential.id) return;
                const params = {
                  workspaceId: id,
                  credentialId: operation.credential.id,
                };
                if (operation.action === 'revoke')
                  await api(
                    '/api/v1/workspaces/{workspaceId}/credentials/{credentialId}/revoke',
                    'post',
                    { params },
                  );
                else
                  await api(
                    '/api/v1/workspaces/{workspaceId}/credentials/{credentialId}',
                    'delete',
                    { params },
                  );
                await cache.invalidateQueries({ queryKey: key });
                setOperation(undefined);
              });
            }}
          >
            {operation.action === 'revoke'
              ? 'Revoke credential'
              : 'Delete credential'}
          </Button>
        </Modal>
      )}
    </Page>
  );
}
function CredentialForm({
  item,
  initialKind,
  close,
}: {
  item?: Item;
  initialKind: Kind;
  close: () => void;
}) {
  const { id } = useWorkspace();
  const cache = useQueryClient();
  const [kind, setKind] = useState(initialKind);
  const form = useForm({
    defaultValues: {
      name: item?.name ?? '',
      workflowIds: item?.workflowIds ?? [],
    },
  });
  const command = useCommand<void>();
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
  const selected = form.watch('workflowIds');
  return (
    <Modal
      title={item ? 'Replace credential' : 'Add credential'}
      description={
        item
          ? 'Replacement invalidates older references. Update dependent nodes and republish their workflows.'
          : 'The vault returns metadata only. Grant access only to workflows whose editors you trust.'
      }
      onClose={close}
      locked={command.pending}
    >
      <form
        className="form"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          const element = event.currentTarget;
          void command.run(async () => {
            const data = new FormData(element);
            let secret: Record<string, string>;
            try {
              secret = credentialSecret(kind, data);
            } finally {
              for (const key of fields[kind]) {
                data.delete(key);
                const input = element.elements.namedItem(key);
                if (input instanceof HTMLInputElement) input.value = '';
              }
            }
            const values = form.getValues();
            const body = {
              name: values.name.trim(),
              workflowIds: values.workflowIds,
              secret,
            };
            if (item?.id && item.version !== undefined)
              await api(
                '/api/v1/workspaces/{workspaceId}/credentials/{credentialId}',
                'put',
                {
                  params: { workspaceId: id, credentialId: item.id },
                  body: { ...body, version: item.version },
                },
              );
            else
              await api(
                '/api/v1/workspaces/{workspaceId}/credentials',
                'post',
                {
                  params: { workspaceId: id },
                  body: { ...body, kind },
                },
              );
            await cache.invalidateQueries({
              queryKey: ['workspace', id, 'credentials'],
            });
            close();
          });
        }}
      >
        <label>
          Name
          <input required maxLength={100} {...form.register('name')} />
        </label>
        <label>
          Kind
          <select
            value={kind}
            disabled={!!item || command.pending}
            onChange={(event) => setKind(event.target.value as Kind)}
          >
            {Object.entries(titles).map(([value, title]) => (
              <option key={value} value={value}>
                {title}
              </option>
            ))}
          </select>
        </label>
        {fields[kind].map((field) => (
          <label key={`${kind}:${field}`}>
            {field === 'apiKey'
              ? 'API key'
              : field === 'token'
                ? 'Access token'
                : field}
            <input
              name={field}
              type="password"
              required
              autoComplete="new-password"
              spellCheck={false}
            />
          </label>
        ))}
        <fieldset className="schema-group">
          <legend>Workflow grants</legend>
          {workflows.data?.map(
            (workflow) =>
              workflow.id && (
                <label className="actions" key={workflow.id}>
                  <input
                    type="checkbox"
                    checked={selected.includes(workflow.id)}
                    onChange={(event) => {
                      form.setValue(
                        'workflowIds',
                        event.target.checked
                          ? [...selected, workflow.id!]
                          : selected.filter((value) => value !== workflow.id),
                      );
                    }}
                  />
                  {workflow.name}
                </label>
              ),
          )}
          {workflows.data?.length === 0 && (
            <small>No active workflows to grant.</small>
          )}
          {selected
            .filter(
              (value) =>
                !workflows.data?.some((workflow) => workflow.id === value),
            )
            .map((value) => (
              <label className="actions" key={value}>
                <input
                  type="checkbox"
                  checked
                  onChange={() =>
                    form.setValue(
                      'workflowIds',
                      selected.filter((id) => id !== value),
                    )
                  }
                />
                <code>{value}</code>
              </label>
            ))}
        </fieldset>
        <Problem error={workflows.error || command.error} />
        <Button type="submit" variant="primary" disabled={command.pending}>
          {item ? 'Replace credential' : 'Create credential'}
        </Button>
      </form>
    </Modal>
  );
}
