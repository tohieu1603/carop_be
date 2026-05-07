#!/usr/bin/env bash
# Shared helpers cho api-tests scripts.
# Source bằng: source "$(dirname "$0")/common.sh"

BASE="${BASE:-http://localhost:4123}"
PASS=${PASS:-0}
FAIL=${FAIL:-0}
FAILED_TESTS=()

c_ok="\033[32m"; c_fail="\033[31m"; c_dim="\033[2m"; c_b="\033[1m"; c_y="\033[33m"; c_0="\033[0m"

# Clear rate-limit keys (rl:*) trong Redis để mỗi run test có budget sạch.
# Tests dùng các IP/phone giả lập có thể cộng dồn qua nhiều lần chạy → 429 sai lệch.
clear_rate_limits() {
  if command -v redis-cli >/dev/null 2>&1; then
    redis-cli -u "${REDIS_URL:-redis://localhost:6379}" --scan --pattern 'rl:*' 2>/dev/null \
      | xargs -r -I{} redis-cli -u "${REDIS_URL:-redis://localhost:6379}" DEL "{}" >/dev/null 2>&1 || true
    redis-cli -u "${REDIS_URL:-redis://localhost:6379}" --scan --pattern 'loginfail:*' 2>/dev/null \
      | xargs -r -I{} redis-cli -u "${REDIS_URL:-redis://localhost:6379}" DEL "{}" >/dev/null 2>&1 || true
  elif command -v docker >/dev/null 2>&1; then
    local container
    container=$(docker ps --format '{{.Names}}' 2>/dev/null | grep -i redis | head -1)
    if [ -n "$container" ]; then
      docker exec "$container" sh -c 'redis-cli --scan --pattern "rl:*" | xargs -r redis-cli DEL' >/dev/null 2>&1 || true
      docker exec "$container" sh -c 'redis-cli --scan --pattern "loginfail:*" | xargs -r redis-cli DEL' >/dev/null 2>&1 || true
    fi
  fi
}

assert_eq() {
  local name="$1" expected="$2" actual="$3"
  if [ "$expected" = "$actual" ]; then
    printf "  ${c_ok}✓${c_0} %s ${c_dim}(%s)${c_0}\n" "$name" "$actual"
    PASS=$((PASS+1))
  else
    printf "  ${c_fail}✗${c_0} %s ${c_fail}(expected %s, got %s)${c_0}\n" "$name" "$expected" "$actual"
    FAIL=$((FAIL+1))
    FAILED_TESTS+=("$name")
  fi
}

assert_in() {
  # assert_in NAME ACTUAL VALID1 VALID2 ...
  local name="$1" actual="$2"; shift 2
  for ok in "$@"; do
    if [ "$ok" = "$actual" ]; then
      printf "  ${c_ok}✓${c_0} %s ${c_dim}(%s ∈ {%s})${c_0}\n" "$name" "$actual" "$*"
      PASS=$((PASS+1)); return
    fi
  done
  printf "  ${c_fail}✗${c_0} %s ${c_fail}(got %s, expected one of: %s)${c_0}\n" "$name" "$actual" "$*"
  FAIL=$((FAIL+1))
  FAILED_TESTS+=("$name")
}

assert_le() {
  local name="$1" left="$2" right="$3"
  if [ "$left" -le "$right" ] 2>/dev/null; then
    printf "  ${c_ok}✓${c_0} %s ${c_dim}(%s ≤ %s)${c_0}\n" "$name" "$left" "$right"
    PASS=$((PASS+1))
  else
    printf "  ${c_fail}✗${c_0} %s ${c_fail}(%s > %s)${c_0}\n" "$name" "$left" "$right"
    FAIL=$((FAIL+1))
    FAILED_TESTS+=("$name")
  fi
}

assert_ge() {
  local name="$1" left="$2" right="$3"
  if [ "$left" -ge "$right" ] 2>/dev/null; then
    printf "  ${c_ok}✓${c_0} %s ${c_dim}(%s ≥ %s)${c_0}\n" "$name" "$left" "$right"
    PASS=$((PASS+1))
  else
    printf "  ${c_fail}✗${c_0} %s ${c_fail}(%s < %s)${c_0}\n" "$name" "$left" "$right"
    FAIL=$((FAIL+1))
    FAILED_TESTS+=("$name")
  fi
}

# req METHOD PATH TOKEN [BODY]  → echo http_code
req() {
  local m=$1 p=$2 t=$3 b=${4:-}
  if [ -n "$b" ]; then
    curl -s -o /dev/null -w '%{http_code}' -X "$m" "$BASE$p" \
      -H "Authorization: Bearer $t" \
      -H "Content-Type: application/json" \
      --data-binary "$b"
  else
    curl -s -o /dev/null -w '%{http_code}' -X "$m" "$BASE$p" \
      -H "Authorization: Bearer $t"
  fi
}

# req_anon METHOD PATH [BODY] → echo http_code (no auth)
req_anon() {
  local m=$1 p=$2 b=${3:-}
  if [ -n "$b" ]; then
    curl -s -o /dev/null -w '%{http_code}' -X "$m" "$BASE$p" \
      -H "Content-Type: application/json" --data-binary "$b"
  else
    curl -s -o /dev/null -w '%{http_code}' -X "$m" "$BASE$p"
  fi
}

# req_json METHOD PATH TOKEN [BODY]  → echo response body
req_json() {
  local m=$1 p=$2 t=$3 b=${4:-}
  if [ -n "$b" ]; then
    curl -s -X "$m" "$BASE$p" \
      -H "Authorization: Bearer $t" \
      -H "Content-Type: application/json" \
      --data-binary "$b"
  else
    curl -s -X "$m" "$BASE$p" \
      -H "Authorization: Bearer $t"
  fi
}

# Đăng nhập 4 role; export TKN_dispatcher TKN_owner TKN_cskh TKN_tech
do_login_all() {
  for ROLE in dispatcher owner cskh tech; do
    local resp tok
    resp=$(curl -s -X POST "$BASE/api/auth/login" \
      -H "Content-Type: application/json" \
      -d "{\"email\":\"$ROLE@coolops.vn\",\"password\":\"coolops123\"}")
    tok=$(echo "$resp" | python3 -c "import sys,json
try: print(json.load(sys.stdin).get('data',{}).get('accessToken',''))
except: print('')" 2>/dev/null)
    case "$ROLE" in
      dispatcher) TKN_dispatcher="$tok" ;;
      owner) TKN_owner="$tok" ;;
      cskh) TKN_cskh="$tok" ;;
      tech) TKN_tech="$tok" ;;
    esac
  done
  if [ -z "${TKN_dispatcher:-}" ] || [ -z "${TKN_tech:-}" ]; then
    printf "${c_fail}Login fail — abort${c_0}\n" >&2
    return 1
  fi
}

# print_summary
print_summary() {
  local title="${1:-Test Summary}"
  echo ""
  printf "${c_b}═══════════════════════════════════════════════════${c_0}\n"
  printf "  ${c_b}%s${c_0}\n" "$title"
  printf "  ${c_ok}PASS: %d${c_0}  |  ${c_fail}FAIL: %d${c_0}  |  TOTAL: %d\n" "$PASS" "$FAIL" "$((PASS+FAIL))"
  printf "${c_b}═══════════════════════════════════════════════════${c_0}\n"
  if [ $FAIL -gt 0 ]; then
    printf "\n${c_fail}Failed:${c_0}\n"
    for t in "${FAILED_TESTS[@]}"; do printf "  - %s\n" "$t"; done
  fi
}
