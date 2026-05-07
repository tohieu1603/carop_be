import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { DisputeStatus, Prisma, Role } from '@prisma/client';
import type { AuthedRequest } from '../../http/middlewares/auth.js';
import { AppError } from '../../lib/app-error.js';
import { prisma } from '../../config/prisma.js';
import * as txnSvc from '../transactions/transactions.service.js';
import { ResolveDisputeDto } from '../transactions/transactions.dto.js';

function ok(res: Response, status: number, data: unknown): void {
  res.status(status).json({ ok: true, data });
}

function parseBigIntId(raw: string | undefined): bigint {
  if (!raw || !/^\d+$/.test(raw)) throw AppError.badRequest('invalid_dispute_id');
  try {
    return BigInt(raw);
  } catch {
    throw AppError.badRequest('invalid_dispute_id');
  }
}

const ListDisputesQuery = z
  .object({
    status: z.nativeEnum(DisputeStatus).optional(),
    cursor: z
      .string()
      .regex(/^\d+_\d+$/, 'cursor format must be <ms>_<id>')
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

function decodeCursor(c: string | undefined): { createdAt: Date; id: bigint } | null {
  if (!c) return null;
  const [msRaw, idRaw] = c.split('_');
  if (!msRaw || !idRaw) return null;
  const ms = Number(msRaw);
  if (!Number.isFinite(ms)) return null;
  let id: bigint;
  try {
    id = BigInt(idRaw);
  } catch {
    return null;
  }
  return { createdAt: new Date(ms), id };
}

function encodeCursor(row: { createdAt: Date; id: bigint }): string {
  return `${row.createdAt.getTime()}_${row.id.toString()}`;
}

export async function getListDisputes(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    if (u.role !== Role.ADMIN && u.role !== Role.SUPER_ADMIN) {
      throw AppError.forbidden('forbidden');
    }
    const query = ListDisputesQuery.parse(req.query);

    const where: Prisma.DisputeWhereInput = {};
    if (query.status) where.status = query.status;

    const cur = decodeCursor(query.cursor);
    if (cur) {
      where.AND = [
        {
          OR: [
            { createdAt: { lt: cur.createdAt } },
            { createdAt: cur.createdAt, id: { lt: cur.id } },
          ],
        },
      ];
    }

    const rows = await prisma.dispute.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      include: {
        transaction: {
          select: { id: true, listingId: true, finalPrice: true, status: true },
        },
        opener: { select: { id: true, fullName: true, role: true } },
      },
    });

    const hasMore = rows.length > query.limit;
    const slice = hasMore ? rows.slice(0, query.limit) : rows;
    const last = slice[slice.length - 1];
    const nextCursor =
      hasMore && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null;

    ok(res, 200, {
      items: slice.map((d) => ({
        id: d.id.toString(),
        transactionId: d.transactionId.toString(),
        openerId: d.openerId.toString(),
        reason: d.reason,
        evidence: d.evidence,
        status: d.status,
        resolution: d.resolution,
        rationale: d.rationale,
        createdAt: d.createdAt,
        resolvedAt: d.resolvedAt,
        transaction: {
          id: d.transaction.id.toString(),
          listingId: d.transaction.listingId,
          finalPrice: d.transaction.finalPrice.toString(),
          status: d.transaction.status,
        },
        opener: {
          id: d.opener.id.toString(),
          fullName: d.opener.fullName,
          role: d.opener.role,
        },
      })),
      nextCursor,
    });
  } catch (e) {
    next(e);
  }
}

export async function postResolve(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const u = (req as AuthedRequest).user!;
    const id = parseBigIntId(req.params.id);
    const body = ResolveDisputeDto.parse(req.body ?? {});
    const out = await txnSvc.resolveDispute(u, id, body);
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}
