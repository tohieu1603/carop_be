import { Router } from 'express';
import { Role } from '@prisma/client';
import { authRequired, requireRole } from '../../http/middlewares/auth.js';
import * as ctrl from './blog.controller.js';

// Public blog routes — list + detail by slug. CDN/Browser cache 5 min.
export const blogRouter = Router();
blogRouter.get('/', ctrl.getList);
blogRouter.get('/:slug', ctrl.getBySlug);

// Admin CRUD — only ADMIN/SUPER_ADMIN.
export const adminBlogRouter = Router();
adminBlogRouter.post(
  '/',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.postCreate,
);
adminBlogRouter.patch(
  '/:id',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.patchUpdate,
);
adminBlogRouter.delete(
  '/:id',
  authRequired,
  requireRole(Role.ADMIN, Role.SUPER_ADMIN),
  ctrl.deletePost,
);
