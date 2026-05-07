import { Worker, type Job } from 'bullmq';
import { bullConnection } from '../lib/queues/connection.js';
import { logger } from '../config/logger.js';
import { prisma } from '../config/prisma.js';
import { Prisma, Role } from '@prisma/client';
import { payoutJob } from '../modules/transactions/transactions.service.js';
import {
  PAYOUT_QUEUE_NAME,
  type PayoutJobData,
} from './queues.js';

// The payout queue producer (lib/queues/payout.queue.ts) sets attempts=3 and
// exponential backoff. The worker just executes payoutJob — service-side
// re-checks (FOR UPDATE, dispute frozen, ledger idempotency) make it safe to
// retry.
async function process(job: Job<PayoutJobData>): Promise<void> {
  const txnId = BigInt(job.data.txnId);
  const result = await payoutJob(txnId);
  logger.info(
    { jobId: job.id, txnId: txnId.toString(), ran: result.ran, reason: result.reason },
    'payout_job_processed',
  );
}

async function notifyAdminsPayoutFailed(txnId: string, errMsg: string): Promise<void> {
  // Move-to-failed handler — fire a one-off notification so ops can intervene.
  // We write notifications directly (no outbox) because this runs *after* the
  // BullMQ retries are exhausted; we want immediate visibility.
  try {
    const admins = await prisma.user.findMany({
      where: { role: { in: [Role.ADMIN, Role.SUPER_ADMIN] }, status: 'ACTIVE' },
      select: { id: true },
    });
    if (admins.length === 0) return;
    await prisma.notification.createMany({
      data: admins.map((a) => ({
        userId: a.id,
        type: 'transaction.payout_failed',
        title: 'Payout failed after retries',
        body: `Transaction ${txnId} payout exhausted retries: ${errMsg.slice(0, 200)}`,
        data: { transactionId: txnId, error: errMsg.slice(0, 500) } as Prisma.InputJsonValue,
      })),
    });
  } catch (err) {
    logger.error({ err, txnId }, 'payout_failed_notify_failed');
  }
}

export function startPayoutWorker(): Worker {
  const worker = new Worker<PayoutJobData>(PAYOUT_QUEUE_NAME, process, {
    connection: bullConnection,
    concurrency: 4,
    lockDuration: 60_000,
  });

  worker.on('failed', (job, err) => {
    if (!job) return;
    logger.warn(
      { jobId: job.id, attemptsMade: job.attemptsMade, err: err?.message },
      'payout_job_attempt_failed',
    );
    const attemptsAllowed = job.opts.attempts ?? 3;
    if (job.attemptsMade >= attemptsAllowed) {
      void notifyAdminsPayoutFailed(job.data.txnId, err?.message ?? 'unknown');
    }
  });

  return worker;
}
