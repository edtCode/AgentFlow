import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type NodeChange,
} from '@xyflow/react';
import {
  Copy,
  Ellipsis,
  GitBranch,
  Play,
  Redo2,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
  Undo2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Link,
  useBlocker,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router';
import { useStore } from 'zustand';
import { useWorkspace } from '../app/workspace';
import { useCommand } from '../components/command';
import { nodeStyle } from '../components/node-style';
import {
  Button,
  Loading,
  Modal,
  Page,
  Problem,
  formError,
} from '../components/ui';
import {
  ApiError,
  api,
  pages,
  workspaceResource,
  type Schema,
} from '../lib/api';
import { label } from '../lib/format';
import { Canvas } from './canvas';
import {
  ancestors,
  connectionProblem,
  createEditor,
  definitionFingerprint,
  fromCanvas,
  toCanvas,
  type CanvasNode,
  type Definition,
  type WireDefinition,
} from './graph';
import { JsonInput, SchemaFields, object, type JsonObject } from './schema';
import { Triggers } from './triggers';
import { useVersions } from './versions';

type RegistryNode = Schema<'NodeType'>;
export default function Editor() {
  const { workflowId = '' } = useParams();
  const { id } = useWorkspace();
  const query = useQuery({
    queryKey: ['workspace', id, 'workflow', workflowId],
    queryFn: async ({ signal }) => {
      const workflow = await api('/api/v1/workflows/{workflowId}', 'get', {
        params: { workflowId },
        signal,
      });
      return workspaceResource(id, workflow);
    },
  });
  if (query.isPending) return <Loading />;
  if (query.error)
    return (
      <Page
        title="Workflow unavailable"
        description="Open an accessible workflow to continue."
      >
        <Problem error={query.error} />
      </Page>
    );
  if (!query.data?.draft || query.data.workspace_id !== id)
    return (
      <Page
        title="Workflow unavailable"
        description="This workflow is outside the selected workspace."
      >
        <Link to="../workflows">Back to workflows</Link>
      </Page>
    );
  return (
    <ReactFlowProvider key={workflowId}>
      <EditorView
        workflow={query.data}
        workflowId={workflowId}
        definition={query.data.draft}
      />
    </ReactFlowProvider>
  );
}

function useWideScreen() {
  const [wide, setWide] = useState(
    () => window.matchMedia('(min-width: 900px)').matches,
  );
  useEffect(() => {
    const media = window.matchMedia('(min-width: 900px)');
    const sync = () => setWide(media.matches);
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  return wide;
}

function EditorView({
  workflow,
  workflowId,
  definition,
}: {
  workflow: Schema<'WorkflowEntity'>;
  workflowId: string;
  definition: Definition;
}) {
  const { id, can } = useWorkspace();
  const cache = useQueryClient();
  const flow = useReactFlow<CanvasNode>();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [store] = useState(() => createEditor(definition));
  const graph = useStore(store, (state) => state.graph);
  const saved = useStore(store, (state) => state.saved);
  const past = useStore(store, (state) => state.past.length);
  const future = useStore(store, (state) => state.future.length);
  const [jsonDirty, setJsonDirty] = useState(false);
  const dirty = saved !== definitionFingerprint(fromCanvas(graph)) || jsonDirty;
  const baseline = useRef(definitionFingerprint(definition));
  const dragStart = useRef(graph);
  const [nodeSearch, setNodeSearch] = useState('');
  const [selected, setSelected] = useState('');
  const [notice, setNotice] = useState('');
  const [showExecute, setShowExecute] = useState(false);
  const [showArchive, setShowArchive] = useState(false);
  const [showTriggers, setShowTriggers] = useState(false);
  const wide = useWideScreen();
  const previousWidthMode = useRef(wide);
  const { fitView } = flow;
  useEffect(() => {
    if (previousWidthMode.current === wide) return;
    const frame = requestAnimationFrame(() => {
      previousWidthMode.current = wide;
      void fitView({ padding: 0.24, maxZoom: 1.15 });
    });
    return () => cancelAnimationFrame(frame);
  }, [fitView, wide]);
  const version = Number(params.get('version')) || undefined;
  const readOnly = Boolean(
    version || !can('MEMBER') || workflow.archived_at || !wide,
  );
  const command = useCommand<void>();
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty]);
  const versions = useVersions(id, workflowId);
  const historical = useQuery({
    queryKey: ['workspace', id, 'version', workflowId, version],
    enabled: !!version,
    queryFn: ({ signal }) =>
      api('/api/v1/workflows/{workflowId}/versions/{version}', 'get', {
        params: { workflowId, version: version! },
        signal,
      }),
  });
  const registry = useQuery({
    queryKey: ['registry'],
    queryFn: ({ signal }) => api('/api/v1/node-types', 'get', { signal }),
    staleTime: 300_000,
  });
  const historicalGraph = useMemo(
    () =>
      historical.data?.definition
        ? toCanvas(historical.data.definition)
        : undefined,
    [historical.data?.definition],
  );
  const active = version && historicalGraph ? historicalGraph : graph;
  const node = active.nodes.find((item) => item.id === selected);
  const detail = useQuery({
    queryKey: ['registry', node?.data.definition.type],
    enabled: !!node,
    queryFn: ({ signal }) =>
      api('/api/v1/node-types/{type}', 'get', {
        params: { type: node!.data.definition.type },
        signal,
      }),
    staleTime: 300_000,
  });
  const operationsAllowed = can('MEMBER') && !workflow.archived_at;
  const executeVersions =
    versions.data?.filter((item) =>
      item.definition?.nodes.some((entry) => entry.type === 'manual_trigger'),
    ) ?? [];
  const list =
    registry.data?.filter(
      (item) =>
        item.type &&
        `${item.type} ${label(item.type)} ${item.description}`
          .toLowerCase()
          .includes(nodeSearch.toLowerCase()),
    ) ?? [];
  const groups = new Map<string, RegistryNode[]>();
  for (const item of list) {
    const group = nodeStyle(item.type ?? '').name;
    groups.set(group, [...(groups.get(group) ?? []), item]);
  }
  const update = store.getState().update;
  const selectedIds = new Set(
    active.nodes
      .filter((item) => item.selected || item.id === selected)
      .map((item) => item.id),
  );
  const [source, setSource] = useState('');
  const [target, setTarget] = useState('');
  const [port, setPort] = useState('default');
  const availablePorts = (nodeId: string) =>
    registry.data?.find(
      (item) =>
        item.type ===
        graph.nodes.find((entry) => entry.id === nodeId)?.data.definition.type,
    )?.ports ?? ['default'];
  const targets = new Set(active.edges.map((edge) => edge.target));
  const roots = active.nodes.filter((item) => !targets.has(item.id));
  const rootProblem =
    roots.length !== 1 || !roots[0]?.data.definition.type.endsWith('_trigger')
      ? 'Publishing requires one root, and that root must be a trigger.'
      : '';

  async function assertFresh() {
    const latest = await api('/api/v1/workflows/{workflowId}', 'get', {
      params: { workflowId },
    });
    if (
      !latest.draft ||
      definitionFingerprint(latest.draft) !== baseline.current
    ) {
      throw formError(
        'The saved draft changed on the server. Copy your edits if needed, then reopen the editor before saving or publishing.',
      );
    }
    return latest;
  }
  async function syncWorkflow() {
    await Promise.all([
      cache.invalidateQueries({
        queryKey: ['workspace', id, 'workflow', workflowId],
      }),
      cache.invalidateQueries({ queryKey: ['workspace', id, 'workflows'] }),
      cache.invalidateQueries({
        queryKey: ['workspace', id, 'workflow-options'],
      }),
      cache.invalidateQueries({
        queryKey: ['workspace', id, 'versions', workflowId],
      }),
    ]);
  }
  function save() {
    void command.run(async () => {
      const current = fromCanvas(store.getState().graph);
      await assertFresh();
      await api('/api/v1/workflows/{workflowId}', 'put', {
        params: { workflowId },
        body: current as WireDefinition,
      });
      const latest = await api('/api/v1/workflows/{workflowId}', 'get', {
        params: { workflowId },
      });
      if (latest.draft) baseline.current = definitionFingerprint(latest.draft);
      store.getState().savedAt(current);
      setNotice('Draft saved.');
      await syncWorkflow();
    });
  }
  function add(type: string, position?: { x: number; y: number }) {
    if (readOnly || !registry.data?.some((item) => item.type === type)) return;
    const nodeId = `${type}_${crypto.randomUUID().slice(0, 8)}`;
    const current = store.getState().graph;
    update({
      ...current,
      nodes: [
        ...current.nodes,
        {
          id: nodeId,
          type: 'workflow',
          position: position ?? {
            x: 60 + (current.nodes.length % 3) * 240,
            y: 60 + Math.floor(current.nodes.length / 3) * 120,
          },
          data: { definition: { id: nodeId, type, config: {} } },
        },
      ],
    });
    setSelected(nodeId);
  }
  function connect(connection: Connection) {
    const current = store.getState().graph;
    const problem = connectionProblem(connection, current);
    if (problem) {
      setNotice(problem);
      return;
    }
    setNotice('');
    const value = connection.sourceHandle ?? 'default';
    update({
      ...current,
      edges: addEdge(
        {
          ...connection,
          id: `${connection.source}:${value}:${connection.target}`,
          label: value === 'default' ? undefined : value,
        },
        current.edges,
      ),
    });
  }
  function editNode(patch: Partial<CanvasNode['data']['definition']>) {
    const current = store.getState().graph;
    update({
      ...current,
      nodes: current.nodes.map((item) =>
        item.id === selected
          ? {
              ...item,
              data: {
                ...item.data,
                definition: { ...item.data.definition, ...patch },
              },
            }
          : item,
      ),
    });
  }
  function changeNodes(changes: NodeChange<CanvasNode>[]) {
    if (version) return;
    const current = store.getState().graph;
    update(
      { ...current, nodes: applyNodeChanges(changes, current.nodes) },
      changes.some((change) =>
        ['add', 'remove', 'replace'].includes(change.type),
      ),
    );
  }
  function duplicate() {
    if (!node) return;
    const current = store.getState().graph;
    const next = `${node.data.definition.type}_${crypto.randomUUID().slice(0, 8)}`;
    update({
      ...current,
      nodes: [
        ...current.nodes,
        {
          id: next,
          type: 'workflow',
          position: { x: node.position.x + 40, y: node.position.y + 75 },
          data: { definition: { ...node.data.definition, id: next } },
        },
      ],
    });
    setSelected(next);
  }
  const canvasNodes = useMemo(() => {
    const ports = new Map(
      registry.data?.map((item) => [item.type, item.ports]),
    );
    return active.nodes.map((item) => ({
      ...item,
      data: { ...item.data, ports: ports.get(item.data.definition.type) },
    }));
  }, [active.nodes, registry.data]);
  return (
    <Page
      title={
        version
          ? `${workflow.name} · v${version}`
          : graph.properties.name || 'Untitled workflow'
      }
      description={
        version
          ? 'Immutable published workflow definition.'
          : 'Connect nodes, configure their inputs, and publish a version when the draft validates.'
      }
      actions={
        <div className="actions">
          <Link className="button" to={`/w/${id}/runs?workflow=${workflowId}`}>
            Run history
          </Link>
          {operationsAllowed && (
            <Button onClick={() => setShowTriggers((value) => !value)}>
              Triggers
            </Button>
          )}
          {operationsAllowed && (
            <Button
              variant="danger"
              disabled={dirty || command.pending}
              onClick={() => setShowArchive(true)}
            >
              Archive
            </Button>
          )}
        </div>
      }
    >
      <div className="editor-toolbar actions">
        <label>
          <span className="sr-only">Definition version</span>
          <select
            value={version ?? ''}
            onChange={(event) =>
              setParams(
                event.target.value ? { version: event.target.value } : {},
              )
            }
          >
            <option value="">Draft</option>
            {versions.data?.map((value) => (
              <option key={value.id} value={value.version}>
                Version {value.version}
              </option>
            ))}
          </select>
        </label>
        {!readOnly && (
          <>
            <Button
              aria-label="Undo"
              disabled={!past}
              onClick={store.getState().undo}
            >
              <Undo2 size={16} />
            </Button>
            <Button
              aria-label="Redo"
              disabled={!future}
              onClick={store.getState().redo}
            >
              <Redo2 size={16} />
            </Button>
            <Button
              disabled={
                !dirty ||
                jsonDirty ||
                command.pending ||
                !graph.properties.name.trim()
              }
              onClick={save}
            >
              <Save size={16} />
              Save draft
            </Button>
          </>
        )}
        {!version && (
          <Button
            disabled={dirty || command.pending}
            onClick={() => {
              setNotice('');
              void command.run(async () => {
                await api('/api/v1/workflows/{workflowId}/validate', 'post', {
                  params: { workflowId },
                });
                setNotice('The saved draft passed backend validation.');
              });
            }}
          >
            Validate
          </Button>
        )}
        {!readOnly && (
          <Button
            variant="primary"
            disabled={dirty || command.pending}
            onClick={() => {
              setNotice('');
              void command.run(async () => {
                await assertFresh();
                const published = await api(
                  '/api/v1/workflows/{workflowId}/publish',
                  'post',
                  { params: { workflowId } },
                );
                await syncWorkflow();
                setNotice(`Published version ${published.version}.`);
              });
            }}
          >
            Publish
          </Button>
        )}
        {operationsAllowed && !!executeVersions.length && (
          <Button onClick={() => setShowExecute(true)}>
            <Play size={15} />
            Execute
          </Button>
        )}
        <span className="draft-indicator" data-dirty={dirty} role="status">
          {version
            ? 'Read only'
            : dirty
              ? jsonDirty
                ? 'Apply advanced JSON to save'
                : 'Unsaved changes'
              : 'Draft saved'}
        </span>
      </div>
      {!wide && (
        <p className="muted">
          The graph is read-only on narrow screens. Open it on a wider screen to
          edit.
        </p>
      )}
      {(version ? historical.isPending : registry.isPending) && <Loading />}
      <Problem error={historical.error || registry.error || versions.error} />
      <details
        className="panel validation-panel"
        open={Boolean(notice || command.error || rootProblem)}
      >
        <summary>Validation and activity</summary>
        <div aria-live="polite">
          {notice ||
            rootProblem ||
            'Validation checks the server’s saved draft, including the root trigger and node configuration.'}
        </div>
        <Problem error={command.error} />
      </details>
      {(!version || historical.data?.definition) && (
        <div className={`editor ${readOnly ? 'editor-readonly' : ''}`}>
          {!readOnly && (
            <aside className="editor-library">
              <h2>Node library</h2>
              <label className="library-search">
                <Search size={15} aria-hidden />
                <input
                  aria-label="Find a node"
                  placeholder="Find a node…"
                  value={nodeSearch}
                  onChange={(event) => setNodeSearch(event.target.value)}
                />
              </label>
              {!list.length && !registry.isPending && !registry.error && (
                <p className="muted">
                  No matching nodes. Try a different search.
                </p>
              )}
              {[...groups].map(([group, entries]) => (
                <div className="stack" key={group}>
                  <h3>{group}</h3>
                  {entries.map((item) => {
                    const { icon: Icon, tone } = nodeStyle(item.type!);
                    return (
                      <Button
                        variant="ghost"
                        key={item.type}
                        data-tone={tone}
                        draggable
                        onDragStart={(event) => {
                          event.dataTransfer.setData(
                            'application/agentflow-node',
                            item.type ?? '',
                          );
                          event.dataTransfer.effectAllowed = 'copy';
                        }}
                        onClick={() => add(item.type!)}
                      >
                        <Icon className="category-icon" size={16} aria-hidden />{' '}
                        {label(item.type!)}
                      </Button>
                    );
                  })}
                </div>
              ))}
            </aside>
          )}
          <div
            className="canvas"
            onDragOver={(event) => {
              if (!readOnly) event.preventDefault();
            }}
            onDrop={(event) => {
              if (readOnly) return;
              event.preventDefault();
              add(
                event.dataTransfer.getData('application/agentflow-node'),
                flow.screenToFlowPosition({
                  x: event.clientX,
                  y: event.clientY,
                }),
              );
            }}
          >
            <Canvas
              key={version ?? 'draft'}
              readOnly={readOnly}
              nodes={canvasNodes}
              edges={active.edges}
              onNodeClick={(_, item) => {
                if (!jsonDirty || window.confirm('Discard unapplied JSON?')) {
                  setSelected(item.id);
                  setJsonDirty(false);
                }
              }}
              onNodesChange={changeNodes}
              onEdgesChange={(changes) => {
                if (!readOnly) {
                  const current = store.getState().graph;
                  update(
                    {
                      ...current,
                      edges: applyEdgeChanges(changes, current.edges),
                    },
                    changes.some((change) => change.type !== 'select'),
                  );
                }
              }}
              onNodeDragStart={() => {
                dragStart.current = store.getState().graph;
              }}
              onNodeDragStop={() => {
                const current = store.getState().graph;
                if (
                  definitionFingerprint(fromCanvas(current)) !==
                  definitionFingerprint(fromCanvas(dragStart.current))
                ) {
                  update(dragStart.current, false);
                  update(current);
                }
              }}
              onConnect={readOnly ? undefined : connect}
            />
          </div>
          <aside className="editor-inspector">
            <h2>
              <SlidersHorizontal size={15} aria-hidden />
              {node ? label(node.data.definition.type) : 'Workflow settings'}
            </h2>
            {node ? (
              <>
                <code>{node.id}</code>
                <p className="muted">{detail.data?.description}</p>
                <Problem error={detail.error} />
                {detail.data && (
                  <details>
                    <summary>Input and output</summary>
                    <p>{detail.data.input}</p>
                    <p>{detail.data.output}</p>
                    <p>Ports: {detail.data.ports?.join(', ') || 'None'}</p>
                  </details>
                )}
                {!readOnly && (
                  <div className="actions">
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger asChild>
                        <Button>
                          <Ellipsis size={15} aria-hidden /> Node actions
                        </Button>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content
                          className="menu-content"
                          align="start"
                          sideOffset={6}
                        >
                          <DropdownMenu.Item
                            className="menu-item"
                            onSelect={duplicate}
                          >
                            <Copy size={15} /> Duplicate node
                          </DropdownMenu.Item>
                          <DropdownMenu.Item
                            className="menu-item menu-danger"
                            onSelect={() => {
                              const current = store.getState().graph;
                              update({
                                ...current,
                                nodes: current.nodes.filter(
                                  (item) => !selectedIds.has(item.id),
                                ),
                                edges: current.edges.filter(
                                  (edge) =>
                                    !selectedIds.has(edge.source) &&
                                    !selectedIds.has(edge.target),
                                ),
                              });
                              setSelected('');
                              setJsonDirty(false);
                            }}
                          >
                            <Trash2 size={15} /> Delete selected nodes
                          </DropdownMenu.Item>
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                    <Button
                      onClick={() => {
                        if (
                          !jsonDirty ||
                          window.confirm('Discard unapplied JSON?')
                        ) {
                          setSelected('');
                          setJsonDirty(false);
                        }
                      }}
                    >
                      Settings
                    </Button>
                  </div>
                )}
                {readOnly ? (
                  <pre>{JSON.stringify(node.data.definition, null, 2)}</pre>
                ) : (
                  <NodeConfig
                    key={node.id}
                    node={node}
                    workflowId={workflowId}
                    schema={detail.data?.config}
                    references={[
                      '{{trigger.input}}',
                      '{{trigger.input.number}}',
                      ...ancestors(node.id, active.edges).map(
                        (ancestor) => `{{nodes.${ancestor}.output}}`,
                      ),
                    ]}
                    change={editNode}
                    onDraft={setJsonDirty}
                  />
                )}
              </>
            ) : !readOnly ? (
              <>
                <label>
                  Workflow name
                  <input
                    maxLength={200}
                    value={graph.properties.name}
                    onChange={(event) =>
                      update({
                        ...graph,
                        properties: {
                          ...graph.properties,
                          name: event.target.value,
                        },
                      })
                    }
                  />
                </label>
                <label>
                  Description
                  <textarea
                    maxLength={2000}
                    value={graph.properties.description ?? ''}
                    onChange={(event) =>
                      update({
                        ...graph,
                        properties: {
                          ...graph.properties,
                          description: event.target.value,
                        },
                      })
                    }
                  />
                </label>
                <JsonInput
                  title="Execution settings"
                  value={graph.properties.settings ?? {}}
                  objectOnly
                  onChange={(value) =>
                    update({
                      ...graph,
                      properties: {
                        ...graph.properties,
                        settings: value as Definition['settings'],
                      },
                    })
                  }
                  onDraft={setJsonDirty}
                />
              </>
            ) : (
              <p className="muted">
                Select a node to inspect its configuration.
              </p>
            )}
          </aside>
        </div>
      )}
      {!readOnly && (
        <details className="panel">
          <summary>
            <GitBranch size={15} /> Connect nodes by ID
          </summary>
          <form
            className="actions"
            onSubmit={(event) => {
              event.preventDefault();
              if (source && target)
                connect({
                  source,
                  target,
                  sourceHandle: port,
                  targetHandle: null,
                });
            }}
          >
            <label>
              Source node
              <select
                value={source}
                onChange={(event) => {
                  setSource(event.target.value);
                  setPort(availablePorts(event.target.value)[0] ?? 'default');
                }}
              >
                <option value="">Select source</option>
                {graph.nodes.map((item) => (
                  <option key={item.id}>{item.id}</option>
                ))}
              </select>
            </label>
            <label>
              Output port
              <select
                value={port}
                onChange={(event) => setPort(event.target.value)}
              >
                {availablePorts(source).map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
            <label>
              Target node
              <select
                value={target}
                onChange={(event) => setTarget(event.target.value)}
              >
                <option value="">Select target</option>
                {graph.nodes.map((item) => (
                  <option key={item.id}>{item.id}</option>
                ))}
              </select>
            </label>
            <Button
              type="submit"
              disabled={
                !source || !target || !availablePorts(source).includes(port)
              }
            >
              Connect
            </Button>
          </form>
        </details>
      )}
      {showTriggers && (
        <Triggers
          workflowId={workflowId}
          versions={versions.data ?? []}
          editable={!!operationsAllowed}
        />
      )}
      {showExecute && (
        <Execute
          workflowId={workflowId}
          versions={executeVersions}
          preferred={version}
          close={() => setShowExecute(false)}
        />
      )}
      {showArchive && (
        <Modal
          title="Archive workflow?"
          description="Its triggers will be disabled. Published versions and execution history are retained."
          onClose={() => setShowArchive(false)}
          locked={command.pending}
        >
          <Problem error={command.error} />
          <Button
            variant="danger"
            disabled={command.pending}
            onClick={() => {
              void command.run(async () => {
                await api('/api/v1/workflows/{workflowId}', 'delete', {
                  params: { workflowId },
                });
                await syncWorkflow();
                navigate(`/w/${id}/workflows`);
              });
            }}
          >
            Archive workflow
          </Button>
        </Modal>
      )}
      {blocker.state === 'blocked' && (
        <Modal
          title="Leave without saving?"
          description="Unsaved draft changes will be lost."
          onClose={() => blocker.reset()}
        >
          <div className="actions">
            <Button onClick={() => blocker.reset()}>Keep editing</Button>
            <Button variant="danger" onClick={() => blocker.proceed()}>
              Discard changes
            </Button>
          </div>
        </Modal>
      )}
    </Page>
  );
}

function NodeConfig({
  node,
  workflowId,
  schema,
  references,
  change,
  onDraft,
}: {
  node: CanvasNode;
  workflowId: string;
  schema?: object;
  references: string[];
  change: (patch: Partial<CanvasNode['data']['definition']>) => void;
  onDraft: (dirty: boolean) => void;
}) {
  const { id, can } = useWorkspace();
  const config = node.data.definition.config ?? {};
  const isAgent = node.data.definition.type === 'ai_agent';
  const providers = useQuery({
    queryKey: ['ai-providers'],
    queryFn: ({ signal }) => api('/api/v1/ai/providers', 'get', { signal }),
    enabled: /ai_|llm|rag|extraction|extract|classif|embedding/.test(
      node.data.definition.type,
    ),
  });
  const tools = useQuery({
    queryKey: ['workspace', id, 'tools'],
    queryFn: ({ signal }) =>
      api('/api/v1/workspaces/{workspaceId}/tools', 'get', {
        params: { workspaceId: id },
        signal,
      }),
    enabled: isAgent && can('MEMBER'),
  });
  const credentials = useQuery({
    queryKey: ['workspace', id, 'credentials'],
    queryFn: ({ signal }) =>
      pages((offset) =>
        api('/api/v1/workspaces/{workspaceId}/credentials', 'get', {
          params: { workspaceId: id },
          signal,
          query: { limit: 100, offset },
        }),
      ),
    enabled: can('ADMIN'),
  });
  const providerConfig = object(config.llm) ? config.llm : config;
  const applyProvider = (patch: JsonObject) =>
    change({
      config:
        object(config.llm) || isAgent
          ? {
              ...config,
              llm: { ...(object(config.llm) ? config.llm : {}), ...patch },
            }
          : { ...config, ...patch },
    });
  const compatible =
    credentials.data?.filter(
      (item) => !item.revokedAt && item.workflowIds?.includes(workflowId),
    ) ?? [];
  const integrationKind: Record<string, string> = {
    github: 'github',
    slack_send: 'slack',
    email_send: 'email',
    external_postgres: 'postgres',
    credentialed_http_get: 'http',
  };
  const kind = integrationKind[node.data.definition.type];
  return (
    <div className="stack">
      {schema && (
        <SchemaFields
          schema={schema}
          value={config}
          change={(value) => change({ config: value })}
          references={references}
        />
      )}
      {kind && can('ADMIN') && (
        <label>
          Granted {kind} credential
          <select
            value=""
            onChange={(event) => {
              const credential = compatible.find(
                (item) => item.id === event.target.value,
              );
              if (credential?.id && credential.version)
                change({
                  config: {
                    ...config,
                    credential: {
                      id: credential.id,
                      version: credential.version,
                    },
                  },
                });
            }}
          >
            <option value="">Select credential reference</option>
            {compatible
              .filter((item) => item.kind === kind)
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} · v{item.version}
                </option>
              ))}
          </select>
        </label>
      )}
      {providers.data &&
        (isAgent ||
          object(config.llm) ||
          Object.hasOwn(config, 'provider') ||
          node.data.definition.type === 'llm') && (
          <details className="schema-group">
            <summary>Provider catalog</summary>
            <label>
              Configured provider
              <select
                value={
                  typeof providerConfig.provider === 'string'
                    ? providerConfig.provider
                    : ''
                }
                onChange={(event) => {
                  if (event.target.value)
                    applyProvider({ provider: event.target.value });
                }}
              >
                <option value="">Select provider</option>
                {providers.data.map((item) => (
                  <option key={item.id}>{item.id}</option>
                ))}
              </select>
            </label>
            <label>
              Configured model
              <select
                value={
                  typeof providerConfig.model === 'string'
                    ? providerConfig.model
                    : ''
                }
                onChange={(event) => {
                  if (event.target.value)
                    applyProvider({ model: event.target.value });
                }}
              >
                <option value="">Select model</option>
                {providers.data
                  .find((item) => item.id === providerConfig.provider)
                  ?.models?.map((item) => (
                    <option key={item}>{item}</option>
                  ))}
              </select>
            </label>
            {can('ADMIN') && (
              <label>
                Granted provider credential
                <select
                  value=""
                  onChange={(event) => {
                    const credential = compatible.find(
                      (item) => item.id === event.target.value,
                    );
                    if (credential)
                      applyProvider({
                        credential: {
                          id: credential.id,
                          version: credential.version,
                        },
                      });
                  }}
                >
                  <option value="">Select credential reference</option>
                  {compatible
                    .filter((item) => item.kind === providerConfig.provider)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} · v{item.version}
                      </option>
                    ))}
                </select>
              </label>
            )}
          </details>
        )}
      {isAgent && (
        <details className="schema-group">
          <summary>Available named tools</summary>
          <Problem error={tools.error} />
          {tools.data?.map((entry) => (
            <p key={entry.id}>
              <strong>{entry.id}</strong> · {entry.effect} ·{' '}
              {entry.approval ? 'Approval required' : 'No tool approval'}
              <br />
              <small>{entry.description}</small>
            </p>
          ))}
          <label>
            Add a named binding
            <select
              value=""
              onChange={(event) => {
                const type = tools.data?.find(
                  (entry) => entry.id === event.target.value,
                )?.id;
                const current = Array.isArray(config.tools) ? config.tools : [];
                if (!type || current.length >= 12) return;
                const used = new Set(
                  current.flatMap((entry: unknown) =>
                    object(entry) ? [entry.name] : [],
                  ),
                );
                let name = type;
                for (let suffix = 2; used.has(name); suffix++)
                  name = `${type}_${suffix}`;
                change({
                  config: {
                    ...config,
                    tools: [...current, { name, binding: { type } }],
                  },
                });
              }}
            >
              <option value="">Choose a tool</option>
              {tools.data?.map((entry) => (
                <option key={entry.id}>{entry.id}</option>
              ))}
            </select>
          </label>
          <p className="muted">
            Complete the binding parameters in Tools or Advanced JSON. The API
            checks binding policy and permission.
          </p>
        </details>
      )}
      {!can('ADMIN') && (
        <p className="muted">
          Credential listing is restricted to administrators. Existing
          references remain in this draft.
        </p>
      )}
      <small>
        References replace a whole JSON value. Edit the chosen path as needed;
        missing fields resolve to null.
      </small>
      <details className="schema-group">
        <summary>Advanced JSON</summary>
        <JsonInput
          title="Node configuration JSON"
          value={config}
          objectOnly
          onChange={(value) => change({ config: value as JsonObject })}
          onDraft={onDraft}
        />
      </details>
      <details className="schema-group">
        <summary>Retry and timeout</summary>
        <label>
          Timeout (ms)
          <input
            type="number"
            min={100}
            max={300000}
            value={node.data.definition.timeoutMs ?? 30000}
            onChange={(event) => {
              if (event.target.value)
                change({ timeoutMs: event.target.valueAsNumber });
            }}
          />
        </label>
        <SchemaFields
          schema={{
            properties: {
              maxAttempts: { type: 'integer' },
              initialDelayMs: { type: 'integer' },
              multiplier: { type: 'number' },
              maxDelayMs: { type: 'integer' },
              jitter: { type: 'number' },
            },
          }}
          value={node.data.definition.retry ?? {}}
          change={(value) => change({ retry: value })}
        />
      </details>
    </div>
  );
}

