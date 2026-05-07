import { Worker, type Job } from 'bullmq';
import { bullConnection } from '../lib/queues/connection.js';
import { logger } from '../config/logger.js';
import { forfeitOverdue } from '../modules/deposits/deposits.service.js';
import {
  depositForfeitQueue,
  QUEUE_NAMES,
} from './queues.js';

const REPEAT_KEY = 'forfeit-overdue-daily';

// Daily cron at 02:00 — body of the job is a single bulk pass over HELD
// deposits whose view_by has lapsed. Service is idempotent (UPDATE … WHERE
// status='HELD' RETURNING), so a duplicate run is a no-op.
export async function registerDepositForfeitSchedule(): Promise<void> {
  await depositForfeitQueue.add(
    REPEAT_KEY,
    {},
    {
      repeat: { pattern: '0 2 * * *' },
      jobId: REPEAT_KEY,
    },
  );
}

async function process(job: Job): Promise<{ count: number }> {
  const result = await forfeitOverdue(new Date());
  logger.info({ jobId: job.id, count: result.count }, 'deposit_forfeit_done');
  return result;
}

export function startDepositForfeitWorker(): Worker {
  return new Worker(QUEUE_NAMES.depositForfeit, process, {
    connection: bullConnection,
    concurrency: 1,
    lockDuration: 30_000,
  });
}
