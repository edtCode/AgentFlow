import { z } from 'zod';
import { credentialReference } from '../../../database/src/credentials.js';
import { ExecutionError } from '../../../shared/src/errors.js';
import { fingerprint } from '../../../workflow-engine/src/retry/index.js';
import {
  allowlisted,
  checkedResult,
  integrationCredential,
  integrationNode,
  requestService,
} from './sdk.js';

const slack = z
  .strictObject({
    mode: z.enum(['slack', 'mock']).default('slack'),
    channel: z.string().regex(/^[CGD][A-Z0-9]{8,20}$/),
    text: z.string().trim().min(1).max(3000),
    credential: credentialReference.optional(),
  })
  .refine((c) => (c.mode === 'slack') === !!c.credential);
const emailAddress = z.email().max(254);
const email = z
  .strictObject({
    mode: z.enum(['resend', 'mock']).default('resend'),
    to: z.union([
      emailAddress,
      z
        .string()
        .regex(
          /^\{\{(?:trigger\.input|nodes\.[\w-]+\.output)(?:\.[\w-]+)+\}\}$/,
        ),
    ]),
    from: emailAddress,
    subject: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[^\r\n]+$/),
    text: z.string().trim().min(1).max(12000),
    credential: credentialReference.optional(),
  })
  .refine((c) => (c.mode === 'resend') === !!c.credential);

export const slackNode = () =>
  integrationNode(
    'slack_send',
    slack,
    (c) => c.mode === 'mock',
    async (c, ctx) => {
      if (c.mode === 'mock')
        return {
          id: `mock-${fingerprint(ctx.idempotencyKey).slice(0, 16)}`,
          outcome: 'mock',
        };
      if (!allowlisted('SLACK_CHANNELS', `${ctx.workspaceId}:${c.channel}`))
        throw new ExecutionError('PERMANENT', 'SLACK_DESTINATION_NOT_ALLOWED');
      const { token } = await integrationCredential(
        ctx,
        c.credential!,
        'slack',
      );
      const response = await requestService(
        ctx,
        new URL('https://slack.com/api/chat.postMessage'),
        'POST',
        { authorization: `Bearer ${token}` },
        {
          channel: c.channel,
          text: c.text,
          mrkdwn: false,
          unfurl_links: false,
          unfurl_media: false,
        },
      );
      if (
        response &&
        typeof response === 'object' &&
        'ok' in response &&
        response.ok === false
      ) {
        const known = new Set([
          'invalid_auth',
          'channel_not_found',
          'not_in_channel',
          'is_archived',
          'missing_scope',
          'rate_limited',
          'msg_too_long',
        ]);
        throw new ExecutionError(
          typeof response.error === 'string' && known.has(response.error)
            ? 'PERMANENT'
            : 'UNCERTAIN',
          'SLACK_MESSAGE_REJECTED',
        );
      }
      const result = checkedResult(
        z.object({
          ok: z.literal(true),
          ts: z.string().regex(/^\d{1,20}\.\d{1,12}$/),
        }),
        response,
        [token],
        true,
      );
      return { id: result.ts, outcome: 'accepted' };
    },
  );

export const emailNode = () =>
  integrationNode(
    'email_send',
    email,
    () => true,
    async (c, ctx) => {
      if (c.mode === 'mock')
        return {
          id: `mock-${fingerprint(ctx.idempotencyKey).slice(0, 16)}`,
          outcome: 'mock',
        };
      if (
        !emailAddress.safeParse(c.to).success ||
        !allowlisted(
          'EMAIL_SENDERS',
          `${ctx.workspaceId}:${c.from.toLowerCase()}`,
        ) ||
        !allowlisted(
          'EMAIL_RECIPIENTS',
          `${ctx.workspaceId}:${c.to.toLowerCase()}`,
        )
      )
        throw new ExecutionError('PERMANENT', 'EMAIL_DESTINATION_NOT_ALLOWED');
      const { apiKey } = await integrationCredential(
        ctx,
        c.credential!,
        'email',
      );
      const response = await requestService(
        ctx,
        new URL('https://api.resend.com/emails'),
        'POST',
        {
          authorization: `Bearer ${apiKey}`,
          'idempotency-key': ctx.idempotencyKey,
        },
        { from: c.from, to: [c.to], subject: c.subject, text: c.text },
        true,
      );
      const result = checkedResult(
        z.object({ id: z.string().min(1).max(100) }),
        response,
        [apiKey],
        true,
      );
      return { id: result.id, outcome: 'accepted' };
    },
  );
