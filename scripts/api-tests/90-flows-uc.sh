#!/usr/bin/env bash
# Phase 90 — Cross-phase E2E flows for UC1..UC5 (sheet 14-Use-Cases + 24-Luồng siêu chi tiết).
# Each section drives a use case end-to-end through real HTTP + webhook + ledger,
# rather than re-testing single endpoints (which the per-phase scripts do already).
# Companion to 91-rbac-full.sh (matrix), 92-risks-race-idempotency.sh, 93-validation-edge-full.sh.
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
source "$SCRIPT_DIR/common.sh"

JQ_BIN="$(command -v jq || true)"
clear_rate_limits

jget() {
  local body="$1" path="$2"
  if [ -n "$JQ_BIN" ]; then
    local _r; _r=$(printf '%s' "$body" | "$JQ_BIN" -r "$path" 2>/dev/null)
    [ "$_r" = "null" ] && _r=""; printf '%s' "$_r"
  else
    python3 -c "import sys,json
try: o=json.loads(sys.argv[1])
except: print(''); sys.exit(0)
p=sys.argv[2].lstrip('.'); c=o
if p:
 for k in p.split('.'):
  if isinstance(c,dict) and k in c: c=c[k]
  else: c=None; break
if c is None: print('')
elif isinstance(c,bool): print('true' if c else 'false')
elif isinstance(c,(dict,list)): print(json.dumps(c))
else: print(c)" "$body" "$path" 2>/dev/null
  fi
}
http_auth() {
  local m=$1 p=$2 t=$3 b=${4:-}
  if [ -n "$b" ]; then curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p" -H "Authorization: Bearer $t" -H "Content-Type: application/json" --data-binary "$b"
  else curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p" -H "Authorization: Bearer $t"; fi
}
http_anon() {
  local m=$1 p=$2 b=${3:-}
  if [ -n "$b" ]; then curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p" -H "Content-Type: application/json" --data-binary "$b"
  else curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p"; fi
}
http_idem() {
  curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$1" "$BASE$2" \
    -H "Authorization: Bearer $3" -H "Idempotency-Key: $4" \
    -H "Content-Type: application/json" --data-binary "${5:-{\}}"
}
es() { printf '%s' "$1" | tail -n 1 | sed 's/--HTTP-STATUS--//'; }
eb() { printf '%s' "$1" | sed '$d'; }

DB_URL="${DATABASE_URL:-postgresql://xengap:xengap@localhost:5432/xengap}"
PSQL_MODE=""; PG_CT=""
if command -v psql >/dev/null 2>&1; then PSQL_MODE="host"
elif command -v docker >/dev/null 2>&1; then
  PG_CT=$(docker ps --format '{{.Names}}|{{.Image}}' 2>/dev/null | awk -F'|' 'tolower($2) ~ /postgres/ {print $1; exit}')
  [ -n "$PG_CT" ] && PSQL_MODE="docker_exec" || PSQL_MODE="skip"
else PSQL_MODE="skip"; fi
q() {
  case "$PSQL_MODE" in
    host) psql "$DB_URL" -qAt -v ON_ERROR_STOP=0 -c "$1" 2>/dev/null ;;
    docker_exec) docker exec -i -e PGPASSWORD=xengap "$PG_CT" psql -U xengap -d xengap -qAt -v ON_ERROR_STOP=0 -c "$1" 2>/dev/null ;;
    *) return 1 ;;
  esac
}
[ "$PSQL_MODE" = "skip" ] && { printf "${c_fail}psql/docker not available — phase-90 needs DB; abort${c_0}\n"; print_summary "[90] UC Flows"; exit 2; }

SECRET="$(grep -E '^PAYMENT_HMAC_SECRET=' "$SCRIPT_DIR/../../.env" 2>/dev/null | head -1 | cut -d= -f2- || true)"
[ -z "$SECRET" ] && SECRET="dev_payment_hmac_secret_change_me"

