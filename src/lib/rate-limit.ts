import rateLimit, { type Options } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { redis } from '../config/redis.js';
import type { Request, RequestHandler } from 'express';

type Factory = {
  windowMs: number;
  max: number;
  keyPrefix: string;
  keyGenerator?: (req: Request) => string;
};

export function makeRateLimiter(opts: Factory): RequestHandler {
  const partial: Partial<Options> = {
    windowMs: opts.windowMs,
    max: opts.max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store: new RedisStore({
      sendCommand: (...args: string[]) => redis.call(...(args as [string, ...string[]])) as Promise<string>,
      prefix: `rl:${opts.keyPrefix}:`,
    }),
    handler: (_req, res) => {
      res.status(429).json({
        ok: false,
        error: { code: 'too_many_requests', message: 'Too many requests, try again later.' },
      });
    },
  };
  if (opts.keyGenerator) partial.keyGenerator = opts.keyGenerator;
  return rateLimit(partial as Options);
}

export const ipKey = (req: Request): string => req.ip ?? 'unknown';

export const phoneKey = (req: Request): string => {
  const body = (req.body ?? {}) as { phone?: unknown };
  const p = typeof body.phone === 'string' ? body.phone : 'no-phone';
  return `phone:${p}`;
};

// Pre-built limiters per spec.
export const limitRegister = makeRateLimiter({
  keyPrefix: 'register',
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyGenerator: ipKey,
});

export const limitVerifyOtp = makeRateLimiter({
  keyPrefix: 'verify-otp',
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: ipKey,
});

export const limitLogin = makeRateLimiter({
  keyPrefix: 'login',
  windowMs: 60 * 1000,
  max: 10,
  keyGenerator: ipKey,
});

export const limitForgot = makeRateLimiter({
  keyPrefix: 'forgot',
  windowMs: 60 * 60 * 1000,
  max: 3,
  keyGenerator: phoneKey,
});

export const limitReset = makeRateLimiter({
  keyPrefix: 'reset',
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: ipKey,
});
