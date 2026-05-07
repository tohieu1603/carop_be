#!/usr/bin/env bash
# Phase 11 — Transactions, Payout (UC1 happy path).
# Covers sheet 08 + RBAC sheet 04 + ledger invariant. Companion: 11-dispute.sh.
# Endpoints: POST /api/admin/transactions, POST /api/transactions/:id/pay-balance,
# POST /api/transactions/:id/confirm-receipt, POST /api/admin/transactions/:id/run-payout,
# GET /api/transactions/:id, GET /api/me/transactions, GET /api/admin/transactions.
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
  local m=$1 p=$2 t=$3 idem=$4 b=${5:-}
  curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p" \
    -H "Authorization: Bearer $t" -H "Idempotency-Key: $idem" \
    -H "Content-Type: application/json" --data-binary "${b:-{\}}"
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
[ "$PSQL_MODE" = "skip" ] && { printf "${c_fail}psql/docker not available — phase-11 needs DB; abort${c_0}\n"; print_summary "[11] Transactions"; exit 2; }

SECRET="$(grep -E '^PAYMENT_HMAC_SECRET=' "$SCRIPT_DIR/../../.env" 2>/dev/null | head -1 | cut -d= -f2- || true)"
[ -z "$SECRET" ] && SECRET="dev_payment_hmac_secret_change_me"

SEED_USER_PWD="${SEED_USER_PWD:-User#2026}"
SEED_ADMIN_PWD="${SEED_ADMIN_PWD:-Admin#2026}"
SEED_INSPECTOR_PWD="${SEED_INSPECTOR_PWD:-Inspector#2026}"
login_token() {
  local resp; resp=$(curl -s -X POST "$BASE/api/auth/login" -H "Content-Type: application/json" -d "{\"phone\":\"$1\",\"password\":\"$2\"}")
  jget "$resp" .data.accessToken
}
hmac_sign() { printf '%s' "$2" | openssl dgst -sha256 -hmac "$1" -hex 2>/dev/null | awk '{print $NF}'; }
post_webhook() {
  curl -s -o /tmp/wh-11.body -w '%{http_code}' -X POST "$BASE/api/webhooks/payment/$1" \
    -H "X-Signature: $3" -H "Content-Type: application/json" --data-binary "$2"
}
uuid4() { python3 -c "import uuid; print(str(uuid.uuid4()))" 2>/dev/null || node -e "console.log(require('crypto').randomUUID())"; }

L1="XN-2026-0001"   # listPrice 285_000_000, minPrice 250_000_000
LIST_PRICE=285000000
MIN_PRICE=250000000
DEPOSIT_AMT=2850000   # 1% of listPrice
FINAL_PRICE=275000000 # admin-chosen price within [min, list]
BALANCE_AMT=$((FINAL_PRICE - DEPOSIT_AMT))   # 272_150_000
COMMISSION=11000000   # 4% of finalPrice = 11_000_000
PAYOUT_AMT=$((FINAL_PRICE - COMMISSION))     # 264_000_000

TKN_BUYER=$(login_token  84900000020 "$SEED_USER_PWD")
TKN_SELLER=$(login_token 84900000010 "$SEED_USER_PWD")
TKN_ADMIN=$(login_token  84900000002 "$SEED_ADMIN_PWD")
TKN_INSP=$(login_token   84900000003 "$SEED_INSPECTOR_PWD")
[ -z "$TKN_BUYER" ] || [ -z "$TKN_SELLER" ] || [ -z "$TKN_ADMIN" ] && { printf "${c_fail}login fail${c_0}\n"; exit 1; }
BUYER_ID=$(q "SELECT id FROM users WHERE phone='84900000020';")
SELLER_ID=$(q "SELECT id FROM users WHERE phone='84900000010';")

# ── 0. Smoke + cleanup + seed prerequisites (ACCEPTED offer + CLOSING listing + HELD deposit) ──
echo ""; printf "${c_b}── 0. Smoke + cleanup ──${c_0}\n"
HC=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/healthz")
assert_eq "GET /healthz 200" "200" "$HC"

q "DELETE FROM ledger_entries WHERE ref_id IN (SELECT id FROM transactions WHERE listing_id='$L1') OR ref_id IN (SELECT id FROM deposits WHERE listing_id='$L1');" >/dev/null
q "DELETE FROM disputes WHERE transaction_id IN (SELECT id FROM transactions WHERE listing_id='$L1');" >/dev/null
q "DELETE FROM webhook_events;" >/dev/null
q "DELETE FROM transactions WHERE listing_id='$L1';" >/dev/null
q "DELETE FROM deposits WHERE listing_id='$L1';" >/dev/null
q "DELETE FROM offers WHERE listing_id='$L1';" >/dev/null
q "UPDATE listings SET status='CLOSING', sold_at=NULL, offer_count=1 WHERE id='$L1';" >/dev/null