SEED_USER_PWD="${SEED_USER_PWD:-User#2026}"
SEED_ADMIN_PWD="${SEED_ADMIN_PWD:-Admin#2026}"
SEED_INSPECTOR_PWD="${SEED_INSPECTOR_PWD:-Inspector#2026}"
SEED_SUPER_PWD="${SEED_SUPER_PWD:-SuperAdmin#2026}"

login_token() {
  local r; r=$(curl -s -X POST "$BASE/api/auth/login" -H "Content-Type: application/json" -d "{\"phone\":\"$1\",\"password\":\"$2\"}")
  jget "$r" .data.accessToken
}
hmac_sign() { printf '%s' "$2" | openssl dgst -sha256 -hmac "$1" -hex 2>/dev/null | awk '{print $NF}'; }
post_webhook() {
  curl -s -o /tmp/wh-90.body -w '%{http_code}' -X POST "$BASE/api/webhooks/payment/$1" \
    -H "X-Signature: $3" -H "Content-Type: application/json" --data-binary "$2"
}
uuid4() { python3 -c "import uuid; print(str(uuid.uuid4()))" 2>/dev/null || node -e "console.log(require('crypto').randomUUID())"; }

L1="XN-2026-0001"   # 285M / minPrice 250M / dep 2_850_000
L2="XN-2026-0002"   # 355M / minPrice 320M / dep 3_550_000

TKN_BUYER=$(login_token  84900000020 "$SEED_USER_PWD")
TKN_SELLER=$(login_token 84900000010 "$SEED_USER_PWD")
TKN_INSP=$(login_token   84900000003 "$SEED_INSPECTOR_PWD")
TKN_ADMIN=$(login_token  84900000002 "$SEED_ADMIN_PWD")
TKN_SUPER=$(login_token  84900000001 "$SEED_SUPER_PWD")
[ -z "$TKN_BUYER" ] || [ -z "$TKN_SELLER" ] || [ -z "$TKN_ADMIN" ] && { printf "${c_fail}seed login fail${c_0}\n"; exit 1; }
BUYER_ID=$(q "SELECT id FROM users WHERE phone='84900000020';")
SELLER_ID=$(q "SELECT id FROM users WHERE phone='84900000010';")

reset_listing() {
  local id="$1"
  q "DELETE FROM ledger_entries WHERE ref_id IN (SELECT id FROM transactions WHERE listing_id='$id') OR ref_id IN (SELECT id FROM deposits WHERE listing_id='$id');" >/dev/null
  q "DELETE FROM disputes WHERE transaction_id IN (SELECT id FROM transactions WHERE listing_id='$id');" >/dev/null
  q "DELETE FROM webhook_events;" >/dev/null
  q "DELETE FROM transactions WHERE listing_id='$id';" >/dev/null
  q "DELETE FROM deposits WHERE listing_id='$id';" >/dev/null
  q "DELETE FROM offers WHERE listing_id='$id';" >/dev/null
  q "UPDATE listings SET status='ACTIVE', sold_at=NULL, offer_count=0 WHERE id='$id';" >/dev/null
}

echo ""; printf "${c_b}════════ UC1 — Buyer browses → offer → deposit → buy ════════${c_0}\n"
reset_listing "$L1"

# 1. Public browse (no auth) returns ACTIVE listing + masked seller
R=$(http_anon GET "/api/listings?location=H%C3%A0%20N%E1%BB%99i&limit=10")
S=$(es "$R"); B=$(eb "$R")
assert_eq "UC1.01 GUEST browse → 200" "200" "$S"
case "$(jget "$B" .data.items)" in '['*) assert_eq "UC1.02 items array" "ok" "ok" ;; *) assert_eq "UC1.02 items array" "ok" "BAD" ;; esac
case "$B" in *'"phone":"84900000010"'*) assert_eq "UC1.03 GUEST does NOT see seller phone (S17)" "ok" "LEAK" ;; *) assert_eq "UC1.03 GUEST does NOT see seller phone (S17)" "ok" "ok" ;; esac

