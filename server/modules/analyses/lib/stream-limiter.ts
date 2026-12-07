import { eventStreamLimitExceeded } from './problems';

export interface StreamLimiterOptions {
  readonly maxPerIp: number;
  readonly maxPerProcess: number;
}

/** How long a rejected client should wait before a slot may have freed up. */
const STREAM_RETRY_AFTER_SECONDS = 5;

/**
 * Tracks open SSE streams per client key and per process. `acquire` either
 * returns an idempotent release function or throws a `429` problem before the
 * stream starts, so a client can never open more than its share.
 */
export class StreamLimiter {
  readonly #maxPerIp: number;
  readonly #maxPerProcess: number;
  readonly #byClient = new Map<string, number>();
  #total = 0;

  constructor(options: StreamLimiterOptions) {
    this.#maxPerIp = options.maxPerIp;
    this.#maxPerProcess = options.maxPerProcess;
  }

  activeStreams(): number {
    return this.#total;
  }

  acquire(clientKey: string): () => void {
    if (this.#total >= this.#maxPerProcess)
      throw eventStreamLimitExceeded(STREAM_RETRY_AFTER_SECONDS);

    const active = this.#byClient.get(clientKey) ?? 0;
    if (active >= this.#maxPerIp) throw eventStreamLimitExceeded(STREAM_RETRY_AFTER_SECONDS);

    this.#total += 1;
    this.#byClient.set(clientKey, active + 1);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#total -= 1;
      const remaining = (this.#byClient.get(clientKey) ?? 1) - 1;
      if (remaining <= 0) this.#byClient.delete(clientKey);
      else this.#byClient.set(clientKey, remaining);
    };
  }
}