OFFER_ID=$(q "INSERT INTO offers (listing_id, buyer_id, amount, status, created_at, decided_at) VALUES ('$L1', $BUYER_ID, $FINAL_PRICE, 'ACCEPTED', now(), now()) RETURNING id;")
[ -z "$OFFER_ID" ] && { printf "${c_fail}seed offer fail${c_0}\n"; exit 1; }
DEP_KEY=$(uuid4); DEP_REF="dep:setup-$(date +%s)"
DEP_ID=$(q "INSERT INTO deposits (buyer_id, listing_id, offer_id, amount, idempotency_key, txn_ref, status, view_by, created_at, held_at)
  VALUES ($BUYER_ID, '$L1', $OFFER_ID, $DEPOSIT_AMT, '$DEP_KEY'::uuid, '$DEP_REF', 'HELD', now() + interval '3 days', now(), now()) RETURNING id;")
[ -z "$DEP_ID" ] && { printf "${c_fail}seed deposit fail${c_0}\n"; exit 1; }
# Initial deposit ledger so global ledger sum stays zero across entries.
q "INSERT INTO ledger_entries (account, ref_type, ref_id, amount, direction, created_at) VALUES
  ('escrow', 'DEPOSIT', $DEP_ID, $DEPOSIT_AMT, 'D', now()),
  ('buyer_intent', 'DEPOSIT', $DEP_ID, $DEPOSIT_AMT, 'C', now());" >/dev/null
assert_eq "seed prerequisites ok" "ok" "ok"

# ── 1. POST /api/admin/transactions: RBAC + validation ──
echo ""; printf "${c_b}── 1. Admin create txn — RBAC + validation ──${c_0}\n"
BODY_OK=$(printf '{"offerId":"%s","finalPrice":"%s"}' "$OFFER_ID" "$FINAL_PRICE")
R=$(http_anon POST "/api/admin/transactions" "$BODY_OK");                  assert_eq "GUEST → 401" "401" "$(es "$R")"
R=$(http_auth POST "/api/admin/transactions" "$TKN_BUYER"  "$BODY_OK");    assert_eq "BUYER → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/admin/transactions" "$TKN_SELLER" "$BODY_OK");    assert_eq "SELLER → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/admin/transactions" "$TKN_INSP"   "$BODY_OK");    assert_eq "INSPECTOR → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/admin/transactions" "$TKN_ADMIN" '{}');           assert_eq "missing body → 400" "400" "$(es "$R")"
R=$(http_auth POST "/api/admin/transactions" "$TKN_ADMIN" '{"offerId":"abc","finalPrice":"1"}'); assert_eq "non-numeric offerId → 400" "400" "$(es "$R")"
TOOLOW=$((MIN_PRICE - 1))
R=$(http_auth POST "/api/admin/transactions" "$TKN_ADMIN" "$(printf '{"offerId":"%s","finalPrice":"%s"}' "$OFFER_ID" "$TOOLOW")")
S=$(es "$R"); B=$(eb "$R")
assert_eq "finalPrice<minPrice → 422" "422" "$S"
assert_in "  code final_price_out_of_range" "$(jget "$B" .error.code)" "final_price_out_of_range"
TOOHI=$((LIST_PRICE + 1))
R=$(http_auth POST "/api/admin/transactions" "$TKN_ADMIN" "$(printf '{"offerId":"%s","finalPrice":"%s"}' "$OFFER_ID" "$TOOHI")")
assert_eq "finalPrice>listPrice → 422" "422" "$(es "$R")"
R=$(http_auth POST "/api/admin/transactions" "$TKN_ADMIN" '{"offerId":"99999999","finalPrice":"275000000"}')
S=$(es "$R"); B=$(eb "$R")
assert_eq "non-existent offer → 404" "404" "$S"
assert_in "  code offer_not_found" "$(jget "$B" .error.code)" "offer_not_found"

