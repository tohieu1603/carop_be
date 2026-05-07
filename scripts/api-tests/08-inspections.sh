#!/usr/bin/env bash
# Phase 08 — Inspections
# Cover acceptance from plan 08-inspections.md:
#  - Seller submit listing (phase 07) → inspector sees PENDING request
#  - 2 inspector concurrent claim → exactly 1 success (S7)
#  - Submit report by un-assigned inspector → 403 not_assigned
#  - approved=true → listing flips to ACTIVE (verifiable via GET /api/listings/:id)
#  - approved=false → listing → INSPECTION_REJECTED
#  - GET /api/listings/:id/inspection → no inspector PII
#  - List pending response items don't include `images`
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
SEED_INSPECTOR_PWD="${SEED_INSPECTOR_PWD:-Inspector#2026}"

login_token() {
  local resp; resp=$(curl -s -X POST "$BASE/api/auth/login" \
    -H "Content-Type: application/json" -d "{\"phone\":\"$1\",\"password\":\"$2\"}")
  jget "$resp" .data.accessToken
}

TKN_BUYER=$(login_token  "84900000020" "$SEED_USER_PWD")
TKN_SELLER=$(login_token "84900000010" "$SEED_USER_PWD")
TKN_ADMIN=$(login_token  "84900000002" "$SEED_ADMIN_PWD")
TKN_INSP=$(login_token   "84900000003" "$SEED_INSPECTOR_PWD")

if [ -z "$TKN_SELLER" ] || [ -z "$TKN_INSP" ] || [ -z "$TKN_ADMIN" ] || [ -z "$TKN_BUYER" ]; then
  printf "${c_fail}Cannot login required seed users — abort phase 08${c_0}\n"
  exit 1
fi

# Helper: sign + PUT a JPEG, return key. Used by listing image and inspection
# evidence (folder=listing for listing images; folder=inspection for evidence).
upload_jpeg_to() {
  local TKN=$1 FOLDER=$2
  local TMP; TMP=$(mktemp -t xn08.XXXXXX)
  printf '\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00' > "$TMP"
  dd if=/dev/zero bs=1024 count=4 >> "$TMP" 2>/dev/null
  local SIZE; SIZE=$(wc -c < "$TMP" | tr -d ' ')
  local R B URL KEY
  R=$(http_auth POST /api/upload/sign "$TKN" "{\"folder\":\"$FOLDER\",\"mime\":\"image/jpeg\",\"size\":$SIZE}")
  B=$(extract_body "$R")
  URL=$(jget "$B" .data.uploadUrl); KEY=$(jget "$B" .data.key)
  curl -s -o /dev/null -X PUT -H "Content-Type: image/jpeg" --data-binary "@$TMP" "$URL"
  rm -f "$TMP"
  printf '%s' "$KEY"
}

rand_vin() {
  LC_ALL=C tr -dc 'A-HJ-NPR-Z0-9' < /dev/urandom 2>/dev/null | head -c 17
}

create_draft_listing() {
  local K1 K2 K3 K4 VIN BODY R B
  K1=$(upload_jpeg_to "$TKN_SELLER" listing)
  K2=$(upload_jpeg_to "$TKN_SELLER" listing)
  K3=$(upload_jpeg_to "$TKN_SELLER" listing)
  K4=$(upload_jpeg_to "$TKN_SELLER" listing)
  VIN=$(rand_vin)
  BODY=$(cat <<JSON
{"brand":"Toyota","model":"Camry","year":2019,"vin":"$VIN","mileage":85000,"transmission":"AT","fuel":"gasoline","location":"Hà Nội","floodDate":"2024-09-15","floodDepthCm":70,"floodLocation":"Hà Nội","severity":"medium","minPrice":250000000,"originalPrice":520000000,"description":"08-test","imageKeys":["$K1","$K2","$K3","$K4"]}
JSON
  )
  R=$(http_auth POST /api/listings "$TKN_SELLER" "$BODY")
  B=$(extract_body "$R")
  jget "$B" .data.id
}

# 0. Smoke
echo ""; printf "${c_b}── 0. Smoke /healthz → 200 ──${c_0}\n"
HC=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/healthz")
assert_eq "GET /healthz 200" "200" "$HC"

