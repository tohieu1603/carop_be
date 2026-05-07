#!/usr/bin/env bash
# Phase 10 — Deposits & Escrow (sheet 07 + S8/S9/S18/S23).
# Covers: idempotency on initiate, HMAC-signed webhook, replay-safe processing,
# admin refund, forfeit-overdue job, ledger balance.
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

# Auth + Idempotency-Key in one shot.
http_idem() {
  local m=$1 p=$2 t=$3 idem=$4 b=${5:-}
  if [ -n "$b" ]; then
    curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p" \
      -H "Authorization: Bearer $t" \
      -H "Idempotency-Key: $idem" \
      -H "Content-Type: application/json" --data-binary "$b"
  else
    curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p" \
      -H "Authorization: Bearer $t" \
      -H "Idempotency-Key: $idem" \
      -H "Content-Type: application/json"
  fi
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

if [ "$PSQL_MODE" = "skip" ]; then
  printf "${c_fail}psql/docker not available — phase-10 tests need DB access; abort${c_0}\n"
  print_summary "[10] Deposits"
  exit 2
fi

# Read HMAC secret from .env so the test signs payloads with the same key the
# server expects. Fall back to the dev default if .env is absent.
SECRET="$(grep -E '^PAYMENT_HMAC_SECRET=' "$SCRIPT_DIR/../../.env" 2>/dev/null | head -1 | cut -d= -f2- || true)"
[ -z "$SECRET" ] && SECRET="dev_payment_hmac_secret_change_me"

SEED_USER_PWD="${SEED_USER_PWD:-User#2026}"
SEED_ADMIN_PWD="${SEED_ADMIN_PWD:-Admin#2026}"
login_token() {
  local resp; resp=$(curl -s -X POST "$BASE/api/auth/login" \
    -H "Content-Type: application/json" -d "{\"phone\":\"$1\",\"password\":\"$2\"}")
  jget "$resp" .data.accessToken
}
TKN_BUYER=$(login_token  84900000020 "$SEED_USER_PWD")
TKN_ADMIN=$(login_token  84900000002 "$SEED_ADMIN_PWD")
TKN_SELLER=$(login_token 84900000010 "$SEED_USER_PWD")
[ -z "$TKN_BUYER$TKN_ADMIN$TKN_SELLER" ] && { printf "${c_fail}login fail${c_0}\n"; exit 1; }

L1="XN-2026-0001"   # listPrice = 285_000_000 → deposit = 2_850_000
EXPECTED_DEPOSIT=2850000

# Helper — sign a JSON body using PAYMENT_HMAC_SECRET, return hex.
hmac_sign() {
  local secret="$1" body="$2"
  printf '%s' "$body" | openssl dgst -sha256 -hmac "$secret" -hex 2>/dev/null | awk '{print $NF}'
}

# Helper — build payload + send webhook, returning HTTP code.
post_webhook() {
  local provider="$1" body="$2" sig="$3"
  curl -s -o /tmp/wh.body -w '%{http_code}' -X POST "$BASE/api/webhooks/payment/$provider" \
    -H "X-Signature: $sig" -H "Content-Type: application/json" --data-binary "$body"
}

# UUID v4 (lowercase)
uuid4() {
  python3 -c "import uuid; print(str(uuid.uuid4()))" 2>/dev/null \
    || node -e "console.log(require('crypto').randomUUID())"
}

# ── 0. Smoke + cleanup ──
echo ""; printf "${c_b}── 0. Smoke + cleanup ──${c_0}\n"
HC=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/healthz")
assert_eq "GET /healthz 200" "200" "$HC"
q "DELETE FROM ledger_entries WHERE ref_id IN (SELECT id FROM deposits WHERE listing_id='$L1');" >/dev/null
q "DELETE FROM webhook_events;" >/dev/null
q "DELETE FROM deposits WHERE listing_id='$L1';" >/dev/null
q "DELETE FROM offers WHERE listing_id='$L1';" >/dev/null
q "DELETE FROM transactions WHERE listing_id='$L1';" >/dev/null
q "UPDATE listings SET status='ACTIVE', offer_count=0 WHERE id='$L1';" >/dev/null
assert_eq "psql cleanup ok" "ok" "ok"

# ── 1. RBAC + missing/invalid Idempotency-Key ──
echo ""; printf "${c_b}── 1. RBAC + Idempotency-Key validation ──${c_0}\n"
R=$(http_anon POST "/api/listings/$L1/deposit" '');                 assert_eq "GUEST → 401" "401" "$(es "$R")"
R=$(http_auth POST "/api/listings/$L1/deposit" "$TKN_SELLER" '{}'); assert_eq "SELLER → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/listings/$L1/deposit" "$TKN_ADMIN"  '{}'); assert_eq "ADMIN → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/listings/$L1/deposit" "$TKN_BUYER"  '{}'); S=$(es "$R"); B=$(eb "$R")
assert_eq "BUYER no Idempotency-Key → 400" "400" "$S"
assert_in "  code idempotency_key_required" "$(jget "$B" .error.code)" "idempotency_key_required"
R=$(http_idem POST "/api/listings/$L1/deposit" "$TKN_BUYER" "not-a-uuid" '{}'); S=$(es "$R"); B=$(eb "$R")
assert_eq "BUYER bad UUID → 400" "400" "$S"
assert_in "  code idempotency_key_required" "$(jget "$B" .error.code)" "idempotency_key_required"

