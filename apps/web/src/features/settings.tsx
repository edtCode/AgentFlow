import { useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { UserRound } from 'lucide-react';
import {
  ThemeSelect,
  useMembers,
  useWorkspace,
  type Role,
} from '../app/workspace';
import { useCommand } from '../components/command';
import { Button, Page, Problem } from '../components/ui';
import { api } from '../lib/api';
import { Budget } from './budget';

export default function Settings() {
  const { id, can, workspace, role, user } = useWorkspace();
  const members = useMembers(id);
  const cache = useQueryClient();
  const update = useCommand<void>();
  const memberAction = useCommand<void>();
  const form = useForm({
    defaultValues: {
      name: workspace.name,
      concurrency: workspace.concurrency,
      maxRuns: workspace.maxRuns,
    },
  });
  const add = useForm<{ userId: string; role: Role }>({
    defaultValues: { role: 'VIEWER' },
  });
  const choices: Role[] =
    role === 'OWNER'
      ? ['VIEWER', 'MEMBER', 'ADMIN', 'OWNER']
      : ['VIEWER', 'MEMBER'];
  const refresh = async () => {
    cache.removeQueries({
      queryKey: ['workspace', id],
      predicate: (query) =>
        !['members', 'profile'].includes(String(query.queryKey[2])) &&
        query.getObserversCount() === 0,
    });
    await cache.invalidateQueries({ queryKey: ['workspace', id] });
  };
  return (
    <Page
      title="Workspace settings"
      description="Manage workspace identity, capacity, memberships and AI spending policy."
    >
      <section className="panel stack settings-account" id="account">
        <h2 className="icon-heading">
          <UserRound size={18} /> Account settings
        </h2>
        <div className="section-heading">
          <div>
            <strong>{user.email}</strong>
            <p>
              <code>{user.id}</code>
            </p>
          </div>
          <ThemeSelect label="Account theme" />
        </div>
      </section>
      <section className="panel stack">
        <h2>Workspace profile</h2>
        <code>{id}</code>
        <form
          className="form"
          onSubmit={form.handleSubmit((values) =>
            update.run(async () => {
              await api('/api/v1/workspaces/{workspaceId}', 'patch', {
                params: { workspaceId: id },
                body: role === 'OWNER' ? values : { name: values.name },
              });
              await Promise.all([
                cache.invalidateQueries({ queryKey: ['workspaces'] }),
                refresh(),
              ]);
            }),
          )}
        >
          <label>
            Name
            <input
              {...form.register('name')}
              required
              maxLength={200}
              readOnly={!can('ADMIN')}
            />
          </label>
          <label>
            Concurrent tasks
            <input
              type="number"
              min={1}
              max={100}
              {...form.register('concurrency', { valueAsNumber: true })}
              readOnly={role !== 'OWNER'}
            />
          </label>
          <label>
            Active run limit
            <input
              type="number"
              min={1}
              max={10000}
              {...form.register('maxRuns', { valueAsNumber: true })}
              readOnly={role !== 'OWNER'}
            />
          </label>
          {can('ADMIN') && (
            <Button type="submit" variant="primary" disabled={update.pending}>
              Save workspace
            </Button>
          )}
        </form>
        <Problem error={update.error} />
      </section>
      <section className="panel stack">
        <h2>Members</h2>
        <p className="muted">
          Add an existing account using the user ID shown in its account menu.
        </p>
        {can('ADMIN') && (
          <form
            className="actions"
            onSubmit={add.handleSubmit((body) =>
              memberAction.run(async () => {
                await api('/api/v1/workspaces/{workspaceId}/members', 'post', {
                  params: { workspaceId: id },
                  body,
                });
                add.reset();
                await refresh();
              }),
            )}
          >
            <label>
              User ID
              <input required {...add.register('userId')} />
            </label>
            <label>
              Role
              <select {...add.register('role')}>
                {choices.map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
            <Button type="submit" disabled={memberAction.pending}>
              Add member
            </Button>
          </form>
        )}
        <Problem error={memberAction.error} />
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th>Role</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {members.data?.map((member) => {
                const userId = member.user_id;
                const editable = Boolean(
                  userId &&
                  can('ADMIN') &&
                  (role === 'OWNER' ||
                    !['OWNER', 'ADMIN'].includes(member.role ?? '')) &&
                  userId !== user.id,
                );
                return (
                  <tr key={userId}>
                    <td>
                      {member.email}
                      {userId === user.id ? ' (you)' : ''}
                    </td>
                    <td>
                      {editable && userId ? (
                        <select
                          aria-label={`Role for ${member.email}`}
                          disabled={memberAction.pending}
                          value={member.role}
                          onChange={(event) => {
                            const selected = event.target.value as Role;
                            void memberAction.run(async () => {
                              await api(
                                '/api/v1/workspaces/{workspaceId}/members/{userId}',
                                'patch',
                                {
                                  params: { workspaceId: id, userId },
                                  body: { role: selected },
                                },
                              );
                              await refresh();
                            });
                          }}
                        >
                          {choices.map((value) => (
                            <option key={value}>{value}</option>
                          ))}
                        </select>
                      ) : (
                        member.role
                      )}
                    </td>
                    <td>
                      {editable && userId && (
                        <Button
                          variant="danger"
                          disabled={memberAction.pending}
                          onClick={() => {
                            if (
                              window.confirm(
                                `Remove ${member.email} from this workspace?`,
                              )
                            )
                              void memberAction.run(async () => {
                                await api(
                                  '/api/v1/workspaces/{workspaceId}/members/{userId}',
                                  'delete',
                                  { params: { workspaceId: id, userId } },
                                );
                                await refresh();
                              });
                          }}
                        >
                          Remove
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <Budget />
    </Page>
  );
}
