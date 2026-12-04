import { boundedJson, type Json } from '../../../shared/src/schemas.js';
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
export function path(value: unknown, expression: string): Json {
  const parts = expression
    .replace(/^\$\.?/, '')
    .split('.')
    .filter(Boolean);
  if (
    parts.length > 32 ||
    parts.some((p) => forbidden.has(p) || !/^[\w-]+$/.test(p))
  )
    throw new Error('Unsafe path');
  let current: unknown = value;
  for (const key of parts) {
    if (!current || typeof current !== 'object' || !Object.hasOwn(current, key))
      return null;
    current = (current as Record<string, unknown>)[key];
  }
  return boundedJson(current ?? null);
}
export function resolve(value: Json, scope: Json, depth = 0): Json {
  if (depth > 32) throw new Error('Expression depth exceeded');
  if (typeof value === 'string') {
    const match =
      /^\{\{((?:trigger\.input|nodes\.[\w-]+\.output)(?:\.[\w-]+)*)\}\}$/.exec(
        value,
      );
    if (match) return path(scope, match[1]!);
    if (value.includes('{{')) throw new Error('Invalid reference syntax');
  }
  if (Array.isArray(value))
    return value.map((v) => resolve(v, scope, depth + 1));
  if (value && typeof value === 'object')
    return boundedJson(
      Object.fromEntries(
        Object.entries(value).map(([k, v]) => [
          k,
          resolve(v, scope, depth + 1),
        ]),
      ),
    );
  return value;
}
