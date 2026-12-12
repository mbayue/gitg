/**
 * Bounded, TTL'd text cache for finished `Answer program`s. Identical questions
 * (same analysis, normalized question, library version and model) spend no
 * quota and no provider call.
 */
export interface AskCache {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

export interface AskCacheOptions {
  readonly maxEntries?: number;
  readonly ttlMs?: number;
  readonly now?: () => number;
}

const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_TTL_MS = 10 * 60 * 1000;

interface Entry {
  readonly value: string;
  readonly expiresAt: number;
}

/** Trivial default: one bounded `Map` with insertion-order eviction. */
export function createMemoryAskCache(options: AskCacheOptions = {}): AskCache {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const now = options.now ?? Date.now;
  const entries = new Map<string, Entry>();

  return {
    get(key) {
      const entry = entries.get(key);
      if (entry === undefined) return undefined;
      if (now() >= entry.expiresAt) {
        entries.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set(key, value) {
      entries.delete(key);
      entries.set(key, { value, expiresAt: now() + ttlMs });
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next();
        if (oldest.done === true) break;
        entries.delete(oldest.value);
      }
    },
  };
}
