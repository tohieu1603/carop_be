import { Router } from 'express';
import { Role } from '@prisma/client';
import { authRequired, requireRole } from '../../http/middlewares/auth.js';
import * as ctrl from './transactions.controller.js';

// /api/transactions/:id (buyer / seller / admin views, plus mutating actions)
export const transactionsRouter = Router();
transactionsRouter.get('/:id', authRequired, ctrl.getOne);
transactionsRouter.post(
  '/:id/pay-balance',
  authRequired,
  requireRole(Role.BUYER),
  ctrl.postPayBalance,
);
transactionsRouter.post(
  '/:id/confirm-receipt',
  authRequired,
  requireRole(Role.BUYER),
  ctrl.postConfirmReceipt,
);
transactionsRouter.post(
  '/:id/dispute',
  authRequired,
  requireRole(Role.BUYER, Role.SELLER, Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.postDispute,
);

// /api/me/transactions — buyer/seller "my deals" view.
export const meTransactionsRouter = Router();
meTransactionsRouter.get('/', authRequired, ctrl.getMine);

// /api/admin/transactions — admin operating views + create.
export const adminTransactionsRouter = Router();
adminTransactionsRouter.get(
  '/',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.getAdminList,
);
adminTransactionsRouter.post(
  '/',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.postCreate,
);
// Admin trigger for the payout worker — phase 15 scheduler runs the same
// service path. Manual endpoint exists so ops/tests can drain a confirmed txn.
adminTransactionsRouter.post(
  '/:id/run-payout',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.postRunPayout,
);
