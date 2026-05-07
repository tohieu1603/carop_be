import type { Request, Response, NextFunction } from 'express';
import type { AuthedRequest } from '../../http/middlewares/auth.js';
import { AppError } from '../../lib/app-error.js';
import * as svc from './notifications.service.js';

function ok(res: Response, status: number, data: unknown): void {
  res.status(status).json({ ok: true, data });
}

function parseBigIntId(raw: string | undefined, label = 'id'): bigint {
  if (!raw || !/^\d+$/.test(raw)) throw AppError.badRequest(`invalid_${label}`);
  return BigInt(raw);
}

export async function getList(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? '20'), 10) || 20, 1), 50);
    const cursor =
      typeof req.query.cursor === 'string' && /^\d+$/.test(req.query.cursor)
        ? BigInt(req.query.cursor)
        : undefined;
    const unreadOnly = req.query.unread === 'true' || req.query.unread === '1';
    const out = await svc.list(
      u,
      cursor === undefined ? { limit, unreadOnly } : { limit, unreadOnly, cursor },
    );
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function postRead(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = parseBigIntId(req.params.id, 'notification_id');
    const out = await svc.markRead(u, id);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function postReadAll(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const out = await svc.markAllRead(u);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}
