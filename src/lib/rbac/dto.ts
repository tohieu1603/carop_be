// Role-aware output sanitisers. We `parse` outputs through Zod to *guarantee*
// the unsanitised columns are dropped before serialisation — protects against
// accidental Prisma `include` of full user objects (S17 in spec sheet 13).

import { z } from 'zod';
import { Role } from '@prisma/client';
import type { Actor } from './can.js';

// --- Seller card visible publicly on a listing ---

const SellerCardSchema = z
  .object({
    type: z.literal('individual'),
    ratingAvg: z.number(),
    dealsCount: z.number(),
  })
  .strict();

export type SellerCard = z.infer<typeof SellerCardSchema>;

export function maskSellerForPublic(seller: {
  ratingAvg?: number;
  dealsCount?: number;
}): SellerCard {
  return SellerCardSchema.parse({
    type: 'individual',
    ratingAvg: seller.ratingAvg ?? 0,
    dealsCount: seller.dealsCount ?? 0,
  });
}

// --- Listing public mask ---

export type ListingPublicInput = {
  id: string;
  brand: string;
  model: string;
  year: number;
  mileage: number;
  location: string;
  severity: string;
  listPrice: bigint | string;
  originalPrice: bigint | string;
  inspectionScore: number | null;
  offerCount: number;
  views: number;
  status: string;
  publishedAt: Date | null;
  createdAt: Date;
  coverImage?: string | null;
  seller?: { ratingAvg?: number; dealsCount?: number } | null;
};

export function maskListingForPublic(l: ListingPublicInput) {
  return {
    id: l.id,
    brand: l.brand,
    model: l.model,
    year: l.year,
    mileage: l.mileage,
    location: l.location,
    severity: l.severity,
    listPrice: typeof l.listPrice === 'bigint' ? l.listPrice.toString() : l.listPrice,
    originalPrice: typeof l.originalPrice === 'bigint' ? l.originalPrice.toString() : l.originalPrice,
    inspectionScore: l.inspectionScore,
    offerCount: l.offerCount,
    views: l.views,
    status: l.status,
    publishedAt: l.publishedAt,
    createdAt: l.createdAt,
    coverImage: l.coverImage ?? null,
    seller: maskSellerForPublic(l.seller ?? {}),
  };
}

// --- Offer masks (seller view vs admin view) ---

export type OfferRow = {
  id: bigint | string;
  listingId: string;
  buyerId: bigint | string;
  amount: bigint | string;
  message: string | null;
  status: string;
  createdAt: Date;
  buyer?: {
    id: bigint | string;
    fullName: string;
    phone: string;
    email: string | null;
    ratingAvg?: number;
  };
};

const OfferSellerSchema = z
  .object({
    id: z.string(),
    listingId: z.string(),
    amount: z.string(),
    message: z.string().nullable(),
    status: z.string(),
    createdAt: z.date(),
    buyer: z.object({ ratingAvg: z.number() }).strict(),
  })
  .strict();

// Anonymized row for seller-view list (sheet 06.6.3) — must omit buyerId,
// message, buyer.* completely. Snapshot tests in 09-offers.sh check absence.
const OfferSellerAnonRowSchema = z
  .object({
    id: z.string(),
    amount: z.string(),
    status: z.string(),
    createdAt: z.date(),
    decidedAt: z.date().nullable(),
  })
  .strict();

export type OfferSellerAnonInput = {
  id: bigint | string;
  amount: bigint | string;
  status: string;
  createdAt: Date;
  decidedAt: Date | null;
};

export function maskOfferRowForSellerAnon(
  o: OfferSellerAnonInput,
): z.infer<typeof OfferSellerAnonRowSchema> {
  return OfferSellerAnonRowSchema.parse({
    id: typeof o.id === 'bigint' ? o.id.toString() : o.id,
    amount: typeof o.amount === 'bigint' ? o.amount.toString() : o.amount,
    status: o.status,
    createdAt: o.createdAt,
    decidedAt: o.decidedAt,
  });
}

const OfferAdminSchema = z
  .object({
    id: z.string(),
    listingId: z.string(),
    buyerId: z.string(),
    amount: z.string(),
    message: z.string().nullable(),
    status: z.string(),
    createdAt: z.date(),
    buyer: z
      .object({
        id: z.string(),
        fullName: z.string(),
        phone: z.string(),
        email: z.string().nullable(),
      })
      .strict()
      .optional(),
  })
  .strict();

function toStr(v: bigint | string): string {
  return typeof v === 'bigint' ? v.toString() : v;
}

export function maskOfferForSeller(o: OfferRow): z.infer<typeof OfferSellerSchema> {
  return OfferSellerSchema.parse({
    id: toStr(o.id),
    listingId: o.listingId,
    amount: toStr(o.amount),
    message: o.message,
    status: o.status,
    createdAt: o.createdAt,
    buyer: { ratingAvg: o.buyer?.ratingAvg ?? 0 },
  });
}

export function maskOfferForAdmin(o: OfferRow): z.infer<typeof OfferAdminSchema> {
  const buyer = o.buyer
    ? {
        id: toStr(o.buyer.id),
        fullName: o.buyer.fullName,
        phone: o.buyer.phone,
        email: o.buyer.email,
      }
    : undefined;
  return OfferAdminSchema.parse({
    id: toStr(o.id),
    listingId: o.listingId,
    buyerId: toStr(o.buyerId),
    amount: toStr(o.amount),
    message: o.message,
    status: o.status,
    createdAt: o.createdAt,
    ...(buyer ? { buyer } : {}),
  });
}

export function maskOfferByRole(actor: Actor, o: OfferRow) {
  const role = actor?.role;
  if (role === Role.ADMIN || role === Role.SUPER_ADMIN) return maskOfferForAdmin(o);
  return maskOfferForSeller(o);
}