# ── 2. Happy path create ──
echo ""; printf "${c_b}── 2. Admin creates txn (happy path) ──${c_0}\n"
R=$(http_auth POST "/api/admin/transactions" "$TKN_ADMIN" "$BODY_OK")
S=$(es "$R"); B=$(eb "$R")
assert_eq "create txn → 201" "201" "$S"
TXN_ID=$(jget "$B" .data.id)
case "$TXN_ID" in ''|*[!0-9]*) assert_eq "txnId integer" "ok" "BAD: $TXN_ID" ;; *) assert_eq "txnId integer" "ok" "ok" ;; esac
assert_eq "  status=PENDING_BALANCE"  "PENDING_BALANCE"          "$(jget "$B" .data.status)"
assert_eq "  finalPrice=$FINAL_PRICE" "$FINAL_PRICE"             "$(jget "$B" .data.finalPrice)"
assert_eq "  commission=$COMMISSION"  "$COMMISSION"              "$(jget "$B" .data.commission)"
assert_eq "  depositId attached"      "$DEP_ID"                  "$(jget "$B" .data.depositId)"
assert_eq "  buyerId set"             "$BUYER_ID"                "$(jget "$B" .data.buyerId)"
assert_eq "  sellerId set"            "$SELLER_ID"               "$(jget "$B" .data.sellerId)"
# Re-create on same offer → 409
R=$(http_auth POST "/api/admin/transactions" "$TKN_ADMIN" "$BODY_OK")
S=$(es "$R"); B=$(eb "$R")
assert_eq "duplicate create → 409" "409" "$S"
assert_in "  code transaction_already_exists" "$(jget "$B" .error.code)" "transaction_already_exists"

# ── 3. GET /api/transactions/:id RBAC ──
echo ""; printf "${c_b}── 3. GET /api/transactions/:id RBAC ──${c_0}\n"
R=$(http_anon GET "/api/transactions/$TXN_ID");                 assert_eq "GUEST → 401" "401" "$(es "$R")"
R=$(http_auth GET "/api/transactions/$TXN_ID" "$TKN_INSP");     assert_eq "INSPECTOR → 403" "403" "$(es "$R")"
R=$(http_auth GET "/api/transactions/$TXN_ID" "$TKN_BUYER");    assert_eq "BUYER (party) → 200" "200" "$(es "$R")"
R=$(http_auth GET "/api/transactions/$TXN_ID" "$TKN_SELLER");   assert_eq "SELLER (party) → 200" "200" "$(es "$R")"
R=$(http_auth GET "/api/transactions/$TXN_ID" "$TKN_ADMIN");    assert_eq "ADMIN → 200" "200" "$(es "$R")"
R=$(http_auth GET "/api/transactions/99999999" "$TKN_ADMIN");   assert_eq "non-exist → 404" "404" "$(es "$R")"

# ── 4. GET /api/me/transactions + GET /api/admin/transactions ──
echo ""; printf "${c_b}── 4. GET /me + /admin lists ──${c_0}\n"
R=$(http_anon GET "/api/me/transactions");                      assert_eq "/me anon → 401" "401" "$(es "$R")"
R=$(http_auth GET "/api/me/transactions" "$TKN_BUYER"); S=$(es "$R"); B=$(eb "$R")
assert_eq "/me BUYER → 200" "200" "$S"
case "$(jget "$B" .data.items)" in '['*) assert_eq "items array" "ok" "ok" ;; *) assert_eq "items array" "ok" "BAD" ;; esac
R=$(http_auth GET "/api/me/transactions" "$TKN_SELLER"); assert_eq "/me SELLER → 200" "200" "$(es "$R")"
R=$(http_anon GET "/api/admin/transactions");                   assert_eq "admin anon → 401" "401" "$(es "$R")"
R=$(http_auth GET "/api/admin/transactions" "$TKN_BUYER");      assert_eq "admin BUYER → 403" "403" "$(es "$R")"
R=$(http_auth GET "/api/admin/transactions?status=PENDING_BALANCE" "$TKN_ADMIN" ); assert_eq "admin status filter → 200" "200" "$(es "$R")"

# ── 5. Pay-balance: RBAC + Idempotency-Key validation ──
echo ""; printf "${c_b}── 5. Pay-balance — RBAC + Idempotency-Key ──${c_0}\n"
R=$(http_anon POST "/api/transactions/$TXN_ID/pay-balance" '');                    assert_eq "GUEST → 401" "401" "$(es "$R")"
R=$(http_auth POST "/api/transactions/$TXN_ID/pay-balance" "$TKN_SELLER" '{}');    assert_eq "SELLER → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/transactions/$TXN_ID/pay-balance" "$TKN_ADMIN" '{}');     assert_eq "ADMIN → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/transactions/$TXN_ID/pay-balance" "$TKN_BUYER" '{}');     S=$(es "$R"); B=$(eb "$R")
assert_eq "BUYER no Idempotency-Key → 400" "400" "$S"
assert_in "  code idempotency_key_required" "$(jget "$B" .error.code)" "idempotency_key_required"
R=$(http_idem POST "/api/transactions/$TXN_ID/pay-balance" "$TKN_BUYER" "not-a-uuid" '{}'); S=$(es "$R")
assert_eq "BUYER bad Idempotency-Key → 400" "400" "$S"

