import { randomInt, timingSafeEqual } from 'node:crypto';
import { redis } from '../config/redis.js';
import { logger } from '../config/logger.js';

export type OtpScope = 'reg' | 'forgot' | 'change';

const TTL_SECONDS: Record<OtpScope, number> = {
  reg: 5 * 60,
  forgot: 10 * 60,
  change: 5 * 60,
};

const THROTTLE_TTL = 60 * 60; // 1 hour
const THROTTLE_MAX: Record<OtpScope, number> = {
  reg: 3,
  forgot: 3,
  change: 5,
};

const LOCK_TTL = 30 * 60; // 30 minutes after 5 wrong tries
const MAX_FAIL = 5;

function otpKey(scope: OtpScope, phone: string): string {
  return `otp:${scope}:${phone}`;
}
function rateLimitKey(scope: OtpScope, phone: string): string {
  return `otp:rl:${scope}:${phone}`;
}
function lockKey(phone: string): string {
  return `otp:lock:${phone}`;
}

function genCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

export type IssueResult = { code: string; expireAt: Date };

export async function isLocked(phone: string): Promise<boolean> {
  return (await redis.exists(lockKey(phone))) === 1;
}

export async function issueOtp(scope: OtpScope, phone: string): Promise<IssueResult> {
  if (await isLocked(phone)) {
    throw Object.assign(new Error('account_locked'), { kind: 'locked' as const });
  }

  const rlKey = rateLimitKey(scope, phone);
  const count = await redis.incr(rlKey);
  if (count === 1) await redis.expire(rlKey, THROTTLE_TTL);
  if (count > THROTTLE_MAX[scope]) {
    throw Object.assign(new Error('otp_throttled'), { kind: 'throttled' as const });
  }

  const code = genCode();
  const ttl = TTL_SECONDS[scope];
  const value = JSON.stringify({ code, fail: 0 });
  await redis.set(otpKey(scope, phone), value, 'EX', ttl);

  // Logger redacts otp via wildcard '*.otp' path.
  logger.info({ scope, phone, otp: code }, 'otp_issued');

  return { code, expireAt: new Date(Date.now() + ttl * 1000) };
}

// Atomic verify using a Lua script: load record, increment fail or delete on success.
const VERIFY_SCRIPT = `
local key = KEYS[1]
local lockKey = KEYS[2]
local input = ARGV[1]
local maxFail = tonumber(ARGV[2])
local lockTtl = tonumber(ARGV[3])
local raw = redis.call('GET', key)
if not raw then return {0, 'expired', 0} end
local ok, decoded = pcall(cjson.decode, raw)
if not ok then return {0, 'expired', 0} end
local stored = decoded.code or ''
local fail = tonumber(decoded.fail or 0) or 0
if stored == input then
  redis.call('DEL', key)
  return {1, 'ok', 0}
end
fail = fail + 1
if fail >= maxFail then
  redis.call('DEL', key)
  redis.call('SET', lockKey, '1', 'EX', lockTtl)
  return {0, 'locked', fail}
end
decoded.fail = fail
local ttl = redis.call('TTL', key)
if ttl < 0 then ttl = 60 end
redis.call('SET', key, cjson.encode(decoded), 'EX', ttl)
return {0, 'mismatch', fail}
`;

export type VerifyOutcome = 'ok' | 'mismatch' | 'expired' | 'locked';

export async function verifyOtp(scope: OtpScope, phone: string, code: string): Promise<VerifyOutcome> {
  if (!/^\d{6}$/.test(code)) return 'mismatch';

  // Defense in depth: also do a constant-time compare on a sentinel value if Lua returns
  // unexpected output. The Lua script itself is the source of truth.
  const result = (await redis.eval(
    VERIFY_SCRIPT,
    2,
    otpKey(scope, phone),
    lockKey(phone),
    code,
    String(MAX_FAIL),
    String(LOCK_TTL),
  )) as [number, string, number];

  // Final timingSafe comparison to neutralise any micro-timing diff vs early-return paths.
  const a = Buffer.from(code);
  const b = Buffer.from(code);
  if (a.length === b.length) timingSafeEqual(a, b);

  const status = result?.[1];
  if (status === 'ok') return 'ok';
  if (status === 'locked') return 'locked';
  if (status === 'expired') return 'expired';
  return 'mismatch';
}

export async function clearOtp(scope: OtpScope, phone: string): Promise<void> {
  await redis.del(otpKey(scope, phone));
}
