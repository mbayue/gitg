import { createHash } from 'node:crypto';
import { ApiProblemError } from '@server/lib/http/problem';
import { type AnalysisView, analysisNotFound } from '@server/modules/analyses';
import { answerLibrarySpec } from '@shared/answer-library.spec';
import { type LanguageModel, streamText } from 'ai';
import type { Logger } from 'pino';
import { checkAnswerProgram } from './answer-check';
import { type AskCache, createMemoryAskCache } from './cache';
import { buildDigest, type GraphDigestFacts } from './digest';
import { type AskDailyCap, type AskQuotaGate, createDailyCap } from './limits';
import { askUnavailable, askUpstreamFailure } from './problems';
import { askSystemPrompt, askUserMessage } from './prompt';
import { providerProblem } from './provider-errors';
import { type AskPrevious, normalizeQuestion } from './question';

/**
 * The Ask deep `Module`: one small entry point that owns the analysis lookup,
 * the digest, the prompt, the cache, the quotas and the provider call.
 */
export interface AskRequest {
  readonly analysisId: string;
  readonly question: string;
  /** The answer this question follows up on (ADR 0012); absent for a fresh question. */
  readonly previous?: AskPrevious;
  /** The caller's bounded quota identity; never logged. */
  readonly clientKey: string;
  readonly signal: AbortSignal;
}

export interface AskService {
  /** Streams one `Answer program` as plain text, or throws a problem. */
  ask(request: AskRequest): Promise<Response>;
}

export interface AskServiceOptions {
  /**
   * Reads a completed public `Analysis`. Private or unknown ids reject with the
   * shared neutral 404 before any cache lookup or provider call.
   */
  readonly readAnalysis: (analysisId: string) => Promise<AnalysisView>;
  /**
   * Reads fixed graph facts for the digest (file classes and booleans only,
   * ADR 0009). A missing reader (or unreadable snapshot) leaves defaults, so
   * no path, folder or dependency name ever reaches the model.
   */
  readonly readGraphFacts?: (analysisId: string) => Promise<GraphDigestFacts | null>;
  /** The provider model. Absent when the Gateway key is not configured. */
  readonly model?: LanguageModel;
  readonly logger: Logger;
  /** Used in the cache key; the real model is chosen by the composition root. */
  readonly modelId?: string;
  readonly now?: () => number;
  readonly quota?: AskQuotaGate;
  readonly dailyCap?: AskDailyCap;
  readonly cache?: AskCache;
  readonly requestTimeoutMs?: number;
}

/** The Gateway model Ask calls; the composition root builds it, the cache keys on it. */
export const ASK_MODEL_ID = 'google/gemini-3.6-flash-free';
const DEFAULT_DAILY_CAP = 80;

/** Upper bounds for one provider call; the timeout covers the whole stream. */
export const ASK_REQUEST_TIMEOUT_MS = 30_000;
export const ASK_MAX_OUTPUT_TOKENS = 1_500;

/**
 * Bound on the single-flight map. Its keys include the caller's question, so
 * without a cap an attacker could grow it until each generation settles.
 */
const MAX_INFLIGHT = 128;

const TEXT_HEADERS = {
  'content-type': 'text/plain; charset=utf-8',
  'cache-control': 'no-store',
} as const;

/** Library changes invalidate cached programs without a schema change. */
const SPEC_VERSION = createHash('sha256')
  .update(JSON.stringify(answerLibrarySpec))
  .digest('hex')
  .slice(0, 16);

function cacheKey(
  analysisId: string,
  question: string,
  modelId: string,
  previous: AskPrevious | undefined,
): string {
  // A follow-up only means something next to the answer it refines, so the same
  // words after a different answer are a different question.
  const context = previous === undefined ? [] : [previous.question, previous.program];
  return [SPEC_VERSION, modelId, analysisId, question, ...context].join('\u0000');
}

