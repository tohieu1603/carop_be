import type { Request, Response, NextFunction } from 'express';
import type { AuthedRequest } from '../../http/middlewares/auth.js';
import { AppError } from '../../lib/app-error.js';
import {
  AdminAcceptOfferDto,
  AdminRejectOfferDto,
  CreateOfferDto,
  ListListingOffersQuery,
  ListMyOffersQuery,
  WithdrawOfferDto,
} from './offers.dto.js';
import * as svc from './offers.service.js';

function ok(res: Response, status: number, data: unknown): void {
  res.status(status).json({ ok: true, data });
}

function parseListingId(raw: string | undefined): string {
  if (!raw) throw AppError.badRequest('invalid_id');
  return raw;
}

function parseOfferId(raw: string | undefined): bigint {
  if (!raw || !/^\d+$/.test(raw)) throw AppError.badRequest('invalid_id');
  try {
    return BigInt(raw);
  } catch {
    throw AppError.badRequest('invalid_id');
  }
}

export async function postCreate(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const listingId = parseListingId(req.params.id);
    const input = CreateOfferDto.parse(req.body);
    const out = await svc.createOffer(u, listingId, input);
    ok(res, 201, out);
  } catch (e) {
    next(e);
  }
}

export async function getMyOffers(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const input = ListMyOffersQuery.parse(req.query);
    const out = await svc.listMyOffers(u, input);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function getSellerView(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const listingId = parseListingId(req.params.id);
    const input = ListListingOffersQuery.parse(req.query);
    const out = await svc.listForSellerMasked(u, listingId, input);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function getAdminList(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const listingId = parseListingId(req.params.id);
    const input = ListListingOffersQuery.parse(req.query);
    const out = await svc.listForAdmin(u, listingId, input);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function postWithdraw(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = parseOfferId(req.params.id);
    WithdrawOfferDto.parse(req.body ?? {});
    const out = await svc.withdraw(u, id);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function postAdminAccept(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = parseOfferId(req.params.id);
    const input = AdminAcceptOfferDto.parse(req.body ?? {});
    const out = await svc.adminAccept(u, id, input);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function postAdminReject(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = parseOfferId(req.params.id);
    const input = AdminRejectOfferDto.parse(req.body);
    const out = await svc.adminReject(u, id, input);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}
