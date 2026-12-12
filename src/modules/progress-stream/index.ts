import { GITHUB_TOKEN_HEADER, parseRetryAfterHeader } from '@/modules/api';

/**
 * The progress-stream transport: one deep module that turns the server's
 * Server-Sent Events into a resumable stream of progress events.
 *
 * It uses `fetch` rather than `EventSource` because the GitHub token must
 * travel in a request header, never in a URL. It owns one abort controller per
 * analysis, decodes the byte stream (frames split across chunks, including
 * inside a multi-byte character), skips heartbeat comments, ignores duplicate
 * or out-of-order sequence numbers, resumes from the last seen id, and stops
 * after a terminal event. Reconciling against the stored analysis is the
 * caller's job, because reaching 100 percent also happens for failed and
 * cancelled analyses.
 */

/** The stages that end the stream. */
const TERMINAL_STAGES: Readonly<Record<string, true>> = {
  'analysis.completed': true,
  'analysis.failed': true,
  'analysis.cancelled': true,
};

/** How many times one session reconnects from the last seen id. */
const DEFAULT_MAX_RETRIES = 3;
/** Fallback reconnect delay when the server has not advertised `retry`. */
const DEFAULT_RETRY_MS = 3000;
/** Ceiling for exponential backoff, however many attempts are configured. */
const MAX_RETRY_MS = 30_000;

/** One announced reconnect: the upcoming attempt and how long it waits. */
export interface ReconnectPlan {
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly delayMs: number;
}

export interface ReconnectInput {
  /** The upcoming reconnect number, one-based. */
  readonly attempt: number;
  readonly baseDelayMs: number;
  /** The SSE `retry:` hint, if the server sent one. */
  readonly serverHintMs: number | null;
  /** The `Retry-After` of a transient response, if it carried one. */
  readonly retryAfterMs: number | null;
}

/**
 * The wait before reconnecting. A server-advertised delay is authoritative;
 * otherwise the wait backs off exponentially from the base and is bounded.
 */
export function reconnectDelay(input: ReconnectInput): number {
  if (input.retryAfterMs !== null) return Math.max(0, input.retryAfterMs);
  if (input.serverHintMs !== null) return Math.max(0, input.serverHintMs);
  return Math.min(input.baseDelayMs * 2 ** Math.max(0, input.attempt - 1), MAX_RETRY_MS);
}

/** Why a session stopped; reconciliation still reads the stored analysis. */
export type SessionOutcome = 'terminal' | 'refused' | 'gave-up' | 'aborted';

export interface ProgressEvent {
  /** Per-analysis sequence number; the SSE `id` and the resume cursor. */
  readonly seq: number;
  readonly stage: string;
  readonly progress: number;
  readonly message: string | null;
  readonly timestamp: string | null;
}

/** One parsed SSE frame. */
export type SseFrame =
  | {
      readonly kind: 'event';
      readonly id: number | null;
      readonly name: string | null;
      readonly retry: number | null;
      readonly data: unknown;
    }
  | { readonly kind: 'comment' }
  | { readonly kind: 'retry'; readonly retry: number };

/** The longest unfinished line the parser buffers, so a hostile stream cannot grow it without bound. */
const MAX_PENDING_CHARS = 1_048_576;

export interface FrameParser {
  /** Feeds one network chunk and returns every frame it completed. */
  push(chunk: Uint8Array): SseFrame[];
  /** Returns any frame left by a stream that ended without a blank line. */
  flush(): SseFrame[];
}

interface PendingFrame {
  id?: string;
  name?: string;
  retry?: string;
  data: string[];
  comment: boolean;
}

function emptyFrame(): PendingFrame {
  return { data: [], comment: false };
}

