import { Router } from 'express';
import { Role } from '@prisma/client';
import { authRequired, requireRole } from '../../http/middlewares/auth.js';
import * as ctrl from './disputes.controller.js';

export const adminDisputesRouter = Router();
adminDisputesRouter.get(
  '/',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.getListDisputes,
);
adminDisputesRouter.post(
  '/:id/resolve',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.postResolve,
);
