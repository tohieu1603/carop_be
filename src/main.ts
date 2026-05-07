import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { createServer } from './http/server.js';
import { disconnectPrisma } from './config/prisma.js';
import { disconnectRedis } from './config/redis.js';
import { startOutboxWorker, stopOutboxWorker } from './lib/outbox/worker.js';
import { bootWorkers, shutdownWorkers } from './jobs/index.js';

async function main(): Promise<void> {
  const app = createServer();

  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, 'server_started');
  });

  // Outbox publisher loop — runs in-process by default. Set OUTBOX_DISABLED=true
  // to skip (when running a separate worker process). OUTBOX_TICK_MS overrides
  // the idle interval for tests.
  const tickRaw = process.env.OUTBOX_TICK_MS;
  const tickMs = tickRaw && /^\d+$/.test(tickRaw) ? parseInt(tickRaw, 10) : 2000;
  if (process.env.OUTBOX_DISABLED !== 'true') {
    startOutboxWorker(tickMs);
  }

  // BullMQ workers (deposit-forfeit, payout, repricing, MV refresh, …) boot
  // in-process when WORKER_ENABLED=true (dev-friendly: app + workers in one
  // process). In production prefer `npm run worker` as a separate process.
  const workersEnabled = process.env.WORKER_ENABLED === 'true';
  if (workersEnabled) {
    try {
      await bootWorkers();
    } catch (err) {
      logger.error({ err }, 'inproc_workers_boot_failed');
    }
  }

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'shutdown_initiated');
    server.close(() => {
      logger.info('http_server_closed');
    });
    try {
      await stopOutboxWorker();
      if (workersEnabled) await shutdownWorkers();
      await Promise.all([disconnectPrisma(), disconnectRedis()]);
    } catch (err) {
      logger.error({ err }, 'shutdown_error');
    }
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    logger.error({ reason }, 'unhandled_rejection');
  });
  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'uncaught_exception');
    process.exit(1);
  });
}

void main();
