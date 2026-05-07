#!/usr/bin/env bash
# Run tất cả 5 script test theo thứ tự, in tổng kết.
# Usage: ./run-all.sh [BASE_URL]

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
export BASE="${1:-http://localhost:4123}"

c_ok="\033[32m"; c_fail="\033[31m"; c_b="\033[1m"; c_dim="\033[2m"; c_0="\033[0m"

TOTAL_PASS=0
TOTAL_FAIL=0
declare -a SECTION_RESULTS=()

run_section() {
  local file="$1"
  local name=$(basename "$file" .sh)
  local out
  out=$(bash "$file" 2>&1)
  local last_line=$(echo "$out" | grep -E "^\s*[0-9]+\s+\|\s+\|\s+TOTAL|PASS:.*FAIL:.*TOTAL" | tail -1)
  local p f
  p=$(echo "$out" | grep -oE "PASS: [0-9]+" | head -1 | grep -oE "[0-9]+" || echo 0)
  f=$(echo "$out" | grep -oE "FAIL: [0-9]+" | head -1 | grep -oE "[0-9]+" || echo 0)
  TOTAL_PASS=$((TOTAL_PASS + p))
  TOTAL_FAIL=$((TOTAL_FAIL + f))
  SECTION_RESULTS+=("$name|$p|$f")
  echo "$out"
}

for f in "$SCRIPT_DIR"/0[1-5]-*.sh; do
  echo ""
  printf "${c_b}┌──────────────────────────────────────────────────┐${c_0}\n"
  printf "${c_b}│ Running: %-39s │${c_0}\n" "$(basename "$f")"
  printf "${c_b}└──────────────────────────────────────────────────┘${c_0}\n"
  run_section "$f"
done

echo ""
printf "${c_b}═══════════════════════════════════════════════════${c_0}\n"
printf "${c_b}  GRAND TOTAL  ${c_0}\n"
printf "${c_b}═══════════════════════════════════════════════════${c_0}\n"
for r in "${SECTION_RESULTS[@]}"; do
  IFS='|' read -r name p f <<< "$r"
  if [ "$f" = "0" ]; then
    printf "  ${c_ok}✓${c_0} %-30s pass=%3s fail=%2s\n" "$name" "$p" "$f"
  else
    printf "  ${c_fail}✗${c_0} %-30s pass=%3s fail=%2s\n" "$name" "$p" "$f"
  fi
done
printf "${c_b}─────────────────────────────────────────${c_0}\n"
printf "  ${c_ok}TOTAL PASS: %d${c_0}  |  ${c_fail}TOTAL FAIL: %d${c_0}  |  GRAND: %d\n" \
  "$TOTAL_PASS" "$TOTAL_FAIL" "$((TOTAL_PASS + TOTAL_FAIL))"
printf "${c_b}═══════════════════════════════════════════════════${c_0}\n"

[ $TOTAL_FAIL -gt 0 ] && exit 1
exit 0
