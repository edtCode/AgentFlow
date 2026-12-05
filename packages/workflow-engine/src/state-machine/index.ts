export const terminal = new Set([
  'SUCCEEDED',
  'FAILED',
  'SKIPPED',
  'CANCELLED',
  'REQUIRES_RECONCILIATION',
]);
const nodeTransitions: Record<string, string[]> = {
  PENDING: ['READY', 'SKIPPED', 'CANCELLED', 'FAILED'],
  READY: ['RUNNING', 'CANCELLED', 'FAILED'],
  RUNNING: [
    'SUCCEEDED',
    'FAILED',
    'CANCELLED',
    'REQUIRES_RECONCILIATION',
    'RETRY_SCHEDULED',
    'WAITING',
  ],
  RETRY_SCHEDULED: ['READY', 'CANCELLED', 'FAILED'],
  WAITING: ['READY', 'SUCCEEDED', 'CANCELLED', 'FAILED'],
};
const runTransitions: Record<string, string[]> = {
  QUEUED: [
    'RUNNING',
    'WAITING',
    'SUCCEEDED',
    'FAILED',
    'CANCELLED',
    'REQUIRES_RECONCILIATION',
  ],
  RUNNING: [
    'WAITING',
    'SUCCEEDED',
    'FAILED',
    'CANCELLED',
    'REQUIRES_RECONCILIATION',
  ],
  WAITING: [
    'RUNNING',
    'SUCCEEDED',
    'FAILED',
    'CANCELLED',
    'REQUIRES_RECONCILIATION',
  ],
};
export function assertTransition(
  from: string,
  to: string,
  kind: 'node' | 'run' = 'node',
) {
  if (from === to) return;
  if (!(kind === 'node' ? nodeTransitions : runTransitions)[from]?.includes(to))
    throw new Error(`Invalid ${kind} transition ${from} -> ${to}`);
}
