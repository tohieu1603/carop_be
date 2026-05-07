import { prisma } from '../../config/prisma.js';

export type UserStatsRow = {
  user_id: bigint;
  deals_sold: number;
  deals_bought: number;
  rating_avg: string; // numeric → string from pg
};

// Read user_stats MV row for one user. Returns zeroed stats if MV has not been
// populated yet (REFRESH MATERIALIZED VIEW happens via cron in phase 15).
// PG raises 55000 (object_not_in_prerequisite_state) when querying an unpopulated MV;
// treat that as "no data" and return zeros so /me does not 500 on a fresh DB.
export async function getUserStats(userId: bigint): Promise<{
  ratingAvg: number;
  dealsCount: number;
}> {
  try {
    const rows = await prisma.$queryRaw<UserStatsRow[]>`
      SELECT user_id, deals_sold, deals_bought, rating_avg
      FROM "user_stats"
      WHERE user_id = ${userId}
      LIMIT 1
    `;
    const r = rows[0];
    if (!r) return { ratingAvg: 0, dealsCount: 0 };
    const dealsCount = Number(r.deals_sold ?? 0) + Number(r.deals_bought ?? 0);
    const ratingAvg = Number(r.rating_avg ?? 0);
    return { ratingAvg, dealsCount };
  } catch (err) {
    const meta = (err as { meta?: { code?: string } } | null)?.meta;
    if (meta?.code === '55000') return { ratingAvg: 0, dealsCount: 0 };
    throw err;
  }
}
