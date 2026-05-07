#!/usr/bin/env bash
# Phase 12 — Notifications & Outbox.
# Endpoints: GET /api/me/notifications, POST /api/me/notifications/:id/read,
# POST /api/me/notifications/read-all, GET /api/sse/notifications.
# Plus outbox worker behaviour (atomicity, fan-out, idempotent retry).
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
[ "$PSQL_MODE" = "skip" ] && { printf "${c_fail}psql/docker not available — phase-12 needs DB; abort${c_0}\n"; print_summary "[12] Notifications"; exit 2; }

SEED_USER_PWD="${SEED_USER_PWD:-User#2026}"
SEED_ADMIN_PWD="${SEED_ADMIN_PWD:-Admin#2026}"

login_token() {
  local resp
  resp=$(curl -s -X POST "$BASE/api/auth/login" \
    -H "Content-Type: application/json" \
    -d "{\"phone\":\"$1\",\"password\":\"$2\"}")
  jget "$resp" .data.accessToken
}

# Pick a buyer + admin from seed.
BUYER_PHONE=$(q "SELECT phone FROM users WHERE role='BUYER' AND status='ACTIVE' ORDER BY id LIMIT 1")
ADMIN_PHONE=$(q "SELECT phone FROM users WHERE role IN ('ADMIN','SUPER_ADMIN') AND status='ACTIVE' ORDER BY id LIMIT 1")
[ -z "$BUYER_PHONE" ] && { printf "${c_fail}No seed buyer in DB${c_0}\n"; print_summary "[12]"; exit 2; }
[ -z "$ADMIN_PHONE" ] && { printf "${c_fail}No seed admin${c_0}\n"; print_summary "[12]"; exit 2; }

BUYER_TOKEN=$(login_token "$BUYER_PHONE" "$SEED_USER_PWD")
ADMIN_TOKEN=$(login_token "$ADMIN_PHONE" "$SEED_ADMIN_PWD")
BUYER_ID=$(q "SELECT id FROM users WHERE phone='$BUYER_PHONE'")
[ -z "$BUYER_TOKEN" ] && { printf "${c_fail}Login as buyer failed${c_0}\n"; print_summary "[12]"; exit 2; }

printf "${c_b}== Phase 12 — Notifications & Outbox ==${c_0}\n"

# Reset notification + outbox state for the buyer so assertions are deterministic.
q "DELETE FROM notifications WHERE user_id=$BUYER_ID" >/dev/null
q "UPDATE outbox SET published_at=now() WHERE published_at IS NULL" >/dev/null

# --- 1. Atomicity (S24): rollback drops outbox row ---
# Insert + rollback in one transaction; outbox should be empty afterwards.
ATOMIC_BEFORE=$(q "SELECT count(*) FROM outbox WHERE topic='user.blocked'")
q "BEGIN; INSERT INTO outbox (topic, payload) VALUES ('user.blocked', '{\"userId\":\"$BUYER_ID\"}'::jsonb); ROLLBACK;" >/dev/null
ATOMIC_AFTER=$(q "SELECT count(*) FROM outbox WHERE topic='user.blocked'")
assert_eq "atomic: rollback drops outbox row (S24)" "$ATOMIC_BEFORE" "$ATOMIC_AFTER"

# --- 2. Worker fan-out ---
# Insert an outbox event the worker can map to this user (user.blocked).
q "INSERT INTO outbox (topic, payload) VALUES ('user.blocked', '{\"userId\":\"$BUYER_ID\"}'::jsonb)" >/dev/null
# Worker polls every 2s by default; wait up to 6s.
NOTIF_FOUND=0
for _ in 1 2 3 4 5 6; do
  COUNT=$(q "SELECT count(*) FROM notifications WHERE user_id=$BUYER_ID AND type='user.blocked'")
  if [ "$COUNT" = "1" ]; then NOTIF_FOUND=1; break; fi
  sleep 1
done
assert_eq "worker: notification created within 6s" "1" "$NOTIF_FOUND"

# Outbox row marked published.
UNPUB=$(q "SELECT count(*) FROM outbox WHERE topic='user.blocked' AND published_at IS NULL")
assert_eq "worker: outbox marked published" "0" "$UNPUB"