# ── 2. Initiate happy path ──
echo ""; printf "${c_b}── 2. Initiate (1% deposit) ──${c_0}\n"
KEY1=$(uuid4)
R=$(http_idem POST "/api/listings/$L1/deposit" "$TKN_BUYER" "$KEY1" '{}')
S=$(es "$R"); B=$(eb "$R")
assert_eq "initiate → 201" "201" "$S"
DID=$(jget "$B" .data.depositId)
DAMT=$(jget "$B" .data.amount)
DURL=$(jget "$B" .data.redirectUrl)
case "$DID" in ''|*[!0-9]*) assert_eq "depositId integer" "ok" "BAD: $DID" ;; *) assert_eq "depositId integer" "ok" "ok" ;; esac
assert_eq "amount = 1% of listPrice" "$EXPECTED_DEPOSIT" "$DAMT"
[ -n "$DURL" ] && assert_eq "redirectUrl present" "ok" "ok" || assert_eq "redirectUrl present" "ok" "MISSING"
DROW=$(q "SELECT COUNT(*) FROM deposits WHERE listing_id='$L1' AND idempotency_key='$KEY1';")
assert_eq "1 deposit row" "1" "$DROW"
GW_REF=$(q "SELECT txn_ref FROM deposits WHERE id=$DID;")
[ -n "$GW_REF" ] && assert_eq "gatewayRef saved" "ok" "ok" || assert_eq "gatewayRef saved" "ok" "MISSING"

# ── 3. Replay same Idempotency-Key → 200, no new row, no new gateway call (S9) ──
echo ""; printf "${c_b}── 3. Idempotency replay (S9) ──${c_0}\n"
R=$(http_idem POST "/api/listings/$L1/deposit" "$TKN_BUYER" "$KEY1" '{}')
S=$(es "$R"); B=$(eb "$R")
assert_eq "replay → 200" "200" "$S"
assert_eq "replay depositId same" "$DID" "$(jget "$B" .data.depositId)"
assert_eq "replay flag" "true" "$(jget "$B" .data.replayed)"
DROW2=$(q "SELECT COUNT(*) FROM deposits WHERE listing_id='$L1';")
assert_eq "still 1 deposit row" "1" "$DROW2"

# ── 4. New idempotency key but active deposit exists → 409 (partial unique) ──
echo ""; printf "${c_b}── 4. Different key while active → 409 ──${c_0}\n"
KEY2=$(uuid4)
R=$(http_idem POST "/api/listings/$L1/deposit" "$TKN_BUYER" "$KEY2" '{}')
S=$(es "$R"); B=$(eb "$R")
assert_eq "duplicate active deposit → 409" "409" "$S"
assert_in "  code duplicate_active_deposit" "$(jget "$B" .error.code)" "duplicate_active_deposit"

