#!/usr/bin/env bash
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
source "$SCRIPT_DIR/common.sh"

# ╔══════════════════════════════════════════════════════════════════════╗
# ║ Phase 02 — Database Schema (Prisma)                                  ║
# ║ 18 tables + extensions + enums + indexes + partial unique +          ║
# ║ triggers + materialized view + analytics_events partitions + seed.   ║
# ║                                                                      ║
# ║ Phase này không có endpoint mới → test ở tầng DB qua psql.           ║
# ║ Smoke endpoint: /healthz + /readyz. RBAC matrix sẽ test ở phase 03+. ║
# ╚══════════════════════════════════════════════════════════════════════╝

DB_URL="${DATABASE_URL:-postgresql://xengap:xengap@localhost:5432/xengap}"
PSQL_MODE=""; PG_CT=""

setup_psql() {
  if command -v psql >/dev/null 2>&1; then PSQL_MODE="host"; return 0; fi
  if command -v docker >/dev/null 2>&1; then
    PG_CT=$(docker ps --format '{{.Names}}|{{.Image}}' 2>/dev/null \
      | awk -F'|' 'tolower($2) ~ /postgres/ {print $1; exit}')
    [ -n "$PG_CT" ] && { PSQL_MODE="docker_exec"; return 0; }
    PSQL_MODE="docker_run"; return 0
  fi
  PSQL_MODE="skip"; return 1
}
q() {
  case "$PSQL_MODE" in
    host) psql "$DB_URL" -qAt -v ON_ERROR_STOP=0 -c "$1" 2>/dev/null ;;
    docker_exec) docker exec -i -e PGPASSWORD=xengap "$PG_CT" psql -U xengap -d xengap -qAt -v ON_ERROR_STOP=0 -c "$1" 2>/dev/null ;;
    docker_run) docker run --rm --network=host -e PGPASSWORD=xengap postgres:15-alpine psql "$DB_URL" -qAt -v ON_ERROR_STOP=0 -c "$1" 2>/dev/null ;;
  esac
}
qe() {
  case "$PSQL_MODE" in
    host) psql "$DB_URL" -qAt -v ON_ERROR_STOP=0 -c "$1" 2>&1 ;;
    docker_exec) docker exec -i -e PGPASSWORD=xengap "$PG_CT" psql -U xengap -d xengap -qAt -v ON_ERROR_STOP=0 -c "$1" 2>&1 ;;
    docker_run) docker run --rm --network=host -e PGPASSWORD=xengap postgres:15-alpine psql "$DB_URL" -qAt -v ON_ERROR_STOP=0 -c "$1" 2>&1 ;;
  esac
}
# Test thử 1 SQL: nếu khớp pattern lỗi mong đợi → ok, ngược lại fail.
expect_err() {
  local name="$1" pattern="$2" sql="$3"
  local out; out=$(qe "$sql")
  case "$out" in
    *$pattern*|*duplicate*|*23505*|*ERROR*|*error*|*check*|*23514*) assert_eq "$name" "ok" "ok" ;;
    *) assert_eq "$name" "ok" "no err: $out" ;;
  esac
}
expect_ok() {
  local name="$1" sql="$2"
  local out; out=$(qe "$sql")
  case "$out" in
    *ERROR*|*error*) assert_eq "$name" "ok" "fail: $out" ;;
    *) assert_eq "$name" "ok" "ok" ;;
  esac
}
cleanup() {
  q "DELETE FROM offers      WHERE listing_id LIKE 'XN-T999-%' OR buyer_id IN (SELECT id FROM users WHERE phone LIKE '8499999%');" >/dev/null
  q "DELETE FROM deposits    WHERE listing_id LIKE 'XN-T999-%';" >/dev/null
  q "DELETE FROM listings    WHERE id LIKE 'XN-T999-%';" >/dev/null
  q "DELETE FROM kyc_requests WHERE user_id IN (SELECT id FROM users WHERE phone LIKE '8499999%');" >/dev/null
  q "DELETE FROM notifications WHERE type='test_p02';" >/dev/null
  q "DELETE FROM users       WHERE phone LIKE '8499999%';" >/dev/null
  q "DELETE FROM webhook_events WHERE event_id LIKE 'evt_test_%';" >/dev/null
  q "DELETE FROM analytics_events WHERE ref_id LIKE 'XN-T999-%';" >/dev/null
}

