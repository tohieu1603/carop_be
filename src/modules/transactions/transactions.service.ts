import {
  DepositStatus,
  DisputeStatus,
  LedgerDirection,
  ListingStatus,
  OfferStatus,
  Prisma,
  Role,
  TxnStatus,
} from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/app-error.js';
import { record as recordLedger } from '../../lib/ledger.js';
import { defaultProvider } from '../../lib/payment/index.js';
import type { ParsedWebhookEvent } from '../../lib/payment/provider.js';
import * as deposits from '../deposits/deposits.service.js';
import {
  cancelPayout,
  schedulePayout,
} from '../../lib/queues/payout.queue.js';
import { enqueueOutbox } from '../../lib/outbox/index.js';
import type { AuthUser } from '../../http/middlewares/auth.js';
import { isUuidV4 } from './transactions.dto.js';

const COMMISSION_BPS = 400n; // 4.00%

function isAdmin(role: Role): boolean {
  return role === Role.ADMIN || role === Role.SUPER_ADMIN;
}

function commissionFor(finalPrice: bigint): bigint {
  return (finalPrice * COMMISSION_BPS) / 10_000n;
}

function txnToDto(t: {
  id: bigint;
  listingId: string;
  buyerId: bigint;
  sellerId: bigint;
  offerId: bigint;
  depositId: bigint | null;
  finalPrice: bigint;
  commission: bigint;
  status: TxnStatus;
  frozen: boolean;
  balanceTxnRef: string | null;
  createdAt: Date;
  paidOutAt: Date | null;
}) {
  return {
    id: t.id.toString(),
    listingId: t.listingId,
    buyerId: t.buyerId.toString(),
    sellerId: t.sellerId.toString(),
    offerId: t.offerId.toString(),
    depositId: t.depositId ? t.depositId.toString() : null,
    finalPrice: t.finalPrice.toString(),
    commission: t.commission.toString(),
    status: t.status,
    frozen: t.frozen,
    balanceTxnRef: t.balanceTxnRef,
    createdAt: t.createdAt,
    paidOutAt: t.paidOutAt,
  };
}

const TXN_SELECT = {
  id: true,
  listingId: true,
  buyerId: true,
  sellerId: true,
  offerId: true,
  depositId: true,
  finalPrice: true,
  commission: true,
  status: true,
  frozen: true,
  balanceIdempotencyKey: true,
  balanceTxnRef: true,
  createdAt: true,
  paidOutAt: true,
} as const;

// ---------------- Admin: create transaction ----------------

export async function create(
  admin: AuthUser,
  input: { offerId: bigint; finalPrice: bigint },
) {
  if (!isAdmin(admin.role)) throw AppError.forbidden('forbidden');

  const txn = await prisma.$transaction(async (tx) => {
    // Lock the offer first; the listing/transaction follow.
    const offerRows = await tx.$queryRaw<
      {
        id: bigint;
        listing_id: string;
        buyer_id: bigint;
        amount: bigint;
        status: OfferStatus;
      }[]
    >`SELECT id, listing_id, buyer_id, amount, status FROM offers WHERE id = ${input.offerId} FOR UPDATE`;
    const offer = offerRows[0];
    if (!offer) throw AppError.notFound('offer_not_found');
    if (offer.status !== OfferStatus.ACCEPTED) {
      throw AppError.conflict('offer_not_accepted', `Offer status: ${offer.status}`);
    }

    const listingRows = await tx.$queryRaw<
      {
        id: string;
        seller_id: bigint;
        min_price: bigint;
        list_price: bigint;
        status: ListingStatus;
      }[]
    >`SELECT id, seller_id, min_price, list_price, status FROM listings WHERE id = ${offer.listing_id} FOR UPDATE`;
    const listing = listingRows[0];
    if (!listing) throw AppError.notFound('listing_not_found');
    if (listing.status !== ListingStatus.CLOSING) {
      throw AppError.conflict('listing_not_closing', `Listing status: ${listing.status}`);
    }

    if (
      input.finalPrice < listing.min_price ||
      input.finalPrice > listing.list_price
    ) {
      throw AppError.unprocessable(
        'final_price_out_of_range',
        `Allowed: [${listing.min_price.toString()}, ${listing.list_price.toString()}]`,
      );
    }

    const existing = await tx.transaction.findUnique({
      where: { offerId: offer.id },
      select: { id: true },
    });
    if (existing) throw AppError.conflict('transaction_already_exists');

    // The buyer's HELD deposit (if any) attaches to the txn so the balance
    // payment can offset against it later. Optional — admin may close a deal
    // without a deposit (rare).
    const heldDeposit = await tx.deposit.findFirst({
      where: {
        buyerId: offer.buyer_id,
        listingId: listing.id,
        status: DepositStatus.HELD,
      },
      select: { id: true },
    });

    const created = await tx.transaction.create({
      data: {
        listingId: listing.id,
        buyerId: offer.buyer_id,
        sellerId: listing.seller_id,
        offerId: offer.id,
        depositId: heldDeposit?.id ?? null,
        finalPrice: input.finalPrice,
        commission: commissionFor(input.finalPrice),
        status: TxnStatus.PENDING_BALANCE,
      },
      select: TXN_SELECT,
    });

    await enqueueOutbox(tx, 'transaction.created', {
      transactionId: created.id.toString(),
      listingId: created.listingId,
      buyerId: created.buyerId.toString(),
      sellerId: created.sellerId.toString(),
    });

    await tx.auditLog.create({
      data: {
        actorId: admin.id,
        action: 'transaction.created',
        targetType: 'transaction',
        targetId: created.id.toString(),
        after: {
          offerId: created.offerId.toString(),
          finalPrice: created.finalPrice.toString(),
        } as Prisma.InputJsonValue,
      },
    });

    return created;
  });

  return txnToDto(txn);
}

