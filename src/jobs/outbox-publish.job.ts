import { Worker, type Job } from 'bullmq';
import { bullConnection } from '../lib/queues/connection.js';
import { logger } from '../config/logger.js';
import { tick } from '../lib/outbox/worker.js';
import {
  outboxPublishQueue,
  QUEUE_NAMES,
} from './queues.js';

const REPEAT_KEY = 'outbox-publish-tick';
const REPEAT_EVERY_MS = 2_000;

// BullMQ-based scheduler for outbox publishing. The in-process loop in
// lib/outbox/worker.ts (started by main.ts unless OUTBOX_DISABLED=true) is
// preserved for the dev-server flow; this queue variant runs in the worker
// process. Both call the same tick(); rows are claimed via FOR UPDATE
// SKIP LOCKED so duplicate runs are safe.
export async function registerOutboxPublishSchedule(): Promise<void> {
  await outboxPublishQueue.add(
    REPEAT_KEY,
    {},
    {
      repeat: { every: REPEAT_EVERY_MS },
      jobId: REPEAT_KEY,
    },
  );
}

async function process(job: Job): Promise<{ handled: number }> {
  const handled = await tick();
  if (handled > 0) {
    logger.debug({ jobId: job.id, handled }, 'outbox_publish_tick');
  }
  return { handled };
}

export function startOutboxPublishWorker(): Worker {
  return new Worker(QUEUE_NAMES.outboxPublish, process, {
    connection: bullConnection,
    concurrency: 1,
    lockDuration: 30_000,
  });
}
