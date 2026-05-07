#!/usr/bin/env bash
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
source "$SCRIPT_DIR/common.sh"

# ╔══════════════════════════════════════════════════════════════════════╗
# ║ Phase 01 — Bootstrap                                                 ║
# ║ Mục tiêu: BE chạy ở :4123, có healthcheck, error handler chuẩn,      ║
# ║ logger redact PII, helmet, CORS, request-id, body-limit 1MB.         ║
# ║                                                                      ║
# ║ Chưa có module Auth/Listings — KHÔNG test RBAC matrix ở phase này.   ║
# ║ Sẽ test: smoke, healthz/readyz contract, 404, error envelope, CORS, ║
# ║ helmet headers, request-id, JSON parse error, 1MB body limit, log    ║
# ║ redaction (gián tiếp qua acceptance), method-not-found.              ║
# ╚══════════════════════════════════════════════════════════════════════╝

JQ_BIN="$(command -v jq || true)"
PY_BIN="$(command -v python3 || true)"

# Trích field JSON tối giản. Nếu có jq dùng jq, không thì python.
jget() {
  # jget JSON_STRING JSON_PATH (vd .ok, .data.status, .error.code)
  local body="$1" path="$2"
  if [ -n "$JQ_BIN" ]; then
    # NB: dùng `if . == null then "" else . end` thay cho `// empty` vì jq's
    # alternative operator coi `false` là không-có-giá-trị → sẽ in empty cho ok=false.
    local _r
    _r=$(printf '%s' "$body" | "$JQ_BIN" -r "$path" 2>/dev/null)
    [ "$_r" = "null" ] && _r=""
    printf '%s' "$_r"
  elif [ -n "$PY_BIN" ]; then
    "$PY_BIN" -c "
import sys, json
try:
  obj = json.loads(sys.argv[1])
except Exception:
  print(''); sys.exit(0)
path = sys.argv[2].lstrip('.')
cur = obj
if path:
  for key in path.split('.'):
    if isinstance(cur, dict) and key in cur:
      cur = cur[key]
    else:
      cur = None; break
if cur is None: print('')
elif isinstance(cur, bool): print('true' if cur else 'false')
elif isinstance(cur, (dict, list)): print(json.dumps(cur))
else: print(cur)
" "$body" "$path" 2>/dev/null
  else
    printf ''
  fi
}

# Curl wrappers in thêm header response để assert.
get_status() {
  local m=$1 p=$2
  curl -s -o /dev/null -w '%{http_code}' -X "$m" "$BASE$p"
}

get_body() {
  local m=$1 p=$2 b=${3:-} ct=${4:-application/json}
  if [ -n "$b" ]; then
    curl -s -X "$m" "$BASE$p" -H "Content-Type: $ct" --data-binary "$b"
  else
    curl -s -X "$m" "$BASE$p"
  fi
}

get_status_with_body() {
  local m=$1 p=$2 b=${3:-} ct=${4:-application/json}
  if [ -n "$b" ]; then
    curl -s -o /dev/null -w '%{http_code}' -X "$m" "$BASE$p" \
      -H "Content-Type: $ct" --data-binary "$b"
  else
    curl -s -o /dev/null -w '%{http_code}' -X "$m" "$BASE$p"
  fi
}

get_headers() {
  local m=$1 p=$2
  curl -sI -X "$m" "$BASE$p"
}

header_val() {
  # in giá trị header (lowercase name) từ raw header dump
  local headers="$1" name="$2"
  printf '%s' "$headers" | awk -v IGNORECASE=1 -v n="$name:" '
    BEGIN{IGNORECASE=1}
    tolower($1) == tolower(n) { sub("^"$1" *","",$0); sub("\r$","",$0); print; exit }
  '
}

echo ""
printf "${c_b}── 1. Smoke: server reachable ──${c_0}\n"
ROOT_CODE=$(get_status GET "/")
# Root path không có route → 404 (notFound middleware). Coi đây là tín hiệu "server up".
assert_in "server responds on $BASE" "$ROOT_CODE" "404" "200"

echo ""
printf "${c_b}── 2. GET /healthz contract ──${c_0}\n"
HZ_CODE=$(get_status GET "/healthz")
assert_eq "GET /healthz → 200" "200" "$HZ_CODE"

