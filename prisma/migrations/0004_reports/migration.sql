-- =====================================================================
-- Phase 14 — Admin Reports & Analytics Events partition helper
-- ---------------------------------------------------------------------
-- The base partition helper `ensure_analytics_events_partition(date)`
-- already exists from migration 0002. Phase 14 wires the analytics
-- ingestion endpoint and admin reports queries; we expose a stable
-- short alias `ensure_partition(date)` so cron jobs (phase 15) and the
-- /api/events ingestion path have a single, well-known entry point.
-- The wrapper is idempotent and side-effect free when the partition
-- already exists.
-- =====================================================================

CREATE OR REPLACE FUNCTION ensure_partition(p_date DATE)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ensure_analytics_events_partition(p_date);
END;
$$;

-- Make sure we have a partition covering "now" before any INSERT. The
-- bootstrap in 0002 only ran at deploy time; if migration 0004 happens
-- to run in a new month, this guarantees an open partition exists.
SELECT ensure_partition(CURRENT_DATE);
SELECT ensure_partition((CURRENT_DATE + INTERVAL '1 month')::date);
