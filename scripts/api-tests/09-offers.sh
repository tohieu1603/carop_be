#!/usr/bin/env bash
# Phase 09 — Offers (sheet 06-Offers + 04-RBAC + 13-Security S6/S17)
# 7 endpoints: create, my-offers, seller-view masked, admin-list, withdraw, admin-accept, admin-reject.
# Race condition (concurrent admin-accept) → 09-offers-race.sh.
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
jhas() {
  local body="$1" path="$2"
  if [ -n "$JQ_BIN" ]; then
    printf '%s' "$body" | "$JQ_BIN" -r "($path) // null | tostring | if . == \"null\" then \"false\" else \"true\" end" 2>/dev/null
  else
    python3 -c "import sys,json
try: o=json.loads(sys.argv[1])
except: print('false'); sys.exit(0)
p=sys.argv[2].lstrip('.'); c=o; ok=True
for k in p.split('.'):
 if k=='': continue
 if isinstance(c,dict) and k in c: c=c[k]
 else: ok=False; break
print('true' if ok and c is not None else 'false')" "$body" "$path"
  fi
}

http() {
  local m=$1 p=$2 b=${3:-}
  if [ -n "$b" ]; then curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p" -H "Content-Type: application/json" --data-binary "$b"
  else curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p"; fi
}
http_auth() {
  local m=$1 p=$2 t=$3 b=${4:-}
  if [ -n "$b" ]; then curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p" -H "Authorization: Bearer $t" -H "Content-Type: application/json" --data-binary "$b"
  else curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p" -H "Authorization: Bearer $t"; fi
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

SEED_USER_PWD="${SEED_USER_PWD:-User#2026}"
SEED_ADMIN_PWD="${SEED_ADMIN_PWD:-Admin#2026}"
SEED_INSPECTOR_PWD="${SEED_INSPECTOR_PWD:-Inspector#2026}"
login_token() {
  local resp; resp=$(curl -s -X POST "$BASE/api/auth/login" \
    -H "Content-Type: application/json" -d "{\"phone\":\"$1\",\"password\":\"$2\"}")
  jget "$resp" .data.accessToken
}
TKN_BUYER=$(login_token  84900000020 "$SEED_USER_PWD")
TKN_SELLER=$(login_token 84900000010 "$SEED_USER_PWD")
TKN_ADMIN=$(login_token  84900000002 "$SEED_ADMIN_PWD")
TKN_INSP=$(login_token   84900000003 "$SEED_INSPECTOR_PWD")
[ -z "$TKN_BUYER$TKN_SELLER$TKN_ADMIN$TKN_INSP" ] && { printf "${c_fail}login fail${c_0}\n"; exit 1; }

L1="XN-2026-0001"   # listPrice 285_000_000, minOffer = 171_000_000
L2="XN-2026-0002"   # listPrice 355_000_000, minOffer = 213_000_000

echo ""; printf "${c_b}── 0. Smoke + cleanup ──${c_0}\n"
HC=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/healthz")
assert_eq "GET /healthz 200" "200" "$HC"
if [ "$PSQL_MODE" != "skip" ]; then
  q "DELETE FROM transactions WHERE listing_id IN ('$L1','$L2');" >/dev/null
  q "DELETE FROM offers WHERE listing_id IN ('$L1','$L2');" >/dev/null
  q "UPDATE listings SET status='ACTIVE', offer_count=0 WHERE id IN ('$L1','$L2');" >/dev/null
  assert_eq "psql cleanup ok" "ok" "ok"
else
  printf "  ${c_y}WARN no psql — re-runs may flake on already_offered_pending${c_0}\n"
fi

echo ""; printf "${c_b}── 1. Validation + mass-assign strip ──${c_0}\n"
R=$(http_auth POST "/api/listings/$L1/offers" "$TKN_BUYER" '{"amount":250000000,"status":"ACCEPTED","buyerId":"99","decidedAt":"2026-01-01T00:00:00Z"}')
S=$(es "$R"); B=$(eb "$R")
assert_in "mass-assign extras → 400 or 201(stripped)" "$S" "400" "201"
if [ "$S" = "201" ]; then
  assert_eq "  status defaulted PENDING" "PENDING" "$(jget "$B" .data.status)"
  [ "$PSQL_MODE" != "skip" ] && q "DELETE FROM offers WHERE listing_id='$L1'; UPDATE listings SET status='ACTIVE', offer_count=0 WHERE id='$L1';" >/dev/null
fi
R=$(http_auth POST "/api/listings/$L1/offers" "$TKN_BUYER" '{"message":"hi"}'); assert_eq "missing amount → 400" "400" "$(es "$R")"
R=$(http_auth POST "/api/listings/$L1/offers" "$TKN_BUYER" '{"amount":0}');     assert_eq "amount=0 → 400" "400" "$(es "$R")"
R=$(http_auth POST "/api/listings/$L1/offers" "$TKN_BUYER" '{"amount":-1}');    assert_eq "amount<0 → 400" "400" "$(es "$R")"
LONG=$(python3 -c "print('A'*501)")
R=$(http_auth POST "/api/listings/$L1/offers" "$TKN_BUYER" "{\"amount\":250000000,\"message\":\"$LONG\"}")
assert_eq "message>500 → 400" "400" "$(es "$R")"
R=$(curl -s -w '\n--HTTP-STATUS--%{http_code}' -X POST "$BASE/api/listings/$L1/offers" \
  -H "Authorization: Bearer $TKN_BUYER" -H "Content-Type: application/json" --data-binary 'not-json')
assert_eq "invalid JSON → 400" "400" "$(es "$R")"

echo ""; printf "${c_b}── 2. Listing state (404 / listing_not_open) ──${c_0}\n"
R=$(http_auth POST "/api/listings/XN-9999-9999/offers" "$TKN_BUYER" '{"amount":250000000}')
assert_eq "non-existent listing → 404" "404" "$(es "$R")"
if [ "$PSQL_MODE" != "skip" ]; then
  q "UPDATE listings SET status='HIDDEN' WHERE id='$L2';" >/dev/null
  R=$(http_auth POST "/api/listings/$L2/offers" "$TKN_BUYER" '{"amount":250000000}')
  S=$(es "$R"); B=$(eb "$R")
  assert_eq "HIDDEN → 409" "409" "$S"
  assert_in "  code listing_not_open" "$(jget "$B" .error.code)" "listing_not_open"
  q "UPDATE listings SET status='ACTIVE' WHERE id='$L2';" >/dev/null
fi

echo ""; printf "${c_b}── 3. Buyer create offer (happy path) ──${c_0}\n"
R=$(http_auth POST "/api/listings/$L1/offers" "$TKN_BUYER" '{"amount":270000000,"message":"em có thiện chí"}')
S=$(es "$R"); B=$(eb "$R")
assert_eq "create offer → 201" "201" "$S"
OID1=$(jget "$B" .data.id)
case "$OID1" in ''|*[!0-9]*) assert_eq "offer.id integer" "ok" "BAD: $OID1" ;; *) assert_eq "offer.id integer" "ok" "ok" ;; esac
assert_eq "status=PENDING" "PENDING" "$(jget "$B" .data.status)"
R=$(http_auth GET "/api/listings/$L1" "$TKN_SELLER"); B=$(eb "$R")
assert_in "listing flips" "$(jget "$B" .data.status)" "HAS_BUYERS" "ACTIVE"
OC=$(jget "$B" .data.offerCount)
case "$OC" in ''|*[!0-9]*) assert_eq "offerCount integer" "ok" "BAD: $OC" ;; *) [ "$OC" -ge 1 ] && assert_eq "offerCount ≥ 1" "ok" "ok" || assert_eq "offerCount ≥ 1" "ok" "BAD: $OC" ;; esac

