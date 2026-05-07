-- ============================================================
-- xengap.vn — initial schema (18 tables)
-- ============================================================

-- Required extensions ----------------------------------------
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Enums -------------------------------------------------------
CREATE TYPE "Role" AS ENUM ('BUYER','SELLER','INSPECTOR','ADMIN','SUPER_ADMIN');
CREATE TYPE "UserStatus" AS ENUM ('PENDING_OTP','ACTIVE','BLOCKED');
CREATE TYPE "KycStatus" AS ENUM ('NONE','PENDING','APPROVED','REJECTED');
CREATE TYPE "KycRequestStatus" AS ENUM ('PENDING','APPROVED','REJECTED');
CREATE TYPE "ListingStatus" AS ENUM (
  'DRAFT_SUBMITTED','INSPECTION_PENDING','INSPECTION_REJECTED',
  'ACTIVE','HAS_BUYERS','CLOSING','SOLD','HIDDEN'
);
CREATE TYPE "InspectionRequestStatus" AS ENUM ('PENDING','ASSIGNED','DONE','CANCELED');
CREATE TYPE "OfferStatus" AS ENUM ('PENDING','ACCEPTED','REJECTED','WITHDRAWN');
CREATE TYPE "DepositStatus" AS ENUM (
  'PENDING_PAYMENT','HELD','APPLIED','REFUNDING','REFUNDED','FORFEITED'
);
CREATE TYPE "TxnStatus" AS ENUM (
  'PENDING_BALANCE','BALANCE_HELD','RECEIPT_CONFIRMED','PAID_OUT','DISPUTED','CANCELED'
);
CREATE TYPE "DisputeStatus" AS ENUM ('OPEN','RESOLVED','CANCELED');
CREATE TYPE "LedgerDirection" AS ENUM ('D','C');

-- ------------------------------------------------------------
-- 1) users
-- ------------------------------------------------------------
CREATE TABLE "users" (
  "id"            BIGSERIAL PRIMARY KEY,
  "phone"         CITEXT NOT NULL,
  "email"         CITEXT,
  "password_hash" TEXT NOT NULL,
  "full_name"     VARCHAR(80) NOT NULL,
  "avatar_url"    TEXT,
  "role"          "Role" NOT NULL DEFAULT 'BUYER',
  "status"        "UserStatus" NOT NULL DEFAULT 'PENDING_OTP',
  "kyc_status"    "KycStatus" NOT NULL DEFAULT 'NONE',
  "token_version" INTEGER NOT NULL DEFAULT 0,
  "created_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX "users_phone_key" ON "users" ("phone");
CREATE UNIQUE INDEX "users_email_key" ON "users" ("email");
CREATE INDEX "idx_users_role_status" ON "users" ("role","status");

-- ------------------------------------------------------------
-- 2) user_sessions
-- ------------------------------------------------------------
CREATE TABLE "user_sessions" (
  "id"         BIGSERIAL PRIMARY KEY,
  "user_id"    BIGINT NOT NULL,
  "jti"        UUID NOT NULL,
  "device_id"  TEXT,
  "ip"         INET,
  "user_agent" TEXT,
  "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "ended_at"   TIMESTAMPTZ(6)
);
CREATE UNIQUE INDEX "user_sessions_jti_key" ON "user_sessions" ("jti");
CREATE INDEX "idx_user_sessions_user" ON "user_sessions" ("user_id","started_at" DESC);
ALTER TABLE "user_sessions"
  ADD CONSTRAINT "user_sessions_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ------------------------------------------------------------
