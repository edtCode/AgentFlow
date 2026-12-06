import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useWorkspace } from '../app/workspace';
import { useCommand } from '../components/command';
import { nodeStyle } from '../components/node-style';
import { Button, Modal, Page, Problem } from '../components/ui';
import { api, pages } from '../lib/api';
import { label } from '../lib/format';
import { Canvas } from './canvas';
import { toCanvas, type Definition, type WireDefinition } from './graph';
import support from '../../../../examples/part2/customer-support.json';
import github from '../../../../examples/part2/github-review.json';
import invoice from '../../../../examples/part2/invoice.json';
import ingestion from '../../../../examples/part2/knowledge-ingestion.json';
import basic from '../../../../examples/workflows/01-basic.json';
import parallel from '../../../../examples/workflows/02-parallel.json';
import conditions from '../../../../examples/workflows/03-conditional.json';
import fault from '../../../../examples/workflows/04-fault-tolerant.json';

const templates = [
  {
    key: 'support',
    title: 'AI Customer Support Automation',
    description:
      'Classify, retrieve policy context, and review a synthetic customer reply.',
    note: 'Requires a mock knowledge base with a relevant shipping-policy document. Example input: {"question":"How do I track express shipping?","customerEmail":"customer@example.test"}',
    source: support,
  },
  {
    key: 'github',
    title: 'AI GitHub Code Review Automation',
    description: 'Create a proposed check from a synthetic pull request event.',
    note: 'Requires a webhook trigger and an operator-signed synthetic delivery. Integration nodes are set to mock mode.',
    source: github,
  },
  {
    key: 'invoice',
    title: 'Intelligent Invoice Processing',
    description:
      'Extract invoice fields and route exceptions through an approval.',
    note: 'Uses synthetic invoice input and mock integration mode. See the example documentation for input fields.',
    source: invoice,
  },
  {
    key: 'ingestion',
    title: 'Knowledge ingestion',
    description: 'A dedicated two-node workflow for document ingestion.',
    note: 'Publish this workflow, then select its published version when creating the knowledge base. Uploading a document initiates its run.',
    source: ingestion,
  },
  {
    key: 'conditional',
    title: 'Conditional routing',
    description: 'Branch, transform and merge based on a manual input.',
    note: 'No external network dependencies. Try {"enabled":true,"recordKey":"demo"} or consult the example.',
    source: conditions,
  },
  {
    key: 'basic',
    title: 'Basic automation',
    description: 'Request, transform and persist structured data.',
    note: 'Requires an operator-configured public HTTPS fixture hostname.',
    source: basic,
  },
  {
    key: 'parallel',
    title: 'Parallel requests',
    description: 'Fan out requests and merge their outputs.',
    note: 'Requires an operator-configured public HTTPS fixture hostname.',
    source: parallel,
  },
  {
    key: 'fault',
    title: 'Fault-tolerant execution',
    description: 'Observe bounded retries and durable delay.',
    note: 'Requires an operator-configured public HTTPS fixture hostname.',
    source: fault,
  },
];