echo ""; printf "${c_b}── 4. amount_out_of_range on L2 ──${c_0}\n"
R=$(http_auth POST "/api/listings/$L2/offers" "$TKN_BUYER" '{"amount":212000000}')
S=$(es "$R"); B=$(eb "$R")
assert_eq "amount<60% → 422" "422" "$S"
assert_in "  code amount_out_of_range" "$(jget "$B" .error.code)" "amount_out_of_range"
R=$(http_auth POST "/api/listings/$L2/offers" "$TKN_BUYER" '{"amount":355000001}')
S=$(es "$R"); B=$(eb "$R")
assert_eq "amount>listPrice → 422" "422" "$S"
assert_in "  code amount_out_of_range" "$(jget "$B" .error.code)" "amount_out_of_range"

echo ""; printf "${c_b}── 5. Already offered (partial unique) ──${c_0}\n"
R=$(http_auth POST "/api/listings/$L1/offers" "$TKN_BUYER" '{"amount":250000000}')
S=$(es "$R"); B=$(eb "$R")
assert_eq "duplicate PENDING → 409" "409" "$S"
assert_in "  code already_offered_pending" "$(jget "$B" .error.code)" "already_offered_pending"

echo ""; printf "${c_b}── 6. RBAC POST /offers ──${c_0}\n"
R=$(http POST "/api/listings/$L2/offers" '{"amount":230000000}'); assert_eq "GUEST → 401" "401" "$(es "$R")"
R=$(http_auth POST "/api/listings/$L2/offers" "$TKN_SELLER" '{"amount":230000000}'); assert_eq "SELLER → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/listings/$L2/offers" "$TKN_INSP"   '{"amount":230000000}'); assert_eq "INSPECTOR → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/listings/$L2/offers" "$TKN_ADMIN"  '{"amount":230000000}'); assert_eq "ADMIN → 403" "403" "$(es "$R")"

