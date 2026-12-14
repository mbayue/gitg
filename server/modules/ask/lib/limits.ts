import type { RateLimiter } from '@server/middleware/rate-limit';
import { askRateLimited } from './problems';

/** A cheap per-client gate over one or more fixed windows. */
export interface AskQuotaGate {
  /** Spends one unit for this client or throws the `429` Ask problem. */
  consume(clientKey: string): void;
}

const ASK_QUOTA_KEY_PREFIX = 'ask:';

/**
 * Per-client Ask quota. Cache hits never call this, so repeating a starter
 * question stays free even when the quota is spent.
 */
export function createAskQuotaGate(options: {
  readonly minute: RateLimiter;
  readonly hour: RateLimiter;
}): AskQuotaGate {
  const limiters = [options.minute, options.hour];
  return {
    consume(clientKey) {
      for (const limiter of limiters) {
        const result = limiter.check(`${ASK_QUOTA_KEY_PREFIX}${clientKey}`);
        if (!result.allowed) throw askRateLimited(result.retryAfterSeconds);
      }
    },
  };
}

/**
 * The global daily provider-call cap, below the free tier's daily allowance.
 *
 * The counter lives in this process's memory: the cap is per process, and it
 * resets to zero on every restart or deploy. It bounds provider calls per UTC
 * day only while one process runs; it is not a persisted or shared budget.
 */
export interface AskDailyCap {
  consume(): void;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Trivial default: an in-memory counter reset at UTC midnight (and on restart). */
export function createDailyCap(options: {
  readonly max: number;
  readonly now?: () => number;
}): AskDailyCap {
  const now = options.now ?? Date.now;
  let dayStart = utcDayStart(now());
  let spent = 0;

  return {
    consume() {
      const at = now();
      const currentDay = utcDayStart(at);
      if (currentDay !== dayStart) {
        dayStart = currentDay;
        spent = 0;
      }
      if (spent >= options.max) {
        throw askRateLimited((dayStart + DAY_MS - at) / 1000);
      }
      spent += 1;
    },
  };
}

function utcDayStart(timestamp: number): number {
  const date = new Date(timestamp);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}
