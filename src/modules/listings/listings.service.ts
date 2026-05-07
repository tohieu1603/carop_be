import { Prisma, KycStatus, Role, ListingStatus } from '@prisma/client';
import type { Listing } from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import { AppError } from '../../lib/app-error.js';
import { nextListingId } from '../../lib/id-gen.js';
import { computeListPrice, type Severity } from './markup.js';
import { assertObjectExistsAndValid } from '../../lib/storage/s3.js';
import { enqueueOutbox } from '../../lib/outbox/index.js';
import { audit } from '../../lib/audit.js';
import type {
  BrowseListingsInput,
  CreateListingInput,
  UpdateListingInput,
} from './listings.dto.js';
import type { AuthUser } from '../../http/middlewares/auth.js';

const PUBLIC_STATUSES: ListingStatus[] = [
  ListingStatus.ACTIVE,
  ListingStatus.HAS_BUYERS,
  ListingStatus.CLOSING,
];

const EDITABLE_STATUSES: ListingStatus[] = [
  ListingStatus.DRAFT_SUBMITTED,
  ListingStatus.INSPECTION_REJECTED,
];

const HIDABLE_STATUSES: ListingStatus[] = [
  ListingStatus.ACTIVE,
  ListingStatus.HAS_BUYERS,
];

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

function mimeFromKey(key: string): string {
  const ext = key.split('.').pop()?.toLowerCase() ?? '';
  const mime = MIME_BY_EXT[ext];
  if (!mime) throw AppError.badRequest('invalid_image_mime', `Unsupported ext: ${ext}`);
  return mime;
}

function isAdmin(role: Role): boolean {
  return role === Role.ADMIN || role === Role.SUPER_ADMIN;
}

// --- DTO masks ---

type SellerCard = {
  type: 'individual';
  ratingAvg: number;
  dealsCount: number;
};

function maskSeller(): SellerCard {
  return { type: 'individual', ratingAvg: 0, dealsCount: 0 };
}

function listingToCard(l: {
  id: string;
  brand: string;
  model: string;
  year: number;
  mileage: number;
  location: string;
  severity: string;
  listPrice: bigint;
  originalPrice: bigint;
  inspectionScore: number | null;
  offerCount: number;
  views: number;
  status: ListingStatus;
  publishedAt: Date | null;
  createdAt: Date;
  images: { s3Key: string; position: number }[];
}) {
  return {
    id: l.id,
    brand: l.brand,
    model: l.model,
    year: l.year,
    mileage: l.mileage,
    location: l.location,
    severity: l.severity,
    listPrice: l.listPrice.toString(),
    originalPrice: l.originalPrice.toString(),
    inspectionScore: l.inspectionScore,
    offerCount: l.offerCount,
    views: l.views,
    status: l.status,
    publishedAt: l.publishedAt,
    createdAt: l.createdAt,
    coverImage: l.images[0]?.s3Key ?? null,
    seller: maskSeller(),
  };
}

function listingToFullDetail(
  l: Listing & {
    images: { s3Key: string; position: number }[];
    inspectionRequests: {
      id: bigint;
      status: string;
      report: { score: number; approved: boolean; createdAt: Date } | null;
    }[];
  },
  isOwner: boolean,
) {
  const inspection = l.inspectionRequests[0]?.report;
  return {
    id: l.id,
    brand: l.brand,
    model: l.model,
    year: l.year,
    vin: isOwner ? l.vin : maskVin(l.vin),
    mileage: l.mileage,
    transmission: l.transmission,
    fuel: l.fuel,
    location: l.location,
    floodDate: l.floodDate,
    floodDepthCm: l.floodDepthCm,
    floodLocation: l.floodLocation,
    severity: l.severity,
    damage: l.damage,
    repairs: l.repairs,
    inspectionScore: l.inspectionScore,
    warranty: l.warranty,
    description: l.description,
    minPrice: isOwner ? l.minPrice.toString() : undefined,
    listPrice: l.listPrice.toString(),
    originalPrice: l.originalPrice.toString(),
    offerCount: l.offerCount,
    views: l.views,
    status: l.status,
    version: isOwner ? l.version : undefined,
    publishedAt: l.publishedAt,
    soldAt: l.soldAt,
    createdAt: l.createdAt,
    updatedAt: l.updatedAt,
    images: l.images.map((i) => ({ key: i.s3Key, position: i.position })),
    inspection: inspection
      ? { score: inspection.score, approved: inspection.approved, createdAt: inspection.createdAt }
      : null,
    isOwner,
    seller: maskSeller(),
  };
}

