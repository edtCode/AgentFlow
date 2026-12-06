import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  Activity,
  ArrowUpRight,
  Ellipsis,
  Plus,
  Search,
  Workflow,
} from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useWorkspace } from '../app/workspace';
import { useCommand } from '../components/command';
import {
  Button,
  Empty,
  Loading,
  Modal,
  PAGE_SIZE,
  Page,
  Pagination,
  Problem,
  Status,
} from '../components/ui';
import { api } from '../lib/api';
import { date } from '../lib/format';
import { blankGraph, type WireDefinition } from './graph';

export default function Workflows() {
  const { id, can } = useWorkspace();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const [search, setSearch] = useSearchParams();
  const [name, setName] = useState('');
  const create = useCommand<void>();
  const filter = search.get('q') ?? '';
  const order = search.get('order') === 'asc' ? 'asc' : 'desc';
  const creating = can('MEMBER') && search.get('new') === '1';
  function change(values: Record<string, string>) {
    const next = new URLSearchParams(search);
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setSearch(next, { replace: true });
  }
  const offset = Math.min(
    100_000,
    Math.max(0, Number(search.get('offset')) || 0),
  );
  const query = useQuery({
    queryKey: ['workspace', id, 'workflows', filter, offset, order],
    queryFn: ({ signal }) =>
      api('/api/v1/workspaces/{workspaceId}/workflows', 'get', {
        params: { workspaceId: id },
        query: { search: filter, limit: PAGE_SIZE, offset, order },
        signal,
      }),
  });
  return (
    <Page
      title="Workflows"
      description="Manage drafts and published workflow definitions."
      actions={
        <div className="actions">
          <Link className="button" to="../templates">
            Browse templates
          </Link>
          {can('MEMBER') && (
            <Button variant="primary" onClick={() => change({ new: '1' })}>
              <Plus size={16} />
              New workflow
            </Button>
          )}
        </div>
      }
    >
      <div className="filters workflows-filters">
        <label className="search">
          <Search size={16} />
          <span className="sr-only">Search workflows</span>
          <input
            placeholder="Search by workflow name"
            maxLength={200}
            value={filter}
            onChange={(event) => change({ q: event.target.value, offset: '' })}
          />
        </label>
        <select
          aria-label="Sort workflows"
          value={order}
          onChange={(event) =>
            change({ order: event.target.value, offset: '' })
          }
        >
          <option value="desc">Newest first</option>
          <option value="asc">Oldest first</option>
        </select>
      </div>
      <Problem error={query.error} />
      {query.isPending && <Loading />}
      {query.data?.length ? (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Workflow</th>
                  <th>Published version</th>
                  <th>Created</th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {query.data.map((workflow) => (
                  <tr key={workflow.id}>
                    <td>
                      <Link
                        className="workflow-row-title"
                        to={String(workflow.id)}
                      >
                        <Workflow size={17} aria-hidden /> {workflow.name}
                      </Link>
                    </td>
                    <td>
                      <div className="actions">
                        <Status
                          value={
                            workflow.latest_version ? 'PUBLISHED' : 'DRAFT'
                          }
                        />
                        {workflow.latest_version ? (
                          <code>v{workflow.latest_version}</code>
                        ) : null}
                      </div>
                    </td>
                    <td>{date(workflow.created_at)}</td>
                    <td>
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger asChild>
                          <Button
                            className="icon-button"
                            variant="ghost"
                            aria-label={`Actions for ${workflow.name}`}
                          >
                            <Ellipsis size={18} />
                          </Button>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Portal>
                          <DropdownMenu.Content
                            className="menu-content"
                            align="end"
                            sideOffset={5}
                          >
                            <DropdownMenu.Item className="menu-item" asChild>
                              <Link to={String(workflow.id)}>
                                <ArrowUpRight size={15} /> Open workflow
                              </Link>
                            </DropdownMenu.Item>
                            <DropdownMenu.Item className="menu-item" asChild>
                              <Link
                                to={`../runs?workflow=${encodeURIComponent(workflow.id ?? '')}`}
                              >
                                <Activity size={15} /> View runs
                              </Link>
                            </DropdownMenu.Item>
                          </DropdownMenu.Content>
                        </DropdownMenu.Portal>
                      </DropdownMenu.Root>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        query.data && (
          <Empty
            icon={filter ? Search : Workflow}
            title={
              filter
                ? 'No matching workflows'
                : offset
                  ? 'No workflows on this page'
                  : 'No workflows yet'
            }
            actions={
              filter ? (
                <Button onClick={() => change({ q: '', offset: '' })}>
                  Clear search
                </Button>
              ) : offset ? undefined : (
                <Link className="button" to="../templates">
                  Browse templates
                </Link>
              )
            }
          >
            {filter
              ? 'Try a different name.'
              : offset
                ? 'Go back to see earlier results.'
                : can('MEMBER')
                  ? 'Create a workflow or import an example from Templates.'
                  : 'An editor can create or import workflows for this workspace.'}
          </Empty>
        )
      )}
      {query.data && (offset > 0 || query.data.length >= PAGE_SIZE) && (
        <Pagination
          offset={offset}
          count={query.data.length}
          change={(value) => change({ offset: String(value) })}
        />
      )}
      {creating && (
        <Modal
          title="Create workflow"
          description="Start with a manual trigger. Add nodes and publish when it is ready."
          onClose={() => change({ new: '' })}
          locked={create.pending}
        >
          <form
            className="form"
            onSubmit={(event) => {
              event.preventDefault();
              void create.run(async () => {
                if (!name.trim()) return;
                const workflow = await api(
                  '/api/v1/workspaces/{workspaceId}/workflows',
                  'post',
                  {
                    params: { workspaceId: id },
                    body: {
                      ...blankGraph,
                      name: name.trim(),
                    } as WireDefinition,
                  },
                );
                await cache.invalidateQueries({
                  queryKey: ['workspace', id, 'workflows'],
                });
                navigate(`/w/${id}/workflows/${workflow.id}`);
              });
            }}
          >
            <label>
              Workflow name
              <input
                required
                maxLength={200}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <Problem error={create.error} />
            <Button
              type="submit"
              variant="primary"
              disabled={create.pending || !name.trim()}
            >
              Create workflow
            </Button>
          </form>
        </Modal>
      )}
    </Page>
  );
}