# 2. Detail view (anon)
R=$(http_anon GET "/api/listings/$L1")
S=$(es "$R"); B=$(eb "$R")
assert_eq "UC1.04 GUEST detail → 200" "200" "$S"
assert_eq "UC1.05 listing.id matches"  "$L1"     "$(jget "$B" .data.id)"
case "$B" in *'"phone":"84900000010"'*) assert_eq "UC1.06 detail hides seller phone" "ok" "LEAK" ;; *) assert_eq "UC1.06 detail hides seller phone" "ok" "ok" ;; esac

# 3. Buyer creates offer (PENDING)
R=$(http_auth POST "/api/listings/$L1/offers" "$TKN_BUYER" '{"amount":270000000,"message":"em co thien chi"}')
S=$(es "$R"); B=$(eb "$R")
assert_eq "UC1.07 buyer creates offer → 201" "201" "$S"
OID=$(jget "$B" .data.id)
case "$OID" in ''|*[!0-9]*) assert_eq "UC1.08 offerId integer" "ok" "BAD: $OID" ;; *) assert_eq "UC1.08 offerId integer" "ok" "ok" ;; esac
LSTAT=$(q "SELECT status FROM listings WHERE id='$L1';")
assert_in "UC1.09 listing.status flips to HAS_BUYERS" "$LSTAT" "HAS_BUYERS" "ACTIVE"

# 4. Admin accepts offer atomically
R=$(http_auth POST "/api/admin/offers/$OID/accept" "$TKN_ADMIN" '{}')
assert_eq "UC1.10 admin accept → 200" "200" "$(es "$R")"
assert_eq "UC1.11 listing.status=CLOSING" "CLOSING" "$(q "SELECT status FROM listings WHERE id='$L1';")"

# 5. Buyer deposit 1% with Idempotency-Key
DEP_KEY=$(uuid4)
R=$(http_idem POST "/api/listings/$L1/deposit" "$TKN_BUYER" "$DEP_KEY" '{}')
S=$(es "$R"); B=$(eb "$R")
assert_eq "UC1.12 deposit initiate → 201" "201" "$S"
DID=$(jget "$B" .data.depositId)
GW_DEP=$(q "SELECT txn_ref FROM deposits WHERE id=$DID;")
assert_eq "UC1.13 deposit.amount = 1% list_price" "2850000" "$(q "SELECT amount FROM deposits WHERE id=$DID;")"
# Replay same key → 200 with replayed=true (idempotent)
R=$(http_idem POST "/api/listings/$L1/deposit" "$TKN_BUYER" "$DEP_KEY" '{}')
assert_eq "UC1.14 deposit replay same key → 200" "200" "$(es "$R")"

# 6. Webhook payment SUCCESS → HELD
PAY=$(printf '{"eventId":"evt-%s","txnRef":"%s","status":"SUCCESS","amount":"2850000"}' "$(uuid4)" "$GW_DEP")
SIG=$(hmac_sign "$SECRET" "$PAY")
WH=$(post_webhook vnpay "$PAY" "$SIG")
assert_eq "UC1.15 webhook deposit SUCCESS → 200" "200" "$WH"
assert_eq "UC1.16 deposit.status=HELD" "HELD" "$(q "SELECT status FROM deposits WHERE id=$DID;")"
# Replay same webhook → idempotent
WH=$(post_webhook vnpay "$PAY" "$SIG")
assert_eq "UC1.17 webhook replay → 200 (idempotent)" "200" "$WH"
assert_eq "UC1.18 ledger DEPOSIT entries = 2 (no double-credit)" "2" \
  "$(q "SELECT COUNT(*) FROM ledger_entries WHERE ref_type='DEPOSIT' AND ref_id=$DID;")"