// ---------------- Buyer: pay balance (idempotent) ----------------

export async function payBalance(
  buyer: AuthUser,
  txnId: bigint,
  idempotencyKey: string,
): Promise<{
  transactionId: string;
  amount: string;
  redirectUrl: string;
  replayed: boolean;
}> {
  if (buyer.role !== Role.BUYER) throw AppError.forbidden('forbidden');
  if (!idempotencyKey || !isUuidV4(idempotencyKey)) {
    throw AppError.badRequest(
      'idempotency_key_required',
      'Idempotency-Key header must be a UUID v4',
    );
  }

  const txn = await prisma.transaction.findUnique({
    where: { id: txnId },
    select: TXN_SELECT,
  });
  if (!txn) throw AppError.notFound('transaction_not_found');
  if (txn.buyerId !== buyer.id) throw AppError.forbidden('not_owner');

  // Replay: same idempotency key → return the same intent.
  if (txn.balanceIdempotencyKey === idempotencyKey) {
    const replayAmount = await computeBalanceAmount(txn);
    return {
      transactionId: txn.id.toString(),
      amount: replayAmount.toString(),
      redirectUrl: buildReplayUrl(txn.balanceTxnRef),
      replayed: true,
    };
  }
  if (txn.balanceIdempotencyKey && txn.balanceIdempotencyKey !== idempotencyKey) {
    throw AppError.conflict('idempotency_key_conflict');
  }

  if (txn.status !== TxnStatus.PENDING_BALANCE) {
    throw AppError.conflict('invalid_status', `Transaction status: ${txn.status}`);
  }
  if (txn.frozen) throw AppError.conflict('transaction_frozen');

  const balanceAmount = await computeBalanceAmount(txn);
  if (balanceAmount <= 0n) {
    throw AppError.unprocessable('balance_already_settled');
  }

  const provider = defaultProvider();

  try {
    // Reserve idempotency key first — race-safe via UNIQUE constraint.
    await prisma.transaction.update({
      where: { id: txn.id },
      data: { balanceIdempotencyKey: idempotencyKey },
    });

    const intent = await provider.createIntent({
      amount: balanceAmount,
      orderId: `balance:${txn.id.toString()}`,
      idempotencyKey,
      returnUrl: env.PAYMENT_RETURN_URL,
    });

    await prisma.transaction.update({
      where: { id: txn.id },
      data: { balanceTxnRef: intent.gatewayRef },
    });

    return {
      transactionId: txn.id.toString(),
      amount: balanceAmount.toString(),
      redirectUrl: intent.redirectUrl,
      replayed: false,
    };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const target = (err.meta as { target?: string[] | string } | undefined)?.target;
      const targetStr = Array.isArray(target) ? target.join(',') : (target ?? '');
      if (targetStr.includes('balance_idempotency_key')) {
        // Concurrent request raced with same key — replay if same intent.
        const existing = await prisma.transaction.findUnique({
          where: { id: txn.id },
          select: TXN_SELECT,
        });
        if (existing && existing.balanceIdempotencyKey === idempotencyKey) {
          const replayAmount = await computeBalanceAmount(existing);
          return {
            transactionId: existing.id.toString(),
            amount: replayAmount.toString(),
            redirectUrl: buildReplayUrl(existing.balanceTxnRef),
            replayed: true,
          };
        }
        throw AppError.conflict('idempotency_key_conflict');
      }
    }
    throw err;
  }
}

