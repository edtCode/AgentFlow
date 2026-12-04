import { describe, it, expect } from 'vitest';
import { eligibility } from '../../packages/workflow-engine/src/scheduler/index.js';
import { assertTransition } from '../../packages/workflow-engine/src/state-machine/index.js';
import {
  retryDelay,
  logicalKey,
  fingerprint,
  canonical,
} from '../../packages/workflow-engine/src/retry/index.js';
import {
  resolve,
  path,
} from '../../packages/workflow-engine/src/context/variables.js';
import {
  evaluate,
  createRegistry,
} from '../../packages/integrations/src/index.js';
import {
  publicAddress,
  destination,
} from '../../packages/integrations/src/http/index.js';
import type { NodeRun } from '../../packages/workflow-engine/src/types/index.js';
import { conditional, basic } from '../fixtures/workflow.js';
function rows(): NodeRun[] {
  return conditional().nodes.map((n) => ({
    id: n.id,
    node_id: n.id,
    run_id: 'run',
    workspace_id: 'workspace',
    status: 'PENDING',
    output: null,
    ports: ['default'],
    available_at: new Date(),
    worker_id: null,
    fence: 0,
    attempt: 0,
    lease_until: null,
  }));
}
describe('persisted dependency decisions', () => {
  it('waits for all parent decisions', () => {
    const r = rows();
    r[2]!.status = 'SUCCEEDED';
    expect(eligibility(conditional(), 'join', r)).toBe('WAIT');
  });
  it('ignores inactive paths for active-success merge', () => {
    const r = rows();
    r[2]!.status = 'SUCCEEDED';
    r[3]!.status = 'SKIPPED';
    expect(eligibility(conditional(), 'join', r)).toBe('READY');
  });
  it('strict merge skips on skipped dependency', () => {
    const w = conditional();
    w.nodes[4]!.config.policy = 'ALL_SUCCESS';
    const r = rows();
    r[2]!.status = 'SUCCEEDED';
    r[3]!.status = 'SKIPPED';
    expect(eligibility(w, 'join', r)).toBe('SKIPPED');
  });
  it('marks false branch inactive and true branch ready', () => {
    const r = rows();
    r[1]!.status = 'SUCCEEDED';
    r[1]!.ports = ['true'];
    expect(eligibility(conditional(), 'no', r)).toBe('SKIPPED');
    expect(eligibility(conditional(), 'yes', r)).toBe('READY');
  });
  it('skips merge with no active parents or failed parent', () => {
    const r = rows();
    r[2]!.status = 'SKIPPED';
    r[3]!.status = 'SKIPPED';
    expect(eligibility(conditional(), 'join', r)).toBe('SKIPPED');
    r[2]!.status = 'FAILED';
    expect(eligibility(conditional(), 'join', r)).toBe('SKIPPED');
  });
});
describe('states and retries', () => {
  it.each([
    ['PENDING', 'READY'],
    ['READY', 'RUNNING'],
    ['RUNNING', 'RETRY_SCHEDULED'],
    ['WAITING', 'SUCCEEDED'],
  ])('allows %s -> %s', (a, b) =>
    expect(() => assertTransition(a, b)).not.toThrow(),
  );
  it.each([
    'FAILED',
    'SUCCEEDED',
    'CANCELLED',
    'SKIPPED',
    'REQUIRES_RECONCILIATION',
  ])('protects terminal %s', (s) =>
    expect(() => assertTransition(s, 'RUNNING')).toThrow(),
  );
  it('validates workflow transitions', () => {
    expect(() => assertTransition('RUNNING', 'WAITING', 'run')).not.toThrow();
    expect(() => assertTransition('FAILED', 'RUNNING', 'run')).toThrow();
  });
  it('backs off with bounded deterministic jitter', () => {
    const policy = basic().nodes[0]!.retry;
    expect(retryDelay(policy, 1, () => 0.5)).toBe(1000);
    expect(retryDelay(policy, 2, () => 0.5)).toBe(2000);
    expect(retryDelay(policy, 10, () => 1)).toBe(60000);
  });
  it('canonicalizes payload fingerprints and stable keys', () => {
    expect(canonical({ a: 1, A: 2, _: 3 })).toBe('{"A":2,"_":3,"a":1}');
    expect(fingerprint({ a: 1, b: 2 })).toBe(fingerprint({ b: 2, a: 1 }));
    expect(logicalKey('r', 'n')).toBe(logicalKey('r', 'n'));
    expect(logicalKey('r', 'n')).not.toBe(logicalKey('r2', 'n'));
  });
});
describe('safe data and node validation', () => {
  it('resolves typed references and missing values', () => {
    expect(
      resolve(
        { id: '{{trigger.input.id}}' },
        { trigger: { input: { id: 42 } } },
      ),
    ).toEqual({ id: 42 });
    expect(path({}, '$.missing')).toBe(null);
    expect(() => path({}, '__proto__.polluted')).toThrow();
    expect(() => resolve('{{arbitrary.code}}', {})).toThrow();
  });
  it('conditions use typed comparisons', () => {
    expect(evaluate({ op: 'eq', path: '$.x', value: 1 }, { x: '1' })).toBe(
      false,
    );
    expect(
      evaluate(
        {
          op: 'and',
          rules: [
            { op: 'gt', path: '$.x', value: 1 },
            { op: 'lt', path: '$.x', value: 3 },
          ],
        },
        { x: 2 },
      ),
    ).toBe(true);
    expect(
      evaluate(
        {
          op: 'or',
          rules: [
            { op: 'empty', path: '$.x' },
            { op: 'exists', path: '$.y' },
          ],
        },
        { y: 0 },
      ),
    ).toBe(true);
    expect(
      evaluate({ op: 'contains', path: '$.x', value: 'a' }, { x: ['a'] }),
    ).toBe(true);
  });
  it('registers nine nodes with strict configs and safety', () => {
    const r = createRegistry();
    expect(r.list()).toHaveLength(9);
    expect(() => r.validate('delay', { durationMs: -1 })).toThrow();
    expect(() => r.validate('manual_trigger', { code: 'evil' })).toThrow();
    expect(() =>
      r.validate('http_request', {
        url: 'https://example.com',
        headers: { Host: 'evil' },
      }),
    ).toThrow();
    const e = r.get('http_request');
    expect(
      e.safeToRetry(e.validate({ url: 'https://example.com', method: 'POST' })),
    ).toBe(false);
  });
  it.each([
    '127.0.0.1',
    '10.1.1.1',
    '169.254.169.254',
    '::1',
    '::ffff:127.0.0.1',
    'fc00::1',
    '100.64.0.1',
    '0.0.0.0',
  ])('blocks prohibited address %s', (ip) =>
    expect(publicAddress(ip)).toBe(false),
  );
  it('requires HTTPS allowlisting before DNS', async () => {
    expect(publicAddress('8.8.8.8')).toBe(true);
    await expect(
      destination(new URL('http://example.com'), ['example.com']),
    ).rejects.toThrow();
    await expect(
      destination(new URL('https://example.com'), []),
    ).rejects.toThrow();
  });
});
