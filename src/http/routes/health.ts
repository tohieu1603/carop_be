import { Router, type Request, type Response } from 'express';
import { pingDatabase } from '../../config/prisma.js';
import { pingRedis } from '../../config/redis.js';

export const healthRouter = Router();

healthRouter.get('/healthz', (_req: Request, res: Response) => {
  res.status(200).json({ ok: true, data: { status: 'ok' } });
});

healthRouter.get('/readyz', async (_req: Request, res: Response) => {
  const [db, cache] = await Promise.all([pingDatabase(), pingRedis()]);
  const ready = db && cache;
  res.status(ready ? 200 : 503).json({
    ok: ready,
    data: { db, redis: cache },
  });
});