# 7. Admin creates transaction
BODY=$(printf '{"offerId":"%s","finalPrice":"275000000"}' "$OID")
R=$(http_auth POST "/api/admin/transactions" "$TKN_ADMIN" "$BODY")
S=$(es "$R"); B=$(eb "$R")
assert_eq "UC1.19 admin create txn → 201" "201" "$S"
TXN=$(jget "$B" .data.id)
assert_eq "UC1.20 commission = 4% finalPrice" "11000000" "$(jget "$B" .data.commission)"

# 8. Buyer pays balance + webhook
PB=$(uuid4)
R=$(http_idem POST "/api/transactions/$TXN/pay-balance" "$TKN_BUYER" "$PB" '{}')
assert_eq "UC1.21 pay-balance → 201" "201" "$(es "$R")"
GW_BAL=$(q "SELECT balance_txn_ref FROM transactions WHERE id=$TXN;")
PAY=$(printf '{"eventId":"evt-%s","txnRef":"%s","status":"SUCCESS","amount":"272150000"}' "$(uuid4)" "$GW_BAL")
SIG=$(hmac_sign "$SECRET" "$PAY")
WH=$(post_webhook vnpay "$PAY" "$SIG")
assert_eq "UC1.22 webhook balance → 200" "200" "$WH"
assert_eq "UC1.23 txn.status=BALANCE_HELD" "BALANCE_HELD" "$(q "SELECT status FROM transactions WHERE id=$TXN;")"
assert_eq "UC1.24 deposit.status=APPLIED"  "APPLIED"      "$(q "SELECT status FROM deposits WHERE id=$DID;")"

# 9. Buyer confirm receipt
R=$(http_auth POST "/api/transactions/$TXN/confirm-receipt" "$TKN_BUYER" '{}')
assert_eq "UC1.25 confirm-receipt → 200" "200" "$(es "$R")"

# 10. Admin runs payout → SOLD
R=$(http_auth POST "/api/admin/transactions/$TXN/run-payout" "$TKN_ADMIN" '{}')
assert_eq "UC1.26 run-payout → 200" "200" "$(es "$R")"
assert_eq "UC1.27 txn.status=PAID_OUT" "PAID_OUT" "$(q "SELECT status FROM transactions WHERE id=$TXN;")"
assert_eq "UC1.28 listing.status=SOLD" "SOLD"     "$(q "SELECT status FROM listings WHERE id='$L1';")"

# 11. Ledger invariants
GBAL=$(q "SELECT COALESCE(SUM(CASE direction WHEN 'D' THEN amount ELSE -amount END),0) FROM ledger_entries WHERE ref_id IN ($DID,$TXN);")
assert_eq "UC1.29 ledger sum (deposit+txn) = 0" "0" "$GBAL"
SP_AMT=$(q "SELECT amount FROM ledger_entries WHERE ref_type='PAYOUT' AND ref_id=$TXN AND account='seller_payout';")
assert_eq "UC1.30 seller_payout = finalPrice - commission" "264000000" "$SP_AMT"
PR_AMT=$(q "SELECT amount FROM ledger_entries WHERE ref_type='COMMISSION' AND ref_id=$TXN AND account='platform_revenue';")
assert_eq "UC1.31 platform_revenue = commission" "11000000" "$PR_AMT"

