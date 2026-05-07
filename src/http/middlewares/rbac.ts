// Express middleware sugar for the RBAC matrix in src/lib/rbac/permissions.ts.
//
// `requirePermission(resource, action)` checks the coarse role permission
// (e.g. ADMIN can `offer:accept`). It does NOT verify ownership/scope —
// controllers must call the appropriate `canOnTarget` helper after loading
// the entity. This split keeps the middleware fast (no DB) and lets us issue
// a 404 (instead of 403) when an entity does not exist.

import type { Request, Response, NextFunction } from 'express';
import { Role } from '@prisma/client';
import { AppError } from '../../lib/app-error.js';
import { hasPermission, type Permission, type Resource, type RoleOrGuest } from '../../lib/rbac/permissions.js';
import type { AuthedRequest } from './auth.js';

function actorRole(req: Request): RoleOrGuest {
  const u = (req as AuthedRequest).user;
  return u?.role ?? 'GUEST';
}

export function requirePermission<R extends Resource>(resource: R, action: string) {
  const perm = `${resource}:${action}` as Permission;
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (hasPermission(actorRole(req), perm)) return next();
    next((req as AuthedRequest).user ? AppError.forbidden('forbidden') : AppError.unauthorized('unauthorized'));
  };
}

export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const u = (req as AuthedRequest).user;
    if (!u) return next(AppError.unauthorized('unauthorized'));
    if (!roles.includes(u.role)) return next(AppError.forbidden('forbidden'));
    next();
  };
}