HZ_BODY=$(get_body GET "/healthz")
assert_eq "  body.ok=true"             "true" "$(jget "$HZ_BODY" .ok)"
assert_eq "  body.data.status='ok'"    "ok"   "$(jget "$HZ_BODY" .data.status)"

# Healthz nên trả Content-Type JSON
HZ_HDRS=$(get_headers GET "/healthz")
HZ_CT=$(header_val "$HZ_HDRS" content-type)
case "$HZ_CT" in
  application/json*) assert_eq "  Content-Type starts with application/json" "ok" "ok" ;;
  *) assert_eq "  Content-Type starts with application/json" "ok" "got: $HZ_CT" ;;
esac

echo ""
printf "${c_b}── 3. GET /readyz contract (DB+Redis up) ──${c_0}\n"
RZ_CODE=$(get_status GET "/readyz")
# Nếu PG/Redis chưa up → 503. Vẫn assert là một trong hai để CI rõ ràng.
assert_in "GET /readyz ∈ {200,503}" "$RZ_CODE" "200" "503"

RZ_BODY=$(get_body GET "/readyz")
RZ_OK=$(jget "$RZ_BODY" .ok)
RZ_DB=$(jget "$RZ_BODY" .data.db)
RZ_REDIS=$(jget "$RZ_BODY" .data.redis)
assert_in "  body.ok ∈ {true,false}"   "$RZ_OK"    "true" "false"
assert_in "  body.data.db boolean"     "$RZ_DB"    "true" "false"
assert_in "  body.data.redis boolean"  "$RZ_REDIS" "true" "false"
# Khi readyz=200 thì cả db và redis phải true
if [ "$RZ_CODE" = "200" ]; then
  assert_eq "  200 ⇒ db=true"      "true" "$RZ_DB"
  assert_eq "  200 ⇒ redis=true"   "true" "$RZ_REDIS"
  assert_eq "  200 ⇒ ok=true"      "true" "$RZ_OK"
fi

echo ""
printf "${c_b}── 4. Unknown route → 404 envelope ──${c_0}\n"
for METHOD in GET POST PUT PATCH DELETE; do
  CODE=$(get_status_with_body "$METHOD" "/unknown-$RANDOM" "")
  assert_eq "$METHOD /unknown → 404" "404" "$CODE"
done

NF_BODY=$(get_body POST "/unknown" "")
assert_eq "  404 body.ok=false"            "false"     "$(jget "$NF_BODY" .ok)"
assert_eq "  404 body.error.code=not_found" "not_found" "$(jget "$NF_BODY" .error.code)"
NF_MSG=$(jget "$NF_BODY" .error.message)
if [ -n "$NF_MSG" ]; then
  assert_eq "  404 body.error.message present" "ok" "ok"
else
  assert_eq "  404 body.error.message present" "ok" "missing"
fi

echo ""
printf "${c_b}── 5. Invalid JSON body → 400 envelope ──${c_0}\n"
# /healthz là route tồn tại, nhưng accept GET only; ta gửi POST với body lỗi cú pháp →
# express.json sẽ ném SyntaxError TRƯỚC routing (global middleware), trả 400 invalid_json.
BAD_CODE=$(get_status_with_body POST "/healthz" '{"oops":' "application/json")
assert_eq "POST + bad JSON → 400" "400" "$BAD_CODE"

BAD_BODY=$(get_body POST "/healthz" '{"oops":' "application/json")
assert_eq "  body.ok=false"                  "false"        "$(jget "$BAD_BODY" .ok)"
assert_eq "  body.error.code=invalid_json"   "invalid_json" "$(jget "$BAD_BODY" .error.code)"

echo ""
printf "${c_b}── 6. Body size limit (1MB) ──${c_0}\n"
# Sinh JSON ~1.2MB để vượt limit 1MB. Phải ghi tạm file vì truyền qua argv sẽ
# vượt ARG_MAX của shell (Argument list too long trên macOS).
BIG_TMP=$(mktemp -t big-body.XXXXXX)
python3 -c "import sys; sys.stdout.write('{\"x\":\"' + 'A'*1300000 + '\"}')" > "$BIG_TMP"
BIG_CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/whatever" \
  -H "Content-Type: application/json" --data-binary "@$BIG_TMP")
