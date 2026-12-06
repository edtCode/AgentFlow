import {
  ApiError,
  api,
  authenticated,
  normalizeError,
  type Schema,
} from './api';

export type ExecutionEvent = Schema<'Event'> & { id: string; type: string };
type Frame = { event: string; id: string; data: string };
export function createSseParser(onFrame: (frame: Frame) => void) {
  let remainder = '';
  let id = '';
  let event = '';
  let data: string[] = [];
  return (chunk: string) => {
    const input = remainder + chunk;
    let start = 0;
    for (const match of input.matchAll(/\r\n|\n|\r(?!$)/g)) {
      const line = input.slice(start, match.index);
      start = match.index + match[0].length;
      if (!line) {
        if (data.length) onFrame({ event, id, data: data.join('\n') });
        data = [];
        event = '';
        id = '';
        continue;
      }
      if (line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const name = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (name === 'data') data.push(value);
      if (name === 'event') event = value;
      if (name === 'id' && !value.includes('\0')) id = value;
    }
    remainder = input.slice(start);
    if (
      remainder.length + data.reduce((sum, line) => sum + line.length, 0) >
      1_048_576
    )
      throw new Error('Oversized event');
  };
}

export function createCursor() {
  let cursor = '0';
  return {
    get: () => cursor,
    accept(
      value: unknown,
      runId: string,
      workspaceId: string,
      handle: (event: ExecutionEvent) => void,
    ) {
      if (!value || typeof value !== 'object')
        throw new Error('Invalid execution event');
      const event = value as Partial<ExecutionEvent>;
      if (
        typeof event.id !== 'string' ||
        !/^\d{1,19}$/.test(event.id) ||
        typeof event.type !== 'string' ||
        event.run_id !== runId ||
        event.workspace_id !== workspaceId
      )
        throw new Error('Invalid execution event');
      if (BigInt(event.id) <= BigInt(cursor)) return;
      handle(event as ExecutionEvent);
      cursor = event.id;
    },
  };
}

function pause(ms: number, signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

export async function followRun({
  runId,
  workspaceId,
  signal,
  onEvent,
  onState,
}: {
  runId: string;
  workspaceId: string;
  signal: AbortSignal;
  onEvent: (event: ExecutionEvent) => void;
  onState: (state: 'live' | 'reconnecting' | 'disconnected') => void;
}) {
  const cursor = createCursor();
  let delay = 1000;
  const accept = (event: unknown) => {
    signal.throwIfAborted();
    cursor.accept(event, runId, workspaceId, onEvent);
  };
  while (!signal.aborted) {
    const streamSignal = AbortSignal.any([signal, AbortSignal.timeout(75_000)]);
    let retryAfter = 0;
    try {
      onState('reconnecting');
      for (let page = 0; page < 5; page++) {
        const history = await api('/api/v1/runs/{runId}/events', 'get', {
          params: { runId },
          query: { after: cursor.get(), limit: 100 },
          signal: streamSignal,
        });
        for (const item of history.items ?? []) accept(item);
        if ((history.items?.length ?? 0) < 100) break;
      }
      const response = await authenticated(
        `/runs/${encodeURIComponent(runId)}/events/stream`,
        {
          headers: {
            Accept: 'text/event-stream',
            'Last-Event-ID': cursor.get(),
          },
          signal: streamSignal,
        },
      );
      if (!response.ok) {
        retryAfter = Number(response.headers.get('Retry-After')) * 1000 || 0;
        throw await normalizeError(response);
      }
      if (
        !response.body ||
        !response.headers.get('Content-Type')?.includes('text/event-stream')
      )
        throw new Error('Expected event stream');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const parse = createSseParser((frame) => {
        if (frame.event !== 'execution') return;
        const event = JSON.parse(frame.data);
        if (event?.id !== frame.id) throw new Error('Mismatched event cursor');
        accept(event);
      });
      onState('live');
      const connectedAt = Date.now();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          parse(decoder.decode(value, { stream: true }));
        }
        parse(decoder.decode());
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      if (Date.now() - connectedAt > 10_000) delay = 1000;
    } catch (error) {
      if (signal.aborted) return;
      if (
        error instanceof ApiError &&
        [400, 401, 403, 404].includes(error.status)
      ) {
        onState('disconnected');
        return;
      }
      if (error instanceof ApiError && error.status === 429)
        delay = Math.max(2000, delay);
    }
    if (signal.aborted) return;
    onState('reconnecting');
    await pause(Math.min(30_000, Math.max(delay, retryAfter)), signal);
    delay = Math.min(30_000, delay * 2);
  }
}