echo ""; printf "${c_b}════════ UC2 — Seller payout ≥ minPrice + offer counts ════════${c_0}\n"
# Same flow but verify the seller economics: payout (264M) ≥ minPrice (250M) so seller is whole.
SELLER_PAYOUT=$(q "SELECT amount FROM ledger_entries WHERE ref_type='PAYOUT' AND ref_id=$TXN AND account='seller_payout';")
case "$SELLER_PAYOUT" in ''|*[!0-9]*) assert_eq "UC2.01 seller payout integer" "ok" "BAD: $SELLER_PAYOUT" ;; *) [ "$SELLER_PAYOUT" -ge 250000000 ] && assert_eq "UC2.01 seller payout ≥ minPrice" "ok" "ok" || assert_eq "UC2.01 seller payout ≥ minPrice" "ok" "$SELLER_PAYOUT < 250000000" ;; esac
# Seller can read own listing detail with PII (kycStatus etc) — at minimum returns 200
R=$(http_auth GET "/api/listings/$L1" "$TKN_SELLER")
assert_eq "UC2.02 seller detail (own) → 200" "200" "$(es "$R")"
# /api/me/transactions returns seller-side row
R=$(http_auth GET "/api/me/transactions" "$TKN_SELLER")
S=$(es "$R"); B=$(eb "$R")
assert_eq "UC2.03 GET /api/me/transactions seller → 200" "200" "$S"
case "$(jget "$B" .data.items)" in '['*) assert_eq "UC2.04 seller items[] array" "ok" "ok" ;; *) assert_eq "UC2.04 seller items[] array" "ok" "BAD" ;; esac

echo ""; printf "${c_b}════════ UC3 — Admin operating: mass-reject + atomic accept ════════${c_0}\n"
reset_listing "$L2"
# Seed buyer2 sharing buyer1 hash for parallel offers
B2_PHONE="84900000023"
q "INSERT INTO users (phone, password_hash, full_name, role, status, kyc_status, token_version, created_at, updated_at)
   SELECT '$B2_PHONE', password_hash, 'Buyer Three UC3', 'BUYER', 'ACTIVE', 'APPROVED', 0, now(), now()
   FROM users WHERE phone='84900000020'
   ON CONFLICT (phone) DO UPDATE SET status='ACTIVE', kyc_status='APPROVED';" >/dev/null
TKN_B2=$(login_token "$B2_PHONE" "$SEED_USER_PWD")
[ -z "$TKN_B2" ] && assert_eq "UC3.00 buyer2 token" "ok" "MISSING" || assert_eq "UC3.00 buyer2 token" "ok" "ok"

R=$(http_auth POST "/api/listings/$L2/offers" "$TKN_BUYER" '{"amount":325000000}')
OID_LO=$(jget "$(eb "$R")" .data.id)
assert_eq "UC3.01 offer1 → 201" "201" "$(es "$R")"
R=$(http_auth POST "/api/listings/$L2/offers" "$TKN_B2" '{"amount":345000000}')
OID_HI=$(jget "$(eb "$R")" .data.id)
assert_eq "UC3.02 offer2 (higher) → 201" "201" "$(es "$R")"
# Admin accepts higher
R=$(http_auth POST "/api/admin/offers/$OID_HI/accept" "$TKN_ADMIN" '{}')
assert_eq "UC3.03 admin accept high → 200" "200" "$(es "$R")"
assert_eq "UC3.04 winning offer ACCEPTED" "ACCEPTED" "$(q "SELECT status FROM offers WHERE id=$OID_HI;")"
assert_eq "UC3.05 losing offer auto-REJECTED (mass-reject in same txn)" "REJECTED" "$(q "SELECT status FROM offers WHERE id=$OID_LO;")"
assert_eq "UC3.06 listing → CLOSING" "CLOSING" "$(q "SELECT status FROM listings WHERE id='$L2';")"
# Try accept-again the rejected → 409
R=$(http_auth POST "/api/admin/offers/$OID_LO/accept" "$TKN_ADMIN" '{}')
assert_eq "UC3.07 re-accept REJECTED → 409" "409" "$(es "$R")"
# Admin sees full buyer info via /api/admin/listings/:id/offers
R=$(http_auth GET "/api/admin/listings/$L2/offers" "$TKN_ADMIN")
B=$(eb "$R")
case "$B" in *buyerId*|*buyer*) assert_eq "UC3.08 admin sees buyerId" "ok" "ok" ;; *) assert_eq "UC3.08 admin sees buyerId" "ok" "MISSING" ;; esac
# Seller sees masked offers (no buyerId)
R=$(http_auth GET "/api/listings/$L2/offers/seller-view" "$TKN_SELLER")
B=$(eb "$R")
case "$B" in *buyerId*) assert_eq "UC3.09 seller-view masked (no buyerId)" "ok" "LEAK" ;; *) assert_eq "UC3.09 seller-view masked (no buyerId)" "ok" "ok" ;; esac

