import { ApiProblemError } from '@server/lib/http/problem';

export interface RateLimitBucket {
  readonly count: number;
  readonly resetAt: number;
  /**
   * Marks a bucket handed out by the bounded overflow policy. The store never
   * counts these against a real client key, and the limiter always denies them.
   */
  readonly overflow?: boolean;
}

export interface RateLimitStore {
  consume(key: string, now: number, windowMs: number): RateLimitBucket;
  reset(): void;
}

const DEFAULT_MAX_BUCKETS = 10_000;

export interface MemoryRateLimitStoreOptions {
  /** Maximum number of tracked client keys before the overflow policy kicks in. */
  readonly maxBuckets?: number;
}

/**
 * Fixed-window counter store. One instance is created per application factory,
 * so tests and independent `createApp` calls never share quota.
 *
 * When the map is full it first evicts expired buckets. If every bucket is
 * still live, an unseen key is routed to a shared overflow bucket and denied;
 * active buckets are never deleted, because deleting them would reset a live
 * client's quota back to one.
 */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, RateLimitBucket>();
  private readonly maxBuckets: number;
  private overflow: RateLimitBucket | undefined;

  constructor(options: MemoryRateLimitStoreOptions = {}) {
    this.maxBuckets = options.maxBuckets ?? DEFAULT_MAX_BUCKETS;
  }

  consume(key: string, now: number, windowMs: number): RateLimitBucket {
    const existing = this.buckets.get(key);

    if (existing && now < existing.resetAt) {
      const bucket: RateLimitBucket = { count: existing.count + 1, resetAt: existing.resetAt };
      this.buckets.set(key, bucket);
      return bucket;
    }

    // A new or expired window for this key. Only the arrival of an unseen key
    // can grow the map, so that is the only case that needs bounding.
    if (!existing && this.buckets.size >= this.maxBuckets) {
      this.sweepExpired(now);

      if (this.buckets.size >= this.maxBuckets) {
        return this.consumeOverflow(now, windowMs);
      }
    }

    const bucket: RateLimitBucket = { count: 1, resetAt: now + windowMs };
    this.buckets.set(key, bucket);
    return bucket;
  }

  reset(): void {
    this.buckets.clear();
    this.overflow = undefined;
  }

  private consumeOverflow(now: number, windowMs: number): RateLimitBucket {
    if (!this.overflow || now >= this.overflow.resetAt) {
      this.overflow = { count: 1, resetAt: now + windowMs, overflow: true };
    } else {
      this.overflow = {
        count: this.overflow.count + 1,
        resetAt: this.overflow.resetAt,
        overflow: true,
      };
    }

    return this.overflow;
  }

  private sweepExpired(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (now >= bucket.resetAt) this.buckets.delete(key);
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
  /**
   * Trust `cf-connecting-ip`, `x-real-ip`, and `x-forwarded-for`. Defaults to
   * `false`: only enable behind a sanitized reverse proxy that strips or
   * overwrites untrusted client headers (lock origin to Cloudflare when using
   * Cloudflare; strip `CF-Connecting-IP` and overwrite `X-Real-IP` on
   * non-Cloudflare edge proxies).
   */
  readonly trustProxy?: boolean;
}

export interface RateLimiter {
  readonly trustProxy: boolean;
  check(key: string): RateLimitResult;
  reset(): void;
}

export interface RateLimitServer {
  requestIP(request: Request): { readonly address: string } | null;
}

/**
 * Resolve the client identity used for quota. By default the real socket
 * address wins and forwarded headers are ignored, so a spoofed
 * `x-forwarded-for` cannot rotate a client's quota when the server is directly
 * reachable. Forwarded headers are consulted only when `trustProxy` is true,
 * preferring single-value edge headers (`cf-connecting-ip`, then `x-real-ip`)
 * before leftmost `x-forwarded-for` because Cloudflare preserves client-supplied
 * XFF values on the left. `server.requestIP` falls back to a stable `'unknown'`
 * key for offline `app.handle` tests with no socket.
 */
export function rateLimitKey(
  request: Request,
  server?: RateLimitServer | null,
  trustProxy = false,
): string {
  if (trustProxy) {
    const cfConnectingIp = request.headers.get('cf-connecting-ip')?.trim();
    if (cfConnectingIp) return cfConnectingIp;

    const realIp = request.headers.get('x-real-ip')?.trim();
    if (realIp) return realIp;

    const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
    if (forwarded) return forwarded;
  }

  const socketAddress = server?.requestIP(request)?.address;
  if (socketAddress) return socketAddress;

  return 'unknown';
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const store = options.store ?? new MemoryRateLimitStore();
  const now = options.now ?? Date.now;
  const trustProxy = options.trustProxy ?? false;

  return {
    trustProxy,
    check(key: string): RateLimitResult {
      const at = now();
      const bucket = store.consume(key, at, options.windowMs);
      const overflow = bucket.overflow === true;
      const overQuota = overflow || bucket.count > options.max;
      const remaining = overflow ? 0 : Math.max(0, options.max - bucket.count);
      const secondsToReset = Math.max(0, Math.ceil((bucket.resetAt - at) / 1000));

      return {
        allowed: !overQuota,
        limit: options.max,
        remaining,
        resetAt: bucket.resetAt,
        secondsToReset,
        retryAfterSeconds: overQuota ? Math.max(1, secondsToReset) : 0,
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

    const result = limiter.check(rateLimitKey(request, server, limiter.trustProxy));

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
