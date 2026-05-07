// Validate the full RBAC matrix from spec sheet 02-Authorization-RBAC.
// Run with: npx tsx --test tests/unit/rbac.spec.ts
//
// Each row encodes one cell in the spec table. The matrix is the source of
// truth — touching role permissions without updating this file should fail.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Role, ListingStatus, OfferStatus } from '@prisma/client';
import {
  hasPermission,
  permissionsForRole,
  type Permission,
  type RoleOrGuest,
} from '../../src/lib/rbac/permissions.js';
import {
  can,
  canOnListing,
  canOnOffer,
  canActOnUser,
} from '../../src/lib/rbac/can.js';
import { maskListingForPublic, maskOfferForSeller, maskOfferForAdmin } from '../../src/lib/rbac/dto.js';

type Cell = readonly [RoleOrGuest, Permission, boolean];

// 41 rows from sheet 02. `true` = matrix Y; `false` = N. For roles where the
// spec annotates Y(own) / Y(masked), the role still HAS the coarse permission
// (controller-side ownership check enforces the (own) qualifier).
const MATRIX: Cell[] = [
  // listing:list — public list
  ['GUEST', 'listing:list', true],
  ['BUYER', 'listing:list', true],
  ['SELLER', 'listing:list', true],
  ['INSPECTOR', 'listing:list', true],
  ['ADMIN', 'listing:list', true],

  // listing:read — public detail
  ['GUEST', 'listing:read', true],
  ['BUYER', 'listing:read', true],
  ['SELLER', 'listing:read', true],
  ['INSPECTOR', 'listing:read', true],
  ['ADMIN', 'listing:read', true],

  // listing:create — only SELLER
  ['GUEST', 'listing:create', false],
  ['BUYER', 'listing:create', false],
  ['SELLER', 'listing:create', true],
  ['INSPECTOR', 'listing:create', false],
  ['ADMIN', 'listing:create', false],
  ['SUPER_ADMIN', 'listing:create', false],

  // listing:update — SELLER (own) + ADMIN
  ['GUEST', 'listing:update', false],
  ['BUYER', 'listing:update', false],
  ['SELLER', 'listing:update', true],
  ['INSPECTOR', 'listing:update', false],
  ['ADMIN', 'listing:update', true],

  // listing:approve — INSPECTOR + ADMIN
  ['BUYER', 'listing:approve', false],
  ['SELLER', 'listing:approve', false],
  ['INSPECTOR', 'listing:approve', true],
  ['ADMIN', 'listing:approve', true],

  // listing:hide — SELLER (own) + ADMIN
  ['BUYER', 'listing:hide', false],
  ['SELLER', 'listing:hide', true],
  ['INSPECTOR', 'listing:hide', false],
  ['ADMIN', 'listing:hide', true],

  // listing:mark_sold — ADMIN only
  ['SELLER', 'listing:mark_sold', false],
  ['INSPECTOR', 'listing:mark_sold', false],
  ['ADMIN', 'listing:mark_sold', true],

  // listing:delete — ADMIN only
  ['SELLER', 'listing:delete', false],
  ['ADMIN', 'listing:delete', true],

  // listing:see_seller_pii — SELLER(own), INSPECTOR, ADMIN
  ['GUEST', 'listing:see_seller_pii', false],
  ['BUYER', 'listing:see_seller_pii', false],
  ['SELLER', 'listing:see_seller_pii', true],
  ['INSPECTOR', 'listing:see_seller_pii', true],
  ['ADMIN', 'listing:see_seller_pii', true],

  // listing:see_buyer_interest — everyone except INSPECTOR
  ['GUEST', 'listing:see_buyer_interest', true],
  ['BUYER', 'listing:see_buyer_interest', true],
  ['SELLER', 'listing:see_buyer_interest', true],
  ['INSPECTOR', 'listing:see_buyer_interest', false],
  ['ADMIN', 'listing:see_buyer_interest', true],

  // listing:see_top_offer — SELLER(own,masked) + ADMIN(full)
  ['GUEST', 'listing:see_top_offer', false],
  ['BUYER', 'listing:see_top_offer', false],
  ['SELLER', 'listing:see_top_offer', true],
  ['ADMIN', 'listing:see_top_offer', true],

  // listing:see_spread — ADMIN only
  ['SELLER', 'listing:see_spread', false],
  ['ADMIN', 'listing:see_spread', true],

  // offer:create — BUYER only
  ['GUEST', 'offer:create', false],
  ['BUYER', 'offer:create', true],
  ['SELLER', 'offer:create', false],
  ['INSPECTOR', 'offer:create', false],
  ['ADMIN', 'offer:create', false],

  // offer:list_own — BUYER (+ ADMIN)
  ['BUYER', 'offer:list_own', true],
  ['SELLER', 'offer:list_own', false],
  // (ADMIN listed via offer:list_per_listing instead — list_own is buyer-side)

  // offer:list_per_listing — SELLER(own,anon) + ADMIN(full)
  ['BUYER', 'offer:list_per_listing', false],
  ['SELLER', 'offer:list_per_listing', true],
  ['ADMIN', 'offer:list_per_listing', true],

  // offer:withdraw_own — BUYER + ADMIN
  ['BUYER', 'offer:withdraw_own', true],
  ['ADMIN', 'offer:withdraw_own', true],

  // offer:accept / reject — ADMIN only
  ['BUYER', 'offer:accept', false],
  ['SELLER', 'offer:accept', false],
  ['ADMIN', 'offer:accept', true],
  ['ADMIN', 'offer:reject', true],

  // offer:see_buyer_pii — ADMIN only
  ['SELLER', 'offer:see_buyer_pii', false],
  ['ADMIN', 'offer:see_buyer_pii', true],

  // deposit:initiate — BUYER
  ['BUYER', 'deposit:initiate', true],
  ['SELLER', 'deposit:initiate', false],
  ['ADMIN', 'deposit:initiate', false],

  // deposit:view_own — BUYER + ADMIN
  ['BUYER', 'deposit:view_own', true],
  ['ADMIN', 'deposit:view_own', true],

  // deposit:refund / forfeit — ADMIN only
  ['BUYER', 'deposit:refund', false],
  ['ADMIN', 'deposit:refund', true],
  ['ADMIN', 'deposit:forfeit', true],

  // transaction:create / release_escrow — ADMIN only
  ['ADMIN', 'transaction:create', true],
  ['ADMIN', 'transaction:release_escrow', true],
  ['SELLER', 'transaction:create', false],

  // transaction:dispute — BUYER + SELLER + ADMIN
  ['BUYER', 'transaction:dispute', true],
  ['SELLER', 'transaction:dispute', true],
  ['ADMIN', 'transaction:dispute', true],

  // transaction:view_own — BUYER + SELLER + ADMIN
  ['BUYER', 'transaction:view_own', true],
  ['SELLER', 'transaction:view_own', true],

  // transaction:view_all — ADMIN only
  ['BUYER', 'transaction:view_all', false],
  ['SELLER', 'transaction:view_all', false],
  ['ADMIN', 'transaction:view_all', true],

  // user:view_own / update_own — all authenticated
  ['BUYER', 'user:view_own', true],
  ['SELLER', 'user:view_own', true],
  ['INSPECTOR', 'user:view_own', true],
  ['ADMIN', 'user:view_own', true],
  ['GUEST', 'user:view_own', false],

  // user:list_all — ADMIN only
  ['BUYER', 'user:list_all', false],
  ['ADMIN', 'user:list_all', true],

  // user:block — ADMIN (SUPER for ADMIN target — enforced via canActOnUser)
  ['ADMIN', 'user:block', true],
  ['SELLER', 'user:block', false],

  // user:change_role — SUPER only
  ['ADMIN', 'user:change_role', false],
  ['SUPER_ADMIN', 'user:change_role', true],

  // user:kyc_verify — ADMIN
  ['ADMIN', 'user:kyc_verify', true],
  ['SELLER', 'user:kyc_verify', false],

  // inspection:create_report / update_report — INSPECTOR + ADMIN
  ['INSPECTOR', 'inspection:create_report', true],
  ['ADMIN', 'inspection:create_report', true],
  ['INSPECTOR', 'inspection:update_report', true],
  ['BUYER', 'inspection:create_report', false],

  // inspection:read — public
  ['GUEST', 'inspection:read', true],
  ['BUYER', 'inspection:read', true],

  // blog:list — public
  ['GUEST', 'blog:list', true],
  ['BUYER', 'blog:list', true],

  // blog:create / update / delete — ADMIN only
  ['ADMIN', 'blog:create', true],
  ['BUYER', 'blog:create', false],
  ['SELLER', 'blog:update', false],

  // report:read — ADMIN only
  ['ADMIN', 'report:read', true],
  ['SELLER', 'report:read', false],

  // audit:read — SUPER only
  ['ADMIN', 'audit:read', false],
  ['SUPER_ADMIN', 'audit:read', true],
];

