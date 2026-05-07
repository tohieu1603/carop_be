import { Prisma, Role, UserStatus, KycStatus, KycRequestStatus } from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import { AppError } from '../../lib/app-error.js';
import { assertObjectExistsAndValid } from '../../lib/storage/s3.js';
import { env } from '../../config/env.js';
import { audit } from '../../lib/audit.js';
import { enqueueOutbox } from '../../lib/outbox/index.js';
import { canActOnUser } from '../../lib/rbac/can.js';
import { permissionsForRole } from '../../lib/rbac/permissions.js';
import { getUserStats } from './users.queries.js';
import type { AuthUser } from '../../http/middlewares/auth.js';
import type {
  UpdateProfileInput,
  KycSubmitInput,
  KycDecisionInput,
  BlockUserInput,
  ListUsersInput,
  ListKycInput,
} from './users.dto.js';

const KYC_MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
};

function mimeFromKycKey(key: string): string {
  const ext = key.split('.').pop()?.toLowerCase() ?? '';
  const mime = KYC_MIME_BY_EXT[ext];
  if (!mime) throw AppError.badRequest('invalid_kyc_mime');
  return mime;
}

// Verify each KYC key exists in S3 + magic-bytes match.
// In environments where S3 is unconfigured, fall through (validation already
// asserted key shape via Zod). Wrapping is defensive — production has S3.
async function verifyKycKeys(keys: string[]): Promise<void> {
  if (!env.S3_BUCKET) return;
  for (const key of keys) {
    await assertObjectExistsAndValid(key, mimeFromKycKey(key));
  }
}

function publicProfile(args: {
  id: bigint;
  phone: string;
  email: string | null;
  fullName: string;
  avatarUrl: string | null;
  role: Role;
  status: UserStatus;
  kycStatus: KycStatus;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: args.id.toString(),
    phone: args.phone,
    email: args.email,
    fullName: args.fullName,
    avatarUrl: args.avatarUrl,
    role: args.role,
    status: args.status,
    kycStatus: args.kycStatus,
    createdAt: args.createdAt,
    updatedAt: args.updatedAt,
  };
}

