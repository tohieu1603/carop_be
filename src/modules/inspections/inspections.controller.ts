import type { Request, Response, NextFunction } from 'express';
import type { AuthedRequest } from '../../http/middlewares/auth.js';
import { AppError } from '../../lib/app-error.js';
import { ListPendingQuery, SubmitReportDto } from './inspections.dto.js';
import * as svc from './inspections.service.js';

function ok(res: Response, status: number, data: unknown): void {
  res.status(status).json({ ok: true, data });
}

function parseRequestId(raw: string | undefined): bigint {
  if (!raw || !/^\d+$/.test(raw)) throw AppError.badRequest('invalid_id');
  try {
    return BigInt(raw);
  } catch {
    throw AppError.badRequest('invalid_id');
  }
}

export async function getListPending(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const input = ListPendingQuery.parse(req.query);
    const out = await svc.listPending(u, input);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function postClaim(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = parseRequestId(req.params.id);
    const out = await svc.claim(u, id);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function postSubmitReport(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = parseRequestId(req.params.id);
    const input = SubmitReportDto.parse(req.body);
    const out = await svc.submitReport(u, id, input);
    ok(res, 201, out);
  } catch (e) {
    next(e);
  }
}

export async function getListingInspection(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = req.params.id;
    if (!id) throw AppError.badRequest('invalid_id');
    const out = await svc.getPublicSummary(id);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}