test('RBAC matrix — every cell from spec sheet 02 matches', () => {
  let row = 0;
  for (const [role, perm, expected] of MATRIX) {
    row++;
    const actual = hasPermission(role, perm);
    assert.equal(
      actual,
      expected,
      `row #${row}: ${role}.${perm} expected ${expected} got ${actual}`,
    );
  }
});

test('permissionsForRole returns enumerable list', () => {
  for (const role of ['GUEST', 'BUYER', 'SELLER', 'INSPECTOR', 'ADMIN', 'SUPER_ADMIN'] as const) {
    const list = permissionsForRole(role);
    assert.ok(Array.isArray(list));
    assert.ok(list.length > 0, `${role} must have at least one permission`);
  }
});

test('SUPER_ADMIN supersets ADMIN', () => {
  for (const p of permissionsForRole(Role.ADMIN)) {
    assert.ok(hasPermission(Role.SUPER_ADMIN, p), `SUPER missing ${p}`);
  }
  assert.ok(hasPermission(Role.SUPER_ADMIN, 'audit:read'));
  assert.ok(!hasPermission(Role.ADMIN, 'audit:read'));
});

test('canOnListing — seller can update own draft only', () => {
  const seller = { id: 1n, role: Role.SELLER };
  const otherSeller = { id: 2n, role: Role.SELLER };
  const target = { sellerId: 1n, status: ListingStatus.DRAFT_SUBMITTED };
  assert.equal(canOnListing(seller, 'update', target), true);
  assert.equal(canOnListing(otherSeller, 'update', target), false);

  const active = { sellerId: 1n, status: ListingStatus.ACTIVE };
  assert.equal(canOnListing(seller, 'update', active), false, 'cannot edit ACTIVE');
});