echo ""; printf "${c_b}── 7. GET /api/me/offers ──${c_0}\n"
R=$(http GET "/api/me/offers"); assert_eq "GUEST → 401" "401" "$(es "$R")"
R=$(http_auth GET "/api/me/offers" "$TKN_SELLER"); assert_in "SELLER → 403/200" "$(es "$R")" "403" "200"
R=$(http_auth GET "/api/me/offers" "$TKN_BUYER"); S=$(es "$R"); B=$(eb "$R")
assert_eq "BUYER → 200" "200" "$S"
case "$(jget "$B" .data.items)" in '['*) assert_eq "items array" "ok" "ok" ;; *) assert_eq "items array" "ok" "BAD" ;; esac
assert_eq "items[0].listing.brand present" "true" "$(jhas "$B" '.data.items[0].listing.brand')"
assert_eq "items[0].listing.seller.phone hidden" "" "$(jget "$B" '.data.items[0].listing.seller.phone')"

echo ""; printf "${c_b}── 8. /seller-view (PII mask, S17) ──${c_0}\n"
R=$(http GET "/api/listings/$L1/offers/seller-view"); assert_eq "ANON → 401" "401" "$(es "$R")"
R=$(http_auth GET "/api/listings/$L1/offers/seller-view" "$TKN_BUYER"); assert_eq "BUYER → 403" "403" "$(es "$R")"
R=$(http_auth GET "/api/listings/$L1/offers/seller-view" "$TKN_INSP");  assert_eq "INSPECTOR → 403" "403" "$(es "$R")"
R=$(http_auth GET "/api/listings/$L1/offers/seller-view" "$TKN_SELLER"); S=$(es "$R"); B=$(eb "$R")
assert_eq "SELLER (owner) → 200" "200" "$S"
TOPAMT=$(jget "$B" .data.topAmount); CNT=$(jget "$B" .data.count)
case "$TOPAMT" in ''|*[!0-9]*) assert_eq "topAmount integer" "ok" "BAD: $TOPAMT" ;; *) assert_eq "topAmount integer" "ok" "ok" ;; esac
case "$CNT"    in ''|*[!0-9]*) assert_eq "count integer" "ok" "BAD: $CNT" ;; *) assert_eq "count integer" "ok" "ok" ;; esac
assert_eq "items[0].buyerId NOT exposed (S17)" "false" "$(jhas "$B" '.data.items[0].buyerId')"
assert_eq "items[0].buyer NOT exposed (S17)"   "false" "$(jhas "$B" '.data.items[0].buyer')"
assert_eq "items[0].message NOT exposed (S17)" "false" "$(jhas "$B" '.data.items[0].message')"
assert_eq "items[0].amount present" "true" "$(jhas "$B" '.data.items[0].amount')"

