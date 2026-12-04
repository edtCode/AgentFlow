import { z } from 'zod';
const schema = z.object({
  MAX_GRAPH_NODES: z.coerce.number().int().min(1).max(500).default(500),
  MAX_GRAPH_EDGES: z.coerce.number().int().min(1).max(2000).default(2000),
  MAX_PAYLOAD_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .max(262144)
    .default(262144),
  MAX_WORKFLOW_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(86400000)
    .default(86400000),
  MAX_TASK_MS: z.coerce.number().int().min(100).max(300000).default(300000),
  MAX_RETRY_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(10),
});
export const limits = () => schema.parse(process.env);
