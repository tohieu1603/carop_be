#!/usr/bin/env bash
# Phase 13 — Blog CMS.
# Public list/detail (markdown rendered + sanitized) + admin CRUD.
# Acceptance focus: XSS strip (S14), URL allowlist, slug uniqueness, role gating,
# list payload doesn't include `content`, cache headers.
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
[ "$PSQL_MODE" = "skip" ] && { printf "${c_fail}psql/docker not available — phase-13 needs DB; abort${c_0}\n"; print_summary "[13] Blog"; exit 2; }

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
[ -z "$ADMIN_PHONE" ] && { printf "${c_fail}No seed admin in DB${c_0}\n"; print_summary "[13]"; exit 2; }

ADMIN_TOKEN=$(login_token "$ADMIN_PHONE" "$SEED_ADMIN_PWD")
BUYER_TOKEN=""
[ -n "$BUYER_PHONE" ] && BUYER_TOKEN=$(login_token "$BUYER_PHONE" "$SEED_USER_PWD")
[ -z "$ADMIN_TOKEN" ] && { printf "${c_fail}Admin login failed${c_0}\n"; print_summary "[13]"; exit 2; }

printf "${c_b}== Phase 13 — Blog CMS ==${c_0}\n"

# Clean slate for this test run.
q "DELETE FROM blog_posts WHERE slug LIKE 'test-%' OR slug LIKE 'bai-viet-%'" >/dev/null

# --- 1. Create published post with malicious markdown (S14) ---
XSS_BODY='{
  "title":"Test XSS Post",
  "content":"# Heading\n\n<script>alert(1)</script>\n\n<img src=\"x\" onerror=\"alert(1)\">\n\n![evil](http://169.254.169.254/secret.jpg)\n\n[link](javascript:alert(1))\n\n[ok link](https://xengap.vn/about)\n\nNormal **bold** text.",
  "slug":"test-xss",
  "published":true
}'
CREATE_RESP=$(http_auth POST "/api/admin/blog" "$ADMIN_TOKEN" "$XSS_BODY")
assert_eq "POST /api/admin/blog (xss payload) -> 201" "201" "$(es "$CREATE_RESP")"

# --- 2. Public detail strips dangerous tags/attrs (S14) ---
DETAIL_RESP=$(http_anon GET "/api/blog/test-xss")
assert_eq "GET /api/blog/test-xss -> 200" "200" "$(es "$DETAIL_RESP")"
DETAIL_BODY=$(eb "$DETAIL_RESP")
HTML=$(jget "$DETAIL_BODY" .data.contentHtml)
NO_SCRIPT=1; printf '%s' "$HTML" | grep -qi '<script' && NO_SCRIPT=0
assert_eq "contentHtml: no <script>" "1" "$NO_SCRIPT"
NO_ONERROR=1; printf '%s' "$HTML" | grep -qi 'onerror' && NO_ONERROR=0
assert_eq "contentHtml: no on* attr" "1" "$NO_ONERROR"
NO_JS_HREF=1; printf '%s' "$HTML" | grep -qi 'javascript:' && NO_JS_HREF=0
assert_eq "contentHtml: no javascript: href" "1" "$NO_JS_HREF"
NO_METADATA_IP=1; printf '%s' "$HTML" | grep -q '169.254.169.254' && NO_METADATA_IP=0
assert_eq "contentHtml: blocked AWS metadata host img" "1" "$NO_METADATA_IP"
HAS_OK_LINK=0; printf '%s' "$HTML" | grep -q 'https://xengap.vn/about' && HAS_OK_LINK=1
assert_eq "contentHtml: keeps https link" "1" "$HAS_OK_LINK"
HAS_BOLD=0; printf '%s' "$HTML" | grep -qi '<strong' && HAS_BOLD=1
assert_eq "contentHtml: keeps <strong>" "1" "$HAS_BOLD"

# Cache header on public detail.
CACHE_HDR=$(curl -sD - -o /dev/null "$BASE/api/blog/test-xss" | grep -i '^cache-control:' | tr -d '\r')
HAS_CACHE=0; echo "$CACHE_HDR" | grep -q 'max-age=300' && HAS_CACHE=1
assert_eq "GET /api/blog/:slug Cache-Control max-age=300" "1" "$HAS_CACHE"

# --- 3. Slug taken (P2002 → 409) ---
DUP_RESP=$(http_auth POST "/api/admin/blog" "$ADMIN_TOKEN" "$XSS_BODY")
assert_eq "duplicate slug -> 409" "409" "$(es "$DUP_RESP")"
DUP_CODE=$(jget "$(eb "$DUP_RESP")" .error.code)
assert_eq "error code = slug_taken" "slug_taken" "$DUP_CODE"