export async function getMe(actor: AuthUser) {
  const user = await prisma.user.findUnique({
    where: { id: actor.id },
    select: {
      id: true,
      phone: true,
      email: true,
      fullName: true,
      avatarUrl: true,
      role: true,
      status: true,
      kycStatus: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  if (!user) throw AppError.unauthorized('unauthorized');

  const stats = await getUserStats(user.id);
  return {
    ...publicProfile(user),
    ratingAvg: stats.ratingAvg,
    dealsCount: stats.dealsCount,
    permissions: permissionsForRole(actor.role),
  };
}

export async function updateMe(actor: AuthUser, input: UpdateProfileInput) {
  // input is already Zod-stripped → only safe fields present.
  const data: Prisma.UserUpdateInput = {};
  if (input.fullName !== undefined) data.fullName = input.fullName;
  if (input.email !== undefined) data.email = input.email;
  if (input.avatarKey !== undefined) data.avatarUrl = input.avatarKey;

  try {
    const user = await prisma.user.update({
      where: { id: actor.id },
      data,
      select: {
        id: true,
        phone: true,
        email: true,
        fullName: true,
        avatarUrl: true,
        role: true,
        status: true,
        kycStatus: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return publicProfile(user);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw AppError.conflict('email_taken');
    }
    throw err;
  }
}

export async function submitKyc(actor: AuthUser, input: KycSubmitInput) {
  if (actor.role !== Role.BUYER && actor.role !== Role.SELLER) {
    throw AppError.forbidden('forbidden');
  }

  await verifyKycKeys([input.frontKey, input.backKey, input.selfieKey]);

  const result = await prisma.$transaction(async (tx) => {
    // Supersede prior PENDING — partial UNIQUE(user_id) WHERE status='PENDING'
    // forces at most one. Mark superseded so the unique slot frees.
    await tx.kycRequest.updateMany({
      where: { userId: actor.id, status: KycRequestStatus.PENDING },
      data: {
        status: KycRequestStatus.REJECTED,
        reason: 'superseded',
        decidedAt: new Date(),
      },
    });

    const created = await tx.kycRequest.create({
      data: {
        userId: actor.id,
        frontKey: input.frontKey,
        backKey: input.backKey,
        selfieKey: input.selfieKey,
        status: KycRequestStatus.PENDING,
      },
      select: { id: true, status: true, createdAt: true },
    });

    await tx.user.update({
      where: { id: actor.id },
      data: { kycStatus: KycStatus.PENDING },
    });

    await audit(
      {
        actorId: actor.id,
        action: 'kyc.submit',
        targetType: 'kyc_request',
        targetId: created.id,
        after: { kycRequestId: created.id.toString() },
      },
      tx,
    );

    return created;
  });

  return {
    id: result.id.toString(),
    status: result.status,
    createdAt: result.createdAt,
  };
}

export async function decideKyc(
  actor: AuthUser,
  kycId: bigint,
  input: KycDecisionInput,
  meta?: { ip?: string | null; userAgent?: string | null },
) {
  if (actor.role !== Role.ADMIN && actor.role !== Role.SUPER_ADMIN) {
    throw AppError.forbidden('forbidden');
  }

  const target = await prisma.kycRequest.findUnique({
    where: { id: kycId },
    select: { id: true, userId: true, status: true },
  });
  if (!target) throw AppError.notFound('kyc_not_found');
  if (target.status !== KycRequestStatus.PENDING) {
    throw AppError.conflict('already_decided', `KYC already ${target.status}`);
  }

  const newKycReqStatus =
    input.decision === 'APPROVE' ? KycRequestStatus.APPROVED : KycRequestStatus.REJECTED;
  const newUserKycStatus =
    input.decision === 'APPROVE' ? KycStatus.APPROVED : KycStatus.REJECTED;

  return prisma.$transaction(async (tx) => {
    // CAS: only flip PENDING → decided; race-safe.
    const upd = await tx.kycRequest.updateMany({
      where: { id: kycId, status: KycRequestStatus.PENDING },
      data: {
        status: newKycReqStatus,
        reviewerId: actor.id,
        reason: input.reason ?? null,
        decidedAt: new Date(),
      },
    });
    if (upd.count === 0) {
      throw AppError.conflict('already_decided');
    }

    await tx.user.update({
      where: { id: target.userId },
      data: { kycStatus: newUserKycStatus },
    });

    await audit(
      {
        actorId: actor.id,
        action: input.decision === 'APPROVE' ? 'kyc.approve' : 'kyc.reject',
        targetType: 'kyc_request',
        targetId: kycId,
        before: { status: target.status },
        after: { status: newKycReqStatus, reason: input.reason ?? null },
        ip: meta?.ip ?? null,
        userAgent: meta?.userAgent ?? null,
      },
      tx,
    );

    await enqueueOutbox(tx, 'kyc.decided', {
      kycRequestId: kycId.toString(),
      userId: target.userId.toString(),
      decision: input.decision,
    });

    return {
      id: kycId.toString(),
      userId: target.userId.toString(),
      status: newKycReqStatus,
      kycStatus: newUserKycStatus,
    };
  });
}

export async function blockUser(
  actor: AuthUser,
  targetId: bigint,
  input: BlockUserInput,
  meta?: { ip?: string | null; userAgent?: string | null },
) {
  const target = await prisma.user.findUnique({
    where: { id: targetId },
    select: { id: true, role: true, status: true },
  });
  if (!target) throw AppError.notFound('user_not_found');

  if (!canActOnUser(actor, 'block', target)) {
    throw AppError.forbidden('forbidden');
  }
  if (target.status === UserStatus.BLOCKED) {
    throw AppError.conflict('already_blocked');
  }

  await prisma.$transaction(async (tx) => {
    // Bump tokenVersion to invalidate access tokens; close all open sessions.
    await tx.user.update({
      where: { id: targetId },
      data: {
        status: UserStatus.BLOCKED,
        tokenVersion: { increment: 1 },
      },
    });
    await tx.userSession.updateMany({
      where: { userId: targetId, endedAt: null },
      data: { endedAt: new Date() },
    });

    await audit(
      {
        actorId: actor.id,
        action: 'user.block',
        targetType: 'user',
        targetId,
        before: { status: target.status, role: target.role },
        after: { status: 'BLOCKED', reason: input.reason },
        ip: meta?.ip ?? null,
        userAgent: meta?.userAgent ?? null,
      },
      tx,
    );

    await enqueueOutbox(tx, 'user.blocked', {
      userId: targetId.toString(),
      reason: input.reason,
    });
  });

  return { id: targetId.toString(), status: UserStatus.BLOCKED };
}

export async function unblockUser(
  actor: AuthUser,
  targetId: bigint,
  meta?: { ip?: string | null; userAgent?: string | null },
) {
  const target = await prisma.user.findUnique({
    where: { id: targetId },
    select: { id: true, role: true, status: true },
  });
  if (!target) throw AppError.notFound('user_not_found');
  // Reuse same actor/target rank check — block & unblock share authority.
  if (!canActOnUser(actor, 'block', target)) {
    throw AppError.forbidden('forbidden');
  }
  if (target.status !== UserStatus.BLOCKED) {
    throw AppError.conflict('not_blocked');
  }

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: targetId },
      data: { status: UserStatus.ACTIVE },
    });
    await audit(
      {
        actorId: actor.id,
        action: 'user.unblock',
        targetType: 'user',
        targetId,
        before: { status: 'BLOCKED' },
        after: { status: 'ACTIVE' },
        ip: meta?.ip ?? null,
        userAgent: meta?.userAgent ?? null,
      },
      tx,
    );
  });

  return { id: targetId.toString(), status: UserStatus.ACTIVE };
}

