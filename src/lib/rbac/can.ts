// Permission check helpers. `can()` is a pure matrix lookup; `canOnTarget()`
// adds ownership/scope rules per spec sheet 02 (e.g. SELLER can update *own*
// listing only when status is DRAFT_SUBMITTED / INSPECTION_REJECTED).

import { Role, ListingStatus, OfferStatus } from '@prisma/client';
import {
  hasPermission,
  type Permission,
  type Resource,
  type RoleOrGuest,
} from './permissions.js';

export type Actor = {
  id: bigint;
  role: Role;
} | null
| undefined;

function actorRole(actor: Actor): RoleOrGuest {
  return actor?.role ?? 'GUEST';
}

function isAdmin(role: RoleOrGuest): boolean {
  return role === Role.ADMIN || role === Role.SUPER_ADMIN;
}

export function can<R extends Resource, A extends string>(
  actor: Actor,
  resource: R,
  action: A,
): boolean {
  const perm = `${resource}:${action}` as Permission;
  return hasPermission(actorRole(actor), perm);
}

// --- Targeted ownership checks ---

export type ListingTarget = {
  sellerId: bigint;
  status: ListingStatus;
};

export type OfferTarget = {
  buyerId: bigint;
  listing: { sellerId: bigint };
  status: OfferStatus;
};

export type DepositTarget = {
  buyerId: bigint;
};

export type TransactionTarget = {
  buyerId: bigint;
  sellerId: bigint;
};

export type UserTarget = {
  id: bigint;
  role: Role;
};

const LISTING_EDITABLE: ListingStatus[] = [
  ListingStatus.DRAFT_SUBMITTED,
  ListingStatus.INSPECTION_REJECTED,
];

const LISTING_HIDABLE: ListingStatus[] = [
  ListingStatus.ACTIVE,
  ListingStatus.HAS_BUYERS,
];

const LISTING_PUBLIC: ListingStatus[] = [
  ListingStatus.ACTIVE,
  ListingStatus.HAS_BUYERS,
  ListingStatus.CLOSING,
  ListingStatus.SOLD,
];

export function canOnListing(
  actor: Actor,
  action: 'read' | 'update' | 'hide' | 'approve' | 'mark_sold' | 'delete' | 'see_seller_pii' | 'see_top_offer' | 'see_spread',
  target: ListingTarget,
): boolean {
  const role = actorRole(actor);
  if (!can(actor, 'listing', action)) return false;
  if (isAdmin(role)) return true;

  switch (action) {
    case 'read':
      // Public statuses visible to everyone; non-public visible only to owner.
      if (LISTING_PUBLIC.includes(target.status)) return true;
      return actor != null && actor.id === target.sellerId;
    case 'update':
      if (actor == null || actor.id !== target.sellerId) return false;
      return LISTING_EDITABLE.includes(target.status);
    case 'hide':
      if (actor == null || actor.id !== target.sellerId) return false;
      return LISTING_HIDABLE.includes(target.status);
    case 'see_seller_pii':
      // Inspectors see all (assigned via inspection module); seller sees own.
      if (role === Role.INSPECTOR) return true;
      return actor != null && actor.id === target.sellerId;
    case 'see_top_offer':
      // SELLER: own listing, masked.
      return actor != null && actor.id === target.sellerId;
    default:
      return false;
  }
}

export function canOnOffer(
  actor: Actor,
  action: 'withdraw_own' | 'list_per_listing' | 'see_buyer_pii',
  target: OfferTarget,
): boolean {
  const role = actorRole(actor);
  if (!can(actor, 'offer', action)) return false;
  if (isAdmin(role)) return true;

  switch (action) {
    case 'withdraw_own':
      return actor != null && actor.id === target.buyerId && target.status === OfferStatus.PENDING;
    case 'list_per_listing':
      // Seller listing offers — must own listing.
      return actor != null && actor.id === target.listing.sellerId;
    default:
      return false;
  }
}

export function canOnDeposit(
  actor: Actor,
  action: 'view_own',
  target: DepositTarget,
): boolean {
  const role = actorRole(actor);
  if (!can(actor, 'deposit', action)) return false;
  if (isAdmin(role)) return true;
  return actor != null && actor.id === target.buyerId;
}

export function canOnTransaction(
  actor: Actor,
  action: 'view_own' | 'dispute',
  target: TransactionTarget,
): boolean {
  const role = actorRole(actor);
  if (!can(actor, 'transaction', action)) return false;
  if (isAdmin(role)) return true;
  return actor != null && (actor.id === target.buyerId || actor.id === target.sellerId);
}

// Admin block / change_role with rank rules: ADMIN cannot affect ADMIN/SUPER;
// only SUPER can change role of ADMIN-tier users.
export function canActOnUser(
  actor: Actor,
  action: 'block' | 'change_role',
  target: UserTarget,
): boolean {
  if (actor == null) return false;
  const role = actorRole(actor);
  if (!can(actor, 'user', action)) return false;

  if (role === Role.SUPER_ADMIN) {
    // SUPER cannot act on themselves to avoid foot-gun.
    return actor.id !== target.id;
  }
  if (role === Role.ADMIN) {
    if (action === 'change_role') return false; // SUPER only
    // ADMIN cannot block another ADMIN or SUPER_ADMIN.
    return target.role !== Role.ADMIN && target.role !== Role.SUPER_ADMIN;
  }
  return false;
}
