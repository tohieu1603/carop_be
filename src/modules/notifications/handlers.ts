import { OfferStatus, Prisma, Role } from '@prisma/client';

export type BuiltNotification = {
  userId: bigint;
  type: string;
  title: string;
  body?: string | null;
  data?: Record<string, unknown>;
};

type Payload = Record<string, unknown>;

function asString(v: unknown): string | null {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'bigint') return v.toString();
  return null;
}

function asBigInt(v: unknown): bigint | null {
  const s = asString(v);
  if (s === null || !/^-?\d+$/.test(s)) return null;
  try {
    return BigInt(s);
  } catch {
    return null;
  }
}

async function adminUserIds(tx: Prisma.TransactionClient): Promise<bigint[]> {
  const admins = await tx.user.findMany({
    where: { role: { in: [Role.ADMIN, Role.SUPER_ADMIN] }, status: 'ACTIVE' },
    select: { id: true },
  });
  return admins.map((a) => a.id);
}

// ---------------------------------------------------------------------------
// Per-topic builders
// ---------------------------------------------------------------------------

async function onListingCreated(
  tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const sellerId = asBigInt(p.sellerId);
  const listingId = asString(p.listingId);
  if (!sellerId || !listingId) return [];
  const out: BuiltNotification[] = [
    {
      userId: sellerId,
      type: 'listing.created',
      title: 'Tin đăng đã gửi',
      body: `Tin ${listingId} đang chờ kiểm định.`,
      data: { listingId },
    },
  ];
  // Notify admins for triage queue.
  for (const aid of await adminUserIds(tx)) {
    out.push({
      userId: aid,
      type: 'listing.created',
      title: 'Tin đăng mới chờ kiểm định',
      body: `Listing ${listingId}`,
      data: { listingId },
    });
  }
  return out;
}

async function onListingApproved(
  tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const listingId = asString(p.listingId);
  if (!listingId) return [];
  const listing = await tx.listing.findUnique({
    where: { id: listingId },
    select: { sellerId: true, brand: true, model: true },
  });
  if (!listing) return [];
  return [
    {
      userId: listing.sellerId,
      type: 'listing.approved',
      title: 'Tin đăng đã duyệt',
      body: `${listing.brand} ${listing.model} (${listingId}) đã lên sàn.`,
      data: { listingId },
    },
  ];
}

async function onListingRejected(
  tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const listingId = asString(p.listingId);
  if (!listingId) return [];
  const listing = await tx.listing.findUnique({
    where: { id: listingId },
    select: { sellerId: true },
  });
  if (!listing) return [];
  return [
    {
      userId: listing.sellerId,
      type: 'listing.rejected',
      title: 'Tin đăng bị từ chối',
      body: `Listing ${listingId} cần điều chỉnh trước khi niêm yết.`,
      data: { listingId },
    },
  ];
}

async function onInspectionAssigned(
  _tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const inspectorId = asBigInt(p.inspectorId);
  const requestId = asString(p.requestId);
  if (!inspectorId) return [];
  return [
    {
      userId: inspectorId,
      type: 'inspection.assigned',
      title: 'Bạn đã nhận yêu cầu kiểm định',
      body: requestId ? `Request #${requestId}` : null,
      data: { requestId },
    },
  ];
}

async function onOfferCreated(
  tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const offerId = asBigInt(p.offerId);
  const listingId = asString(p.listingId);
  if (!offerId || !listingId) return [];
  const listing = await tx.listing.findUnique({
    where: { id: listingId },
    select: { sellerId: true },
  });
  if (!listing) return [];
  const out: BuiltNotification[] = [
    {
      userId: listing.sellerId,
      type: 'offer.created',
      title: 'Có người quan tâm',
      body: 'Một buyer vừa gửi đề xuất giá cho xe của bạn.',
      data: { listingId },
    },
  ];
  for (const aid of await adminUserIds(tx)) {
    out.push({
      userId: aid,
      type: 'offer.created',
      title: 'Offer mới',
      body: `Listing ${listingId}`,
      data: { listingId, offerId: offerId.toString() },
    });
  }
  return out;
}

async function onOfferAccepted(
  tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const offerId = asBigInt(p.offerId);
  if (!offerId) return [];
  const offer = await tx.offer.findUnique({
    where: { id: offerId },
    select: { buyerId: true, listingId: true },
  });
  if (!offer) return [];
  return [
    {
      userId: offer.buyerId,
      type: 'offer.accepted',
      title: 'Đề xuất của bạn được chấp nhận',
      body: 'Hãy đặt cọc để giữ xe và sắp xếp xem xe.',
      data: { listingId: offer.listingId, offerId: offerId.toString() },
    },
  ];
}