# ── 6. Pay-balance: happy + replay + key conflict ──
echo ""; printf "${c_b}── 6. Pay-balance happy + replay (S9) ──${c_0}\n"
PB_KEY=$(uuid4)
R=$(http_idem POST "/api/transactions/$TXN_ID/pay-balance" "$TKN_BUYER" "$PB_KEY" '{}'); S=$(es "$R"); B=$(eb "$R")
assert_eq "first pay-balance → 201" "201" "$S"
assert_eq "  amount = finalPrice - depositAmt" "$BALANCE_AMT" "$(jget "$B" .data.amount)"
[ -n "$(jget "$B" .data.redirectUrl)" ] && assert_eq "  redirectUrl present" "ok" "ok" || assert_eq "  redirectUrl present" "ok" "MISSING"
GW_REF=$(q "SELECT balance_txn_ref FROM transactions WHERE id=$TXN_ID;")
[ -n "$GW_REF" ] && assert_eq "balance_txn_ref saved" "ok" "ok" || assert_eq "balance_txn_ref saved" "ok" "MISSING"
# Replay same key → 200, replayed=true
R=$(http_idem POST "/api/transactions/$TXN_ID/pay-balance" "$TKN_BUYER" "$PB_KEY" '{}'); S=$(es "$R"); B=$(eb "$R")
assert_eq "replay → 200" "200" "$S"
assert_eq "  replayed=true" "true" "$(jget "$B" .data.replayed)"
# Different key while existing → 409 idempotency_key_conflict
KEY2=$(uuid4)
R=$(http_idem POST "/api/transactions/$TXN_ID/pay-balance" "$TKN_BUYER" "$KEY2" '{}'); S=$(es "$R"); B=$(eb "$R")
assert_eq "different key → 409" "409" "$S"
assert_in "  code idempotency_key_conflict" "$(jget "$B" .error.code)" "idempotency_key_conflict"

# ── 7. Webhook BALANCE SUCCESS → BALANCE_HELD + deposit APPLIED + ledger ──
echo ""; printf "${c_b}── 7. Webhook → BALANCE_HELD ──${c_0}\n"
EVT_ID="evt-bal-$(uuid4)"
PAYLOAD=$(printf '{"eventId":"%s","txnRef":"%s","status":"SUCCESS","amount":"%s"}' "$EVT_ID" "$GW_REF" "$BALANCE_AMT")
SIG=$(hmac_sign "$SECRET" "$PAYLOAD")
WH_CODE=$(post_webhook vnpay "$PAYLOAD" "$SIG")
assert_eq "valid sig → 200" "200" "$WH_CODE"
TSTAT=$(q "SELECT status FROM transactions WHERE id=$TXN_ID;")
assert_eq "txn.status=BALANCE_HELD" "BALANCE_HELD" "$TSTAT"
DSTAT=$(q "SELECT status FROM deposits WHERE id=$DEP_ID;")
assert_eq "deposit.status=APPLIED" "APPLIED" "$DSTAT"
LBAL=$(q "SELECT SUM(CASE direction WHEN 'D' THEN amount ELSE -amount END) FROM ledger_entries WHERE ref_type='BALANCE' AND ref_id=$TXN_ID;")
assert_eq "BALANCE ledger balanced" "0" "$LBAL"
LROWS=$(q "SELECT COUNT(*) FROM ledger_entries WHERE ref_type='BALANCE' AND ref_id=$TXN_ID;")
assert_eq "BALANCE entries = 2" "2" "$LROWS"
# Replay webhook → no new ledger
WH_CODE=$(post_webhook vnpay "$PAYLOAD" "$SIG")
assert_eq "webhook replay → 200" "200" "$WH_CODE"
LROWS2=$(q "SELECT COUNT(*) FROM ledger_entries WHERE ref_type='BALANCE' AND ref_id=$TXN_ID;")
assert_eq "BALANCE entries still = 2 (S8)" "2" "$LROWS2"

