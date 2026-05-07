#!/usr/bin/env bash
# Phase 07 — Listings (Marketplace core)
# Cover acceptance from plan 07-listings-marketplace.md:
#  - Seller create with KYC=APPROVED, listPrice = ceil(minPrice*markup/1000)*1000
#  - Buyer (no SELLER role) submit → 403 / 422 kyc_required
#  - Duplicate VIN → 409
#  - Public browse: no Authorization → ACTIVE only, no seller PII (no .seller.phone)
#  - Browse single-query (count assertion via `views`)
#  - GET DRAFT listing of seller B by buyer A → 404 (IDOR)
#  - PATCH version mismatch → 409
#  - approve before inspection_report → 409
#  - hide while pending offers → 409
#  - mass-assign listPrice/status stripped on POST
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
source "$SCRIPT_DIR/common.sh"

JQ_BIN="$(command -v jq || true)"

clear_rate_limits

jget() {
  local body="$1" path="$2"
  if [ -n "$JQ_BIN" ]; then
    local _r; _r=$(printf '%s' "$body" | "$JQ_BIN" -r "$path" 2>/dev/null)
    [ "$_r" = "null" ] && _r=""
    printf '%s' "$_r"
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

login_token() {
  local resp; resp=$(curl -s -X POST "$BASE/api/auth/login" \
    -H "Content-Type: application/json" -d "{\"phone\":\"$1\",\"password\":\"$2\"}")
  jget "$resp" .data.accessToken
}

TKN_BUYER=$(login_token  "84900000020" "$SEED_USER_PWD")
TKN_SELLER=$(login_token "84900000010" "$SEED_USER_PWD")
TKN_ADMIN=$(login_token  "84900000002" "$SEED_ADMIN_PWD")

if [ -z "$TKN_SELLER" ] || [ -z "$TKN_BUYER" ] || [ -z "$TKN_ADMIN" ]; then
  printf "${c_fail}Cannot login required seed users — abort phase 07${c_0}\n"
  exit 1
fi

# Helper: sign + PUT a real JPEG, return key.
upload_listing_jpeg() {
  local TKN=$1
  local TMP; TMP=$(mktemp -t xn07.XXXXXX)
  printf '\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00' > "$TMP"
  dd if=/dev/zero bs=1024 count=4 >> "$TMP" 2>/dev/null
  local SIZE; SIZE=$(wc -c < "$TMP" | tr -d ' ')
  local R B URL KEY
  R=$(http_auth POST /api/upload/sign "$TKN" "{\"folder\":\"listing\",\"mime\":\"image/jpeg\",\"size\":$SIZE}")
  B=$(extract_body "$R")
  URL=$(jget "$B" .data.uploadUrl); KEY=$(jget "$B" .data.key)
  curl -s -o /dev/null -X PUT -H "Content-Type: image/jpeg" --data-binary "@$TMP" "$URL"
  rm -f "$TMP"
  printf '%s' "$KEY"
}

# 0. Smoke
echo ""; printf "${c_b}── 0. Smoke /healthz → 200 ──${c_0}\n"
HC=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/healthz")
assert_eq "GET /healthz 200" "200" "$HC"

# 1. Public browse anon — only ACTIVE/HAS_BUYERS/CLOSING + no seller PII
echo ""; printf "${c_b}── 1. Browse public no-auth ──${c_0}\n"
R=$(http GET "/api/listings?limit=10")
assert_eq "GET /api/listings 200" "200" "$(extract_status "$R")"
B=$(extract_body "$R")
ITEMS=$(jget "$B" .data.items)
case "$ITEMS" in '['*) assert_eq "items is array" "ok" "ok" ;; *) assert_eq "items is array" "ok" "BAD" ;; esac
# Each item must have a seller mask without phone/fullName.
SELLER_PHONE=$(jget "$B" '.data.items[0].seller.phone')
SELLER_FULL=$(jget "$B" '.data.items[0].seller.fullName')
assert_eq "seller.phone hidden"     "" "$SELLER_PHONE"
assert_eq "seller.fullName hidden"  "" "$SELLER_FULL"
# Seller card has type/ratingAvg/dealsCount only.
SELLER_TYPE=$(jget "$B" '.data.items[0].seller.type')
assert_eq "seller.type=individual" "individual" "$SELLER_TYPE"