# 1. Seller creates a fresh DRAFT_SUBMITTED listing → spawns inspection_request
echo ""; printf "${c_b}── 1. Seller create listing (DRAFT, inspection_request PENDING) ──${c_0}\n"
LISTING_ID_APPROVE=$(create_draft_listing)
case "$LISTING_ID_APPROVE" in XN-*) assert_eq "listing created" "ok" "ok" ;; *) assert_eq "listing created" "ok" "BAD: $LISTING_ID_APPROVE" ;; esac

# 2. Inspector sees PENDING request — no listing.images included
echo ""; printf "${c_b}── 2. GET /api/inspector/requests as inspector ──${c_0}\n"
R=$(http_auth GET "/api/inspector/requests?limit=50" "$TKN_INSP")
assert_eq "inspector list 200" "200" "$(extract_status "$R")"
B=$(extract_body "$R")
# Find request whose listing.id matches our new listing
if [ -n "$JQ_BIN" ]; then
  REQ_ID=$(printf '%s' "$B" | "$JQ_BIN" -r ".data.items[] | select(.listing.id == \"$LISTING_ID_APPROVE\") | .id" | head -1)
  HAS_IMAGES=$(printf '%s' "$B" | "$JQ_BIN" -r '.data.items[0] | has("images") or (.listing | has("images"))')
else
  REQ_ID=$(python3 -c "import sys,json; o=json.loads(sys.argv[1]); items=o.get('data',{}).get('items',[]); ids=[i['id'] for i in items if i.get('listing',{}).get('id')==sys.argv[2]]; print(ids[0] if ids else '')" "$B" "$LISTING_ID_APPROVE")
  HAS_IMAGES=$(python3 -c "import sys,json; o=json.loads(sys.argv[1]); items=o.get('data',{}).get('items',[]); v=False
if items:
  it=items[0]
  v=('images' in it) or ('images' in it.get('listing',{}))
print('true' if v else 'false')" "$B")
fi
case "$REQ_ID" in ''|*[!0-9]*) assert_eq "found request id" "ok" "BAD: $REQ_ID" ;; *) assert_eq "found request id" "ok" "ok" ;; esac
assert_eq "list pending omits images (N+1 mitigation)" "false" "$HAS_IMAGES"

# 3. Forbidden roles cannot list
echo ""; printf "${c_b}── 3. Buyer & Seller cannot GET /api/inspector/requests ──${c_0}\n"
R=$(http_auth GET "/api/inspector/requests" "$TKN_BUYER")
assert_eq "buyer → 403" "403" "$(extract_status "$R")"
R=$(http_auth GET "/api/inspector/requests" "$TKN_SELLER")
assert_eq "seller → 403" "403" "$(extract_status "$R")"

# 4. Concurrent claim — exactly 1 success, the other 409 already_claimed
echo ""; printf "${c_b}── 4. Two concurrent claim → 1×200 + 1×409 ──${c_0}\n"
TMP_OUT=$(mktemp -d -t xn08claim.XXXXXX)
(
  curl -s -o "$TMP_OUT/r1.body" -w '%{http_code}' -X POST \
    "$BASE/api/inspector/requests/$REQ_ID/claim" \
    -H "Authorization: Bearer $TKN_INSP" > "$TMP_OUT/r1.code" &
  curl -s -o "$TMP_OUT/r2.body" -w '%{http_code}' -X POST \
    "$BASE/api/inspector/requests/$REQ_ID/claim" \
    -H "Authorization: Bearer $TKN_INSP" > "$TMP_OUT/r2.code" &
  wait
)
C1=$(cat "$TMP_OUT/r1.code"); C2=$(cat "$TMP_OUT/r2.code")
PAIR=$(printf '%s\n%s\n' "$C1" "$C2" | sort | tr '\n' '_')
assert_eq "claim pair statuses" "200_409_" "$PAIR"
rm -rf "$TMP_OUT"

# 5. Submit report by an inspector NOT assigned (admin) → forbidden via role
#    (admin doesn't have INSPECTOR role → requireRole rejects with 403).
echo ""; printf "${c_b}── 5. Admin POST /report → 403 (not INSPECTOR role) ──${c_0}\n"
R=$(http_auth POST "/api/inspector/requests/$REQ_ID/report" "$TKN_ADMIN" '{"score":80,"approved":true}')
assert_eq "admin submit report → 403" "403" "$(extract_status "$R")"

