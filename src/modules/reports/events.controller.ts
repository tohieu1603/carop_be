import type { Request, Response, NextFunction } from 'express';
import type { AuthedRequest } from '../../http/middlewares/auth.js';
import { IngestEventBody } from './reports.dto.js';
import * as svc from './reports.service.js';

// Public ingestion endpoint. Auth optional — when a logged-in user fires the
// event we attribute it to them. Unknown event types are dropped silently
// inside the service so clients cannot probe the internal taxonomy.
export async function postEvent(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = IngestEventBody.parse(req.body);
    const u = (req as AuthedRequest).user;

    await svc.ingestEvent({
      type: input.type,
      refType: input.refType ?? null,
      refId: input.refId ?? null,
      meta: input.meta,
      userId: u ? u.id : null,
    });

    res.status(202).json({ ok: true });
  } catch (e) {
    next(e);
  }
}
