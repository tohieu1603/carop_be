import {
  Prisma,
  Role,
  ListingStatus,
  InspectionRequestStatus,
} from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import { AppError } from '../../lib/app-error.js';
import { assertObjectExistsAndValid } from '../../lib/storage/s3.js';
import { enqueueOutbox } from '../../lib/outbox/index.js';
import type { AuthUser } from '../../http/middlewares/auth.js';
import type { ListPendingInput, SubmitReportInput } from './inspections.dto.js';

function isAdmin(role: Role): boolean {
  return role === Role.ADMIN || role === Role.SUPER_ADMIN;
}

const EVIDENCE_MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
};

function mimeFromKey(key: string): string {
  const ext = key.split('.').pop()?.toLowerCase() ?? '';
  const mime = EVIDENCE_MIME_BY_EXT[ext];
  if (!mime) throw AppError.badRequest('invalid_evidence_mime', `Unsupported ext: ${ext}`);
  return mime;
}

// Cursor pagination on inspection_requests.id (sequential bigint).
export async function listPending(actor: AuthUser, query: ListPendingInput) {
  if (actor.role !== Role.INSPECTOR && !isAdmin(actor.role)) {
    throw AppError.forbidden('forbidden');
  }

  // Inspector sees PENDING (claimable) + own ASSIGNED. Admin sees PENDING + ASSIGNED.
  const where: Prisma.InspectionRequestWhereInput =
    actor.role === Role.INSPECTOR
      ? {
          OR: [
            { status: InspectionRequestStatus.PENDING },
            {
              status: InspectionRequestStatus.ASSIGNED,
              inspectorId: actor.id,
            },
          ],
        }
      : {
          status: {
            in: [InspectionRequestStatus.PENDING, InspectionRequestStatus.ASSIGNED],
          },
        };

  if (query.location) {
    where.listing = {
      is: {
        location: { contains: query.location, mode: 'insensitive' },
      },
    };
  }

  // Select minimal listing columns — DO NOT include images (N+1 mitigation).
  const rows = await prisma.inspectionRequest.findMany({
    where,
    orderBy: [{ id: 'asc' }],
    take: query.limit + 1,
    ...(query.cursor !== undefined
      ? { cursor: { id: BigInt(query.cursor) }, skip: 1 }
      : {}),
    select: {
      id: true,
      status: true,
      inspectorId: true,
      scheduledAt: true,
      createdAt: true,
      listing: {
        select: {
          id: true,
          brand: true,
          model: true,
          year: true,
          location: true,
          severity: true,
          status: true,
        },
      },
    },
  });

  const hasMore = rows.length > query.limit;
  const slice = hasMore ? rows.slice(0, query.limit) : rows;
  const nextCursor =
    hasMore && slice.length > 0 ? slice[slice.length - 1]!.id.toString() : null;

  return {
    items: slice.map((r) => ({
      id: r.id.toString(),
      status: r.status,
      inspectorId: r.inspectorId ? r.inspectorId.toString() : null,
      isMine: r.inspectorId !== null && r.inspectorId === actor.id,
      scheduledAt: r.scheduledAt,
      createdAt: r.createdAt,
      listing: r.listing,
    })),
    nextCursor,
  };
}

export async function claim(actor: AuthUser, requestId: bigint) {
  if (actor.role !== Role.INSPECTOR) {
    throw AppError.forbidden('forbidden');
  }

  // Atomic compare-and-swap: only PENDING → ASSIGNED with this inspector.
  // Wrap with the outbox emit so a failed publish doesn't leave a claimed
  // request without its assignment event (S24).
  await prisma.$transaction(async (tx) => {
    const result = await tx.inspectionRequest.updateMany({
      where: { id: requestId, status: InspectionRequestStatus.PENDING },
      data: {
        inspectorId: actor.id,
        status: InspectionRequestStatus.ASSIGNED,
      },
    });

    if (result.count === 0) {
      const cur = await tx.inspectionRequest.findUnique({
        where: { id: requestId },
        select: { id: true, status: true },
      });
      if (!cur) throw AppError.notFound('inspection_request_not_found');
      throw AppError.conflict('already_claimed', `Request already in status ${cur.status}`);
    }

    await enqueueOutbox(tx, 'inspection.assigned', {
      requestId: requestId.toString(),
      inspectorId: actor.id.toString(),
    });
  });

  return { id: requestId.toString(), status: InspectionRequestStatus.ASSIGNED };
}