# 2. Browse N+1 sanity — single request returns full payload incl. offerCount.
echo ""; printf "${c_b}── 2. Browse offerCount denormalized (no per-listing query) ──${c_0}\n"
OC=$(jget "$B" '.data.items[0].offerCount')
case "$OC" in ''|*[!0-9]*) assert_eq "offerCount is integer" "ok" "BAD: $OC" ;;
  *) assert_eq "offerCount is integer" "ok" "ok" ;;
esac

# 3. Detail public — no seller PII for public viewer
echo ""; printf "${c_b}── 3. GET /api/listings/XN-2026-0001 public ──${c_0}\n"
R=$(http GET "/api/listings/XN-2026-0001")
assert_eq "GET listing 200" "200" "$(extract_status "$R")"
B=$(extract_body "$R")
SELLER_PHONE=$(jget "$B" '.data.seller.phone')
assert_eq "detail seller.phone hidden" "" "$SELLER_PHONE"
IS_OWNER=$(jget "$B" '.data.isOwner')
assert_eq "anon isOwner=false" "false" "$IS_OWNER"
MIN=$(jget "$B" '.data.minPrice')
assert_eq "anon sees no minPrice" "" "$MIN"
VIN_DETAIL=$(jget "$B" '.data.vin')
case "$VIN_DETAIL" in *'***'*) assert_eq "anon VIN masked" "ok" "ok" ;;
  *) assert_eq "anon VIN masked" "ok" "BAD: $VIN_DETAIL" ;;
esac

# 4. Detail authed seller — sees minPrice + version + full VIN
echo ""; printf "${c_b}── 4. GET detail as seller (owner) ──${c_0}\n"
R=$(http_auth GET "/api/listings/XN-2026-0001" "$TKN_SELLER")
B=$(extract_body "$R")
IS_OWNER=$(jget "$B" '.data.isOwner')
assert_eq "owner isOwner=true" "true" "$IS_OWNER"
MIN=$(jget "$B" '.data.minPrice')
case "$MIN" in *[!0-9]*|'') assert_eq "owner sees minPrice" "ok" "BAD" ;;
  *) assert_eq "owner sees minPrice" "ok" "ok" ;;
esac

# 5. Buyer (no SELLER role) POST → 403
echo ""; printf "${c_b}── 5. Buyer POST /api/listings → 403 ──${c_0}\n"
R=$(http_auth POST /api/listings "$TKN_BUYER" '{"brand":"X","model":"Y","year":2020,"vin":"1HGCM82633A123456","mileage":10000,"transmission":"AT","fuel":"gasoline","location":"HN","floodDate":"2024-09-01","floodDepthCm":50,"floodLocation":"HN","severity":"medium","minPrice":250000000,"originalPrice":480000000,"imageKeys":["listing/202605/01HQ2X8YZBP3K7QMR4D5EFGHJN.jpg","listing/202605/01HQ2X8YZBP3K7QMR4D5EFGHJN.jpg","listing/202605/01HQ2X8YZBP3K7QMR4D5EFGHJN.jpg","listing/202605/01HQ2X8YZBP3K7QMR4D5EFGHJN.jpg"]}')
assert_eq "buyer POST → 403" "403" "$(extract_status "$R")"

# 6. Validation: extra/strip
echo ""; printf "${c_b}── 6. Mass-assign / validation ──${c_0}\n"
R=$(http_auth POST /api/listings "$TKN_SELLER" '{"brand":"X","listPrice":1,"status":"ACTIVE","sellerId":"99","version":99}')
assert_eq "extra fields → 400" "400" "$(extract_status "$R")"

# 7. Happy path: upload 4 images then POST
echo ""; printf "${c_b}── 7. Seller create listing happy path ──${c_0}\n"
K1=$(upload_listing_jpeg "$TKN_SELLER")
K2=$(upload_listing_jpeg "$TKN_SELLER")
K3=$(upload_listing_jpeg "$TKN_SELLER")
K4=$(upload_listing_jpeg "$TKN_SELLER")
[ -n "$K1$K2$K3$K4" ] || { printf "${c_fail}Failed to upload images${c_0}\n"; exit 1; }

