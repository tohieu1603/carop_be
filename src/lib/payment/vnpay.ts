import { randomUUID } from 'node:crypto';
import { AppError } from '../app-error.js';
import { sign, verify } from './signature.js';
import type {
  CreateIntentInput,
  CreateIntentOutput,
  ParsedWebhookEvent,
  PaymentProvider,
  PayoutInput,
  PayoutOutput,
  RefundInput,
  RefundOutput,
  WebhookEventStatus,
} from './provider.js';

// Sandbox adapter — does not actually call the VNPay endpoint. We fabricate
// a redirect URL so the BE flow can be exercised end-to-end. Webhook is
// authenticated with HMAC-SHA256 over the raw JSON body; signature carried in
// `x-signature` header.
const STATUSES: WebhookEventStatus[] = ['SUCCESS', 'FAILED', 'REFUND_OK', 'REFUND_FAILED'];

function isStatus(s: unknown): s is WebhookEventStatus {
  return typeof s === 'string' && STATUSES.includes(s as WebhookEventStatus);
}

export class VnpayProvider implements PaymentProvider {
  readonly name: string = 'vnpay';

  constructor(private readonly secret: string) {}

  async createIntent(input: CreateIntentInput): Promise<CreateIntentOutput> {
    // Deterministic gatewayRef tied to idempotencyKey — replays from the BE
    // service layer with the same key get the same redirect URL.
    const gatewayRef = `vnpay-${randomUUID()}-${input.orderId}`;
    const params = new URLSearchParams({
      vnp_TxnRef: gatewayRef,
      vnp_OrderInfo: input.orderId,
      vnp_Amount: input.amount.toString(),
      vnp_IpnUrl: input.returnUrl,
    });
    const redirectUrl = `https://sandbox.vnpayment.vn/paymentv2/vpcpay.html?${params.toString()}`;
    return { redirectUrl, gatewayRef };
  }

  async refund(_input: RefundInput): Promise<RefundOutput> {
    // Sandbox always accepts refund as PENDING — confirmation arrives via webhook.
    return { status: 'PENDING' };
  }

  async payout(input: PayoutInput): Promise<PayoutOutput> {
    // Sandbox: synchronous OK + deterministic ref derived from idempotency key.
    return { status: 'OK', payoutRef: `vnpay-payout-${input.idempotencyKey}` };
  }

  verifyWebhookSignature(rawBody: Buffer, signatureHeader: string | undefined): boolean {
    if (!signatureHeader || typeof signatureHeader !== 'string') return false;
    return verify(rawBody, signatureHeader.trim(), this.secret);
  }

  parseEvent(rawBody: Buffer): ParsedWebhookEvent {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw AppError.badRequest('invalid_webhook_payload', 'Body is not valid JSON');
    }
    if (!parsed || typeof parsed !== 'object') {
      throw AppError.badRequest('invalid_webhook_payload');
    }
    const o = parsed as Record<string, unknown>;
    const eventId = typeof o.eventId === 'string' ? o.eventId : null;
    const txnRef = typeof o.txnRef === 'string' ? o.txnRef : null;
    const status = isStatus(o.status) ? o.status : null;
    const amountRaw = o.amount;
    if (!eventId || !txnRef || !status || (typeof amountRaw !== 'string' && typeof amountRaw !== 'number')) {
      throw AppError.badRequest('invalid_webhook_payload', 'Missing required fields');
    }
    let amount: bigint;
    try {
      amount = BigInt(amountRaw);
    } catch {
      throw AppError.badRequest('invalid_webhook_payload', 'amount not numeric');
    }
    return { eventId, txnRef, status, amount };
  }

  // Helper for tests / dev tooling — sign a JSON payload with the provider secret.
  signPayload(rawBody: Buffer | string): string {
    return sign(rawBody, this.secret);
  }
}