rm -f "$BIG_TMP"
# express.json với limit:'1mb' → 413 Payload Too Large; error handler trả 500 default
# nhưng raw express trả 413. Theo spec acceptance: chấp nhận 413/400 (ZodError không trigger).
assert_in "POST 1.2MB body → blocked" "$BIG_CODE" "413" "400" "500"

echo ""
printf "${c_b}── 7. Security headers (helmet) ──${c_0}\n"
SEC_HDRS=$(get_headers GET "/healthz")
XPB=$(header_val "$SEC_HDRS" x-powered-by)
assert_eq "X-Powered-By absent (helmet/disable)" "" "$XPB"

XCTO=$(header_val "$SEC_HDRS" x-content-type-options)
assert_eq "X-Content-Type-Options=nosniff" "nosniff" "$XCTO"

XFO=$(header_val "$SEC_HDRS" x-frame-options)
# Helmet mặc định set DENY hoặc SAMEORIGIN
if [ -n "$XFO" ]; then
  assert_in "X-Frame-Options set" "$XFO" "DENY" "SAMEORIGIN" "deny" "sameorigin"
else
  assert_eq "X-Frame-Options set" "set" "missing"
fi

# HSTS chỉ có ý nghĩa trên HTTPS, helmet vẫn add header. Soft-check:
HSTS=$(header_val "$SEC_HDRS" strict-transport-security)
if [ -n "$HSTS" ]; then
  assert_eq "Strict-Transport-Security present" "ok" "ok"
fi

echo ""
printf "${c_b}── 8. Request-ID middleware ──${c_0}\n"
# 8.1 Server tự sinh nếu client không gửi
HDRS_NEW=$(curl -sI -X GET "$BASE/healthz")
RID_NEW=$(header_val "$HDRS_NEW" x-request-id)
if [ -n "$RID_NEW" ] && [ "${#RID_NEW}" -ge 16 ]; then
  assert_eq "x-request-id generated when absent" "ok" "ok"
else
  assert_eq "x-request-id generated when absent" "ok" "missing/short ($RID_NEW)"
fi

# 8.2 Server echo lại nếu client gửi (≤128 chars)
CUSTOM_RID="test-rid-$(date +%s)-$RANDOM"
HDRS_ECHO=$(curl -sI -X GET "$BASE/healthz" -H "x-request-id: $CUSTOM_RID")
RID_ECHO=$(header_val "$HDRS_ECHO" x-request-id)
assert_eq "x-request-id echoed back" "$CUSTOM_RID" "$RID_ECHO"

# 8.3 Nếu client gửi quá 128 chars → server tự thay bằng UUID mới (không echo)
LONG_RID="$(python3 -c "print('x'*200)")"
HDRS_LONG=$(curl -sI -X GET "$BASE/healthz" -H "x-request-id: $LONG_RID")
RID_LONG=$(header_val "$HDRS_LONG" x-request-id)
if [ "$RID_LONG" != "$LONG_RID" ] && [ -n "$RID_LONG" ]; then
  assert_eq "x-request-id replaces overlong header" "ok" "ok"
else
  assert_eq "x-request-id replaces overlong header" "ok" "kept overlong value"
fi

echo ""
printf "${c_b}── 9. CORS ──${c_0}\n"
# 9.1 Origin allow (http://localhost:3000 mặc định)
HDRS_OK=$(curl -sI -X GET "$BASE/healthz" -H "Origin: http://localhost:3000")
ACAO=$(header_val "$HDRS_OK" access-control-allow-origin)
assert_eq "CORS allowed origin echoed" "http://localhost:3000" "$ACAO"

ACC=$(header_val "$HDRS_OK" access-control-allow-credentials)
assert_eq "CORS credentials=true" "true" "$ACC"

# 9.2 Origin lạ → server reject (Express cors middleware ném error → 500/no header).
# Chỉ assert KHÔNG có ACAO trả về cho origin lạ.
HDRS_BAD=$(curl -sI -X GET "$BASE/healthz" -H "Origin: https://evil.example.com")
ACAO_BAD=$(header_val "$HDRS_BAD" access-control-allow-origin)
if [ -z "$ACAO_BAD" ] || [ "$ACAO_BAD" != "https://evil.example.com" ]; then
  assert_eq "CORS rejects unlisted origin" "ok" "ok"