export default function Templates() {
  const { id, can } = useWorkspace();
  const [search, setSearch] = useSearchParams();
  const template = templates.find(
    (entry) => entry.key === search.get('template'),
  );
  return (
    <Page
      title="Workflow templates"
      description="Preview the repository’s example workflows and import an editable draft."
    >
      <div className="template-grid">
        {templates.map((entry) => (
          <article className="panel stack template-card" key={entry.key}>
            <TemplateArt source={entry.source as Definition} />
            <h2>{entry.title}</h2>
            <p className="muted">{entry.description}</p>
            <small>{entry.source.nodes.length} nodes</small>
            <Button onClick={() => setSearch({ template: entry.key })}>
              Preview workflow <ArrowRight size={15} />
            </Button>
          </article>
        ))}
      </div>
      {template && (
        <Preview
          key={template.key}
          template={template}
          id={id}
          editable={can('MEMBER')}
          close={() => setSearch({})}
        />
      )}
    </Page>
  );
}
function TemplateArt({ source }: { source: Definition }) {
  const depths = new Map(source.nodes.map((node) => [node.id, 0]));
  // Each pass carries the depth one edge farther through the sample DAG.
  for (let pass = 1; pass < source.nodes.length; pass++) {
    for (const edge of source.edges) {
      depths.set(
        edge.target,
        Math.max(
          depths.get(edge.target) ?? 0,
          (depths.get(edge.source) ?? 0) + 1,
        ),
      );
    }
  }
  const last = Math.max(1, ...depths.values());
  const points = new Map(
    source.nodes.map((node) => {
      const depth = depths.get(node.id) ?? 0;
      const lane = source.nodes.filter((item) => depths.get(item.id) === depth);
      return [
        node.id,
        {
          x: 20 + (240 * depth) / last,
          y: (80 * (lane.indexOf(node) + 1)) / (lane.length + 1),
          tone: nodeStyle(node.type).tone,
        },
      ] as const;
    }),
  );
  return (
    <svg className="template-art" viewBox="0 0 280 80" aria-hidden>
      {source.edges.map((edge) => {
        const from = points.get(edge.source);
        const to = points.get(edge.target);
        if (!from || !to) return null;
        const mid = (from.x + to.x) / 2;
        return (
          <path
            key={`${edge.source}-${edge.sourcePort ?? 'default'}-${edge.target}`}
            d={`M${from.x} ${from.y} C${mid} ${from.y} ${mid} ${to.y} ${to.x} ${to.y}`}
            strokeWidth={2}
          />
        );
      })}
      {[...points].map(([id, { x, y, tone }]) => (
        <g key={id} data-tone={tone}>
          <rect x={x - 11} y={y - 8} width={22} height={16} rx={4} />
          <circle cx={x} cy={y} r={2.5} />
        </g>
      ))}
    </svg>
  );
}
function Preview({
  template,
  id,
  editable,
  close,
}: {
  template: (typeof templates)[number];
  id: string;
  editable: boolean;
  close: () => void;
}) {
  const [base, setBase] = useState('');
  const [name, setName] = useState(template.title);
  const navigate = useNavigate();
  const cache = useQueryClient();
  const command = useCommand<void>();
  const bases = useQuery({
    queryKey: ['workspace', id, 'knowledge-bases'],
    enabled: template.key === 'support',
    queryFn: ({ signal }) =>
      pages((offset) =>
        api('/api/v1/workspaces/{workspaceId}/knowledge-bases', 'get', {
          params: { workspaceId: id },
          signal,
          query: { offset, limit: 100 },
        }),
      ),
  });
  const source = template.source as Definition;
  const definition = {
    ...source,
    name,
    nodes: source.nodes.map((node) => {
      if (template.key !== 'support' || node.type !== 'rag_response')
        return node;
      const config = { ...node.config };
      delete config.knowledgeBaseId;
      if (base) config.knowledgeBaseId = base;
      return { ...node, config };
    }),
  };
  const graph = toCanvas(definition);
  return (
    <Modal
      title={template.title}
      description={template.note}
      onClose={close}
      locked={command.pending}
    >
      <div className="canvas template-canvas">
        <Canvas readOnly nodes={graph.nodes} edges={graph.edges} />
      </div>
      <p className="muted">
        {source.nodes.map((node) => label(node.type)).join(' → ')}
      </p>
      {editable && (
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault();
            void command.run(async () => {
              const result = await api(
                '/api/v1/workspaces/{workspaceId}/workflows',
                'post',
                {
                  params: { workspaceId: id },
                  body: { ...definition, name: name.trim() } as WireDefinition,
                },
              );
              await cache.invalidateQueries({
                queryKey: ['workspace', id, 'workflows'],
              });
              await cache.invalidateQueries({
                queryKey: ['workspace', id, 'workflow-options'],
              });
              navigate(`/w/${id}/workflows/${result.id}`);
            });
          }}
        >
          <label>
            Draft name
            <input
              required
              maxLength={200}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {template.key === 'support' && (
            <label>
              Mock knowledge base
              <select
                value={base}
                onChange={(event) => setBase(event.target.value)}
              >
                <option value="">Configure later in draft</option>
                {bases.data
                  ?.filter((item) => item.provider === 'mock')
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
              </select>
            </label>
          )}
          <Problem error={bases.error || command.error} />
          <Button
            type="submit"
            variant="primary"
            disabled={command.pending || !name.trim()}
          >
            Import draft
          </Button>
        </form>
      )}
    </Modal>
  );
}
