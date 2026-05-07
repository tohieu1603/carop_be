import type { Request, Response, NextFunction } from 'express';
import type { AuthedRequest } from '../../http/middlewares/auth.js';
import { AppError } from '../../lib/app-error.js';
import {
  CreateListingDto,
  UpdateListingDto,
  BrowseListingsQuery,
  MarkSoldDto,
} from './listings.dto.js';
import * as svc from './listings.service.js';

function ok(res: Response, status: number, data: unknown): void {
  res.status(status).json({ ok: true, data });
}

export async function postCreate(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const input = CreateListingDto.parse(req.body);
    const out = await svc.create(u, input);
    ok(res, 201, out);
  } catch (e) {
    next(e);
  }
}

export async function getBrowse(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user;
    const input = BrowseListingsQuery.parse(req.query);
    const out = await svc.browse(input, u);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function getDetail(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user;
    const id = req.params.id;
    if (!id) throw AppError.badRequest('invalid_id');
    const out = await svc.detail(id, u);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function patchUpdate(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = req.params.id;
    if (!id) throw AppError.badRequest('invalid_id');
    const input = UpdateListingDto.parse(req.body);
    const out = await svc.updateDraft(u, id, input);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function postHide(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = req.params.id;
    if (!id) throw AppError.badRequest('invalid_id');
    const out = await svc.hide(u, id);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function postUnhide(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = req.params.id;
    if (!id) throw AppError.badRequest('invalid_id');
    const out = await svc.unhide(u, id);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function postApprove(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = req.params.id;
    if (!id) throw AppError.badRequest('invalid_id');
    const out = await svc.approve(u, id);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function postMarkSold(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = req.params.id;
    if (!id) throw AppError.badRequest('invalid_id');
    const input = MarkSoldDto.parse(req.body);
    const out = await svc.markSold(u, id, BigInt(input.finalPrice));
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

import { ListingStatus } from '@prisma/client';

export async function getMine(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? '20'), 10) || 20, 1), 50);
    const cursor =
      typeof req.query.cursor === 'string' && req.query.cursor.length > 0
        ? req.query.cursor
        : undefined;
    const statusRaw = typeof req.query.status === 'string' ? req.query.status : undefined;
    const status = statusRaw && (Object.values(ListingStatus) as string[]).includes(statusRaw)
      ? (statusRaw as ListingStatus)
      : undefined;
    const opts = {
      limit,
      ...(cursor ? { cursor } : {}),
      ...(status ? { status } : {}),
    };
    const out = await svc.listMine(u, opts);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}
