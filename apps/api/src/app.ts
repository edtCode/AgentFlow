import express, { type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import swaggerUi from 'swagger-ui-express';
import { openapi } from './openapi.js';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { ZodError } from 'zod';
import { Prisma, db } from '../../../packages/database/src/index.js';
import { config } from '../../../packages/shared/src/config.js';
import { AppError } from '../../../packages/shared/src/errors.js';
import { logger } from '../../../packages/shared/src/logger.js';
import { Engine } from '../../../packages/workflow-engine/src/index.js';
import { createApplicationRegistry } from '../../../packages/integrations/src/index.js';
import { authRouter, authenticate } from './auth/index.js';
import { workspaceRouter } from './workspaces/index.js';
import { workflowRouter } from './workflows/index.js';
import { executionRouter } from './executions/index.js';
import { assertJsonDepth } from '../../../packages/shared/src/schemas.js';
import { triggerRouter, webhookHandler } from './triggers/index.js';
import { credentialRouter } from './credentials.js';
import { budgetRouter } from './budget.js';
import { knowledgeRouter } from './knowledge.js';
import { agentRouter } from './agents.js';
import { githubWebhook } from './github-webhook.js';
import { analyticsRouter } from './analytics.js';
import { inSpan } from '../../../packages/shared/src/telemetry.js';
import { addMetrics } from './metrics.js';
import { configuredPrices } from '../../../packages/ai-engine/src/llm/index.js';
import { capabilities } from '../../../packages/ai-engine/src/providers/index.js';
import { isDemo } from '../../../packages/shared/src/deployment.js';
export function createApp(
  engine = new Engine(
    createApplicationRegistry(
      config().OUTBOUND_HOSTS.split(',').filter(Boolean),
    ),
  ),
) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.use(helmet(), cors({ origin: config().CORS_ORIGIN }));
  if (isDemo()) {
    const expected = createHash('sha256')
      .update(process.env.DEMO_ACCESS_KEY!)
      .digest();
    app.use((req, res, next) => {
      if (
        req.method === 'OPTIONS' ||
        (req.method === 'GET' &&
          (req.path === '/health/live' || req.path === '/health/ready'))
      )
        return next();
      const supplied = createHash('sha256')
        .update(req.get('X-Demo-Key') ?? '')
        .digest();
      if (!timingSafeEqual(expected, supplied))
        return res.status(403).json({ error: { code: 'DEMO_ACCESS_DENIED' } });
      next();
    });
  }
  app.get('/openapi.json', (_req, res) => res.json(openapi));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));
  app.use((req, res, next) => {
    const requestId = randomUUID();
    res.locals.requestId = requestId;
    res.setHeader('X-Request-ID', requestId);
    res.on('finish', () =>
      logger.info(
        { requestId, method: req.method, status: res.statusCode },
        'request completed',
      ),
    );
    void inSpan(
      'http.request',
      { 'http.request.method': req.method, 'request.id': requestId },
      async () => {
        const closed = once(res, 'close');
        next();
        await closed;
      },
    ).catch(() => {});
  });
  app.get('/health/live', (_req, res) => res.json({ status: 'ok' }));
  app.get('/health/ready', async (_req, res) => {
    await db.$queryRaw`SELECT 1 FROM node_runs LIMIT 1`;
    res.json({ status: 'ready' });
  });
  addMetrics(app);
  app.post(
    '/api/v1/webhooks/:webhookId',
    express.raw({ type: 'application/json', limit: '256kb' }),
    ...webhookHandler(engine),
  );
  app.post(
    '/api/v1/github/webhooks/:webhookId',
    express.raw({ type: 'application/json', limit: '256kb' }),
    ...githubWebhook(engine),
  );
  app.use(express.json({ limit: '256kb' }));
  app.use((req, _res, next) => {
    try {
      assertJsonDepth(req.body);
      next();
    } catch {
      next(new AppError(400, 'UNSAFE_JSON'));
    }
  });
  app.use('/api/v1/auth', authRouter());
  app.use('/api/v1', authenticate);
  app.use('/api/v1/workspaces', workspaceRouter());
  app.use(
    '/api/v1',
    workflowRouter(engine),
    executionRouter(engine),
    triggerRouter(),
    credentialRouter(),
    budgetRouter(),
    knowledgeRouter(engine),
    agentRouter(),
    analyticsRouter(),
  );
  app.get('/api/v1/node-types', (_req, res) =>
    res.json(engine.registry.list()),
  );
  app.get('/api/v1/ai/providers', (_req, res) => {
    let priced: ReturnType<typeof configuredPrices>;
    try {
      priced = configuredPrices();
    } catch {
      throw new AppError(503, 'AI_INVALID_PRICE_CONFIGURATION');
    }
    res.json(
      capabilities.map((p) => ({
        ...p,
        models:
          p.id === 'mock'
            ? p.models
            : priced.filter((v) => v.provider === p.id).map((v) => v.model),
      })),
    );
  });
  app.get('/api/v1/node-types/:type', (req, res) => {
    const node = engine.registry.list().find((v) => v.type === req.params.type);
    if (!node) throw new AppError(404, 'NOT_FOUND');
    res.json(node);
  });
  app.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND')));
  const errors: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    let status = 500,
      code = 'INTERNAL_ERROR',
      details: unknown;
    if (error instanceof AppError) {
      status = error.status;
      code = error.code;
    } else if (error instanceof ZodError) {
      status = 400;
      code = 'VALIDATION_ERROR';
      details = error.issues.map((v) => ({ path: v.path, message: v.message }));
    } else if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') {
        status = 409;
        code = 'CONFLICT';
      } else if (error.code === 'P2003') {
        status = 400;
        code = 'INVALID_REFERENCE';
      } else if (error.code === 'P2010' && error.meta?.code === '23505') {
        status = 409;
        code = 'CONFLICT';
      } else if (error.code === 'P2010' && error.meta?.code === '23503') {
        status = 400;
        code = 'INVALID_REFERENCE';
      }
    } else if (
      error &&
      typeof error === 'object' &&
      'status' in error &&
      typeof error.status === 'number'
    ) {
      status = error.status;
      code = status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_REQUEST';
    }
    if (status === 500)
      logger.error(
        {
          requestId: res.locals.requestId,
          errorName: error instanceof Error ? error.name : 'unknown',
        },
        'request failed',
      );
    res
      .status(status)
      .json({ error: { code, details, requestId: res.locals.requestId } });
  };
  app.use(errors);
  return app;
}
