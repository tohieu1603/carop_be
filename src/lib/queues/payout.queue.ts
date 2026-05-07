import { Queue } from 'bullmq';
import { bullConnection } from './connection.js';
import { env } from '../../config/env.js';

export const PAYOUT_QUEUE_NAME = 'transaction.payout';

export type PayoutJobData = {
  txnId: string; // bigint serialized as string for JSON-safety
  scheduledFromConfirmAt: string; // ISO timestamp
};

// Worker is bootstrapped in phase 15. The queue producer here is enough for
// the transactions module to schedule and cancel jobs.
export const payoutQueue = new Queue<PayoutJobData>(PAYOUT_QUEUE_NAME, {
  connection: bullConnection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 30_000 },
    removeOnComplete: { age: 3600, count: 100 },
    removeOnFail: { age: 24 * 3600 },
  },
});

const PAYOUT_DELAY_MS_DEFAULT = 24 * 60 * 60 * 1000;

// Tests need a way to short-circuit the 24h grace period. PAYOUT_DELAY_MS
// (env override) takes precedence when set.
export function payoutDelayMs(): number {
  const raw = process.env.PAYOUT_DELAY_MS;
  if (!raw) return PAYOUT_DELAY_MS_DEFAULT;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return PAYOUT_DELAY_MS_DEFAULT;
  return Math.floor(n);
}

export function payoutJobId(txnId: bigint | string): string {
  return `payout:${txnId.toString()}`;
}

export async function schedulePayout(txnId: bigint): Promise<void> {
  const id = payoutJobId(txnId);
  // jobId is unique → if a job already exists with this id BullMQ returns
  // the existing one. Idempotent against retries / duplicate confirms.
  await payoutQueue.add(
    'payout',
    {
      txnId: txnId.toString(),
      scheduledFromConfirmAt: new Date().toISOString(),
    },
    {
      jobId: id,
      delay: payoutDelayMs(),
    },
  );
}

export async function cancelPayout(txnId: bigint): Promise<boolean> {
  const job = await payoutQueue.getJob(payoutJobId(txnId));
  if (!job) return false;
  try {
    await job.remove();
    return true;
  } catch {
    // Job is in-progress — let it finish; the FOR UPDATE re-check on the
    // worker side will refuse to payout when frozen=true / dispute OPEN.
    return false;
  }
}

export async function hasPayoutJob(txnId: bigint): Promise<boolean> {
  const job = await payoutQueue.getJob(payoutJobId(txnId));
  return Boolean(job);
}

// Used by tests / ops to drain delayed jobs immediately.
export async function runPayoutNow(txnId: bigint): Promise<boolean> {
  const job = await payoutQueue.getJob(payoutJobId(txnId));
  if (!job) return false;
  try {
    await job.promote();
    return true;
  } catch {
    return false;
  }
}

export async function shutdownPayoutQueue(): Promise<void> {
  await payoutQueue.close();
}

void env; // keeps env loaded; ensures REDIS_URL was validated.