# ── 8. Confirm-receipt RBAC + invalid status ──
echo ""; printf "${c_b}── 8. Confirm-receipt ──${c_0}\n"
R=$(http_anon POST "/api/transactions/$TXN_ID/confirm-receipt" '');                  assert_eq "GUEST → 401" "401" "$(es "$R")"
R=$(http_auth POST "/api/transactions/$TXN_ID/confirm-receipt" "$TKN_SELLER" '{}');  assert_eq "SELLER → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/transactions/$TXN_ID/confirm-receipt" "$TKN_ADMIN"  '{}');  assert_eq "ADMIN → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/transactions/$TXN_ID/confirm-receipt" "$TKN_BUYER"  '{}');  S=$(es "$R"); B=$(eb "$R")
assert_eq "BUYER → 200" "200" "$S"
assert_eq "  status=RECEIPT_CONFIRMED" "RECEIPT_CONFIRMED" "$(jget "$B" .data.status)"
TSTAT=$(q "SELECT status FROM transactions WHERE id=$TXN_ID;")
assert_eq "DB txn.status=RECEIPT_CONFIRMED" "RECEIPT_CONFIRMED" "$TSTAT"
# Idempotent: 2nd call → still 200, no new schedule (jobId unique)
R=$(http_auth POST "/api/transactions/$TXN_ID/confirm-receipt" "$TKN_BUYER" '{}'); assert_eq "2nd confirm → 200 (idempotent)" "200" "$(es "$R")"

# ── 9. Run-payout (admin trigger) → PAID_OUT + listing SOLD + ledger ──
echo ""; printf "${c_b}── 9. Run-payout (admin) ──${c_0}\n"
R=$(http_anon POST "/api/admin/transactions/$TXN_ID/run-payout" '');                assert_eq "GUEST → 401" "401" "$(es "$R")"
R=$(http_auth POST "/api/admin/transactions/$TXN_ID/run-payout" "$TKN_BUYER" '{}'); assert_eq "BUYER → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/admin/transactions/$TXN_ID/run-payout" "$TKN_SELLER" '{}'); assert_eq "SELLER → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/admin/transactions/$TXN_ID/run-payout" "$TKN_ADMIN" '{}'); S=$(es "$R"); B=$(eb "$R")
assert_eq "ADMIN run-payout → 200" "200" "$S"
assert_eq "  ran=true" "true" "$(jget "$B" .data.ran)"
TSTAT=$(q "SELECT status FROM transactions WHERE id=$TXN_ID;")
assert_eq "txn.status=PAID_OUT" "PAID_OUT" "$TSTAT"
LSTAT=$(q "SELECT status FROM listings WHERE id='$L1';")
assert_eq "listing.status=SOLD" "SOLD" "$LSTAT"
SOLD_AT=$(q "SELECT sold_at FROM listings WHERE id='$L1';")
[ -n "$SOLD_AT" ] && assert_eq "listing.sold_at set" "ok" "ok" || assert_eq "listing.sold_at set" "ok" "MISSING"
PAYOUT_LB=$(q "SELECT SUM(CASE direction WHEN 'D' THEN amount ELSE -amount END) FROM ledger_entries WHERE ref_type='PAYOUT' AND ref_id=$TXN_ID;")
assert_eq "PAYOUT ledger balanced" "0" "$PAYOUT_LB"
COMM_LB=$(q "SELECT SUM(CASE direction WHEN 'D' THEN amount ELSE -amount END) FROM ledger_entries WHERE ref_type='COMMISSION' AND ref_id=$TXN_ID;")
assert_eq "COMMISSION ledger balanced" "0" "$COMM_LB"
SP_AMT=$(q "SELECT amount FROM ledger_entries WHERE ref_type='PAYOUT' AND ref_id=$TXN_ID AND account='seller_payout';")
assert_eq "seller_payout amount = $PAYOUT_AMT" "$PAYOUT_AMT" "$SP_AMT"
PR_AMT=$(q "SELECT amount FROM ledger_entries WHERE ref_type='COMMISSION' AND ref_id=$TXN_ID AND account='platform_revenue';")
assert_eq "platform_revenue amount = $COMMISSION" "$COMMISSION" "$PR_AMT"
# Idempotent rerun (same PAYOUT entry exists) → ran=false
R=$(http_auth POST "/api/admin/transactions/$TXN_ID/run-payout" "$TKN_ADMIN" '{}'); B=$(eb "$R")
assert_eq "2nd run-payout ran=false (idempotent)" "false" "$(jget "$B" .data.ran)"

# ── 10. Global ledger invariant ──
echo ""; printf "${c_b}── 10. Global ledger invariant ──${c_0}\n"
GBAL=$(q "SELECT SUM(CASE direction WHEN 'D' THEN amount ELSE -amount END) FROM ledger_entries WHERE ref_id IN ($DEP_ID, $TXN_ID);")
assert_eq "ledger sum (deposit+txn) = 0" "0" "$GBAL"

print_summary "[11] Transactions"
exit $([ $FAIL -eq 0 ] && echo 0 || echo 1)
