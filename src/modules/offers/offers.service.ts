import {
  KycStatus,
  ListingStatus,
  OfferStatus,
  Prisma,
  Role,
  TxnStatus,
} from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import { redis } from '../../config/redis.js';
import { AppError } from '../../lib/app-error.js';
import { enqueueOutbox } from '../../lib/outbox/index.js';
import { audit } from '../../lib/audit.js';
import { maskOfferForAdmin, maskOfferRowForSellerAnon } from '../../lib/rbac/dto.js';
import type { AuthUser } from '../../http/middlewares/auth.js';
import type {
  AdminAcceptOfferInput,
  AdminRejectOfferInput,
  CreateOfferInput,
  ListListingOffersInput,
  ListMyOffersInput,
} from './offers.dto.js';

const COMMISSION_BPS = 400n; // 4.00%

const OPEN_FOR_OFFER: ListingStatus[] = [
  ListingStatus.ACTIVE,
  ListingStatus.HAS_BUYERS,
];

function isAdmin(role: Role): boolean {
  return role === Role.ADMIN || role === Role.SUPER_ADMIN;
}

function commissionFor(amount: bigint): bigint {
  return (amount * COMMISSION_BPS) / 10_000n;
}

function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

// 5 offers / buyer / listing / 1h sliding bucket — Redis INCR + EXPIRE.
async function checkCreateRateLimit(buyerId: bigint, listingId: string): Promise<void> {
  const key = `rl:offer.create:${buyerId.toString()}:${listingId}`;
  const count = await redis.incr(key);
  if (count === 1) {
    await redis.expire(key, 3600);
  }
  if (count > 5) {
    throw AppError.tooManyRequests('offer_rate_limited', 'Too many offers on this listing in 1h');
  }
}

// ---------- Buyer: create offer ----------

export async function createOffer(buyer: AuthUser, listingId: string, input: CreateOfferInput) {
  if (buyer.role !== Role.BUYER) throw AppError.forbidden('forbidden');

  // Buyer must have KYC APPROVED to bid (sheet 06.1).
  const buyerRow = await prisma.user.findUnique({
    where: { id: buyer.id },
    select: { kycStatus: true },
  });
  if (!buyerRow) throw AppError.unauthorized('unauthorized');
  if (buyerRow.kycStatus !== KycStatus.APPROVED) {
    throw AppError.unprocessable('kyc_required', 'Buyer must complete KYC before bidding');
  }

  const listing = await prisma.listing.findUnique({
    where: { id: listingId },
    select: { id: true, status: true, listPrice: true },
  });
  if (!listing) throw AppError.notFound('listing_not_found');
  if (!OPEN_FOR_OFFER.includes(listing.status)) {
    throw AppError.conflict('listing_not_open', `Listing status: ${listing.status}`);
  }

  const amount = BigInt(input.amount);
  const minOffer = ceilDiv(listing.listPrice * 60n, 100n);
  if (amount < minOffer || amount > listing.listPrice) {
    throw AppError.unprocessable(
      'amount_out_of_range',
      `Allowed: [${minOffer.toString()}, ${listing.listPrice.toString()}]`,
    );
  }

  await checkCreateRateLimit(buyer.id, listing.id);

  try {
    const offer = await prisma.$transaction(async (tx) => {
      const created = await tx.offer.create({
        data: {
          listingId: listing.id,
          buyerId: buyer.id,
          amount,
          message: input.message,
          status: OfferStatus.PENDING,
        },
        select: { id: true, status: true, amount: true, listingId: true, createdAt: true },
      });

      // Bump listing.status ACTIVE → HAS_BUYERS only when not already there.
      await tx.listing.updateMany({
        where: { id: listing.id, status: ListingStatus.ACTIVE },
        data: { status: ListingStatus.HAS_BUYERS },
      });

      await enqueueOutbox(tx, 'offer.created', {
        offerId: created.id.toString(),
        listingId: created.listingId,
        buyerId: buyer.id.toString(),
        amount: created.amount.toString(),
      });

      return created;
    });

    return {
      id: offer.id.toString(),
      listingId: offer.listingId,
      amount: offer.amount.toString(),
      status: offer.status,
      createdAt: offer.createdAt,
    };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw AppError.conflict('already_offered_pending', 'A pending offer already exists for this listing');
    }
    throw err;
  }
}