export async function submitReport(
  actor: AuthUser,
  requestId: bigint,
  input: SubmitReportInput,
) {
  if (actor.role !== Role.INSPECTOR) {
    throw AppError.forbidden('forbidden');
  }

  // Verify the request belongs to this inspector and is in ASSIGNED state.
  const request = await prisma.inspectionRequest.findUnique({
    where: { id: requestId },
    select: { id: true, status: true, inspectorId: true, listingId: true },
  });
  if (!request) throw AppError.notFound('inspection_request_not_found');
  if (
    request.inspectorId !== actor.id ||
    request.status !== InspectionRequestStatus.ASSIGNED
  ) {
    throw AppError.forbidden('not_assigned');
  }

  // Verify each evidence key exists in S3 + magic-byte ok.
  for (const key of input.evidenceKeys) {
    await assertObjectExistsAndValid(key, mimeFromKey(key));
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const report = await tx.inspectionReport.create({
        data: {
          requestId: request.id,
          inspectorId: actor.id,
          score: input.score,
          damage: (input.damage ?? {}) as Prisma.InputJsonValue,
          repairs: input.repairs ?? [],
          approved: input.approved,
          notes: input.notes,
        },
      });

      await tx.inspectionRequest.update({
        where: { id: request.id },
        data: { status: InspectionRequestStatus.DONE },
      });

      // Auto transition listing — only succeed if it's still in DRAFT_SUBMITTED.
      // Don't rollback report if listing already moved on.
      let listingApplied = false;
      if (input.approved) {
        const upd = await tx.listing.updateMany({
          where: { id: request.listingId, status: ListingStatus.DRAFT_SUBMITTED },
          data: {
            status: ListingStatus.ACTIVE,
            inspectionScore: input.score,
            publishedAt: new Date(),
          },
        });
        listingApplied = upd.count > 0;
        await enqueueOutbox(tx, 'listing.approved', {
          listingId: request.listingId,
          reportId: report.id.toString(),
        });
      } else {
        const upd = await tx.listing.updateMany({
          where: { id: request.listingId, status: ListingStatus.DRAFT_SUBMITTED },
          data: { status: ListingStatus.INSPECTION_REJECTED },
        });
        listingApplied = upd.count > 0;
        await enqueueOutbox(tx, 'listing.rejected', {
          listingId: request.listingId,
          reportId: report.id.toString(),
        });
      }

      await tx.auditLog.create({
        data: {
          actorId: actor.id,
          action: 'inspection.submit_report',
          targetType: 'inspection_request',
          targetId: request.id.toString(),
          after: {
            reportId: report.id.toString(),
            approved: input.approved,
            score: input.score,
            listingApplied,
          } as Prisma.InputJsonValue,
        },
      });

      return { report, listingApplied };
    });

    return {
      id: result.report.id.toString(),
      requestId: request.id.toString(),
      listingId: request.listingId,
      approved: result.report.approved,
      score: result.report.score,
      listingApplied: result.listingApplied,
    };
  } catch (err) {
    // Unique violation on inspection_reports.request_id → already submitted.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw AppError.conflict('report_already_submitted');
    }
    throw err;
  }
}

// Public summary — no inspector PII.
export async function getPublicSummary(listingId: string) {
  const row = await prisma.inspectionRequest.findFirst({
    where: { listingId, report: { isNot: null } },
    orderBy: { createdAt: 'desc' },
    select: {
      report: {
        select: {
          score: true,
          damage: true,
          repairs: true,
          approved: true,
          notes: true,
          createdAt: true,
        },
      },
    },
  });
  if (!row || !row.report) throw AppError.notFound('inspection_not_found');

  const r = row.report;
  return {
    score: r.score,
    damage: r.damage,
    repairs: r.repairs,
    approved: r.approved,
    notes: r.notes,
    createdAt: r.createdAt,
  };
}
