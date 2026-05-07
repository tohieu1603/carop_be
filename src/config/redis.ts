import Redis from 'ioredis';
import { env } from './env.js';
import { logger } from './logger.js';

const globalForRedis = globalThis as unknown as { __redis?: Redis };

export const redis =
  globalForRedis.__redis ??
  new Redis(env.REDIS_URL, {
    lazyConnect: false,
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
  });

redis.on('error', (err) => {
  logger.error({ err }, 'redis_error');
});

if (env.NODE_ENV !== 'production') globalForRedis.__redis = redis;

export async function pingRedis(): Promise<boolean> {
  try {
    const r = await redis.ping();
    return r === 'PONG';
  } catch {
    return false;
  }
}

export async function disconnectRedis(): Promise<void> {
  try {
    await redis.quit();
  } catch {
    redis.disconnect();
  }
}
