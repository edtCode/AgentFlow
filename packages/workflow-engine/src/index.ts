import { randomUUID } from 'node:crypto';
import { compareStrings } from '../../shared/src/utils/ordering.js';
import {
  db,
  transaction,
  type Tx,
  one,
  Prisma,
} from '../../database/src/index.js';
import {
  boundedJson,
  type Json,
  type Workflow,
} from '../../shared/src/schemas.js';
import { AppError, ExecutionError } from '../../shared/src/errors.js';
import { logger } from '../../shared/src/logger.js';
import type {
  Registry,
  NodeResult,
  ExecutionContext,
} from './registry/index.js';
import type { Run, NodeRun } from './types/index.js';
import { fingerprint, logicalKey, retryDelay } from './retry/index.js';
import { event, lockRun, schedule, transition } from './scheduler/index.js';
import { terminal } from './state-machine/index.js';
import { ancestors, graph } from './graph/index.js';
import { resolve } from './context/variables.js';
import { expireApproval, suspendForApproval } from './approvals.js';
import { traceparent } from '../../shared/src/telemetry.js';
import { demoNodeAllowed, isDemo } from '../../shared/src/deployment.js';
export interface EngineOptions {
  leaseMs: number;
}
export class Engine {
  constructor(
    public registry: Registry,
    public options: EngineOptions = { leaseMs: 30000 },
  ) {}
  async start(
    versionId: string,
    input: Json,
    key: string,
    parentRunId?: string,
  ) {
    return transaction((tx) =>
      this.startIn(tx, versionId, input, key, parentRunId),
    );
  }
  async startIn(
    tx: Tx,
    versionId: string,
    input: Json,
    key: string,
    parentRunId?: string,
  ) {
    boundedJson(input);
    const v = await one<{
      id: string;
      workspace_id: string;
      workflow_id: string;
      definition: Workflow;
    }>(
      tx,
      Prisma.sql`SELECT v.* FROM workflow_versions v JOIN workflows w ON w.id=v.workflow_id WHERE v.id=${versionId}::uuid AND w.archived_at IS NULL`,
    );
    const workspace = await one<{ max_runs: number }>(
      tx,
      Prisma.sql`SELECT * FROM workspaces WHERE id=${v.workspace_id}::uuid FOR UPDATE`,
    );
    const fp = fingerprint([versionId, input, parentRunId ?? null]);
    const previous = await tx.$queryRaw<
      { fingerprint: string; run_id: string }[]
    >`SELECT * FROM idempotency_records WHERE workspace_id=${v.workspace_id}::uuid AND key=${key}`;
    if (previous[0]) {
      if (previous[0].fingerprint !== fp)
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT');
      return { id: previous[0].run_id, duplicate: true };
    }
    if (isDemo()) {
      const members = await tx.workspaceMember.findMany({
        where: { workspaceId: v.workspace_id },
        select: { userId: true, role: true },
      });
      if (members.length !== 1 || members[0]!.role !== 'OWNER')
        throw new AppError(403, 'DEMO_WORKSPACE_MEMBERSHIP');
      const owner = members[0]!.userId;
      await tx.$queryRaw`SELECT id FROM users WHERE id=${owner}::uuid FOR UPDATE`;
      if ((await tx.workspaceMember.count({ where: { userId: owner } })) !== 1)
        throw new AppError(403, 'DEMO_WORKSPACE_MEMBERSHIP');
      if (
        v.definition.nodes.length > 15 ||
        v.definition.settings.timeoutMs > 3600000 ||
        v.definition.nodes.some(
          (n) => n.retry.maxAttempts > 3 || !demoNodeAllowed(n.type, n.config),
        )
      )
        throw new AppError(403, 'DEMO_POLICY');
      const daily = await one<{ count: bigint }>(
        tx,
        Prisma.sql`SELECT count(*) FROM workflow_runs WHERE workspace_id=${v.workspace_id}::uuid AND created_at >= date_trunc('day', clock_timestamp(), 'UTC')`,
      );
      if (Number(daily.count) >= 20)
        throw new AppError(429, 'DEMO_DAILY_RUN_LIMIT');
    }
    const count = await one<{ count: bigint }>(
      tx,
      Prisma.sql`SELECT count(*) FROM workflow_runs WHERE workspace_id=${v.workspace_id}::uuid AND status IN ('QUEUED','RUNNING','WAITING')`,
    );
    if (Number(count.count) >= workspace.max_runs)
      throw new AppError(429, 'WORKSPACE_RUN_LIMIT');
    if (isDemo() && Number(count.count) >= 1)
      throw new AppError(429, 'DEMO_CONCURRENT_RUN_LIMIT');
    const id = randomUUID();
    await tx.$executeRaw`INSERT INTO workflow_runs(id,workspace_id,workflow_id,version_id,parent_run_id,status,input,deadline,traceparent)
      VALUES (${id}::uuid,${v.workspace_id}::uuid,${v.workflow_id}::uuid,${versionId}::uuid,${parentRunId ?? null}::uuid,'QUEUED',${JSON.stringify(input)}::jsonb,now()+${v.definition.settings.timeoutMs}*interval '1 millisecond',${traceparent()})`;
    await tx.$executeRaw`INSERT INTO idempotency_records VALUES (${v.workspace_id}::uuid,${key},${fp},${id}::uuid)`;
    const run = await one<Run>(
      tx,
      Prisma.sql`SELECT r.*,${JSON.stringify(v.definition)}::jsonb AS definition FROM workflow_runs r WHERE id=${id}::uuid`,
    );
    for (const node of v.definition.nodes)
      await tx.$executeRaw`INSERT INTO node_runs(run_id,workspace_id,node_id,status) VALUES (${id}::uuid,${v.workspace_id}::uuid,${node.id},'PENDING')`;
    await event(tx, run, 'WORKFLOW_QUEUED');
    await schedule(tx, run);
    return { id, duplicate: false };
  }
  async claim(workerId: string): Promise<{ run: Run; node: NodeRun } | null> {
    return transaction(async (tx) => {
      // Workspace -> workflow run -> node locks everywhere. Locking the capacity
      // row serializes capacity checks across processes, not execution itself.
      const workspaces = await tx.$queryRaw<
        { id: string; concurrency: number }[]
      >`
        SELECT w.id,w.concurrency FROM workspaces w
        WHERE EXISTS(SELECT 1 FROM node_runs n JOIN workflow_runs r ON r.id=n.run_id JOIN workflow_versions v ON v.id=r.version_id
          WHERE n.workspace_id=w.id AND n.status='READY' AND n.available_at<=now()
          AND NOT r.cancel_requested AND r.deadline>now() AND r.status IN ('RUNNING','QUEUED','WAITING')
          AND (SELECT count(*) FROM node_runs x WHERE x.run_id=n.run_id AND x.status='RUNNING') < (v.definition->'settings'->>'maxConcurrency')::integer)
        AND (SELECT count(*) FROM node_runs n WHERE n.workspace_id=w.id AND n.status='RUNNING')<w.concurrency
        ORDER BY w.id LIMIT 1 FOR UPDATE OF w SKIP LOCKED`;
      const ws = workspaces[0];
      if (!ws) return null;
      // READ COMMITTED predicates in the locking SELECT may have used a snapshot
      // taken before the previous claimant committed. Recheck AFTER owning capacity.
      const capacity = await one<{ count: bigint }>(
        tx,
        Prisma.sql`SELECT count(*) FROM node_runs WHERE workspace_id=${ws.id}::uuid AND status='RUNNING'`,
      );
      if (Number(capacity.count) >= ws.concurrency) return null;
      const candidates = await tx.$queryRaw<{ id: string; run_id: string }[]>`
        SELECT n.id,n.run_id FROM node_runs n JOIN workflow_runs r ON r.id=n.run_id JOIN workflow_versions v ON v.id=r.version_id
        WHERE n.workspace_id=${ws.id}::uuid AND n.status='READY' AND n.available_at<=now()
        AND NOT r.cancel_requested AND r.deadline>now() AND r.status IN ('RUNNING','QUEUED','WAITING')
        AND (SELECT count(*) FROM node_runs x WHERE x.run_id=n.run_id AND x.status='RUNNING') < (v.definition->'settings'->>'maxConcurrency')::integer
        ORDER BY n.priority DESC,n.available_at,n.id LIMIT 1`;
      if (!candidates[0]) return null;
      const run = await lockRun(tx, candidates[0].run_id);
      const node = await one<NodeRun>(
        tx,
        Prisma.sql`SELECT * FROM node_runs WHERE id=${candidates[0].id}::uuid FOR UPDATE SKIP LOCKED`,
      );
      await transition(tx, run, node, 'RUNNING');
      const owned = await one<NodeRun>(
        tx,
        Prisma.sql`UPDATE node_runs SET worker_id=${workerId}::uuid,fence=fence+1,attempt=attempt+1,lease_until=clock_timestamp()+${this.options.leaseMs}*interval '1 millisecond' WHERE id=${node.id}::uuid RETURNING *`,
      );
      await tx.$executeRaw`INSERT INTO task_attempts(node_run_id,attempt,worker_id,fence) VALUES (${owned.id}::uuid,${owned.attempt},${workerId}::uuid,${owned.fence})`;
      return { run, node: owned };
    });
  }
  async heartbeat(node: NodeRun) {
    const rows = await db.$queryRaw<
      { id: string }[]
    >`UPDATE node_runs n SET lease_until=clock_timestamp()+${this.options.leaseMs}*interval '1 millisecond'
      FROM workflow_runs r WHERE n.id=${node.id}::uuid AND r.id=n.run_id AND n.status='RUNNING'
      AND n.worker_id=${node.worker_id}::uuid AND n.fence=${node.fence} AND n.lease_until>clock_timestamp()
      AND NOT r.cancel_requested AND r.deadline>now()
      AND NOT (r.status='FAILED')
      AND NOT EXISTS (SELECT 1 FROM node_runs failed JOIN workflow_versions v ON v.id=r.version_id
        WHERE failed.run_id=r.id AND failed.status IN ('FAILED','REQUIRES_RECONCILIATION')
        AND v.definition->'settings'->>'failurePolicy'='fail_fast')
      RETURNING n.id`;
    return !!rows.length;
  }
  async execute(
    claim: { run: Run; node: NodeRun },
    signal: AbortSignal,
  ): Promise<NodeResult> {
    const { run, node } = claim;
    const definition = run.definition.nodes.find((n) => n.id === node.node_id)!;
    const dependencies = await db.$queryRaw<
      NodeRun[]
    >`SELECT * FROM node_runs WHERE run_id=${run.id}::uuid AND status='SUCCEEDED'`;
    const incoming = graph(run.definition).incoming.get(node.node_id)!;
    const outputs = Object.fromEntries(
      dependencies
        .filter((d) =>
          incoming.some(
            (e) => e.source === d.node_id && d.ports.includes(e.sourcePort),
          ),
        )
        .sort((a, b) => compareStrings(a.node_id, b.node_id))
        .map((d) => [d.node_id, d.output]),
    );
    const upstream = ancestors(run.definition, node.node_id);
    const scope: Json = {
      trigger: { input: run.input },
      nodes: Object.fromEntries(
        dependencies
          .filter((d) => upstream.has(d.node_id))
          .map((d) => [d.node_id, { output: d.output }]),
      ),
    };
    const config = resolve(definition.config, scope);
    if (isDemo() && !demoNodeAllowed(definition.type, config))
      throw new ExecutionError('PERMANENT', 'DEMO_POLICY');
    const executor = this.registry.get(definition.type);
    const ctx: ExecutionContext = {
      workspaceId: run.workspace_id,
      workflowId: run.workflow_id,
      versionId: run.version_id,
      runId: run.id,
      nodeRunId: node.id,
      nodeId: node.node_id,
      attempt: node.attempt,
      fence: node.fence,
      workerId: node.worker_id!,
      idempotencyKey: logicalKey(run.id, node.node_id),
      signal,
      deadline: new Date(
        Math.min(run.deadline.getTime(), Date.now() + definition.timeoutMs),
      ),
      logger: logger.child({
        workspaceId: run.workspace_id,
        runId: run.id,
        nodeRunId: node.id,
        workerId: node.worker_id,
        attempt: node.attempt,
      }),
      dependencies: outputs,
      trigger: run.input,
    };
    const input =
      Object.keys(outputs).length === 1 ? Object.values(outputs)[0]! : outputs;
    const result = await executor.execute(
      boundedJson(input),
      executor.validate(config),
      ctx,
    );
    try {
      boundedJson(result.output);
      boundedJson(result.metadata ?? {}, 8192);
      boundedJson(result.statistics ?? {}, 8192);
      if (result.ports?.some((port) => !executor.metadata.ports.includes(port)))
        throw new Error('Unknown output port');
      if (result.resumeAt && !Number.isFinite(result.resumeAt.getTime()))
        throw new Error('Invalid resume timestamp');
      if (
        result.approval &&
        (result.resumeAt ||
          result.approval.ttlMs < 1000 ||
          result.approval.ttlMs > 86400000 ||
          !Number.isSafeInteger(result.approval.ttlMs))
      )
        throw new Error('Invalid approval suspension');
    } catch {
      throw new ExecutionError(
        executor.safeToRetry(executor.validate(config))
          ? 'PERMANENT'
          : 'UNCERTAIN',
        'Invalid executor result',
      );
    }
    return result;
  }
  async complete(node: NodeRun, result?: NodeResult, error?: ExecutionError) {
    return transaction(async (tx) => {
      const run = await lockRun(tx, node.run_id);
      const current = await one<NodeRun>(
        tx,
        Prisma.sql`SELECT * FROM node_runs WHERE id=${node.id}::uuid FOR UPDATE`,
      );
      const owns = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM node_runs WHERE id=${node.id}::uuid AND status='RUNNING' AND worker_id=${node.worker_id}::uuid AND fence=${node.fence} AND lease_until>clock_timestamp()`;
      if (!owns.length) return false;
      await this.settle(tx, run, current, result, error);
      await schedule(tx, run);
      return true;
    });
  }
  private async settle(
    tx: Tx,
    run: Run,
    node: NodeRun,
    result?: NodeResult,
    error?: ExecutionError,
  ) {
    const def = run.definition.nodes.find((n) => n.id === node.node_id)!;
    const executor = this.registry.get(def.type);
    const safe = executor.safeToRetry(executor.validate(def.config));
    let target = 'SUCCEEDED';
    let retryAt: Date | null = null;
    if (run.cancel_requested)
      target =
        error && (!safe || error.kind === 'UNCERTAIN')
          ? 'REQUIRES_RECONCILIATION'
          : 'CANCELLED';
    else if (error) {
      if (error.kind === 'UNCERTAIN' || (!safe && error.kind === 'RETRYABLE'))
        target = 'REQUIRES_RECONCILIATION';
      else if (
        error.kind === 'RETRYABLE' &&
        safe &&
        node.attempt < def.retry.maxAttempts
      ) {
        target = 'RETRY_SCHEDULED';
        retryAt = new Date(
          Date.now() +
            Math.max(
              retryDelay(def.retry, node.attempt),
              Math.min(error.retryAfterMs ?? 0, 86400000),
            ),
        );
      } else target = error.kind === 'CANCELLED' ? 'CANCELLED' : 'FAILED';
    } else if (result?.approval && run.deadline.getTime() > Date.now()) {
      target = 'WAITING';
      retryAt = await suspendForApproval(tx, run, node, result.approval);
    } else if (result?.approval) {
      target = 'FAILED';
    } else if (result?.resumeAt) {
      if (!Number.isFinite(result.resumeAt.getTime()))
        throw new ExecutionError('PERMANENT', 'Invalid suspension timestamp');
      target = 'WAITING';
      retryAt = result.resumeAt;
    }
    let output: Json = null;
    if (result) output = boundedJson(result.output);
    const resultMetadata = boundedJson(
      {
        ...result?.metadata,
        ...(result?.statistics ? { statistics: result.statistics } : {}),
      },
      16384,
    );
    await tx.$executeRaw`UPDATE node_runs SET output=${JSON.stringify(output)}::jsonb,result_metadata=${JSON.stringify(resultMetadata)}::jsonb,ports=${JSON.stringify(result?.ports ?? ['default'])}::jsonb,
      error=${error ? JSON.stringify({ kind: error.kind, message: error.message.slice(0, 500) }) : null}::jsonb,
      waiting_kind=${target === 'WAITING' && result?.approval ? 'APPROVAL' : null},
      available_at=COALESCE(${retryAt},available_at),lease_until=NULL,worker_id=NULL WHERE id=${node.id}::uuid`;
    await transition(
      tx,
      run,
      node,
      target,
      error ? { classification: error.kind } : {},
    );
    await tx.$executeRaw`UPDATE task_attempts SET completed_at=clock_timestamp(),duration_ms=GREATEST(0,LEAST(2147483647,extract(epoch FROM(clock_timestamp()-started_at))*1000))::integer,
      error_class=${error?.kind ?? null},failure_reason=${error?.message.slice(0, 500) ?? null},retry_at=${retryAt}
      WHERE node_run_id=${node.id}::uuid AND attempt=${node.attempt}`;
  }
  async recover(limit = 100) {
    const runs = await db.$queryRaw<
      { run_id: string }[]
    >`SELECT DISTINCT r.id AS run_id FROM workflow_runs r JOIN node_runs n ON n.run_id=r.id
      WHERE r.status IN ('QUEUED','RUNNING','WAITING') AND
      ((n.status='RUNNING' AND n.lease_until<=now()) OR (n.status IN ('WAITING','RETRY_SCHEDULED') AND n.available_at<=now()) OR r.deadline<=now() OR r.cancel_requested)
      LIMIT ${limit}`;
    for (const { run_id } of runs)
      await transaction(async (tx) => {
        const run = await lockRun(tx, run_id);
        if (terminal.has(run.status)) return;
        const nodes = await tx.$queryRaw<
          NodeRun[]
        >`SELECT * FROM node_runs WHERE run_id=${run.id}::uuid ORDER BY node_id FOR UPDATE`;
        for (const node of nodes) {
          const expired = await tx.$queryRaw<
            { id: string }[]
          >`SELECT id FROM node_runs WHERE id=${node.id}::uuid AND status='RUNNING' AND lease_until<=now()`;
          if (expired.length) {
            const def = run.definition.nodes.find(
              (n) => n.id === node.node_id,
            )!;
            const executor = this.registry.get(def.type);
            await event(tx, run, 'WORKER_LEASE_EXPIRED', node.node_id);
            await this.settle(
              tx,
              run,
              node,
              undefined,
              new ExecutionError(
                executor.safeToRetry(executor.validate(def.config)) &&
                  ((await executor.recoverySafe?.(tx, node.id)) ?? true)
                  ? 'RETRYABLE'
                  : 'UNCERTAIN',
                'Worker lease expired',
              ),
            );
            await event(tx, run, 'NODE_RECOVERED', node.node_id);
          } else if (
            node.status === 'WAITING' &&
            node.waiting_kind === 'APPROVAL'
          ) {
            if (!run.cancel_requested) await expireApproval(tx, run, node);
          } else if (
            ['WAITING', 'RETRY_SCHEDULED'].includes(node.status) &&
            node.available_at.getTime() <= Date.now()
          )
            await transition(
              tx,
              run,
              node,
              node.status === 'WAITING' ? 'SUCCEEDED' : 'READY',
            );
        }
        await schedule(tx, run);
      });
    return runs.length;
  }
  async cancel(id: string) {
    await transaction(async (tx) => {
      const run = await lockRun(tx, id);
      if (terminal.has(run.status)) return;
      await tx.$executeRaw`UPDATE workflow_runs SET cancel_requested=true WHERE id=${id}::uuid`;
      run.cancel_requested = true;
      await event(tx, run, 'WORKFLOW_CANCELLATION_REQUESTED');
      await schedule(tx, run);
    });
  }
}
