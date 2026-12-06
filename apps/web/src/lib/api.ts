import type { components, paths } from './openapi';

export type Schema<K extends keyof components['schemas']> =
  components['schemas'][K];
type Path = keyof paths & `/api/v1/${string}`;
type Method<P extends Path> = {
  [M in keyof paths[P]]: paths[P][M] extends { responses: object } ? M : never;
}[keyof paths[P]] &
  string;
type JsonContent<T> = T extends { content: { 'application/json': infer J } }
  ? J
  : never;
type Result<T> = T extends { responses: infer R }
  ? JsonContent<R[Extract<keyof R, 200 | 201 | 202>]> extends never
    ? void
    : JsonContent<R[Extract<keyof R, 200 | 201 | 202>]>
  : never;
type Body<T> = T extends { requestBody: infer R }
  ? { body: JsonContent<R> }
  : { body?: never };
type Params<P extends string> = P extends `${string}{${infer K}}${infer Rest}`
  ? K | Params<Rest>
  : never;
type Options<P extends Path, M extends Method<P>> = Body<paths[P][M]> &
  ([Params<P>] extends [never]
    ? { params?: never }
    : { params: Record<Params<P>, string | number> }) & {
    query?: Record<string, string | number | undefined>;
    signal?: AbortSignal;
    headers?: HeadersInit;
    public?: boolean;
  };

const base = (import.meta.env.VITE_API_BASE || '/api/v1').replace(/\/$/, '');
const safeCode = /^[A-Z][A-Z0-9_]{0,79}$/;
const safeId = /^[a-zA-Z0-9_-]{1,100}$/;
const messages: Record<number, string> = {
  0: 'Could not reach AgentFlow. Check your connection and try again.',
  400: 'AgentFlow could not validate the submitted values.',
  401: 'Your session is no longer valid. Sign in to continue.',
  403: 'Your workspace role does not allow this action.',
  404: 'This resource is unavailable or you no longer have access.',
  409: 'The resource changed or the action conflicts with its current state.',
  429: 'AgentFlow is rate or capacity limited. Try again shortly.',
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
    readonly requestId?: string,
    readonly fields: string[] = [],
  ) {
    super(messages[status] ?? 'AgentFlow could not complete the request.');
  }
}

export function workspaceResource<T extends { workspace_id?: string }>(
  workspaceId: string,
  value: T,
) {
  if (value.workspace_id !== workspaceId) throw new ApiError(404);
  return value;
}

export async function normalizeError(response: Response) {
  const body: unknown = await response.json().catch(() => null);
  const error =
    body && typeof body === 'object' && 'error' in body ? body.error : null;
  const record =
    error && typeof error === 'object'
      ? (error as Record<string, unknown>)
      : {};
  const code =
    typeof record.code === 'string' && safeCode.test(record.code)
      ? record.code
      : undefined;
  const candidate = response.headers.get('X-Request-ID') ?? record.requestId;
  const requestId =
    typeof candidate === 'string' && safeId.test(candidate)
      ? candidate
      : undefined;
  const details = Array.isArray(record.details) ? record.details : [];
  const fields =
    response.status === 400
      ? details
          .flatMap((item: unknown) => {
            if (!item || typeof item !== 'object' || !('path' in item))
              return [];
            const path = Array.isArray(item.path)
              ? item.path.join('.')
              : item.path;
            return typeof path === 'string' && /^[\w.[\]-]{1,120}$/.test(path)
              ? [path]
              : [];
          })
          .slice(0, 20)
      : [];
  return new ApiError(response.status, code, requestId, fields);
}

type Session = Schema<'Tokens'>;
let session: Session | null = null;
let demoKey = '';
export function setDemoKey(value: string) {
  demoKey = value;
}
let generation = 0;
let controller = new AbortController();
let rotation: Promise<void> | undefined;
const listeners = new Set<() => void>();
export const auth = {
  signedIn: () => session !== null,
  subscribe(callback: () => void) {
    listeners.add(callback);
    return () => {
      listeners.delete(callback);
    };
  },
  replace(tokens: Session | null) {
    generation++;
    controller.abort();
    controller = new AbortController();
    rotation = undefined;
    session = tokens;
    listeners.forEach((callback) => callback());
  },
};

async function request(url: string, options: RequestInit) {
  try {
    const headers = new Headers(options.headers);
    if (demoKey) headers.set('X-Demo-Key', demoKey);
    return await fetch(url, {
      ...options,
      headers,
      redirect: 'error',
      cache: 'no-store',
    });
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    if (error instanceof DOMException && error.name === 'AbortError')
      throw error;
    throw new ApiError(0);
  }
}

function refresh(access: string | undefined, expected: number) {
  if (expected !== generation || !session) throw new ApiError(401);
  if (access !== session.accessToken) return Promise.resolve();
  if (rotation) return rotation;
  const current = session;
  const pending = (async () => {
    const response = await request(`${base}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: current.refreshToken }),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
    });
    if (!response.ok) {
      if (generation === expected && [400, 401, 403].includes(response.status))
        auth.replace(null);
      throw await normalizeError(response);
    }
    const tokens: Session = await response.json();
    if (generation === expected) session = tokens;
  })().finally(() => {
    if (rotation === pending) rotation = undefined;
  });
  rotation = pending;
  return pending;
}

export async function authenticated(
  path: string,
  init: RequestInit = {},
  isPublic = false,
) {
  const expected = generation;
  const signal = isPublic
    ? init.signal
    : AbortSignal.any(
        init.signal ? [controller.signal, init.signal] : [controller.signal],
      );
  const issue = (token?: string) => {
    const headers = new Headers(init.headers);
    if (token) headers.set('Authorization', `Bearer ${token}`);
    return request(`${base}${path}`, { ...init, headers, signal });
  };
  const token = isPublic ? undefined : session?.accessToken;
  if (!isPublic && !token) throw new ApiError(401);
  let response = await issue(token);
  if (!isPublic && response.status === 401) {
    await response.body?.cancel();
    await refresh(token, expected);
    signal?.throwIfAborted();
    response = await issue(session?.accessToken);
    if (response.status === 401 && expected === generation) auth.replace(null);
  }
  return response;
}

export async function api<P extends Path, M extends Method<P>>(
  path: P,
  method: M,
  options: Options<P, M>,
): Promise<Result<paths[P][M]>> {
  const params = options.params as Record<string, string | number> | undefined;
  const route = path
    .slice('/api/v1'.length)
    .replace(/\{(\w+)\}/g, (_, key: string) =>
      encodeURIComponent(String(params?.[key])),
    );
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const headers = new Headers(options.headers);
  const body: unknown = options.body;
  headers.set('Accept', 'application/json');
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  const timeout = AbortSignal.timeout(20_000);
  const response = await authenticated(
    `${route}${search.size ? `?${search}` : ''}`,
    {
      method: method.toUpperCase(),
      headers,
      signal: options.signal
        ? AbortSignal.any([options.signal, timeout])
        : timeout,
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    options.public,
  );
  if (!response.ok) throw await normalizeError(response);
  return response.status === 204
    ? (undefined as Result<paths[P][M]>)
    : response.json();
}

export async function pages<T>(
  load: (offset: number) => Promise<T[]>,
  limit = 100,
) {
  const items: T[] = [];
  for (let offset = 0; offset <= 100_000; offset += limit) {
    const page = await load(offset);
    items.push(...page);
    if (page.length < limit) break;
  }
  return items;
}