function buildReplayUrl(gatewayRef: string | null): string {
  if (!gatewayRef) return '';
  return `${env.PAYMENT_RETURN_URL}?ref=${encodeURIComponent(gatewayRef)}`;
}

async function computeBalanceAmount(txn: {
  finalPrice: bigint;
  depositId: bigint | null;
}): Promise<bigint> {
  if (!txn.depositId) return txn.finalPrice;
  const dep = await prisma.deposit.findUnique({
    where: { id: txn.depositId },
    select: { amount: true },
  });
  if (!dep) return txn.finalPrice;
  return txn.finalPrice - dep.amount;
}

// ---------------- Webhook: balance event ----------------

export async function processBalanceEvent(event: ParsedWebhookEvent): Promise<void> {
  const txnRef = event.txnRef;
  const txn = await prisma.transaction.findUnique({
    where: { balanceTxnRef: txnRef },
    select: { id: true, status: true },
  });
  if (!txn) return; // dispatcher already marked the event processed/ignored.

  if (event.status === 'SUCCESS') {
    await markBalanceHeld(txn.id, event.amount);
  } else if (event.status === 'FAILED') {
    // Leave status PENDING_BALANCE so buyer can retry with new key. The
    // outbox emit goes inside its own short txn so worker semantics stay
    // uniform across topics.
    await prisma.$transaction(async (tx) => {
      await enqueueOutbox(tx, 'transaction.balance_failed', {
        transactionId: txn.id.toString(),
      });
    });
  }
}

async function markBalanceHeld(txnId: bigint, paidAmount: bigint): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRaw<
      {
        id: bigint;
        status: TxnStatus;
        deposit_id: bigint | null;
        final_price: bigint;
      }[]
    >`SELECT id, status, deposit_id, final_price FROM transactions WHERE id = ${txnId} FOR UPDATE`;
    const locked = lockedRows[0];
    if (!locked) return;
    if (locked.status !== TxnStatus.PENDING_BALANCE) return; // idempotent

    await tx.transaction.update({
      where: { id: txnId },
      data: { status: TxnStatus.BALANCE_HELD },
    });

    // Apply linked deposit (if any) — locks the deposit row, flips it to
    // APPLIED, and emits the deposit-side ledger entries.
    let appliedDeposit = 0n;
    if (locked.deposit_id) {
      const r = await deposits.applyToTransaction(tx, locked.deposit_id);
      appliedDeposit = r.amount;
    }

    // Buyer paid `paidAmount` toward the balance. Funds land in escrow_balance.
    await recordLedger(tx, [
      {
        account: 'escrow_balance',
        refType: 'BALANCE',
        refId: txnId,
        amount: paidAmount,
        direction: LedgerDirection.D,
      },
      {
        account: 'buyer_balance_intent',
        refType: 'BALANCE',
        refId: txnId,
        amount: paidAmount,
        direction: LedgerDirection.C,
      },
    ]);

    void appliedDeposit; // consumed by deposits.applyToTransaction's own ledger entries.

    await enqueueOutbox(tx, 'transaction.balance_held', {
      transactionId: txnId.toString(),
      paidAmount: paidAmount.toString(),
    });
  });
}

// ---------------- Buyer: confirm receipt ----------------

