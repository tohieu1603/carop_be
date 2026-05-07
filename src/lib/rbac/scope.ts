// Scope helpers: produce Prisma `where` filters or assertions that enforce
// row-level visibility/ownership. Keeps controllers thin and consistent.

import { Prisma, Role, ListingStatus } from '@prisma/client';
import { AppError } from '../app-error.js';
import type { Actor } from './can.js';

const PUBLIC_LISTING_STATUSES: ListingStatus[] = [
  ListingStatus.ACTIVE,
  ListingStatus.HAS_BUYERS,
  ListingStatus.CLOSING,
];

export function scopeListingsForBrowse(_actor: Actor): Prisma.ListingWhereInput {
  // Even ADMIN browses the public marketplace via this endpoint; admin-only
  // listings (DRAFT_SUBMITTED etc.) live under /api/admin/listings.
  return { status: { in: PUBLIC_LISTING_STATUSES } };
}

export function isAdmin(role: Role | undefined): boolean {
  return role === Role.ADMIN || role === Role.SUPER_ADMIN;
}

export function assertOwnerOrAdmin(actor: Actor, ownerId: bigint): void {
  if (actor == null) throw AppError.unauthorized('unauthorized');
  if (isAdmin(actor.role)) return;
  if (actor.id !== ownerId) throw AppError.forbidden('not_owner');
}

export function assertAdmin(actor: Actor): void {
  if (actor == null) throw AppError.unauthorized('unauthorized');
  if (!isAdmin(actor.role)) throw AppError.forbidden('forbidden');
}

export function assertSuperAdmin(actor: Actor): void {
  if (actor == null) throw AppError.unauthorized('unauthorized');
  if (actor.role !== Role.SUPER_ADMIN) throw AppError.forbidden('forbidden');
}
