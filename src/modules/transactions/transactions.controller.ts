import type { Request, Response, NextFunction } from 'express';
import type { AuthedRequest } from '../../http/middlewares/auth.js';
import { AppError } from '../../lib/app-error.js';
import { TxnStatus } from '@prisma/client';
import {
  ConfirmReceiptDto,
  CreateTransactionDto,
  OpenDisputeDto,
  PayBalanceDto,
} from './transactions.dto.js';
import * as svc from './transactions.service.js';

function ok(res: Response, status: number, data: unknown): void {
  res.status(status).json({ ok: true, data });
}

function parseBigIntId(raw: string | undefined, label = 'id'): bigint {
  if (!raw || !/^\d+$/.test(raw)) throw AppError.badRequest(`invalid_${label}`);
  try {
    return BigInt(raw);
  } catch {
    throw AppError.badRequest(`invalid_${label}`);
  }
}

export async function postCreate(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const body = CreateTransactionDto.parse(req.body ?? {});
    const out = await svc.create(u, {
      offerId: BigInt(body.offerId),
      finalPrice: BigInt(body.finalPrice),
    });
    ok(res, 201, out);
  } catch (e) {
    next(e);
  }
}

export async function postPayBalance(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const txnId = parseBigIntId(req.params.id, 'transaction_id');
    PayBalanceDto.parse(req.body ?? {});
    const idemKey = (req.header('idempotency-key') ?? '').trim();
    const out = await svc.payBalance(u, txnId, idemKey);
    ok(res, out.replayed ? 200 : 201, out);
  } catch (e) {
    next(e);
  }
}

export async function postConfirmReceipt(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const txnId = parseBigIntId(req.params.id, 'transaction_id');
    ConfirmReceiptDto.parse(req.body ?? {});
    const out = await svc.confirmReceipt(u, txnId);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function postDispute(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const txnId = parseBigIntId(req.params.id, 'transaction_id');
    const body = OpenDisputeDto.parse(req.body ?? {});
    const out = await svc.openDispute(u, txnId, body);
    ok(res, 201, out);
  } catch (e) {
    next(e);
  }
}

export async function getOne(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const txnId = parseBigIntId(req.params.id, 'transaction_id');
    const out = await svc.getOne(u, txnId);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function getMine(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? '20'), 10) || 20, 1), 50);
    const cursor = typeof req.query.cursor === 'string' && /^\d+$/.test(req.query.cursor)
      ? BigInt(req.query.cursor)
      : undefined;
    const out = await svc.listMine(u, cursor === undefined ? { limit } : { limit, cursor });
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function postRunPayout(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const txnId = parseBigIntId(req.params.id, 'transaction_id');
    const out = await svc.payoutJob(txnId, { force: false });
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function getAdminList(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? '20'), 10) || 20, 1), 100);
    const cursor = typeof req.query.cursor === 'string' && /^\d+$/.test(req.query.cursor)
      ? BigInt(req.query.cursor)
      : undefined;
    const statusRaw = typeof req.query.status === 'string' ? req.query.status : undefined;
    const status = statusRaw && (Object.values(TxnStatus) as string[]).includes(statusRaw)
      ? (statusRaw as TxnStatus)
      : undefined;
    const opts = { limit, ...(cursor !== undefined ? { cursor } : {}), ...(status ? { status } : {}) };
    const out = await svc.listAdmin(opts);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}
