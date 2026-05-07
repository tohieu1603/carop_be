import { Router } from 'express';
import { Role } from '@prisma/client';
import { authOptional, authRequired, requireRole } from '../../http/middlewares/auth.js';
import { ipKey, makeRateLimiter } from '../../lib/rate-limit.js';
import * as reports from './reports.controller.js';
import * as events from './events.controller.js';

const ADMIN_ROLES = [Role.ADMIN, Role.SUPER_ADMIN] as const;

// Admin reports — /api/admin/stats/* + /api/admin/listings is wired by the
// listings module. Mount this router under /api/admin/stats.
export const adminStatsRouter = Router();
adminStatsRouter.get(
  '/summary',
  authRequired,
  requireRole(...ADMIN_ROLES),
  reports.getSummary,
);
adminStatsRouter.get(
  '/funnel',
  authRequired,
  requireRole(...ADMIN_ROLES),
  reports.getFunnel,
);

// Admin listings table with top_offer + spread (LATERAL join). Lives at
// /api/admin/listings — distinct from the seller-facing /api/admin/listings/:id
// approve/sold actions in the listings module. Mount this BEFORE that router
// so the GET / route here is hit before /:id-style handlers.
export const adminReportsListingsRouter = Router();
adminReportsListingsRouter.get(
  '/',
  authRequired,
  requireRole(...ADMIN_ROLES),
  reports.getAdminListings,
);

// Public analytics ingestion. authOptional so logged-in users get their
// userId attached, while anonymous traffic is still accepted.
export const eventsRouter = Router();
const limitEvents = makeRateLimiter({
  keyPrefix: 'events',
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: ipKey,
});
eventsRouter.post('/', limitEvents, authOptional, events.postEvent);
