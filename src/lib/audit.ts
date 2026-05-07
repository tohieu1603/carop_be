// Append-only audit-log writer. Spec sheets 02 and 14 (UC3) require every
// admin/system mutation to be recorded with actor, before/after, IP, UA. The
// writer accepts an optional Prisma transaction so callers can persist the
// audit row in the same DB transaction as the action it describes.

import { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma.js';
import { logger } from '../config/logger.js';

type Tx = Prisma.TransactionClient;

export type AuditInput = {
  actorId?: bigint | string | null;
  action: string; // e.g. 'user.block', 'kyc.approve', 'offer.accept'
  targetType?: string | null;
  targetId?: string | bigint | number | null;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
  userAgent?: string | null;
};

function toJson(v: unknown): Prisma.InputJsonValue | undefined {
  if (v === undefined) return undefined;
  // Coerce BigInts (Prisma JSON columns reject native bigint).
  return JSON.parse(
    JSON.stringify(v, (_k, val) => (typeof val === 'bigint' ? val.toString() : val)),
  ) as Prisma.InputJsonValue;
}

function normaliseActor(actorId: AuditInput['actorId']): bigint | null {
  if (actorId == null) return null;
  if (typeof actorId === 'bigint') return actorId;
  try {
    return BigInt(actorId);
  } catch {
    return null;
  }
}

export async function audit(input: AuditInput, tx?: Tx): Promise<void> {
  const client = tx ?? prisma;
  try {
    await client.auditLog.create({
      data: {
        actorId: normaliseActor(input.actorId),
        action: input.action,
        targetType: input.targetType ?? null,
        targetId: input.targetId == null ? null : String(input.targetId),
        ...(input.before !== undefined ? { before: toJson(input.before) } : {}),
        ...(input.after !== undefined ? { after: toJson(input.after) } : {}),
        ip: input.ip ?? null,
        userAgent: input.userAgent ?? null,
      },
    });
  } catch (err) {
    // Audit failure must never break the business action — log loudly instead.
    logger.error({ err, action: input.action }, 'audit_log_write_failed');
  }
}