function Execute({
  workflowId,
  versions,
  preferred,
  close,
}: {
  workflowId: string;
  versions: Schema<'Version'>[];
  preferred?: number;
  close: () => void;
}) {
  const { id } = useWorkspace();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const [version, setVersion] = useState(
    versions.find((item) => item.version === preferred)?.version ??
      versions[0]?.version,
  );
  const [input, setInput] = useState('{}');
  const nodes = (
    versions.find((item) => item.version === version)?.definition as
      | Definition
      | undefined
  )?.nodes;
  const sample = nodes?.some(
    (node) => node.type === 'rag_response' && node.id === 'policy',
  )
    ? { question: 'Express shipping tracking for order ORD-1' }
    : nodes?.some((node) => node.type === 'document_text' && node.id === 'text')
      ? {
          mediaType: 'text/plain',
          contentBase64: btoa(
            'Invoice INV-42. Vendor VENDOR-1. Line sum: 120.00. Total: 125.00 USD.',
          ),
        }
      : nodes?.some(
            (node) => node.type === 'condition' && node.id === 'check',
          ) &&
          nodes?.some(
            (node) =>
              node.type === 'database_operation' &&
              node.config?.key === '{{trigger.input.recordKey}}',
          )
        ? { enabled: true, recordKey: 'demo' }
        : undefined;
  const action = useRef<{ fingerprint: string; key: string } | undefined>(
    undefined,
  );
  const command = useCommand<void>();
  return (
    <Modal
      title="Execute published workflow"
      description="The run will use the selected immutable version."
      onClose={close}
      locked={command.pending}
    >
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          void command.run(async () => {
            let parsed: Schema<'Execute'>['input'];
            try {
              parsed = JSON.parse(input);
            } catch {
              throw formError('Enter valid JSON input.');
            }
            const body = { input: parsed, version };
            const fingerprint = JSON.stringify(body);
            if (action.current?.fingerprint !== fingerprint)
              action.current = { fingerprint, key: crypto.randomUUID() };
            const result = await api(
              '/api/v1/workflows/{workflowId}/execute',
              'post',
              {
                params: { workflowId },
                body,
                headers: { 'Idempotency-Key': action.current.key },
              },
            );
            if (!result.id) throw new ApiError(500);
            await cache.invalidateQueries({
              queryKey: ['workspace', id, 'runs'],
            });
            close();
            navigate(`/w/${id}/runs/${result.id}`);
          });
        }}
      >
        <label>
          Published version
          <select
            value={version}
            onChange={(event) => setVersion(Number(event.target.value))}
          >
            {versions.map((item) => (
              <option key={item.id} value={item.version}>
                Version {item.version}
              </option>
            ))}
          </select>
        </label>
        <label>
          Input JSON
          <textarea
            value={input}
            rows={7}
            className="mono"
            spellCheck={false}
            onChange={(event) => setInput(event.target.value)}
          />
        </label>
        {sample && (
          <Button onClick={() => setInput(JSON.stringify(sample, null, 2))}>
            Use synthetic example input
          </Button>
        )}
        <Problem error={command.error} />
        <Button
          type="submit"
          variant="primary"
          disabled={command.pending || !version}
        >
          Start execution
        </Button>
      </form>
    </Modal>
  );
}