// Cursor: <createdAt-ms>_<id>; sort by (createdAt desc, id desc).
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

export async function listUsers(actor: AuthUser, query: ListUsersInput) {
  if (actor.role !== Role.ADMIN && actor.role !== Role.SUPER_ADMIN) {
    throw AppError.forbidden('forbidden');
  }

  const where: Prisma.UserWhereInput = {};
  if (query.role) where.role = query.role;
  if (query.status) where.status = query.status;
  if (query.q) {
    where.OR = [
      { phone: { contains: query.q, mode: 'insensitive' } },
      { fullName: { contains: query.q, mode: 'insensitive' } },
    ];
  }

  const cur = decodeCursor(query.cursor);
  if (cur) {
    // Keyset: rows strictly older than cursor (createdAt desc, id desc tie-break).
    where.AND = [
      {
        OR: [
          { createdAt: { lt: cur.createdAt } },
          { createdAt: cur.createdAt, id: { lt: cur.id } },
        ],
      },
    ];
  }

  const rows = await prisma.user.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: {
      id: true,
      phone: true,
      email: true,
      fullName: true,
      role: true,
      status: true,
      kycStatus: true,
      createdAt: true,
    },
  });

  const hasMore = rows.length > query.limit;
  const slice = hasMore ? rows.slice(0, query.limit) : rows;
  const last = slice[slice.length - 1];
  const nextCursor =
    hasMore && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null;

  return {
    items: slice.map((u) => ({
      id: u.id.toString(),
      phone: u.phone,
      email: u.email,
      fullName: u.fullName,
      role: u.role,
      status: u.status,
      kycStatus: u.kycStatus,
      createdAt: u.createdAt,
    })),
    nextCursor,
  };
}

export async function listKycRequests(actor: AuthUser, query: ListKycInput) {
  if (actor.role !== Role.ADMIN && actor.role !== Role.SUPER_ADMIN) {
    throw AppError.forbidden('forbidden');
  }

  const where: Prisma.KycRequestWhereInput = {};
  where.status = query.status ?? KycRequestStatus.PENDING;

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

  const rows = await prisma.kycRequest.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: {
      id: true,
      userId: true,
      frontKey: true,
      backKey: true,
      selfieKey: true,
      status: true,
      reviewerId: true,
      reason: true,
      createdAt: true,
      decidedAt: true,
      user: { select: { id: true, fullName: true, phone: true, role: true } },
    },
  });

  const hasMore = rows.length > query.limit;
  const slice = hasMore ? rows.slice(0, query.limit) : rows;
  const last = slice[slice.length - 1];
  const nextCursor =
    hasMore && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null;

  return {
    items: slice.map((k) => ({
      id: k.id.toString(),
      userId: k.userId.toString(),
      frontKey: k.frontKey,
      backKey: k.backKey,
      selfieKey: k.selfieKey,
      status: k.status,
      reviewerId: k.reviewerId ? k.reviewerId.toString() : null,
      reason: k.reason,
      createdAt: k.createdAt,
      decidedAt: k.decidedAt,
      user: {
        id: k.user.id.toString(),
        fullName: k.user.fullName,
        phone: k.user.phone,
        role: k.user.role,
      },
    })),
    nextCursor,
  };
}
