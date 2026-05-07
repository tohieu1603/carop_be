import { Router } from 'express';
import { authRequired } from '../../http/middlewares/auth.js';
import * as ctrl from './notifications.controller.js';
import { sseHandler } from './sse.js';

// /api/me/notifications
export const meNotificationsRouter = Router();
meNotificationsRouter.get('/', authRequired, ctrl.getList);
meNotificationsRouter.post('/read-all', authRequired, ctrl.postReadAll);
meNotificationsRouter.post('/:id/read', authRequired, ctrl.postRead);

// /api/sse/notifications
export const sseNotificationsRouter = Router();
sseNotificationsRouter.get('/notifications', authRequired, sseHandler);