echo ""; printf "${c_b}── 9. Admin offers list (full) ──${c_0}\n"
R=$(http GET "/api/admin/listings/$L1/offers"); assert_eq "ANON → 401" "401" "$(es "$R")"
R=$(http_auth GET "/api/admin/listings/$L1/offers" "$TKN_BUYER");  assert_eq "BUYER → 403" "403" "$(es "$R")"
R=$(http_auth GET "/api/admin/listings/$L1/offers" "$TKN_SELLER"); assert_eq "SELLER → 403" "403" "$(es "$R")"
R=$(http_auth GET "/api/admin/listings/$L1/offers" "$TKN_ADMIN"); S=$(es "$R"); B=$(eb "$R")
assert_eq "ADMIN → 200" "200" "$S"
HBI=$(jhas "$B" '.data.items[0].buyerId'); HBO=$(jhas "$B" '.data.items[0].buyer')
case "$HBI$HBO" in *true*) assert_eq "admin sees buyer info" "ok" "ok" ;; *) assert_eq "admin sees buyer info" "ok" "BAD" ;; esac

echo ""; printf "${c_b}── 10. Withdraw ──${c_0}\n"
R=$(http POST "/api/offers/$OID1/withdraw");                      assert_eq "ANON → 401" "401" "$(es "$R")"
R=$(http_auth POST "/api/offers/$OID1/withdraw" "$TKN_SELLER" '{}'); assert_eq "SELLER → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/offers/$OID1/withdraw" "$TKN_ADMIN" '{}');  assert_in "ADMIN → 403/409" "$(es "$R")" "403" "409"
R=$(http_auth POST "/api/offers/$OID1/withdraw" "$TKN_BUYER" '{}'); S=$(es "$R")
assert_eq "BUYER own PENDING → 200" "200" "$S"
R=$(http_auth GET "/api/me/offers" "$TKN_BUYER"); B=$(eb "$R")
if [ -n "$JQ_BIN" ]; then ST=$(printf '%s' "$B" | "$JQ_BIN" -r ".data.items[] | select(.id|tostring == \"$OID1\") | .status" | head -1)
else ST=$(python3 -c "import sys,json; o=json.loads(sys.argv[1]); print(next((str(i.get('status')) for i in o.get('data',{}).get('items',[]) if str(i.get('id'))==sys.argv[2]),''))" "$B" "$OID1"); fi
assert_eq "withdrawn status=WITHDRAWN" "WITHDRAWN" "$ST"
R=$(http_auth POST "/api/offers/$OID1/withdraw" "$TKN_BUYER" '{}'); S=$(es "$R"); B=$(eb "$R")
assert_eq "withdraw again → 409" "409" "$S"
assert_in "  code not_pending" "$(jget "$B" .error.code)" "not_pending"

