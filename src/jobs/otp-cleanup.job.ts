import { Worker, type Job } from 'bullmq';
import { bullConnection } from '../lib/queues/connection.js';
import { logger } from '../config/logger.js';
import {
  otpCleanupQueue,
  QUEUE_NAMES,
} from './queues.js';

const REPEAT_KEY = 'auth-otp-cleanup-daily';

// Redis EXPIRE TTL handles actual key removal — this job only scans and logs
// metrics so ops has visibility into OTP volume / leakage anomalies.
export async function registerOtpCleanupSchedule(): Promise<void> {
  await otpCleanupQueue.add(
    REPEAT_KEY,
    {},
    {
      repeat: { pattern: '0 3 * * *' },
      jobId: REPEAT_KEY,
    },
  );
}

async function process(job: Job): Promise<{ scanned: number }> {
  let cursor = '0';
  let scanned = 0;
  do {
    const [next, keys] = await bullConnection.scan(
      cursor,
      'MATCH',
      'otp:*',
      'COUNT',
      500,
    );
    cursor = next;
    scanned += keys.length;
  } while (cursor !== '0');

  logger.info({ jobId: job.id, scanned }, 'otp_cleanup_scan');
  return { scanned };
}

export function startOtpCleanupWorker(): Worker {
  return new Worker(QUEUE_NAMES.otpCleanup, process, {
    connection: bullConnection,
    concurrency: 1,
    lockDuration: 30_000,
  });
}