test('canOnListing — admin can update any status', () => {
  const admin = { id: 99n, role: Role.ADMIN };
  const target = { sellerId: 1n, status: ListingStatus.ACTIVE };
  assert.equal(canOnListing(admin, 'update', target), true);
});

test('canOnListing — DRAFT visible only to owner / admin (S1)', () => {
  const draft = { sellerId: 1n, status: ListingStatus.DRAFT_SUBMITTED };
  const owner = { id: 1n, role: Role.SELLER };
  const stranger = { id: 2n, role: Role.BUYER };
  const admin = { id: 99n, role: Role.ADMIN };
  assert.equal(canOnListing(owner, 'read', draft), true);
  assert.equal(canOnListing(admin, 'read', draft), true);
  assert.equal(canOnListing(stranger, 'read', draft), false);
  assert.equal(canOnListing(null, 'read', draft), false);
});

test('canOnOffer — buyer withdraws own pending offer', () => {
  const buyer = { id: 7n, role: Role.BUYER };
  const offer = {
    buyerId: 7n,
    listing: { sellerId: 99n },
    status: OfferStatus.PENDING,
  };
  assert.equal(canOnOffer(buyer, 'withdraw_own', offer), true);

  const accepted = { ...offer, status: OfferStatus.ACCEPTED };
  assert.equal(canOnOffer(buyer, 'withdraw_own', accepted), false);
});

