import { Worker, type Job } from 'bullmq';
import { bullConnection } from '../lib/queues/connection.js';
import { logger } from '../config/logger.js';
import { prisma } from '../config/prisma.js';
import {
  analyticsPartitionQueue,
  QUEUE_NAMES,
} from './queues.js';

const REPEAT_KEY = 'ensure-next-month-partition-weekly';

// Sundays at 01:00 — create the partition that covers next month so an INSERT
// in the early hours of the new month never races partition creation. The
// SQL helper `ensure_partition(date)` (migration 0004) is idempotent.
export async function registerAnalyticsPartitionSchedule(): Promise<void> {
  await analyticsPartitionQueue.add(
    REPEAT_KEY,
    {},
    {
      repeat: { pattern: '0 1 * * 0' },
      jobId: REPEAT_KEY,
    },
  );
}

async function process(job: Job): Promise<void> {
  // Pre-create both this month's and next month's partitions for safety.
  await prisma.$executeRawUnsafe(`SELECT ensure_partition(CURRENT_DATE)`);
  await prisma.$executeRawUnsafe(
    `SELECT ensure_partition((CURRENT_DATE + INTERVAL '1 month')::date)`,
  );
  logger.info({ jobId: job.id }, 'analytics_partition_ensured');
}

export function startAnalyticsPartitionWorker(): Worker {
  return new Worker(QUEUE_NAMES.analyticsPartition, process, {
    connection: bullConnection,
    concurrency: 1,
    lockDuration: 30_000,
  });
}
