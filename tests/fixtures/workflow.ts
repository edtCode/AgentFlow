import {
  workflowSchema,
  type Workflow,
} from '../../packages/shared/src/schemas.js';
export const basic = () =>
  workflowSchema.parse({
    name: 'Test',
    schemaVersion: 1,
    nodes: [
      { id: 'start', type: 'manual_trigger', config: {} },
      {
        id: 'save',
        type: 'database_operation',
        config: {
          operation: 'upsert',
          key: 'test',
          value: '{{trigger.input}}',
        },
      },
    ],
    edges: [{ source: 'start', target: 'save' }],
  });
export const conditional = (): Workflow =>
  workflowSchema.parse({
    name: 'Conditional',
    schemaVersion: 1,
    nodes: [
      { id: 'start', type: 'manual_trigger', config: {} },
      {
        id: 'if',
        type: 'condition',
        config: { condition: { op: 'eq', path: '$.enabled', value: true } },
      },
      {
        id: 'yes',
        type: 'json_transform',
        config: { mappings: { branch: 'yes' } },
      },
      {
        id: 'no',
        type: 'json_transform',
        config: { mappings: { branch: 'no' } },
      },
      {
        id: 'join',
        type: 'merge',
        config: { policy: 'ALL_ACTIVE_SUCCESS', mode: 'array' },
      },
    ],
    edges: [
      { source: 'start', target: 'if' },
      { source: 'if', target: 'yes', sourcePort: 'true' },
      { source: 'if', target: 'no', sourcePort: 'false' },
      { source: 'yes', target: 'join' },
      { source: 'no', target: 'join' },
    ],
  });