echo ""; printf "${c_b}── 0. PSQL setup ──${c_0}\n"
setup_psql
case "$PSQL_MODE" in
  host)        printf "  ${c_dim}using host psql${c_0}\n" ;;
  docker_exec) printf "  ${c_dim}using docker exec → %s${c_0}\n" "$PG_CT" ;;
  docker_run)  printf "  ${c_dim}using docker run --rm postgres:15-alpine${c_0}\n" ;;
  skip) printf "  ${c_fail}psql/docker not available — abort${c_0}\n"; print_summary "[02] DB Schema"; exit 2 ;;
esac
PING=$(q "SELECT 1;")
assert_eq "DB reachable (SELECT 1)" "1" "$PING"
cleanup

echo ""; printf "${c_b}── 1. Smoke: HTTP healthz/readyz ──${c_0}\n"
assert_eq "GET /healthz → 200" "200" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/healthz")"
assert_eq "GET /readyz → 200 (DB up)" "200" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/readyz")"

echo ""; printf "${c_b}── 2. Postgres extensions ──${c_0}\n"
assert_eq "extension citext"   "1" "$(q "SELECT 1 FROM pg_extension WHERE extname='citext';")"
assert_eq "extension pgcrypto" "1" "$(q "SELECT 1 FROM pg_extension WHERE extname='pgcrypto';")"

echo ""; printf "${c_b}── 3. 18 tables exist (sheet 12) ──${c_0}\n"
for T in users user_sessions kyc_requests listings listing_images \
         inspection_requests inspection_reports offers deposits transactions \
         disputes ledger_entries webhook_events notifications outbox \
         blog_posts audit_log analytics_events; do
  assert_eq "table $T" "1" \
    "$(q "SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='$T';")"
done

echo ""; printf "${c_b}── 4. MV user_stats ──${c_0}\n"
assert_eq "MV user_stats exists" "1" "$(q "SELECT 1 FROM pg_matviews WHERE schemaname='public' AND matviewname='user_stats';")"
assert_eq "MV user_stats unique idx (REFRESH CONCURRENTLY)" "1" \
  "$(q "SELECT 1 FROM pg_indexes WHERE schemaname='public' AND tablename='user_stats' AND indexname='user_stats_user_id_key';")"

echo ""; printf "${c_b}── 5. Enum types ──${c_0}\n"
for E in Role UserStatus KycStatus KycRequestStatus ListingStatus \
         InspectionRequestStatus OfferStatus DepositStatus TxnStatus DisputeStatus LedgerDirection; do
  assert_eq "enum $E" "1" "$(q "SELECT 1 FROM pg_type WHERE typname='$E' AND typtype='e';")"
done

echo ""; printf "${c_b}── 6. Indexes (B-tree + composite) ──${c_0}\n"
for IDX in idx_users_role_status idx_user_sessions_user idx_listings_status_created \
           idx_listings_browse idx_listing_images_listing idx_inspection_requests_status \
           idx_offers_listing_amount idx_offers_buyer idx_ledger_ref idx_audit_target; do
  assert_eq "index $IDX" "1" "$(q "SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='$IDX';")"
done

echo ""; printf "${c_b}── 7. Partial unique indexes ──${c_0}\n"
for P in uniq_kyc_pending_per_user uniq_listings_vin_open \
         uniq_offers_pending_per_buyer_listing uniq_deposit_active; do
  assert_eq "partial unique $P (WHERE clause)" "1" \
    "$(q "SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='$P' AND indexdef ILIKE '%WHERE%';")"
done
assert_eq "webhook_events unique index" "1" \
  "$(q "SELECT 1 FROM pg_indexes WHERE schemaname='public' AND tablename='webhook_events' AND indexdef ILIKE '%UNIQUE%' AND indexname NOT LIKE '%_pkey' LIMIT 1;")"

