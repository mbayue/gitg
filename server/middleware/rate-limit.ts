import { ApiProblemError } from '@server/lib/http/problem';

export interface RateLimitBucket {
  readonly count: number;
  readonly resetAt: number;
}

export interface RateLimitStore {
  consume(key: string, now: number, windowMs: number): RateLimitBucket;
  reset(): void;
}

const MAX_BUCKETS = 10_000;

/**
 * Fixed-window counter store. One instance is created per application factory,
 * so tests and independent `createApp` calls never share quota.
 */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, RateLimitBucket>();

  consume(key: string, now: number, windowMs: number): RateLimitBucket {
    const existing = this.buckets.get(key);

    if (!existing || now >= existing.resetAt) {
      if (this.buckets.size >= MAX_BUCKETS) this.sweep(now);

      const bucket: RateLimitBucket = { count: 1, resetAt: now + windowMs };
      this.buckets.set(key, bucket);
      return bucket;
    }

    const bucket: RateLimitBucket = { count: existing.count + 1, resetAt: existing.resetAt };
    this.buckets.set(key, bucket);
    return bucket;
  }

  reset(): void {
    this.buckets.clear();
  }

  private sweep(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (now >= bucket.resetAt) this.buckets.delete(key);
    }

    // Bound hostile key growth even when every bucket is still live.
    const target = Math.floor(MAX_BUCKETS / 2);
    for (const key of this.buckets.keys()) {
      if (this.buckets.size <= target) break;
      this.buckets.delete(key);
    }
  }
}

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly resetAt: number;
  readonly secondsToReset: number;
  readonly retryAfterSeconds: number;
}

export interface RateLimiterOptions {
  readonly max: number;
  readonly windowMs: number;
  readonly now?: () => number;
  readonly store?: RateLimitStore;
}

export interface RateLimiter {
  check(key: string): RateLimitResult;
  reset(): void;
}

export interface RateLimitServer {
  requestIP(request: Request): { readonly address: string } | null;
}

/**
 * Prefer the real socket address. Forwarded headers are only consulted for
 * offline `app.handle` tests and deployments where a trusted reverse proxy
 * overwrites them.
 */
export function rateLimitKey(request: Request, server?: RateLimitServer | null): string {
  const socketAddress = server?.requestIP(request)?.address;
  if (socketAddress) return socketAddress;

  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (forwarded) return forwarded;

  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;

  return request.headers.get('cf-connecting-ip')?.trim() || 'unknown';
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const store = options.store ?? new MemoryRateLimitStore();
  const now = options.now ?? Date.now;

  return {
    check(key: string): RateLimitResult {
      const at = now();
      const bucket = store.consume(key, at, options.windowMs);
      const remaining = Math.max(0, options.max - bucket.count);
      const secondsToReset = Math.max(0, Math.ceil((bucket.resetAt - at) / 1000));

      return {
        allowed: bucket.count <= options.max,
        limit: options.max,
        remaining,
        resetAt: bucket.resetAt,
        secondsToReset,
        retryAfterSeconds: bucket.count > options.max ? Math.max(1, secondsToReset) : 0,
      };
    },
    reset(): void {
      store.reset();
    },
  };
}

export interface RateLimitHookContext {
  readonly request: Request;
  readonly server?: RateLimitServer | null;
  readonly set: {
    readonly headers: Record<string, string | number | undefined>;
  };
}

/**
 * Elysia `onRequest` hook. Runs before routing/CORS so preflights are skipped
 * explicitly, and throws `ApiProblemError` so the global error handler emits a
 * consistent RFC 9457 429 response.
 */
export function rateLimitHook(limiter: RateLimiter) {
  return ({ request, server, set }: RateLimitHookContext): void => {
    if (request.method === 'OPTIONS') return;

    const result = limiter.check(rateLimitKey(request, server));

    set.headers['ratelimit-limit'] = result.limit;
    set.headers['ratelimit-remaining'] = result.remaining;
    set.headers['ratelimit-reset'] = result.secondsToReset;

    if (!result.allowed) {
      throw new ApiProblemError(
        429,
        'Too many requests. Retry after the rate-limit window resets.',
        {
          headers: {
            'retry-after': String(result.retryAfterSeconds),
            'ratelimit-limit': String(result.limit),
            'ratelimit-remaining': String(result.remaining),
            'ratelimit-reset': String(result.secondsToReset),
          },
        },
      );
    }
  };
}
