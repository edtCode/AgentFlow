import { createHmac, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const password = 'test-only-password-270';
function sidebarLink(page: Page, name: string) {
  return page
    .getByRole('complementary', { name: 'Workspace navigation' })
    .getByRole('link', { name, exact: true });
}
async function register(page: Page, email: string) {
  await page.goto('/register');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
}
async function workspace(page: Page, name: string) {
  if (!(await page.getByRole('dialog').isVisible()))
    await page
      .getByRole('button', { name: 'Create workspace', exact: true })
      .click();
  await page.getByLabel('Workspace name').fill(name);
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create workspace' })
    .click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
}
async function connect(page: Page, source: string, target: string) {
  const controls = page.getByText('Connect nodes by ID', { exact: true });
  if (!(await page.getByLabel('Source node').isVisible()))
    await controls.click();
  await page.getByLabel('Source node').selectOption(source);
  await page.getByLabel('Target node').selectOption(target);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
}
async function publish(page: Page) {
  await page.getByRole('button', { name: 'Validate', exact: true }).click();
  await expect(
    page.getByText('The saved draft passed backend validation.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Published version 1.')).toBeVisible();
}

test('real API and worker: editor, published run, live approval, knowledge, analytics and workspace switch', async ({
  page,
}, info) => {
  await register(page, 'full-stack@example.test');
  await workspace(page, 'Browser verification');
  const workspaceUrl = page.url();
  const screenshot = (name: string) =>
    page.screenshot({
      path: info.outputPath(`${name}.png`),
      fullPage: true,
      animations: 'disabled',
    });
  await page.getByRole('button', { name: 'Theme', exact: true }).press('Enter');
  await page.getByRole('menuitemradio', { name: 'Light theme' }).press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(
    page.getByRole('heading', { name: 'No executions yet' }),
  ).toBeVisible();
  await screenshot('overview-light');
  await page.getByRole('button', { name: 'Theme', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Dark theme' }).click();
  await sidebarLink(page, 'Workflows').click();
  await page.getByRole('button', { name: 'New workflow' }).click();
  await page.getByLabel('Workflow name').fill('Review a local action');
  await page.getByRole('button', { name: 'Create workflow' }).click();
  await page.getByLabel('Find a node').fill('human_approval');
  await page
    .getByRole('button', { name: 'Human approval', exact: true })
    .click();
  const nodeId = (await page
    .locator('.editor-inspector > code')
    .textContent())!;
  await page.getByLabel(/^label/).fill('Review the synthetic input');
  await connect(page, 'start', nodeId);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByText('Draft saved.', { exact: true })).toBeVisible();
  await sidebarLink(page, 'Workflows').click();
  const rowActions = page.getByRole('button', {
    name: 'Actions for Review a local action',
  });
  await rowActions.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'View runs' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(rowActions).toBeFocused();
  await screenshot('workflows-dark');
  await page.getByRole('link', { name: 'Review a local action' }).click();
  await expect(
    page.locator(`.react-flow__node[data-id="${nodeId}"]`),
  ).toBeVisible();
  await page.screenshot({
    path: info.outputPath('editor-dark.png'),
    fullPage: true,
  });
  const editorDesktop = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByText(/graph is read-only on narrow screens/),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await expect
    .poll(() =>
      page.locator('.editor .canvas').evaluate((canvas) => {
        const bounds = canvas.getBoundingClientRect();
        return [...canvas.querySelectorAll('.react-flow__node')].every(
          (node) => {
            const rect = node.getBoundingClientRect();
            return rect.left >= bounds.left && rect.right <= bounds.right;
          },
        );
      }),
    )
    .toBe(true);
  await screenshot('editor-mobile');
  await page.setViewportSize(editorDesktop);
  await publish(page);
  await page.getByLabel('Definition version').selectOption('1');
  await expect(
    page.getByText('Immutable published workflow definition.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Execute', exact: true }).click();
  const stream = page.waitForResponse(
    (response) => response.url().endsWith('/events/stream') && response.ok(),
  );
  await page.getByRole('button', { name: 'Start execution' }).click();
  await stream;
  const runUrl = page.url();
  await expect(
    page.getByText('Awaiting approval', { exact: true }).first(),
  ).toBeVisible();
  await screenshot('run-waiting-dark');
  await page.getByRole('link', { name: 'Run approvals' }).click();
  await page
    .getByRole('button', { name: 'Inspect action' })
    .or(page.locator('tbody button'))
    .first()
    .click();
  await expect(
    page.getByRole('heading', { name: /Proposed action/ }),
  ).toBeVisible();
  await screenshot('approval-dark');
  await page.getByRole('button', { name: 'Approve action' }).click();
  await expect(
    page.getByRole('dialog').getByText('Approved', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await page
    .getByRole('link', {
      name: new URL(runUrl).pathname.split('/').at(-1)!.slice(0, 12),
    })
    .click();
  await expect(
    page.locator('.page-heading').getByText('Succeeded', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: /^start/ }).click();
  await expect(page.getByText('Output JSON', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Templates', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Workflow templates' }),
  ).toBeVisible();
  await screenshot('templates-dark');
  await page
    .getByRole('article')
    .filter({ hasText: 'Knowledge ingestion' })
    .getByRole('button', { name: 'Preview workflow' })
    .click();
  await expect(
    page.getByRole('dialog', { name: 'Knowledge ingestion' }),
  ).toBeVisible();
  await screenshot('template-preview-dark');
  await page.getByRole('button', { name: 'Import draft' }).click();
  await publish(page);
  await sidebarLink(page, 'Knowledge bases').click();
  await page.getByRole('button', { name: 'Create knowledge base' }).click();
  await page
    .getByRole('dialog')
    .getByLabel('Name', { exact: true })
    .fill('Shipping policy');
  await page
    .getByLabel('Ingestion workflow')
    .selectOption({ label: 'Knowledge ingestion' });
  await page
    .getByLabel('Ingestion version')
    .selectOption({ label: 'Version 1' });
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create knowledge base' })
    .click();
  await page.getByLabel('Document file').setInputFiles({
    name: 'shipping.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(
      'Express shipping tracking is available when a parcel is dispatched.',
    ),
  });
  await page.getByRole('button', { name: 'Upload and ingest' }).click();
  await expect(
    page
      .getByRole('row')
      .filter({ hasText: 'shipping.txt' })
      .getByText('Succeeded'),
  ).toBeVisible({ timeout: 30_000 });
  await page
    .getByLabel('Search text')
    .fill('express shipping tracking parcel dispatched');
  await page.getByRole('button', { name: 'Search indexed sources' }).click();
  await expect(page.getByRole('blockquote')).toContainText(
    'Express shipping tracking',
  );
  await screenshot('documents-dark');
  await sidebarLink(page, 'Knowledge bases').click();
  await expect(
    page.getByRole('link', { name: 'Shipping policy' }),
  ).toBeVisible();
  await screenshot('knowledge-dark');

  await page.getByRole('link', { name: 'Analytics', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Execution outcomes' }),
  ).toBeVisible();
  await expect(
    page.getByRole('list', { name: 'Execution outcome counts' }),
  ).toBeVisible();
  await screenshot('analytics-dark');
  await page.getByRole('button', { name: 'Theme', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Light theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  const analyticsDesktop = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await screenshot('analytics-mobile-light');
  await page.setViewportSize(analyticsDesktop);
  await page.getByRole('button', { name: 'Theme', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Dark theme' }).click();
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'AI budget' })).toBeVisible();
  await expect(page.getByLabel('Tokens per request')).toHaveValue(/\d+/);
  await page.getByRole('link', { name: 'Credentials', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'No credentials' }),
  ).toBeVisible();
  await screenshot('credentials-empty-dark');
  await page.getByRole('button', { name: 'Add credential' }).click();
  await page
    .getByRole('dialog')
    .getByLabel('Name', { exact: true })
    .fill('Synthetic credential');
  const secret = 'synthetic-test-key-do-not-use';
  await page.getByLabel('API key').fill(secret);
  await expect(page.getByLabel('API key')).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Create credential' }).click();
  const credential = page
    .getByRole('row')
    .filter({ hasText: 'Synthetic credential' });
  await expect(credential).toBeVisible();
  await screenshot('credentials-dark');
  await expect(page.locator('body')).not.toContainText(secret);
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([
    'agentflow-theme',
  ]);
  await credential.getByRole('button', { name: 'Replace' }).click();
  await expect(page.getByLabel('API key')).toHaveValue('');
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: /Switch workspace/ }).click();
  await page.getByRole('menuitem', { name: 'Create workspace' }).click();
  await workspace(page, 'Empty workspace');
  await expect(
    page.getByRole('heading', { name: 'No executions yet' }),
  ).toBeVisible();
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Toggle navigation' }).click();
  await expect(
    page.getByRole('button', { name: /Switch workspace/ }),
  ).toBeFocused();
  await screenshot('navigation-mobile');
  await page.keyboard.press('Escape');
  await expect(sidebarLink(page, 'Workflows')).toBeHidden();
  await expect(
    page.getByRole('button', { name: 'Toggle navigation' }),
  ).toBeFocused();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.setViewportSize(desktop);
  await page.getByRole('button', { name: /Switch workspace/ }).click();
  await page
    .getByRole('menuitemradio', { name: 'Browser verification' })
    .click();
  await expect(page).toHaveURL(workspaceUrl);
  await expect(
    page.getByRole('link', { name: 'All executions' }),
  ).toBeVisible();
  await screenshot('overview-populated-dark');
  await page.reload();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Email').fill('full-stack@example.test');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
});

test('real API: viewer controls and restricted credentials route', async ({
  page,
  request,
}) => {
  async function account(email: string) {
    const response = await request.post('/api/v1/auth/register', {
      data: { email, password },
    });
    expect(response.ok()).toBe(true);
    return response.json();
  }
  const owner = await account('role-owner@example.test');
  const viewer = await account('role-viewer@example.test');
  const headers = { Authorization: `Bearer ${owner.accessToken}` };
  const space = await (
    await request.post('/api/v1/workspaces', {
      data: { name: 'Viewer workspace' },
      headers,
    })
  ).json();
  const grant = await request.post(`/api/v1/workspaces/${space.id}/members`, {
    headers,
    data: { userId: viewer.user.id, role: 'VIEWER' },
  });
  expect(grant.ok()).toBe(true);
  await page.goto('/login');
  await page.getByLabel('Email').fill('role-viewer@example.test');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await sidebarLink(page, 'Workflows').click();
  await expect(page.getByRole('button', { name: 'New workflow' })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole('link', { name: 'Credentials', exact: true }),
  ).toHaveCount(0);
  await page.evaluate(() =>
    window.history.pushState(
      null,
      '',
      `${location.pathname.replace(/\/workflows$/, '')}/credentials`,
    ),
  );
  await page.evaluate(() =>
    window.dispatchEvent(
      new PopStateEvent('popstate', { state: window.history.state }),
    ),
  );
  await expect(
    page.getByRole('heading', { name: 'Administrator access required' }),
  ).toBeVisible();
});

test('landing and form render at desktop and mobile sizes', async ({
  page,
}, info) => {
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Build workflows. Know what ran.' }),
  ).toBeVisible();
  await page.screenshot({
    path: info.outputPath('landing-desktop.png'),
    fullPage: true,
  });
  const apiRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/'))
      apiRequests.push(request.url());
  });
  await page.getByRole('button', { name: 'Run simulated workflow' }).click();
  await expect(
    page.getByRole('button', { name: 'Approve sample reply' }),
  ).toBeVisible();
  await page.screenshot({
    path: info.outputPath('landing-approval-desktop.png'),
  });
  await page.getByRole('button', { name: 'Approve sample reply' }).click();
  await expect(
    page.locator('.demo-inspector').getByText('Succeeded', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText('No email was sent.', { exact: false }),
  ).toBeVisible();
  expect(apiRequests).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: info.outputPath('landing-mobile.png'),
    fullPage: true,
  });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.getByRole('link', { name: 'Sign in' }).click();
  await expect(
    page.getByRole('heading', { name: 'Sign in to AgentFlow' }),
  ).toBeVisible();
  await page.screenshot({
    path: info.outputPath('login-mobile.png'),
    fullPage: true,
  });
});