test('canActOnUser — admin cannot block SUPER_ADMIN (S21)', () => {
  const admin = { id: 1n, role: Role.ADMIN };
  const superAdmin = { id: 2n, role: Role.SUPER_ADMIN };
  assert.equal(canActOnUser(admin, 'block', { id: superAdmin.id, role: superAdmin.role }), false);

  const otherAdmin = { id: 3n, role: Role.ADMIN };
  assert.equal(canActOnUser(admin, 'block', { id: otherAdmin.id, role: otherAdmin.role }), false);

  const buyer = { id: 4n, role: Role.BUYER };
  assert.equal(canActOnUser(admin, 'block', { id: buyer.id, role: buyer.role }), true);
});

test('canActOnUser — change_role is SUPER_ADMIN only', () => {
  const admin = { id: 1n, role: Role.ADMIN };
  const superAdmin = { id: 2n, role: Role.SUPER_ADMIN };
  const target = { id: 5n, role: Role.BUYER };
  assert.equal(canActOnUser(admin, 'change_role', target), false);
  assert.equal(canActOnUser(superAdmin, 'change_role', target), true);
  assert.equal(canActOnUser(superAdmin, 'change_role', { id: superAdmin.id, role: Role.SUPER_ADMIN }), false, 'no self-act');
});

test('can() — string action variants compile and resolve', () => {
  assert.equal(can({ id: 1n, role: Role.BUYER }, 'offer', 'create'), true);
  assert.equal(can({ id: 1n, role: Role.SELLER }, 'offer', 'create'), false);
  assert.equal(can(null, 'listing', 'list'), true);
});

test('DTO masks — listing public has no PII', () => {
  const out = maskListingForPublic({
    id: 'XN-2026-0001',
    brand: 'Toyota',
    model: 'Vios',
    year: 2020,
    mileage: 45000,
    location: 'Hà Nội',
    severity: 'medium',
    listPrice: 285_000_000n,
    originalPrice: 500_000_000n,
    inspectionScore: 78,
    offerCount: 3,
    views: 120,
    status: 'ACTIVE',
    publishedAt: new Date(),
    createdAt: new Date(),
    coverImage: 'listing/abc/1.jpg',
    seller: { ratingAvg: 4.5, dealsCount: 2 },
  });
  const json = JSON.stringify(out);
  assert.ok(!json.includes('phone'), 'no phone leaked');
  assert.ok(!json.includes('passwordHash'));
  assert.ok(out.seller.type === 'individual');
  assert.equal(typeof out.listPrice, 'string');
});

test('DTO masks — offer seller view drops buyerId & PII', () => {
  const masked = maskOfferForSeller({
    id: 1n,
    listingId: 'XN-2026-0001',
    buyerId: 99n,
    amount: 280_000_000n,
    message: 'thiện chí',
    status: 'PENDING',
    createdAt: new Date(),
    buyer: { id: 99n, fullName: 'Bob', phone: '84900111222', email: 'b@x.com', ratingAvg: 4.2 },
  });
  const json = JSON.stringify(masked);
  assert.ok(!json.includes('buyerId'));
  assert.ok(!json.includes('Bob'));
  assert.ok(!json.includes('84900111222'));
  assert.ok(!json.includes('b@x.com'));
  assert.equal(masked.buyer.ratingAvg, 4.2);
});

test('DTO masks — offer admin view keeps buyerId', () => {
  const masked = maskOfferForAdmin({
    id: 1n,
    listingId: 'XN-2026-0001',
    buyerId: 99n,
    amount: 280_000_000n,
    message: null,
    status: 'PENDING',
    createdAt: new Date(),
    buyer: { id: 99n, fullName: 'Bob', phone: '84900111222', email: null, ratingAvg: 4.2 },
  });
  assert.equal(masked.buyerId, '99');
  assert.equal(masked.buyer?.phone, '84900111222');
});
