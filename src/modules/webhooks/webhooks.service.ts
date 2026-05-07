import { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/app-error.js';
import type {
  ParsedWebhookEvent,
  PaymentProvider,
} from '../../lib/payment/provider.js';
import * as deposits from '../deposits/deposits.service.js';
import * as transactions from '../transactions/transactions.service.js';

export type WebhookContext = {
  providerName: string;
  rawBody: Buffer;
  signatureHeader: string | undefined;
  sourceIp: string;
};

type DispatchResult = {
  replay: boolean;
  status: 'processed' | 'ignored';
  target?: 'deposit' | 'transaction_balance';
  refId?: string;
};

// Single entry point for all payment-gateway webhooks. Verifies HMAC + replay
// guard, then dispatches by looking up the gateway's txn_ref against the
// deposit table first, then the transaction balance table.
export async function dispatch(
  ctx: WebhookContext,
  provider: PaymentProvider,
): Promise<DispatchResult> {
  enforceIpAllowlist(ctx.sourceIp);

  if (!provider.verifyWebhookSignature(ctx.rawBody, ctx.signatureHeader)) {
    throw AppError.unauthorized('invalid_signature');
  }

  let event: ParsedWebhookEvent;
  try {
    event = provider.parseEvent(ctx.rawBody);
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw AppError.badRequest('invalid_webhook_payload');
  }

  // Persist the event first; UNIQUE(provider, event_id) guarantees
  // single-shot processing across replays.
  try {
    await prisma.webhookEvent.create({
      data: {
        provider: ctx.providerName,
        eventId: event.eventId,
        txnRef: event.txnRef,
        payload: JSON.parse(ctx.rawBody.toString('utf8')) as Prisma.InputJsonValue,
      },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return { replay: true, status: 'ignored' };
    }
    throw err;
  }

  // Dispatch by ref-type prefix carried inside the gateway txnRef. The VNPay
  // sandbox embeds the orderId we passed (e.g. "deposit:42" / "balance:7"),
  // so a deposits.txn_ref / transactions.balance_txn_ref lookup naturally
  // disambiguates the two refund + initiate paths.
  const deposit = await prisma.deposit.findUnique({
    where: { txnRef: event.txnRef },
    select: { id: true },
  });
  if (deposit) {
    await deposits.processVerifiedEvent(event, deposit.id);
    await markEventProcessed(ctx.providerName, event.eventId);
    return { replay: false, status: 'processed', target: 'deposit', refId: deposit.id.toString() };
  }

  const txn = await prisma.transaction.findUnique({
    where: { balanceTxnRef: event.txnRef },
    select: { id: true },
  });
  if (txn) {
    await transactions.processBalanceEvent(event);
    await markEventProcessed(ctx.providerName, event.eventId);
    return { replay: false, status: 'processed', target: 'transaction_balance', refId: txn.id.toString() };
  }

  // Unknown ref — still mark processed so the gateway stops retrying.
  await markEventProcessed(ctx.providerName, event.eventId);
  return { replay: false, status: 'ignored' };
}

async function markEventProcessed(provider: string, eventId: string): Promise<void> {
  await prisma.webhookEvent.updateMany({
    where: { provider, eventId },
    data: { processedAt: new Date() },
  });
}

function enforceIpAllowlist(sourceIp: string): void {
  const allow = env.PAYMENT_GATEWAY_IPS.split(',').map((s) => s.trim()).filter(Boolean);
  if (allow.length === 0) return; // dev: allow-all
  if (!allow.includes(sourceIp)) {
    throw AppError.forbidden('webhook_origin_not_allowed');
  }
}
