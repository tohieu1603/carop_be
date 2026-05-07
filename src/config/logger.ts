import { pino } from 'pino';
import { env, isProd } from './env.js';

const redactPaths = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.password_hash',
  '*.passwordHash',
  '*.otp',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.idempotency_key',
  '*.idempotencyKey',
  'req.body.password',
  'req.body.otp',
  'req.body.token',
];

export const logger = pino({
  level: env.LOG_LEVEL,
  base: { service: 'xengap-backend', env: env.NODE_ENV },
  redact: { paths: redactPaths, censor: '[REDACTED]' },
  ...(isProd
    ? {}
    : {
        transport: {
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'SYS:HH:MM:ss', singleLine: false },
        },
      }),
});
