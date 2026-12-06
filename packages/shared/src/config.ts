import { z } from 'zod';
import { limits } from './limits.js';
import { deploymentMode } from './deployment.js';
export const envSchema = z
  .object({
    DATABASE_URL: z.string().url(),
    JWT_SECRET: z.string().min(32),
    WEBHOOK_SECRET: z.string().min(32),
    PORT: z.coerce.number().int().positive().default(3000),
    CORS_ORIGIN: z.string().default('http://localhost:3000'),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
    LEASE_MS: z.coerce.number().int().min(1000).default(30000),
    HEARTBEAT_MS: z.coerce.number().int().min(100).default(10000),
    RECOVERY_MS: z.coerce.number().int().min(100).default(5000),
    POLL_MS: z.coerce.number().int().min(20).default(250),
    OUTBOUND_HOSTS: z.string().default(''),
  })
  .refine(
    (v) => v.HEARTBEAT_MS * 2 < v.LEASE_MS,
    'Heartbeat must be less than half the lease',
  );
export function config() {
  if (
    deploymentMode() === 'demo' &&
    (!process.env.DEMO_ACCESS_KEY || process.env.DEMO_ACCESS_KEY.length < 32)
  )
    throw new Error(
      'DEMO_ACCESS_KEY must contain at least 32 characters in demo mode',
    );
  limits();
  return envSchema.parse(process.env);
}