# 6. Submit report (approved=true) → listing → ACTIVE
echo ""; printf "${c_b}── 6. Inspector submit approved=true → listing ACTIVE ──${c_0}\n"
R=$(http_auth POST "/api/inspector/requests/$REQ_ID/report" "$TKN_INSP" '{"score":82,"approved":true,"notes":"OK","damage":{"engine":"minor"},"repairs":["ECU reset"]}')
S=$(extract_status "$R"); B=$(extract_body "$R")
assert_eq "submit report 201" "201" "$S"
assert_eq "  listingApplied=true" "true" "$(jget "$B" .data.listingApplied)"

# Verify listing status
R=$(http GET "/api/listings/$LISTING_ID_APPROVE")
assert_eq "GET listing 200" "200" "$(extract_status "$R")"
B=$(extract_body "$R")
assert_eq "listing.status=ACTIVE" "ACTIVE" "$(jget "$B" .data.status)"

# 6b. Listing now appears in public browse
echo ""; printf "${c_b}── 6b. Public browse contains the listing ──${c_0}\n"
R=$(http GET "/api/listings?q=Toyota&limit=24")
B=$(extract_body "$R")
if [ -n "$JQ_BIN" ]; then
  HIT=$(printf '%s' "$B" | "$JQ_BIN" -r ".data.items[] | select(.id == \"$LISTING_ID_APPROVE\") | .id" | head -1)
else
  HIT=$(python3 -c "import sys,json; o=json.loads(sys.argv[1]); ids=[i['id'] for i in o.get('data',{}).get('items',[]) if i.get('id')==sys.argv[2]]; print(ids[0] if ids else '')" "$B" "$LISTING_ID_APPROVE")
fi
assert_eq "browse contains listing" "$LISTING_ID_APPROVE" "$HIT"

# 7. GET /api/listings/:id/inspection — public, no inspector PII
echo ""; printf "${c_b}── 7. GET /api/listings/:id/inspection (public, masked) ──${c_0}\n"
R=$(http GET "/api/listings/$LISTING_ID_APPROVE/inspection")
S=$(extract_status "$R"); B=$(extract_body "$R")
assert_eq "public inspection 200" "200" "$S"
assert_eq "score=82" "82" "$(jget "$B" .data.score)"
assert_eq "approved=true" "true" "$(jget "$B" .data.approved)"
assert_eq "no inspectorId leaked" "" "$(jget "$B" .data.inspectorId)"
assert_eq "no inspector object leaked" "" "$(jget "$B" .data.inspector)"

# 8. Cannot submit report twice for the same request (DB unique on request_id)
echo ""; printf "${c_b}── 8. Resubmit report on DONE request → 403 not_assigned ──${c_0}\n"
R=$(http_auth POST "/api/inspector/requests/$REQ_ID/report" "$TKN_INSP" '{"score":50,"approved":true}')
S=$(extract_status "$R")
# After DONE, status no longer ASSIGNED → service returns 403 not_assigned
assert_eq "second submit → 403" "403" "$S"

# 9. Reject path: new listing → claim → submit approved=false → INSPECTION_REJECTED
echo ""; printf "${c_b}── 9. Inspector submit approved=false → listing INSPECTION_REJECTED ──${c_0}\n"
LISTING_ID_REJECT=$(create_draft_listing)
case "$LISTING_ID_REJECT" in XN-*) assert_eq "second listing created" "ok" "ok" ;; *) assert_eq "second listing created" "ok" "BAD" ;; esac
R=$(http_auth GET "/api/inspector/requests?limit=50" "$TKN_INSP")
B=$(extract_body "$R")
if [ -n "$JQ_BIN" ]; then
  REQ2_ID=$(printf '%s' "$B" | "$JQ_BIN" -r ".data.items[] | select(.listing.id == \"$LISTING_ID_REJECT\") | .id" | head -1)
