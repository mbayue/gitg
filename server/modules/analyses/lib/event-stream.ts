import type { Database } from '@server/db';
import { analyses, analysisEvents, repositories } from '@server/db';
import { and, asc, eq, gt } from 'drizzle-orm';
import type { AnalysisEventHub, AnalysisEventSubscriber } from './event-hub';
import { type AnalysisStage, type AnalysisStatus, TERMINAL_STAGES } from './model';
import { analysisNotFound, repositoryNotFound } from './problems';
import { canReadAnalysis, normalizeToken } from './scope';

export interface AnalysisStreamEvent {
  readonly seq: number;
  readonly stage: string;
  readonly progress: number;
  readonly message: string | null;
  readonly timestamp: string;
}

/** What the SSE route renders: a data event, or a raw comment heartbeat. */
export type AnalysisEventChunk =
  | { readonly type: 'event'; readonly event: AnalysisStreamEvent }
  | { readonly type: 'heartbeat' };

export interface AnalysisEventsQuery {
  /** Caller's `x-github-token`; checked against the stored scope, never GitHub. */
  readonly token?: string;
  /** Replay only rows with `seq > lastEventId`. */
  readonly lastEventId?: number;
  /** The request signal: every wait also resolves on abort. */
  readonly signal: AbortSignal;
  /** Stable client identity (IP) used to bound open streams per client. */
  readonly clientKey?: string;
}

export interface StreamAnalysisEventsOptions {
  readonly database: Database;
  readonly hub: AnalysisEventHub;
  readonly hmacSecret: string;
  readonly heartbeatMs: number;
  /** Injected clock used to reject an expired private analysis before streaming. */
  readonly now: () => number;
}

const TERMINAL_STATUSES: ReadonlySet<AnalysisStatus> = new Set([
  'completed',
  'failed',
  'cancelled',
]);

/**
 * A per-stream wake signal. The hub calls `notify()`; `wait` resolves on a
 * notification, a `close()` (shutdown), the heartbeat timeout, or the abort of
 * the request. Notifications that arrive while the caller is querying or
 * yielding are counted so the next wait returns immediately instead of parking.
 */
class StreamWake implements AnalysisEventSubscriber {
  #pending = 0;
  #closed = false;
  #resolve: ((result: 'wake' | 'closed') => void) | null = null;

  notify(): void {
    this.#pending += 1;
    this.#resolve?.('wake');
    this.#resolve = null;
  }

  close(): void {
    this.#closed = true;
    this.#resolve?.('closed');
    this.#resolve = null;
  }

  takePending(): boolean {
    if (this.#pending === 0) return false;
    this.#pending = 0;
    return true;
  }

  wait(timeoutMs: number, signal: AbortSignal): Promise<'wake' | 'closed' | 'timeout' | 'aborted'> {
    if (this.#closed) return Promise.resolve('closed');
    if (signal.aborted) return Promise.resolve('aborted');
    if (this.takePending()) return Promise.resolve('wake');

    return new Promise((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const finish = (result: 'wake' | 'closed' | 'timeout' | 'aborted'): void => {
        if (settled) return;
        settled = true;
        this.#resolve = null;
        if (timer !== undefined) clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      };

      const onAbort = (): void => finish('aborted');

      this.#resolve = (result) => finish(result);
      timer = setTimeout(() => finish('timeout'), timeoutMs);
      signal.addEventListener('abort', onAbort, { once: true });

      // A notification, shutdown, or abort between the checks above and the
      // assignment of `#resolve` must still settle this wait.
      if (this.#closed) {
        finish('closed');
      } else if (this.#pending > 0) {
        this.#pending = 0;
        finish('wake');
      } else if (signal.aborted) {
        finish('aborted');
      }
    });
  }
}

async function loadEventsAfter(
  database: Database,
  analysisId: string,
  afterSeq: number,
): Promise<AnalysisStreamEvent[]> {
  const rows = await database.db
    .select({
      seq: analysisEvents.seq,
      stage: analysisEvents.stage,
      progress: analysisEvents.progress,
      message: analysisEvents.message,
      createdAt: analysisEvents.createdAt,
    })
    .from(analysisEvents)
    .where(and(eq(analysisEvents.analysisId, analysisId), gt(analysisEvents.seq, afterSeq)))
    .orderBy(asc(analysisEvents.seq));

  return rows.map((row) => ({
    seq: row.seq,
    stage: row.stage,
    progress: row.progress,
    message: row.message,
    timestamp: row.createdAt.toISOString(),
  }));
}

/**
 * Streams one analysis's stage events: validate scope before the first yield,
 * subscribe in-process first, then replay `seq > Last-Event-ID`. Every wake-up
 * (a notification, or a listener reconnect) re-queries the table rather than
 * trusting the payload, so ordering and deduplication come from `seq > last`
 * and lost notifications are recovered on the next wake-up.
 */
export async function* streamAnalysisEvents(
  options: StreamAnalysisEventsOptions,
  analysisId: string,
  query: AnalysisEventsQuery,
): AsyncGenerator<AnalysisEventChunk, void, void> {
  const [row] = await options.database.db
    .select({
      status: analyses.status,
      scope: analyses.scope,
      expiresAt: analyses.expiresAt,
      repositoryPrivate: repositories.private,
    })
    .from(analyses)
    .innerJoin(repositories, eq(repositories.id, analyses.repositoryId))
    .where(eq(analyses.id, analysisId))
    .limit(1);

  if (row === undefined) throw analysisNotFound();

  const token = normalizeToken(query.token);
  if (!canReadAnalysis(row.scope, row.repositoryPrivate, token, options.hmacSecret)) {
    throw repositoryNotFound();
  }
  if (row.expiresAt !== null && row.expiresAt.getTime() <= options.now()) {
    throw repositoryNotFound();
  }

  const drained = TERMINAL_STATUSES.has(row.status);
  const wake = new StreamWake();
  const subscription = options.hub.subscribe(analysisId, wake);

  try {
    let last = query.lastEventId ?? 0;

    // A first comment frame lets the response headers reach the client before
    // the first event, even when the replay has nothing to send yet.
    yield { type: 'heartbeat' };

    for (;;) {
      const events = await loadEventsAfter(options.database, analysisId, last);
      for (const event of events) {
        yield { type: 'event', event };
        last = event.seq;
        if (TERMINAL_STAGES.has(event.stage as AnalysisStage)) return;
      }

      if (drained) return;
      if (wake.takePending()) continue;

      const outcome = await wake.wait(options.heartbeatMs, query.signal);
      if (outcome === 'aborted' || outcome === 'closed') return;
      if (outcome === 'timeout') yield { type: 'heartbeat' };
    }
  } finally {
    subscription.unsubscribe();
  }
}
