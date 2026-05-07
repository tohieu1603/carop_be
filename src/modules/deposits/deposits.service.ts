import {
  DepositStatus,
  LedgerDirection,
  ListingStatus,
  Prisma,
  Role,
} from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/app-error.js';
import { record as recordLedger } from '../../lib/ledger.js';
import { defaultProvider } from '../../lib/payment/index.js';
import type { ParsedWebhookEvent } from '../../lib/payment/provider.js';
import { enqueueOutbox } from '../../lib/outbox/index.js';
import type { AuthUser } from '../../http/middlewares/auth.js';
import { isUuidV4 } from './deposits.dto.js';

const ACTIVE_LISTING_STATUSES: ListingStatus[] = [
  ListingStatus.ACTIVE,
  ListingStatus.HAS_BUYERS,
  ListingStatus.CLOSING,
];

const VIEW_WINDOW_MS = 3 * 24 * 60 * 60 * 1000; // 3 days

function isAdmin(role: Role): boolean {
  return role === Role.ADMIN || role === Role.SUPER_ADMIN;
}

function depositToDto(d: {
  id: bigint;
  amount: bigint;
  status: DepositStatus;
  txnRef: string | null;
  viewBy: Date | null;
  heldAt: Date | null;
  createdAt: Date;
  listingId: string;
}) {
  return {
    id: d.id.toString(),
    listingId: d.listingId,
    amount: d.amount.toString(),
    status: d.status,
    txnRef: d.txnRef,
    viewBy: d.viewBy,
    heldAt: d.heldAt,
    createdAt: d.createdAt,
  };
}

// ---------------- Initiate ----------------

export async function initiate(
  buyer: AuthUser,
  listingId: string,
  idempotencyKey: string,
): Promise<{ depositId: string; amount: string; redirectUrl: string; replayed: boolean }> {
  if (buyer.role !== Role.BUYER) throw AppError.forbidden('forbidden');
  if (!idempotencyKey || !isUuidV4(idempotencyKey)) {
    throw AppError.badRequest('idempotency_key_required', 'Idempotency-Key header must be a UUID v4');
  }

  // Replay-safe: same idempotency key returns existing record without
  // creating a new gateway intent.
  const replay = await prisma.deposit.findUnique({
    where: { idempotencyKey },
    select: {
      id: true,
      buyerId: true,
      listingId: true,
      amount: true,
      txnRef: true,
      status: true,
      viewBy: true,
      heldAt: true,
      createdAt: true,
    },
  });
  if (replay) {
    if (replay.buyerId !== buyer.id || replay.listingId !== listingId) {
      // Idempotency key reused for a different (buyer, listing) — refuse.
      throw AppError.conflict('idempotency_key_conflict');
    }
    return {
      depositId: replay.id.toString(),
      amount: replay.amount.toString(),
      redirectUrl: buildReplayUrl(replay.txnRef),
      replayed: true,
    };
  }

  const listing = await prisma.listing.findUnique({
    where: { id: listingId },
    select: { id: true, status: true, listPrice: true },
  });
  if (!listing) throw AppError.notFound('listing_not_found');
  if (!ACTIVE_LISTING_STATUSES.includes(listing.status)) {
    throw AppError.unprocessable('listing_closed', `Listing status: ${listing.status}`);
  }

  const amount = BigInt(Math.ceil(Number(listing.listPrice) * 0.01));
  if (amount <= 0n) throw AppError.unprocessable('invalid_amount');

  const provider = defaultProvider();

  try {
    const created = await prisma.deposit.create({
      data: {
        buyerId: buyer.id,
        listingId: listing.id,
        amount,
        idempotencyKey,
        status: DepositStatus.PENDING_PAYMENT,
      },
      select: { id: true },
    });

    const intent = await provider.createIntent({
      amount,
      orderId: `deposit:${created.id}`,
      idempotencyKey,
      returnUrl: env.PAYMENT_RETURN_URL,
    });

    // Persist gatewayRef so the webhook can locate the deposit.
    await prisma.deposit.update({
      where: { id: created.id },
      data: { txnRef: intent.gatewayRef },
    });

    return {
      depositId: created.id.toString(),
      amount: amount.toString(),
      redirectUrl: intent.redirectUrl,
      replayed: false,
    };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const target = (err.meta as { target?: string[] | string } | undefined)?.target;
      const targetStr = Array.isArray(target) ? target.join(',') : (target ?? '');
      if (targetStr.includes('idempotency_key')) {
        // A concurrent request raced us with the same key — replay.
        const existing = await prisma.deposit.findUnique({
          where: { idempotencyKey },
        });
        if (existing && existing.buyerId === buyer.id && existing.listingId === listingId) {
          return {
            depositId: existing.id.toString(),
            amount: existing.amount.toString(),
            redirectUrl: buildReplayUrl(existing.txnRef),
            replayed: true,
          };
        }
        throw AppError.conflict('idempotency_key_conflict');
      }
      // Partial unique on (buyer, listing) WHERE status IN (PENDING_PAYMENT, HELD).
      throw AppError.conflict('duplicate_active_deposit', 'Buyer already has an active deposit on this listing');
    }
    throw err;
  }
}

