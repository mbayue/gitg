import { serializeErrorForLog } from '@server/lib/logger';
import { Client, type Notification } from 'pg';
import type { Logger } from 'pino';
import { ANALYSIS_EVENTS_CHANNEL } from './events';

const DEFAULT_APPLICATION_NAME = 'gitg-analysis-events';
const DEFAULT_RECONNECT_BASE_MS = 100;
const DEFAULT_RECONNECT_MAX_MS = 5_000;

export interface AnalysisEventHubOptions {
  readonly connectionString: string;
  readonly logger: Logger;
  readonly applicationName?: string;
  readonly reconnectBaseMs?: number;
  readonly reconnectMaxMs?: number;
}

/** One live SSE stream's wake-up sink; the hub only ever signals, never streams. */
export interface AnalysisEventSubscriber {
  /** A row may have been written for this analysis; re-query the table. */
  notify(): void;
  /** Every subscriber must stop (listener shutting down). */
  close(): void;
}

export interface AnalysisEventSubscription {
  unsubscribe(): void;
}

/**
 * One dedicated `LISTEN analysis_events` client per process (never from the
 * pool), plus an in-memory map for fan-out. The payload carries only the
 * analysis id, so subscribers re-query `analysis_events` for the rows. On a
 * dropped connection the client is discarded, reconnected with exponential
 * backoff, re-`LISTEN`ed, and every subscriber is woken to catch up from the
 * table because notifications sent while the listener was down are lost.
 */
export class AnalysisEventHub {
  readonly #logger: Logger;
  readonly #connectionString: string;
  readonly #applicationName: string;
  readonly #reconnectBaseMs: number;
  readonly #reconnectMaxMs: number;

  readonly #subscribers = new Set<AnalysisEventSubscriber>();
  readonly #byAnalysis = new Map<string, Set<AnalysisEventSubscriber>>();

  #client: Client | null = null;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #attempt = 0;
  #started = false;
  #stopped = false;

  constructor(options: AnalysisEventHubOptions) {
    this.#logger = options.logger;
    this.#connectionString = options.connectionString;
    this.#applicationName = options.applicationName ?? DEFAULT_APPLICATION_NAME;
    this.#reconnectBaseMs = options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
    this.#reconnectMaxMs = options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
  }

  /**
   * Starts the listener. A connection failure is logged and retried with
   * backoff instead of failing startup, so a transient database blip does not
   * take the process down; live events resume once the listener reconnects.
   */
  async start(): Promise<void> {
    if (this.#started) return;
    this.#started = true;
    this.#stopped = false;
    await this.#connect();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#started = false;

    if (this.#reconnectTimer !== null) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }

    for (const subscriber of [...this.#subscribers]) subscriber.close();
    this.#subscribers.clear();
    this.#byAnalysis.clear();

    const client = this.#client;
    this.#client = null;
    if (client !== null) {
      client.removeAllListeners();
      try {
        await client.end();
      } catch (error) {
        this.#logger.debug(
          { err: serializeErrorForLog(error) },
          'analysis events listener close failed',
        );
      }
    }
  }

  subscriberCount(): number {
    return this.#subscribers.size;
  }

  subscribe(analysisId: string, subscriber: AnalysisEventSubscriber): AnalysisEventSubscription {
    let set = this.#byAnalysis.get(analysisId);
    if (set === undefined) {
      set = new Set();
      this.#byAnalysis.set(analysisId, set);
    }
    set.add(subscriber);
    this.#subscribers.add(subscriber);

    let active = true;
    return {
      unsubscribe: () => {
        if (!active) return;
        active = false;
        this.#subscribers.delete(subscriber);
        const current = this.#byAnalysis.get(analysisId);
        if (current !== undefined) {
          current.delete(subscriber);
          if (current.size === 0) this.#byAnalysis.delete(analysisId);
        }
      },
    };
  }

  async #connect(): Promise<void> {
    if (this.#stopped) return;

    const client = new Client({
      connectionString: this.#connectionString,
      application_name: this.#applicationName,
    });
    this.#client = client;

    let failed = false;
    const fail = (error: unknown): void => {
      if (failed) return;
      failed = true;
      if (this.#client === client) this.#client = null;
      this.#logger.warn(
        { err: serializeErrorForLog(error) },
        'analysis events listener connection lost; reconnecting',
      );
      void client.end().catch(() => undefined);
      this.#scheduleReconnect();
    };

    client.on('error', (error: Error) => fail(error));
    client.on('end', () => fail(new Error('analysis events listener connection ended')));
    client.on('notification', (notification: Notification) => this.#onNotification(notification));

    try {
      await client.connect();
      await client.query(`LISTEN ${ANALYSIS_EVENTS_CHANNEL}`);
    } catch (error) {
      fail(error);
      return;
    }

    if (this.#stopped) {
      client.removeAllListeners();
      await client.end().catch(() => undefined);
      return;
    }

    const reconnecting = this.#attempt > 0;
    this.#attempt = 0;
    this.#wakeAll();
    this.#logger.info(
      reconnecting ? 'analysis events listener reconnected' : 'analysis events listener ready',
    );
  }

  #scheduleReconnect(): void {
    if (this.#stopped || this.#reconnectTimer !== null) return;
    this.#attempt += 1;
    const delay = Math.min(this.#reconnectMaxMs, this.#reconnectBaseMs * 2 ** (this.#attempt - 1));
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      void this.#connect();
    }, delay);
  }

  #wakeAll(): void {
    for (const subscriber of [...this.#subscribers]) subscriber.notify();
  }

  #onNotification(notification: Notification): void {
    const payload = notification.payload;
    if (typeof payload !== 'string') return;

    let analysisId: unknown;
    try {
      analysisId = (JSON.parse(payload) as { analysisId?: unknown }).analysisId;
    } catch {
      return;
    }
    if (typeof analysisId !== 'string') return;

    const subscribers = this.#byAnalysis.get(analysisId);
    if (subscribers === undefined) return;
    for (const subscriber of [...subscribers]) subscriber.notify();
  }
}
