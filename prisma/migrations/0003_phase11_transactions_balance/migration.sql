-- ============================================================
-- Phase 11 — transactions: balance payment fields
-- ============================================================
-- Adds idempotency key + gateway reference for the buyer balance payment
-- (escrow leg of the deal). The deposit module already uses the same
-- pattern; transactions need their own (key, ref) pair so the unified
-- webhook dispatcher can route balance events to this row.

ALTER TABLE "transactions"
  ADD COLUMN "balance_idempotency_key" UUID,
  ADD COLUMN "balance_txn_ref" TEXT;

CREATE UNIQUE INDEX "transactions_balance_idempotency_key_key"
  ON "transactions" ("balance_idempotency_key");

CREATE UNIQUE INDEX "transactions_balance_txn_ref_key"
  ON "transactions" ("balance_txn_ref");
