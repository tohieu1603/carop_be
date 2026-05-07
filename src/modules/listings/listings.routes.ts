import { Router } from 'express';
import { authRequired, authOptional, requireRole } from '../../http/middlewares/auth.js';
import { Role } from '@prisma/client';
import * as ctrl from './listings.controller.js';

// Public listing routes (browse + detail). Detail uses authOptional so owner
// scoped fields (minPrice, version, full VIN) can be returned to seller/admin.
export const listingsRouter = Router();

listingsRouter.get('/', authOptional, ctrl.getBrowse);
listingsRouter.get('/:id', authOptional, ctrl.getDetail);

listingsRouter.post(
  '/',
  authRequired,
  requireRole(Role.SELLER, Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.postCreate,
);
listingsRouter.patch(
  '/:id',
  authRequired,
  requireRole(Role.SELLER, Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.patchUpdate,
);
listingsRouter.post(
  '/:id/hide',
  authRequired,
  requireRole(Role.SELLER, Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.postHide,
);
listingsRouter.post(
  '/:id/unhide',
  authRequired,
  requireRole(Role.SELLER, Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.postUnhide,
);

// Seller "my listings" — includes drafts/hidden not visible in public browse.
export const meListingsRouter = Router();
meListingsRouter.get(
  '/',
  authRequired,
  requireRole(Role.SELLER, Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.getMine,
);

// Admin-scoped listing actions.
export const adminListingsRouter = Router();
adminListingsRouter.post(
  '/:id/approve',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN, Role.INSPECTOR),
  ctrl.postApprove,
);
adminListingsRouter.post(
  '/:id/sold',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.postMarkSold,
);