async function onOfferRejected(
  tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const offerId = asBigInt(p.offerId);
  if (!offerId) return [];
  const offer = await tx.offer.findUnique({
    where: { id: offerId },
    select: { buyerId: true, listingId: true },
  });
  if (!offer) return [];
  return [
    {
      userId: offer.buyerId,
      type: 'offer.rejected',
      title: 'Đề xuất chưa được chấp nhận',
      body: 'Bạn có thể gửi đề xuất khác hoặc tìm xe phù hợp hơn.',
      data: { listingId: offer.listingId, offerId: offerId.toString() },
    },
  ];
}

async function onOfferRejectedBatch(
  tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const listingId = asString(p.listingId);
  const ids = Array.isArray(p.offerIds) ? p.offerIds : [];
  const offerIds: bigint[] = [];
  for (const i of ids) {
    const b = asBigInt(i);
    if (b) offerIds.push(b);
  }
  if (!listingId || offerIds.length === 0) return [];
  // Fetch buyer per losing offer in a single query.
  const offers = await tx.offer.findMany({
    where: { id: { in: offerIds }, status: OfferStatus.REJECTED },
    select: { id: true, buyerId: true },
  });
  return offers.map((o) => ({
    userId: o.buyerId,
    type: 'offer.rejected',
    title: 'Đề xuất chưa được chấp nhận',
    body: 'Một offer khác đã được chốt cho xe này.',
    data: { listingId, offerId: o.id.toString() },
  }));
}

async function onDepositHeld(
  tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const depositId = asBigInt(p.depositId);
  if (!depositId) return [];
  const dep = await tx.deposit.findUnique({
    where: { id: depositId },
    select: { buyerId: true, listingId: true, amount: true },
  });
  if (!dep) return [];
  const out: BuiltNotification[] = [
    {
      userId: dep.buyerId,
      type: 'deposit.held',
      title: 'Cọc đã được giữ',
      body: `Bạn đã đặt cọc ${dep.amount.toString()} VND cho ${dep.listingId}.`,
      data: { listingId: dep.listingId, depositId: depositId.toString() },
    },
  ];
  for (const aid of await adminUserIds(tx)) {
    out.push({
      userId: aid,
      type: 'deposit.held',
      title: 'Có cọc mới',
      body: `Deposit #${depositId.toString()} đã HELD.`,
      data: { listingId: dep.listingId, depositId: depositId.toString() },
    });
  }
  return out;
}

async function onDepositRefunded(
  tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const depositId = asBigInt(p.depositId);
  if (!depositId) return [];
  const dep = await tx.deposit.findUnique({
    where: { id: depositId },
    select: { buyerId: true, listingId: true, amount: true },
  });
  if (!dep) return [];
  return [
    {
      userId: dep.buyerId,
      type: 'deposit.refunded',
      title: 'Cọc đã hoàn',
      body: `${dep.amount.toString()} VND đã hoàn về tài khoản của bạn.`,
      data: { depositId: depositId.toString(), listingId: dep.listingId },
    },
  ];
}

async function onDepositForfeited(
  tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const depositId = asBigInt(p.depositId);
  if (!depositId) return [];
  const dep = await tx.deposit.findUnique({
    where: { id: depositId },
    select: { buyerId: true, listingId: true, amount: true },
  });
  if (!dep) return [];
  return [
    {
      userId: dep.buyerId,
      type: 'deposit.forfeited',
      title: 'Cọc đã bị mất',
      body: `Bạn không xem xe trong hạn 3 ngày — cọc ${dep.amount.toString()} VND đã bị forfeited.`,
      data: { depositId: depositId.toString(), listingId: dep.listingId },
    },
  ];
}

async function onDepositPaymentFailed(
  tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const depositId = asBigInt(p.depositId);
  if (!depositId) return [];
  const dep = await tx.deposit.findUnique({
    where: { id: depositId },
    select: { buyerId: true, listingId: true },
  });
  if (!dep) return [];
  return [
    {
      userId: dep.buyerId,
      type: 'deposit.payment_failed',
      title: 'Thanh toán cọc thất bại',
      body: 'Vui lòng thử lại với một mã idempotency mới.',
      data: { depositId: depositId.toString(), listingId: dep.listingId },
    },
  ];
}

