import { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import { logger } from '../../config/logger.js';
import { dispatchTopic, type BuiltNotification } from '../../modules/notifications/handlers.js';
import { publish } from './redis-bus.js';

type OutboxRow = {
  id: bigint;
  topic: string;
  payload: Prisma.JsonValue;
};

const BATCH = 100;

// Process one batch. Returns the number of outbox rows handled.
export async function tick(): Promise<number> {
  // The batch lock pattern: SELECT ... FOR UPDATE SKIP LOCKED inside a txn
  // so concurrent workers never grab the same row, and a crash mid-tx leaves
  // published_at NULL → next worker retries (at-least-once).
  const fanOut: { userId: bigint; payload: BuiltNotification; id: bigint }[] = [];

  const handled = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<OutboxRow[]>`
      SELECT id, topic, payload
      FROM outbox
      WHERE published_at IS NULL
      ORDER BY id
      LIMIT ${BATCH}
      FOR UPDATE SKIP LOCKED
    `;
    if (rows.length === 0) return 0;

    for (const row of rows) {
      const payload =
        row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
          ? (row.payload as Record<string, unknown>)
          : {};

      let notifs: BuiltNotification[] = [];
      try {
        notifs = await dispatchTopic(tx, row.topic, payload);
      } catch (err) {
        logger.error({ err, topic: row.topic, outboxId: row.id.toString() }, 'outbox_handler_failed');
        // Skip this row — leave published_at NULL for retry next tick.
        continue;
      }

      if (notifs.length === 0) {
        // Topic understood but no recipients — still mark published.
        await tx.outbox.update({
          where: { id: row.id },
          data: { publishedAt: new Date() },
        });
        continue;
      }

      // Bulk insert all notifications for this outbox row in one query.
      const created = await tx.notification.createManyAndReturn({
        data: notifs.map((n) => ({
          userId: n.userId,
          type: n.type,
          title: n.title,
          body: n.body ?? null,
          data: (n.data ?? {}) as Prisma.InputJsonValue,
        })),
        select: { id: true, userId: true, createdAt: true },
      });

      await tx.outbox.update({
        where: { id: row.id },
        data: { publishedAt: new Date() },
      });

      created.forEach((c, i) => {
        const n = notifs[i];
        if (!n) return;
        fanOut.push({
          userId: c.userId,
          id: c.id,
          payload: { ...n },
        });
      });
    }
    return rows.length;
  });

  // SSE fan-out happens AFTER commit — subscribers never see uncommitted rows.
  for (const f of fanOut) {
    try {
      publish(f.userId.toString(), {
        id: f.id.toString(),
        type: f.payload.type,
        title: f.payload.title,
        body: f.payload.body ?? null,
        data: f.payload.data ?? {},
        createdAt: new Date().toISOString(),
      });
    } catch (err) {
      logger.warn({ err }, 'outbox_sse_publish_failed');
    }
  }

  return handled;
}

let stopRequested = false;
let runningPromise: Promise<void> | null = null;

export function startOutboxWorker(intervalMs = 2000): void {
  if (runningPromise) return;
  stopRequested = false;
  runningPromise = (async () => {
    logger.info({ intervalMs }, 'outbox_worker_started');
    while (!stopRequested) {
      try {
        const n = await tick();
        if (n === 0) {
          await sleep(intervalMs);
        }
      } catch (err) {
        logger.error({ err }, 'outbox_worker_tick_failed');
        await sleep(intervalMs);
      }
    }
    logger.info('outbox_worker_stopped');
  })();
}

export async function stopOutboxWorker(): Promise<void> {
  stopRequested = true;
  const p = runningPromise;
  runningPromise = null;
  if (p) await p;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
