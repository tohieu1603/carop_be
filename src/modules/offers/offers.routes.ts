import { Router } from 'express';
import { Role } from '@prisma/client';
import { authRequired, requireRole } from '../../http/middlewares/auth.js';
import * as ctrl from './offers.controller.js';

// Mounted at /api/listings — share path prefix with listings router. Routes
// have 2+ segments (/:id/offers, /:id/offers/seller-view) so they don't
// collide with the listings router's GET /:id (1 segment).
export const listingOffersRouter = Router();

listingOffersRouter.post(
  '/:id/offers',
  authRequired,
  requireRole(Role.BUYER),
  ctrl.postCreate,
);
listingOffersRouter.get(
  '/:id/offers/seller-view',
  authRequired,
  requireRole(Role.SELLER, Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.getSellerView,
);

// /api/me/offers — buyer scoped
export const meOffersRouter = Router();
meOffersRouter.get(
  '/',
  authRequired,
  requireRole(Role.BUYER),
  ctrl.getMyOffers,
);

// /api/offers — buyer withdraw
export const offersRouter = Router();
offersRouter.post(
  '/:id/withdraw',
  authRequired,
  requireRole(Role.BUYER),
  ctrl.postWithdraw,
);

// /api/admin/listings/:id/offers (admin list) — distinct prefix
export const adminListingOffersRouter = Router();
adminListingOffersRouter.get(
  '/:id/offers',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.getAdminList,
);

// /api/admin/offers/:id/{accept,reject}
export const adminOffersRouter = Router();
adminOffersRouter.post(
  '/:id/accept',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.postAdminAccept,
);
adminOffersRouter.post(
  '/:id/reject',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.postAdminReject,
);
