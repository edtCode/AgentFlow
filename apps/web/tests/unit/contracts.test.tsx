// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { permits } from '../../src/app/workspace';
import { decisionBody } from '../../src/features/approvals';
import { credentialSecret } from '../../src/features/credentials';
import {
  connectionProblem,
  createEditor,
  fromCanvas,
  toCanvas,
  type Definition,
} from '../../src/features/graph';
import {
  isReference,
  parseObject,
  SchemaFields,
} from '../../src/features/schema';
import {
  api,
  auth,
  normalizeError,
  workspaceResource,
} from '../../src/lib/api';
import { usdMicros } from '../../src/lib/format';
import { createCursor, createSseParser } from '../../src/lib/sse';

const setStorage = vi.fn();
beforeEach(() => {
  setStorage.mockClear();
  vi.stubGlobal('localStorage', { setItem: setStorage });
});
afterEach(() => {
  cleanup();
  auth.replace(null);
  vi.unstubAllGlobals();
});

const definition: Definition = {
  name: 'Conditional',
  schemaVersion: 1,
  settings: {
    maxConcurrency: 3,
    timeoutMs: 2000,
    failurePolicy: 'continue_independent',
  },
  nodes: [
    { id: 'start', type: 'manual_trigger', position: { x: 0, y: 0 } },
    {
      id: 'test',
      type: 'condition',
      position: { x: 140, y: 0 },
      retry: { maxAttempts: 4 },
      config: {
        condition: { op: 'exists', path: '$.value' },
        futureField: [true],
      },
    },
    {
      id: 'agent',
      type: 'ai_agent',
      position: { x: 300, y: 150 },
      timeoutMs: 5000,
      config: { query: '{{trigger.input.number}}' },
    },
  ],
  edges: [
    { source: 'start', target: 'test', sourcePort: 'default' },
    { source: 'test', target: 'agent', sourcePort: 'false' },
  ],
};
describe('graph adapter', () => {
  it('round-trips conditional ports, stable IDs, settings and unknown config', () => {
    const canvas = toCanvas(definition);
    expect(canvas.edges[1]?.sourceHandle).toBe('false');
    expect(fromCanvas(canvas)).toEqual(definition);
    expect(
      connectionProblem(
        {
          source: 'agent',
          target: 'test',
          sourceHandle: 'default',
          targetHandle: null,
        },
        canvas,
      ),
    ).toMatch(/cycle/);
  });
  it('tracks and restores explicit editor history', () => {
    const editor = createEditor(definition);
    const previous = editor.getState().graph;
    editor.getState().update({ ...previous, edges: [] });
    expect(editor.getState().graph.edges).toEqual([]);
    editor.getState().undo();
    expect(editor.getState().graph.edges).toEqual(previous.edges);
    editor.getState().redo();
    expect(editor.getState().graph.edges).toEqual([]);
  });
});
describe('JSON schema fields', () => {
  it('resolves local references and keeps unrendered values', () => {
    const change = vi.fn();
    const schema = {
      $ref: '#/$defs/config',
      $defs: {
        config: {
          type: 'object',
          properties: {
            limit: { type: 'integer' },
            mode: { enum: ['mock', 'real'] },
          },
          required: ['limit'],
        },
      },
    };
    render(
      <SchemaFields
        schema={schema}
        value={{ limit: 1, mode: 'mock', unrendered: ['future'] }}
        change={change}
      />,
    );
    fireEvent.change(screen.getByLabelText('limit *'), {
      target: { value: '7' },
    });
    expect(change).toHaveBeenCalledWith({
      limit: 7,
      mode: 'mock',
      unrendered: ['future'],
    });
  });
  it('only treats complete supported expressions as references', () => {
    expect(isReference('{{trigger.input.number}}')).toBe(true);
    expect(isReference('{{nodes.extract.output.data.vendor}}')).toBe(true);
    expect(isReference('value: {{trigger.input.number}}')).toBe(false);
    expect(isReference('{{nodes.extract.output[0]}}')).toBe(false);
    expect(() => parseObject('[]')).toThrow();
  });
});
describe('session transport', () => {
  it('rotates only once across simultaneous responses and repeats with the new access token', async () => {
    auth.replace({ accessToken: 'old', refreshToken: 'first', expiresIn: 900 });
    let rotations = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.endsWith('/auth/refresh')) {
          rotations++;
          expect(JSON.parse(String(init.body))).toEqual({
            refreshToken: 'first',
          });
          return Response.json({
            accessToken: 'new',
            refreshToken: 'second',
            expiresIn: 900,
          });
        }
        if (new Headers(init.headers).get('Authorization') === 'Bearer old')
          return Response.json({}, { status: 401 });
        return Response.json({ id: 'user' });
      }),
    );
    const profiles = await Promise.all(
      Array.from({ length: 6 }, () => api('/api/v1/auth/me', 'get', {})),
    );
    expect(rotations).toBe(1);
    expect(profiles.every((profile) => profile.id === 'user')).toBe(true);
    expect(setStorage).not.toHaveBeenCalled();
  });
  it('normalizes transport errors without displaying unsafe details', async () => {
    const error = await normalizeError(
      Response.json(
        {
          error: {
            code: 'BAD_INPUT',
            requestId: 'request-42',
            message: 'secret',
            details: [{ path: ['nodes', 0], message: 'secret' }],
          },
        },
        { status: 400 },
      ),
    );
    expect(error).toMatchObject({
      status: 400,
      requestId: 'request-42',
      fields: ['nodes.0'],
    });
    expect(error.message).not.toContain('secret');
  });
});
describe('execution replay', () => {
  it('parses fragmented CRLF, multiline data and heartbeat comments', () => {
    const frames = vi.fn();
    const parse = createSseParser(frames);
    [
      ': beat\r',
      '\n\r\nid: 9007199254740993\r\nevent: exec',
      'ution\r\ndata: first\r\ndata: second\r',
      '\n\r',
      '\n',
    ].forEach(parse);
    expect(frames).toHaveBeenCalledExactlyOnceWith({
      event: 'execution',
      id: '9007199254740993',
      data: 'first\nsecond',
    });
  });
  it('deduplicates decimal-string cursors and advances only after applying a scoped event', () => {
    const cursor = createCursor();
    const event = {
      id: '9007199254740993',
      run_id: 'r',
      workspace_id: 'w',
      type: 'RUN_STARTED',
    };
    const handle = vi.fn();
    expect(() => cursor.accept(event, 'r', 'other', handle)).toThrow();
    expect(() =>
      cursor.accept(event, 'r', 'w', () => {
        throw new Error('retry');
      }),
    ).toThrow();
    expect(cursor.get()).toBe('0');
    cursor.accept(event, 'r', 'w', handle);
    cursor.accept(event, 'r', 'w', handle);
    expect(cursor.get()).toBe(event.id);
    expect(handle).toHaveBeenCalledTimes(1);
  });
});
describe('workspace policy and sensitive forms', () => {
  it('rejects a foreign resource before it can populate a workspace query', () => {
    const resource = { id: 'run', workspace_id: 'one' };
    expect(workspaceResource('one', resource)).toBe(resource);
    expect(() => workspaceResource('two', resource)).toThrow(
      expect.objectContaining({ status: 404 }),
    );
  });
  it('restricts role-gated actions and normalizes money without floating point', () => {
    expect(permits('MEMBER', 'ADMIN')).toBe(false);
    expect(permits('ADMIN', 'MEMBER')).toBe(true);
    expect(permits('ADMIN', 'OWNER')).toBe(false);
    expect(usdMicros('9007199254740993')).toBe('$9,007,199,254.740993');
    expect(usdMicros('0')).toBe('$0.00');
    expect(usdMicros(null)).toBe('Unknown');
  });
  it('submits the exact digest and extracts only secret fields for the selected credential kind', () => {
    expect(decisionBody('digest-from-server', ' proceed ')).toEqual({
      digest: 'digest-from-server',
      reason: 'proceed',
    });
    const data = new FormData();
    data.set('token', 'test-token');
    data.set('apiKey', 'not-used');
    expect(credentialSecret('github', data)).toEqual({ token: 'test-token' });
    expect(setStorage).not.toHaveBeenCalled();
  });
});