test('empty overview links to the conditional template and runs the sample on demand', async ({
  page,
}, info) => {
  await register(page, 'conditional-browser@example.test');
  await workspace(page, 'Conditional sample');
  await page.getByRole('link', { name: 'Preview sample' }).click();
  await expect(
    page.getByRole('dialog', { name: 'Conditional routing' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Import draft' }).click();
  await publish(page);
  await page.getByRole('button', { name: 'Execute', exact: true }).click();
  await page
    .getByRole('button', { name: 'Use synthetic example input' })
    .click();
  await page.getByRole('button', { name: 'Start execution' }).click();
  await expect(
    page.locator('.page-heading').getByText('Succeeded', { exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(
    page.locator('.run-canvas').getByText('Skipped', { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: info.outputPath('conditional-run-dark.png'),
    fullPage: true,
    animations: 'disabled',
  });
});

test('invoice and support templates persist structured results and approvals', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await register(page, 'mock-examples@example.test');
  await workspace(page, 'Mock examples');

  await sidebarLink(page, 'Templates').click();
  await page
    .getByRole('article')
    .filter({ hasText: 'Intelligent Invoice Processing' })
    .getByRole('button', { name: 'Preview workflow' })
    .click();
  await page.getByRole('button', { name: 'Import draft' }).click();
  await publish(page);
  await page.getByRole('button', { name: 'Execute', exact: true }).click();
  await page.getByLabel('Input JSON').fill(
    JSON.stringify({
      mediaType: 'text/plain',
      contentBase64: Buffer.from(
        'Invoice INV-42. Vendor VENDOR-1. Line sum: 120.00. Total: 125.00 USD.',
      ).toString('base64'),
    }),
  );
  await page.getByRole('button', { name: 'Start execution' }).click();
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+$/);
  const invoiceRunId = new URL(page.url()).pathname.split('/').at(-1)!;
  await expect(
    page.getByText('Awaiting approval', { exact: true }).first(),
  ).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: /^extract\b/ }).click();
  await expect(page.getByText('INV-42', { exact: false })).toBeVisible();
  await expect(page.getByText('12500', { exact: false })).toBeVisible();
  await page.getByRole('link', { name: 'Run approvals' }).click();
  await page
    .getByRole('button', { name: 'Inspect action' })
    .or(page.locator('tbody button'))
    .first()
    .click();
  await expect(page.locator('.approval-action')).toContainText('INV-42');
  await page.getByRole('button', { name: 'Approve action' }).click();
  await expect(
    page.getByRole('dialog').getByText('Approved', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('link', { name: invoiceRunId.slice(0, 12) }).click();
  await expect(
    page.locator('.page-heading').getByText('Succeeded', { exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: /^persist\b/ }).click();
  await expect(page.getByText('INV-42', { exact: false })).toBeVisible();
  await sidebarLink(page, 'Analytics').click();
  await expect(page.getByRole('heading', { name: 'Models' })).toBeVisible();
  await expect(
    page.getByRole('table').filter({ hasText: 'deterministic' }),
  ).toContainText('mock');

  await sidebarLink(page, 'Templates').click();
  await page
    .getByRole('article')
    .filter({ hasText: 'Knowledge ingestion' })
    .getByRole('button', { name: 'Preview workflow' })
    .click();
  await page.getByRole('button', { name: 'Import draft' }).click();
  await publish(page);
  await sidebarLink(page, 'Knowledge bases').click();
  await page.getByRole('button', { name: 'Create knowledge base' }).click();
  await page
    .getByRole('dialog')
    .getByLabel('Name', { exact: true })
    .fill('Shipping policy');
  await page
    .getByLabel('Ingestion workflow')
    .selectOption({ label: 'Knowledge ingestion' });
  await page
    .getByLabel('Ingestion version')
    .selectOption({ label: 'Version 1' });
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create knowledge base' })
    .click();
  await page.getByLabel('Document file').setInputFiles({
    name: 'shipping.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(
      'Express shipping tracking is available when a parcel is dispatched.',
    ),
  });
  await page.getByRole('button', { name: 'Upload and ingest' }).click();
  await expect(
    page
      .getByRole('row')
      .filter({ hasText: 'shipping.txt' })
      .getByText('Succeeded'),
  ).toBeVisible({ timeout: 30_000 });
  await page.getByLabel('Search text').fill('express shipping tracking');
  await page.getByRole('button', { name: 'Search indexed sources' }).click();
  await expect(page.getByRole('blockquote')).toContainText(
    'Express shipping tracking',
  );

  await sidebarLink(page, 'Templates').click();
  await page
    .getByRole('article')
    .filter({ hasText: 'AI Customer Support Automation' })
    .getByRole('button', { name: 'Preview workflow' })
    .click();
  await page
    .getByLabel('Mock knowledge base')
    .selectOption({ label: 'Shipping policy' });
  await page.getByRole('button', { name: 'Import draft' }).click();
  await publish(page);
  await page.getByRole('button', { name: 'Execute', exact: true }).click();
  await page.getByLabel('Input JSON').fill(
    JSON.stringify({
      question: 'How do I track express shipping?',
      customerEmail: 'recipient42@example.test',
    }),
  );
  await page.getByRole('button', { name: 'Start execution' }).click();
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+$/);
  const supportRunId = new URL(page.url()).pathname.split('/').at(-1)!;
  await expect(
    page.getByText('Awaiting approval', { exact: true }).first(),
  ).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: /^policy\b/ }).click();
  await expect(
    page.getByRole('heading', { name: 'Source citations' }),
  ).toBeVisible();
  await expect(page.locator('body')).toContainText('shipping.txt');
  await page.getByRole('button', { name: /^agent\b/ }).click();
  await expect(
    page.getByText('Agent decisions and usage', { exact: true }),
  ).toBeVisible();
  await expect(page.locator('body')).toContainText('read_reply');
  await page.getByRole('link', { name: 'Run approvals' }).click();
  const approvalResponse = page.waitForResponse(
    (response) =>
      /\/approvals\/[0-9a-f-]+$/.test(new URL(response.url()).pathname) &&
      response.request().method() === 'GET' &&
      response.ok(),
  );
  await page
    .getByRole('button', { name: 'Inspect action' })
    .or(page.locator('tbody button'))
    .first()
    .click();
  const persistedApproval = await (await approvalResponse).json();
  expect(persistedApproval.action).toMatchObject({
    id: 'workflow_gate',
    parameters: {
      input: {
        to: 'recipient42@example.test',
        from: 'support@example.test',
        subject: 'Shipping update',
        text: 'Express shipping tracking is available once the parcel is dispatched.',
      },
    },
  });
  await expect(page.locator('.approval-action')).toContainText(
    'recipient42@example.test',
  );
  await page.getByRole('button', { name: 'Approve action' }).click();
  await expect(
    page.getByRole('dialog').getByText('Approved', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('link', { name: supportRunId.slice(0, 12) }).click();
  await expect(
    page.locator('.page-heading').getByText('Succeeded', { exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: /^approve\b/ }).click();
  await expect(
    page.getByText('Output JSON', { exact: true }).locator('..'),
  ).toContainText('recipient42@example.test');
  await page.getByRole('button', { name: /^send\b/ }).click();
  await expect(page.getByText(/"outcome": "mock"/)).toBeVisible();
});

test('synthetic GitHub webhook pauses for exact-action UI approval', async ({
  page,
}) => {
  await register(page, 'mock-github@example.test');
  await workspace(page, 'Mock GitHub review');
  await sidebarLink(page, 'Templates').click();
  await page
    .getByRole('article')
    .filter({ hasText: 'AI GitHub Code Review Automation' })
    .getByRole('button', { name: 'Preview workflow' })
    .click();
  await page.getByRole('button', { name: 'Import draft' }).click();
  await publish(page);
  const workflowId = new URL(page.url()).pathname.split('/').at(-1)!;
  await page.getByRole('button', { name: 'Triggers', exact: true }).click();
  await page
    .getByLabel('Pin to published version')
    .selectOption({ label: 'Version 1 · webhook_trigger' });
  const triggerCreated = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().endsWith(`/workflows/${workflowId}/triggers`),
  );
  await page.getByRole('button', { name: 'Create trigger' }).click();
  const trigger = await (await triggerCreated).json();
  const secret = process.env.AGENTFLOW_E2E_WEBHOOK_SECRET;
  expect(secret).toBeTruthy();
  const payload = JSON.stringify({ number: 42 });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const eventId = randomUUID();
  const signingKey = createHmac('sha256', secret!)
    .update(`webhook:${trigger.id}`)
    .digest('hex');
  const signature = createHmac('sha256', signingKey)
    .update(`${timestamp}.${eventId}.${payload}`)
    .digest('hex');
  const accepted = await page.request.post(`/api/v1/webhooks/${trigger.id}`, {
    data: payload,
    headers: {
      'Content-Type': 'application/json',
      'X-AgentFlow-Timestamp': timestamp,
      'X-AgentFlow-Event': eventId,
      'X-AgentFlow-Signature': signature,
    },
  });
  expect(accepted.ok()).toBe(true);
  const { id: runId } = await accepted.json();
  await sidebarLink(page, 'Executions').click();
  await page.getByRole('link', { name: runId.slice(0, 12) }).click();
  await expect(
    page.getByText('Awaiting approval', { exact: true }).first(),
  ).toBeVisible({ timeout: 30_000 });
  await page.getByRole('link', { name: 'Run approvals' }).click();
  await page
    .getByRole('button', { name: 'Inspect action' })
    .or(page.locator('tbody button'))
    .first()
    .click();
  await expect(page.locator('.approval-action')).toContainText(
    'agentflow-fixtures/invoices',
  );
  await expect(page.locator('.approval-action')).toContainText('42');
  await expect(page.locator('.approval-action')).toContainText(
    'rounding boundary',
  );
  await page.getByRole('button', { name: 'Approve action' }).click();
  await expect(
    page.getByRole('dialog').getByText('Approved', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('link', { name: runId.slice(0, 12) }).click();
  await expect(
    page.locator('.page-heading').getByText('Succeeded', { exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: /^publish\b/ }).click();
  await expect(page.locator('body')).toContainText('"outcome": "mock"');
});