async function onTransactionCreated(
  _tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const buyerId = asBigInt(p.buyerId);
  const sellerId = asBigInt(p.sellerId);
  const transactionId = asString(p.transactionId);
  const listingId = asString(p.listingId);
  if (!buyerId || !sellerId || !transactionId) return [];
  return [
    {
      userId: buyerId,
      type: 'transaction.created',
      title: 'Bạn được chốt deal',
      body: 'Vui lòng thanh toán phần còn lại để giữ xe.',
      data: { transactionId, listingId },
    },
    {
      userId: sellerId,
      type: 'transaction.created',
      title: 'Có buyer được chốt',
      body: 'Đang chờ thanh toán phần còn lại.',
      data: { transactionId, listingId },
    },
  ];
}

async function onTransactionBalanceHeld(
  tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const transactionId = asBigInt(p.transactionId);
  if (!transactionId) return [];
  const t = await tx.transaction.findUnique({
    where: { id: transactionId },
    select: { buyerId: true, sellerId: true, listingId: true },
  });
  if (!t) return [];
  return [
    {
      userId: t.buyerId,
      type: 'transaction.balance_held',
      title: 'Đã thanh toán phần còn lại',
      body: 'Tiền đang được giữ trong escrow. Hãy đến nhận xe.',
      data: { transactionId: transactionId.toString(), listingId: t.listingId },
    },
    {
      userId: t.sellerId,
      type: 'transaction.balance_held',
      title: 'Buyer đã thanh toán đủ',
      body: 'Bàn giao xe để hoàn tất giao dịch.',
      data: { transactionId: transactionId.toString(), listingId: t.listingId },
    },
  ];
}

async function onTransactionBalanceFailed(
  tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const transactionId = asBigInt(p.transactionId);
  if (!transactionId) return [];
  const t = await tx.transaction.findUnique({
    where: { id: transactionId },
    select: { buyerId: true },
  });
  if (!t) return [];
  return [
    {
      userId: t.buyerId,
      type: 'transaction.balance_failed',
      title: 'Thanh toán phần còn lại thất bại',
      body: 'Vui lòng thử lại để hoàn tất giao dịch.',
      data: { transactionId: transactionId.toString() },
    },
  ];
}

async function onTransactionReceiptConfirmed(
  tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const transactionId = asBigInt(p.transactionId);
  if (!transactionId) return [];
  const t = await tx.transaction.findUnique({
    where: { id: transactionId },
    select: { buyerId: true, sellerId: true, listingId: true },
  });
  if (!t) return [];
  return [
    {
      userId: t.sellerId,
      type: 'transaction.receipt_confirmed',
      title: 'Buyer đã xác nhận nhận xe',
      body: 'Tiền sẽ được trả sau 24h grace.',
      data: { transactionId: transactionId.toString(), listingId: t.listingId },
    },
    {
      userId: t.buyerId,
      type: 'transaction.receipt_confirmed',
      title: 'Đã xác nhận nhận xe',
      body: 'Cảm ơn bạn — giao dịch đang chờ giải ngân.',
      data: { transactionId: transactionId.toString(), listingId: t.listingId },
    },
  ];
}

async function onTransactionPaidOut(
  tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const transactionId = asBigInt(p.transactionId);
  const sellerId = asBigInt(p.sellerId);
  const payoutAmount = asString(p.payoutAmount) ?? '0';
  if (!transactionId || !sellerId) return [];
  const out: BuiltNotification[] = [
    {
      userId: sellerId,
      type: 'transaction.paid_out',
      title: 'Đã giải ngân',
      body: `Bạn vừa nhận ${payoutAmount} VND.`,
      data: { transactionId: transactionId.toString(), payoutAmount },
    },
  ];
  // Also notify the buyer as an FYI.
  const t = await tx.transaction.findUnique({
    where: { id: transactionId },
    select: { buyerId: true, listingId: true },
  });
  if (t) {
    out.push({
      userId: t.buyerId,
      type: 'transaction.paid_out',
      title: 'Giao dịch đã hoàn tất',
      body: 'Cảm ơn bạn đã giao dịch trên xengap.vn.',
      data: { transactionId: transactionId.toString(), listingId: t.listingId },
    });
  }
  return out;
}

