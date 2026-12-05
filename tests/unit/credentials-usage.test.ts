import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  decryptCredential,
  encryptCredential,
} from '../../packages/database/src/credentials.js';
import {
  budgetSchema,
  costMicros,
} from '../../packages/ai-engine/src/usage.js';

describe('credential encryption', () => {
  const identity = {
    id: randomUUID(),
    workspaceId: randomUUID(),
    kind: 'openai',
    version: 1,
    workflowIds: [randomUUID()],
  };
  const secret = { apiKey: randomBytes(16).toString('hex') };
  beforeEach(() => {
    vi.stubEnv('CREDENTIAL_ACTIVE_KEY', 'test');
    vi.stubEnv('CREDENTIAL_KEYS', `test:${randomBytes(32).toString('base64')}`);
  });
  afterEach(() => vi.unstubAllEnvs());
  it('round-trips, randomizes nonces and authenticates scope and grants', () => {
    const encrypted = encryptCredential(identity, secret);
    expect(
      encrypted.nonce.equals(encryptCredential(identity, secret).nonce),
    ).toBe(false);
    expect(encrypted.ciphertext.includes(secret.apiKey)).toBe(false);
    expect(
      decryptCredential({ ...identity, ...encrypted }, 'openai').apiKey ===
        secret.apiKey,
    ).toBe(true);
    for (const changed of [
      { workspaceId: randomUUID() },
      { version: 2 },
      { workflowIds: [] },
      { tag: Buffer.alloc(16) },
    ])
      expect(() =>
        decryptCredential({ ...identity, ...encrypted, ...changed }, 'openai'),
      ).toThrow('CREDENTIAL_UNAVAILABLE');
  });
  it('rejects unexpected fields without exposing the credential', () => {
    expect(() =>
      encryptCredential(identity, { ...secret, other: true }),
    ).toThrow('INVALID_CREDENTIAL_SECRET');
  });
});

it('rounds integer USD millionths conservatively and validates policy consistency', () => {
  expect(
    costMicros(
      { input: 3, output: 1, total: 5 },
      { input: 200000n, output: 600000n },
    ),
  ).toBe(2n);
  expect(
    budgetSchema.safeParse({
      requestTokens: 2,
      nodeTokens: 1,
      workflowMicros: 0,
      dailyMicros: 0,
      concurrent: 1,
    }).success,
  ).toBe(false);
});