function parseData(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function toNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

function dispatch(frame: PendingFrame): SseFrame | null {
  const retry = toNumber(frame.retry);
  const hasEvent = frame.data.length > 0 || frame.id !== undefined || frame.name !== undefined;

  if (hasEvent) {
    return {
      kind: 'event',
      id: toNumber(frame.id),
      name: frame.name ?? null,
      retry,
      data: frame.data.length > 0 ? parseData(frame.data.join('\n')) : null,
    };
  }
  if (retry !== null) return { kind: 'retry', retry };
  if (frame.comment) return { kind: 'comment' };
  return null;
}

/**
 * A streaming SSE frame parser. It decodes bytes incrementally, so a frame or a
 * multi-byte character split across chunks is reassembled before it is read.
 */
export function createFrameParser(): FrameParser {
  const decoder = new TextDecoder();
  let buffer = '';
  let pending = emptyFrame();
  let pendingDataChars = 0;

  function consumeLine(line: string, out: SseFrame[]): void {
    if (line.length === 0) {
      const frame = dispatch(pending);
      if (frame !== null) out.push(frame);
      pending = emptyFrame();
      pendingDataChars = 0;
      return;
    }
    if (line.startsWith(':')) {
      pending.comment = true;
      return;
    }

    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'id') pending.id = value;
    else if (field === 'event') pending.name = value;
    else if (field === 'retry') pending.retry = value;
    else if (field === 'data') {
      pendingDataChars += value.length;
      if (pendingDataChars > MAX_PENDING_CHARS) {
        pending = emptyFrame();
        pendingDataChars = 0;
        throw new RangeError('The event stream sent an event that is too large.');
      }
      pending.data.push(value);
    }
  }

  function drain(out: SseFrame[]): void {
    let index = buffer.indexOf('\n');
    while (index !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      // A complete line is capped too, so no field (event, id, retry) can hold
      // more than the limit even when it arrives with its newline in one chunk.
      if (line.length > MAX_PENDING_CHARS) {
        buffer = '';
        pending = emptyFrame();
        pendingDataChars = 0;
        throw new RangeError('The event stream sent a line that is too long.');
      }
      consumeLine(line.endsWith('\r') ? line.slice(0, -1) : line, out);
      index = buffer.indexOf('\n');
    }
  }

  return {
    push(chunk) {
      const out: SseFrame[] = [];
      buffer += decoder.decode(chunk, { stream: true });
      drain(out);
      if (buffer.length > MAX_PENDING_CHARS) {
        buffer = '';
        throw new RangeError('The event stream sent a line that is too long.');
      }
      return out;
    },
    flush() {
      const out: SseFrame[] = [];
      buffer += decoder.decode();
      drain(out);
      if (buffer.length > 0) {
        consumeLine(buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer, out);
        buffer = '';
      }
      const frame = dispatch(pending);
      pending = emptyFrame();
      if (frame !== null) out.push(frame);
      return out;
    },
  };
}

function toProgressEvent(frame: Extract<SseFrame, { kind: 'event' }>): ProgressEvent | null {
  if (frame.id === null) return null;
  const data =
    typeof frame.data === 'object' && frame.data !== null
      ? (frame.data as Record<string, unknown>)
      : null;
  const stage = typeof data?.stage === 'string' ? data.stage : frame.name;
  const progress = typeof data?.progress === 'number' ? data.progress : null;
  if (stage === null || progress === null) return null;

  return {
    seq: frame.id,
    stage,
    progress,
    message: typeof data?.message === 'string' ? data.message : null,
    timestamp: typeof data?.timestamp === 'string' ? data.timestamp : null,
  };
}

export interface ProgressSessionOptions {
  readonly analysisId: string;
  /** In-memory GitHub token; travels only in the request header. */
  readonly token?: string | null;
  /** Aborting stops the session, including a pending reconnect. */
  readonly signal?: AbortSignal;
  /** Resume after this sequence number; defaults to 0 (replay from the start). */
  readonly lastEventId?: number;
  readonly fetchImpl?: typeof fetch;
  /** Reconnects from the last seen id after an unexpected end. */
  readonly maxRetries?: number;
  /** Base delay for backoff when the server advertises no delay. */
  readonly retryDelayMs?: number;
  /** Announces an upcoming reconnect so the screen can say so. */
  readonly onReconnect?: (plan: ReconnectPlan) => void;
  /** Fires once a connection is accepted again, clearing the notice. */
  readonly onReconnected?: () => void;
}

export interface ProgressSession extends AsyncIterable<ProgressEvent> {
  /** Stops the session and any in-flight request. */
  abort(): void;
  /** Resolves when the session ends; never rejects. */
  readonly settled: Promise<SessionOutcome>;
}

