import { describe, it, expect } from 'vitest';
import {
  graph,
  reachable,
  ancestors,
  validateWorkflow,
} from '../../packages/workflow-engine/src/graph/index.js';
import { createRegistry } from '../../packages/integrations/src/index.js';
import { basic, conditional } from '../fixtures/workflow.js';
const registry = createRegistry();
describe('DAG algorithms', () => {
  it('sorts diamond and computes degrees', () => {
    const w = conditional(),
      g = graph(w);
    expect(g.order[0]).toBe('start');
    expect(g.order.at(-1)).toBe('join');
    expect(g.indegree.get('join')).toBe(2);
    expect(g.outdegree.get('if')).toBe(2);
    expect(g.leaves).toEqual(['join']);
    expect(reachable(w, 'start').size).toBe(5);
    expect(ancestors(w, 'join')).toEqual(new Set(['yes', 'no', 'if', 'start']));
    expect(validateWorkflow(w, registry)).toEqual(w);
  });
  it.each([
    'duplicate',
    'cycle',
    'self',
    'missing',
    'duplicate-edge',
    'unreachable',
    'empty',
    'type',
    'config',
    'port',
    'trigger',
    'reference',
  ])('rejects %s', (kind) => {
    const w = basic();
    switch (kind) {
      case 'duplicate':
        w.nodes.push(w.nodes[0]!);
        break;
      case 'cycle':
        w.edges.push({
          source: 'save',
          target: 'start',
          sourcePort: 'default',
        });
        break;
      case 'self':
        w.edges.push({ source: 'save', target: 'save', sourcePort: 'default' });
        break;
      case 'missing':
        w.edges[0]!.target = 'unknown';
        break;
      case 'duplicate-edge':
        w.edges.push(w.edges[0]!);
        break;
      case 'unreachable':
        w.edges = [];
        break;
      case 'empty':
        w.nodes = [];
        w.edges = [];
        break;
      case 'type':
        w.nodes[1]!.type = 'llm';
        break;
      case 'config':
        w.nodes[1]!.config = { operation: 'DROP' };
        break;
      case 'port':
        w.edges[0]!.sourcePort = 'true';
        break;
      case 'trigger':
        w.nodes[1]!.type = 'manual_trigger';
        w.nodes[1]!.config = {};
        break;
      case 'reference':
        w.nodes[1]!.config.value = '{{nodes.save.output}}';
        break;
    }
    expect(() => validateWorkflow(w, registry)).toThrow();
  });
  it('rejects graph size overflow', () => {
    const w = basic();
    w.nodes = Array.from({ length: 501 }, (_, i) => ({
      ...w.nodes[0]!,
      id: `n${i}`,
    }));
    expect(() => validateWorkflow(w, registry)).toThrow();
  });
  it.each([
    'prefix {{trigger.input.id}}',
    '{{trigger.input.id',
    '{{nodes.unknown.output}}',
  ])('rejects invalid whole-value references: %s', (value) => {
    const w = basic();
    w.nodes[1]!.config.value = value;
    expect(() => validateWorkflow(w, registry)).toThrow();
  });
});
