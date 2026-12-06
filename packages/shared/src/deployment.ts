import { z } from 'zod';

const modeSchema = z.enum(['local', 'private', 'demo']);
export function deploymentMode() {
  const mode = modeSchema.parse(
    process.env.AGENTFLOW_DEPLOYMENT_MODE ??
      (process.env.NODE_ENV === 'production' ? 'private' : 'local'),
  );
  if (process.env.NODE_ENV === 'production' && mode === 'local')
    throw new Error('Local deployment mode is not allowed in production');
  return mode;
}
export const isDemo = () => deploymentMode() === 'demo';

const safeNodes = new Set([
  'manual_trigger',
  'webhook_trigger',
  'schedule_trigger',
  'json_transform',
  'condition',
  'merge',
  'delay',
  'database_operation',
  'human_approval',
  'knowledge_ingest',
  'document_text',
  'knowledge_search',
]);
const aiNodes = new Set([
  'llm',
  'text_classifier',
  'information_extractor',
  'summarizer',
  'content_generator',
]);
const mockIntegrations = new Set([
  'github',
  'email_send',
  'slack_send',
  'external_postgres',
]);
export function demoNodeAllowed(type: string, raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const c = raw as Record<string, unknown>;
  const record = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  if (safeNodes.has(type)) return true;
  if (mockIntegrations.has(type)) return c.mode === 'mock';
  if (aiNodes.has(type)) return c.provider === 'mock';
  if (type === 'embedding') return record(c.embedding).provider === 'mock';
  if (type === 'rag_response') return record(c.llm).provider === 'mock';
  if (type === 'ai_agent')
    return (
      record(c.llm).provider === 'mock' &&
      Array.isArray(c.tools) &&
      c.tools.every((tool: unknown) =>
        [
          'data_path',
          'record_get',
          'record_upsert',
          'knowledge_search',
        ].includes(String(record(record(tool).binding).type)),
      )
    );
  return false;
}