# --- 3. List endpoint ---
LIST_RESP=$(http_auth GET "/api/me/notifications?limit=10" "$BUYER_TOKEN")
assert_eq "GET /api/me/notifications -> 200" "200" "$(es "$LIST_RESP")"
LIST_BODY=$(eb "$LIST_RESP")
ITEMS_COUNT=$(jget "$LIST_BODY" .data.items | python3 -c "import sys,json
try: print(len(json.loads(sys.stdin.read())))
except: print(0)" 2>/dev/null)
assert_eq "list returns at least 1 item" "1" "$ITEMS_COUNT"
UNREAD=$(jget "$LIST_BODY" .data.unreadCount)
assert_eq "unreadCount = 1" "1" "$UNREAD"

NOTIF_ID=$(jget "$LIST_BODY" .data.items | python3 -c "import sys,json
o=json.loads(sys.stdin.read())
print(o[0]['id'] if o else '')" 2>/dev/null)

# --- 4. unread-only filter ---
UNREAD_RESP=$(http_auth GET "/api/me/notifications?unread=true&limit=10" "$BUYER_TOKEN")
UNREAD_BODY=$(eb "$UNREAD_RESP")
ONLY_UNREAD=$(jget "$UNREAD_BODY" .data.items | python3 -c "import sys,json
o=json.loads(sys.stdin.read())
print(len(o))" 2>/dev/null)
assert_eq "unread filter: 1 item" "1" "$ONLY_UNREAD"

# --- 5. mark read ---
MR_RESP=$(http_auth POST "/api/me/notifications/$NOTIF_ID/read" "$BUYER_TOKEN")
assert_eq "mark read -> 200" "200" "$(es "$MR_RESP")"
READ_AT=$(q "SELECT read_at IS NOT NULL FROM notifications WHERE id=$NOTIF_ID")
assert_eq "DB read_at set" "t" "$READ_AT"

# --- 6. cross-user IDOR — admin can't mark someone else's read state ---
IDOR_RESP=$(http_auth POST "/api/me/notifications/$NOTIF_ID/read" "$ADMIN_TOKEN")
assert_eq "idor: another user gets 404" "404" "$(es "$IDOR_RESP")"

# --- 7. mark-all read (idempotent) ---
q "INSERT INTO notifications (user_id, type, title, body, data) VALUES
  ($BUYER_ID, 'test.bulk', 'a', NULL, '{}'::jsonb),
  ($BUYER_ID, 'test.bulk', 'b', NULL, '{}'::jsonb),
  ($BUYER_ID, 'test.bulk', 'c', NULL, '{}'::jsonb)" >/dev/null
MA_RESP=$(http_auth POST "/api/me/notifications/read-all" "$BUYER_TOKEN")
assert_eq "read-all -> 200" "200" "$(es "$MA_RESP")"
LEFT=$(q "SELECT count(*) FROM notifications WHERE user_id=$BUYER_ID AND read_at IS NULL")
assert_eq "no unread after read-all" "0" "$LEFT"

# --- 8. batch fan-out: one outbox row → many notifications via offer.rejected.batch ---
# Build a synthetic offer.rejected.batch where the listing has a few PENDING-now-REJECTED offers.
# We just probe the dispatcher by inserting an outbox row with empty offerIds → handler returns no notifs but
# row still gets marked published.
q "INSERT INTO outbox (topic, payload) VALUES ('offer.rejected.batch', '{\"listingId\":\"XN-9999-0000\",\"offerIds\":[]}'::jsonb)" >/dev/null
sleep 4
EMPTY_PUB=$(q "SELECT count(*) FROM outbox WHERE topic='offer.rejected.batch' AND payload->>'listingId'='XN-9999-0000' AND published_at IS NULL")
assert_eq "empty-batch outbox row published" "0" "$EMPTY_PUB"

# --- 9. SSE: open stream, push a fresh notification, verify event arrives ---
SSE_FILE=$(mktemp -t sse.XXXXXX)
( curl -sN --max-time 8 -H "Authorization: Bearer $BUYER_TOKEN" "$BASE/api/sse/notifications" >"$SSE_FILE" ) &
SSE_PID=$!
sleep 1
q "INSERT INTO outbox (topic, payload) VALUES ('user.blocked', '{\"userId\":\"$BUYER_ID\"}'::jsonb)" >/dev/null
sleep 5
kill "$SSE_PID" 2>/dev/null || true
wait "$SSE_PID" 2>/dev/null || true
SSE_HIT=0
grep -q '^event: notification' "$SSE_FILE" 2>/dev/null && SSE_HIT=1
assert_eq "SSE delivers notification event" "1" "$SSE_HIT"
rm -f "$SSE_FILE"

# --- 10. Outbox backlog drains to ~0 ---
sleep 2
BACKLOG=$(q "SELECT count(*) FROM outbox WHERE published_at IS NULL")
assert_le "outbox backlog <= 1 after drain" "$BACKLOG" 1

print_summary "[12] Notifications & Outbox"
[ "$FAIL" -eq 0 ]