function maskVin(vin: string): string {
  if (vin.length <= 6) return '***';
  return `${vin.slice(0, 3)}***${vin.slice(-3)}`;
}

// --- Service API ---

export async function create(
  seller: AuthUser,
  input: CreateListingInput,
): Promise<{ id: string; status: ListingStatus; listPrice: string; minPrice: string }> {
  if (seller.role !== Role.SELLER && !isAdmin(seller.role)) {
    throw AppError.forbidden('forbidden');
  }

  // KYC required for listing creation. Spec sheet 04.1 — 422 if missing.
  const sellerRow = await prisma.user.findUnique({
    where: { id: seller.id },
    select: { kycStatus: true, status: true },
  });
  if (!sellerRow) throw AppError.unauthorized('unauthorized');
  if (sellerRow.kycStatus !== KycStatus.APPROVED) {
    throw AppError.unprocessable('kyc_required', 'Seller must complete KYC before listing');
  }

  // Verify each uploaded image actually exists in S3 and matches its declared mime.
  // assertObjectExistsAndValid throws AppError on mismatch.
  for (const key of input.imageKeys) {
    await assertObjectExistsAndValid(key, mimeFromKey(key));
  }

  const minPriceBn = BigInt(input.minPrice);
  const originalPriceBn = BigInt(input.originalPrice);
  const severity = input.severity as Severity;
  const listPrice = computeListPrice(minPriceBn, severity);

  const id = await nextListingId();

  try {
    const listing = await prisma.$transaction(async (tx) => {
      const created = await tx.listing.create({
        data: {
          id,
          sellerId: seller.id,
          brand: input.brand,
          model: input.model,
          year: input.year,
          vin: input.vin,
          mileage: input.mileage,
          transmission: input.transmission,
          fuel: input.fuel,
          location: input.location,
          floodDate: new Date(input.floodDate),
          floodDepthCm: input.floodDepthCm,
          floodLocation: input.floodLocation,
          severity,
          damage: (input.damage ?? {}) as Prisma.InputJsonValue,
          repairs: input.repairs ?? [],
          description: input.description,
          warranty: input.warranty,
          minPrice: minPriceBn,
          listPrice,
          originalPrice: originalPriceBn,
          status: ListingStatus.DRAFT_SUBMITTED,
        },
      });

      await tx.listingImage.createMany({
        data: input.imageKeys.map((key, idx) => ({
          listingId: created.id,
          s3Key: key,
          position: idx,
        })),
      });

      await tx.inspectionRequest.create({
        data: { listingId: created.id },
      });

      await enqueueOutbox(tx, 'listing.created', {
        listingId: created.id,
        sellerId: created.sellerId.toString(),
      });

      return created;
    });

    return {
      id: listing.id,
      status: listing.status,
      listPrice: listing.listPrice.toString(),
      minPrice: listing.minPrice.toString(),
    };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      // VIN partial unique
      throw AppError.conflict('duplicate_vin', 'A listing with this VIN already exists');
    }
    throw err;
  }
}

