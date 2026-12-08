import { serializeErrorForLog } from '@server/lib/logger';
import type { Logger } from 'pino';
import type {
  ComputeJobInput,
  ComputeReadyMessage,
  ComputeResult,
  ComputeStage,
  ComputeWorkerMessage,
} from './compute-protocol';

/** A compute failure with a stable code and retry classification. */
export class ComputeError extends Error {
  readonly code: string;
  readonly transient: boolean;

  constructor(code: string, message: string, transient: boolean) {
    super(message);
    this.name = 'ComputeError';
    this.code = code;
    this.transient = transient;
  }
}

export interface RunComputeOptions {
  readonly onStage?: (stage: ComputeStage) => void;
  readonly signal?: AbortSignal;
}

export interface ComputePoolOptions {
  readonly logger: Logger;
  /** Hard limit before the thread is terminated. Defaults to the pg-boss 120 s expiry. */
  readonly jobTimeoutMs?: number;
  /** How long a freshly spawned thread may take to post `ready` before it is terminated. */
  readonly readinessTimeoutMs?: number;
  /** Test seam: create the thread. Defaults to the warm production compute worker. */
  readonly createWorker?: () => Worker;
}

interface ActiveJob {
  readonly analysisId: string;
  readonly onStage: ((stage: ComputeStage) => void) | undefined;
  readonly signal: AbortSignal | undefined;
  readonly onAbort: () => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly resolve: (result: ComputeResult) => void;
  readonly reject: (error: Error) => void;
}

interface PendingSpawn {
  readonly worker: Worker;
  reject(error: Error): void;
}

const DEFAULT_JOB_TIMEOUT_MS = 120_000;
const DEFAULT_READINESS_TIMEOUT_MS = 30_000;

/**
 * One long-lived warm compute worker. `run` enforces the hard timeout by
 * terminating the thread and spawning a replacement, so a timed-out parse
 * never keeps burning CPU. The worker is spawned with an empty environment and
 * returns the gzipped graph by transfer.
 */
export class ComputePool {
  readonly #logger: Logger;
  readonly #jobTimeoutMs: number;
  readonly #readinessTimeoutMs: number;
  readonly #createWorker: () => Worker;
  #worker: Worker | null = null;
  #ready: Promise<void> | null = null;
  #pendingSpawn: PendingSpawn | null = null;
  #active: ActiveJob | null = null;
  #stopped = false;

  constructor(options: ComputePoolOptions) {
    this.#logger = options.logger;
    this.#jobTimeoutMs = options.jobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
    this.#readinessTimeoutMs = options.readinessTimeoutMs ?? DEFAULT_READINESS_TIMEOUT_MS;
    this.#createWorker =
      options.createWorker ??
      (() => new Worker(new URL('./compute.worker.ts', import.meta.url), { env: {} }));
  }

  start(): Promise<void> {
    this.#ready ??= this.#spawn();
    return this.#ready;
  }

