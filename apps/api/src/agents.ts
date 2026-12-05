import { Router } from 'express';
import { z } from 'zod';
import { db, transaction } from '../../../packages/database/src/index.js';
import { AppError } from '../../../packages/shared/src/errors.js';
import { uuid } from '../../../packages/shared/src/schemas.js';
import { config } from '../../../packages/shared/src/config.js';
import { decideApproval } from '../../../packages/workflow-engine/src/approvals.js';
import { lockRun } from '../../../packages/workflow-engine/src/scheduler/index.js';
import { integrationTools } from '../../../packages/integrations/src/index.js';
import { repositoryAllowed } from '../../../packages/integrations/src/services/github.js';
import { credentialReference } from '../../../packages/database/src/credentials.js';
import { membership } from './auth/index.js';
import { pagination } from './middleware/pagination.js';

const path = '/workspaces/:workspaceId/approvals';
const status = z.enum([
  'PENDING',
  'APPROVED',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
]);
export const approvalDecision = z.strictObject({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  reason: z.string().trim().max(500).optional(),
});
export function agentRouter() {
  const r = Router();
  r.get('/workspaces/:workspaceId/tools', async (req, res) => {
    const workspaceId = uuid.parse(req.params.workspaceId);
    await membership(db, workspaceId, String(res.locals.userId), 'MEMBER');
    res.json(
      integrationTools(
        config().OUTBOUND_HOSTS.split(',').filter(Boolean),
      ).list(),
    );
  });
  r.get('/workspaces/:workspaceId/agents/:agentId', async (req, res) => {
    const workspaceId = uuid.parse(req.params.workspaceId),
      id = uuid.parse(req.params.agentId);
    await membership(db, workspaceId, String(res.locals.userId));
    const agent = await db.agentRun.findFirst({
      where: { workspaceId, id },
      include: { node: { select: { status: true, nodeId: true } } },
    });
    if (!agent) throw new AppError(404, 'NOT_FOUND');
    const { context, final, ...summary } = agent;
    const decisions = z
      .array(
        z.object({
          decision: z.object({ kind: z.string(), tool: z.string() }),
          completed: z.boolean(),
        }),
      )
      .parse(context);
    const usage = await db.aiUsage.aggregate({
      where: { workspaceId, agentRunId: id },
      _sum: {
        totalTokens: true,
        reservedTokens: true,
        costMicros: true,
        reservedMicros: true,
      },
      _count: true,
    });
    res.json({
      ...summary,
      decisions,
      hasFinal: final !== null,
      usage: {
        invocations: usage._count,
        reportedTokens: usage._sum.totalTokens,
        reservedTokens: usage._sum.reservedTokens,
        estimatedCostMicros: usage._sum.costMicros?.toString() ?? null,
        reservedCostMicros: usage._sum.reservedMicros?.toString() ?? null,
      },
    });
  });
  r.get(path, async (req, res) => {
    const workspaceId = uuid.parse(req.params.workspaceId);
    await membership(db, workspaceId, String(res.locals.userId), 'ADMIN');
    const filter = z
      .union([status, z.literal('ALL')])
      .default('PENDING')
      .parse(req.query.status);
    const runId = uuid.optional().parse(req.query.runId);
    const p = pagination(req);
    const direction = p.direction.sql === 'asc' ? 'asc' : 'desc';
    res.json(
      await db.approval.findMany({
        where: {
          workspaceId,
          runId,
          status: filter === 'ALL' ? undefined : filter,
        },
        orderBy: [{ createdAt: direction }, { id: direction }],
        skip: p.offset,
        take: p.limit,
      }),
    );
  });
  r.get(`${path}/:approvalId`, async (req, res) => {
    const workspaceId = uuid.parse(req.params.workspaceId),
      id = uuid.parse(req.params.approvalId);
    await membership(db, workspaceId, String(res.locals.userId), 'ADMIN');
    const approval = await db.approval.findFirst({
      where: { workspaceId, id },
    });
    if (!approval) throw new AppError(404, 'NOT_FOUND');
    res.json(approval);
  });
  for (const operation of ['approve', 'reject'] as const) {
    r.post(`${path}/:approvalId/${operation}`, async (req, res) => {
      const workspaceId = uuid.parse(req.params.workspaceId),
        id = uuid.parse(req.params.approvalId);
      const actor = String(res.locals.userId);
      const { digest, reason } = approvalDecision.parse(req.body);
      const result = await transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM workspaces WHERE id=${workspaceId}::uuid FOR UPDATE`;
        await membership(tx, workspaceId, actor, 'ADMIN');
        const existing = await tx.approval.findFirst({
          where: { workspaceId, id },
          select: { runId: true, action: true, status: true },
        });
        if (!existing) throw new AppError(404, 'NOT_FOUND');
        const run = await lockRun(tx, existing.runId);
        if (operation === 'approve' && existing.status === 'PENDING') {
          const github = z
            .object({
              id: z.literal('github_review'),
              parameters: z.object({
                binding: z.object({
                  repository: z.string(),
                  credential: credentialReference,
                }),
              }),
            })
            .safeParse(existing.action);
          if (github.success) {
            const { repository, credential } = github.data.parameters.binding;
            const authorized = await tx.workspaceCredential.findFirst({
              where: {
                ...credential,
                workspaceId,
                revokedAt: null,
                kind: 'github',
                workflowIds: { has: run.workflow_id },
              },
              select: { id: true },
            });
            if (!authorized || !repositoryAllowed(workspaceId, repository))
              throw new AppError(409, 'APPROVAL_CREDENTIAL_OR_POLICY_CHANGED');
          }
        }
        return decideApproval(
          tx,
          run,
          id,
          actor,
          operation === 'approve' ? 'APPROVED' : 'REJECTED',
          digest,
          reason,
        );
      });
      res.json(result);
    });
  }
  return r;
}
