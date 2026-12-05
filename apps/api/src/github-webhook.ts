import { createHmac, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import {
  repositoryAllowed,
  repositoryName,
} from '../../../packages/integrations/src/services/github.js';
import { AppError } from '../../../packages/shared/src/errors.js';
import { boundedJson, uuid } from '../../../packages/shared/src/schemas.js';
import { fingerprint } from '../../../packages/workflow-engine/src/retry/index.js';
import type { Engine } from '../../../packages/workflow-engine/src/index.js';
import { enqueueWebhook } from './triggers/index.js';

const event = z.object({
  action: z.enum(['opened', 'reopened', 'synchronize', 'ready_for_review']),
  number: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  repository: z.object({ full_name: repositoryName }),
  pull_request: z.object({
    head: z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/) }),
  }),
});
const mappings = z.record(
  uuid,
  z.strictObject({
    repository: repositoryName,
    secret: z.string().min(32).max(256),
  }),
);

export function githubWebhook(engine: Engine): RequestHandler[] {
  return [
    rateLimit({
      windowMs: 60000,
      limit: 120,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
    }),
    async (req, res) => {
      const id = uuid.parse(req.params.webhookId);
      const mapping = (() => {
        try {
          return mappings.parse(
            JSON.parse(process.env.GITHUB_WEBHOOKS || '{}'),
          )[id];
        } catch {
          throw new AppError(503, 'GITHUB_WEBHOOK_CONFIGURATION_INVALID');
        }
      })();
      const signature = req.get('X-Hub-Signature-256') ?? '';
      if (
        !mapping ||
        !/^sha256=[a-f0-9]{64}$/.test(signature) ||
        !Buffer.isBuffer(req.body)
      )
        throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE');
      const expected = createHmac('sha256', mapping.secret)
        .update(req.body)
        .digest();
      if (!timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex')))
        throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE');
      let input;
      try {
        input = boundedJson(JSON.parse(req.body.toString('utf8')));
      } catch {
        throw new AppError(400, 'INVALID_JSON');
      }
      const payload = event.safeParse(input);
      if (!payload.success) {
        res.status(204).end();
        return;
      }
      const repository = payload.data.repository.full_name.toLowerCase();
      if (repository !== mapping.repository.toLowerCase())
        throw new AppError(403, 'GITHUB_REPOSITORY_NOT_ALLOWED');
      const result = await enqueueWebhook(
        engine,
        id,
        `github:${fingerprint(input)}`,
        {
          action: payload.data.action,
          number: payload.data.number,
          repository,
          sha: payload.data.pull_request.head.sha,
        },
        (workspaceId) => {
          if (!repositoryAllowed(workspaceId, repository))
            throw new AppError(403, 'GITHUB_REPOSITORY_NOT_ALLOWED');
        },
      );
      res.status(202).json(result);
    },
  ];
}