# ── 5. Webhook signature wrong → 401 (S18) ──
echo ""; printf "${c_b}── 5. Webhook bad signature → 401 (S18) ──${c_0}\n"
EVT_ID="evt-$(uuid4)"
PAYLOAD=$(printf '{"eventId":"%s","txnRef":"%s","status":"SUCCESS","amount":"%s"}' "$EVT_ID" "$GW_REF" "$EXPECTED_DEPOSIT")
WH_CODE=$(post_webhook vnpay "$PAYLOAD" "deadbeef")
assert_eq "wrong sig → 401" "401" "$WH_CODE"

# ── 6. Webhook valid SUCCESS → 200, deposit HELD, ledger balanced ──
echo ""; printf "${c_b}── 6. Webhook SUCCESS → HELD + ledger ──${c_0}\n"
SIG=$(hmac_sign "$SECRET" "$PAYLOAD")
WH_CODE=$(post_webhook vnpay "$PAYLOAD" "$SIG")
assert_eq "valid sig → 200" "200" "$WH_CODE"
DSTAT=$(q "SELECT status FROM deposits WHERE id=$DID;")
assert_eq "deposit.status=HELD" "HELD" "$DSTAT"
LROWS=$(q "SELECT COUNT(*) FROM ledger_entries WHERE ref_type='DEPOSIT' AND ref_id=$DID;")
assert_eq "ledger entries count = 2" "2" "$LROWS"
LBAL=$(q "SELECT SUM(CASE direction WHEN 'D' THEN amount ELSE -amount END) FROM ledger_entries WHERE ref_type='DEPOSIT' AND ref_id=$DID;")
assert_eq "ledger DEPOSIT posting balanced" "0" "$LBAL"
LACC=$(q "SELECT account FROM ledger_entries WHERE ref_type='DEPOSIT' AND ref_id=$DID AND direction='D';")
assert_eq "  D account = escrow" "escrow" "$LACC"
LACC=$(q "SELECT account FROM ledger_entries WHERE ref_type='DEPOSIT' AND ref_id=$DID AND direction='C';")
assert_eq "  C account = buyer_intent" "buyer_intent" "$LACC"
VIEW_BY=$(q "SELECT view_by FROM deposits WHERE id=$DID;")
[ -n "$VIEW_BY" ] && assert_eq "viewBy set on HELD" "ok" "ok" || assert_eq "viewBy set on HELD" "ok" "MISSING"

# ── 7. Replay webhook (same event_id) → 200, ledger NOT increased (S8) ──
echo ""; printf "${c_b}── 7. Webhook replay → idempotent (S8) ──${c_0}\n"
WH_CODE=$(post_webhook vnpay "$PAYLOAD" "$SIG")
assert_eq "replay → 200" "200" "$WH_CODE"
LROWS2=$(q "SELECT COUNT(*) FROM ledger_entries WHERE ref_type='DEPOSIT' AND ref_id=$DID;")
assert_eq "ledger entries still = 2" "2" "$LROWS2"

# ── 8. Refund flow ──
echo ""; printf "${c_b}── 8. Admin refund → REFUNDING → REFUND_OK → REFUNDED ──${c_0}\n"
R=$(http_auth POST "/api/admin/deposits/$DID/refund" "$TKN_ADMIN" '{"reason":"short"}')
assert_eq "reason<10 → 400" "400" "$(es "$R")"
R=$(http_anon POST "/api/admin/deposits/$DID/refund" '{"reason":"customer_no_show_full_refund"}')
assert_eq "ANON → 401" "401" "$(es "$R")"
R=$(http_auth POST "/api/admin/deposits/$DID/refund" "$TKN_BUYER" '{"reason":"customer_no_show_full_refund"}')
assert_eq "BUYER → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/admin/deposits/$DID/refund" "$TKN_ADMIN" '{"reason":"car_does_not_match_listing"}')
S=$(es "$R"); B=$(eb "$R")
assert_eq "ADMIN refund → 200" "200" "$S"
assert_eq "  status=REFUNDING" "REFUNDING" "$(jget "$B" .data.status)"
DSTAT=$(q "SELECT status FROM deposits WHERE id=$DID;")
assert_eq "DB status=REFUNDING" "REFUNDING" "$DSTAT"

