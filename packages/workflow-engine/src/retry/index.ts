import { createHash } from 'node:crypto';
import { compareStrings } from '../../../shared/src/utils/ordering.js';
import type { WorkflowNode } from '../../../shared/src/schemas.js';
export function retryDelay(
  policy: WorkflowNode['retry'],
  attempt: number,
  random = Math.random,
) {
  const base = Math.min(
    policy.maxDelayMs,
    policy.initialDelayMs * policy.multiplier ** (attempt - 1),
  );
  return Math.round(
    Math.min(
      policy.maxDelayMs,
      base * (1 - policy.jitter + random() * 2 * policy.jitter),
    ),
  );
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => compareStrings(a, b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}
export const fingerprint = (value: unknown) =>
  createHash('sha256').update(canonical(value)).digest('hex');
export const logicalKey = (runId: string, nodeId: string) =>
  fingerprint([runId, nodeId, '0']);
