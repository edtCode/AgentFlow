import { z } from 'zod';
import { credentialReference } from '../../../database/src/credentials.js';
import { ExecutionError } from '../../../shared/src/errors.js';
import { credentialedHttpGet, httpConfig } from '../http/index.js';
import { allowlisted, integrationCredential, integrationNode } from './sdk.js';

const config = z.strictObject({
  credential: credentialReference,
  url: z
    .url()
    .regex(/^https:\/\//)
    .max(2048),
  timeoutMs: z.number().int().min(100).max(15000).default(8000),
  maxResponseBytes: z.number().int().min(1).max(65536).default(8192),
});
export function credentialedHttpNode(hosts: string[]) {
  return integrationNode(
    'credentialed_http_get',
    config,
    () => true,
    async (c, ctx) => {
      const url = new URL(c.url);
      if (
        !allowlisted(
          'HTTP_CREDENTIAL_HOSTS',
          `${ctx.workspaceId}:${c.credential.id}:${url.hostname}`,
        )
      )
        throw new ExecutionError(
          'PERMANENT',
          'HTTP_CREDENTIAL_DESTINATION_NOT_ALLOWED',
        );
      const request = httpConfig.parse({
        method: 'GET',
        url: c.url,
        timeoutMs: c.timeoutMs,
        maxResponseBytes: c.maxResponseBytes,
      });
      const { token } = await integrationCredential(ctx, c.credential, 'http');
      return (await credentialedHttpGet(request, ctx, hosts, token)).output;
    },
  );
}