# Send REFUND_OK webhook → REFUNDED.
EVT_ID2="evt-$(uuid4)"
PAYLOAD2=$(printf '{"eventId":"%s","txnRef":"%s","status":"REFUND_OK","amount":"%s"}' "$EVT_ID2" "$GW_REF" "$EXPECTED_DEPOSIT")
SIG2=$(hmac_sign "$SECRET" "$PAYLOAD2")
WH_CODE=$(post_webhook vnpay "$PAYLOAD2" "$SIG2")
assert_eq "REFUND_OK webhook → 200" "200" "$WH_CODE"
DSTAT=$(q "SELECT status FROM deposits WHERE id=$DID;")
assert_eq "deposit.status=REFUNDED" "REFUNDED" "$DSTAT"
LROWS3=$(q "SELECT COUNT(*) FROM ledger_entries WHERE ref_id=$DID;")
assert_eq "ledger total entries = 4 (2 DEPOSIT + 2 REFUND)" "4" "$LROWS3"
LBAL=$(q "SELECT SUM(CASE direction WHEN 'D' THEN amount ELSE -amount END) FROM ledger_entries WHERE ref_id=$DID;")
assert_eq "ledger sum across all entries = 0" "0" "$LBAL"

# ── 9. Forfeit-overdue job ──
echo ""; printf "${c_b}── 9. Forfeit-overdue job → FORFEITED + revenue ──${c_0}\n"
# Create a fresh HELD deposit, backdate its viewBy past the cutoff, then run the job.
KEY3=$(uuid4)
R=$(http_idem POST "/api/listings/$L1/deposit" "$TKN_BUYER" "$KEY3" '{}')
S=$(es "$R"); B=$(eb "$R")
assert_eq "second initiate (after refund) → 201" "201" "$S"
DID2=$(jget "$B" .data.depositId)
GW_REF2=$(q "SELECT txn_ref FROM deposits WHERE id=$DID2;")

EVT_ID3="evt-$(uuid4)"
PAYLOAD3=$(printf '{"eventId":"%s","txnRef":"%s","status":"SUCCESS","amount":"%s"}' "$EVT_ID3" "$GW_REF2" "$EXPECTED_DEPOSIT")
SIG3=$(hmac_sign "$SECRET" "$PAYLOAD3")
WH_CODE=$(post_webhook vnpay "$PAYLOAD3" "$SIG3")
assert_eq "second SUCCESS webhook → 200" "200" "$WH_CODE"

q "UPDATE deposits SET view_by = now() - interval '4 days' WHERE id=$DID2;" >/dev/null

R=$(http_auth POST "/api/admin/deposits/jobs/forfeit-overdue" "$TKN_ADMIN" '{}')
S=$(es "$R"); B=$(eb "$R")
assert_eq "run job → 200" "200" "$S"
CNT=$(jget "$B" .data.count)
case "$CNT" in ''|*[!0-9]*) assert_eq "job count integer" "ok" "BAD: $CNT" ;; *) [ "$CNT" -ge 1 ] && assert_eq "≥1 forfeited" "ok" "ok" || assert_eq "≥1 forfeited" "ok" "BAD: $CNT" ;; esac

DSTAT=$(q "SELECT status FROM deposits WHERE id=$DID2;")
assert_eq "deposit.status=FORFEITED" "FORFEITED" "$DSTAT"
REV_ROWS=$(q "SELECT COUNT(*) FROM ledger_entries WHERE ref_type='FORFEIT' AND ref_id=$DID2 AND account='platform_revenue';")
assert_eq "platform_revenue ledger entry exists" "1" "$REV_ROWS"

# ── 10. Global ledger invariant: sum across all accounts = 0 ──
echo ""; printf "${c_b}── 10. Global ledger invariant ──${c_0}\n"
GBAL=$(q "SELECT SUM(CASE direction WHEN 'D' THEN amount ELSE -amount END) FROM ledger_entries;")
assert_eq "ledger global sum = 0" "0" "$GBAL"

print_summary "[10] Deposits"
exit $([ $FAIL -eq 0 ] && echo 0 || echo 1)