function buildReplayUrl(gatewayRef: string | null): string {
  // For replays we do not re-issue a new redirect; we expose the original
  // gatewayRef so the FE can resume the redirect or display status.
  if (!gatewayRef) return '';
  return `${env.PAYMENT_RETURN_URL}?ref=${encodeURIComponent(gatewayRef)}`;
}

// ---------------- Webhook (verified-event processor) ----------------

// Pre-processing (signature check, replay guard, event_id persistence) lives
// in modules/webhooks/webhooks.service.ts. This function applies the
// already-verified, already-deduped event to deposit state.
export async function processVerifiedEvent(
  event: ParsedWebhookEvent,
  depositId: bigint,
): Promise<{ status: 'processed' | 'ignored'; depositId: string }> {
  await prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRaw<{ id: bigint; status: DepositStatus }[]>`
      SELECT id, status FROM deposits WHERE id = ${depositId} FOR UPDATE
    `;
    const locked = lockedRows[0];
    if (!locked) return;

    if (event.status === 'SUCCESS') {
      if (locked.status !== DepositStatus.PENDING_PAYMENT) return;
      const heldAt = new Date();
      const viewBy = new Date(heldAt.getTime() + VIEW_WINDOW_MS);
      await tx.deposit.update({
        where: { id: depositId },
        data: { status: DepositStatus.HELD, heldAt, viewBy },
      });
      await recordLedger(tx, [
        { account: 'escrow', refType: 'DEPOSIT', refId: depositId, amount: event.amount, direction: LedgerDirection.D },
        { account: 'buyer_intent', refType: 'DEPOSIT', refId: depositId, amount: event.amount, direction: LedgerDirection.C },
      ]);
      await enqueueOutbox(tx, 'deposit.held', {
        depositId: depositId.toString(),
        amount: event.amount.toString(),
      });
    } else if (event.status === 'FAILED') {
      if (locked.status !== DepositStatus.PENDING_PAYMENT) return;
      // No ledger entry — funds never landed in escrow.
      await tx.deposit.update({
        where: { id: depositId },
        data: { status: DepositStatus.PENDING_PAYMENT },
      });
      await enqueueOutbox(tx, 'deposit.payment_failed', {
        depositId: depositId.toString(),
      });
    } else if (event.status === 'REFUND_OK') {
      if (locked.status !== DepositStatus.REFUNDING) return;
      await tx.deposit.update({
        where: { id: depositId },
        data: { status: DepositStatus.REFUNDED },
      });
      await recordLedger(tx, [
        { account: 'buyer_refund', refType: 'REFUND', refId: depositId, amount: event.amount, direction: LedgerDirection.D },
        { account: 'escrow', refType: 'REFUND', refId: depositId, amount: event.amount, direction: LedgerDirection.C },
      ]);
      await enqueueOutbox(tx, 'deposit.refunded', {
        depositId: depositId.toString(),
      });
    } else if (event.status === 'REFUND_FAILED') {
      if (locked.status !== DepositStatus.REFUNDING) return;
      // Roll back to HELD so admin can retry.
      await tx.deposit.update({
        where: { id: depositId },
        data: { status: DepositStatus.HELD },
      });
    }
  });

  return { status: 'processed', depositId: depositId.toString() };
}

// ---------------- Refund (admin) ----------------

export async function refund(actor: AuthUser, depositId: bigint, _reason: string) {
  if (!isAdmin(actor.role)) throw AppError.forbidden('forbidden');

  const provider = defaultProvider();

  const refundResult = await prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRaw<{ id: bigint; status: DepositStatus; amount: bigint; txn_ref: string | null }[]>`
      SELECT id, status, amount, txn_ref FROM deposits WHERE id = ${depositId} FOR UPDATE
    `;
    const row = lockedRows[0];
    if (!row) throw AppError.notFound('deposit_not_found');
    if (row.status !== DepositStatus.HELD) {
      throw AppError.conflict('invalid_status', `Cannot refund deposit in status ${row.status}`);
    }
    if (!row.txn_ref) throw AppError.conflict('missing_gateway_ref');

    const upd = await tx.deposit.updateMany({
      where: { id: depositId, status: DepositStatus.HELD },
      data: { status: DepositStatus.REFUNDING },
    });
    if (upd.count === 0) throw AppError.conflict('invalid_status');

    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        action: 'deposit.refund_initiated',
        targetType: 'deposit',
        targetId: depositId.toString(),
        after: { reason: _reason } as Prisma.InputJsonValue,
      },
    });

    return { txnRef: row.txn_ref, amount: row.amount };
  });

  // Call gateway outside the DB txn — network calls don't belong inside locks.
  await provider.refund({
    gatewayRef: refundResult.txnRef,
    amount: refundResult.amount,
    idempotencyKey: `refund:${depositId.toString()}`,
  });

  return { id: depositId.toString(), status: DepositStatus.REFUNDING };
}

// ---------------- Apply (internal — called by transactions phase) ----------------