else
  REQ2_ID=$(python3 -c "import sys,json; o=json.loads(sys.argv[1]); items=o.get('data',{}).get('items',[]); ids=[i['id'] for i in items if i.get('listing',{}).get('id')==sys.argv[2]]; print(ids[0] if ids else '')" "$B" "$LISTING_ID_REJECT")
fi
case "$REQ2_ID" in ''|*[!0-9]*) assert_eq "found 2nd request id" "ok" "BAD: $REQ2_ID" ;; *) assert_eq "found 2nd request id" "ok" "ok" ;; esac

R=$(http_auth POST "/api/inspector/requests/$REQ2_ID/claim" "$TKN_INSP" '{}')
assert_eq "claim 2nd → 200" "200" "$(extract_status "$R")"

R=$(http_auth POST "/api/inspector/requests/$REQ2_ID/report" "$TKN_INSP" '{"score":35,"approved":false,"notes":"Khung gầm hỏng"}')
S=$(extract_status "$R"); B=$(extract_body "$R")
assert_eq "submit reject 201" "201" "$S"
assert_eq "  approved=false" "false" "$(jget "$B" .data.approved)"

# Listing should now be INSPECTION_REJECTED — owner GET returns the status; anon GET still 404 (private states)
R=$(http_auth GET "/api/listings/$LISTING_ID_REJECT" "$TKN_SELLER")
B=$(extract_body "$R")
assert_eq "owner sees INSPECTION_REJECTED" "INSPECTION_REJECTED" "$(jget "$B" .data.status)"

# 10. Seller can PATCH a INSPECTION_REJECTED listing (phase 07 contract)
echo ""; printf "${c_b}── 10. Seller PATCH on INSPECTION_REJECTED → 200 ──${c_0}\n"
VER=$(jget "$B" .data.version)
case "$VER" in ''|*[!0-9]*) VER=0 ;; esac
R=$(http_auth PATCH "/api/listings/$LISTING_ID_REJECT" "$TKN_SELLER" "{\"version\":$VER,\"description\":\"sửa lại sau reject\"}")
assert_eq "patch on rejected → 200" "200" "$(extract_status "$R")"

# 11. Anon cannot use inspector endpoints
echo ""; printf "${c_b}── 11. Anon cannot use inspector endpoints ──${c_0}\n"
R=$(http GET "/api/inspector/requests")
assert_eq "anon list → 401" "401" "$(extract_status "$R")"
R=$(http POST "/api/inspector/requests/$REQ2_ID/claim")
assert_eq "anon claim → 401" "401" "$(extract_status "$R")"

# 12. Validation: missing approved → 400
echo ""; printf "${c_b}── 12. Submit report without approved → 400 ──${c_0}\n"
LISTING_ID_VAL=$(create_draft_listing)
R=$(http_auth GET "/api/inspector/requests?limit=50" "$TKN_INSP")
B=$(extract_body "$R")
if [ -n "$JQ_BIN" ]; then
  REQ3_ID=$(printf '%s' "$B" | "$JQ_BIN" -r ".data.items[] | select(.listing.id == \"$LISTING_ID_VAL\") | .id" | head -1)
else
  REQ3_ID=$(python3 -c "import sys,json; o=json.loads(sys.argv[1]); items=o.get('data',{}).get('items',[]); ids=[i['id'] for i in items if i.get('listing',{}).get('id')==sys.argv[2]]; print(ids[0] if ids else '')" "$B" "$LISTING_ID_VAL")
fi
http_auth POST "/api/inspector/requests/$REQ3_ID/claim" "$TKN_INSP" '{}' >/dev/null
R=$(http_auth POST "/api/inspector/requests/$REQ3_ID/report" "$TKN_INSP" '{"score":50}')
assert_eq "missing approved → 400" "400" "$(extract_status "$R")"

# 13. Validation: invalid evidence key → 400
echo ""; printf "${c_b}── 13. Submit report with bad evidenceKey → 400 ──${c_0}\n"
R=$(http_auth POST "/api/inspector/requests/$REQ3_ID/report" "$TKN_INSP" '{"score":80,"approved":true,"evidenceKeys":["../etc/passwd"]}')
assert_eq "bad evidenceKey → 400" "400" "$(extract_status "$R")"

print_summary "Phase 08 — Inspections"
exit $FAIL
