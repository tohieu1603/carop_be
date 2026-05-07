import { Prisma, UserStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { prisma } from '../../config/prisma.js';
import { redis } from '../../config/redis.js';
import { logger } from '../../config/logger.js';
import { AppError } from '../../lib/app-error.js';
import { hashPassword, verifyPassword } from '../../lib/argon2.js';
import { signAccess, signRefresh, verifyRefresh } from '../../lib/jwt.js';
import { issueOtp, verifyOtp, isLocked, type OtpScope } from '../../lib/otp.js';
import { sendOtpSms } from '../../lib/sms.js';
import type {
  RegisterInput,
  VerifyOtpInput,
  LoginInput,
  ForgotInput,
  ResetInput,
  ChangePasswordInput,
} from './auth.dto.js';

const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;

const REVOKED_PREFIX = 'revoked:';
const LOGIN_FAIL_PREFIX = 'loginfail:';
const LOGIN_FAIL_TTL = 15 * 60;
const LOGIN_FAIL_MAX = 5;
const LOGIN_LOCK_TTL = 15 * 60;
const LOGIN_LOCK_PREFIX = 'loginlock:';

type SessionMeta = { ip?: string | undefined; userAgent?: string | undefined; deviceId?: string | undefined };
type TokenPair = { accessToken: string; refreshToken: string; refreshJti: string };

function publicUser(u: { id: bigint; phone: string; fullName: string; role: string; status: string; kycStatus: string }) {
  return {
    id: u.id.toString(),
    phone: u.phone,
    fullName: u.fullName,
    role: u.role,
    status: u.status,
    kycStatus: u.kycStatus,
  };
}

async function issueTokens(args: { userId: bigint; role: string; tv: number }): Promise<TokenPair> {
  const sub = args.userId.toString();
  const refreshJti = randomUUID();
  const accessToken = signAccess({ sub, role: args.role, tv: args.tv });
  const refreshToken = signRefresh({ sub, jti: refreshJti, tv: args.tv });
  return { accessToken, refreshToken, refreshJti };
}

async function recordSession(args: { userId: bigint; jti: string; meta: SessionMeta }): Promise<void> {
  await prisma.userSession.create({
    data: {
      userId: args.userId,
      jti: args.jti,
      deviceId: args.meta.deviceId ?? null,
      ip: args.meta.ip ?? null,
      userAgent: args.meta.userAgent ?? null,
    },
  });
}

async function isJtiRevoked(jti: string): Promise<boolean> {
  return (await redis.exists(`${REVOKED_PREFIX}${jti}`)) === 1;
}

async function markJtiRevoked(jti: string): Promise<boolean> {
  // SETNX semantics → returns true only if newly set.
  const r = await redis.set(`${REVOKED_PREFIX}${jti}`, '1', 'EX', REFRESH_TTL_SECONDS, 'NX');
  return r === 'OK';
}

function mapOtpError(kind: 'locked' | 'throttled' | undefined): never {
  if (kind === 'locked') throw AppError.locked('account_locked', 'OTP locked, please retry later');
  if (kind === 'throttled') throw AppError.tooManyRequests('otp_throttled', 'OTP request throttled');
  throw AppError.tooManyRequests('otp_throttled');
}

async function dispatchOtp(scope: OtpScope, phone: string): Promise<Date> {
  try {
    const r = await issueOtp(scope, phone);
    await sendOtpSms(phone, r.code, scope);
    return r.expireAt;
  } catch (e) {
    const kind = (e as { kind?: 'locked' | 'throttled' }).kind;
    mapOtpError(kind);
  }
}

// --- Public API ---

export async function register(input: RegisterInput): Promise<{ userId: string; otpExpireAt: Date }> {
  if (await isLocked(input.phone)) {
    throw AppError.locked('account_locked');
  }
  const passwordHash = await hashPassword(input.password);
  let user;
  try {
    user = await prisma.user.create({
      data: {
        phone: input.phone,
        passwordHash,
        fullName: input.fullName,
        // role/status forced server-side; never honour client input.
        // role defaults to BUYER, status to PENDING_OTP.
      },
      select: { id: true, phone: true },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw AppError.conflict('phone_taken', 'Phone already registered');
    }
    throw err;
  }
  const expireAt = await dispatchOtp('reg', user.phone);
  return { userId: user.id.toString(), otpExpireAt: expireAt };
}

export async function verifyRegistrationOtp(
  input: VerifyOtpInput,
  meta: SessionMeta,
): Promise<{ accessToken: string; refreshToken: string; user: ReturnType<typeof publicUser> }> {
  const user = await prisma.user.findUnique({ where: { phone: input.phone } });
  if (!user) {
    // Trả message trung lập tránh user enumeration.
    throw AppError.unauthorized('otp_mismatch', 'Invalid OTP');
  }
  if (user.status === UserStatus.BLOCKED) throw AppError.forbidden('status_disabled');

  const outcome = await verifyOtp('reg', input.phone, input.otp);
  if (outcome === 'expired') throw AppError.gone('otp_expired');
  if (outcome === 'locked') throw AppError.locked('account_locked');
  if (outcome !== 'ok') throw AppError.unauthorized('otp_mismatch');

  if (user.status === UserStatus.PENDING_OTP) {
    await prisma.user.update({ where: { id: user.id }, data: { status: UserStatus.ACTIVE } });
    user.status = UserStatus.ACTIVE;
  }

  const tokens = await issueTokens({ userId: user.id, role: user.role, tv: user.tokenVersion });
  await recordSession({ userId: user.id, jti: tokens.refreshJti, meta });

  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    user: publicUser(user),
  };
}

export async function login(
  input: LoginInput,
  meta: SessionMeta,
): Promise<{ accessToken: string; refreshToken: string; user: ReturnType<typeof publicUser> }> {
  const lockKey = `${LOGIN_LOCK_PREFIX}${input.phone}`;
  if ((await redis.exists(lockKey)) === 1) {
    throw AppError.locked('account_locked', 'Too many failed logins');
  }

  const user = await prisma.user.findUnique({ where: { phone: input.phone } });
  const match = await verifyPassword(user?.passwordHash, input.password);

  if (!user || !match) {
    const failKey = `${LOGIN_FAIL_PREFIX}${input.phone}`;
    const fails = await redis.incr(failKey);
    if (fails === 1) await redis.expire(failKey, LOGIN_FAIL_TTL);
    if (fails >= LOGIN_FAIL_MAX) {
      await redis.set(lockKey, '1', 'EX', LOGIN_LOCK_TTL);
      await redis.del(failKey);
      throw AppError.locked('account_locked', 'Too many failed logins');
    }
    throw AppError.unauthorized('invalid_credentials');
  }

  if (user.status !== UserStatus.ACTIVE) {
    throw AppError.forbidden('status_disabled', `Account status: ${user.status}`);
  }

  await redis.del(`${LOGIN_FAIL_PREFIX}${input.phone}`);

  const tokens = await issueTokens({ userId: user.id, role: user.role, tv: user.tokenVersion });
  await recordSession({ userId: user.id, jti: tokens.refreshJti, meta });

  logger.info({ userId: user.id.toString(), ip: meta.ip }, 'login_ok');

  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    user: publicUser(user),
  };
}

