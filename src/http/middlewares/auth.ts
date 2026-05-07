import type { Request, Response, NextFunction } from 'express';
import { prisma } from '../../config/prisma.js';
import { verifyAccess } from '../../lib/jwt.js';
import { AppError } from '../../lib/app-error.js';
import { Role, UserStatus } from '@prisma/client';

export type AuthUser = {
  id: bigint;
  role: Role;
  status: UserStatus;
  tokenVersion: number;
};

export type AuthedRequest = Request & { user?: AuthUser };

function extractToken(req: Request): string | null {
  const h = req.header('authorization');
  if (!h) return null;
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  if (!m || !m[1]) return null;
  return m[1];
}

async function loadUser(token: string): Promise<AuthUser> {
  let claims: ReturnType<typeof verifyAccess>;
  try {
    claims = verifyAccess(token);
  } catch {
    throw AppError.unauthorized('invalid_token', 'Invalid or expired access token');
  }
  const idStr = claims.sub;
  if (!idStr) throw AppError.unauthorized('invalid_token');

  let id: bigint;
  try {
    id = BigInt(idStr);
  } catch {
    throw AppError.unauthorized('invalid_token');
  }

  const user = await prisma.user.findUnique({
    where: { id },
    select: { id: true, role: true, status: true, tokenVersion: true },
  });
  if (!user) throw AppError.unauthorized('invalid_token');
  if (user.tokenVersion !== claims.tv) throw AppError.unauthorized('token_revoked');
  if (user.status !== UserStatus.ACTIVE) throw AppError.forbidden('status_disabled');

  return user;
}

export function authRequired(req: Request, _res: Response, next: NextFunction): void {
  const token = extractToken(req);
  if (!token) {
    next(AppError.unauthorized('unauthorized'));
    return;
  }
  loadUser(token)
    .then((user) => {
      (req as AuthedRequest).user = user;
      next();
    })
    .catch(next);
}

export function authOptional(req: Request, _res: Response, next: NextFunction): void {
  const token = extractToken(req);
  if (!token) {
    next();
    return;
  }
  loadUser(token)
    .then((user) => {
      (req as AuthedRequest).user = user;
      next();
    })
    .catch(() => {
      // Optional: ignore failure, proceed without user.
      next();
    });
}

export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const u = (req as AuthedRequest).user;
    if (!u) return next(AppError.unauthorized('unauthorized'));
    if (!roles.includes(u.role)) return next(AppError.forbidden('forbidden'));
    next();
  };
}