export async function confirmReceipt(buyer: AuthUser, txnId: bigint) {
  if (buyer.role !== Role.BUYER) throw AppError.forbidden('forbidden');

  const result = await prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRaw<
      {
        id: bigint;
        buyer_id: bigint;
        status: TxnStatus;
        frozen: boolean;
      }[]
    >`SELECT id, buyer_id, status, frozen FROM transactions WHERE id = ${txnId} FOR UPDATE`;
    const locked = lockedRows[0];
    if (!locked) throw AppError.notFound('transaction_not_found');
    if (locked.buyer_id !== buyer.id) throw AppError.forbidden('not_owner');
    if (locked.frozen) throw AppError.conflict('transaction_frozen');
    if (locked.status === TxnStatus.RECEIPT_CONFIRMED) {
      // Idempotent — caller is retrying. Don't reschedule the job.
      return { id: locked.id, alreadyConfirmed: true };
    }
    if (locked.status !== TxnStatus.BALANCE_HELD) {
      throw AppError.conflict('invalid_status', `Transaction status: ${locked.status}`);
    }

    await tx.transaction.update({
      where: { id: txnId },
      data: { status: TxnStatus.RECEIPT_CONFIRMED },
    });

    await enqueueOutbox(tx, 'transaction.receipt_confirmed', {
      transactionId: txnId.toString(),
    });

    return { id: locked.id, alreadyConfirmed: false };
  });

  if (!result.alreadyConfirmed) {
    // Schedule the payout job AFTER the DB txn commits — schedulePayout uses
    // a unique jobId so concurrent confirms collapse to a single delayed job.
    await schedulePayout(txnId);
  }

  return { id: txnId.toString(), status: TxnStatus.RECEIPT_CONFIRMED };
}

// ---------------- Payout job (worker entry) ----------------

export async function payoutJob(
  txnId: bigint,
  opts: { force?: boolean } = {},
): Promise<{ ran: boolean; reason?: string }> {
  const provider = defaultProvider();
  let payoutPlan: { amount: bigint; commission: bigint; sellerId: bigint } | null = null;

  await prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRaw<
      {
        id: bigint;
        seller_id: bigint;
        listing_id: string;
        final_price: bigint;
        commission: bigint;
        status: TxnStatus;
        frozen: boolean;
      }[]
    >`SELECT id, seller_id, listing_id, final_price, commission, status, frozen FROM transactions WHERE id = ${txnId} FOR UPDATE`;
    const locked = lockedRows[0];
    if (!locked) {
      payoutPlan = null;
      return;
    }
    if (!opts.force) {
      if (locked.status !== TxnStatus.RECEIPT_CONFIRMED) {
        payoutPlan = null;
        return;
      }
      if (locked.frozen) {
        payoutPlan = null;
        return;
      }
    } else if (locked.status === TxnStatus.PAID_OUT) {
      payoutPlan = null;
      return;
    }

    // Re-check disputes with FOR UPDATE so a concurrent dispute opener that
    // already grabbed the txn lock has flipped frozen=true above.
    const openDispute = await tx.dispute.findFirst({
      where: { transactionId: txnId, status: DisputeStatus.OPEN },
      select: { id: true },
    });
    if (openDispute && !opts.force) {
      payoutPlan = null;
      return;
    }

    // Idempotency: skip if a PAYOUT entry already exists for this txn.
    const existing = await tx.ledgerEntry.findFirst({
      where: { refType: 'PAYOUT', refId: txnId },
      select: { id: true },
    });
    if (existing) {
      payoutPlan = null;
      return;
    }

    const payoutAmount = locked.final_price - locked.commission;
    if (payoutAmount <= 0n) throw AppError.internal('payout_amount_invalid');

    await recordLedger(tx, [
      {
        account: 'seller_payout',
        refType: 'PAYOUT',
        refId: txnId,
        amount: payoutAmount,
        direction: LedgerDirection.D,
      },
      {
        account: 'escrow_balance',
        refType: 'PAYOUT',
        refId: txnId,
        amount: payoutAmount,
        direction: LedgerDirection.C,
      },
    ]);
    await recordLedger(tx, [
      {
        account: 'platform_revenue',
        refType: 'COMMISSION',
        refId: txnId,
        amount: locked.commission,
        direction: LedgerDirection.D,
      },
      {
        account: 'escrow_balance',
        refType: 'COMMISSION',
        refId: txnId,
        amount: locked.commission,
        direction: LedgerDirection.C,
      },
    ]);

    await tx.transaction.update({
      where: { id: txnId },
      data: { status: TxnStatus.PAID_OUT, paidOutAt: new Date(), frozen: false },
    });

    await tx.listing.updateMany({
      where: { id: locked.listing_id, status: ListingStatus.CLOSING },
      data: { status: ListingStatus.SOLD, soldAt: new Date() },
    });

    await enqueueOutbox(tx, 'transaction.paid_out', {
      transactionId: txnId.toString(),
      sellerId: locked.seller_id.toString(),
      payoutAmount: payoutAmount.toString(),
      commission: locked.commission.toString(),
    });
    await enqueueOutbox(tx, 'transaction.completed', {
      transactionId: txnId.toString(),
    });

    payoutPlan = {
      amount: payoutAmount,
      commission: locked.commission,
      sellerId: locked.seller_id,
    };
  });

  if (!payoutPlan) {
    return { ran: false, reason: 'skipped' };
  }

  // Provider call OUTSIDE the DB txn — network isolation. Idempotent at the
  // gateway by `payout:${txnId}`. Failures here don't roll back the ledger
  // (we already booked the entries); ops can re-trigger the gateway side.
  const plan = payoutPlan as { amount: bigint; commission: bigint; sellerId: bigint };
  await provider.payout({
    amount: plan.amount,
    sellerBank: { bankCode: 'MOCK', accountNo: '0000', accountName: 'sandbox' },
    idempotencyKey: `payout:${txnId.toString()}`,
  });

  return { ran: true };
}