function textResponse(text: string): Response {
  return new Response(text, { headers: TEXT_HEADERS });
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

interface Generation {
  readonly response: Promise<Response>;
  readonly text: Promise<string>;
  readonly fail: (error: unknown) => void;
}

type FeedState = 'open' | 'done' | 'failed';

/**
 * The text of one shared generation as it streams. The leader's provider reads
 * push every delta here, so a joiner replays the chunks buffered so far and
 * then follows live ones until the generation settles. The buffer holds at
 * most one answer (`ASK_MAX_OUTPUT_TOKENS`) per in-flight entry.
 */
interface TextFeed {
  readonly chunks: readonly string[];
  /** Resolves on the first chunk (or a chunk-less finish); rejects on a failure before it. */
  readonly first: Promise<void>;
  state(): FeedState;
  error(): unknown;
  /** Settles on the next push, finish or failure. */
  next(): Promise<void>;
  push(text: string): void;
  finish(): void;
  fail(error: unknown): void;
}

function createTextFeed(): TextFeed {
  const chunks: string[] = [];
  const first = Promise.withResolvers<void>();
  first.promise.catch(() => undefined);
  let wake = Promise.withResolvers<void>();
  let state: FeedState = 'open';
  let failure: unknown;

  const notify = (): void => {
    const current = wake;
    wake = Promise.withResolvers<void>();
    current.resolve();
  };

  return {
    chunks,
    first: first.promise,
    state: () => state,
    error: () => failure,
    next: () => wake.promise,
    push(text) {
      if (state !== 'open') return;
      chunks.push(text);
      first.resolve();
      notify();
    },
    finish() {
      if (state !== 'open') return;
      state = 'done';
      first.resolve();
      notify();
    },
    fail(error) {
      if (state !== 'open') return;
      state = 'failed';
      failure = error;
      first.reject(error);
      notify();
    },
  };
}

/**
 * A joiner's body: the buffered chunks, then live ones. Its subscription is
 * released when the stream ends, fails, is cancelled or its client leaves.
 */
function followFeed(
  feed: TextFeed,
  signal: AbortSignal,
  release: () => void,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  let ended = false;
  const end = (): void => {
    if (ended) return;
    ended = true;
    release();
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        if (signal.aborted) {
          end();
          controller.error(signal.reason ?? new DOMException('Aborted', 'AbortError'));
          return;
        }
        const chunk = feed.chunks[index];
        if (chunk !== undefined) {
          index += 1;
          controller.enqueue(encoder.encode(chunk));
          return;
        }
        const state = feed.state();
        if (state === 'done') {
          end();
          controller.close();
          return;
        }
        if (state === 'failed') {
          end();
          const error = feed.error();
          controller.error(error instanceof ApiProblemError ? error : askUpstreamFailure());
          return;
        }
        // Checked and subscribed in one synchronous step, so no push is missed.
        await raceWithAbort(feed.next(), signal).catch(() => undefined);
      }
    },
    cancel() {
      end();
    },
  });
}

interface InflightGeneration {
  readonly feed: TextFeed;
  readonly attach: (signal: AbortSignal) => () => void;
}

/**
 * Starts one provider call and returns both the response to send and a promise
 * of the complete text to cache. Reading the first chunk here lets a provider
 * refusal become a proper problem response instead of a 200 with an empty body.
 */
