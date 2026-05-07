import { Worker, type Job } from 'bullmq';
import { bullConnection } from '../lib/queues/connection.js';
import { logger } from '../config/logger.js';
import { prisma } from '../config/prisma.js';
import {
  sequenceResetQueue,
  QUEUE_NAMES,
} from './queues.js';

const REPEAT_KEY = 'listings-seq-yearly-reset';

// 00:00 on January 1 every year — reset the listings sequence so the NNNN
// portion of `XN-YYYY-NNNN` starts at 0001 again. Existing rows are
// untouched; only freshly-issued IDs see the reset value.
export async function registerSequenceResetSchedule(): Promise<void> {
  await sequenceResetQueue.add(
    REPEAT_KEY,
    {},
    {
      repeat: { pattern: '0 0 1 1 *' },
      jobId: REPEAT_KEY,
    },
  );
}

async function process(job: Job): Promise<void> {
  await prisma.$executeRawUnsafe('ALTER SEQUENCE listings_seq RESTART WITH 1');
  logger.info({ jobId: job.id }, 'listings_seq_reset');
}

export function startSequenceResetWorker(): Worker {
  return new Worker(QUEUE_NAMES.sequenceReset, process, {
    connection: bullConnection,
    concurrency: 1,
    lockDuration: 30_000,
  });
}

export async function resetListingsSequenceNow(): Promise<void> {
  await prisma.$executeRawUnsafe('ALTER SEQUENCE listings_seq RESTART WITH 1');
}