function eventsPath(analysisId: string): string {
  return `/api/v1/analyses/${encodeURIComponent(analysisId)}/events`;
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve();
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(finish, ms);
  function finish(): void {
    clearTimeout(timer);
    signal.removeEventListener('abort', finish);
    resolve();
  }
  signal.addEventListener('abort', finish, { once: true });
  return promise;
}

/** `Retry-After` seconds as milliseconds, or `null` when it is unreadable. */
function retryAfterMillis(header: string | null): number | null {
  const seconds = parseRetryAfterHeader(header);
  return seconds === null ? null : seconds * 1000;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError'
  );
}

/**
 * Opens one progress session. The session owns its abort controller (linked to
 * the caller's signal), resumes from the last seen id after a dropped
 * connection, and yields each new event exactly once. A refused response (a
 * 4xx, for example) ends the session at once: retrying it cannot succeed and
 * only delays reconciliation. It ends on a terminal event, on the retry limit,
 * on a refusal, or on abort; the caller then reads the stored analysis.
 */
export function openProgressSession(options: ProgressSessionOptions): ProgressSession {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const controller = new AbortController();
  const cursor = {
    lastSeq: options.lastEventId ?? 0,
    retryDelayMs: options.retryDelayMs ?? DEFAULT_RETRY_MS,
    serverHintMs: null as number | null,
    retryAfterMs: null as number | null,
  };
  const { promise: settled, resolve: resolveSettled } = Promise.withResolvers<SessionOutcome>();

  const abort = (): void => {
    controller.abort();
  };
  if (options.signal?.aborted === true) abort();
  options.signal?.addEventListener('abort', abort, { once: true });

  /** Turns one frame into a new event, applying its retry hint on the way. */
  function readFrame(frame: SseFrame): ProgressEvent | null {
    if (frame.kind === 'retry') {
      cursor.serverHintMs = frame.retry;
      return null;
    }
    if (frame.kind !== 'event') return null;
    if (frame.retry !== null) cursor.serverHintMs = frame.retry;
    const event = toProgressEvent(frame);
    if (event === null || event.seq <= cursor.lastSeq) return null;
    cursor.lastSeq = event.seq;
    return event;
  }

  /** Runs one connection and yields only its new events. */
  async function* attempt(signal: AbortSignal): AsyncGenerator<ProgressEvent, AttemptOutcome> {
    const headers: Record<string, string> = { accept: 'text/event-stream' };
    const token = options.token;
    if (token !== undefined && token !== null && token.length > 0) {
      headers[GITHUB_TOKEN_HEADER] = token;
    }
    if (cursor.lastSeq > 0) headers['last-event-id'] = String(cursor.lastSeq);

    let response: Response;
    try {
      response = await fetchImpl(eventsPath(options.analysisId), {
        method: 'GET',
        headers,
        signal,
        cache: 'no-store',
      });
    } catch (error) {
      return isAbortError(error) || signal.aborted ? 'aborted' : 'transient';
    }

    const body = response.body;
    if (!response.ok || body === null) {
      if (response.status >= 500 || response.status === 429) {
        // A transient gateway failure or a full stream capacity (429); its
        // Retry-After decides the wait.
        cursor.retryAfterMs = retryAfterMillis(response.headers.get('retry-after'));
      }
      await body?.cancel().catch(() => undefined);
      return !response.ok && (response.status >= 500 || response.status === 429)
        ? 'transient'
        : 'refused';
    }

    options.onReconnected?.();
    const reader = body.getReader();
    const parser = createFrameParser();
    const { promise: aborted, resolve: onAbort } = Promise.withResolvers<'abort'>();
    const abortListener = (): void => onAbort('abort');
    signal.addEventListener('abort', abortListener, { once: true });

    try {
      for (;;) {
        if (signal.aborted) return 'aborted';
        const outcome = await Promise.race([
          reader.read().then((result) => ({ kind: 'read' as const, result })),
          aborted.then(() => ({ kind: 'abort' as const })),
        ]).catch((error: unknown) =>
          isAbortError(error) || signal.aborted
            ? { kind: 'abort' as const }
            : { kind: 'end' as const },
        );
        if (outcome.kind === 'abort') return 'aborted';
        if (outcome.kind === 'end') return 'transient';

        const { done, value } = outcome.result;
        let frames: SseFrame[];
        try {
          frames = done ? parser.flush() : parser.push(value);
        } catch {
          // An oversized line is a broken stream: reconnect from the last id.
          return 'transient';
        }
        for (const frame of frames) {
          const event = readFrame(frame);
          if (event === null) continue;
          yield event;
          if (TERMINAL_STAGES[event.stage] === true) return 'terminal';
        }
        if (done) return 'transient';
      }
    } finally {
      signal.removeEventListener('abort', abortListener);
      await reader.cancel().catch(() => undefined);
    }
  }

  async function* run(): AsyncGenerator<ProgressEvent, void, void> {
    const signal = controller.signal;
    let attempts = 0;
    let reason: SessionOutcome = 'aborted';
    try {
      while (!signal.aborted) {
        const outcome = yield* attempt(signal);
        if (outcome === 'terminal') {
          reason = 'terminal';
          return;
        }
        if (outcome === 'refused') {
          reason = 'refused';
          return;
        }
        if (outcome === 'aborted') return;

        attempts += 1;
        if (attempts > maxRetries) {
          reason = 'gave-up';
          return;
        }
        const delayMs = reconnectDelay({
          attempt: attempts,
          baseDelayMs: cursor.retryDelayMs,
          serverHintMs: cursor.serverHintMs,
          retryAfterMs: cursor.retryAfterMs,
        });
        // A per-response `Retry-After` applies to this reconnect only.
        cursor.retryAfterMs = null;
        options.onReconnect?.({ attempt: attempts, maxAttempts: maxRetries, delayMs });
        await wait(delayMs, signal);
      }
    } finally {
      options.signal?.removeEventListener('abort', abort);
      resolveSettled(signal.aborted ? 'aborted' : reason);
    }
  }

  return {
    abort,
    settled,
    [Symbol.asyncIterator]: () => run(),
  };
}

