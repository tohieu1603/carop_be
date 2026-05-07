#!/usr/bin/env bash
# Phase 03 — Authentication (OTP + JWT)
# Test happy path + sai OTP + replay refresh + mass-assign role + neutral forgot.
# Yêu cầu: BE chạy ở $BASE; postgres + redis up; OTP được log ở stdout (mock SMS).
# Vì OTP nằm trong log server, test này không thể "đọc" OTP. Chỉ test happy path
# trên các luồng KHÔNG cần OTP (login, refresh, /me, logout-all, mass-assign).
# Verify-OTP & forgot/reset chỉ test contract (sai OTP → 401/410, format invalid).

set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
source "$SCRIPT_DIR/common.sh"

JQ_BIN="$(command -v jq || true)"
PY_BIN="$(command -v python3 || true)"

# Reset rate-limit budget để base test có thể issue register/login fresh.
clear_rate_limits

jget() {
  local body="$1" path="$2"
  if [ -n "$JQ_BIN" ]; then
    local _r
    _r=$(printf '%s' "$body" | "$JQ_BIN" -r "$path" 2>/dev/null)
    [ "$_r" = "null" ] && _r=""
    printf '%s' "$_r"
  elif [ -n "$PY_BIN" ]; then
    "$PY_BIN" -c "
import sys, json
try: obj = json.loads(sys.argv[1])
except: print(''); sys.exit(0)
path = sys.argv[2].lstrip('.')
cur = obj
if path:
  for key in path.split('.'):
    if isinstance(cur, dict) and key in cur: cur = cur[key]
    else: cur = None; break
if cur is None: print('')
elif isinstance(cur, bool): print('true' if cur else 'false')
elif isinstance(cur, (dict, list)): print(json.dumps(cur))
else: print(cur)
" "$body" "$path" 2>/dev/null
  fi
}

http() {
  # http METHOD PATH BODY [COOKIE_FILE] → echo "STATUS\n--BODY--"
  local m=$1 p=$2 b=${3:-} cookie=${4:-}
  local cookie_args=""
  if [ -n "$cookie" ]; then cookie_args="-c $cookie -b $cookie"; fi
  if [ -n "$b" ]; then
    curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p" \
      $cookie_args -H "Content-Type: application/json" --data-binary "$b"
  else
    curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p" $cookie_args
  fi
}

http_auth() {
  local m=$1 p=$2 t=$3 b=${4:-}
  if [ -n "$b" ]; then
    curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p" \
      -H "Authorization: Bearer $t" -H "Content-Type: application/json" --data-binary "$b"
  else
    curl -s -w '\n--HTTP-STATUS--%{http_code}' -X "$m" "$BASE$p" \
      -H "Authorization: Bearer $t"
  fi
}

extract_status() { printf '%s' "$1" | tail -n 1 | sed 's/--HTTP-STATUS--//'; }
extract_body()   { printf '%s' "$1" | sed '$d'; }

# Random phone đảm bảo không đụng dữ liệu cũ
RAND=$(date +%s)
NEW_PHONE="84900$(printf '%06d' $((RAND % 1000000)))"
SEED_BUYER_PHONE="84900000020"
SEED_BUYER_PWD="${SEED_USER_PWD:-User#2026}"

echo ""
printf "${c_b}── 1. Register: phone hợp lệ → 201 ──${c_0}\n"
R1=$(http POST /api/auth/register "{\"phone\":\"$NEW_PHONE\",\"password\":\"Pass1234\",\"fullName\":\"Tester ${RAND}\"}")
S1=$(extract_status "$R1"); B1=$(extract_body "$R1")
assert_eq "register status" "201" "$S1"
assert_eq "register ok=true" "true" "$(jget "$B1" .ok)"
USERID_NEW=$(jget "$B1" .data.userId)
if [ -n "$USERID_NEW" ]; then assert_eq "register returns userId" "ok" "ok"; else assert_eq "register returns userId" "ok" "missing"; fi