async function onTransactionDisputeOpened(
  tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const transactionId = asBigInt(p.transactionId);
  const openerId = asBigInt(p.openerId);
  if (!transactionId) return [];
  const t = await tx.transaction.findUnique({
    where: { id: transactionId },
    select: { buyerId: true, sellerId: true, listingId: true },
  });
  if (!t) return [];
  const counterparty = openerId === t.buyerId ? t.sellerId : t.buyerId;
  const out: BuiltNotification[] = [
    {
      userId: counterparty,
      type: 'transaction.dispute_opened',
      title: 'Có khiếu nại',
      body: 'Một bên đã mở dispute cho giao dịch.',
      data: { transactionId: transactionId.toString(), listingId: t.listingId },
    },
  ];
  for (const aid of await adminUserIds(tx)) {
    out.push({
      userId: aid,
      type: 'transaction.dispute_opened',
      title: 'Dispute mới',
      body: `Txn #${transactionId.toString()}`,
      data: { transactionId: transactionId.toString() },
    });
  }
  return out;
}

async function onTransactionDisputeResolved(
  tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const transactionId = asBigInt(p.transactionId);
  const decision = asString(p.decision) ?? 'RESOLVED';
  if (!transactionId) return [];
  const t = await tx.transaction.findUnique({
    where: { id: transactionId },
    select: { buyerId: true, sellerId: true },
  });
  if (!t) return [];
  return [
    {
      userId: t.buyerId,
      type: 'transaction.dispute_resolved',
      title: 'Khiếu nại đã được xử lý',
      body: `Quyết định: ${decision}.`,
      data: { transactionId: transactionId.toString(), decision },
    },
    {
      userId: t.sellerId,
      type: 'transaction.dispute_resolved',
      title: 'Khiếu nại đã được xử lý',
      body: `Quyết định: ${decision}.`,
      data: { transactionId: transactionId.toString(), decision },
    },
  ];
}

async function onKycDecided(
  _tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const userId = asBigInt(p.userId);
  const decision = asString(p.decision) ?? 'DECIDED';
  if (!userId) return [];
  return [
    {
      userId,
      type: 'kyc.decided',
      title: decision === 'APPROVE' ? 'KYC đã duyệt' : 'KYC chưa được duyệt',
      body:
        decision === 'APPROVE'
          ? 'Bạn có thể bắt đầu đăng tin / mua xe.'
          : 'Vui lòng kiểm tra lý do và gửi lại hồ sơ.',
      data: { decision },
    },
  ];
}

async function onUserBlocked(
  _tx: Prisma.TransactionClient,
  p: Payload,
): Promise<BuiltNotification[]> {
  const userId = asBigInt(p.userId);
  if (!userId) return [];
  return [
    {
      userId,
      type: 'user.blocked',
      title: 'Tài khoản bị tạm khoá',
      body: 'Liên hệ hỗ trợ để biết thêm chi tiết.',
      data: {},
    },
  ];
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------

type Handler = (tx: Prisma.TransactionClient, payload: Payload) => Promise<BuiltNotification[]>;

const HANDLERS: Record<string, Handler> = {
  'listing.created': onListingCreated,
  'listing.approved': onListingApproved,
  'listing.rejected': onListingRejected,
  'inspection.assigned': onInspectionAssigned,
  'offer.created': onOfferCreated,
  'offer.accepted': onOfferAccepted,
  'offer.rejected': onOfferRejected,
  'offer.rejected.batch': onOfferRejectedBatch,
  'deposit.held': onDepositHeld,
  'deposit.refunded': onDepositRefunded,
  'deposit.forfeited': onDepositForfeited,
  'deposit.payment_failed': onDepositPaymentFailed,
  'transaction.created': onTransactionCreated,
  'transaction.balance_held': onTransactionBalanceHeld,
  'transaction.balance_failed': onTransactionBalanceFailed,
  'transaction.receipt_confirmed': onTransactionReceiptConfirmed,
  'transaction.paid_out': onTransactionPaidOut,
  'transaction.completed': async () => [], // internal — no user notif
  'transaction.dispute_opened': onTransactionDisputeOpened,
  'transaction.dispute_resolved': onTransactionDisputeResolved,
  'kyc.decided': onKycDecided,
  'user.blocked': onUserBlocked,
};

export async function dispatchTopic(
  tx: Prisma.TransactionClient,
  topic: string,
  payload: Payload,
): Promise<BuiltNotification[]> {
  const h = HANDLERS[topic];
  if (!h) return []; // unknown topic — drop without retry storm.
  return h(tx, payload);
}