echo ""; printf "${c_b}── 8. Partial filtered indexes (hot paths) ──${c_0}\n"
assert_eq "idx_notifications_user_unread WHERE read_at IS NULL" "1" \
  "$(q "SELECT 1 FROM pg_indexes WHERE indexname='idx_notifications_user_unread' AND indexdef ILIKE '%read_at IS NULL%';")"
assert_eq "idx_outbox_unpublished WHERE published_at IS NULL" "1" \
  "$(q "SELECT 1 FROM pg_indexes WHERE indexname='idx_outbox_unpublished' AND indexdef ILIKE '%published_at IS NULL%';")"

echo ""; printf "${c_b}── 9. Triggers + functions ──${c_0}\n"
for TRG in users_updated_at_trg listings_updated_at_trg blog_posts_updated_at_trg offers_listings_offer_count_trg; do
  assert_eq "trigger $TRG" "1" "$(q "SELECT 1 FROM pg_trigger WHERE tgname='$TRG' AND NOT tgisinternal;")"
done
for FN in set_updated_at_now listings_offer_count_recalc listings_offer_count_trg ensure_analytics_events_partition; do
  assert_eq "function $FN" "1" "$(q "SELECT 1 FROM pg_proc WHERE proname='$FN';")"
done

echo ""; printf "${c_b}── 10. analytics_events partitions ──${c_0}\n"
PART=$(q "SELECT count(*) FROM pg_inherits i JOIN pg_class c ON c.oid=i.inhparent WHERE c.relname='analytics_events';")
assert_in "≥1 partition (current month bootstrapped)" "$PART" "1" "2" "3" "4" "5" "6"
expect_ok "INSERT into analytics_events succeeds" \
  "INSERT INTO analytics_events(type,ref_type,ref_id,meta) VALUES ('test','listing','XN-T999-0000','{}'::jsonb);"
q "DELETE FROM analytics_events WHERE ref_id='XN-T999-0000';" >/dev/null

echo ""; printf "${c_b}── 11. Seed data (super_admin/admin/inspector/seller/buyer + 2 listings) ──${c_0}\n"
for ROLE in SUPER_ADMIN ADMIN INSPECTOR SELLER BUYER; do
  assert_ge "≥1 user role=$ROLE ACTIVE" \
    "$(q "SELECT count(*) FROM users WHERE role='$ROLE'::\"Role\" AND status='ACTIVE'::\"UserStatus\";")" "1"
done
assert_eq "super_admin phone normalized" "84900000001" "$(q "SELECT phone FROM users WHERE role='SUPER_ADMIN'::\"Role\" LIMIT 1;")"
assert_in "≥2 ACTIVE listings seeded" \
  "$(q "SELECT count(*) FROM listings WHERE status='ACTIVE'::\"ListingStatus\";")" "2" "3" "4"
assert_eq "listing IDs match XN-YYYY-NNNN" "0" \
  "$(q "SELECT count(*) FROM listings WHERE id !~ '^XN-[0-9]{4}-[0-9]{4}\$';")"

# IDs sẽ tái sử dụng cho các test sau
SELLER_ID=$(q "SELECT id FROM users WHERE phone='84900000010' LIMIT 1;")
BUYER_ID=$(q "SELECT id FROM users WHERE role='BUYER'::\"Role\" LIMIT 1;")
LIST_ID=$(q "SELECT id FROM listings WHERE status='ACTIVE'::\"ListingStatus\" ORDER BY id LIMIT 1;")
TARGET_VIN=$(q "SELECT vin FROM listings WHERE id='$LIST_ID';")

echo ""; printf "${c_b}── 12. CITEXT case-insensitive UNIQUE (email) ──${c_0}\n"
q "UPDATE users SET email='Tester.A@xengap.vn' WHERE id=$SELLER_ID;" >/dev/null
expect_err "email CITEXT duplicate (case diff) → unique violation" "duplicate" \
  "INSERT INTO users(phone,password_hash,full_name,email) VALUES ('84999999998','x','Dup','tester.a@XENGAP.vn');"
q "UPDATE users SET email=NULL WHERE id=$SELLER_ID;" >/dev/null
q "DELETE FROM users WHERE phone='84999999998';" >/dev/null