// ---------------- Disputes (open) ----------------

const DISPUTE_OPENABLE: TxnStatus[] = [
  TxnStatus.BALANCE_HELD,
  TxnStatus.RECEIPT_CONFIRMED,
];

export async function openDispute(
  actor: AuthUser,
  txnId: bigint,
  input: { reason: string; evidence: string[] },
) {
  let removedFromQueue = false;

  const dispute = await prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRaw<
      {
        id: bigint;
        buyer_id: bigint;
        seller_id: bigint;
        status: TxnStatus;
        frozen: boolean;
      }[]
    >`SELECT id, buyer_id, seller_id, status, frozen FROM transactions WHERE id = ${txnId} FOR UPDATE`;
    const locked = lockedRows[0];
    if (!locked) throw AppError.notFound('transaction_not_found');

    const isParty = locked.buyer_id === actor.id || locked.seller_id === actor.id;
    if (!isParty && !isAdmin(actor.role)) {
      throw AppError.forbidden('not_party');
    }
    if (!DISPUTE_OPENABLE.includes(locked.status)) {
      throw AppError.conflict('invalid_status', `Cannot dispute in ${locked.status}`);
    }
    if (locked.frozen) {
      // Already disputed — block until the existing one resolves.
      throw AppError.conflict('already_disputed');
    }

    const created = await tx.dispute.create({
      data: {
        transactionId: txnId,
        openerId: actor.id,
        reason: input.reason,
        evidence: input.evidence as Prisma.InputJsonValue,
        status: DisputeStatus.OPEN,
      },
      select: { id: true, transactionId: true, openerId: true, status: true, createdAt: true },
    });

    await tx.transaction.update({
      where: { id: txnId },
      data: { frozen: true, status: TxnStatus.DISPUTED },
    });

    await enqueueOutbox(tx, 'transaction.dispute_opened', {
      transactionId: txnId.toString(),
      disputeId: created.id.toString(),
      openerId: actor.id.toString(),
    });

    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        action: 'dispute.opened',
        targetType: 'transaction',
        targetId: txnId.toString(),
        after: { reason: input.reason } as Prisma.InputJsonValue,
      },
    });

    return created;
  });

  // Cancel any pending payout job — best-effort. If the job is already
  // running, the FOR UPDATE re-check inside payoutJob will refuse to release
  // funds (frozen=true).
  removedFromQueue = await cancelPayout(txnId);

  return {
    id: dispute.id.toString(),
    transactionId: dispute.transactionId.toString(),
    status: dispute.status,
    payoutJobCancelled: removedFromQueue,
  };
}