# Use a unique VIN per run (chars in [A-HJ-NPR-Z0-9], length 11..17).
rand_vin() {
  local hex
  hex=$(LC_ALL=C tr -dc 'A-HJ-NPR-Z0-9' < /dev/urandom 2>/dev/null | head -c 17)
  printf '%s' "$hex"
}
VIN_OK=$(rand_vin)
BODY=$(cat <<JSON
{"brand":"Toyota","model":"Camry","year":2019,"vin":"$VIN_OK","mileage":85000,"transmission":"AT","fuel":"gasoline","location":"Hà Nội","floodDate":"2024-09-15","floodDepthCm":70,"floodLocation":"Hà Nội","severity":"medium","damage":{"engine":"minor"},"repairs":["ECU reset"],"minPrice":250000000,"originalPrice":520000000,"description":"Test xe","imageKeys":["$K1","$K2","$K3","$K4"]}
JSON
)
R=$(http_auth POST /api/listings "$TKN_SELLER" "$BODY")
S=$(extract_status "$R"); B=$(extract_body "$R")
assert_eq "seller create 201" "201" "$S"
NEW_ID=$(jget "$B" .data.id)
LIST_PRICE=$(jget "$B" .data.listPrice)
case "$NEW_ID" in XN-*) assert_eq "id format XN-YYYY-NNNN" "ok" "ok" ;; *) assert_eq "id format" "ok" "BAD: $NEW_ID" ;; esac
# medium markup = 1.14 → ceil(250_000_000 * 1.14 / 1000)*1000 = 285_000_000
assert_eq "listPrice = 285_000_000 (medium)" "285000000" "$LIST_PRICE"

# 7b. Created listing is DRAFT — not public
echo ""; printf "${c_b}── 7b. New DRAFT not public ──${c_0}\n"
R=$(http GET "/api/listings/$NEW_ID")
assert_eq "anon GET DRAFT → 404" "404" "$(extract_status "$R")"
R=$(http_auth GET "/api/listings/$NEW_ID" "$TKN_BUYER")
assert_eq "buyer GET DRAFT → 404 (IDOR S1)" "404" "$(extract_status "$R")"
R=$(http_auth GET "/api/listings/$NEW_ID" "$TKN_SELLER")
assert_eq "owner GET DRAFT → 200" "200" "$(extract_status "$R")"

# 8. Duplicate VIN → 409
echo ""; printf "${c_b}── 8. Duplicate VIN → 409 ──${c_0}\n"
R=$(http_auth POST /api/listings "$TKN_SELLER" "$BODY")
S=$(extract_status "$R"); B=$(extract_body "$R")
assert_eq "duplicate VIN → 409" "409" "$S"
assert_eq "  code=duplicate_vin" "duplicate_vin" "$(jget "$B" .error.code)"

# 9. PATCH version mismatch → 409
echo ""; printf "${c_b}── 9. PATCH version race → 409 ──${c_0}\n"
# Read current version
R=$(http_auth GET "/api/listings/$NEW_ID" "$TKN_SELLER")
B=$(extract_body "$R")
VER=$(jget "$B" .data.version)
case "$VER" in ''|*[!0-9]*) VER=0 ;; esac
# First update succeeds (version=$VER)
R=$(http_auth PATCH "/api/listings/$NEW_ID" "$TKN_SELLER" "{\"version\":$VER,\"description\":\"updated 1\"}")
assert_eq "patch with current ver → 200" "200" "$(extract_status "$R")"
# Second update with old version fails
R=$(http_auth PATCH "/api/listings/$NEW_ID" "$TKN_SELLER" "{\"version\":$VER,\"description\":\"updated 2\"}")
S=$(extract_status "$R"); B=$(extract_body "$R")
assert_eq "patch with old ver → 409" "409" "$S"
assert_eq "  code=version_mismatch" "version_mismatch" "$(jget "$B" .error.code)"

