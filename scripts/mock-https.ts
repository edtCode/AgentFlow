import https from 'node:https';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
const c = z
  .object({
    MOCK_TLS_KEY: z.string(),
    MOCK_TLS_CERT: z.string(),
    MOCK_PORT: z.coerce.number().default(443),
  })
  .parse(process.env);
const counts = new Map<string, number>();
const server = https.createServer(
  { key: readFileSync(c.MOCK_TLS_KEY), cert: readFileSync(c.MOCK_TLS_CERT) },
  (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const key = String(req.headers['x-demo-key'] ?? 'default');
    if (req.url?.startsWith('/flaky')) {
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      if (count <= 2) {
        res.statusCode = 503;
        res.setHeader('Retry-After', '1');
        res.end('{"error":"temporary"}');
        return;
      }
    }
    res.end(
      JSON.stringify({
        id: 42,
        title: 'Deterministic fixture',
        branch: new URL(
          req.url ?? '/',
          'https://mock.invalid',
        ).searchParams.get('branch'),
      }),
    );
  },
);
server.listen(c.MOCK_PORT, () =>
  console.log('Controlled mock HTTPS server listening'),
);
for (const signal of ['SIGTERM', 'SIGINT'])
  process.on(signal, () => server.close());
