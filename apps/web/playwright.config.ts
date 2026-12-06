import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.AGENTFLOW_E2E_URL;
const port = process.env.AGENTFLOW_E2E_PORT;
if (!baseURL || !port || !process.env.AGENTFLOW_API_TARGET)
  throw new Error(
    'Run pnpm test:e2e from the repository root to provision the disposable API and database.',
  );
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 100_000,
  expect: { timeout: 12_000 },
  workers: 1,
  reporter: 'list',
  use: {
    baseURL,
    ...devices['Desktop Chrome'],
    channel: process.env.AGENTFLOW_E2E_BROWSER_CHANNEL,
    actionTimeout: 12_000,
    navigationTimeout: 20_000,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
