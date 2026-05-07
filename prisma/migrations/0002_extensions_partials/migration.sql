-- ============================================================
-- xengap.vn — partial unique indexes, triggers, MV, partitions
-- ============================================================
-- Items Prisma DSL cannot express directly:
--   * partial unique indexes (WHERE ...)
--   * partial filtered indexes for hot-paths
--   * BEFORE UPDATE triggers to maintain updated_at
--   * AFTER INSERT/UPDATE/DELETE on offers → maintain
--     listings.offer_count (denormalized).
--   * MATERIALIZED VIEW user_stats refreshed by a cron job.
--   * RANGE partitions for analytics_events + helper to
--     create future partitions on demand.
-- ============================================================

-- ------------------------------------------------------------
-- Partial unique indexes
-- ------------------------------------------------------------

-- 1 PENDING kyc request per user
CREATE UNIQUE INDEX "uniq_kyc_pending_per_user"
  ON "kyc_requests" ("user_id")
  WHERE "status" = 'PENDING';

-- VIN unique while listing is "open" (not REJECTED/SOLD/HIDDEN).
-- INSPECTION_REJECTED is not the same as REJECTED status here, but the
-- spec talks about "REJECTED" status which the schema models via
-- INSPECTION_REJECTED. Keep both treated as "closed" for the unique check.
CREATE UNIQUE INDEX "uniq_listings_vin_open"
  ON "listings" ("vin")
  WHERE "status" NOT IN ('INSPECTION_REJECTED','SOLD','HIDDEN');

-- One PENDING offer per (buyer, listing)
CREATE UNIQUE INDEX "uniq_offers_pending_per_buyer_listing"
  ON "offers" ("buyer_id","listing_id")
  WHERE "status" = 'PENDING';

-- One in-flight deposit per (buyer, listing)
CREATE UNIQUE INDEX "uniq_deposit_active"
  ON "deposits" ("buyer_id","listing_id")
  WHERE "status" IN ('PENDING_PAYMENT','HELD');

-- ------------------------------------------------------------
-- Partial filtered indexes (hot paths)
-- ------------------------------------------------------------

CREATE INDEX "idx_notifications_user_unread"
  ON "notifications" ("user_id","created_at" DESC)
  WHERE "read_at" IS NULL;

CREATE INDEX "idx_outbox_unpublished"
  ON "outbox" ("created_at")
  WHERE "published_at" IS NULL;

-- ------------------------------------------------------------
-- updated_at triggers
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION set_updated_at_now() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER users_updated_at_trg
  BEFORE UPDATE ON "users"
  FOR EACH ROW EXECUTE FUNCTION set_updated_at_now();

CREATE TRIGGER listings_updated_at_trg
  BEFORE UPDATE ON "listings"
  FOR EACH ROW EXECUTE FUNCTION set_updated_at_now();

CREATE TRIGGER blog_posts_updated_at_trg
  BEFORE UPDATE ON "blog_posts"
  FOR EACH ROW EXECUTE FUNCTION set_updated_at_now();

-- ------------------------------------------------------------
-- listings.offer_count denormalization
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION listings_offer_count_recalc(p_listing_id VARCHAR)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "listings" l
  SET "offer_count" = COALESCE((
    SELECT COUNT(*)::INT FROM "offers"
    WHERE "listing_id" = p_listing_id AND "status" = 'PENDING'
  ),0)
  WHERE l."id" = p_listing_id;
END;
$$;

CREATE OR REPLACE FUNCTION listings_offer_count_trg() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM listings_offer_count_recalc(NEW.listing_id);
  ELSIF TG_OP = 'UPDATE' THEN
    PERFORM listings_offer_count_recalc(NEW.listing_id);
    IF OLD.listing_id <> NEW.listing_id THEN
      PERFORM listings_offer_count_recalc(OLD.listing_id);
    END IF;
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM listings_offer_count_recalc(OLD.listing_id);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER offers_listings_offer_count_trg
  AFTER INSERT OR UPDATE OF "status","listing_id" OR DELETE ON "offers"
  FOR EACH ROW EXECUTE FUNCTION listings_offer_count_trg();

-- ------------------------------------------------------------
-- Materialized view: user_stats
-- ------------------------------------------------------------
-- rating column will be added later; placeholder = 0.
-- REFRESH MATERIALIZED VIEW CONCURRENTLY requires a unique index.

CREATE MATERIALIZED VIEW "user_stats" AS
SELECT
  u."id" AS user_id,
  COALESCE(SUM(CASE WHEN t."status" = 'PAID_OUT' AND t."seller_id" = u."id" THEN 1 ELSE 0 END), 0)::INT AS deals_sold,
  COALESCE(SUM(CASE WHEN t."status" = 'PAID_OUT' AND t."buyer_id"  = u."id" THEN 1 ELSE 0 END), 0)::INT AS deals_bought,
  0::NUMERIC(3,2) AS rating_avg
FROM "users" u
LEFT JOIN "transactions" t
       ON t."seller_id" = u."id" OR t."buyer_id" = u."id"
GROUP BY u."id"
WITH NO DATA;

CREATE UNIQUE INDEX "user_stats_user_id_key" ON "user_stats" ("user_id");

-- ------------------------------------------------------------
-- analytics_events partition helper + initial partitions
-- ------------------------------------------------------------
-- ensure_analytics_events_partition(month_start DATE)
--   creates the partition that covers month_start..month_start+1 month
--   if it does not already exist. Idempotent. Cron will call it.

CREATE OR REPLACE FUNCTION ensure_analytics_events_partition(p_month_start DATE)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_start DATE := date_trunc('month', p_month_start)::date;
  v_end   DATE := (v_start + INTERVAL '1 month')::date;
  v_name  TEXT := 'analytics_events_' || to_char(v_start, 'YYYY_MM');
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relname = v_name AND n.nspname = current_schema()
  ) THEN
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF "analytics_events" FOR VALUES FROM (%L) TO (%L)',
      v_name, v_start, v_end
    );
  END IF;
END;
$$;

-- Bootstrap: partitions for current month and the next two months
SELECT ensure_analytics_events_partition(CURRENT_DATE);
SELECT ensure_analytics_events_partition((CURRENT_DATE + INTERVAL '1 month')::date);
SELECT ensure_analytics_events_partition((CURRENT_DATE + INTERVAL '2 month')::date);

-- ------------------------------------------------------------
-- Listings sequence — supplies the NNNN portion of XN-YYYY-NNNN.
-- Reset to 1 each new calendar year by a cron job (phase 15).
-- ------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS listings_seq START 1;