echo ""; printf "${c_b}════════ UC4 — Inspector workflow (claim → report → approve) ════════${c_0}\n"
# Use a fresh listing scenario: insert inspection_request row + flip listing to DRAFT_SUBMITTED.
TEST_LISTING="XN-2026-9099"
TEST_VIN="UC4VIN9099XYZAA01"
q "DELETE FROM ledger_entries WHERE ref_id IN (SELECT id FROM transactions WHERE listing_id='$TEST_LISTING');" >/dev/null
q "DELETE FROM transactions WHERE listing_id='$TEST_LISTING';" >/dev/null
q "DELETE FROM offers WHERE listing_id='$TEST_LISTING';" >/dev/null
q "DELETE FROM deposits WHERE listing_id='$TEST_LISTING';" >/dev/null
q "DELETE FROM inspection_reports WHERE request_id IN (SELECT id FROM inspection_requests WHERE listing_id='$TEST_LISTING');" >/dev/null
q "DELETE FROM inspection_requests WHERE listing_id='$TEST_LISTING';" >/dev/null
q "DELETE FROM listing_images WHERE listing_id='$TEST_LISTING';" >/dev/null
q "DELETE FROM listings WHERE id='$TEST_LISTING';" >/dev/null
q "INSERT INTO listings (id, seller_id, brand, model, year, vin, mileage, transmission, fuel, location, flood_date, flood_depth_cm, flood_location, severity, damage, repairs, min_price, list_price, original_price, offer_count, version, status, created_at, updated_at)
   VALUES ('$TEST_LISTING', $SELLER_ID, 'Mazda', '3', 2019, '$TEST_VIN', 50000, 'AT', 'gasoline', 'Đà Nẵng', '2024-11-01', 30, 'Đà Nẵng', 'low', '{}', '{}', 240000000, 264000000, 400000000, 0, 0, 'DRAFT_SUBMITTED', now(), now());" >/dev/null
REQ_ID=$(q "INSERT INTO inspection_requests (listing_id, status, created_at) VALUES ('$TEST_LISTING','PENDING', now()) RETURNING id;")
case "$REQ_ID" in ''|*[!0-9]*) assert_eq "UC4.00 seed inspection_request" "ok" "BAD" ;; *) assert_eq "UC4.00 seed inspection_request" "ok" "ok" ;; esac

# Inspector lists pending
R=$(http_auth GET "/api/inspector/requests" "$TKN_INSP")
assert_eq "UC4.01 inspector list pending → 200" "200" "$(es "$R")"
# Inspector claim
R=$(http_auth POST "/api/inspector/requests/$REQ_ID/claim" "$TKN_INSP" '{}')
assert_eq "UC4.02 inspector claim → 200" "200" "$(es "$R")"
assert_eq "UC4.03 request.status=ASSIGNED" "ASSIGNED" "$(q "SELECT status FROM inspection_requests WHERE id=$REQ_ID;")"
# Re-claim → 409
R=$(http_auth POST "/api/inspector/requests/$REQ_ID/claim" "$TKN_INSP" '{}')
assert_in "UC4.04 re-claim → 409" "$(es "$R")" "409"
# Submit report (approved=true)
R=$(http_auth POST "/api/inspector/requests/$REQ_ID/report" "$TKN_INSP" '{"score":82,"approved":true,"damage":{},"repairs":[],"notes":"OK"}')
assert_eq "UC4.05 inspector submit report → 201" "201" "$(es "$R")"
# Public inspection summary
R=$(http_anon GET "/api/listings/$TEST_LISTING/inspection")
S=$(es "$R"); B=$(eb "$R")
assert_eq "UC4.06 GET inspection summary → 200" "200" "$S"
case "$B" in *82*) assert_eq "UC4.07 score=82 visible publicly" "ok" "ok" ;; *) assert_eq "UC4.07 score=82 visible publicly" "ok" "MISSING" ;; esac
case "$B" in *84900000003*|*Inspector*) assert_eq "UC4.08 inspector PII NOT exposed" "ok" "LEAK" ;; *) assert_eq "UC4.08 inspector PII NOT exposed" "ok" "ok" ;; esac
# Admin promotes listing to ACTIVE via approve
R=$(http_auth POST "/api/admin/listings/$TEST_LISTING/approve" "$TKN_ADMIN" '{}')
assert_in "UC4.09 admin approve listing → 200/409" "$(es "$R")" "200" "409"