function startGeneration(input: {
  readonly model: LanguageModel;
  readonly system: string;
  readonly prompt: string;
  readonly signal: AbortSignal;
  readonly leaderSignal: AbortSignal;
  readonly onStreamCancel: () => void;
  /** Receives every text delta as the provider sends it (the joiners' feed). */
  readonly onText: (text: string) => void;
}): Generation {
  const {
    promise: text,
    resolve: resolveText,
    reject: rejectText,
  } = Promise.withResolvers<string>();

  const response = (async () => {
    const result = streamText({
      model: input.model,
      system: input.system,
      prompt: input.prompt,
      maxOutputTokens: ASK_MAX_OUTPUT_TOKENS,
      abortSignal: input.signal,
      // Provider failures are surfaced as stream error parts and mapped below;
      // this only stops the SDK from also logging the raw error.
      onError: () => undefined,
    });
    const reader = result.fullStream.getReader();

    // Wait for the first text delta (or error) before sending a 200 response,
    // so a refusal becomes a problem response instead of an empty body.
    let firstText = '';
    let firstError: unknown;
    let sawText = false;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        const part = next.value;
        if (part.type === 'text-delta') {
          firstText = part.text;
          sawText = true;
          break;
        }
        if (part.type === 'error') {
          firstError = part.error;
          break;
        }
      }
    } catch (error) {
      throw providerProblem(error);
    }
    if (firstError !== undefined) throw providerProblem(firstError);
    if (!sawText) throw askUpstreamFailure();
    input.onText(firstText);

    let accumulated = firstText;
    let streamClosed = false;
    const encoder = new TextEncoder();
    let activeController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const closeLeaderStream = (reason: unknown): void => {
      if (streamClosed) return;
      streamClosed = true;
      input.onStreamCancel();
      if (activeController !== null) {
        try {
          activeController.error(reason);
        } catch {
          // Stream was already closed or cancelled.
        }
      }
    };
    const onLeaderAbort = (): void => {
      closeLeaderStream(input.leaderSignal.reason ?? new DOMException('Aborted', 'AbortError'));
      if (input.signal.aborted) {
        rejectText(input.leaderSignal.reason ?? new DOMException('Aborted', 'AbortError'));
        void reader.cancel(input.leaderSignal.reason).catch(() => undefined);
      }
    };
    input.leaderSignal.addEventListener('abort', onLeaderAbort, { once: true });

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        activeController = controller;
        controller.enqueue(encoder.encode(firstText));
        void (async () => {
          try {
            for (;;) {
              const next = await reader.read();
              if (next.done) break;
              const part = next.value;
              if (part.type === 'error') throw providerProblem(part.error);
              if (part.type !== 'text-delta') continue;
              accumulated += part.text;
              input.onText(part.text);
              if (!streamClosed) controller.enqueue(encoder.encode(part.text));
            }
            if (!streamClosed) {
              streamClosed = true;
              controller.close();
            }
            resolveText(accumulated);
          } catch (error) {
            const problem = error instanceof ApiProblemError ? error : providerProblem(error);
            if (!streamClosed) {
              streamClosed = true;
              try {
                controller.error(problem);
              } catch {
                // Stream was already closed or cancelled by the leader.
              }
            }
            rejectText(problem);
          } finally {
            input.leaderSignal.removeEventListener('abort', onLeaderAbort);
          }
        })();
      },
      cancel(reason) {
        input.leaderSignal.removeEventListener('abort', onLeaderAbort);
        closeLeaderStream(reason);
        if (input.signal.aborted) {
          rejectText(reason);
          return reader.cancel(reason);
        }
        return undefined;
      },
    });

    return new Response(stream, { headers: TEXT_HEADERS });
  })();

  return {
    response,
    text,
    fail: rejectText,
  };
}

