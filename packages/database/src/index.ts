import { PrismaClient, Prisma } from '@prisma/client';

export let db = new PrismaClient();
/** Tests select their isolated database after Testcontainers has allocated a port. */
export async function configureDatabase(url: string) {
  await db.$disconnect();
  db = new PrismaClient({ datasourceUrl: url });
}
export type Tx = Prisma.TransactionClient;
export const transaction = <T>(fn: (tx: Tx) => Promise<T>) =>
  db.$transaction(fn, { timeout: 15000, maxWait: 10000 });
export async function one<T>(tx: Tx, query: Prisma.Sql): Promise<T> {
  const rows = await tx.$queryRaw<T[]>(query);
  if (!rows[0]) throw new Error('Expected database row');
  return rows[0];
}
export { Prisma };