export async function browse(input: BrowseListingsInput, _viewer?: AuthUser) {
  const where: Prisma.ListingWhereInput = {
    status: { in: PUBLIC_STATUSES },
  };
  if (input.brand) where.brand = { equals: input.brand, mode: 'insensitive' };
  if (input.severity) where.severity = input.severity;
  if (input.location) where.location = { contains: input.location, mode: 'insensitive' };
  if (input.priceMin !== undefined || input.priceMax !== undefined) {
    where.listPrice = {
      ...(input.priceMin !== undefined ? { gte: BigInt(input.priceMin) } : {}),
      ...(input.priceMax !== undefined ? { lte: BigInt(input.priceMax) } : {}),
    };
  }
  if (input.yearMin !== undefined || input.yearMax !== undefined) {
    where.year = {
      ...(input.yearMin !== undefined ? { gte: input.yearMin } : {}),
      ...(input.yearMax !== undefined ? { lte: input.yearMax } : {}),
    };
  }
  if (input.q) {
    where.OR = [
      { brand: { contains: input.q, mode: 'insensitive' } },
      { model: { contains: input.q, mode: 'insensitive' } },
      { description: { contains: input.q, mode: 'insensitive' } },
    ];
  }

  const orderBy: Prisma.ListingOrderByWithRelationInput[] =
    input.sort === 'priceAsc'
      ? [{ listPrice: 'asc' }, { id: 'asc' }]
      : input.sort === 'priceDesc'
        ? [{ listPrice: 'desc' }, { id: 'desc' }]
        : [{ createdAt: 'desc' }, { id: 'desc' }];

  // Single query — no per-listing offer lookup. offer_count is denormalized via trigger.
  // First image only via take:1 nested select.
  const rows = await prisma.listing.findMany({
    where,
    orderBy,
    take: input.limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    select: {
      id: true,
      brand: true,
      model: true,
      year: true,
      mileage: true,
      location: true,
      severity: true,
      listPrice: true,
      originalPrice: true,
      inspectionScore: true,
      offerCount: true,
      views: true,
      status: true,
      publishedAt: true,
      createdAt: true,
      images: {
        select: { s3Key: true, position: true },
        orderBy: { position: 'asc' },
        take: 1,
      },
    },
  });

  const hasMore = rows.length > input.limit;
  const slice = hasMore ? rows.slice(0, input.limit) : rows;
  const nextCursor = hasMore ? slice[slice.length - 1]?.id ?? null : null;

  return {
    items: slice.map(listingToCard),
    nextCursor,
  };
}