// ---------- Buyer: list my offers ----------

export async function listMyOffers(buyer: AuthUser, query: ListMyOffersInput) {
  if (buyer.role !== Role.BUYER) throw AppError.forbidden('forbidden');

  const rows = await prisma.offer.findMany({
    where: { buyerId: buyer.id },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    ...(query.cursor !== undefined ? { cursor: { id: BigInt(query.cursor) }, skip: 1 } : {}),
    select: {
      id: true,
      amount: true,
      message: true,
      status: true,
      createdAt: true,
      decidedAt: true,
      listing: {
        select: {
          id: true,
          brand: true,
          model: true,
          year: true,
          listPrice: true,
          status: true,
          images: {
            select: { s3Key: true, position: true },
            orderBy: { position: 'asc' },
            take: 1,
          },
        },
      },
    },
  });

  const hasMore = rows.length > query.limit;
  const slice = hasMore ? rows.slice(0, query.limit) : rows;
  const nextCursor = hasMore && slice.length > 0 ? slice[slice.length - 1]!.id.toString() : null;

  return {
    items: slice.map((r) => ({
      id: r.id.toString(),
      amount: r.amount.toString(),
      message: r.message,
      status: r.status,
      createdAt: r.createdAt,
      decidedAt: r.decidedAt,
      listing: {
        id: r.listing.id,
        brand: r.listing.brand,
        model: r.listing.model,
        year: r.listing.year,
        listPrice: r.listing.listPrice.toString(),
        status: r.listing.status,
        coverImage: r.listing.images[0]?.s3Key ?? null,
      },
    })),
    nextCursor,
  };
}

// ---------- Seller: anonymized list per listing ----------

export async function listForSellerMasked(
  seller: AuthUser,
  listingId: string,
  query: ListListingOffersInput,
) {
  if (seller.role !== Role.SELLER && !isAdmin(seller.role)) {
    throw AppError.forbidden('forbidden');
  }

  const listing = await prisma.listing.findUnique({
    where: { id: listingId },
    select: { id: true, sellerId: true },
  });
  if (!listing) throw AppError.notFound('listing_not_found');
  if (!isAdmin(seller.role) && listing.sellerId !== seller.id) {
    throw AppError.forbidden('not_owner');
  }

  // Aggregate: count + topAmount across all PENDING+ACCEPTED offers (for spec UI).
  // Only PENDING is meaningful here for "current top".
  const [topRow, totalCount] = await Promise.all([
    prisma.offer.findFirst({
      where: { listingId, status: OfferStatus.PENDING },
      select: { amount: true },
      orderBy: { amount: 'desc' },
    }),
    prisma.offer.count({ where: { listingId } }),
  ]);

  // Sort by amount DESC. NO buyer_id, NO message in select.
  const rows = await prisma.offer.findMany({
    where: { listingId },
    orderBy: [{ amount: 'desc' }, { id: 'desc' }],
    take: query.limit,
    select: {
      id: true,
      amount: true,
      status: true,
      createdAt: true,
      decidedAt: true,
    },
  });

  return {
    topAmount: topRow ? topRow.amount.toString() : null,
    count: totalCount,
    items: rows.map((r) => maskOfferRowForSellerAnon(r)),
  };
}

// ---------- Admin: list per listing (full info) ----------

