import type { Request } from 'express';
import { z } from 'zod';
import { Prisma } from '../../../../packages/database/src/index.js';
export function pagination(req: Request) {
  const p = z
    .object({
      limit: z.coerce.number().int().min(1).max(100).default(25),
      offset: z.coerce.number().int().min(0).max(100000).default(0),
      order: z.enum(['asc', 'desc']).default('desc'),
    })
    .parse(req.query);
  return {
    ...p,
    direction: p.order === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`,
  };
}