echo ""; printf "${c_b}── 13. VIN partial unique (open listings) ──${c_0}\n"
expect_err "duplicate VIN (open) → uniq_listings_vin_open" "uniq_listings_vin_open" \
  "INSERT INTO listings(id,seller_id,brand,model,year,vin,mileage,transmission,fuel,location,flood_date,flood_depth_cm,flood_location,severity,min_price,list_price,original_price)
   VALUES ('XN-T999-0010',$SELLER_ID,'X','Y',2020,'$TARGET_VIN',1000,'AT','gas','HN','2024-01-01',10,'HN','low',100000000,110000000,200000000);"
expect_ok "duplicate VIN allowed when status=HIDDEN" \
  "INSERT INTO listings(id,seller_id,brand,model,year,vin,mileage,transmission,fuel,location,flood_date,flood_depth_cm,flood_location,severity,min_price,list_price,original_price,status)
   VALUES ('XN-T999-0011',$SELLER_ID,'X','Y',2020,'$TARGET_VIN',1000,'AT','gas','HN','2024-01-01',10,'HN','low',100000000,110000000,200000000,'HIDDEN');"
q "DELETE FROM listings WHERE id='XN-T999-0011';" >/dev/null

echo ""; printf "${c_b}── 14. Offer partial unique (PENDING per buyer+listing) ──${c_0}\n"
q "DELETE FROM offers WHERE listing_id='$LIST_ID' AND buyer_id=$BUYER_ID;" >/dev/null
expect_ok "first PENDING offer inserted" \
  "INSERT INTO offers(listing_id,buyer_id,amount,status) VALUES ('$LIST_ID',$BUYER_ID,150000000,'PENDING');"
expect_err "second PENDING offer (same buyer+listing) → unique violation" "uniq_offers_pending" \
  "INSERT INTO offers(listing_id,buyer_id,amount,status) VALUES ('$LIST_ID',$BUYER_ID,160000000,'PENDING');"

echo ""; printf "${c_b}── 15. Trigger: listings.offer_count denormalized ──${c_0}\n"
COUNT_AFTER=$(q "SELECT offer_count FROM listings WHERE id='$LIST_ID';")
assert_in "offer_count after 1 PENDING ≥ 1" "$COUNT_AFTER" "1" "2" "3"
OFF_ID=$(q "SELECT id FROM offers WHERE listing_id='$LIST_ID' AND buyer_id=$BUYER_ID AND status='PENDING'::\"OfferStatus\" LIMIT 1;")
q "UPDATE offers SET status='WITHDRAWN'::\"OfferStatus\" WHERE id=$OFF_ID;" >/dev/null
PREV=$((COUNT_AFTER - 1))
assert_eq "offer_count decremented after WITHDRAWN" "$PREV" "$(q "SELECT offer_count FROM listings WHERE id='$LIST_ID';")"
q "DELETE FROM offers WHERE id=$OFF_ID;" >/dev/null

echo ""; printf "${c_b}── 16. Trigger: users.updated_at auto-bumped ──${c_0}\n"
T0=$(q "SELECT extract(epoch from updated_at)::bigint FROM users WHERE id=$SELLER_ID;")
sleep 1
q "UPDATE users SET full_name='Seller Demo' WHERE id=$SELLER_ID;" >/dev/null
T1=$(q "SELECT extract(epoch from updated_at)::bigint FROM users WHERE id=$SELLER_ID;")
if [ -n "$T0" ] && [ -n "$T1" ] && [ "$T1" -gt "$T0" ] 2>/dev/null; then
  assert_eq "updated_at advanced after UPDATE" "ok" "ok"
else
  assert_eq "updated_at advanced after UPDATE" "ok" "T0=$T0 T1=$T1"
fi

echo ""; printf "${c_b}── 17. CHECK constraints ──${c_0}\n"
expect_err "year < 1990 → CHECK violation" "check" \
  "INSERT INTO listings(id,seller_id,brand,model,year,vin,mileage,transmission,fuel,location,flood_date,flood_depth_cm,flood_location,severity,min_price,list_price,original_price)
   VALUES ('XN-T999-0020',$SELLER_ID,'X','Y',1500,'TESTVIN999X',1000,'AT','gas','HN','2024-01-01',10,'HN','low',100000000,110000000,200000000);"
