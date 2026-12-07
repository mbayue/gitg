import { sql } from 'drizzle-orm';
import { analysisQueueFull } from './problems';

/**
 * A single transaction-scoped advisory lock that serialises analysis creation,
 * so the queued-count check and the insert cannot race past the cap. Arbitrary
 * constant; only its uniqueness within the database matters.
 */
const CREATION_ADVISORY_LOCK_KEY = 8_245_307_209_137;

const QUEUE_FULL_RETRY_AFTER_SECONDS = 30;

/**
 * Must run inside the enqueue transaction *before* re-reading the queued count.
 * The lock is released automatically at commit/rollback.
 */
export const ACQUIRE_CREATION_LOCK = sql`SELECT pg_advisory_xact_lock(${CREATION_ADVISORY_LOCK_KEY}::bigint)`;

/** Throws the stable `503` when the queued-analysis count is already at the cap. */
export function assertQueueCapacity(queued: number, limit: number): void {
  if (queued >= limit) throw analysisQueueFull(QUEUE_FULL_RETRY_AFTER_SECONDS);
}