export async function applyToTransaction(
  tx: Prisma.TransactionClient,
  depositId: bigint,
): Promise<{ amount: bigint }> {
  const lockedRows = await tx.$queryRaw<{ id: bigint; status: DepositStatus; amount: bigint }[]>`
    SELECT id, status, amount FROM deposits WHERE id = ${depositId} FOR UPDATE
  `;
  const row = lockedRows[0];
  if (!row) throw AppError.notFound('deposit_not_found');
  if (row.status !== DepositStatus.HELD) {
    throw AppError.conflict('invalid_status', `Cannot apply deposit in status ${row.status}`);
  }
  const upd = await tx.deposit.updateMany({
    where: { id: depositId, status: DepositStatus.HELD },
    data: { status: DepositStatus.APPLIED },
  });
  if (upd.count === 0) throw AppError.conflict('invalid_status');

  await recordLedger(tx, [
    { account: 'escrow_buyer_balance', refType: 'DEPOSIT_APPLY', refId: depositId, amount: row.amount, direction: LedgerDirection.D },
    { account: 'escrow_deposit', refType: 'DEPOSIT_APPLY', refId: depositId, amount: row.amount, direction: LedgerDirection.C },
  ]);

  return { amount: row.amount };
}

// ---------------- Forfeit (cron) ----------------

export async function forfeitOverdue(now: Date = new Date()): Promise<{ count: number }> {
  // Pluck candidates first to keep the txn small. The view_by < now() filter
  // selects deposits where the buyer no-showed past the 3-day window.
  const candidates = await prisma.deposit.findMany({
    where: {
      status: DepositStatus.HELD,
      viewBy: { lt: now },
    },
    select: { id: true, amount: true },
    take: 500,
  });

  let count = 0;
  for (const c of candidates) {
    try {
      await prisma.$transaction(async (tx) => {
        const upd = await tx.deposit.updateMany({
          where: { id: c.id, status: DepositStatus.HELD },
          data: { status: DepositStatus.FORFEITED },
        });
        if (upd.count === 0) return; // raced — skip
        await recordLedger(tx, [
          { account: 'buyer_intent', refType: 'FORFEIT', refId: c.id, amount: c.amount, direction: LedgerDirection.D },
          { account: 'platform_revenue', refType: 'FORFEIT', refId: c.id, amount: c.amount, direction: LedgerDirection.C },
        ]);
        await enqueueOutbox(tx, 'deposit.forfeited', {
          depositId: c.id.toString(),
          amount: c.amount.toString(),
        });
        count += 1;
      });
    } catch {
      // swallow per-row failures — operator can re-run.
    }
  }
  return { count };
}

// ---------------- Read helpers ----------------

export async function getOwn(buyer: AuthUser, depositId: bigint) {
  const d = await prisma.deposit.findUnique({
    where: { id: depositId },
    select: {
      id: true,
      buyerId: true,
      listingId: true,
      amount: true,
      status: true,
      txnRef: true,
      viewBy: true,
      heldAt: true,
      createdAt: true,
    },
  });
  if (!d) throw AppError.notFound('deposit_not_found');
  if (d.buyerId !== buyer.id && !isAdmin(buyer.role)) {
    throw AppError.forbidden('not_owner');
  }
  return depositToDto(d);
}

// Buyer "my deposits" list. Admin can also call to view any buyer's history
// when supplied with a buyerId in the query.
export async function listMine(
  actor: AuthUser,
  opts: { limit: number; cursor?: bigint; status?: DepositStatus },
) {
  const where: Prisma.DepositWhereInput = {
    buyerId: actor.id,
    ...(opts.status ? { status: opts.status } : {}),
  };
  const rows = await prisma.deposit.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: opts.limit + 1,
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    select: {
      id: true,
      listingId: true,
      amount: true,
      status: true,
      txnRef: true,
      viewBy: true,
      heldAt: true,
      createdAt: true,
    },
  });
  const hasMore = rows.length > opts.limit;
  const slice = hasMore ? rows.slice(0, opts.limit) : rows;
  const nextCursor = hasMore ? slice[slice.length - 1]?.id.toString() ?? null : null;
  return { items: slice.map(depositToDto), nextCursor };
}

export async function listAdmin(opts: {
  limit: number;
  cursor?: bigint;
  status?: DepositStatus;
}) {
  const where: Prisma.DepositWhereInput = {
    ...(opts.status ? { status: opts.status } : {}),
  };
  const rows = await prisma.deposit.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: opts.limit + 1,
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    select: {
      id: true,
      buyerId: true,
      listingId: true,
      amount: true,
      status: true,
      txnRef: true,
      viewBy: true,
      heldAt: true,
      createdAt: true,
    },
  });
  const hasMore = rows.length > opts.limit;
  const slice = hasMore ? rows.slice(0, opts.limit) : rows;
  const nextCursor = hasMore ? slice[slice.length - 1]?.id.toString() ?? null : null;
  return {
    items: slice.map((d) => ({
      ...depositToDto(d),
      buyerId: d.buyerId.toString(),
    })),
    nextCursor,
  };
}