// ---------------- Disputes (resolve admin) ----------------

export async function resolveDispute(
  admin: AuthUser,
  disputeId: bigint,
  input: {
    decision: 'REFUND_BUYER' | 'RELEASE_SELLER' | 'SPLIT';
    splitPct?: number;
    rationale: string;
  },
) {
  if (!isAdmin(admin.role)) throw AppError.forbidden('forbidden');

  const provider = defaultProvider();

  const plan = await prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRaw<
      {
        id: bigint;
        transaction_id: bigint;
        status: DisputeStatus;
      }[]
    >`SELECT id, transaction_id, status FROM disputes WHERE id = ${disputeId} FOR UPDATE`;
    const locked = lockedRows[0];
    if (!locked) throw AppError.notFound('dispute_not_found');
    if (locked.status !== DisputeStatus.OPEN) {
      throw AppError.conflict('dispute_not_open');
    }

    const txnRows = await tx.$queryRaw<
      {
        id: bigint;
        listing_id: string;
        seller_id: bigint;
        buyer_id: bigint;
        deposit_id: bigint | null;
        final_price: bigint;
        commission: bigint;
        status: TxnStatus;
      }[]
    >`SELECT id, listing_id, seller_id, buyer_id, deposit_id, final_price, commission, status FROM transactions WHERE id = ${locked.transaction_id} FOR UPDATE`;
    const txnRow = txnRows[0];
    if (!txnRow) throw AppError.notFound('transaction_not_found');

    const balancePaid = await balancePaidFromLedger(tx, txnRow.id);

    if (input.decision === 'REFUND_BUYER') {
      // Refund the full buyer balance from escrow back to buyer. Deposit
      // refund handled separately by admin via deposits.refund if applicable.
      if (balancePaid > 0n) {
        await recordLedger(tx, [
          {
            account: 'buyer_refund',
            refType: 'DISPUTE_REFUND',
            refId: txnRow.id,
            amount: balancePaid,
            direction: LedgerDirection.D,
          },
          {
            account: 'escrow_balance',
            refType: 'DISPUTE_REFUND',
            refId: txnRow.id,
            amount: balancePaid,
            direction: LedgerDirection.C,
          },
        ]);
      }
      await tx.transaction.update({
        where: { id: txnRow.id },
        data: {
          status: TxnStatus.CANCELED,
          frozen: false,
        },
      });
    } else if (input.decision === 'RELEASE_SELLER') {
      // Re-mark for payout. payoutJob(force=true) runs after this txn commits.
      await tx.transaction.update({
        where: { id: txnRow.id },
        data: { frozen: false, status: TxnStatus.RECEIPT_CONFIRMED },
      });
    } else {
      // SPLIT: buyer gets splitPct% refund, rest is treated as released to seller.
      const pct = BigInt(input.splitPct ?? 50);
      const refundAmt = (balancePaid * pct) / 100n;
      const remainder = balancePaid - refundAmt;
      if (refundAmt > 0n) {
        await recordLedger(tx, [
          {
            account: 'buyer_refund',
            refType: 'DISPUTE_SPLIT',
            refId: txnRow.id,
            amount: refundAmt,
            direction: LedgerDirection.D,
          },
          {
            account: 'escrow_balance',
            refType: 'DISPUTE_SPLIT',
            refId: txnRow.id,
            amount: refundAmt,
            direction: LedgerDirection.C,
          },
        ]);
      }
      // The remainder stays in escrow until a follow-up RELEASE; admin can
      // resolve a second dispute or trigger payout. Leave frozen=true to
      // require explicit follow-up.
      void remainder;
      await tx.transaction.update({
        where: { id: txnRow.id },
        data: {
          status: TxnStatus.DISPUTED,
          frozen: true,
        },
      });
    }

    await tx.dispute.update({
      where: { id: disputeId },
      data: {
        status: DisputeStatus.RESOLVED,
        resolution: input.decision,
        rationale: input.rationale,
        resolvedAt: new Date(),
      },
    });

    await enqueueOutbox(tx, 'transaction.dispute_resolved', {
      transactionId: txnRow.id.toString(),
      disputeId: disputeId.toString(),
      decision: input.decision,
    });

    await tx.auditLog.create({
      data: {
        actorId: admin.id,
        action: 'dispute.resolved',
        targetType: 'dispute',
        targetId: disputeId.toString(),
        after: {
          decision: input.decision,
          splitPct: input.splitPct,
          rationale: input.rationale,
        } as Prisma.InputJsonValue,
      },
    });

    return { txnId: txnRow.id, decision: input.decision, balancePaid };
  });

  // Side effects outside the DB txn.
  if (plan.decision === 'REFUND_BUYER' && plan.balancePaid > 0n) {
    await provider.refund({
      gatewayRef: `balance:${plan.txnId.toString()}`,
      amount: plan.balancePaid,
      idempotencyKey: `dispute_refund:${plan.txnId.toString()}`,
    });
  } else if (plan.decision === 'RELEASE_SELLER') {
    await payoutJob(plan.txnId, { force: true });
  }

  return { id: disputeId.toString(), status: DisputeStatus.RESOLVED };
}