echo ""; printf "${c_b}── 11. Admin reject ──${c_0}\n"
R=$(http_auth POST "/api/listings/$L1/offers" "$TKN_BUYER" '{"amount":260000000,"message":"resubmit"}')
S=$(es "$R"); B=$(eb "$R")
assert_eq "create 2nd offer post-withdraw → 201" "201" "$S"
OID2=$(jget "$B" .data.id)
R=$(http_auth POST "/api/admin/offers/$OID2/reject" "$TKN_ADMIN" '{}'); assert_eq "no reason → 400" "400" "$(es "$R")"
R=$(http_auth POST "/api/admin/offers/$OID2/reject" "$TKN_ADMIN" '{"reason":"short"}'); assert_eq "reason<10 → 400" "400" "$(es "$R")"
R=$(http POST "/api/admin/offers/$OID2/reject" '{"reason":"khong_dung_chinh_sach"}'); assert_eq "ANON → 401" "401" "$(es "$R")"
R=$(http_auth POST "/api/admin/offers/$OID2/reject" "$TKN_BUYER"  '{"reason":"khong_dung_chinh_sach"}'); assert_eq "BUYER → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/admin/offers/$OID2/reject" "$TKN_SELLER" '{"reason":"khong_dung_chinh_sach"}'); assert_eq "SELLER → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/admin/offers/$OID2/reject" "$TKN_ADMIN"  '{"reason":"khong_dung_chinh_sach_san_giao_dich"}'); assert_eq "ADMIN PENDING → 200" "200" "$(es "$R")"
R=$(http_auth POST "/api/admin/offers/$OID2/reject" "$TKN_ADMIN"  '{"reason":"khong_dung_chinh_sach_san_giao_dich"}'); S=$(es "$R"); B=$(eb "$R")
assert_eq "reject again → 409" "409" "$S"
assert_in "  code not_pending" "$(jget "$B" .error.code)" "not_pending"

echo ""; printf "${c_b}── 12. Admin accept ──${c_0}\n"
R=$(http_auth POST "/api/listings/$L1/offers" "$TKN_BUYER" '{"amount":275000000,"message":"final"}')
S=$(es "$R"); B=$(eb "$R")
assert_eq "create 3rd offer post-reject → 201" "201" "$S"
OID3=$(jget "$B" .data.id)
R=$(http POST "/api/admin/offers/$OID3/accept" '{}'); assert_eq "ANON → 401" "401" "$(es "$R")"
R=$(http_auth POST "/api/admin/offers/$OID3/accept" "$TKN_BUYER"  '{}'); assert_eq "BUYER → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/admin/offers/$OID3/accept" "$TKN_SELLER" '{}'); assert_eq "SELLER → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/admin/offers/$OID3/accept" "$TKN_INSP"   '{}'); assert_eq "INSPECTOR → 403" "403" "$(es "$R")"
R=$(http_auth POST "/api/admin/offers/$OID3/accept" "$TKN_ADMIN"  '{}'); assert_eq "ADMIN PENDING → 200" "200" "$(es "$R")"
R=$(http_auth GET "/api/listings/$L1" "$TKN_SELLER"); B=$(eb "$R")
assert_eq "listing.status=CLOSING" "CLOSING" "$(jget "$B" .data.status)"
if [ "$PSQL_MODE" != "skip" ]; then
  TXN_ROW=$(q "SELECT status FROM transactions WHERE offer_id=$OID3;")
  assert_in "transactions skeleton exists" "$TXN_ROW" "PENDING_BALANCE" "BALANCE_HELD"
fi
R=$(http_auth POST "/api/admin/offers/$OID3/accept" "$TKN_ADMIN" '{}'); S=$(es "$R"); B=$(eb "$R")
assert_eq "accept again → 409" "409" "$S"
assert_in "  code not_pending" "$(jget "$B" .error.code)" "not_pending"
R=$(http_auth POST "/api/listings/$L1/offers" "$TKN_BUYER" '{"amount":270000000}')
S=$(es "$R"); B=$(eb "$R")
assert_eq "offer on CLOSING → 409" "409" "$S"
assert_in "  code listing_not_open" "$(jget "$B" .error.code)" "listing_not_open"

print_summary "[09] Offers"
exit $([ $FAIL -eq 0 ] && echo 0 || echo 1)
