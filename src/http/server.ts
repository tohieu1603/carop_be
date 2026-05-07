import express, { type Express } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import pinoHttp from 'pino-http';
import { logger } from '../config/logger.js';
import { corsOrigins } from '../config/env.js';
import { requestId } from './middlewares/request-id.js';
import { notFound } from './middlewares/not-found.js';
import { errorHandler } from './middlewares/error.js';
import { healthRouter } from './routes/health.js';
import { authRouter } from '../modules/auth/auth.routes.js';
import {
  usersRouter,
  adminUsersRouter,
  adminKycRouter,
} from '../modules/users/users.routes.js';
import { uploadRouter } from '../modules/upload/upload.routes.js';
import {
  listingsRouter,
  adminListingsRouter,
  meListingsRouter,
} from '../modules/listings/listings.routes.js';
import {
  listingOffersRouter,
  meOffersRouter,
  offersRouter,
  adminListingOffersRouter,
  adminOffersRouter,
} from '../modules/offers/offers.routes.js';
import {
  inspectorRouter,
  publicInspectionRouter,
} from '../modules/inspections/inspections.routes.js';
import {
  listingDepositRouter,
  meDepositsRouter,
  adminDepositsRouter,
} from '../modules/deposits/deposits.routes.js';
import {
  transactionsRouter,
  meTransactionsRouter,
  adminTransactionsRouter,
} from '../modules/transactions/transactions.routes.js';
import { adminDisputesRouter } from '../modules/disputes/disputes.routes.js';
import { webhooksRouter } from '../modules/webhooks/webhooks.routes.js';
import {
  meNotificationsRouter,
  sseNotificationsRouter,
} from '../modules/notifications/notifications.routes.js';
import { blogRouter, adminBlogRouter } from '../modules/blog/blog.routes.js';
import {
  adminStatsRouter,
  adminReportsListingsRouter,
  eventsRouter,
} from '../modules/reports/reports.routes.js';
import { metricsRouter, adminJobsRouter } from '../jobs/metrics.js';

export function createServer(): Express {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(requestId);

  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as { id?: string }).id ?? 'unknown',
      customLogLevel: (_req, res, err) => {
        if (err || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        return 'info';
      },
    }),
  );

  app.use(helmet());
  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin) return cb(null, true);
        if (corsOrigins.includes(origin) || corsOrigins.includes('*')) return cb(null, true);
        cb(new Error(`CORS origin not allowed: ${origin}`));
      },
      credentials: true,
    }),
  );
  app.use(compression());
  app.use(cookieParser());

  // Webhook routes need the raw bytes for HMAC verification — mount BEFORE
  // express.json so the JSON parser doesn't consume the body. Once raw
  // middleware sets req.body to a Buffer, express.json sees `_body=true` and
  // skips parsing for downstream routes.
  app.use('/api/webhooks', express.raw({ type: '*/*', limit: '1mb' }));

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  app.use('/', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/admin/users', adminUsersRouter);
  app.use('/api/admin/kyc', adminKycRouter);
  app.use('/api/upload', uploadRouter);
  app.use('/api/listings', publicInspectionRouter);
  app.use('/api/listings', listingDepositRouter);
  app.use('/api/listings', listingOffersRouter);
  app.use('/api/listings', listingsRouter);
  app.use('/api/admin/listings', adminReportsListingsRouter);
  app.use('/api/admin/listings', adminListingOffersRouter);
  app.use('/api/admin/listings', adminListingsRouter);
  app.use('/api/me/listings', meListingsRouter);
  app.use('/api/me/offers', meOffersRouter);
  app.use('/api/offers', offersRouter);
  app.use('/api/admin/offers', adminOffersRouter);
  app.use('/api/admin/stats', adminStatsRouter);
  app.use('/api/events', eventsRouter);
  app.use('/api/admin/deposits', adminDepositsRouter);
  app.use('/api/admin/transactions', adminTransactionsRouter);
  app.use('/api/admin/disputes', adminDisputesRouter);
  app.use('/api/me/deposits', meDepositsRouter);
  app.use('/api/me/transactions', meTransactionsRouter);
  app.use('/api/transactions', transactionsRouter);
  app.use('/api/inspector', inspectorRouter);
  app.use('/api/me/notifications', meNotificationsRouter);
  app.use('/api/sse', sseNotificationsRouter);
  app.use('/api/blog', blogRouter);
  app.use('/api/admin/blog', adminBlogRouter);
  app.use('/api/webhooks', webhooksRouter);
  app.use('/metrics', metricsRouter);
  app.use('/api/admin/jobs', adminJobsRouter);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
