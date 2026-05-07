import type { Request, Response, NextFunction } from 'express';
import type { AuthedRequest } from '../../http/middlewares/auth.js';
import { subscribe, type NotifyPayload } from '../../lib/outbox/redis-bus.js';
import { logger } from '../../config/logger.js';

const HEARTBEAT_MS = 25_000;

export function sseHandler(req: Request, res: Response, _next: NextFunction): void {
  const u = (req as AuthedRequest).user!;
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  // Initial comment so proxies open the stream immediately.
  res.write(`: connected\n\n`);

  const send = (payload: NotifyPayload): void => {
    try {
      res.write(`event: notification\n`);
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    } catch (err) {
      logger.warn({ err, userId: u.id.toString() }, 'sse_write_failed');
    }
  };

  const unsubscribe = subscribe(u.id, send);

  const heartbeat = setInterval(() => {
    try {
      res.write(`: ping\n\n`);
    } catch {
      // Will be cleaned up by 'close'.
    }
  }, HEARTBEAT_MS);

  const cleanup = (): void => {
    clearInterval(heartbeat);
    unsubscribe();
  };

  req.on('close', cleanup);
  req.on('error', cleanup);
  res.on('close', cleanup);
}