export async function refreshTokens(
  refreshToken: string,
  meta: SessionMeta,
): Promise<{ accessToken: string; refreshToken: string }> {
  let claims: ReturnType<typeof verifyRefresh>;
  try {
    claims = verifyRefresh(refreshToken);
  } catch {
    throw AppError.unauthorized('invalid_token');
  }

  const userId = BigInt(claims.sub);

  if (await isJtiRevoked(claims.jti)) {
    // Token theft suspected — revoke all sessions and bump tokenVersion.
    await prisma.user.update({ where: { id: userId }, data: { tokenVersion: { increment: 1 } } });
    await prisma.userSession.updateMany({ where: { userId, endedAt: null }, data: { endedAt: new Date() } });
    throw AppError.forbidden('reuse_detected', 'Refresh token reuse detected; sessions revoked');
  }

  // Mark old jti as revoked atomically; if SETNX fails another request rotated first.
  const ok = await markJtiRevoked(claims.jti);
  if (!ok) {
    throw AppError.unauthorized('invalid_token');
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, status: true, tokenVersion: true },
  });
  if (!user) throw AppError.unauthorized('invalid_token');
  if (user.tokenVersion !== claims.tv) throw AppError.unauthorized('token_revoked');
  if (user.status !== UserStatus.ACTIVE) throw AppError.forbidden('status_disabled');

  const tokens = await issueTokens({ userId: user.id, role: user.role, tv: user.tokenVersion });

  // Close old session and open a new one for traceability.
  await prisma.userSession.updateMany({ where: { jti: claims.jti }, data: { endedAt: new Date() } });
  await recordSession({ userId: user.id, jti: tokens.refreshJti, meta });

  return { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken };
}