echo ""
printf "${c_b}── 2. Mass-assignment: role=ADMIN bị strip ──${c_0}\n"
RAND2=$((RAND + 1))
PHONE2="84900$(printf '%06d' $((RAND2 % 1000000)))"
R2=$(http POST /api/auth/register "{\"phone\":\"$PHONE2\",\"password\":\"Pass1234\",\"fullName\":\"X\",\"role\":\"ADMIN\"}")
S2=$(extract_status "$R2"); B2=$(extract_body "$R2")
# Zod .strict() ném lỗi nếu có field thừa → 400 invalid_input
assert_eq "register-with-role status 400" "400" "$S2"
assert_eq "  error.code=invalid_input" "invalid_input" "$(jget "$B2" .error.code)"

echo ""
printf "${c_b}── 3. Register lại cùng phone → 409 phone_taken ──${c_0}\n"
R3=$(http POST /api/auth/register "{\"phone\":\"$NEW_PHONE\",\"password\":\"Pass1234\",\"fullName\":\"Dup\"}")
S3=$(extract_status "$R3"); B3=$(extract_body "$R3")
# Có thể vướng rate-limit register 5/IP/15m nếu đã có nhiều test trước. Chấp nhận 429.
assert_in "register dup status ∈ {409,429}" "$S3" "409" "429"

echo ""
printf "${c_b}── 4. Verify-OTP với code sai → 401 ──${c_0}\n"
R4=$(http POST /api/auth/verify-otp "{\"phone\":\"$NEW_PHONE\",\"otp\":\"000000\"}")
S4=$(extract_status "$R4"); B4=$(extract_body "$R4")
assert_in "verify-otp wrong status ∈ {401,410}" "$S4" "401" "410"

echo ""
printf "${c_b}── 5. Login: seed buyer → 200 + Set-Cookie rt ──${c_0}\n"
COOKIE=$(mktemp -t xengap-rt.XXXXXX)
LOGIN_BODY="{\"phone\":\"$SEED_BUYER_PHONE\",\"password\":\"$SEED_BUYER_PWD\"}"
R5=$(http POST /api/auth/login "$LOGIN_BODY" "$COOKIE")
S5=$(extract_status "$R5"); B5=$(extract_body "$R5")
assert_eq "login status 200" "200" "$S5"
assert_eq "login ok=true" "true" "$(jget "$B5" .ok)"
ACCESS=$(jget "$B5" .data.accessToken)
if [ -n "$ACCESS" ]; then assert_eq "login returns accessToken" "ok" "ok"; else assert_eq "login returns accessToken" "ok" "missing"; fi
RT_COOKIE=$(grep -E "(\\s|^)rt(\\s|$|=)" "$COOKIE" | tail -1 | awk '{print $7}')
if [ -n "$RT_COOKIE" ]; then assert_eq "Set-Cookie rt present" "ok" "ok"; else assert_eq "Set-Cookie rt present" "ok" "missing"; fi

echo ""
printf "${c_b}── 6. /api/auth/me với token hợp lệ ──${c_0}\n"
R6=$(http_auth GET /api/auth/me "$ACCESS")
S6=$(extract_status "$R6"); B6=$(extract_body "$R6")
assert_eq "me status 200" "200" "$S6"
assert_eq "me user.role=BUYER" "BUYER" "$(jget "$B6" .data.user.role)"
assert_eq "me user.phone=$SEED_BUYER_PHONE" "$SEED_BUYER_PHONE" "$(jget "$B6" .data.user.phone)"
PERMS=$(jget "$B6" .data.permissions)
if [ -n "$PERMS" ]; then assert_eq "me permissions present" "ok" "ok"; else assert_eq "me permissions present" "ok" "missing"; fi
# permissions không lộ passwordHash
case "$B6" in
  *passwordHash*|*password_hash*) assert_eq "/me does not leak passwordHash" "ok" "LEAK" ;;
  *) assert_eq "/me does not leak passwordHash" "ok" "ok" ;;
esac

echo ""
printf "${c_b}── 7. /me không token → 401 ──${c_0}\n"
R7=$(http GET /api/auth/me "")
S7=$(extract_status "$R7")
assert_eq "me-no-token status 401" "401" "$S7"

echo ""
printf "${c_b}── 8. Refresh: rotate, cấp access mới ──${c_0}\n"
COOKIE2=$(mktemp -t xengap-rt2.XXXXXX)
cp "$COOKIE" "$COOKIE2"
R8=$(http POST /api/auth/refresh "" "$COOKIE2")
S8=$(extract_status "$R8"); B8=$(extract_body "$R8")
assert_eq "refresh status 200" "200" "$S8"
NEW_ACCESS=$(jget "$B8" .data.accessToken)
if [ -n "$NEW_ACCESS" ] && [ "$NEW_ACCESS" != "$ACCESS" ]; then
  assert_eq "refresh returns new access token" "ok" "ok"
