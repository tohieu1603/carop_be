import { Queue, type JobsOptions } from 'bullmq';
import { bullConnection } from '../lib/queues/connection.js';
import {
  payoutQueue,
  PAYOUT_QUEUE_NAME,
  type PayoutJobData,
} from '../lib/queues/payout.queue.js';

// Queue names — single source of truth so the worker file and any
// admin/metrics endpoints reference identical strings.
export const QUEUE_NAMES = {
  payout: PAYOUT_QUEUE_NAME,
  depositForfeit: 'deposit.forfeit',
  listingRepricing: 'listing.repricing',
  userStatsRefresh: 'user_stats.refresh',
  outboxPublish: 'outbox.publish',
  analyticsPartition: 'analytics.ensure-partition',
  sequenceReset: 'listings.sequence-reset',
  otpCleanup: 'auth.cleanup-otp',
} as const;

const DEFAULT_OPTS: JobsOptions = {
  removeOnComplete: { count: 1000 },
  removeOnFail: { count: 5000 },
};

function makeQueue<T = unknown>(name: string): Queue<T> {
  return new Queue<T>(name, {
    connection: bullConnection,
    defaultJobOptions: DEFAULT_OPTS,
  });
}

// Cron-driven queues (jobs added via repeatable scheduler in jobs/index.ts).
export const depositForfeitQueue = makeQueue(QUEUE_NAMES.depositForfeit);
export const listingRepricingQueue = makeQueue(QUEUE_NAMES.listingRepricing);
export const userStatsRefreshQueue = makeQueue(QUEUE_NAMES.userStatsRefresh);
export const outboxPublishQueue = makeQueue(QUEUE_NAMES.outboxPublish);
export const analyticsPartitionQueue = makeQueue(QUEUE_NAMES.analyticsPartition);
export const sequenceResetQueue = makeQueue(QUEUE_NAMES.sequenceReset);
export const otpCleanupQueue = makeQueue(QUEUE_NAMES.otpCleanup);

// payoutQueue is owned by lib/queues so the transactions service can produce
// without importing the worker module. Re-export here for convenience.
export { payoutQueue, PAYOUT_QUEUE_NAME };
export type { PayoutJobData };

export const ALL_QUEUES = [
  payoutQueue,
  depositForfeitQueue,
  listingRepricingQueue,
  userStatsRefreshQueue,
  outboxPublishQueue,
  analyticsPartitionQueue,
  sequenceResetQueue,
  otpCleanupQueue,
];

export async function closeAllQueues(): Promise<void> {
  await Promise.allSettled(ALL_QUEUES.map((q) => q.close()));
}