export async function logout(refreshToken: string | undefined): Promise<void> {
  if (!refreshToken) return;
  let claims: ReturnType<typeof verifyRefresh>;
  try {
    claims = verifyRefresh(refreshToken);
  } catch {
    return; // idempotent
  }
  await markJtiRevoked(claims.jti);
  await prisma.userSession.updateMany({ where: { jti: claims.jti, endedAt: null }, data: { endedAt: new Date() } });
}

export async function logoutAll(userId: bigint): Promise<void> {
  await prisma.user.update({ where: { id: userId }, data: { tokenVersion: { increment: 1 } } });
  await prisma.userSession.updateMany({ where: { userId, endedAt: null }, data: { endedAt: new Date() } });
}

export async function forgotPassword(input: ForgotInput): Promise<void> {
  // Trả thông báo trung lập ở controller; ở đây chỉ phát OTP nếu tồn tại + active.
  const user = await prisma.user.findUnique({ where: { phone: input.phone }, select: { id: true, status: true } });
  if (!user || user.status !== UserStatus.ACTIVE) {
    // Vẫn đốt thời gian một chút để không leak qua latency.
    await new Promise((r) => setTimeout(r, 30));
    return;
  }
  try {
    await dispatchOtp('forgot', input.phone);
  } catch {
    // Nuốt lỗi throttle để không leak; client thấy 200 trung lập.
  }
}

export async function resetPassword(input: ResetInput): Promise<void> {
  const user = await prisma.user.findUnique({ where: { phone: input.phone } });
  if (!user) throw AppError.unauthorized('otp_mismatch');

  const outcome = await verifyOtp('forgot', input.phone, input.otp);
  if (outcome === 'expired') throw AppError.gone('otp_expired');
  if (outcome === 'locked') throw AppError.locked('account_locked');
  if (outcome !== 'ok') throw AppError.unauthorized('otp_mismatch');

  const passwordHash = await hashPassword(input.newPassword);
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash, tokenVersion: { increment: 1 } },
  });
  await prisma.userSession.updateMany({ where: { userId: user.id, endedAt: null }, data: { endedAt: new Date() } });
}

export async function changePassword(userId: bigint, input: ChangePasswordInput): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw AppError.unauthorized('unauthorized');

  const ok = await verifyPassword(user.passwordHash, input.currentPassword);
  if (!ok) throw AppError.unauthorized('invalid_credentials');

  const otpOutcome = await verifyOtp('change', user.phone, input.otp);
  if (otpOutcome === 'expired') throw AppError.gone('otp_expired');
  if (otpOutcome === 'locked') throw AppError.locked('account_locked');
  if (otpOutcome !== 'ok') throw AppError.unauthorized('otp_mismatch');

  const passwordHash = await hashPassword(input.newPassword);
  await prisma.user.update({
    where: { id: userId },
    data: { passwordHash, tokenVersion: { increment: 1 } },
  });
  await prisma.userSession.updateMany({ where: { userId, endedAt: null }, data: { endedAt: new Date() } });
}

export async function requestChangePasswordOtp(userId: bigint): Promise<{ otpExpireAt: Date }> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { phone: true } });
  if (!user) throw AppError.unauthorized('unauthorized');
  const expireAt = await dispatchOtp('change', user.phone);
  return { otpExpireAt: expireAt };
}