async function balancePaidFromLedger(
  tx: Prisma.TransactionClient,
  txnId: bigint,
): Promise<bigint> {
  // Sum debits to escrow_balance for ref_type=BALANCE → that's how much the
  // buyer actually paid into escrow on the balance leg.
  const rows = await tx.ledgerEntry.findMany({
    where: { refType: 'BALANCE', refId: txnId, account: 'escrow_balance', direction: LedgerDirection.D },
    select: { amount: true },
  });
  let sum = 0n;
  for (const r of rows) sum += r.amount;
  // Less any refund already booked.
  const refunds = await tx.ledgerEntry.findMany({
    where: {
      refType: { in: ['DISPUTE_REFUND', 'DISPUTE_SPLIT'] },
      refId: txnId,
      account: 'escrow_balance',
      direction: LedgerDirection.C,
    },
    select: { amount: true },
  });
  for (const r of refunds) sum -= r.amount;
  return sum > 0n ? sum : 0n;
}

// ---------------- Read helpers ----------------

export async function getOne(actor: AuthUser, txnId: bigint) {
  const t = await prisma.transaction.findUnique({
    where: { id: txnId },
    select: TXN_SELECT,
  });
  if (!t) throw AppError.notFound('transaction_not_found');
  if (
    t.buyerId !== actor.id &&
    t.sellerId !== actor.id &&
    !isAdmin(actor.role)
  ) {
    throw AppError.forbidden('forbidden');
  }
  return txnToDto(t);
}

export async function listMine(actor: AuthUser, opts: { limit: number; cursor?: bigint }) {
  const where: Prisma.TransactionWhereInput = {
    OR: [{ buyerId: actor.id }, { sellerId: actor.id }],
  };
  const rows = await prisma.transaction.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: opts.limit + 1,
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    select: TXN_SELECT,
  });
  const hasMore = rows.length > opts.limit;
  const slice = hasMore ? rows.slice(0, opts.limit) : rows;
  const nextCursor = hasMore ? (slice[slice.length - 1]?.id.toString() ?? null) : null;
  return { items: slice.map(txnToDto), nextCursor };
}

export async function listAdmin(opts: { limit: number; cursor?: bigint; status?: TxnStatus }) {
  const where: Prisma.TransactionWhereInput = {
    ...(opts.status ? { status: opts.status } : {}),
  };
  const rows = await prisma.transaction.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: opts.limit + 1,
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    select: TXN_SELECT,
  });
  const hasMore = rows.length > opts.limit;
  const slice = hasMore ? rows.slice(0, opts.limit) : rows;
  const nextCursor = hasMore ? (slice[slice.length - 1]?.id.toString() ?? null) : null;
  return { items: slice.map(txnToDto), nextCursor };
}

// Re-export for the controller — the user-facing balance amount must reflect
// the deposit offset.
export async function balanceAmountForTxn(txnId: bigint): Promise<bigint> {
  const t = await prisma.transaction.findUnique({
    where: { id: txnId },
    select: { id: true, finalPrice: true, depositId: true },
  });
  if (!t) throw AppError.notFound('transaction_not_found');
  return computeBalanceAmount(t);
}
