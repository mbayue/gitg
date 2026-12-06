/**
 * Byte-bounded snapshot cache for the repositories `Module`.
 *
 * Wraps `lru-cache` so retained `Snapshot`s are evicted by count and by total
 * retained bytes while individual snapshots over `maxEntryBytes` are served
 * without ever entering the cache. TTL is enforced against an injected clock so
 * public (15 min) and private (5 min) lifetimes stay deterministic in tests.
 */

import { LRUCache } from 'lru-cache';

export interface SnapshotCacheLimits {
  readonly maxEntries: number;
  readonly maxTotalBytes: number;
  readonly maxEntryBytes: number;
}

export interface SnapshotCache<T> {
  get(key: string, now: number): T | undefined;
  set(key: string, value: T, expiresAt: number): void;
}

interface CacheEntry<T> {
  readonly value: T;
  readonly expiresAt: number;
}

/**
 * Build a cache keyed by an opaque string. `sizeOf` must return a positive
 * integer because `lru-cache` rejects a `sizeCalculation` of `0`; values over
 * `maxEntryBytes` are silently skipped by `lru-cache` while remaining readable
 * by the caller. Expiry is checked strictly against the injected `now` clock.
 */
export function createSnapshotCache<T>(
  limits: SnapshotCacheLimits,
  sizeOf: (value: T) => number,
): SnapshotCache<T> {
  const cache = new LRUCache<string, CacheEntry<T>>({
    max: limits.maxEntries,
    maxSize: limits.maxTotalBytes,
    maxEntrySize: limits.maxEntryBytes,
    sizeCalculation: (entry) => Math.max(1, Math.floor(sizeOf(entry.value))),
  });

  return {
    get(key, now) {
      const entry = cache.get(key);
      if (entry === undefined) return undefined;
      if (entry.expiresAt <= now) {
        cache.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set(key, value, expiresAt) {
      cache.set(key, { value, expiresAt });
    },
  };
}
