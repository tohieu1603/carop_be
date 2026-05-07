import { Router } from 'express';
import * as ctrl from './webhooks.controller.js';

// Public webhook endpoint — no auth middleware. The HMAC signature + IP
// allowlist enforced inside the handler are the security boundary. Body is
// raw Buffer (mounted via express.raw in server.ts) so the signature check
// runs against the bytes the gateway signed.
export const webhooksRouter = Router();

webhooksRouter.post('/payment/:provider', ctrl.postPayment);
