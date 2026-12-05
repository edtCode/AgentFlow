import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { Engine } from '../../../packages/workflow-engine/src/index.js';
import type { NodeResult } from '../../../packages/workflow-engine/src/registry/index.js';
import { processSchedules } from '../../../packages/workflow-engine/src/triggers/index.js';
import { createApplicationRegistry } from '../../../packages/integrations/src/index.js';
import { config } from '../../../packages/shared/src/config.js';
import { ExecutionError } from '../../../packages/shared/src/errors.js';
import { logger } from '../../../packages/shared/src/logger.js';
import { db } from '../../../packages/database/src/index.js';
import {
  inSpan,
  startTelemetry,
} from '../../../packages/shared/src/telemetry.js';
import { expireUsageReservations } from '../../../packages/ai-engine/src/usage.js';
async function main() {
  const c = config(),
    workerId = randomUUID();
  const engine = new Engine(
    createApplicationRegistry(c.OUTBOUND_HOSTS.split(',').filter(Boolean)),
    { leaseMs: c.LEASE_MS },
  );
  const stopTelemetry = startTelemetry('agentflow-worker');
  let stopping = false;
  const controllers = new Set<AbortController>();
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.on(signal, () => {
      stopping = true;
      for (const controller of controllers)
        controller.abort(new Error('Worker shutdown'));
    });
  async function consumer() {
    while (!stopping) {
      try {
        const claim = await engine.claim(workerId);
        if (!claim) {
          await pause(c.POLL_MS);
          continue;
        }
        const controller = new AbortController();
        controllers.add(controller);
        const definition = claim.run.definition.nodes.find(
          (n) => n.id === claim.node.node_id,
        )!;
        const timeout = setTimeout(
          () => controller.abort(new Error('Execution deadline')),
          Math.max(
            1,
            Math.min(
              definition.timeoutMs,
              claim.run.deadline.getTime() - Date.now(),
            ),
          ),
        );
        let renewing = false;
        const heartbeat = setInterval(() => {
          if (renewing) return;
          renewing = true;
          void engine
            .heartbeat(claim.node)
            .then((ok) => {
              if (!ok)
                controller.abort(
                  new Error('Lease lost or cancellation requested'),
                );
            })
            .catch(() => controller.abort(new Error('Heartbeat failed')))
            .finally(() => {
              renewing = false;
            });
        }, c.HEARTBEAT_MS);
        try {
          let result: NodeResult | undefined,
            failure: ExecutionError | undefined;
          try {
            result = await inSpan(
              'workflow.task.execute',
              {
                'workflow.run.id': claim.run.id,
                'workflow.node_run.id': claim.node.id,
                'worker.id': workerId,
                'task.attempt': claim.node.attempt,
                'queue.wait_ms': Math.max(
                  0,
                  Date.now() - claim.node.available_at.getTime(),
                ),
              },
              () => engine.execute(claim, controller.signal),
              claim.run.traceparent,
            );
          } catch (error) {
            const executor = engine.registry.get(definition.type);
            failure =
              error instanceof ExecutionError
                ? error
                : new ExecutionError(
                    controller.signal.aborted &&
                      !executor.safeToRetry(
                        executor.validate(definition.config),
                      )
                      ? 'UNCERTAIN'
                      : controller.signal.aborted
                        ? 'RETRYABLE'
                        : 'PERMANENT',
                    error instanceof Error ? error.message : 'Execution failed',
                  );
          }
          // A persistence error is NOT an executor failure. Leave the lease to
          // expire so recovery applies side-effect safety, rather than discarding
          // a successful result or blindly repeating an uncertain operation.
          await engine.complete(claim.node, result, failure);
        } finally {
          clearInterval(heartbeat);
          clearTimeout(timeout);
          controllers.delete(controller);
        }
      } catch (error) {
        logger.error(
          {
            workerId,
            errorName: error instanceof Error ? error.name : 'unknown',
          },
          'consumer failed',
        );
        await pause(c.POLL_MS);
      }
    }
  }
  async function maintenance() {
    while (!stopping) {
      try {
        await engine.recover();
        await processSchedules(engine);
        await expireUsageReservations();
      } catch (error) {
        logger.error(
          {
            workerId,
            errorName: error instanceof Error ? error.name : 'unknown',
          },
          'maintenance failed',
        );
      }
      await pause(c.RECOVERY_MS);
    }
  }
  logger.info(
    { workerId, concurrency: c.WORKER_CONCURRENCY },
    'worker started',
  );
  await Promise.all([
    maintenance(),
    ...Array.from({ length: c.WORKER_CONCURRENCY }, consumer),
  ]);
  await db.$disconnect();
  await stopTelemetry();
}
void main().catch((error: unknown) => {
  logger.fatal(
    { errorName: error instanceof Error ? error.name : 'unknown' },
    'worker stopped',
  );
  process.exitCode = 1;
});
