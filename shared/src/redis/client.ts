import { Redis } from 'ioredis';

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

export const redis = new Redis(redisUrl, {
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
});

redis.on('connect', () => {
  console.log('Redis connected successfully');
});

redis.on('error', (err: any) => {
  console.error('Redis connection error:', err);
});

/**
 * Acquires a simple distributed lock using Redis (SET NX PX)
 * @param key The lock key name
 * @param ttlMs Time-to-live in milliseconds
 * @returns Lock value if acquired, null otherwise
 */
export async function acquireLock(key: string, ttlMs: number): Promise<string | null> {
  const token = Math.random().toString(36).substring(2);
  const result = await redis.set(key, token, 'PX', ttlMs, 'NX');
  return result === 'OK' ? token : null;
}

/**
 * Releases a simple distributed lock if the token matches
 * @param key The lock key name
 * @param token The lock value token that was acquired
 * @returns true if released, false if lock was not held by token
 */
export async function releaseLock(key: string, token: string): Promise<boolean> {
  const luaScript = `
    if redis.call("get",KEYS[1]) == ARGV[1] then
      return redis.call("del",KEYS[1])
    else
      return 0
    end
  `;
  const result = await redis.eval(luaScript, 1, key, token);
  return result === 1;
}
