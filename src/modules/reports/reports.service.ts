import { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import { redis } from '../../config/redis.js';

const SUMMARY_CACHE_TTL_SEC = 60;

const RANGE_TO_INTERVAL: Record<string, string> = {
  '7d': '7 days',
  '30d': '30 days',
  '90d': '90 days',
};

export type SummaryRange = '7d' | '30d' | '90d';

type SummaryRow = {
  listings_count: bigint;
  offers_count: bigint;
  buyers_count: bigint;
  gmv_potential: bigint;
  gmv_realized: bigint;
};

export type SummaryDto = {
  range: SummaryRange;
  listingsCount: number;
  offersCount: number;
  buyersCount: number;
  gmvPotential: string;
  gmvRealized: string;
  cached: boolean;
};

// Single-CTE query (S13/S14 mitigation): one round-trip to PG instead of N
// independent COUNT/SUM queries. Cached in Redis for 60 s — admin dashboard
// hits this on every page load.
export async function summary(range: SummaryRange): Promise<SummaryDto> {
  const cacheKey = `stats:summary:${range}`;
  const cached = await redis.get(cacheKey);
  if (cached) {
    const dto = JSON.parse(cached) as Omit<SummaryDto, 'cached'>;
    return { ...dto, cached: true };
  }

  const interval = RANGE_TO_INTERVAL[range] ?? RANGE_TO_INTERVAL['30d']!;

  const rows = await prisma.$queryRaw<SummaryRow[]>`
    WITH bounds AS (
      SELECT (now() - ${interval}::interval) AS since
    ),
    l AS (
      SELECT count(*)::bigint AS c FROM listings, bounds WHERE listings.created_at >= bounds.since
    ),
    o AS (
      SELECT count(*)::bigint AS c FROM offers, bounds WHERE offers.created_at >= bounds.since
    ),
    b AS (
      SELECT count(DISTINCT buyer_id)::bigint AS c FROM offers, bounds WHERE offers.created_at >= bounds.since
    ),
    gmv_pot AS (
      SELECT COALESCE(SUM(list_price), 0)::bigint AS v FROM listings WHERE status = 'ACTIVE'
    ),
    gmv_real AS (
      SELECT COALESCE(SUM(final_price), 0)::bigint AS v
      FROM transactions, bounds
      WHERE status = 'PAID_OUT' AND paid_out_at >= bounds.since
    )
    SELECT
      (SELECT c FROM l)         AS listings_count,
      (SELECT c FROM o)         AS offers_count,
      (SELECT c FROM b)         AS buyers_count,
      (SELECT v FROM gmv_pot)   AS gmv_potential,
      (SELECT v FROM gmv_real)  AS gmv_realized
  `;

  const r = rows[0];
  const dto: Omit<SummaryDto, 'cached'> = {
    range,
    listingsCount: r ? Number(r.listings_count) : 0,
    offersCount: r ? Number(r.offers_count) : 0,
    buyersCount: r ? Number(r.buyers_count) : 0,
    gmvPotential: r ? r.gmv_potential.toString() : '0',
    gmvRealized: r ? r.gmv_realized.toString() : '0',
  };

  await redis.set(cacheKey, JSON.stringify(dto), 'EX', SUMMARY_CACHE_TTL_SEC);
  return { ...dto, cached: false };
}

// ---------------------------------------------------------------------------
// Admin listings table — 1 query LATERAL JOIN (S12 fix).
// ---------------------------------------------------------------------------

export type AdminListingsFilter = {
  status?: string;
  severity?: string;
  q?: string;
  cursor?: string; // listing.id (string PK)
  limit: number;
};

type AdminListingRow = {
  id: string;
  brand: string;
  model: string;
  year: number;
  list_price: bigint;
  min_price: bigint;
  status: string;
  offer_count: number;
  top_offer: bigint | null;
  spread: bigint | null;
  created_at: Date;
};

export type AdminListingDto = {
  id: string;
  brand: string;
  model: string;
  year: number;
  listPrice: string;
  minPrice: string;
  status: string;
  offerCount: number;
  topOffer: string | null;
  spread: string | null;
  createdAt: string;
};

const ALLOWED_LISTING_STATUS = new Set([
  'DRAFT_SUBMITTED',
  'INSPECTION_PENDING',
  'INSPECTION_REJECTED',
  'ACTIVE',
  'HAS_BUYERS',
  'CLOSING',
  'SOLD',
  'HIDDEN',
]);

const ALLOWED_SEVERITY = new Set(['low', 'medium', 'high']);

export async function adminListings(filter: AdminListingsFilter): Promise<{
  items: AdminListingDto[];
  nextCursor: string | null;
}> {
  const conds: Prisma.Sql[] = [];

  if (filter.status && ALLOWED_LISTING_STATUS.has(filter.status)) {
    conds.push(Prisma.sql`l.status::text = ${filter.status}`);
  }
  if (filter.severity && ALLOWED_SEVERITY.has(filter.severity)) {
    conds.push(Prisma.sql`l.severity = ${filter.severity}`);
  }
  if (filter.q && filter.q.trim().length > 0) {
    const like = `%${filter.q.trim()}%`;
    conds.push(Prisma.sql`(l.brand ILIKE ${like} OR l.model ILIKE ${like})`);
  }
  if (filter.cursor) {
    conds.push(Prisma.sql`l.created_at < (SELECT created_at FROM listings WHERE id = ${filter.cursor})`);
  }

  const whereClause = conds.length > 0
    ? Prisma.sql`WHERE ${Prisma.join(conds, ' AND ')}`
    : Prisma.empty;

  const limit = Math.min(Math.max(filter.limit, 1), 50);

  const rows = await prisma.$queryRaw<AdminListingRow[]>`
    SELECT
      l.id,
      l.brand,
      l.model,
      l.year,
      l.list_price,
      l.min_price,
      l.status::text AS status,
      l.offer_count,
      top.amount AS top_offer,
      (top.amount - l.min_price) AS spread,
      l.created_at
    FROM listings l
    LEFT JOIN LATERAL (
      SELECT amount
      FROM offers o
      WHERE o.listing_id = l.id AND o.status = 'PENDING'
      ORDER BY amount DESC
      LIMIT 1
    ) top ON TRUE
    ${whereClause}
    ORDER BY l.created_at DESC
    LIMIT ${limit + 1}
  `;

  const hasMore = rows.length > limit;
  const sliced = hasMore ? rows.slice(0, limit) : rows;
  const last = sliced[sliced.length - 1];
  const nextCursor = hasMore && last ? last.id : null;

  return {
    items: sliced.map((r) => ({
      id: r.id,
      brand: r.brand,
      model: r.model,
      year: r.year,
      listPrice: r.list_price.toString(),
      minPrice: r.min_price.toString(),
      status: r.status,
      offerCount: r.offer_count,
      topOffer: r.top_offer != null ? r.top_offer.toString() : null,
      spread: r.spread != null ? r.spread.toString() : null,
      createdAt: r.created_at.toISOString(),
    })),
    nextCursor,
  };
}

// ---------------------------------------------------------------------------
// Conversion funnel — daily breakdown over analytics_events.
// ---------------------------------------------------------------------------

export type FunnelInput = { from: Date; to: Date };

type FunnelRow = {
  d: Date;
  visits: bigint;
  listing_views: bigint;
  offers: bigint;
  deposits: bigint;
  sold: bigint;
};

export type FunnelDayDto = {
  date: string;
  visits: number;
  listingViews: number;
  offers: number;
  deposits: number;
  sold: number;
};

const FUNNEL_TYPES = [
  'page.visit',
  'listing.view',
  'offer.created',
  'deposit.held',
  'transaction.paid_out',
];

export async function funnel(input: FunnelInput): Promise<FunnelDayDto[]> {
  const typeList = Prisma.join(FUNNEL_TYPES.map((t) => Prisma.sql`${t}`));
  const rows = await prisma.$queryRaw<FunnelRow[]>`
    SELECT
      date_trunc('day', created_at)::date AS d,
      count(*) FILTER (WHERE type = 'page.visit')::bigint           AS visits,
      count(*) FILTER (WHERE type = 'listing.view')::bigint         AS listing_views,
      count(*) FILTER (WHERE type = 'offer.created')::bigint        AS offers,
      count(*) FILTER (WHERE type = 'deposit.held')::bigint         AS deposits,
      count(*) FILTER (WHERE type = 'transaction.paid_out')::bigint AS sold
    FROM analytics_events
    WHERE created_at >= ${input.from}
      AND created_at <  ${input.to}
      AND type IN (${typeList})
    GROUP BY 1
    ORDER BY 1 ASC
  `;

  return rows.map((r) => ({
    date: r.d.toISOString().slice(0, 10),
    visits: Number(r.visits),
    listingViews: Number(r.listing_views),
    offers: Number(r.offers),
    deposits: Number(r.deposits),
    sold: Number(r.sold),
  }));
}

// ---------------------------------------------------------------------------
// Analytics ingestion. Public endpoint; the controller rate-limits per IP.
// ---------------------------------------------------------------------------

const EVENT_TYPE_ALLOWLIST = new Set([
  'page.visit',
  'listing.view',
  'listing.search',
  'offer.created',
  'deposit.initiated',
  'deposit.held',
  'transaction.paid_out',
  'cta.click',
]);

export type IngestEventInput = {
  type: string;
  refType?: string | null;
  refId?: string | null;
  meta?: unknown;
  userId?: bigint | null;
};

export async function ingestEvent(input: IngestEventInput): Promise<void> {
  if (!EVENT_TYPE_ALLOWLIST.has(input.type)) {
    // Silently drop unknown types: this endpoint is unauthenticated and we
    // do not want clients to probe internal taxonomy. Return success.
    return;
  }

  // Make sure the partition for "now" exists. The cron in phase 15 keeps
  // partitions ahead of time but we call the idempotent helper as defense
  // in depth (acceptance test inserts with a future created_at to verify).
  await prisma.$executeRaw`SELECT ensure_partition(CURRENT_DATE)`;

  await prisma.analyticsEvent.create({
    data: {
      type: input.type,
      refType: input.refType ?? null,
      refId: input.refId ?? null,
      meta:
        input.meta === undefined || input.meta === null
          ? Prisma.JsonNull
          : (input.meta as Prisma.InputJsonValue),
      userId: input.userId ?? null,
    },
  });
}