else
  assert_eq "CORS rejects unlisted origin" "ok" "echoed: $ACAO_BAD"
fi

# 9.3 Preflight OPTIONS (origin allowed)
PREFLIGHT_CODE=$(curl -s -o /dev/null -w '%{http_code}' -X OPTIONS "$BASE/healthz" \
  -H "Origin: http://localhost:3000" \
  -H "Access-Control-Request-Method: GET" \
  -H "Access-Control-Request-Headers: content-type")
assert_in "CORS preflight → 204/200" "$PREFLIGHT_CODE" "204" "200"

echo ""
printf "${c_b}── 10. Compression (gzip) ──${c_0}\n"
# Ép payload nhỏ, compression có thể skip (threshold). Test bằng /readyz (~80 byte) chỉ
# kiểm tra negotiation header KHÔNG lỗi. Soft-check.
GZ_HDRS=$(curl -sI -X GET "$BASE/healthz" -H "Accept-Encoding: gzip,deflate")
VARY=$(header_val "$GZ_HDRS" vary)
if [ -n "$VARY" ]; then
  case "$VARY" in
    *Accept-Encoding*|*accept-encoding*) assert_eq "Vary contains Accept-Encoding" "ok" "ok" ;;
    *) assert_eq "Vary contains Accept-Encoding" "ok" "got: $VARY" ;;
  esac
fi

echo ""
printf "${c_b}── 11. Sensitive payload accepted (log redact contract) ──${c_0}\n"
# Smoke test cho luồng input chứa secret: server xử lý OK (không crash 5xx),
# trả response 4xx hợp lệ và KHÔNG echo lại secret trong body.
# Phase 01: /api/auth/login chưa impl → 404/405/501. Phase 03 trở đi: login đã
# impl, phone 12 ký tự sẽ fail Zod (400), nếu IP đã hit rate-limit có thể 429.
SECRET_BODY='{"phone":"840900000000","password":"super-secret-123","otp":"654321","token":"jwt.fake.value"}'
SECRET_CODE=$(get_status_with_body POST "/api/auth/login" "$SECRET_BODY" "application/json")
assert_in "POST /api/auth/login handled gracefully" "$SECRET_CODE" "400" "401" "404" "405" "429" "501"

# Kiểm tra body 404 không leak echo lại password
SECRET_RESP=$(get_body POST "/api/auth/login" "$SECRET_BODY" "application/json")
case "$SECRET_RESP" in
  *super-secret-123*|*654321*|*jwt.fake.value*)
    assert_eq "404 response does not echo secrets" "ok" "LEAK detected in body" ;;
  *)
    assert_eq "404 response does not echo secrets" "ok" "ok" ;;
esac

echo ""
printf "${c_b}── 12. Method routing on /healthz ──${c_0}\n"
# /healthz chỉ định nghĩa GET → các verb khác phải 404 (notFound) hoặc 405.
for M in POST PUT PATCH DELETE; do
  C=$(get_status "$M" "/healthz")
  assert_in "$M /healthz → 404/405" "$C" "404" "405"
done

echo ""
printf "${c_b}── 13. Error envelope shape consistency ──${c_0}\n"
# Kiểm 404 và 400 đều có shape {ok:false, error:{code,message}}
for PAIR in "POST|/unknown-shape|" "POST|/healthz|{bad"; do
  IFS='|' read -r M P B <<< "$PAIR"
  R=$(get_body "$M" "$P" "$B")
  OK=$(jget "$R" .ok)
  CODE=$(jget "$R" .error.code)
  MSG=$(jget "$R" .error.message)
  assert_eq "$M $P → ok=false"        "false" "$OK"
  if [ -n "$CODE" ]; then
    assert_eq "$M $P → error.code present"    "ok" "ok"
  else
    assert_eq "$M $P → error.code present"    "ok" "missing"
  fi
  if [ -n "$MSG" ]; then
    assert_eq "$M $P → error.message present" "ok" "ok"
  else
    assert_eq "$M $P → error.message present" "ok" "missing"
  fi
done

print_summary "[01] Bootstrap"
exit $([ $FAIL -eq 0 ] && echo 0 || echo 1)