export async function listForAdmin(
  admin: AuthUser,
  listingId: string,
  query: ListListingOffersInput,
) {
  if (!isAdmin(admin.role)) throw AppError.forbidden('forbidden');

  const listing = await prisma.listing.findUnique({
    where: { id: listingId },
    select: { id: true },
  });
  if (!listing) throw AppError.notFound('listing_not_found');

  const rows = await prisma.offer.findMany({
    where: { listingId },
    orderBy: [{ amount: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    ...(query.cursor !== undefined ? { cursor: { id: BigInt(query.cursor) }, skip: 1 } : {}),
    select: {
      id: true,
      listingId: true,
      buyerId: true,
      amount: true,
      message: true,
      status: true,
      createdAt: true,
      buyer: {
        select: { id: true, fullName: true, phone: true, email: true },
      },
    },
  });

  const hasMore = rows.length > query.limit;
  const slice = hasMore ? rows.slice(0, query.limit) : rows;
  const nextCursor = hasMore && slice.length > 0 ? slice[slice.length - 1]!.id.toString() : null;

  return {
    items: slice.map((r) =>
      maskOfferForAdmin({
        id: r.id,
        listingId: r.listingId,
        buyerId: r.buyerId,
        amount: r.amount,
        message: r.message,
        status: r.status,
        createdAt: r.createdAt,
        buyer: r.buyer
          ? {
              id: r.buyer.id,
              fullName: r.buyer.fullName,
              phone: r.buyer.phone,
              email: r.buyer.email,
            }
          : undefined,
      }),
    ),
    nextCursor,
  };
}

// ---------- Buyer: withdraw own ----------

export async function withdraw(buyer: AuthUser, offerId: bigint) {
  if (buyer.role !== Role.BUYER) throw AppError.forbidden('forbidden');

  return prisma.$transaction(async (tx) => {
    // CAS: only own + PENDING.
    const result = await tx.offer.updateMany({
      where: { id: offerId, buyerId: buyer.id, status: OfferStatus.PENDING },
      data: { status: OfferStatus.WITHDRAWN, decidedAt: new Date() },
    });
    if (result.count === 0) {
      const cur = await tx.offer.findUnique({
        where: { id: offerId },
        select: { id: true, buyerId: true, status: true },
      });
      if (!cur) throw AppError.notFound('offer_not_found');
      if (cur.buyerId !== buyer.id) throw AppError.forbidden('not_owner');
      throw AppError.conflict('not_pending', `Offer status: ${cur.status}`);
    }

    await enqueueOutbox(tx, 'offer.withdrawn', {
      offerId: offerId.toString(),
      buyerId: buyer.id.toString(),
    });

    return { id: offerId.toString(), status: OfferStatus.WITHDRAWN };
  });
}

// ---------- Admin: accept (race-safe FOR UPDATE) ----------

type LockedOffer = {
  id: bigint;
  listing_id: string;
  buyer_id: bigint;
  amount: bigint;
  status: OfferStatus;
};

type LockedListing = {
  id: string;
  seller_id: bigint;
  status: ListingStatus;
};

export async function adminAccept(
  admin: AuthUser,
  offerId: bigint,
  _input: AdminAcceptOfferInput,
) {
  if (!isAdmin(admin.role)) throw AppError.forbidden('forbidden');

  return prisma.$transaction(async (tx) => {
    // 1) Lock offer first.
    const offerRows = await tx.$queryRaw<LockedOffer[]>`
      SELECT id, listing_id, buyer_id, amount, status
        FROM offers
       WHERE id = ${offerId}
         FOR UPDATE
    `;
    const offer = offerRows[0];
    if (!offer) throw AppError.notFound('offer_not_found');
    if (offer.status !== OfferStatus.PENDING) {
      throw AppError.conflict('not_pending', `Offer status: ${offer.status}`);
    }

    // 2) Lock listing — guards against a competing accept on a different offer.
    const listingRows = await tx.$queryRaw<LockedListing[]>`
      SELECT id, seller_id, status
        FROM listings
       WHERE id = ${offer.listing_id}
         FOR UPDATE
    `;
    const listing = listingRows[0];
    if (!listing) throw AppError.notFound('listing_not_found');
    if (!OPEN_FOR_OFFER.includes(listing.status)) {
      throw AppError.conflict('listing_not_open', `Listing status: ${listing.status}`);
    }

    // 3) Mark winning offer ACCEPTED.
    await tx.offer.update({
      where: { id: offer.id },
      data: { status: OfferStatus.ACCEPTED, decidedAt: new Date() },
    });

    // 4) Mass-reject all other PENDING offers in a single statement.
    const rejected = await tx.offer.updateMany({
      where: {
        listingId: offer.listing_id,
        id: { not: offer.id },
        status: OfferStatus.PENDING,
      },
      data: { status: OfferStatus.REJECTED, decidedAt: new Date() },
    });

    // Capture ids of losing buyers for batch event payload.
    const losers = await tx.offer.findMany({
      where: {
        listingId: offer.listing_id,
        id: { not: offer.id },
        status: OfferStatus.REJECTED,
      },
      select: { id: true, buyerId: true },
      take: 200,
    });

    // 5) Listing → CLOSING.
    await tx.listing.update({
      where: { id: listing.id },
      data: { status: ListingStatus.CLOSING },
    });

    // 6) Transaction skeleton — strong invariant per phase plan.
    const heldDeposit = await tx.deposit.findFirst({
      where: {
        buyerId: offer.buyer_id,
        listingId: listing.id,
        status: 'HELD',
      },
      select: { id: true },
    });

    const txn = await tx.transaction.create({
      data: {
        listingId: listing.id,
        buyerId: offer.buyer_id,
        sellerId: listing.seller_id,
        offerId: offer.id,
        depositId: heldDeposit?.id ?? null,
        finalPrice: offer.amount,
        commission: commissionFor(offer.amount),
        status: TxnStatus.PENDING_BALANCE,
      },
      select: { id: true, status: true },
    });

    // 7) Outbox events.
    await enqueueOutbox(tx, 'offer.accepted', {
      offerId: offer.id.toString(),
      listingId: listing.id,
      buyerId: offer.buyer_id.toString(),
      sellerId: listing.seller_id.toString(),
      amount: offer.amount.toString(),
      transactionId: txn.id.toString(),
    });
    if (rejected.count > 0) {
      await enqueueOutbox(tx, 'offer.rejected.batch', {
        listingId: listing.id,
        winningOfferId: offer.id.toString(),
        losers: losers.map((l) => ({
          offerId: l.id.toString(),
          buyerId: l.buyerId.toString(),
        })),
      });
    }
    await enqueueOutbox(tx, 'transaction.created', {
      transactionId: txn.id.toString(),
      listingId: listing.id,
      buyerId: offer.buyer_id.toString(),
      sellerId: listing.seller_id.toString(),
    });

    // 8) Audit.
    await audit(
      {
        actorId: admin.id,
        action: 'offer.accept',
        targetType: 'offer',
        targetId: offer.id.toString(),
        before: { status: OfferStatus.PENDING },
        after: {
          status: OfferStatus.ACCEPTED,
          listingId: listing.id,
          transactionId: txn.id.toString(),
          rejectedCount: rejected.count,
        },
      },
      tx,
    );

    return {
      id: offer.id.toString(),
      status: OfferStatus.ACCEPTED,
      listingId: listing.id,
      listingStatus: ListingStatus.CLOSING,
      rejectedCount: rejected.count,
      transactionId: txn.id.toString(),
    };
  });
}

// ---------- Admin: reject ----------

export async function adminReject(
  admin: AuthUser,
  offerId: bigint,
  input: AdminRejectOfferInput,
) {
  if (!isAdmin(admin.role)) throw AppError.forbidden('forbidden');

  return prisma.$transaction(async (tx) => {
    const before = await tx.offer.findUnique({
      where: { id: offerId },
      select: { id: true, listingId: true, buyerId: true, status: true },
    });
    if (!before) throw AppError.notFound('offer_not_found');

    const result = await tx.offer.updateMany({
      where: { id: offerId, status: OfferStatus.PENDING },
      data: { status: OfferStatus.REJECTED, decidedAt: new Date() },
    });
    if (result.count === 0) {
      throw AppError.conflict('not_pending', `Offer status: ${before.status}`);
    }

    await enqueueOutbox(tx, 'offer.rejected', {
      offerId: offerId.toString(),
      listingId: before.listingId,
      buyerId: before.buyerId.toString(),
      reason: input.reason,
    });

    await audit(
      {
        actorId: admin.id,
        action: 'offer.reject',
        targetType: 'offer',
        targetId: offerId.toString(),
        before: { status: OfferStatus.PENDING },
        after: { status: OfferStatus.REJECTED, reason: input.reason },
      },
      tx,
    );

    return { id: offerId.toString(), status: OfferStatus.REJECTED };
  });
}
