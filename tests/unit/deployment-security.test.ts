import { afterEach, expect, it, vi } from 'vitest';
import {
  demoNodeAllowed,
  deploymentMode,
} from '../../packages/shared/src/deployment.js';
import { destination } from '../../packages/integrations/src/http/index.js';
import { readFileSync } from 'node:fs';
import { validateWorkflow } from '../../packages/workflow-engine/src/graph/index.js';
import { createApplicationRegistry } from '../../packages/integrations/src/index.js';

afterEach(() => vi.unstubAllEnvs());
it('defaults production to private and rejects local production mode', () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('AGENTFLOW_DEPLOYMENT_MODE', undefined);
  expect(deploymentMode()).toBe('private');
  vi.stubEnv('AGENTFLOW_DEPLOYMENT_MODE', 'local');
  expect(() => deploymentMode()).toThrow();
});
it('accepts the shipped mock flagship workflows in demo mode', () => {
  vi.stubEnv('AGENTFLOW_DEPLOYMENT_MODE', 'demo');
  for (const name of [
    'customer-support',
    'github-review',
    'invoice',
    'knowledge-ingestion',
  ]) {
    const definition = JSON.parse(
      readFileSync(`examples/part2/${name}.json`, 'utf8'),
    );
    expect(() =>
      validateWorkflow(definition, createApplicationRegistry()),
    ).not.toThrow();
  }
});
it('allows only mock integrations and bounded agent bindings in demo', async () => {
  vi.stubEnv('AGENTFLOW_DEPLOYMENT_MODE', 'demo');
  expect(demoNodeAllowed('github', { mode: 'mock' })).toBe(true);
  expect(demoNodeAllowed('github', { mode: 'github' })).toBe(false);
  expect(demoNodeAllowed('http_request', {})).toBe(false);
  expect(demoNodeAllowed('llm', { provider: 'openai' })).toBe(false);
  expect(
    demoNodeAllowed('ai_agent', {
      llm: { provider: 'mock' },
      tools: [{ binding: { type: 'http_get' } }],
    }),
  ).toBe(false);
  await expect(
    destination(new URL('https://example.com'), ['example.com']),
  ).rejects.toMatchObject({ message: 'DEMO_POLICY' });
});
