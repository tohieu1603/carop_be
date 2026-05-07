import type { Worker } from 'bullmq';
import { logger } from '../config/logger.js';
import { disconnectPrisma } from '../config/prisma.js';
import { disconnectRedis } from '../config/redis.js';
import { startDepositForfeitWorker, registerDepositForfeitSchedule } from './deposit-forfeit.job.js';
import { startPayoutWorker } from './transaction-payout.job.js';
import { startListingRepricingWorker, registerListingRepricingSchedule } from './listing-repricing.job.js';
import { startUserStatsRefreshWorker, registerUserStatsRefreshSchedule } from './user-stats-refresh.job.js';
import { startOutboxPublishWorker, registerOutboxPublishSchedule } from './outbox-publish.job.js';
import { startAnalyticsPartitionWorker, registerAnalyticsPartitionSchedule } from './analytics-partition.job.js';
import { startSequenceResetWorker, registerSequenceResetSchedule } from './sequence-yearly-reset.job.js';
import { startOtpCleanupWorker, registerOtpCleanupSchedule } from './otp-cleanup.job.js';
import { closeAllQueues, payoutQueue } from './queues.js';

let workers: Worker[] = [];

// Boot all workers + register their repeatable cron schedules. Idempotent —
// BullMQ dedupes repeatable jobs by jobId. Safe to call from main.ts (when
// WORKER_ENABLED=true) and from `npm run worker` (this file's main entry).
export async function bootWorkers(): Promise<Worker[]> {
  if (workers.length > 0) return workers;
  workers = [
    startDepositForfeitWorker(),
    startPayoutWorker(),
    startListingRepricingWorker(),
    startUserStatsRefreshWorker(),
    startOutboxPublishWorker(),
    startAnalyticsPartitionWorker(),
    startSequenceResetWorker(),
    startOtpCleanupWorker(),
  ];

  for (const w of workers) {
    w.on('error', (err) => logger.error({ err, queue: w.name }, 'worker_error'));
    w.on('failed', (job, err) => {
      logger.warn(
        { queue: w.name, jobId: job?.id, attempt: job?.attemptsMade, err: err?.message },
        'worker_job_failed',
      );
    });
  }

  await Promise.all([
    registerDepositForfeitSchedule(),
    registerListingRepricingSchedule(),
    registerUserStatsRefreshSchedule(),
    registerOutboxPublishSchedule(),
    registerAnalyticsPartitionSchedule(),
    registerSequenceResetSchedule(),
    registerOtpCleanupSchedule(),
  ]);

  logger.info({ count: workers.length }, 'workers_booted');
  return workers;
}

// Graceful shutdown — close all workers (drains in-flight jobs, releases
// locks) then close the queue producers. Safe to call multiple times.
export async function shutdownWorkers(): Promise<void> {
  logger.info('workers_draining');
  await Promise.allSettled(workers.map((w) => w.close()));
  workers = [];
  await closeAllQueues();
  logger.info('workers_closed');
}

// `npm run worker` entry — boot workers in a process with no HTTP listener.
// Detect "main module" robustly across loaders by comparing argv[1] to this
// file's path.
const isMain = (() => {
  try {
    const argv1 = process.argv[1];
    if (!argv1) return false;
    return argv1.endsWith('jobs/index.ts') || argv1.endsWith('jobs/index.js');
  } catch {
    return false;
  }
})();

if (isMain) {
  void (async () => {
    await bootWorkers();
    logger.info('worker_process_started');

    const shutdown = async (signal: string): Promise<void> => {
      logger.info({ signal }, 'worker_shutdown_initiated');
      try {
        await shutdownWorkers();
        await Promise.allSettled([disconnectPrisma(), disconnectRedis()]);
      } catch (err) {
        logger.error({ err }, 'worker_shutdown_error');
      }
      process.exit(0);
    };
    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
  })().catch((err: unknown) => {
    logger.fatal({ err }, 'worker_boot_failed');
    process.exit(1);
  });
}

// Re-export for consumers (e.g. transactions.service uses payoutQueue).
export { payoutQueue };
