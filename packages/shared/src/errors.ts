export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message = code,
  ) {
    super(message);
  }
}
export type FailureKind = 'PERMANENT' | 'RETRYABLE' | 'UNCERTAIN' | 'CANCELLED';
export class ExecutionError extends Error {
  constructor(
    public kind: FailureKind,
    message: string,
    public retryAfterMs?: number,
  ) {
    super(message);
  }
}
