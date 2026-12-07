import type { RateLimiter } from '@server/middleware/rate-limit';
import { analyzeQuotaExceeded } from './problems';

/** A per-request gate over one client's sticky `analyze` quota. */
export interface AnalyzeQuotaGate {
  /** Spends one unit of the client's quota or throws a `429` problem. */
  consume(clientKey: string): void;
}

const ANALYZE_QUOTA_KEY_PREFIX = 'analyze:';

/**
 * Wraps the shared rate-limit store under a namespaced key so the stricter
 * `analyze` quota never shares a bucket with the global request limiter. The
 * caller decides *when* to spend a unit: cache hits and new analyses spend,
 * joins of an in-flight analysis do not.
 */
export function createAnalyzeQuotaGate(options: {
  readonly limiter: RateLimiter;
}): AnalyzeQuotaGate {
  return {
    consume(clientKey: string): void {
      const result = options.limiter.check(`${ANALYZE_QUOTA_KEY_PREFIX}${clientKey}`);
      if (!result.allowed) throw analyzeQuotaExceeded(result.retryAfterSeconds);
    },
  };
}