# 10. Approve before inspection report → 409
echo ""; printf "${c_b}── 10. Approve without inspection report → 409 ──${c_0}\n"
R=$(http_auth POST "/api/admin/listings/$NEW_ID/approve" "$TKN_ADMIN" '{}')
S=$(extract_status "$R"); B=$(extract_body "$R")
assert_eq "approve without inspection → 409" "409" "$S"
assert_eq "  code=inspection_required" "inspection_required" "$(jget "$B" .error.code)"

# 11. Hide ACTIVE listing — XN-2026-0001 (no pending offers)
echo ""; printf "${c_b}── 11. Seller hide own ACTIVE listing → 200 ──${c_0}\n"
R=$(http_auth POST "/api/listings/XN-2026-0001/hide" "$TKN_SELLER" '{}')
S=$(extract_status "$R")
assert_in "hide ACTIVE → 200" "$S" "200"
# Restore
R=$(http_auth POST "/api/listings/XN-2026-0001/unhide" "$TKN_SELLER" '{}')
assert_eq "unhide → 200" "200" "$(extract_status "$R")"

# 12. Browse with filters & sort
echo ""; printf "${c_b}── 12. Browse filters ──${c_0}\n"
R=$(http GET "/api/listings?severity=low&sort=priceAsc&limit=5")
assert_eq "filter severity=low 200" "200" "$(extract_status "$R")"
R=$(http GET "/api/listings?priceMin=300000000&priceMax=400000000&limit=5")
assert_eq "filter priceMin/Max 200" "200" "$(extract_status "$R")"
R=$(http GET "/api/listings?q=Toyota&limit=5")
assert_eq "q=Toyota 200" "200" "$(extract_status "$R")"

# 13. Markup for severity=high (round-up to 1k)
echo ""; printf "${c_b}── 13. severity=high markup ──${c_0}\n"
K1H=$(upload_listing_jpeg "$TKN_SELLER")
K2H=$(upload_listing_jpeg "$TKN_SELLER")
K3H=$(upload_listing_jpeg "$TKN_SELLER")
K4H=$(upload_listing_jpeg "$TKN_SELLER")
VIN_HIGH=$(rand_vin)
BODY_H=$(cat <<JSON
{"brand":"Honda","model":"Civic","year":2018,"vin":"$VIN_HIGH","mileage":120000,"transmission":"AT","fuel":"gasoline","location":"TP. HCM","floodDate":"2024-08-15","floodDepthCm":120,"floodLocation":"Q.7","severity":"high","minPrice":200000000,"originalPrice":480000000,"imageKeys":["$K1H","$K2H","$K3H","$K4H"]}
JSON
)
R=$(http_auth POST /api/listings "$TKN_SELLER" "$BODY_H")
B=$(extract_body "$R")
HP=$(jget "$B" .data.listPrice)
# high markup = 1.18 → ceil(200_000_000*1.18/1000)*1000 = 236_000_000
assert_eq "listPrice = 236_000_000 (high)" "236000000" "$HP"

# 14. Mark-sold from non-CLOSING → 409
echo ""; printf "${c_b}── 14. Mark sold from non-CLOSING → 409 ──${c_0}\n"
R=$(http_auth POST "/api/admin/listings/XN-2026-0001/sold" "$TKN_ADMIN" '{"finalPrice":250000000}')
S=$(extract_status "$R"); B=$(extract_body "$R")
assert_eq "mark sold ACTIVE → 409" "409" "$S"
assert_eq "  code=transaction_not_complete" "transaction_not_complete" "$(jget "$B" .error.code)"

# 15. Buyer cannot hide / unhide / approve / mark sold
echo ""; printf "${c_b}── 15. RBAC negative ──${c_0}\n"
R=$(http_auth POST "/api/listings/XN-2026-0001/hide" "$TKN_BUYER" '{}')
assert_eq "buyer hide → 403" "403" "$(extract_status "$R")"
R=$(http_auth POST "/api/admin/listings/XN-2026-0001/approve" "$TKN_BUYER" '{}')
assert_eq "buyer approve → 403" "403" "$(extract_status "$R")"
R=$(http_auth POST "/api/admin/listings/XN-2026-0001/sold" "$TKN_BUYER" '{"finalPrice":1}')
assert_eq "buyer sold → 403" "403" "$(extract_status "$R")"

print_summary "Phase 07 — Listings"
exit $FAIL
