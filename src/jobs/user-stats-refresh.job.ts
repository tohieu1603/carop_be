import { Worker, type Job } from 'bullmq';
import { bullConnection } from '../lib/queues/connection.js';
import { logger } from '../config/logger.js';
import { prisma } from '../config/prisma.js';
import {
  userStatsRefreshQueue,
  QUEUE_NAMES,
} from './queues.js';

const REPEAT_KEY = 'refresh-user-stats-5m';

// Every 5 minutes — REFRESH MATERIALIZED VIEW CONCURRENTLY (requires a unique
// index on user_stats(user_id), present in migration 0002).
export async function registerUserStatsRefreshSchedule(): Promise<void> {
  await userStatsRefreshQueue.add(
    REPEAT_KEY,
    {},
    {
      repeat: { pattern: '*/5 * * * *' },
      jobId: REPEAT_KEY,
    },
  );
}

async function process(job: Job): Promise<void> {
  // CONCURRENTLY can't run inside a transaction — use $executeRawUnsafe so
  // Prisma doesn't wrap it.
  await prisma.$executeRawUnsafe('REFRESH MATERIALIZED VIEW CONCURRENTLY user_stats');
  logger.info({ jobId: job.id }, 'user_stats_refreshed');
}

export function startUserStatsRefreshWorker(): Worker {
  return new Worker(QUEUE_NAMES.userStatsRefresh, process, {
    connection: bullConnection,
    concurrency: 1,
    lockDuration: 30_000,
  });
}

// Trigger an immediate refresh — useful from tests / admin tools.
export async function refreshUserStatsNow(): Promise<void> {
  await prisma.$executeRawUnsafe('REFRESH MATERIALIZED VIEW CONCURRENTLY user_stats');
}
