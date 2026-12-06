import { randomBytes, randomUUID, createHash } from 'node:crypto';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import { Router, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { deploymentMode } from '../../../../packages/shared/src/deployment.js';
import { z } from 'zod';
import {
  db,
  transaction,
  Prisma,
  type Tx,
} from '../../../../packages/database/src/index.js';
import { AppError } from '../../../../packages/shared/src/errors.js';
import { config } from '../../../../packages/shared/src/config.js';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export const credentials = z
  .object({
    email: z
      .string()
      .email()
      .max(254)
      .transform((s) => s.toLowerCase()),
    password: z.string().min(12).max(128),
  })
  .strict();
type Session = {
  id: string;
  user_id: string;
  family_id: string;
  revoked_at: Date | null;
  expires_at: Date;
};
async function issue(tx: Tx, userId: string, family: string = randomUUID()) {
  const refreshToken = randomBytes(48).toString('base64url');
  const id = randomUUID();
  await tx.$executeRaw`INSERT INTO refresh_sessions(id,user_id,family_id,token_hash,expires_at)
    VALUES (${id}::uuid,${userId}::uuid,${family}::uuid,${hash(refreshToken)},now()+interval '30 days')`;
  return {
    accessToken: jwt.sign({ sid: id }, config().JWT_SECRET, {
      subject: userId,
      expiresIn: '15m',
      algorithm: 'HS256',
      issuer: 'agentflow',
      audience: 'agentflow-api',
    }),
    refreshToken,
    expiresIn: 900,
  };
}
export const authenticate: RequestHandler = async (req, res, next) => {
  try {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    if (!token) throw new Error('Missing token');
    const payload = jwt.verify(token, config().JWT_SECRET, {
      algorithms: ['HS256'],
      issuer: 'agentflow',
      audience: 'agentflow-api',
    });
    if (
      typeof payload === 'string' ||
      typeof payload.sub !== 'string' ||
      typeof payload.sid !== 'string'
    )
      throw new Error('Invalid claims');
    const sessions = await db.$queryRaw<
      Session[]
    >`SELECT * FROM refresh_sessions WHERE id=${payload.sid}::uuid AND user_id=${payload.sub}::uuid AND revoked_at IS NULL AND expires_at > now()`;
    if (!sessions.length) throw new Error('Revoked session');
    res.locals.userId = payload.sub;
    res.locals.sessionId = payload.sid;
    res.locals.accessExpiresAt =
      typeof payload.exp === 'number' ? payload.exp * 1000 : Date.now();
    next();
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientInitializationError ||
      error instanceof Prisma.PrismaClientKnownRequestError ||
      error instanceof Prisma.PrismaClientUnknownRequestError
    )
      next(error);
    else next(new AppError(401, 'UNAUTHENTICATED'));
  }
};
export function authRouter() {
  const r = Router();
  r.use(
    rateLimit({
      windowMs: 60000,
      limit: 30,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
    }),
  );
  r.post('/register', async (req, res) => {
    if (deploymentMode() !== 'local')
      throw new AppError(403, 'REGISTRATION_DISABLED');
    const c = credentials.parse(req.body);
    const passwordHash = await argon2.hash(c.password, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
    const result = await transaction(async (tx) => {
      const users = await tx.$queryRaw<
        { id: string; email: string }[]
      >`INSERT INTO users(email,password_hash) VALUES (${c.email},${passwordHash}) RETURNING id,email`;
      const user = users[0]!;
      return { user, ...(await issue(tx, user.id)) };
    });
    res.status(201).json(result);
  });
  r.post('/login', async (req, res) => {
    const c = credentials.parse(req.body);
    const user = await db.user.findUnique({ where: { email: c.email } });
    // Always run a password KDF, including nonexistent users.
    const valid = user
      ? await argon2.verify(user.passwordHash, c.password)
      : (await argon2.hash(c.password, {
          type: argon2.argon2id,
          memoryCost: 19456,
          timeCost: 2,
          parallelism: 1,
        }),
        false);
    if (!valid || !user) throw new AppError(401, 'INVALID_CREDENTIALS');
    res.json(await transaction((tx) => issue(tx, user.id)));
  });
  r.post('/refresh', async (req, res) => {
    const { refreshToken } = z
      .object({ refreshToken: z.string().min(32).max(256) })
      .parse(req.body);
    const result = await transaction(async (tx) => {
      const lookup = await tx.$queryRaw<
        Session[]
      >`SELECT * FROM refresh_sessions WHERE token_hash=${hash(refreshToken)}`;
      if (!lookup[0]) return null;
      // Serialize the family BEFORE locking individual tokens: concurrent reuse
      // and rotation of different generations must not deadlock or miss a child.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lookup[0].family_id},0))::text AS locked`;
      const rows = await tx.$queryRaw<
        Session[]
      >`SELECT * FROM refresh_sessions WHERE token_hash=${hash(refreshToken)} FOR UPDATE`;
      const session = rows[0];
      if (!session) return null;
      if (session.revoked_at || session.expires_at < new Date()) {
        await tx.$executeRaw`UPDATE refresh_sessions SET revoked_at=now() WHERE family_id=${session.family_id}::uuid`;
        return null; // Commit family revocation before returning an authentication error.
      }
      await tx.$executeRaw`UPDATE refresh_sessions SET revoked_at=now() WHERE id=${session.id}::uuid`;
      return issue(tx, session.user_id, session.family_id);
    });
    if (!result) throw new AppError(401, 'INVALID_REFRESH_TOKEN');
    res.json(result);
  });
  r.post('/logout', authenticate, async (_req, res) => {
    // Revoke all sessions for this identity; access tokens are checked against sessions.
    await db.$executeRaw`UPDATE refresh_sessions SET revoked_at=now() WHERE user_id=${String(res.locals.userId)}::uuid`;
    res.status(204).end();
  });
  r.get('/me', authenticate, async (_req, res) => {
    res.json(
      await db.user.findUnique({
        where: { id: String(res.locals.userId) },
        select: { id: true, email: true, createdAt: true },
      }),
    );
  });
  return r;
}
export async function membership(
  tx: Tx,
  workspaceId: string,
  userId: string,
  minimum = 'VIEWER',
) {
  const rows = await tx.$queryRaw<{ role: string }[]>(
    Prisma.sql`SELECT role FROM workspace_members WHERE workspace_id=${workspaceId}::uuid AND user_id=${userId}::uuid`,
  );
  const levels: Record<string, number> = {
    VIEWER: 0,
    MEMBER: 1,
    ADMIN: 2,
    OWNER: 3,
  };
  if (!rows[0]) throw new AppError(404, 'NOT_FOUND');
  if (levels[rows[0].role]! < levels[minimum]!)
    throw new AppError(403, 'FORBIDDEN');
  return rows[0].role;
}
