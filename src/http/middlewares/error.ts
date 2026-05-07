import type { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../../lib/app-error.js';
import { logger } from '../../config/logger.js';
import { isProd } from '../../config/env.js';

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _next: NextFunction,
): void {
  const requestId = (req as Request & { id?: string }).id;

  if (err instanceof ZodError) {
    res.status(400).json({
      ok: false,
      error: {
        code: 'invalid_input',
        message: 'Validation failed',
        details: err.flatten(),
      },
    });
    return;
  }

  if (err instanceof AppError) {
    res.status(err.status).json({
      ok: false,
      error: { code: err.code, message: err.message, details: err.details },
    });
    return;
  }

  if (err instanceof SyntaxError && 'body' in (err as any)) {
    res.status(400).json({
      ok: false,
      error: { code: 'invalid_json', message: 'Invalid JSON body' },
    });
    return;
  }

  logger.error({ err, requestId }, 'unhandled_error');

  res.status(500).json({
    ok: false,
    error: {
      code: 'internal_error',
      message: 'Internal Server Error',
      ...(isProd ? {} : { details: (err as Error)?.message }),
    },
  });
}
