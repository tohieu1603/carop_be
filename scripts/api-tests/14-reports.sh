#!/usr/bin/env bash
# Phase 14 — Admin Reports & Dashboard.
# Acceptance focus:
#  - GET /api/admin/stats/summary returns CTE-shape data; 60 s Redis cache hit.
#  - GET /api/admin/listings includes top_offer + spread (LATERAL join, S12 fix).
#  - Buyer hitting any /api/admin/* → 403, anon → 401.
#  - POST /api/events ingests an analytics row; partition auto-created for
#    far-future dates (ensure_partition idempotent).
#  - GET /api/admin/stats/funnel returns a daily breakdown over our event types.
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
[ "$PSQL_MODE" = "skip" ] && { printf "${c_fail}psql/docker not available — phase-14 needs DB; abort${c_0}\n"; print_summary "[14] Reports"; exit 2; }

SEED_USER_PWD="${SEED_USER_PWD:-User#2026}"
SEED_ADMIN_PWD="${SEED_ADMIN_PWD:-Admin#2026}"

login_token() {
  local resp
  resp=$(curl -s -X POST "$BASE/api/auth/login" \
    -H "Content-Type: application/json" \
    -d "{\"phone\":\"$1\",\"password\":\"$2\"}")
  jget "$resp" .data.accessToken
}

ADMIN_PHONE=$(q "SELECT phone FROM users WHERE role IN ('ADMIN','SUPER_ADMIN') AND status='ACTIVE' ORDER BY id LIMIT 1")
BUYER_PHONE=$(q "SELECT phone FROM users WHERE role='BUYER' AND status='ACTIVE' ORDER BY id LIMIT 1")
[ -z "$ADMIN_PHONE" ] && { printf "${c_fail}No seed admin in DB${c_0}\n"; print_summary "[14]"; exit 2; }

ADMIN_TOKEN=$(login_token "$ADMIN_PHONE" "$SEED_ADMIN_PWD")
BUYER_TOKEN=""
[ -n "$BUYER_PHONE" ] && BUYER_TOKEN=$(login_token "$BUYER_PHONE" "$SEED_USER_PWD")
[ -z "$ADMIN_TOKEN" ] && { printf "${c_fail}Admin login failed${c_0}\n"; print_summary "[14]"; exit 2; }

printf "${c_b}== Phase 14 — Admin Reports ==${c_0}\n"

# --- 1. Summary endpoint, fresh + cached ---
# Drop the cache so the first call definitively misses Redis.
if command -v redis-cli >/dev/null 2>&1; then
  redis-cli -u "${REDIS_URL:-redis://localhost:6379}" DEL "stats:summary:30d" >/dev/null 2>&1 || true
fi

S1=$(http_auth GET "/api/admin/stats/summary?range=30d" "$ADMIN_TOKEN")
assert_eq "GET /admin/stats/summary?range=30d -> 200" "200" "$(es "$S1")"
S1_BODY=$(eb "$S1")
S1_CACHED=$(jget "$S1_BODY" .data.cached)
assert_eq "summary first call cached=false" "false" "$S1_CACHED"

# Each numeric field is present & shaped like a number/string.
for f in listingsCount offersCount buyersCount gmvPotential gmvRealized; do
  V=$(jget "$S1_BODY" ".data.$f")
  HAS=0; [ -n "$V" ] && HAS=1
  assert_eq "summary has $f" "1" "$HAS"
done

S2=$(http_auth GET "/api/admin/stats/summary?range=30d" "$ADMIN_TOKEN")
S2_CACHED=$(jget "$(eb "$S2")" .data.cached)
assert_eq "summary second call cached=true" "true" "$S2_CACHED"

# Bad range value rejected.
SBAD=$(http_auth GET "/api/admin/stats/summary?range=42d" "$ADMIN_TOKEN")
assert_eq "summary invalid range -> 400" "400" "$(es "$SBAD")"

