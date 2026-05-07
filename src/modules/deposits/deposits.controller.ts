import type { Request, Response, NextFunction } from 'express';
import type { AuthedRequest } from '../../http/middlewares/auth.js';
import { AppError } from '../../lib/app-error.js';
import { InitiateDepositDto, RefundDepositDto } from './deposits.dto.js';
import * as svc from './deposits.service.js';

function ok(res: Response, status: number, data: unknown): void {
  res.status(status).json({ ok: true, data });
}

function parseDepositId(raw: string | undefined): bigint {
  if (!raw || !/^\d+$/.test(raw)) throw AppError.badRequest('invalid_id');
  try {
    return BigInt(raw);
  } catch {
    throw AppError.badRequest('invalid_id');
  }
}

export async function postInitiate(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = req.params.id;
    if (!id) throw AppError.badRequest('invalid_listing_id');
    InitiateDepositDto.parse(req.body ?? {});
    const idemKey = (req.header('idempotency-key') ?? '').trim();
    const out = await svc.initiate(u, id, idemKey);
    ok(res, out.replayed ? 200 : 201, out);
  } catch (e) {
    next(e);
  }
}

export async function postRefund(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = parseDepositId(req.params.id);
    const input = RefundDepositDto.parse(req.body);
    const out = await svc.refund(u, id, input.reason);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function getMine(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = parseDepositId(req.params.id);
    const out = await svc.getOwn(u, id);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

// Admin-only trigger for the forfeit-overdue job. The real schedule lives in
// phase 15 (BullMQ cron); this endpoint exists so tests / on-call can run the
// job manually.
export async function postRunForfeit(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const out = await svc.forfeitOverdue();
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

import { DepositStatus } from '@prisma/client';

function parseListOpts(req: Request, maxLimit = 50): {
  limit: number;
  cursor?: bigint;
  status?: DepositStatus;
} {
  const limit = Math.min(
    Math.max(parseInt(String(req.query.limit ?? '20'), 10) || 20, 1),
    maxLimit,
  );
  const cursorStr = typeof req.query.cursor === 'string' ? req.query.cursor : '';
  const cursor = /^\d+$/.test(cursorStr) ? BigInt(cursorStr) : undefined;
  const statusRaw = typeof req.query.status === 'string' ? req.query.status : undefined;
  const status =
    statusRaw && (Object.values(DepositStatus) as string[]).includes(statusRaw)
      ? (statusRaw as DepositStatus)
      : undefined;
  return {
    limit,
    ...(cursor !== undefined ? { cursor } : {}),
    ...(status ? { status } : {}),
  };
}

export async function getMineList(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const opts = parseListOpts(req);
    const out = await svc.listMine(u, opts);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function getAdminList(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const opts = parseListOpts(req, 100);
    const out = await svc.listAdmin(opts);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}
