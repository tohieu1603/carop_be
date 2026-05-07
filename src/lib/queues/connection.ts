import IORedis, { type RedisOptions } from 'ioredis';
import { env } from '../../config/env.js';

// BullMQ requires `maxRetriesPerRequest: null` for blocking commands, which
// conflicts with the default app-wide redis client (3 retries). Keep a
// dedicated connection for queues.
const globalForBull = globalThis as unknown as { __bullRedis?: IORedis };

const opts: RedisOptions = {
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
  lazyConnect: false,
};

export const bullConnection: IORedis =
  globalForBull.__bullRedis ?? new IORedis(env.REDIS_URL, opts);

if (env.NODE_ENV !== 'production') globalForBull.__bullRedis = bullConnection;
