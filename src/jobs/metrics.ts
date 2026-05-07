import { Router, type Request, type Response } from 'express';
import { Role } from '@prisma/client';
import { authRequired, requireRole } from '../http/middlewares/auth.js';
import { ALL_QUEUES } from './queues.js';
import { forfeitOverdue } from '../modules/deposits/deposits.service.js';
import { payoutJob } from '../modules/transactions/transactions.service.js';
import { runPayoutNow } from '../lib/queues/payout.queue.js';
import { refreshUserStatsNow } from './user-stats-refresh.job.js';
import { resetListingsSequenceNow } from './sequence-yearly-reset.job.js';

export const metricsRouter = Router();
export const adminJobsRouter = Router();

// GET /metrics — Prometheus text-format counts per queue. Plain-text response,
// admin-gated via the same auth stack as /api/admin/*. Lightweight: we read
// BullMQ counts from Redis (no external prom-client dep). Adequate for
// in-cluster scrapes.
metricsRouter.get(
  '/',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  async (_req: Request, res: Response) => {
    const lines: string[] = [];
    lines.push('# HELP bullmq_jobs Number of BullMQ jobs by queue and state');
    lines.push('# TYPE bullmq_jobs gauge');

    const states = ['waiting', 'active', 'completed', 'failed', 'delayed'] as const;
    for (const q of ALL_QUEUES) {
      try {
        const counts = await q.getJobCounts(...states);
        for (const s of states) {
          const v = counts[s] ?? 0;
          lines.push(`bullmq_jobs{queue="${q.name}",state="${s}"} ${v}`);
        }
      } catch {
        for (const s of states) {
          lines.push(`bullmq_jobs{queue="${q.name}",state="${s}"} 0`);
        }
      }
    }
    res.setHeader('Content-Type', 'text/plain; version=0.0.4');
    res.send(lines.join('\n') + '\n');
  },
);

// Internal admin-only triggers used by the api-test script for phase 15. They
// avoid waiting on cron schedules; behaviour matches the scheduled jobs (same
// service calls). Not exposed in production checklists.
adminJobsRouter.post(
  '/forfeit-overdue',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  async (_req: Request, res: Response) => {
    const r = await forfeitOverdue(new Date());
    res.json({ ok: true, data: r });
  },
);

adminJobsRouter.post(
  '/payout/:txnId',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  async (req: Request, res: Response) => {
    const { txnId } = req.params;
    if (!txnId) {
      res.status(400).json({ ok: false, error: { code: 'invalid_input', message: 'txnId required' } });
      return;
    }
    const id = BigInt(txnId);
    // Promote any delayed job so its retry/idempotency path runs through the
    // payout worker; if no job exists, run inline.
    const promoted = await runPayoutNow(id);
    if (promoted) {
      res.json({ ok: true, data: { promoted: true } });
      return;
    }
    const r = await payoutJob(id);
    res.json({ ok: true, data: r });
  },
);

adminJobsRouter.post(
  '/refresh-user-stats',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  async (_req: Request, res: Response) => {
    await refreshUserStatsNow();
    res.json({ ok: true, data: { refreshed: true } });
  },
);

adminJobsRouter.post(
  '/reset-listings-sequence',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  async (_req: Request, res: Response) => {
    await resetListingsSequenceNow();
    res.json({ ok: true, data: { reset: true } });
  },
);