export async function detail(id: string, viewer?: AuthUser) {
  const listing = await prisma.listing.findUnique({
    where: { id },
    include: {
      images: {
        select: { s3Key: true, position: true },
        orderBy: { position: 'asc' },
      },
      inspectionRequests: {
        select: {
          id: true,
          status: true,
          report: { select: { score: true, approved: true, createdAt: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 1,
      },
    },
  });

  if (!listing) throw AppError.notFound('listing_not_found');

  const isOwner = viewer ? viewer.id === listing.sellerId : false;
  const adminViewer = viewer ? isAdmin(viewer.role) : false;

  if (listing.status === ListingStatus.HIDDEN) {
    if (!isOwner && !adminViewer) throw AppError.gone('listing_hidden');
  } else if (!PUBLIC_STATUSES.includes(listing.status)) {
    if (!isOwner && !adminViewer && listing.status !== ListingStatus.SOLD) {
      throw AppError.notFound('listing_not_found');
    }
  }

  // Track view on public hits only.
  if (PUBLIC_STATUSES.includes(listing.status) && !isOwner) {
    void prisma.listing
      .update({ where: { id }, data: { views: { increment: 1 } } })
      .catch(() => {});
  }

  return listingToFullDetail(listing, isOwner || adminViewer);
}

export async function updateDraft(
  seller: AuthUser,
  id: string,
  input: UpdateListingInput,
) {
  const existing = await prisma.listing.findUnique({
    where: { id },
    select: { id: true, sellerId: true, status: true, version: true, severity: true, minPrice: true },
  });
  if (!existing) throw AppError.notFound('listing_not_found');

  const adminViewer = isAdmin(seller.role);
  if (!adminViewer && existing.sellerId !== seller.id) {
    throw AppError.forbidden('not_owner');
  }
  if (!EDITABLE_STATUSES.includes(existing.status)) {
    throw AppError.conflict('status_locked', `Cannot edit listing with status ${existing.status}`);
  }

  // Verify any new images exist + magic-byte ok.
  if (input.imageKeys) {
    for (const key of input.imageKeys) {
      await assertObjectExistsAndValid(key, mimeFromKey(key));
    }
  }

  const newSeverity = (input.severity ?? existing.severity) as Severity;
  const newMinPrice = input.minPrice !== undefined ? BigInt(input.minPrice) : existing.minPrice;
  const recompute =
    input.severity !== undefined || input.minPrice !== undefined;
  const newListPrice = recompute ? computeListPrice(newMinPrice, newSeverity) : undefined;

  // Optimistic lock UPDATE — Prisma updateMany returns count.
  const data: Prisma.ListingUpdateManyMutationInput = {
    ...(input.brand !== undefined && { brand: input.brand }),
    ...(input.model !== undefined && { model: input.model }),
    ...(input.year !== undefined && { year: input.year }),
    ...(input.mileage !== undefined && { mileage: input.mileage }),
    ...(input.transmission !== undefined && { transmission: input.transmission }),
    ...(input.fuel !== undefined && { fuel: input.fuel }),
    ...(input.location !== undefined && { location: input.location }),
    ...(input.floodDate !== undefined && { floodDate: new Date(input.floodDate) }),
    ...(input.floodDepthCm !== undefined && { floodDepthCm: input.floodDepthCm }),
    ...(input.floodLocation !== undefined && { floodLocation: input.floodLocation }),
    ...(input.severity !== undefined && { severity: input.severity }),
    ...(input.damage !== undefined && { damage: input.damage as Prisma.InputJsonValue }),
    ...(input.repairs !== undefined && { repairs: input.repairs }),
    ...(input.description !== undefined && { description: input.description }),
    ...(input.warranty !== undefined && { warranty: input.warranty }),
    ...(input.minPrice !== undefined && { minPrice: newMinPrice }),
    ...(newListPrice !== undefined && { listPrice: newListPrice }),
    version: { increment: 1 },
  };

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.listing.updateMany({
      where: {
        id,
        version: input.version,
        status: { in: EDITABLE_STATUSES },
        ...(adminViewer ? {} : { sellerId: seller.id }),
      },
      data,
    });
    if (result.count === 0) {
      // Distinguish version mismatch vs status change vs not owner — re-read.
      const after = await tx.listing.findUnique({
        where: { id },
        select: { version: true, status: true, sellerId: true },
      });
      if (!after) throw AppError.notFound('listing_not_found');
      if (!EDITABLE_STATUSES.includes(after.status)) {
        throw AppError.conflict('status_locked');
      }
      if (!adminViewer && after.sellerId !== seller.id) {
        throw AppError.forbidden('not_owner');
      }
      throw AppError.conflict('version_mismatch', `Expected version ${input.version}, current=${after.version}`);
    }

    if (input.imageKeys) {
      await tx.listingImage.deleteMany({ where: { listingId: id } });
      await tx.listingImage.createMany({
        data: input.imageKeys.map((key, idx) => ({
          listingId: id,
          s3Key: key,
          position: idx,
        })),
      });
    }

    return tx.listing.findUniqueOrThrow({
      where: { id },
      select: { id: true, version: true, status: true, listPrice: true, minPrice: true },
    });
  });

  return {
    id: updated.id,
    status: updated.status,
    version: updated.version,
    listPrice: updated.listPrice.toString(),
    minPrice: updated.minPrice.toString(),
  };
}

export async function approve(actor: AuthUser, id: string) {
  if (!isAdmin(actor.role) && actor.role !== Role.INSPECTOR) {
    throw AppError.forbidden('forbidden');
  }
  // Inspection report must exist + approved=true.
  const inspection = await prisma.inspectionRequest.findFirst({
    where: { listingId: id },
    orderBy: { createdAt: 'desc' },
    select: { report: { select: { approved: true } } },
  });
  if (!inspection || !inspection.report || !inspection.report.approved) {
    throw AppError.conflict('inspection_required', 'Listing has no approved inspection report');
  }

  await prisma.$transaction(async (tx) => {
    const result = await tx.listing.updateMany({
      where: { id, status: ListingStatus.DRAFT_SUBMITTED },
      data: { status: ListingStatus.ACTIVE, publishedAt: new Date() },
    });
    if (result.count === 0) {
      const cur = await tx.listing.findUnique({ where: { id }, select: { status: true } });
      if (!cur) throw AppError.notFound('listing_not_found');
      throw AppError.conflict('status_locked', `Cannot approve from status ${cur.status}`);
    }
    await enqueueOutbox(tx, 'listing.approved', { listingId: id });
    await audit(
      {
        actorId: actor.id,
        action: 'listing.approve',
        targetType: 'listing',
        targetId: id,
        before: { status: ListingStatus.DRAFT_SUBMITTED },
        after: { status: ListingStatus.ACTIVE },
      },
      tx,
    );
  });

  return { id, status: ListingStatus.ACTIVE };
}

export async function hide(actor: AuthUser, id: string) {
  const adminViewer = isAdmin(actor.role);
  const existing = await prisma.listing.findUnique({
    where: { id },
    select: { sellerId: true, status: true },
  });
  if (!existing) throw AppError.notFound('listing_not_found');
  if (!adminViewer && existing.sellerId !== actor.id) {
    throw AppError.forbidden('not_owner');
  }
  if (!HIDABLE_STATUSES.includes(existing.status)) {
    throw AppError.conflict('status_locked', `Cannot hide listing in status ${existing.status}`);
  }

  // Pre-check pending offers — must be resolved before hiding.
  const pending = await prisma.offer.findFirst({
    where: { listingId: id, status: 'PENDING' },
    select: { id: true },
  });
  if (pending) {
    throw AppError.conflict('has_pending_offers', 'Resolve pending offers before hiding');
  }

  const result = await prisma.listing.updateMany({
    where: {
      id,
      status: { in: HIDABLE_STATUSES },
      ...(adminViewer ? {} : { sellerId: actor.id }),
    },
    data: { status: ListingStatus.HIDDEN },
  });
  if (result.count === 0) {
    throw AppError.conflict('status_locked');
  }

  return { id, status: ListingStatus.HIDDEN };
}

export async function unhide(actor: AuthUser, id: string) {
  const adminViewer = isAdmin(actor.role);
  const existing = await prisma.listing.findUnique({
    where: { id },
    select: { sellerId: true, status: true },
  });
  if (!existing) throw AppError.notFound('listing_not_found');
  if (!adminViewer && existing.sellerId !== actor.id) {
    throw AppError.forbidden('not_owner');
  }
  if (existing.status !== ListingStatus.HIDDEN) {
    throw AppError.conflict('status_locked');
  }

  const result = await prisma.listing.updateMany({
    where: {
      id,
      status: ListingStatus.HIDDEN,
      ...(adminViewer ? {} : { sellerId: actor.id }),
    },
    data: { status: ListingStatus.ACTIVE },
  });
  if (result.count === 0) throw AppError.conflict('status_locked');

  return { id, status: ListingStatus.ACTIVE };
}

// markSold is invoked by the transactions module after escrow release. The
// public route guard ensures only ADMIN can hit it; the txn module calls the
// service directly when finalising a deal.
export async function markSold(actor: AuthUser, id: string, finalPrice: bigint) {
  if (!isAdmin(actor.role)) throw AppError.forbidden('forbidden');

  const result = await prisma.listing.updateMany({
    where: { id, status: ListingStatus.CLOSING },
    data: { status: ListingStatus.SOLD, soldAt: new Date() },
  });
  if (result.count === 0) {
    const cur = await prisma.listing.findUnique({ where: { id }, select: { status: true } });
    if (!cur) throw AppError.notFound('listing_not_found');
    throw AppError.conflict('transaction_not_complete', `Cannot mark sold from ${cur.status}`);
  }
  return { id, status: ListingStatus.SOLD, finalPrice: finalPrice.toString() };
}

// Seller "my listings" — includes drafts/hidden the public browse hides.
export async function listMine(
  seller: AuthUser,
  opts: { limit: number; cursor?: string; status?: ListingStatus },
) {
  const where: Prisma.ListingWhereInput = {
    sellerId: seller.id,
    ...(opts.status ? { status: opts.status } : {}),
  };
  const rows = await prisma.listing.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: opts.limit + 1,
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    select: {
      id: true,
      brand: true,
      model: true,
      year: true,
      mileage: true,
      location: true,
      severity: true,
      listPrice: true,
      originalPrice: true,
      minPrice: true,
      inspectionScore: true,
      offerCount: true,
      views: true,
      status: true,
      publishedAt: true,
      createdAt: true,
      images: {
        select: { s3Key: true, position: true },
        orderBy: { position: 'asc' },
        take: 1,
      },
    },
  });
  const hasMore = rows.length > opts.limit;
  const slice = hasMore ? rows.slice(0, opts.limit) : rows;
  const nextCursor = hasMore ? slice[slice.length - 1]?.id ?? null : null;
  return {
    items: slice.map((l) => ({
      id: l.id,
      brand: l.brand,
      model: l.model,
      year: l.year,
      mileage: l.mileage,
      location: l.location,
      severity: l.severity,
      listPrice: l.listPrice.toString(),
      originalPrice: l.originalPrice.toString(),
      minPrice: l.minPrice.toString(),
      inspectionScore: l.inspectionScore,
      offerCount: l.offerCount,
      views: l.views,
      status: l.status,
      publishedAt: l.publishedAt,
      createdAt: l.createdAt,
      coverImage: l.images[0]?.s3Key ?? null,
    })),
    nextCursor,
  };
}
