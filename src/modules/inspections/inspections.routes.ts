import { Router } from 'express';
import { Role } from '@prisma/client';
import { authRequired, requireRole } from '../../http/middlewares/auth.js';
import * as ctrl from './inspections.controller.js';

// /api/inspector/* — inspector + admin scoped operations
export const inspectorRouter = Router();

inspectorRouter.get(
  '/requests',
  authRequired,
  requireRole(Role.INSPECTOR, Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.getListPending,
);

inspectorRouter.post(
  '/requests/:id/claim',
  authRequired,
  requireRole(Role.INSPECTOR),
  ctrl.postClaim,
);

inspectorRouter.post(
  '/requests/:id/report',
  authRequired,
  requireRole(Role.INSPECTOR),
  ctrl.postSubmitReport,
);

// Mounted at /api/listings — exposes public inspection summary.
// Path /:id/inspection has 2 segments — does NOT collide with the listings
// router's GET /:id (1 segment). Express matches by path shape.
export const publicInspectionRouter = Router();

publicInspectionRouter.get('/:id/inspection', ctrl.getListingInspection);
