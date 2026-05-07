import type { Request, Response, NextFunction } from 'express';
import type { AuthedRequest } from '../../http/middlewares/auth.js';
import { AppError } from '../../lib/app-error.js';
import { BlogQuery, CreatePostDto, UpdatePostDto } from './blog.dto.js';
import * as svc from './blog.service.js';

const PUBLIC_CACHE = 'public, max-age=300, stale-while-revalidate=60';

function ok(res: Response, status: number, data: unknown): void {
  res.status(status).json({ ok: true, data });
}

function parseBigIntId(raw: string | undefined): bigint {
  if (!raw || !/^\d+$/.test(raw)) throw AppError.badRequest('invalid_id');
  return BigInt(raw);
}

export async function getList(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = BlogQuery.parse(req.query);
    const out = await svc.listPublic(input);
    res.set('Cache-Control', PUBLIC_CACHE);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function getBySlug(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const slug = req.params.slug;
    if (!slug || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
      throw AppError.badRequest('invalid_slug');
    }
    const out = await svc.getPublicBySlug(slug);
    res.set('Cache-Control', PUBLIC_CACHE);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function postCreate(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const input = CreatePostDto.parse(req.body);
    const out = await svc.create(u, input);
    ok(res, 201, out);
  } catch (e) {
    next(e);
  }
}

export async function patchUpdate(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = parseBigIntId(req.params.id);
    const input = UpdatePostDto.parse(req.body);
    const out = await svc.update(u, id, input);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}

export async function deletePost(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = parseBigIntId(req.params.id);
    const out = await svc.remove(u, id);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}