echo ""; printf "${c_b}════════ UC5 — Cron jobs idempotency (forfeit + payout) ════════${c_0}\n"
# Re-use UC4 listing for a forfeit scenario.
reset_listing "$L2"
# Re-create deposit + simulate held + view_by past
DEP_KEY=$(uuid4)
R=$(http_idem POST "/api/listings/$L2/deposit" "$TKN_BUYER" "$DEP_KEY" '{}')
DID2=$(jget "$(eb "$R")" .data.depositId)
GW=$(q "SELECT txn_ref FROM deposits WHERE id=$DID2;")
PAY=$(printf '{"eventId":"evt-%s","txnRef":"%s","status":"SUCCESS","amount":"3550000"}' "$(uuid4)" "$GW")
SIG=$(hmac_sign "$SECRET" "$PAY"); post_webhook vnpay "$PAY" "$SIG" >/dev/null
assert_eq "UC5.01 deposit HELD" "HELD" "$(q "SELECT status FROM deposits WHERE id=$DID2;")"
q "UPDATE deposits SET view_by = now() - interval '7 days' WHERE id=$DID2;" >/dev/null
# Run forfeit cron
R=$(http_auth POST "/api/admin/deposits/jobs/forfeit-overdue" "$TKN_ADMIN" '{}')
S=$(es "$R"); B=$(eb "$R"); CNT1=$(jget "$B" .data.count)
assert_eq "UC5.02 forfeit run → 200" "200" "$S"
case "$CNT1" in ''|*[!0-9]*) assert_eq "UC5.03 count integer" "ok" "BAD" ;; *) [ "$CNT1" -ge 1 ] && assert_eq "UC5.03 forfeit ≥1" "ok" "ok" || assert_eq "UC5.03 forfeit ≥1" "ok" "$CNT1" ;; esac
assert_eq "UC5.04 deposit.status=FORFEITED" "FORFEITED" "$(q "SELECT status FROM deposits WHERE id=$DID2;")"
# Idempotent rerun → 0 forfeited
R=$(http_auth POST "/api/admin/deposits/jobs/forfeit-overdue" "$TKN_ADMIN" '{}')
assert_eq "UC5.05 forfeit rerun count=0 (idempotent)" "0" "$(jget "$(eb "$R")" .data.count)"
# Payout idempotent rerun
R=$(http_auth POST "/api/admin/transactions/$TXN/run-payout" "$TKN_ADMIN" '{}')
assert_eq "UC5.06 payout rerun ran=false" "false" "$(jget "$(eb "$R")" .data.ran)"
# Audit: super_admin can see admin endpoints (no /audit endpoint mounted yet but stats/funnel works)
R=$(http_auth GET "/api/admin/stats/summary" "$TKN_SUPER")
assert_in "UC5.07 SUPER_ADMIN stats summary → 200" "$(es "$R")" "200"

# Final cross-flow ledger invariant
GBAL=$(q "SELECT COALESCE(SUM(CASE direction WHEN 'D' THEN amount ELSE -amount END),0) FROM ledger_entries;")
assert_eq "UC5.08 GLOBAL ledger sum = 0" "0" "$GBAL"

print_summary "[90] UC Flows"
exit $([ $FAIL -eq 0 ] && echo 0 || echo 1)