  async run(input: ComputeJobInput, options: RunComputeOptions = {}): Promise<ComputeResult> {
    if (this.#stopped) {
      throw new ComputeError('ANALYSIS_CANCELLED', 'The compute worker is stopped.', false);
    }
    if (this.#active !== null) {
      throw new ComputeError('ANALYSIS_BUSY', 'A compute job is already running.', true);
    }

    try {
      await this.start();
    } catch {
      // A spawn failure is a transient compute failure: the job is retried
      // rather than failed permanently, and the next run spawns a fresh thread.
      throw new ComputeError('ANALYSIS_FAILED', 'The compute worker failed to start.', true);
    }
    const worker = this.#worker;
    if (worker === null) {
      throw new ComputeError('ANALYSIS_FAILED', 'The compute worker is unavailable.', true);
    }

    return new Promise<ComputeResult>((resolve, reject) => {
      const settle = (error: Error | null, result?: ComputeResult): void => {
        if (this.#active === null) return;
        clearTimeout(this.#active.timer);
        this.#active.signal?.removeEventListener('abort', this.#active.onAbort);
        this.#active = null;
        if (error) reject(error);
        else if (result) resolve(result);
      };

      const fail = (error: ComputeError): void => {
        if (this.#active === null) return;
        settle(error);
        this.#replaceWorker();
      };

      const onAbort = (): void => {
        fail(new ComputeError('ANALYSIS_CANCELLED', 'The compute job was cancelled.', false));
      };

      const timer = setTimeout(() => {
        this.#logger.warn(
          { analysisId: input.analysisId },
          'compute worker timed out; terminating',
        );
        fail(new ComputeError('ANALYSIS_TIMEOUT', 'The analysis exceeded its time limit.', false));
      }, this.#jobTimeoutMs);

      this.#active = {
        analysisId: input.analysisId,
        onStage: options.onStage,
        signal: options.signal,
        onAbort,
        timer,
        resolve: (result) => settle(null, result),
        reject: (error) => settle(error),
      };

      if (options.signal?.aborted) {
        onAbort();
        return;
      }
      options.signal?.addEventListener('abort', onAbort, { once: true });

      worker.postMessage({ type: 'run', job: input });
    });
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#active !== null) {
      clearTimeout(this.#active.timer);
      this.#active.signal?.removeEventListener('abort', this.#active.onAbort);
      this.#active.reject(new ComputeError('ANALYSIS_CANCELLED', 'The worker is stopping.', false));
      this.#active = null;
    }
    // A spawn still waiting for `ready` must settle, or its `start()` callers
    // hang forever after a shutdown.
    const worker = this.#worker;
    const pending = this.#pendingSpawn;
    this.#pendingSpawn = null;
    if (pending !== null) {
      pending.reject(
        new ComputeError('ANALYSIS_CANCELLED', 'The compute worker is stopping.', false),
      );
    }
    this.#worker = null;
    this.#ready = null;
    if (worker !== null) await worker.terminate();
  }

  #spawn(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const worker = this.#createWorker();
      this.#worker = worker;
      let ready = false;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const settle = (error?: Error): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        if (this.#pendingSpawn?.worker === worker) this.#pendingSpawn = null;
        if (error === undefined) {
          resolve();
          return;
        }
        if (this.#worker === worker) {
          this.#worker = null;
          this.#ready = null;
        }
        reject(error);
      };

      this.#pendingSpawn = { worker, reject: (error) => settle(error) };

      // A thread that hangs before posting `ready` would otherwise wedge the
      // pool forever: terminate it and report a transient failure so the job
      // is retried on a fresh thread.
      timer = setTimeout(() => {
        this.#logger.warn(
          { readinessTimeoutMs: this.#readinessTimeoutMs },
          'compute worker did not report ready; terminating',
        );
        void worker.terminate();
        settle(
          new ComputeError(
            'ANALYSIS_FAILED',
            'The compute worker did not become ready in time.',
            true,
          ),
        );
      }, this.#readinessTimeoutMs);

      worker.onmessage = (event: MessageEvent<ComputeWorkerMessage>) => {
        // A terminated worker can still deliver queued messages; only the
        // current worker may settle the active job.
        if (this.#worker !== worker) return;
        const message = event.data;
        if (message.type === 'ready') {
          if (!ready) {
            ready = true;
            this.#logReady(message);
            settle();
          }
          return;
        }
        this.#handleMessage(message);
      };

      worker.addEventListener('error', (event: Event) => {
        if (this.#worker !== worker) return;
        const error = asError(
          event instanceof ErrorEvent ? event.error : new Error('Compute worker error'),
        );
        if (!ready) {
          ready = true;
          settle(error);
          return;
        }
        this.#handleFatal(error);
        this.#replaceWorker();
      });

      worker.addEventListener('close', () => {
        // Replacement must not depend on `close`, and a late close from a
        // terminated worker must never clear the replacement.
        if (this.#worker !== worker) return;
        if (!ready) {
          ready = true;
          settle(new Error('The compute worker closed before it was ready.'));
          return;
        }
        this.#handleFatal(new Error('The compute worker exited unexpectedly.'));
        this.#replaceWorker();
      });
    });
  }

  #logReady(message: ComputeReadyMessage): void {
    this.#logger.info(
      { mainThread: message.mainThread, envKeys: message.envKeys },
      'compute worker ready',
    );
  }

  #handleMessage(message: ComputeWorkerMessage): void {
    const active = this.#active;
    if (active === null) return;

    if (message.type === 'stage') {
      if (message.analysisId === active.analysisId) active.onStage?.(message.stage);
      return;
    }

    if (message.type === 'result') {
      if (message.analysisId !== active.analysisId) return;
      active.resolve({
        body: message.body,
        counts: message.counts,
        packages: message.packages,
        dependencies: message.dependencies,
        diagnostics: message.diagnostics,
        truncated: message.truncated,
      });
      return;
    }

    if (message.type === 'error' && message.analysisId === active.analysisId) {
      active.reject(new ComputeError(message.code, 'The compute job failed.', message.transient));
    }
  }

  #handleFatal(error: Error): void {
    this.#logger.error({ err: serializeErrorForLog(error) }, 'compute worker failed');
    // `reject` runs through `settle`, which clears the slot; clearing it first
    // would make `settle` return early and leave `run()` pending forever.
    this.#active?.reject(new ComputeError('ANALYSIS_FAILED', 'The compute worker crashed.', true));
  }

  /** Terminate the thread and pre-spawn a warm replacement for the next job. */
  #replaceWorker(): void {
    const worker = this.#worker;
    this.#worker = null;
    this.#ready = null;
    if (worker !== null) void worker.terminate();
    if (this.#stopped) return;
    void this.start().catch((error: unknown) => {
      this.#logger.error({ err: serializeErrorForLog(error) }, 'compute worker respawn failed');
    });
  }
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}