# --- 4. RBAC: non-admin blocked from create ---
if [ -n "$BUYER_TOKEN" ]; then
  RBAC_RESP=$(http_auth POST "/api/admin/blog" "$BUYER_TOKEN" \
    '{"title":"x post","content":"hello","published":true}')
  assert_eq "buyer POST /api/admin/blog -> 403" "403" "$(es "$RBAC_RESP")"
fi
RBAC_ANON=$(http_anon POST "/api/admin/blog" '{"title":"x post","content":"hello","published":true}')
assert_eq "anon POST /api/admin/blog -> 401" "401" "$(es "$RBAC_ANON")"

# --- 5. Slug auto-generation from VN title with diacritics ---
AUTO_BODY='{"title":"Bài viết về xe ngập","content":"Nội dung","published":true}'
AUTO_RESP=$(http_auth POST "/api/admin/blog" "$ADMIN_TOKEN" "$AUTO_BODY")
assert_eq "auto slug create -> 201" "201" "$(es "$AUTO_RESP")"
AUTO_SLUG=$(jget "$(eb "$AUTO_RESP")" .data.slug)
assert_eq "slug auto = bai-viet-ve-xe-ngap" "bai-viet-ve-xe-ngap" "$AUTO_SLUG"

# --- 6. Public list excludes content + filters published only ---
LIST_RESP=$(http_anon GET "/api/blog?limit=20")
assert_eq "GET /api/blog -> 200" "200" "$(es "$LIST_RESP")"
LIST_BODY=$(eb "$LIST_RESP")
NO_CONTENT=1
echo "$LIST_BODY" | python3 -c "
import sys,json
data=json.loads(sys.stdin.read())['data']
items=data.get('items',[])
for it in items:
    if 'content' in it:
        print('FAIL'); sys.exit(0)
print('OK')" 2>/dev/null | grep -q OK || NO_CONTENT=0
assert_eq "list payload omits content field" "1" "$NO_CONTENT"

# Cache header on list.
LIST_CACHE_HDR=$(curl -sD - -o /dev/null "$BASE/api/blog?limit=20" | grep -i '^cache-control:' | tr -d '\r')
LIST_HAS_CACHE=0; echo "$LIST_CACHE_HDR" | grep -q 'max-age=300' && LIST_HAS_CACHE=1
assert_eq "GET /api/blog Cache-Control max-age=300" "1" "$LIST_HAS_CACHE"

# --- 7. Unpublish removes from public list ---
POST_ID=$(jget "$(eb "$AUTO_RESP")" .data.id)
UNPUB_RESP=$(http_auth PATCH "/api/admin/blog/$POST_ID" "$ADMIN_TOKEN" '{"published":false}')
assert_eq "PATCH unpublish -> 200" "200" "$(es "$UNPUB_RESP")"
LIST_AFTER=$(http_anon GET "/api/blog?limit=50")
LIST_AFTER_BODY=$(eb "$LIST_AFTER")
SLUG_GONE=1
echo "$LIST_AFTER_BODY" | python3 -c "
import sys,json
data=json.loads(sys.stdin.read())['data']
slugs=[i['slug'] for i in data.get('items',[])]
sys.exit(0 if 'bai-viet-ve-xe-ngap' not in slugs else 1)" 2>/dev/null || SLUG_GONE=0
assert_eq "unpublished post hidden from public list" "1" "$SLUG_GONE"

# Public detail also 404 for unpublished.
DETAIL_404=$(http_anon GET "/api/blog/bai-viet-ve-xe-ngap")
assert_eq "unpublished slug -> 404" "404" "$(es "$DETAIL_404")"

# --- 8. Delete ---
DEL_RESP=$(http_auth DELETE "/api/admin/blog/$POST_ID" "$ADMIN_TOKEN")
assert_eq "DELETE -> 200" "200" "$(es "$DEL_RESP")"
DEL_AGAIN=$(http_auth DELETE "/api/admin/blog/$POST_ID" "$ADMIN_TOKEN")
assert_eq "DELETE again -> 404" "404" "$(es "$DEL_AGAIN")"

# --- 9. Validation: too-short title rejected ---
BAD_RESP=$(http_auth POST "/api/admin/blog" "$ADMIN_TOKEN" \
  '{"title":"hi","content":"x","published":false}')
assert_eq "title too short -> 400" "400" "$(es "$BAD_RESP")"

# Cleanup.
q "DELETE FROM blog_posts WHERE slug LIKE 'test-%' OR slug LIKE 'bai-viet-%'" >/dev/null

print_summary "[13] Blog CMS"
[ "$FAIL" -eq 0 ]
