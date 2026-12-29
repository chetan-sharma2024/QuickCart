export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
}

export interface RateLimiter {
  consume(key: string, limit: number, windowSeconds: number, now?: Date): RateLimitResult;
  reset(key?: string): void;
}

export function createInMemorySlidingWindowRateLimiter(): RateLimiter {
  const buckets = new Map<string, number[]>();

  return {
    consume(key, limit, windowSeconds, now = new Date()): RateLimitResult {
      const nowMs = now.getTime();
      const windowMs = windowSeconds * 1000;
      const cutoff = nowMs - windowMs;
      const existing = buckets.get(key) ?? [];
      const active = existing.filter((timestamp) => timestamp > cutoff);

      if (active.length >= limit) {
        buckets.set(key, active);
        const oldest = active[0] ?? nowMs;
        const retryAfterMs = Math.max(1000, oldest + windowMs - nowMs);
        return {
          allowed: false,
          retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
          remaining: 0,
        };
      }

      active.push(nowMs);
      buckets.set(key, active);
      return {
        allowed: true,
        retryAfterSeconds: 0,
        remaining: Math.max(0, limit - active.length),
      };
    },
    reset(key?: string): void {
      if (key) {
        buckets.delete(key);
        return;
      }
      buckets.clear();
    },
  };
}