-- 3) kyc_requests
-- ------------------------------------------------------------
CREATE TABLE "kyc_requests" (
  "id"          BIGSERIAL PRIMARY KEY,
  "user_id"     BIGINT NOT NULL,
  "front_key"   TEXT NOT NULL,
  "back_key"    TEXT NOT NULL,
  "selfie_key"  TEXT NOT NULL,
  "status"      "KycRequestStatus" NOT NULL DEFAULT 'PENDING',
  "reviewer_id" BIGINT,
  "reason"      TEXT,
  "created_at"  TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "decided_at"  TIMESTAMPTZ(6)
);
ALTER TABLE "kyc_requests"
  ADD CONSTRAINT "kyc_requests_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "kyc_requests"
  ADD CONSTRAINT "kyc_requests_reviewer_id_fkey"
  FOREIGN KEY ("reviewer_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ------------------------------------------------------------
-- 4) listings
-- ------------------------------------------------------------
CREATE TABLE "listings" (
  "id"               VARCHAR(20) PRIMARY KEY,
  "seller_id"        BIGINT NOT NULL,
  "brand"            VARCHAR(40) NOT NULL,
  "model"            VARCHAR(40) NOT NULL,
  "year"             SMALLINT NOT NULL,
  "vin"              VARCHAR(20) NOT NULL,
  "mileage"          INTEGER NOT NULL,
  "transmission"     VARCHAR(8) NOT NULL,
  "fuel"             VARCHAR(16) NOT NULL,
  "location"         VARCHAR(80) NOT NULL,
  "flood_date"       DATE NOT NULL,
  "flood_depth_cm"   SMALLINT NOT NULL,
  "flood_location"   VARCHAR(120) NOT NULL,
  "severity"         VARCHAR(8) NOT NULL,
  "damage"           JSONB NOT NULL DEFAULT '{}',
  "repairs"          TEXT[] NOT NULL DEFAULT '{}',
  "inspection_score" SMALLINT,
  "warranty"         TEXT,
  "description"      TEXT,
  "min_price"        BIGINT NOT NULL,
  "list_price"       BIGINT NOT NULL,
  "original_price"   BIGINT NOT NULL,
  "offer_count"      INTEGER NOT NULL DEFAULT 0,
  "views"            INTEGER NOT NULL DEFAULT 0,
  "status"           "ListingStatus" NOT NULL DEFAULT 'DRAFT_SUBMITTED',
  "version"          INTEGER NOT NULL DEFAULT 0,
  "published_at"     TIMESTAMPTZ(6),
  "sold_at"          TIMESTAMPTZ(6),
  "created_at"       TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"       TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "listings_year_check"            CHECK ("year" BETWEEN 1990 AND 2100),
  CONSTRAINT "listings_mileage_check"         CHECK ("mileage" >= 0),
  CONSTRAINT "listings_min_price_check"       CHECK ("min_price" > 0),
  CONSTRAINT "listings_list_price_check"      CHECK ("list_price" >= "min_price"),
  CONSTRAINT "listings_severity_check"        CHECK ("severity" IN ('low','medium','high'))
);
CREATE INDEX "idx_listings_status_created" ON "listings" ("status","created_at" DESC);
CREATE INDEX "idx_listings_browse" ON "listings" ("status","location","severity","list_price");
ALTER TABLE "listings"
  ADD CONSTRAINT "listings_seller_id_fkey"
  FOREIGN KEY ("seller_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ------------------------------------------------------------
-- 5) listing_images
-- ------------------------------------------------------------
CREATE TABLE "listing_images" (
  "id"         BIGSERIAL PRIMARY KEY,
  "listing_id" VARCHAR(20) NOT NULL,
  "s3_key"     TEXT NOT NULL,
  "position"   SMALLINT NOT NULL DEFAULT 0
);
CREATE INDEX "idx_listing_images_listing" ON "listing_images" ("listing_id","position");
ALTER TABLE "listing_images"
  ADD CONSTRAINT "listing_images_listing_id_fkey"
  FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ------------------------------------------------------------
