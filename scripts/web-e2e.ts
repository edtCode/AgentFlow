import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const root = process.cwd();
const web = resolve(root, 'apps/web');
const webRequire = createRequire(resolve(web, 'package.json'));
const children = new Set<ChildProcess>();
const shutdown = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    shutdown.abort();
    for (const child of children) child.kill();
  });
}
function start(args: string[], env: NodeJS.ProcessEnv, cwd = root) {
  shutdown.signal.throwIfAborted();
  const child = spawn(process.execPath, args, {
    cwd,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
  children.add(child);
  const done = new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  }).finally(() => children.delete(child));
  void done.catch(() => undefined);
  return { child, done };
}
async function bounded(done: Promise<number>, timeout: number) {
  const stop = new AbortController();
  try {
    return await Promise.race([
      done,
      wait(timeout, undefined, { signal: stop.signal }).then(() => {
        throw new Error('E2E command timed out');
      }),
    ]);
  } finally {
    stop.abort();
  }
}
async function freePort() {
  const server = createServer();
  return new Promise<number>((accept, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('No TCP port allocated'));
        return;
      }
      server.close((error) => (error ? reject(error) : accept(address.port)));
    });
  });
}
async function ready(url: string, child: ChildProcess) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (child.exitCode !== null)
      throw new Error('Isolated API exited before readiness');
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(750) })).ok) return;
    } catch {
      /* API is starting */
    }
    await wait(250, undefined, { signal: shutdown.signal });
  }
  throw new Error('Isolated API did not become ready');
}

async function runFlagships(url: string, env: NodeJS.ProcessEnv) {
  async function create(path: string, body: object, token?: string) {
    const response = await fetch(`${url}/api/v1${path}`, {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!response.ok)
      throw new Error(
        `Flagship fixture setup failed: ${path} (${response.status})`,
      );
    return response.json();
  }
  const login = await create('/auth/register', {
    email: 'flagships@example.test',
    password: randomBytes(24).toString('hex'),
  });
  const workspace = await create(
    '/workspaces',
    { name: 'Synthetic flagships' },
    login.accessToken,
  );
  for (const scenario of ['support', 'github', 'invoice']) {
    const check = start(
      ['--import', 'tsx', 'scripts/demo-part2.ts', scenario],
      {
        ...env,
        API_URL: url,
        ACCESS_TOKEN: login.accessToken,
        WORKSPACE_ID: workspace.id,
        DEMO_APPROVE: 'true',
      },
    );
    if (await bounded(check.done, 100_000))
      throw new Error(`Synthetic ${scenario} workflow failed`);
  }
}
const safeEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SystemRoot|windir|TEMP|TMP|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|CI|PLAYWRIGHT_BROWSERS_PATH)$/i.test(
      key,
    ),
  ),
);
async function main() {
  const vite = resolve(web, 'node_modules/vite/bin/vite.js');
  if (
    await bounded(
      start([vite, 'build', '--logLevel', 'error'], safeEnv, web).done,
      60_000,
    )
  )
    throw new Error('Browser test build failed');
  const db = await new PostgreSqlContainer('pgvector/pgvector:pg16')
    .withDatabase('agentflow_web_e2e')
    .withPassword(randomBytes(18).toString('hex'))
    .withStartupTimeout(90_000)
    .start();
  try {
    const port = await freePort();
    const webPort = await freePort();
    const url = `http://127.0.0.1:${port}`;
    const browser = `http://127.0.0.1:${webPort}`;
    const env = {
      ...safeEnv,
      DATABASE_URL: db.getConnectionUri(),
      JWT_SECRET: randomBytes(32).toString('hex'),
      WEBHOOK_SECRET: randomBytes(32).toString('hex'),
      CREDENTIAL_KEYS: `v1:${randomBytes(32).toString('base64')}`,
      CREDENTIAL_ACTIVE_KEY: 'v1',
      CORS_ORIGIN: browser,
      PORT: String(port),
      POLL_MS: '75',
      LOG_LEVEL: 'error',
    };
    const migrate = start(
      [
        resolve(root, 'node_modules/prisma/build/index.js'),
        'migrate',
        'deploy',
        '--schema',
        'packages/database/prisma/schema.prisma',
      ],
      env,
    );
    if (await bounded(migrate.done, 60_000))
      throw new Error('Isolated database migration failed');
    const api = start(['--import', 'tsx', 'apps/api/src/server.ts'], env);
    await ready(`${url}/health/ready`, api.child);
    start(['--import', 'tsx', 'apps/worker/src/index.ts'], env);
    const playwright = start(
      [
        webRequire.resolve('@playwright/test/cli'),
        'test',
        ...process.argv.slice(2),
      ],
      {
        ...safeEnv,
        AGENTFLOW_API_TARGET: url,
        AGENTFLOW_E2E_PORT: String(webPort),
        AGENTFLOW_E2E_URL: browser,
        AGENTFLOW_E2E_BROWSER_CHANNEL:
          process.env.AGENTFLOW_E2E_BROWSER_CHANNEL,
        AGENTFLOW_E2E_WEBHOOK_SECRET: env.WEBHOOK_SECRET,
      },
      web,
    );
    process.exitCode = await bounded(playwright.done, 480_000);
    if (process.env.AGENTFLOW_E2E_FLAGSHIPS === '1') {
      await runFlagships(url, env);
    }
  } finally {
    const running = [...children];
    await Promise.all(
      running.map(
        (child) =>
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 4000);
            child.once('exit', () => {
              clearTimeout(timer);
              resolve();
            });
            child.kill();
          }),
      ),
    );
    await db.stop({ timeout: 10_000, remove: true, removeVolumes: true });
  }
}
void main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'E2E infrastructure failed',
  );
  process.exitCode = 1;
});