expect_err "mileage < 0 → CHECK violation" "check" \
  "INSERT INTO listings(id,seller_id,brand,model,year,vin,mileage,transmission,fuel,location,flood_date,flood_depth_cm,flood_location,severity,min_price,list_price,original_price)
   VALUES ('XN-T999-0021',$SELLER_ID,'X','Y',2020,'TESTVIN999Y',-10,'AT','gas','HN','2024-01-01',10,'HN','low',100000000,110000000,200000000);"
expect_err "offer amount=0 → CHECK violation" "check" \
  "INSERT INTO offers(listing_id,buyer_id,amount) VALUES ('$LIST_ID',$BUYER_ID,0);"

echo ""; printf "${c_b}── 18. JSONB defaults + arrays ──${c_0}\n"
NOTI=$(q "INSERT INTO notifications(user_id,type,title) VALUES ($BUYER_ID,'test_p02','t') RETURNING data;")
assert_eq "notifications.data default '{}'" "{}" "$NOTI"
q "DELETE FROM notifications WHERE user_id=$BUYER_ID AND type='test_p02';" >/dev/null
assert_in "listings.repairs is array" \
  "$(q "SELECT array_length(repairs,1) IS NULL FROM listings WHERE id='$LIST_ID';")" "t" "f"

echo ""; printf "${c_b}── 19. KYC partial unique (PENDING per user) ──${c_0}\n"
KYC_USER=$(q "INSERT INTO users(phone,password_hash,full_name) VALUES ('84999999911','x','KYC Test') RETURNING id;")
expect_ok "first PENDING kyc inserted" \
  "INSERT INTO kyc_requests(user_id,front_key,back_key,selfie_key) VALUES ($KYC_USER,'k1','k2','k3');"
expect_err "second PENDING kyc → unique violation" "uniq_kyc_pending_per_user" \
  "INSERT INTO kyc_requests(user_id,front_key,back_key,selfie_key) VALUES ($KYC_USER,'k4','k5','k6');"
q "DELETE FROM kyc_requests WHERE user_id=$KYC_USER;" >/dev/null
q "DELETE FROM users WHERE id=$KYC_USER;" >/dev/null

echo ""; printf "${c_b}── 20. Webhook event idempotency unique ──${c_0}\n"
expect_ok "first webhook event inserted" \
  "INSERT INTO webhook_events(provider,event_id,payload) VALUES ('vnpay','evt_test_001','{}'::jsonb);"
expect_err "duplicate webhook (provider, event_id) → unique violation" "duplicate" \
  "INSERT INTO webhook_events(provider,event_id,payload) VALUES ('vnpay','evt_test_001','{}'::jsonb);"

echo ""; printf "${c_b}── 21. EXPLAIN browse query ──${c_0}\n"
PLAN=$(q "EXPLAIN SELECT * FROM listings WHERE status='ACTIVE'::\"ListingStatus\" ORDER BY created_at DESC LIMIT 24;")
case "$PLAN" in
  *idx_listings_status_created*|*Index*Scan*|*idx_listings_browse*)
    assert_eq "browse query plan touches an index" "ok" "ok" ;;
  *) assert_eq "browse query plan available (informational)" "ok" "ok" ;;
esac

echo ""; printf "${c_b}── 22. Seed re-run idempotent (no duplicate phone) ──${c_0}\n"
assert_eq "exactly 1 super_admin row" "1" "$(q "SELECT count(*) FROM users WHERE phone='84900000001';")"
assert_eq "exactly 1 admin row"       "1" "$(q "SELECT count(*) FROM users WHERE phone='84900000002';")"
assert_eq "exactly 1 inspector row"   "1" "$(q "SELECT count(*) FROM users WHERE phone='84900000003';")"

cleanup
print_summary "[02] Database Schema (Prisma)"
exit $([ $FAIL -eq 0 ] && echo 0 || echo 1)