-- 6) inspection_requests
-- ------------------------------------------------------------
CREATE TABLE "inspection_requests" (
  "id"           BIGSERIAL PRIMARY KEY,
  "listing_id"   VARCHAR(20) NOT NULL,
  "inspector_id" BIGINT,
  "status"       "InspectionRequestStatus" NOT NULL DEFAULT 'PENDING',
  "scheduled_at" TIMESTAMPTZ(6),
  "created_at"   TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX "idx_inspection_requests_status" ON "inspection_requests" ("status","created_at");
ALTER TABLE "inspection_requests"
  ADD CONSTRAINT "inspection_requests_listing_id_fkey"
  FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "inspection_requests"
  ADD CONSTRAINT "inspection_requests_inspector_id_fkey"
  FOREIGN KEY ("inspector_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ------------------------------------------------------------
-- 7) inspection_reports
-- ------------------------------------------------------------
CREATE TABLE "inspection_reports" (
  "id"           BIGSERIAL PRIMARY KEY,
  "request_id"   BIGINT NOT NULL,
  "inspector_id" BIGINT NOT NULL,
  "score"        SMALLINT NOT NULL,
  "damage"       JSONB NOT NULL DEFAULT '{}',
  "repairs"      TEXT[] NOT NULL DEFAULT '{}',
  "approved"     BOOLEAN NOT NULL,
  "notes"        TEXT,
  "created_at"   TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "inspection_reports_score_check" CHECK ("score" BETWEEN 0 AND 100)
);
CREATE UNIQUE INDEX "inspection_reports_request_id_key" ON "inspection_reports" ("request_id");
ALTER TABLE "inspection_reports"
  ADD CONSTRAINT "inspection_reports_request_id_fkey"
  FOREIGN KEY ("request_id") REFERENCES "inspection_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "inspection_reports"
  ADD CONSTRAINT "inspection_reports_inspector_id_fkey"
  FOREIGN KEY ("inspector_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ------------------------------------------------------------
-- 8) offers
-- ------------------------------------------------------------
CREATE TABLE "offers" (
  "id"         BIGSERIAL PRIMARY KEY,
  "listing_id" VARCHAR(20) NOT NULL,
  "buyer_id"   BIGINT NOT NULL,
  "amount"     BIGINT NOT NULL,
  "message"    VARCHAR(500),
  "status"     "OfferStatus" NOT NULL DEFAULT 'PENDING',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "decided_at" TIMESTAMPTZ(6),
  CONSTRAINT "offers_amount_check" CHECK ("amount" > 0)
);
CREATE INDEX "idx_offers_listing_amount" ON "offers" ("listing_id","amount" DESC);
CREATE INDEX "idx_offers_buyer" ON "offers" ("buyer_id","created_at" DESC);
ALTER TABLE "offers"
  ADD CONSTRAINT "offers_listing_id_fkey"
  FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "offers"
  ADD CONSTRAINT "offers_buyer_id_fkey"
  FOREIGN KEY ("buyer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ------------------------------------------------------------
-- 9) deposits
-- ------------------------------------------------------------
CREATE TABLE "deposits" (
  "id"              BIGSERIAL PRIMARY KEY,
  "buyer_id"        BIGINT NOT NULL,
  "listing_id"      VARCHAR(20) NOT NULL,
  "offer_id"        BIGINT,
  "amount"          BIGINT NOT NULL,
  "idempotency_key" UUID NOT NULL,
  "txn_ref"         TEXT,
  "status"          "DepositStatus" NOT NULL DEFAULT 'PENDING_PAYMENT',
  "view_by"         TIMESTAMPTZ(6),
  "created_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "held_at"         TIMESTAMPTZ(6),
  CONSTRAINT "deposits_amount_check" CHECK ("amount" > 0)
);
CREATE UNIQUE INDEX "deposits_idempotency_key_key" ON "deposits" ("idempotency_key");
CREATE UNIQUE INDEX "deposits_txn_ref_key" ON "deposits" ("txn_ref");
ALTER TABLE "deposits"
  ADD CONSTRAINT "deposits_buyer_id_fkey"
  FOREIGN KEY ("buyer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "deposits"
  ADD CONSTRAINT "deposits_listing_id_fkey"
  FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "deposits"
  ADD CONSTRAINT "deposits_offer_id_fkey"
  FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ------------------------------------------------------------
-- 10) transactions
-- ------------------------------------------------------------
CREATE TABLE "transactions" (
  "id"          BIGSERIAL PRIMARY KEY,
  "listing_id"  VARCHAR(20) NOT NULL,
  "buyer_id"    BIGINT NOT NULL,
  "seller_id"   BIGINT NOT NULL,
  "offer_id"    BIGINT NOT NULL,
  "deposit_id"  BIGINT,
  "final_price" BIGINT NOT NULL,
  "commission"  BIGINT NOT NULL,
  "status"      "TxnStatus" NOT NULL DEFAULT 'PENDING_BALANCE',
  "frozen"      BOOLEAN NOT NULL DEFAULT FALSE,
  "created_at"  TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "paid_out_at" TIMESTAMPTZ(6),
  CONSTRAINT "transactions_final_price_check" CHECK ("final_price" > 0)
);
CREATE UNIQUE INDEX "transactions_listing_id_key" ON "transactions" ("listing_id");
CREATE UNIQUE INDEX "transactions_offer_id_key" ON "transactions" ("offer_id");
CREATE UNIQUE INDEX "transactions_deposit_id_key" ON "transactions" ("deposit_id");
ALTER TABLE "transactions"
  ADD CONSTRAINT "transactions_listing_id_fkey"
  FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "transactions"
  ADD CONSTRAINT "transactions_buyer_id_fkey"
  FOREIGN KEY ("buyer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "transactions"
  ADD CONSTRAINT "transactions_seller_id_fkey"
  FOREIGN KEY ("seller_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "transactions"
  ADD CONSTRAINT "transactions_offer_id_fkey"
  FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "transactions"
  ADD CONSTRAINT "transactions_deposit_id_fkey"
  FOREIGN KEY ("deposit_id") REFERENCES "deposits"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ------------------------------------------------------------
-- 11) disputes
-- ------------------------------------------------------------
CREATE TABLE "disputes" (
  "id"             BIGSERIAL PRIMARY KEY,
  "transaction_id" BIGINT NOT NULL,
  "opener_id"      BIGINT NOT NULL,
  "reason"         TEXT NOT NULL,
  "evidence"       JSONB NOT NULL DEFAULT '[]',
  "status"         "DisputeStatus" NOT NULL DEFAULT 'OPEN',
  "resolution"     VARCHAR(20),
  "rationale"      TEXT,
  "created_at"     TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "resolved_at"    TIMESTAMPTZ(6)
);
ALTER TABLE "disputes"
  ADD CONSTRAINT "disputes_transaction_id_fkey"
  FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "disputes"
  ADD CONSTRAINT "disputes_opener_id_fkey"
  FOREIGN KEY ("opener_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ------------------------------------------------------------
-- 12) ledger_entries
-- ------------------------------------------------------------
CREATE TABLE "ledger_entries" (
  "id"         BIGSERIAL PRIMARY KEY,
  "account"    VARCHAR(40) NOT NULL,
  "ref_type"   VARCHAR(20) NOT NULL,
  "ref_id"     BIGINT NOT NULL,
  "amount"     BIGINT NOT NULL,
  "direction"  "LedgerDirection" NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX "idx_ledger_ref" ON "ledger_entries" ("ref_type","ref_id");

-- ------------------------------------------------------------
-- 13) webhook_events
-- ------------------------------------------------------------
CREATE TABLE "webhook_events" (
  "id"           BIGSERIAL PRIMARY KEY,
  "provider"     VARCHAR(20) NOT NULL,
  "event_id"     TEXT NOT NULL,
  "txn_ref"      TEXT,
  "payload"      JSONB NOT NULL,
  "processed_at" TIMESTAMPTZ(6),
  "created_at"   TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX "uniq_webhook_event" ON "webhook_events" ("provider","event_id");

-- ------------------------------------------------------------
-- 14) notifications
-- ------------------------------------------------------------
CREATE TABLE "notifications" (
  "id"         BIGSERIAL PRIMARY KEY,
  "user_id"    BIGINT NOT NULL,
  "type"       VARCHAR(40) NOT NULL,
  "title"      TEXT NOT NULL,
  "body"       TEXT,
  "data"       JSONB NOT NULL DEFAULT '{}',
  "read_at"    TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ------------------------------------------------------------
-- 15) outbox
-- ------------------------------------------------------------
CREATE TABLE "outbox" (
  "id"           BIGSERIAL PRIMARY KEY,
  "topic"        VARCHAR(60) NOT NULL,
  "payload"      JSONB NOT NULL,
  "published_at" TIMESTAMPTZ(6),
  "created_at"   TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);

-- ------------------------------------------------------------
-- 16) blog_posts
-- ------------------------------------------------------------
CREATE TABLE "blog_posts" (
  "id"           BIGSERIAL PRIMARY KEY,
  "slug"         VARCHAR(120) NOT NULL,
  "title"        VARCHAR(200) NOT NULL,
  "excerpt"      VARCHAR(500),
  "content"      TEXT NOT NULL,
  "category"     VARCHAR(40),
  "author_id"    BIGINT,
  "featured"     BOOLEAN NOT NULL DEFAULT FALSE,
  "read_time"    SMALLINT,
  "cover_key"    TEXT,
  "published_at" TIMESTAMPTZ(6),
  "created_at"   TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"   TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX "blog_posts_slug_key" ON "blog_posts" ("slug");
ALTER TABLE "blog_posts"
  ADD CONSTRAINT "blog_posts_author_id_fkey"
  FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ------------------------------------------------------------
-- 17) audit_log
-- ------------------------------------------------------------
CREATE TABLE "audit_log" (
  "id"          BIGSERIAL PRIMARY KEY,
  "actor_id"    BIGINT,
  "action"      VARCHAR(60) NOT NULL,
  "target_type" VARCHAR(40),
  "target_id"   TEXT,
  "before"      JSONB,
  "after"       JSONB,
  "ip"          INET,
  "user_agent"  TEXT,
  "created_at"  TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX "idx_audit_target" ON "audit_log" ("target_type","target_id");
ALTER TABLE "audit_log"
  ADD CONSTRAINT "audit_log_actor_id_fkey"
  FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ------------------------------------------------------------
-- 18) analytics_events  (partitioned by RANGE(created_at))
-- ------------------------------------------------------------
CREATE TABLE "analytics_events" (
  "id"         BIGSERIAL,
  "user_id"    BIGINT,
  "type"       VARCHAR(40) NOT NULL,
  "ref_type"   VARCHAR(40),
  "ref_id"     TEXT,
  "meta"       JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  PRIMARY KEY ("id","created_at")
) PARTITION BY RANGE ("created_at");

CREATE INDEX "idx_analytics_events_created_at" ON "analytics_events" ("created_at");
CREATE INDEX "idx_analytics_events_type"       ON "analytics_events" ("type","created_at");
