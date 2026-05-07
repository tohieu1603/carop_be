#!/usr/bin/env bash
# Phase 06 — Storage & Uploads (S3 / MinIO)
# Bám sát plan 06-storage-uploads.md + spec sheet 04 (RBAC), 06 (Validation),
# 07 (Edge cases), 13 (Security) & 25 (Risks). Test:
#  - Smoke /health; happy sign+PUT; key shape (folder/YYYYMM/ULID.ext); expiresIn=300
#  - Validation: missing/extra field, mime sai, size 0/âm/quá hạn cho TỪNG folder
#  - Per-folder MIME allowlist + size boundary tests
#  - RBAC matrix 5 folder × 5 role
#  - Race: 2 sign cùng params → 2 key khác nhau (ULID, no collision)
#  - Security audit: codebase không có endpoint nhận imageUrl client-supplied
# Yêu cầu: BE ở $BASE; MinIO/R2 up; bucket đã tạo; seed users (01..03,10,20).

set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
source "$SCRIPT_DIR/common.sh"

JQ_BIN="$(command -v jq || true)"
PY_BIN="$(command -v python3 || true)"

clear_rate_limits

jget() {
  local body="$1" path="$2"
  if [ -n "$JQ_BIN" ]; then
    local _r; _r=$(printf '%s' "$body" | "$JQ_BIN" -r "$path" 2>/dev/null)
    [ "$_r" = "null" ] && _r=""
    printf '%s' "$_r"
  elif [ -n "$PY_BIN" ]; then
    "$PY_BIN" -c "import sys,json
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

http() {
  local m=$1 p=$2 b=${3:-}
  if [ -n "$b" ]; then
    curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p" \
      -H "Content-Type: application/json" --data-binary "$b"
  else
    curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p"
  fi
}
http_auth() {
  local m=$1 p=$2 t=$3 b=${4:-}
  if [ -n "$b" ]; then
    curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p" \
      -H "Authorization: Bearer $t" -H "Content-Type: application/json" --data-binary "$b"
  else
    curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p" -H "Authorization: Bearer $t"
  fi
}
extract_status() { printf '%s' "$1" | tail -n 1 | sed 's/--HTTP-STATUS--//'; }
extract_body()   { printf '%s' "$1" | sed '$d'; }

SEED_USER_PWD="${SEED_USER_PWD:-User#2026}"
SEED_ADMIN_PWD="${SEED_ADMIN_PWD:-Admin#2026}"
SEED_SUPER_PWD="${SEED_SUPER_PWD:-SuperAdmin#2026}"
SEED_INSPECTOR_PWD="${SEED_INSPECTOR_PWD:-Inspector#2026}"

login_token() {
  local resp; resp=$(curl -s -X POST "$BASE/api/auth/login" \
    -H "Content-Type: application/json" -d "{\"phone\":\"$1\",\"password\":\"$2\"}")
  jget "$resp" .data.accessToken
}

TKN_BUYER=$(login_token     "84900000020" "$SEED_USER_PWD")
TKN_SELLER=$(login_token    "84900000010" "$SEED_USER_PWD")
TKN_INSPECTOR=$(login_token "84900000003" "$SEED_INSPECTOR_PWD")
TKN_ADMIN=$(login_token     "84900000002" "$SEED_ADMIN_PWD")
TKN_SUPER=$(login_token     "84900000001" "$SEED_SUPER_PWD")

if [ -z "$TKN_SELLER" ] || [ -z "$TKN_BUYER" ] || [ -z "$TKN_ADMIN" ]; then
  printf "${c_fail}Cannot login required seed users — abort phase 06${c_0}\n"
  exit 1
fi

# 0. Smoke
echo ""; printf "${c_b}── 0. Smoke /health → 200 ──${c_0}\n"
HC=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/health")
assert_eq "GET /health 200" "200" "$HC"

# 1. Happy path: sign listing/jpeg/5MB → 200; key shape; expiresIn
echo ""; printf "${c_b}── 1. Sign (seller, listing, jpeg, 5MB) → 200 ──${c_0}\n"
R1=$(http_auth POST /api/upload/sign "$TKN_SELLER" '{"folder":"listing","mime":"image/jpeg","size":5000000}')
S1=$(extract_status "$R1"); B1=$(extract_body "$R1")
assert_eq "sign 200" "200" "$S1"
UPLOAD_URL=$(jget "$B1" .data.uploadUrl); KEY=$(jget "$B1" .data.key); EXPIRES=$(jget "$B1" .data.expiresIn)
[ -n "$UPLOAD_URL" ] && assert_eq "uploadUrl present" "ok" "ok" || assert_eq "uploadUrl present" "ok" "missing"
[ -n "$KEY" ]        && assert_eq "key present" "ok" "ok"        || assert_eq "key present" "ok" "missing"
assert_eq "expiresIn 300" "300" "$EXPIRES"
case "$KEY" in listing/*) assert_eq "key starts with listing/" "ok" "ok" ;;
  *) assert_eq "key starts with listing/" "ok" "BAD: $KEY" ;;
esac
if printf '%s' "$KEY" | grep -Eq '^listing/[0-9]{6}/[0-9A-HJKMNP-TV-Z]{26}\.jpg$'; then
  assert_eq "key shape folder/YYYYMM/ULID.jpg" "ok" "ok"
else
  assert_eq "key shape folder/YYYYMM/ULID.jpg" "ok" "BAD: $KEY"
fi

# 2. PUT bytes → 200
echo ""; printf "${c_b}── 2. PUT bytes lên uploadUrl → 200 ──${c_0}\n"
TMP=$(mktemp -t xengap-upload.XXXXXX)
printf '\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00' > "$TMP"
dd if=/dev/zero bs=1024 count=8 >> "$TMP" 2>/dev/null
SIZE=$(wc -c < "$TMP" | tr -d ' ')
R1B=$(http_auth POST /api/upload/sign "$TKN_SELLER" "{\"folder\":\"listing\",\"mime\":\"image/jpeg\",\"size\":$SIZE}")
UPLOAD_URL=$(jget "$(extract_body "$R1B")" .data.uploadUrl)
HTTP_PUT=$(curl -s -o /dev/null -w '%{http_code}' -X PUT \
  -H "Content-Type: image/jpeg" --data-binary "@$TMP" "$UPLOAD_URL")
assert_in "PUT to S3 ∈ {200}" "$HTTP_PUT" "200"
rm -f "$TMP"

# 3. Validation
echo ""; printf "${c_b}── 3. Validation rules ──${c_0}\n"
R=$(http_auth POST /api/upload/sign "$TKN_SELLER" '{"folder":"listing","mime":"text/html","size":1000}')
assert_eq "listing+text/html → 400" "400" "$(extract_status "$R")"
assert_eq "  code=invalid_mime"     "invalid_mime" "$(jget "$(extract_body "$R")" .error.code)"
R=$(http_auth POST /api/upload/sign "$TKN_SELLER" '{"folder":"listing","mime":"image/jpeg","size":50000000}')
assert_eq "listing 50MB → 400"      "400" "$(extract_status "$R")"
assert_eq "  code=size_exceeded"    "size_exceeded" "$(jget "$(extract_body "$R")" .error.code)"
R=$(http_auth POST /api/upload/sign "$TKN_SELLER" '{"folder":"../../../etc","mime":"image/jpeg","size":1000}')
assert_eq "folder traversal → 400"  "400" "$(extract_status "$R")"
assert_eq "  code=invalid_folder"   "invalid_folder" "$(jget "$(extract_body "$R")" .error.code)"
R=$(http_auth POST /api/upload/sign "$TKN_SELLER" '{"folder":"random","mime":"image/jpeg","size":1000}')
assert_eq "unknown folder → 400"    "400" "$(extract_status "$R")"
R=$(http_auth POST /api/upload/sign "$TKN_SELLER" '{"folder":"listing","mime":"image/jpeg","size":1000,"key":"hax/.."}')
assert_eq "extra field → 400"       "400" "$(extract_status "$R")"
R=$(http_auth POST /api/upload/sign "$TKN_SELLER" '{"folder":"listing","mime":"image/jpeg"}')
assert_eq "missing size → 400"      "400" "$(extract_status "$R")"
R=$(http_auth POST /api/upload/sign "$TKN_SELLER" '{"mime":"image/jpeg","size":1000}')
assert_eq "missing folder → 400"    "400" "$(extract_status "$R")"
R=$(http_auth POST /api/upload/sign "$TKN_SELLER" '{"folder":"listing","size":1000}')
assert_eq "missing mime → 400"      "400" "$(extract_status "$R")"
R=$(http_auth POST /api/upload/sign "$TKN_SELLER" '{"folder":"listing","mime":"image/jpeg","size":0}')
assert_eq "size=0 → 400"            "400" "$(extract_status "$R")"
R=$(http_auth POST /api/upload/sign "$TKN_SELLER" '{"folder":"listing","mime":"image/jpeg","size":-1}')
assert_eq "size=-1 → 400"           "400" "$(extract_status "$R")"
R=$(http_auth POST /api/upload/sign "$TKN_SELLER" '{"folder":"listing","mime":"image/jpeg","size":1.5}')
assert_eq "size=1.5 → 400"          "400" "$(extract_status "$R")"
R=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/upload/sign" \
  -H "Authorization: Bearer $TKN_SELLER" -H "Content-Type: application/json" --data-binary '{not_json')
assert_eq "invalid JSON → 400"      "400" "$R"

# 4. Per-folder MIME allowlist
echo ""; printf "${c_b}── 4. Per-folder MIME allowlist ──${c_0}\n"
R=$(http_auth POST /api/upload/sign "$TKN_SELLER" '{"folder":"listing","mime":"application/pdf","size":1000}')
assert_eq "listing+pdf → 400" "400" "$(extract_status "$R")"
assert_eq "  code=invalid_mime" "invalid_mime" "$(jget "$(extract_body "$R")" .error.code)"
R=$(http_auth POST /api/upload/sign "$TKN_BUYER" '{"folder":"kyc","mime":"application/pdf","size":1000}')
assert_eq "kyc+pdf → 200" "200" "$(extract_status "$R")"
R=$(http_auth POST /api/upload/sign "$TKN_BUYER" '{"folder":"kyc","mime":"image/webp","size":1000}')
assert_eq "kyc+webp → 400" "400" "$(extract_status "$R")"
R=$(http_auth POST /api/upload/sign "$TKN_ADMIN" '{"folder":"blog","mime":"image/gif","size":1000}')
assert_eq "blog+gif (admin) → 200" "200" "$(extract_status "$R")"
R=$(http_auth POST /api/upload/sign "$TKN_BUYER" '{"folder":"avatar","mime":"application/pdf","size":1000}')
assert_eq "avatar+pdf → 400" "400" "$(extract_status "$R")"
if [ -n "$TKN_INSPECTOR" ]; then
  R=$(http_auth POST /api/upload/sign "$TKN_INSPECTOR" '{"folder":"inspection","mime":"application/pdf","size":1000}')
  assert_eq "inspection+pdf → 200" "200" "$(extract_status "$R")"
fi

# 5. Per-folder SIZE boundaries
echo ""; printf "${c_b}── 5. Per-folder SIZE boundaries ──${c_0}\n"
sz_ok() { local lbl=$1 tok=$2 f=$3 s=$4
  local r; r=$(http_auth POST /api/upload/sign "$tok" "{\"folder\":\"$f\",\"mime\":\"image/jpeg\",\"size\":$s}")
  assert_eq "$lbl OK $s → 200" "200" "$(extract_status "$r")"
}
sz_no() { local lbl=$1 tok=$2 f=$3 s=$4
  local r; r=$(http_auth POST /api/upload/sign "$tok" "{\"folder\":\"$f\",\"mime\":\"image/jpeg\",\"size\":$s}")
  assert_eq "$lbl over $s → 400" "400" "$(extract_status "$r")"
  assert_eq "  code=size_exceeded" "size_exceeded" "$(jget "$(extract_body "$r")" .error.code)"
}
sz_ok "listing" "$TKN_SELLER" listing 10485760
sz_no "listing" "$TKN_SELLER" listing 10485761
sz_ok "kyc"     "$TKN_BUYER"  kyc     5242880
sz_no "kyc"     "$TKN_BUYER"  kyc     5242881
sz_ok "blog"    "$TKN_ADMIN"  blog    8388608
sz_no "blog"    "$TKN_ADMIN"  blog    8388609
sz_ok "avatar"  "$TKN_BUYER"  avatar  4194304
sz_no "avatar"  "$TKN_BUYER"  avatar  4194305

# 6. RBAC matrix
echo ""; printf "${c_b}── 6. RBAC matrix (folder × role) ──${c_0}\n"
rbac_check() {
  local lbl=$1 tok=$2 f=$3 m=$4 expect=$5
  if [ -z "$tok" ]; then printf "  ${c_y}skip${c_0} %s\n" "$lbl"; return; fi
  local r s; r=$(http_auth POST /api/upload/sign "$tok" "{\"folder\":\"$f\",\"mime\":\"$m\",\"size\":1000}")
  s=$(extract_status "$r")
  if [ "$expect" = "200" ]; then
    assert_eq "$lbl → 200" "200" "$s"
  else
    assert_eq "$lbl → 403" "403" "$s"
    assert_eq "  code=folder_not_allowed_for_role" "folder_not_allowed_for_role" \
      "$(jget "$(extract_body "$r")" .error.code)"
  fi
}
rbac_check "listing/BUYER"        "$TKN_BUYER"     listing    image/jpeg 403
rbac_check "listing/SELLER"       "$TKN_SELLER"    listing    image/jpeg 200
rbac_check "listing/INSPECTOR"    "$TKN_INSPECTOR" listing    image/jpeg 403
rbac_check "listing/ADMIN"        "$TKN_ADMIN"     listing    image/jpeg 200
rbac_check "listing/SUPER"        "$TKN_SUPER"     listing    image/jpeg 200
rbac_check "blog/BUYER"           "$TKN_BUYER"     blog       image/jpeg 403
rbac_check "blog/SELLER"          "$TKN_SELLER"    blog       image/jpeg 403
rbac_check "blog/INSPECTOR"       "$TKN_INSPECTOR" blog       image/jpeg 403
rbac_check "blog/ADMIN"           "$TKN_ADMIN"     blog       image/jpeg 200
rbac_check "blog/SUPER"           "$TKN_SUPER"     blog       image/jpeg 200
rbac_check "inspection/BUYER"     "$TKN_BUYER"     inspection image/jpeg 403
rbac_check "inspection/SELLER"    "$TKN_SELLER"    inspection image/jpeg 403
rbac_check "inspection/INSPECTOR" "$TKN_INSPECTOR" inspection image/jpeg 200
rbac_check "inspection/ADMIN"     "$TKN_ADMIN"     inspection image/jpeg 200
rbac_check "kyc/BUYER"            "$TKN_BUYER"     kyc        image/jpeg 200
rbac_check "kyc/SELLER"           "$TKN_SELLER"    kyc        image/jpeg 200
rbac_check "kyc/INSPECTOR"        "$TKN_INSPECTOR" kyc        image/jpeg 200
rbac_check "kyc/ADMIN"            "$TKN_ADMIN"     kyc        image/jpeg 200
rbac_check "avatar/BUYER"         "$TKN_BUYER"     avatar     image/jpeg 200
rbac_check "avatar/SELLER"        "$TKN_SELLER"    avatar     image/jpeg 200
rbac_check "avatar/INSPECTOR"     "$TKN_INSPECTOR" avatar     image/jpeg 200
rbac_check "avatar/ADMIN"         "$TKN_ADMIN"     avatar     image/jpeg 200

# 7. AuthN
echo ""; printf "${c_b}── 7. AuthN ──${c_0}\n"
R=$(http POST /api/upload/sign '{"folder":"listing","mime":"image/jpeg","size":1000}')
assert_eq "no auth → 401" "401" "$(extract_status "$R")"
R=$(http_auth POST /api/upload/sign "garbage.jwt.here" '{"folder":"listing","mime":"image/jpeg","size":1000}')
assert_eq "bad token → 401" "401" "$(extract_status "$R")"

# 8. Race: 2 sign cùng tham số → 2 key khác nhau (ULID, no collision)
echo ""; printf "${c_b}── 8. Race — 2 key khác nhau ──${c_0}\n"
RA=$(http_auth POST /api/upload/sign "$TKN_SELLER" '{"folder":"listing","mime":"image/png","size":1000}')
RB=$(http_auth POST /api/upload/sign "$TKN_SELLER" '{"folder":"listing","mime":"image/png","size":1000}')
KA=$(jget "$(extract_body "$RA")" .data.key); KB=$(jget "$(extract_body "$RB")" .data.key)
if [ -n "$KA" ] && [ -n "$KB" ] && [ "$KA" != "$KB" ]; then
  assert_eq "distinct keys" "ok" "ok"
else
  assert_eq "distinct keys" "ok" "COLLIDED ($KA == $KB)"
fi
case "$KA" in *.png) assert_eq "ext=png from mime" "ok" "ok" ;; *) assert_eq "ext=png from mime" "ok" "BAD: $KA" ;; esac

# 9. Security audit — không có endpoint nhận imageUrl/remote_url client-supplied
echo ""; printf "${c_b}── 9. Security audit ──${c_0}\n"
HITS=$(grep -RIn --include='*.ts' -E '\b(imageUrl|image_url|fetchUrl|remote_url|fetchRemote)\b' "$SCRIPT_DIR/../../src" 2>/dev/null \
  | grep -v 'avatar_url\|cover_key\|s3_key' || true)
if [ -z "$HITS" ]; then
  assert_eq "no client-supplied URL fetch" "ok" "ok"
else
  printf "  ${c_fail}HITS:${c_0}\n%s\n" "$HITS"
  assert_eq "no client-supplied URL fetch" "ok" "FOUND"
fi
R=$(http_auth POST /api/upload/sign "$TKN_SELLER" '{"folder":"listing","mime":"image/jpeg","size":1000}')
KEY1=$(jget "$(extract_body "$R")" .data.key)
case "$KEY1" in
  listing/*[0-9A-HJKMNP-TV-Z]*.jpg) assert_eq "key server-generated (ULID)" "ok" "ok" ;;
  *) assert_eq "key server-generated (ULID)" "ok" "BAD: $KEY1" ;;
esac

print_summary "[06] storage uploads"
exit $([ $FAIL -eq 0 ] && echo 0 || echo 1)
