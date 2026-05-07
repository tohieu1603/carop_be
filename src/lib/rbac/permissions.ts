// RBAC permission matrix derived from spec sheet 02-Authorization-RBAC.
// Each Role gets an explicit allowlist. GUEST is unauthenticated traffic and
// is enumerated here so middleware/UI can use the same matrix for everyone.
//
// Convention: `${resource}:${action}`. Ownership/scope (e.g. seller editing
// own draft) is enforced separately in `canOnTarget` — possessing the
// permission means the role *can* attempt the action; the target check
// decides whether *this* instance is allowed.

import { Role } from '@prisma/client';

export type Resource =
  | 'listing'
  | 'offer'
  | 'deposit'
  | 'transaction'
  | 'user'
  | 'inspection'
  | 'blog'
  | 'report'
  | 'audit';

export type ListingAction =
  | 'list'
  | 'read'
  | 'create'
  | 'update'
  | 'approve'
  | 'hide'
  | 'mark_sold'
  | 'delete'
  | 'see_seller_pii'
  | 'see_buyer_interest'
  | 'see_top_offer'
  | 'see_spread';

export type OfferAction =
  | 'create'
  | 'list_own'
  | 'list_per_listing'
  | 'withdraw_own'
  | 'accept'
  | 'reject'
  | 'see_buyer_pii';

export type DepositAction = 'initiate' | 'view_own' | 'refund' | 'forfeit';
export type TransactionAction = 'create' | 'release_escrow' | 'dispute' | 'view_own' | 'view_all';
export type UserAction = 'view_own' | 'update_own' | 'list_all' | 'block' | 'change_role' | 'kyc_verify';
export type InspectionAction = 'create_report' | 'update_report' | 'read' | 'claim';
export type BlogAction = 'list' | 'create' | 'update' | 'delete';
export type ReportAction = 'read';
export type AuditAction = 'read';

export type WildcardPermission = '*' | `${Resource}:*`;

export type Permission =
  | `listing:${ListingAction}`
  | `offer:${OfferAction}`
  | `deposit:${DepositAction}`
  | `transaction:${TransactionAction}`
  | `user:${UserAction}`
  | `inspection:${InspectionAction}`
  | `blog:${BlogAction}`
  | `report:${ReportAction}`
  | `audit:${AuditAction}`
  | WildcardPermission;

// Pseudo-role: GUEST = unauthenticated. Not in DB enum.
export type RoleOrGuest = Role | 'GUEST';

// Common public reads available to every visitor (logged-in or not).
// `listing:see_buyer_interest` is NOT here because INSPECTOR is denied it
// by spec sheet 02; we add it explicitly to GUEST/BUYER/SELLER/ADMIN.
const GUEST_PERMS: readonly Permission[] = [
  'listing:list',
  'listing:read',
  'listing:see_buyer_interest',
  'inspection:read',
  'blog:list',
];

const BUYER_PERMS: readonly Permission[] = [
  ...GUEST_PERMS,
  'offer:create',
  'offer:list_own',
  'offer:withdraw_own',
  'deposit:initiate',
  'deposit:view_own',
  'transaction:dispute',
  'transaction:view_own',
  'user:view_own',
  'user:update_own',
];

const SELLER_PERMS: readonly Permission[] = [
  ...GUEST_PERMS,
  'listing:create',
  'listing:update', // own + draft only — enforced by canOnTarget
  'listing:hide',
  'listing:see_seller_pii', // own listing
  'listing:see_top_offer', // own, masked
  'offer:list_per_listing', // own listing, anonymised
  'transaction:dispute',
  'transaction:view_own',
  'user:view_own',
  'user:update_own',
];

// INSPECTOR specifically does NOT inherit `listing:see_buyer_interest`
// (sheet 02 row "see buyer interest count" explicitly N for INSPECTOR).
const INSPECTOR_PERMS: readonly Permission[] = [
  'listing:list',
  'listing:read',
  'inspection:read',
  'blog:list',
  'listing:approve',
  'listing:see_seller_pii',
  'inspection:claim',
  'inspection:create_report',
  'inspection:update_report',
  'user:view_own',
  'user:update_own',
];

const ADMIN_PERMS: readonly Permission[] = [
  // Listings — full (wildcard marker for FE/spec; concrete perms still listed
  // because hasPermission() does exact-match lookups against this array).
  'listing:*',
  'listing:list',
  'listing:read',
  'listing:update',
  'listing:approve',
  'listing:hide',
  'listing:mark_sold',
  'listing:delete',
  'listing:see_seller_pii',
  'listing:see_buyer_interest',
  'listing:see_top_offer',
  'listing:see_spread',
  // Offers — full
  'offer:list_per_listing',
  'offer:withdraw_own',
  'offer:accept',
  'offer:reject',
  'offer:see_buyer_pii',
  // Deposits — full
  'deposit:view_own',
  'deposit:refund',
  'deposit:forfeit',
  // Transactions — full
  'transaction:create',
  'transaction:release_escrow',
  'transaction:dispute',
  'transaction:view_own',
  'transaction:view_all',
  // Users — full except change_role (SUPER only)
  'user:view_own',
  'user:update_own',
  'user:list_all',
  'user:block',
  'user:kyc_verify',
  // Inspections
  'inspection:read',
  'inspection:create_report',
  'inspection:update_report',
  // Blog
  'blog:list',
  'blog:create',
  'blog:update',
  'blog:delete',
  // Reports
  'report:read',
];

const SUPER_ADMIN_PERMS: readonly Permission[] = [
  '*',
  ...ADMIN_PERMS,
  'user:change_role',
  'audit:read',
];

export const ROLE_PERMISSIONS: Record<RoleOrGuest, readonly Permission[]> = {
  GUEST: GUEST_PERMS,
  BUYER: BUYER_PERMS,
  SELLER: SELLER_PERMS,
  INSPECTOR: INSPECTOR_PERMS,
  ADMIN: ADMIN_PERMS,
  SUPER_ADMIN: SUPER_ADMIN_PERMS,
};

export function permissionsForRole(role: RoleOrGuest): readonly Permission[] {
  return ROLE_PERMISSIONS[role] ?? [];
}

export function hasPermission(role: RoleOrGuest, perm: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.includes(perm) ?? false;
}
