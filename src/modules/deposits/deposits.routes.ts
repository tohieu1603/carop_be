import { Router } from 'express';
import { Role } from '@prisma/client';
import { authRequired, requireRole } from '../../http/middlewares/auth.js';
import * as ctrl from './deposits.controller.js';

// Mounted under /api/listings — colocates listing-scoped deposit initiation.
export const listingDepositRouter = Router();
listingDepositRouter.post(
  '/:id/deposit',
  authRequired,
  requireRole(Role.BUYER),
  ctrl.postInitiate,
);

// Buyer self-service deposit lookup.
export const meDepositsRouter = Router();
meDepositsRouter.get('/', authRequired, requireRole(Role.BUYER, Role.ADMIN, Role.SUPER_ADMIN), ctrl.getMineList);
meDepositsRouter.get('/:id', authRequired, requireRole(Role.BUYER, Role.ADMIN, Role.SUPER_ADMIN), ctrl.getMine);

// Admin refund + forfeit-job endpoints.
export const adminDepositsRouter = Router();
adminDepositsRouter.get(
  '/',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.getAdminList,
);
adminDepositsRouter.post(
  '/jobs/forfeit-overdue',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.postRunForfeit,
);
adminDepositsRouter.post(
  '/:id/refund',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.postRefund,
);
