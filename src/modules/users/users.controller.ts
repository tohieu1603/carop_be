import type { Request, Response, NextFunction } from 'express';
import type { AuthedRequest } from '../../http/middlewares/auth.js';
import { AppError } from '../../lib/app-error.js';
import {
  UpdateProfileDto,
  KycSubmitDto,
  KycDecisionDto,
  BlockUserDto,
  ListUsersQuery,
  ListKycQuery,
} from './users.dto.js';
import * as svc from './users.service.js';

function ok(res: Response, status: number, data: unknown): void {
  res.status(status).json({ ok: true, data });
}

function reqMeta(req: Request) {
  return {
    ip: req.ip ?? null,
    userAgent: req.header('user-agent') ?? null,
  };
}

function parseBigIntId(raw: string | undefined): bigint {
  if (!raw || !/^\d+$/.test(raw)) throw AppError.badRequest('invalid_id');
  try {
    return BigInt(raw);
  } catch {
    throw AppError.badRequest('invalid_id');
  }
}

export async function getMe(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    ok(res, 200, await svc.getMe(u));
  } catch (e) {
    next(e);
  }
}

export async function patchMe(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const input = UpdateProfileDto.parse(req.body);
    ok(res, 200, await svc.updateMe(u, input));
  } catch (e) {
    next(e);
  }
}

export async function postKycSubmit(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const input = KycSubmitDto.parse(req.body);
    ok(res, 201, await svc.submitKyc(u, input));
  } catch (e) {
    next(e);
  }
}

export async function postKycDecision(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = parseBigIntId(req.params.id);
    const input = KycDecisionDto.parse(req.body);
    ok(res, 200, await svc.decideKyc(u, id, input, reqMeta(req)));
  } catch (e) {
    next(e);
  }
}

export async function postBlockUser(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = parseBigIntId(req.params.id);
    const input = BlockUserDto.parse(req.body);
    ok(res, 200, await svc.blockUser(u, id, input, reqMeta(req)));
  } catch (e) {
    next(e);
  }
}

export async function postUnblockUser(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = parseBigIntId(req.params.id);
    ok(res, 200, await svc.unblockUser(u, id, reqMeta(req)));
  } catch (e) {
    next(e);
  }
}

export async function getListUsers(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const input = ListUsersQuery.parse(req.query);
    ok(res, 200, await svc.listUsers(u, input));
  } catch (e) {
    next(e);
  }
}

export async function getListKyc(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const input = ListKycQuery.parse(req.query);
    ok(res, 200, await svc.listKycRequests(u, input));
  } catch (e) {
    next(e);
  }
}
