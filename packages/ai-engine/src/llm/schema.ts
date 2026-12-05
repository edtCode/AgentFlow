import { z } from 'zod';
import { ExecutionError } from '../../../shared/src/errors.js';
import { boundedJson, type Json } from '../../../shared/src/schemas.js';

type Schema =
  | { type: 'string'; enum?: string[] }
  | { type: 'number' | 'integer' | 'boolean' | 'null' }
  | { type: 'array'; items: Schema }
  | {
      type: 'object';
      properties: Record<string, Schema>;
      required: string[];
      additionalProperties: false;
    };

function parseSchema(value: unknown, depth: number): Schema {
  if (depth > 6) throw new Error('Schema depth limit');
  const type = z
    .object({
      type: z.enum([
        'string',
        'number',
        'integer',
        'boolean',
        'null',
        'array',
        'object',
      ]),
    })
    .parse(value).type;
  if (type === 'string')
    return z
      .strictObject({
        type: z.literal('string'),
        enum: z.array(z.string().max(256)).min(1).max(40).optional(),
      })
      .parse(value);
  if (type === 'array') {
    const raw = z
      .strictObject({ type: z.literal('array'), items: z.unknown() })
      .parse(value);
    return { type, items: parseSchema(raw.items, depth + 1) };
  }
  if (type !== 'object')
    return z.strictObject({ type: z.literal(type) }).parse(value);
  const raw = z
    .strictObject({
      type: z.literal('object'),
      properties: z.record(
        z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/),
        z.unknown(),
      ),
      required: z.array(z.string()).max(40),
      additionalProperties: z.literal(false),
    })
    .parse(value);
  const entries = Object.entries(raw.properties);
  if (
    !entries.length ||
    entries.length > 40 ||
    raw.required.length !== entries.length ||
    new Set(raw.required).size !== entries.length ||
    entries.some(
      ([k]) =>
        !raw.required.includes(k) ||
        ['__proto__', 'prototype', 'constructor'].includes(k),
    )
  )
    throw new Error('Object schemas must require all declared fields');
  return {
    ...raw,
    properties: Object.fromEntries(
      entries.map(([k, v]) => [k, parseSchema(v, depth + 1)]),
    ),
  };
}

export function structuredSchema(value: unknown) {
  try {
    const schema = parseSchema(boundedJson(value, 16384), 0);
    if (schema.type === 'object') return schema;
  } catch {
    // Validation errors can contain user-provided keys.
  }
  throw new ExecutionError('PERMANENT', 'AI_UNSUPPORTED_OUTPUT_SCHEMA');
}

function matches(value: Json, schema: Schema): boolean {
  switch (schema.type) {
    case 'string':
      return (
        typeof value === 'string' &&
        (!schema.enum || schema.enum.includes(value))
      );
    case 'null':
      return value === null;
    case 'integer':
      return typeof value === 'number' && Number.isSafeInteger(value);
    case 'boolean':
    case 'number':
      return typeof value === schema.type;
    case 'array':
      return (
        Array.isArray(value) &&
        value.length <= 200 &&
        value.every((v) => matches(v, schema.items))
      );
    case 'object':
      return (
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.keys(value).length === schema.required.length &&
        schema.required.every(
          (k) =>
            Object.hasOwn(value, k) &&
            matches(value[k]!, schema.properties[k]!),
        )
      );
  }
}

export function parseStructured(text: string, schema: Schema): Json {
  try {
    if (Buffer.byteLength(text) > 65536) throw new Error();
    const value = boundedJson(JSON.parse(text), 65536);
    if (matches(value, schema)) return value;
  } catch {
    // Only the normalized error leaves this boundary.
  }
  throw new ExecutionError('PERMANENT', 'AI_MALFORMED_STRUCTURED_OUTPUT');
}
