import type { Request, Response, NextFunction } from 'express';
import { env } from '../../config/env.js';
import {
  RegisterDto,
  VerifyOtpDto,
  LoginDto,
  ForgotDto,
  ResetDto,
  ChangePasswordDto,
} from './auth.dto.js';
import * as authService from './auth.service.js';
import { permissionsForRole } from '../../lib/rbac/permissions.js';
import { prisma } from '../../config/prisma.js';
import { AppError } from '../../lib/app-error.js';
import type { AuthedRequest } from '../../http/middlewares/auth.js';

const REFRESH_COOKIE = 'rt';
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function setRefreshCookie(res: Response, token: string): void {
  res.cookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: 'strict',
    domain: env.COOKIE_DOMAIN,
    path: '/api/auth',
    maxAge: REFRESH_TTL_MS,
  });
}

function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: 'strict',
    domain: env.COOKIE_DOMAIN,
    path: '/api/auth',
  });
}

function reqMeta(req: Request) {
  return {
    ip: req.ip ?? undefined,
    userAgent: req.header('user-agent') ?? undefined,
  };
}

function ok(res: Response, status: number, data: unknown): void {
  res.status(status).json({ ok: true, data });
}

export async function postRegister(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = RegisterDto.parse(req.body);
    const result = await authService.register(input);
    ok(res, 201, result);
  } catch (e) {
    next(e);
  }
}

export async function postVerifyOtp(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = VerifyOtpDto.parse(req.body);
    const meta = { ...reqMeta(req), deviceId: input.deviceId };
    const result = await authService.verifyRegistrationOtp(input, meta);
    setRefreshCookie(res, result.refreshToken);
    ok(res, 200, { accessToken: result.accessToken, user: result.user });
  } catch (e) {
    next(e);
  }
}

export async function postLogin(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = LoginDto.parse(req.body);
    const meta = { ...reqMeta(req), deviceId: input.deviceId };
    const result = await authService.login(input, meta);
    setRefreshCookie(res, result.refreshToken);
    ok(res, 200, { accessToken: result.accessToken, user: result.user });
  } catch (e) {
    next(e);
  }
}

export async function postRefresh(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const cookies = (req as Request & { cookies?: Record<string, string> }).cookies ?? {};
    const token = cookies[REFRESH_COOKIE];
    if (!token) throw AppError.unauthorized('missing_refresh');
    const result = await authService.refreshTokens(token, reqMeta(req));
    setRefreshCookie(res, result.refreshToken);
    ok(res, 200, { accessToken: result.accessToken });
  } catch (e) {
    next(e);
  }
}

export async function postLogout(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const cookies = (req as Request & { cookies?: Record<string, string> }).cookies ?? {};
    await authService.logout(cookies[REFRESH_COOKIE]);
    clearRefreshCookie(res);
    res.status(204).end();
  } catch (e) {
    next(e);
  }
}

export async function postLogoutAll(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    await authService.logoutAll(u.id);
    clearRefreshCookie(res);
    res.status(204).end();
  } catch (e) {
    next(e);
  }
}

export async function postForgot(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = ForgotDto.parse(req.body);
    await authService.forgotPassword(input);
    ok(res, 200, { message: 'OTP đã gửi nếu phone hợp lệ' });
  } catch (e) {
    next(e);
  }
}

export async function postReset(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = ResetDto.parse(req.body);
    await authService.resetPassword(input);
    ok(res, 200, { message: 'Mật khẩu đã được đặt lại' });
  } catch (e) {
    next(e);
  }
}

export async function postChangePasswordOtp(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const result = await authService.requestChangePasswordOtp(u.id);
    ok(res, 200, result);
  } catch (e) {
    next(e);
  }
}

export async function postChangePassword(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const input = ChangePasswordDto.parse(req.body);
    await authService.changePassword(u.id, input);
    clearRefreshCookie(res);
    ok(res, 200, { message: 'Mật khẩu đã đổi, vui lòng đăng nhập lại' });
  } catch (e) {
    next(e);
  }
}

export async function getMe(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const user = await prisma.user.findUnique({
      where: { id: u.id },
      select: {
        id: true,
        phone: true,
        email: true,
        fullName: true,
        avatarUrl: true,
        role: true,
        status: true,
        kycStatus: true,
        createdAt: true,
      },
    });
    const permissions = permissionsForRole(u.role);
    if (!user) throw AppError.unauthorized('unauthorized');
    ok(res, 200, {
      user: {
        id: user.id.toString(),
        phone: user.phone,
        email: user.email,
        fullName: user.fullName,
        avatarUrl: user.avatarUrl,
        role: user.role,
        status: user.status,
        kycStatus: user.kycStatus,
        createdAt: user.createdAt,
      },
      permissions,
    });
  } catch (e) {
    next(e);
  }
}
