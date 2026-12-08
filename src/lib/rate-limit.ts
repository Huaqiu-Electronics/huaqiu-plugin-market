/**
 * In-process token-bucket rate limiting for the submission and identity routes.
 *
 * A single Next.js process serves the POC, so a Map is the honest scope: the
 * limit protects the database and the artifact fetcher from one client, not from
 * a botnet. A multi-instance deployment moves this behind the reverse proxy —
 * documented in `docs/architecture.md`.
 */
import { AppError } from './errors'

interface Bucket {
  tokens: number
  updatedAt: number
}

export interface RateLimiter {
  /** Spend one token for `key`, or throw `rate_limited`. */
  take(key: string): void
  /** Current tokens for a key, for tests and diagnostics. */
  remaining(key: string): number
  reset(): void
}

/**
 * @param perMinute - sustained request budget per key.
 * @param now - injectable clock.
 */
export function createRateLimiter(perMinute: number, now: () => number = Date.now): RateLimiter {
  const capacity = Math.max(1, perMinute)
  const buckets = new Map<string, Bucket>()

  const refill = (bucket: Bucket, at: number): void => {
    const elapsed = at - bucket.updatedAt
    if (elapsed <= 0) return
    bucket.tokens = Math.min(capacity, bucket.tokens + (elapsed * capacity) / 60_000)
    bucket.updatedAt = at
  }

  return {
    take(key: string): void {
      const at = now()
      const existing = buckets.get(key)
      const bucket = existing ?? { tokens: capacity, updatedAt: at }
      refill(bucket, at)
      if (bucket.tokens < 1) {
        buckets.set(key, bucket)
        throw new AppError('rate_limited', 'too many requests; retry shortly', { status: 429 })
      }
      bucket.tokens -= 1
      buckets.set(key, bucket)
      // Bound memory: a bucket that has been full for a whole minute is idle.
      if (buckets.size > 10_000) {
        for (const [candidate, value] of buckets) {
          if (value.tokens >= capacity && at - value.updatedAt > 60_000) buckets.delete(candidate)
        }
      }
    },
    remaining(key: string): number {
      const bucket = buckets.get(key)
      if (bucket === undefined) return capacity
      refill(bucket, now())
      return Math.floor(bucket.tokens)
    },
    reset(): void {
      buckets.clear()
    },
  }
}