# --- 2. RBAC for stats endpoints ---
ANON_S=$(http_anon GET "/api/admin/stats/summary")
assert_eq "anon /admin/stats/summary -> 401" "401" "$(es "$ANON_S")"
if [ -n "$BUYER_TOKEN" ]; then
  BUYER_S=$(http_auth GET "/api/admin/stats/summary" "$BUYER_TOKEN")
  assert_eq "buyer /admin/stats/summary -> 403" "403" "$(es "$BUYER_S")"
fi

# --- 3. Admin listings with top_offer + spread ---
AL=$(http_auth GET "/api/admin/listings?limit=10" "$ADMIN_TOKEN")
assert_eq "GET /admin/listings -> 200" "200" "$(es "$AL")"
AL_BODY=$(eb "$AL")
HAS_ITEMS=0; printf '%s' "$AL_BODY" | grep -q '"items"' && HAS_ITEMS=1
assert_eq "admin listings: items[] present" "1" "$HAS_ITEMS"

# Each item must expose listPrice, minPrice, topOffer, spread (S12 mitigation).
ALL_HAVE_FIELDS=$(printf '%s' "$AL_BODY" | python3 -c "
import sys,json
try:
    d=json.loads(sys.stdin.read())['data']['items']
except Exception:
    print('0'); sys.exit(0)
for it in d:
    for f in ('id','listPrice','minPrice','status','offerCount','topOffer','spread'):
        if f not in it:
            print('0'); sys.exit(0)
print('1')" 2>/dev/null)
assert_eq "admin listings: every row has top_offer + spread fields" "1" "$ALL_HAVE_FIELDS"

# Spread invariant: where topOffer is non-null, spread = topOffer - minPrice.
SPREAD_OK=$(printf '%s' "$AL_BODY" | python3 -c "
import sys,json
d=json.loads(sys.stdin.read())['data']['items']
for it in d:
    t=it.get('topOffer'); s=it.get('spread'); m=it.get('minPrice')
    if t is None:
        if s is not None: print('0'); sys.exit(0)
        continue
    if int(s) != int(t)-int(m): print('0'); sys.exit(0)
print('1')" 2>/dev/null)
assert_eq "admin listings: spread = topOffer - minPrice" "1" "$SPREAD_OK"

# Filter accepts status=ACTIVE without 4xx.
AL_F=$(http_auth GET "/api/admin/listings?status=ACTIVE&limit=5" "$ADMIN_TOKEN")
assert_eq "admin listings status=ACTIVE -> 200" "200" "$(es "$AL_F")"

# Existing seller/admin actions on /api/admin/listings/:id/approve still mounted.
APPROVE_NOT_FOUND=$(http_auth POST "/api/admin/listings/XN-9999-0000/approve" "$ADMIN_TOKEN")
assert_in "/admin/listings/:id/approve still routed" "$(es "$APPROVE_NOT_FOUND")" "404" "409" "400"

if [ -n "$BUYER_TOKEN" ]; then
  BUYER_AL=$(http_auth GET "/api/admin/listings" "$BUYER_TOKEN")
  assert_eq "buyer /admin/listings -> 403" "403" "$(es "$BUYER_AL")"
fi

# --- 4. Events ingestion ---
BEFORE=$(q "SELECT count(*) FROM analytics_events WHERE type='page.visit'")
[ -z "$BEFORE" ] && BEFORE=0

EV1=$(http_anon POST "/api/events" '{"type":"page.visit","refType":"page","refId":"home"}')
assert_eq "POST /api/events page.visit -> 202" "202" "$(es "$EV1")"

EV2=$(http_anon POST "/api/events" '{"type":"listing.view","refType":"listing","refId":"XN-2026-0001"}')
assert_eq "POST /api/events listing.view -> 202" "202" "$(es "$EV2")"

# Disallowed type — service drops silently, controller still returns 202.
EV_BAD=$(http_anon POST "/api/events" '{"type":"hax.attempt"}')
assert_eq "POST /api/events unknown type -> 202 (silent drop)" "202" "$(es "$EV_BAD")"

# Strict zod: extra field rejected.
EV_STRICT=$(http_anon POST "/api/events" '{"type":"page.visit","junk":"x"}')
assert_eq "POST /api/events extra field -> 400" "400" "$(es "$EV_STRICT")"

AFTER=$(q "SELECT count(*) FROM analytics_events WHERE type='page.visit'")
GREW=0; [ "${AFTER:-0}" -gt "${BEFORE:-0}" ] && GREW=1
assert_eq "analytics_events grew after ingest" "1" "$GREW"

# --- 5. ensure_partition for far-future date ---
# Pick a month at least 6 months in the future to avoid the bootstrap range.
FUTURE_MONTH=$(q "SELECT to_char((CURRENT_DATE + INTERVAL '8 months')::date, 'YYYY_MM')")
FUTURE_DATE=$(q "SELECT to_char((CURRENT_DATE + INTERVAL '8 months')::date, 'YYYY-MM-DD')")
HAD=$(q "SELECT count(*) FROM pg_class WHERE relname = 'analytics_events_${FUTURE_MONTH}'")
[ -z "$HAD" ] && HAD=0

q "SELECT ensure_partition('${FUTURE_DATE}'::date)" >/dev/null
HAS=$(q "SELECT count(*) FROM pg_class WHERE relname = 'analytics_events_${FUTURE_MONTH}'")
assert_eq "ensure_partition created analytics_events_${FUTURE_MONTH}" "1" "$HAS"

# Insert a row with that future date — partition routing works.
INSERT_OK=$(q "INSERT INTO analytics_events(type, ref_type, ref_id, created_at) VALUES ('page.visit','test','phase14',(timestamp '${FUTURE_DATE} 12:00:00')) RETURNING 1")
assert_eq "insert into far-future partition" "1" "$INSERT_OK"

# Idempotent: calling ensure_partition again does nothing destructive.
q "SELECT ensure_partition('${FUTURE_DATE}'::date)" >/dev/null
HAS2=$(q "SELECT count(*) FROM pg_class WHERE relname = 'analytics_events_${FUTURE_MONTH}'")
assert_eq "ensure_partition idempotent (still 1)" "1" "$HAS2"

# --- 6. Funnel endpoint ---
FROM_DAY=$(q "SELECT to_char((CURRENT_DATE - INTERVAL '7 days')::date, 'YYYY-MM-DD')")
TO_DAY=$(q "SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD')")
FN=$(http_auth GET "/api/admin/stats/funnel?from=${FROM_DAY}&to=${TO_DAY}" "$ADMIN_TOKEN")
assert_eq "GET /admin/stats/funnel -> 200" "200" "$(es "$FN")"
FN_BODY=$(eb "$FN")
IS_LIST=0; printf '%s' "$FN_BODY" | python3 -c "
import sys,json
try:
    d=json.loads(sys.stdin.read())['data']
    print('1' if isinstance(d,list) else '0')
except: print('0')" 2>/dev/null | grep -q '^1' && IS_LIST=1
assert_eq "funnel returns array" "1" "$IS_LIST"

FN_BAD=$(http_auth GET "/api/admin/stats/funnel?from=2026-13-01&to=2026-13-31" "$ADMIN_TOKEN")
assert_eq "funnel bad date -> 400" "400" "$(es "$FN_BAD")"

# --- 7. Rate limit on /api/events (60/IP/min) ---
clear_rate_limits
RL_429=0
for i in $(seq 1 70); do
  CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/events" \
    -H 'Content-Type: application/json' \
    --data-binary '{"type":"page.visit"}')
  if [ "$CODE" = "429" ]; then RL_429=1; break; fi
done
assert_eq "events endpoint rate-limited at >60 req/min" "1" "$RL_429"

# --- Cleanup test rows ---
q "DELETE FROM analytics_events WHERE ref_type='test' AND ref_id='phase14'" >/dev/null

print_summary "[14] Reports"
[ "$FAIL" -eq 0 ]
