import { Prisma } from '@prisma/client';

// Canonical topic names. New topics SHOULD be added here so handlers in
// modules/notifications/handlers.ts pick them up.
export type OutboxTopic =
  | 'listing.created'
  | 'listing.approved'
  | 'listing.rejected'
  | 'inspection.assigned'
  | 'offer.created'
  | 'offer.accepted'
  | 'offer.rejected'
  | 'offer.rejected.batch'
  | 'offer.withdrawn'
  | 'deposit.held'
  | 'deposit.payment_failed'
  | 'deposit.refunded'
  | 'deposit.forfeited'
  | 'transaction.created'
  | 'transaction.balance_held'
  | 'transaction.balance_failed'
  | 'transaction.receipt_confirmed'
  | 'transaction.paid_out'
  | 'transaction.completed'
  | 'transaction.dispute_opened'
  | 'transaction.dispute_resolved'
  | 'kyc.decided'
  | 'user.blocked';

// Always called inside the same Prisma transaction as the business write,
// so an aborted txn drops the event (S24 — outbox pattern).
export async function enqueueOutbox(
  tx: Prisma.TransactionClient,
  topic: OutboxTopic | string,
  payload: Record<string, unknown>,
): Promise<void> {
  await tx.outbox.create({
    data: { topic, payload: payload as Prisma.InputJsonValue },
  });
}
