// Common payment-provider interface used by the deposit / transaction flows.
// Adapters: vnpay (sandbox HMAC), mock (local).

export type CreateIntentInput = {
  amount: bigint;
  orderId: string;            // human reference, e.g. "deposit:42"
  idempotencyKey: string;     // UUID v4
  returnUrl: string;
};

export type CreateIntentOutput = {
  redirectUrl: string;
  gatewayRef: string;         // unique gateway-side ref → stored in deposits.txn_ref
};

export type RefundInput = {
  gatewayRef: string;
  amount: bigint;
  idempotencyKey: string;     // refund:${depositId}
};

export type RefundOutput = {
  status: 'PENDING' | 'OK';
};

export type SellerBank = {
  bankCode: string;
  accountNo: string;
  accountName: string;
};

export type PayoutInput = {
  amount: bigint;
  sellerBank: SellerBank;
  idempotencyKey: string;       // payout:${txnId}
};

export type PayoutOutput = {
  status: 'PENDING' | 'OK';
  payoutRef: string;
};

export type WebhookEventStatus = 'SUCCESS' | 'FAILED' | 'REFUND_OK' | 'REFUND_FAILED';

export type ParsedWebhookEvent = {
  eventId: string;            // unique per gateway event (replay key)
  txnRef: string;             // matches deposits.txn_ref
  status: WebhookEventStatus;
  amount: bigint;
};

export interface PaymentProvider {
  readonly name: string;
  createIntent(input: CreateIntentInput): Promise<CreateIntentOutput>;
  refund(input: RefundInput): Promise<RefundOutput>;
  payout(input: PayoutInput): Promise<PayoutOutput>;
  verifyWebhookSignature(rawBody: Buffer, signatureHeader: string | undefined): boolean;
  parseEvent(rawBody: Buffer): ParsedWebhookEvent;
}
