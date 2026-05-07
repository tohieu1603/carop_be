import type { Request, Response, NextFunction } from 'express';
import { AppError } from '../../lib/app-error.js';
import {
  AdminListingsQuery,
  FunnelQuery,
  SummaryQuery,
} from './reports.dto.js';
import * as svc from './reports.service.js';

function ok(res: Response, status: number, data: unknown): void {
  res.status(status).json({ ok: true, data });
}

export async function getSummary(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = SummaryQuery.parse(req.query);
    const out = await svc.summary(input.range);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function getAdminListings(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const input = AdminListingsQuery.parse(req.query);
    const out = await svc.adminListings(input);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function getFunnel(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = FunnelQuery.parse(req.query);
    const from = new Date(`${input.from}T00:00:00.000Z`);
    // Make `to` inclusive of the last day by adding 24h before the < bound.
    const toInclusive = new Date(`${input.to}T00:00:00.000Z`);
    const to = new Date(toInclusive.getTime() + 24 * 60 * 60 * 1000);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      throw AppError.badRequest('invalid_date_range');
    }
    const out = await svc.funnel({ from, to });
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}
