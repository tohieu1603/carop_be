import { Router } from 'express';
import { Role } from '@prisma/client';
import { authRequired } from '../../http/middlewares/auth.js';
import { requirePermission, requireRole } from '../../http/middlewares/rbac.js';
import * as ctrl from './users.controller.js';

// /api/users — self-service profile + KYC submit.
export const usersRouter = Router();

usersRouter.get('/me', authRequired, ctrl.getMe);
usersRouter.patch('/me', authRequired, ctrl.patchMe);
usersRouter.post(
  '/me/kyc',
  authRequired,
  requireRole(Role.BUYER, Role.SELLER),
  ctrl.postKycSubmit,
);

// /api/admin/* — KYC review, block/unblock, list.
export const adminUsersRouter = Router();

adminUsersRouter.get(
  '/',
  authRequired,
  requirePermission('user', 'list_all'),
  ctrl.getListUsers,
);
adminUsersRouter.post(
  '/:id/block',
  authRequired,
  requirePermission('user', 'block'),
  ctrl.postBlockUser,
);
adminUsersRouter.post(
  '/:id/unblock',
  authRequired,
  requirePermission('user', 'block'),
  ctrl.postUnblockUser,
);

export const adminKycRouter = Router();

adminKycRouter.get(
  '/',
  authRequired,
  requirePermission('user', 'kyc_verify'),
  ctrl.getListKyc,
);
adminKycRouter.post(
  '/:id/decision',
  authRequired,
  requirePermission('user', 'kyc_verify'),
  ctrl.postKycDecision,
);
