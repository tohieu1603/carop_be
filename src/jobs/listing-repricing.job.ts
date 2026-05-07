import { Worker, type Job } from 'bullmq';
import { Prisma, ListingStatus } from '@prisma/client';
import { bullConnection } from '../lib/queues/connection.js';
import { logger } from '../config/logger.js';
import { prisma } from '../config/prisma.js';
import {
  listingRepricingQueue,
  QUEUE_NAMES,
} from './queues.js';

const REPEAT_KEY = 'reprice-stale-listings-hourly';
const STALE_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const BATCH_SIZE = 500;
const DEDUPE_TTL_SECONDS = 26 * 60 * 60; // ~1 day with slack

function ymd(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

// Hourly cron: ACTIVE listings older than 7 days with zero offers get a one-shot
// suggestion notification. We dedupe with a Redis SETNX on
// `reprice:{listingId}:{YYYYMMDD}` so the same listing can't be re-notified
// twice in a day even across worker restarts or multiple worker processes.
export async function registerListingRepricingSchedule(): Promise<void> {
  await listingRepricingQueue.add(
    REPEAT_KEY,
    {},
    {
      repeat: { pattern: '0 * * * *' },
      jobId: REPEAT_KEY,
    },
  );
}

async function process(job: Job): Promise<{ scanned: number; suggested: number }> {
  const cutoff = new Date(Date.now() - STALE_THRESHOLD_MS);
  const today = ymd(new Date());

  let suggested = 0;
  let cursorCreatedAt: Date | undefined;
  let cursorId: string | undefined;
  let scanned = 0;

  while (true) {
    const where: Prisma.ListingWhereInput = {
      status: ListingStatus.ACTIVE,
      offerCount: 0,
      createdAt: { lt: cutoff },
    };
    if (cursorCreatedAt && cursorId) {
      where.OR = [
        { createdAt: { gt: cursorCreatedAt } },
        { createdAt: cursorCreatedAt, id: { gt: cursorId } },
      ];
    }
    const rows = await prisma.listing.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: BATCH_SIZE,
      select: { id: true, sellerId: true, listPrice: true, createdAt: true },
    });
    if (rows.length === 0) break;

    for (const r of rows) {
      const dedupeKey = `reprice:${r.id}:${today}`;
      const ok = await bullConnection.set(
        dedupeKey,
        '1',
        'EX',
        DEDUPE_TTL_SECONDS,
        'NX',
      );
      if (ok !== 'OK') continue; // already processed today

      const suggestion = (r.listPrice * 97n) / 100n;
      await prisma.notification.create({
        data: {
          userId: r.sellerId,
          type: 'listing.reprice_suggestion',
          title: 'Listing không có offer trong 7 ngày',
          body: `Hệ thống gợi ý giảm giá ~3% xuống ${suggestion.toString()} VND để tăng khả năng chốt.`,
          data: {
            listingId: r.id,
            currentListPrice: r.listPrice.toString(),
            suggestedListPrice: suggestion.toString(),
          } as Prisma.InputJsonValue,
        },
      });
      suggested += 1;
    }

    scanned += rows.length;
    const last = rows[rows.length - 1];
    if (!last || rows.length < BATCH_SIZE) break;
    cursorCreatedAt = last.createdAt;
    cursorId = last.id;
  }

  logger.info({ jobId: job.id, scanned, suggested }, 'listing_repricing_done');
  return { scanned, suggested };
}

export function startListingRepricingWorker(): Worker {
  return new Worker(QUEUE_NAMES.listingRepricing, process, {
    connection: bullConnection,
    concurrency: 1,
    lockDuration: 60_000,
  });
}