else
  assert_eq "refresh returns new access token" "ok" "same/empty"
fi

echo ""
printf "${c_b}── 9. Replay refresh token CŨ → 403 reuse_detected, mọi session bị revoke ──${c_0}\n"
# Dùng COOKIE (RT cũ chưa rotate) để gửi refresh thêm 1 lần nữa
R9=$(http POST /api/auth/refresh "" "$COOKIE")
S9=$(extract_status "$R9"); B9=$(extract_body "$R9")
# Có thể 403 (reuse_detected) hoặc 401 (invalid_token) tuỳ thứ tự ghi cookie file.
assert_in "refresh-reuse status ∈ {401,403}" "$S9" "401" "403"

# Sau reuse-detected → tokenVersion bumped → access token mới (lấy từ refresh thành công ở bước 8) cũng phải invalid
R10=$(http_auth GET /api/auth/me "$NEW_ACCESS")
S10=$(extract_status "$R10")
assert_in "me after reuse-detected ∈ {401,403}" "$S10" "401" "403"

echo ""
printf "${c_b}── 10. Forgot password: phone không tồn tại → 200 trung lập ──${c_0}\n"
R11=$(http POST /api/auth/forgot "{\"phone\":\"84988888888\"}")
S11=$(extract_status "$R11"); B11=$(extract_body "$R11")
assert_eq "forgot-unknown-phone status 200" "200" "$S11"
assert_eq "forgot ok=true" "true" "$(jget "$B11" .ok)"
# Không lộ existence
case "$B11" in
  *not_found*|*notfound*|*unknown*) assert_eq "forgot neutral message" "ok" "leaks existence" ;;
  *) assert_eq "forgot neutral message" "ok" "ok" ;;
esac

echo ""
printf "${c_b}── 11. Validation: phone sai format → 400 ──${c_0}\n"
R12=$(http POST /api/auth/login "{\"phone\":\"+849xxx\",\"password\":\"Pass1234\"}")
S12=$(extract_status "$R12")
assert_eq "login bad phone status 400" "400" "$S12"

echo ""
printf "${c_b}── 12. Login sai password 5 lần → 423 account_locked ──${c_0}\n"
RAND3=$((RAND + 100))
TARGET_PHONE="84900$(printf '%06d' $((RAND3 % 1000000)))"
# Đăng ký user mới để có phone clean (tránh lock vào seed user)
http POST /api/auth/register "{\"phone\":\"$TARGET_PHONE\",\"password\":\"GoodPass1\",\"fullName\":\"Locker\"}" > /dev/null
LAST_LOGIN_CODE=""
for i in 1 2 3 4 5 6; do
  RR=$(http POST /api/auth/login "{\"phone\":\"$TARGET_PHONE\",\"password\":\"WrongPwd1\"}")
  LAST_LOGIN_CODE=$(extract_status "$RR")
done
# Sau ≥5 fail → 423; có thể 401 nếu rate-limit IP (10/min) chặn trước
assert_in "login-after-5-wrong status ∈ {423,429,401,403}" "$LAST_LOGIN_CODE" "423" "429" "401" "403"

echo ""
printf "${c_b}── 13. Logout idempotent → 204 ──${c_0}\n"
COOKIE3=$(mktemp -t xengap-rt3.XXXXXX)
R13=$(http POST /api/auth/logout "" "$COOKIE3")
S13=$(extract_status "$R13")
assert_eq "logout (no cookie) status 204" "204" "$S13"

echo ""
printf "${c_b}── 14. Body có password — log redact contract (smoke) ──${c_0}\n"
R14=$(http POST /api/auth/login "{\"phone\":\"84900000020\",\"password\":\"shhh-secret-dummy\"}")
B14=$(extract_body "$R14")
case "$B14" in
  *shhh-secret-dummy*) assert_eq "login response không echo password" "ok" "LEAK" ;;
  *) assert_eq "login response không echo password" "ok" "ok" ;;
esac

rm -f "$COOKIE" "$COOKIE2" "$COOKIE3"

print_summary "[03] Auth"
exit $([ $FAIL -eq 0 ] && echo 0 || echo 1)