export function createAskService(options: AskServiceOptions): AskService {
  const cache = options.cache ?? createMemoryAskCache({ now: options.now });
  const dailyCap = options.dailyCap ?? createDailyCap({ max: DEFAULT_DAILY_CAP, now: options.now });
  const modelId = options.modelId ?? ASK_MODEL_ID;
  const requestTimeoutMs = options.requestTimeoutMs ?? ASK_REQUEST_TIMEOUT_MS;
  const system = askSystemPrompt();
  const inflight = new Map<string, InflightGeneration>();

  return {
    async ask(request: AskRequest): Promise<Response> {
      // Scope first: a private or unknown analysis never reaches the cache or
      // the model, and no token is forwarded here.
      const view = await options.readAnalysis(request.analysisId);
      if (view.status !== 'completed') throw analysisNotFound();

      const question = normalizeQuestion(request.question);
      const previous: AskPrevious | undefined =
        request.previous === undefined
          ? undefined
          : {
              question: normalizeQuestion(request.previous.question),
              program: request.previous.program,
            };
      const key = cacheKey(request.analysisId, question, modelId, previous);

      // A cached answer needs no provider, so the starters keep answering when
      // Ask is not configured. Only an uncached question is unavailable.
      const cached = cache.get(key);
      if (cached !== undefined) {
        options.logger.debug({ analysisId: request.analysisId }, 'ask: cache hit');
        return textResponse(cached);
      }

      if (options.model === undefined) throw askUnavailable();

      // Cache hits spend no quota; everything else counts for this client.
      options.quota?.consume(request.clientKey);

      const shared = inflight.get(key);
      if (shared !== undefined) {
        // A joiner streams the shared generation too: it waits for the first
        // chunk (so a refusal is still a problem response), then replays the
        // buffered chunks and follows live ones.
        const releaseJoiner = shared.attach(request.signal);
        try {
          await raceWithAbort(shared.feed.first, request.signal);
        } catch (error) {
          releaseJoiner();
          throw error instanceof ApiProblemError ? error : askUpstreamFailure();
        }
        return new Response(followFeed(shared.feed, request.signal, releaseJoiner), {
          headers: TEXT_HEADERS,
        });
      }

      dailyCap.consume();

      // Claim the key before the first await: an identical question that
      // arrives while the graph facts are read shares this one generation.
      const feed = createTextFeed();
      const upstream = new AbortController();
      const timeout = AbortSignal.timeout(requestTimeoutMs);
      const generationSignal = AbortSignal.any([upstream.signal, timeout]);
      let subscribers = 0;
      let settled = false;

      // Only abort upstream when every attached caller has left; one client
      // disconnecting must not fail concurrent callers waiting on the answer.
      const attach = (clientSignal: AbortSignal): (() => void) => {
        if (clientSignal.aborted) {
          if (subscribers === 0 && !settled) upstream.abort(clientSignal.reason);
          return () => undefined;
        }
        subscribers += 1;
        let released = false;
        const release = (): void => {
          if (released) return;
          released = true;
          clientSignal.removeEventListener('abort', release);
          subscribers = Math.max(0, subscribers - 1);
          if (subscribers === 0 && !settled) upstream.abort();
        };
        clientSignal.addEventListener('abort', release, { once: true });
        return release;
      };

      const entry: InflightGeneration = { feed, attach };
      // Keep the map bounded; the oldest entry simply stops being shared.
      if (inflight.size >= MAX_INFLIGHT) {
        const oldest = inflight.keys().next();
        if (oldest.done !== true) inflight.delete(oldest.value);
      }
      inflight.set(key, entry);
      const forget = (): void => {
        if (inflight.get(key) === entry) inflight.delete(key);
      };

      const releaseLeader = attach(request.signal);

      // Fixed graph facts (file classes and booleans only); a facts read that
      // fails (no stored graph, or no reader) simply leaves safe defaults.
      const graphFacts =
        options.readGraphFacts === undefined
          ? null
          : await Promise.resolve()
              .then(() => options.readGraphFacts?.(request.analysisId))
              .then((facts) => facts ?? null)
              .catch(() => null);
      const generation = startGeneration({
        model: options.model,
        system,
        prompt: askUserMessage(question, buildDigest(view, graphFacts), previous),
        signal: generationSignal,
        leaderSignal: request.signal,
        onStreamCancel: releaseLeader,
        onText: (text) => feed.push(text),
      });

      generation.response.catch((error: unknown) => {
        generation.fail(error);
        forget();
      });

      generation.text
        .then((text) => {
          // Settled before the feed finishes, so a joiner that releases on
          // the finish never aborts a generation that already completed.
          settled = true;
          // Only a program that shows everything it asked for is worth keeping:
          // a blank or cut-off one would be served to every visitor for a day.
          const check = checkAnswerProgram(text);
          if (check.complete) {
            cache.set(key, text);
          } else {
            options.logger.warn(
              {
                analysisId: request.analysisId,
                problem: check.usable ? 'ask-partial-answer' : 'ask-blank-answer',
              },
              'ask: answer not cached',
            );
          }
          feed.finish();
        })
        .catch((error: unknown) => {
          settled = true;
          feed.fail(error);
        })
        .finally(() => {
          settled = true;
          releaseLeader();
          forget();
        });

      try {
        return await raceWithAbort(generation.response, request.signal);
      } catch (error) {
        if (request.signal.aborted && !generationSignal.aborted) {
          // Joiners are still waiting: drop only the leader's body stream.
          void generation.response.then(
            (res) => res.body?.cancel(),
            () => undefined,
          );
          throw askUpstreamFailure();
        }
        // A client that left is not an upstream fault worth a log line.
        if (!request.signal.aborted) {
          options.logger.warn(
            { analysisId: request.analysisId, problem: 'ask-upstream' },
            'ask: provider call failed',
          );
        }
        throw error instanceof ApiProblemError ? error : askUpstreamFailure();
      }
    },
  };
}
