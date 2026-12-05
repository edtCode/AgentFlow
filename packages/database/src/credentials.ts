import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AppError, ExecutionError } from '../../shared/src/errors.js';
import { uuid } from '../../shared/src/schemas.js';
import type { Tx } from './index.js';

const token = z
  .string()
  .min(8)
  .max(4096)
  .regex(/^[!-~]+$/);
const secretSchemas = {
  openai: z.object({ apiKey: token }).strict(),
  gemini: z.object({ apiKey: token }).strict(),
  embedding: z.object({ apiKey: token }).strict(),
  github: z.object({ token }).strict(),
  slack: z.object({ token }).strict(),
  email: z.object({ apiKey: token }).strict(),
  postgres: z
    .object({
      username: z.string().min(1).max(63),
      password: z.string().min(1).max(1024),
    })
    .strict(),
  http: z.object({ token }).strict(),
};
export const credentialKind = z.enum([
  'openai',
  'gemini',
  'embedding',
  'github',
  'slack',
  'email',
  'postgres',
  'http',
]);
export const credentialReference = z
  .object({
    id: uuid,
    version: z.number().int().min(1).max(2147483647),
  })
  .strict();
const versionName = /^[a-zA-Z0-9_-]{1,32}$/;
const keyEncoding = /^[A-Za-z0-9+/]{43}=$/;
type Identity = {
  workspaceId: string;
  id: string;
  kind: string;
  version: number;
  workflowIds: string[];
};

function keyring() {
  const active = process.env.CREDENTIAL_ACTIVE_KEY ?? '';
  const keys = new Map<string, Buffer>();
  for (const entry of (process.env.CREDENTIAL_KEYS ?? '')
    .split(',')
    .filter(Boolean)) {
    const [name, encoded, extra] = entry.split(':');
    if (
      !name ||
      !encoded ||
      extra !== undefined ||
      !versionName.test(name) ||
      !keyEncoding.test(encoded) ||
      keys.has(name)
    )
      throw new AppError(503, 'CREDENTIAL_KEYS_UNAVAILABLE');
    keys.set(name, Buffer.from(encoded, 'base64'));
  }
  if (!keys.has(active)) throw new AppError(503, 'CREDENTIAL_KEYS_UNAVAILABLE');
  return { active, keys };
}

function aad(identity: Identity, keyVersion: string) {
  return Buffer.from(
    JSON.stringify([
      'agentflow-credential-v1',
      identity.workspaceId,
      identity.id,
      identity.kind,
      identity.version,
      keyVersion,
      [...identity.workflowIds].sort(),
    ]),
  );
}

export function encryptCredential(identity: Identity, secret: unknown) {
  const kind = credentialKind.parse(identity.kind);
  const payload = secretSchemas[kind].safeParse(secret);
  if (!payload.success) throw new AppError(400, 'INVALID_CREDENTIAL_SECRET');
  const { active, keys } = keyring();
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keys.get(active)!, nonce);
  cipher.setAAD(aad(identity, active));
  return {
    keyVersion: active,
    nonce,
    ciphertext: Buffer.concat([
      cipher.update(JSON.stringify(payload.data)),
      cipher.final(),
    ]),
    tag: cipher.getAuthTag(),
  };
}

export function decryptCredential<K extends keyof typeof secretSchemas>(
  row: Identity & {
    keyVersion: string;
    nonce: Uint8Array | null;
    ciphertext: Uint8Array | null;
    tag: Uint8Array | null;
  },
  kind: K,
): z.output<(typeof secretSchemas)[K]> {
  try {
    const key = keyring().keys.get(row.keyVersion);
    if (row.kind !== kind || !key || !row.nonce || !row.tag || !row.ciphertext)
      throw new Error();
    const decipher = createDecipheriv('aes-256-gcm', key, row.nonce);
    decipher.setAAD(aad(row, row.keyVersion));
    decipher.setAuthTag(row.tag);
    const value: unknown = JSON.parse(
      Buffer.concat([
        decipher.update(row.ciphertext),
        decipher.final(),
      ]).toString('utf8'),
    );
    return secretSchemas[kind].parse(value) as z.output<
      (typeof secretSchemas)[K]
    >;
  } catch {
    throw new ExecutionError('PERMANENT', 'CREDENTIAL_UNAVAILABLE');
  }
}

export const credentialMetadata = {
  id: true,
  workspaceId: true,
  kind: true,
  name: true,
  workflowIds: true,
  version: true,
  keyVersion: true,
  createdAt: true,
  updatedAt: true,
  revokedAt: true,
} as const;

/** Caller holds the workspace lock and has verified live execution authority. */
export async function resolveCredential<K extends keyof typeof secretSchemas>(
  tx: Tx,
  scope: { workspaceId: string; workflowId: string },
  reference: z.output<typeof credentialReference>,
  kind: K,
) {
  const row = await tx.workspaceCredential.findFirst({
    where: {
      ...reference,
      workspaceId: scope.workspaceId,
      kind,
      workflowIds: { has: scope.workflowId },
      revokedAt: null,
    },
  });
  if (!row) throw new ExecutionError('PERMANENT', 'CREDENTIAL_UNAVAILABLE');
  return decryptCredential(row, kind);
}