type AttemptOutcome = 'terminal' | 'transient' | 'refused' | 'aborted';

/** What one settled progress session concluded. */
export type ProgressConclusion =
  | { readonly kind: 'running' }
  | { readonly kind: 'terminal'; readonly status: 'completed' | 'failed' | 'cancelled' }
  | { readonly kind: 'stopped'; readonly status: 'failed' | 'cancelled' }
  | { readonly kind: 'unreadable' };

/** The stored analysis facts reconciliation reads. */
export interface StoredAnalysisStatus {
  readonly status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
}

export interface SettleProgressOptions {
  readonly events: AsyncIterable<ProgressEvent>;
  /** Reads the stored analysis; the only source of truth for success. */
  readonly readStored: () => Promise<StoredAnalysisStatus>;
}

/**
 * Runs one session to its end and reconciles against the stored analysis,
 * because reaching 100 percent also happens for failed and cancelled runs.
 *
 * A terminal event or an unexpected end always triggers the read. A failed or
 * cancelled stored status is reported as such even when the read failed, so a
 * stopped analysis is never left looking like it is running; a completed event
 * alone is never reported as success.
 */
export async function settleProgress(options: SettleProgressOptions): Promise<ProgressConclusion> {
  let lastStage: string | null = null;
  try {
    for await (const event of options.events) lastStage = event.stage;
  } catch {
    // A transport failure is not a failed analysis; reconciliation decides.
  }

  const stored = await options.readStored().catch(() => null);
  if (stored !== null) {
    if (stored.status === 'completed') return { kind: 'terminal', status: 'completed' };
    if (stored.status === 'failed' || stored.status === 'cancelled') {
      return { kind: 'terminal', status: stored.status };
    }
    return { kind: 'running' };
  }

  if (lastStage === 'analysis.failed') return { kind: 'stopped', status: 'failed' };
  if (lastStage === 'analysis.cancelled') return { kind: 'stopped', status: 'cancelled' };
  // A dropped stream whose stored analysis cannot be read proves nothing: the
  // screen must not keep claiming it is running.
  return { kind: 'unreadable' };
}
