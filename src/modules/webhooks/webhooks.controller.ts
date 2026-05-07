import type { Request, Response, NextFunction } from 'express';
import { AppError } from '../../lib/app-error.js';
import { providerByName } from '../../lib/payment/index.js';
import * as webhooks from './webhooks.service.js';

function ok(res: Response, status: number, data: unknown): void {
  res.status(status).json({ ok: true, data });
}

// Webhook handler — `req.body` is a Buffer because the route is mounted
// behind express.raw() (see http/server.ts).
export async function postPayment(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const providerName = (req.params.provider ?? '').toLowerCase();
    if (!providerName) throw AppError.notFound('unknown_payment_provider');
    const provider = providerByName(providerName);

    const raw = Buffer.isBuffer(req.body) ? (req.body as Buffer) : Buffer.from('');
    const sigHeader = req.header('x-signature');
    const sourceIp = (req.ip ?? '').toString();

    const out = await webhooks.dispatch(
      { providerName, rawBody: raw, signatureHeader: sigHeader, sourceIp },
      provider,
    );
    ok(res, 200, out);
  } catch (e) {
    next(e);
  }
}
