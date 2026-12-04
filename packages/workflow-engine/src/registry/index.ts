import type { Logger } from 'pino';
import type { Json } from '../../../shared/src/schemas.js';
import { ExecutionError } from '../../../shared/src/errors.js';
export interface ExecutionContext {
  workspaceId: string;
  workflowId: string;
  versionId: string;
  runId: string;
  nodeRunId: string;
  nodeId: string;
  attempt: number;
  fence: number;
  workerId: string;
  idempotencyKey: string;
  signal: AbortSignal;
  deadline: Date;
  logger: Logger;
  dependencies: Readonly<Record<string, Json>>;
  trigger: Json;
}
export interface NodeResult {
  output: Json;
  ports?: string[];
  metadata?: Record<string, Json>;
  statistics?: Record<string, number>;
  /** Persisted timer continuation; no worker is retained while waiting. */
  resumeAt?: Date;
}
export interface NodeExecutor<C = unknown> {
  readonly type: string;
  readonly metadata: {
    description: string;
    ports: string[];
    config: Record<string, Json>;
  };
  validate(config: unknown): C;
  execute(
    input: Json,
    config: C,
    context: ExecutionContext,
  ): Promise<NodeResult>;
  safeToRetry(config: C): boolean;
}
export class Registry {
  private readonly executors = new Map<string, NodeExecutor>();
  register<C>(executor: NodeExecutor<C>) {
    if (this.executors.has(executor.type))
      throw new Error('Duplicate executor');
    this.executors.set(executor.type, executor as NodeExecutor);
    return this;
  }
  get(type: string) {
    const executor = this.executors.get(type);
    if (!executor)
      throw new ExecutionError('PERMANENT', `Unsupported node: ${type}`);
    return executor;
  }
  validate(type: string, config: unknown) {
    return this.get(type).validate(config);
  }
  list() {
    return [...this.executors.values()].map((e) => ({
      type: e.type,
      input: 'JSON; one parent = output, multiple parents = node-ID object',
      output: 'Bounded JSON',
      ...e.metadata,
    }));
  }
}
