import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { createDatabase, type Database, runMigrations } from '@server/db';
import { createLogger } from '@server/lib/logger';
import { type AnalysisService, createAnalysisService } from '@server/modules/analyses';
import { createRepositoryService, type RepositoryService } from '@server/modules/repositories';
import {
  captureLogs,
  type LogCapture,
  resolveTestDatabaseUrl,
  waitForAnalysisCompletion,
} from '@server/test-helpers';
import type { Logger } from 'pino';

const TEST_DATABASE_URL = resolveTestDatabaseUrl();
const SECRET = 'analyses-events-hmac-secret-at-least-32-chars';
const HEARTBEAT_MS = 60;
/** Unique per run so terminating this listener never touches another process's connection. */
const LISTENER_APPLICATION_NAME = `gitg-analysis-events-${randomUUID()}`;
/** One queue per test file, so another process on the shared database never consumes these jobs. */
const QUEUE_NAME = `analysis_events_${randomUUID()}`;

const TEST_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_DATABASE_URL,
  CORS_ORIGINS: 'http://allowed.test',
  LOG_LEVEL: 'debug',
  RATE_LIMIT_MAX: '10000',
  ANALYZE_RATE_LIMIT_MAX: '10000',
  ANALYZE_RATE_LIMIT_WINDOW_MS: '3600000',
  WORKER_MODE: 'off',
  TOKEN_HMAC_SECRET: SECRET,
  TOKEN_ENCRYPTION_KEY: 'events-integration-encryption-key-at-least-32-chars',
} as const;

const STAGES = [
  'analysis.queued',
  'analysis.started',
  'repository.fetching',
  'repository.parsing',
  'graph.building',
  'analysis.completed',
] as const;

let database: Database;
let appService: AnalysisService;
let runner: AnalysisService | null = null;
let app: ReturnType<typeof createApp>;
let repositoryService: RepositoryService;
let env: ReturnType<typeof parseEnv>;
let logs: LogCapture;
let logger: Logger;
const createdAnalysisIds = new Set<string>();

interface Frame {
  readonly id?: number;
  readonly event?: string;
  readonly data?: unknown;
  readonly retry?: number;
  readonly comment?: string;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function parseFrame(raw: string): Frame | null {
  const ids: number[] = [];
  const events: string[] = [];
  const retries: number[] = [];
  const dataLines: string[] = [];
  const comments: string[] = [];

  for (const line of raw.split('\n')) {
    if (line.length === 0) continue;
    if (line.startsWith(':')) {
      comments.push(line.slice(1).trim());
      continue;
    }
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const field = line.slice(0, colon);
    const value = line.slice(colon + 1).replace(/^ /, '');
    if (field === 'id') ids.push(Number(value));
    else if (field === 'event') events.push(value);
    else if (field === 'retry') retries.push(Number(value));
    else if (field === 'data') dataLines.push(value);
  }

  if (
    ids.length === 0 &&
    events.length === 0 &&
    retries.length === 0 &&
    dataLines.length === 0 &&
    comments.length === 0
  ) {
    return null;
  }

  return {
    ...(ids[0] !== undefined ? { id: ids[0] } : {}),
    ...(events[0] !== undefined ? { event: events[0] } : {}),
    ...(retries[0] !== undefined ? { retry: retries[0] } : {}),
    ...(comments.length > 0 ? { comment: comments.join(' ') } : {}),
    ...(dataLines.length > 0 ? { data: JSON.parse(dataLines.join('\n')) } : {}),
  };
}

/** Reads `app.handle` SSE responses frame by frame, skipping nothing. */
class SseStream {
  readonly #reader: {
    read(): Promise<{ readonly done: boolean; readonly value?: string | Uint8Array }>;
  };
  readonly #decoder = new TextDecoder();
  #buffer = '';
  #finished = false;
  readonly #queue: Frame[] = [];

  constructor(response: Response) {
    const body = response.body;
    if (body === null) throw new Error('SSE response has no body');
    this.#reader = body.getReader();
  }

  #drain(): void {
    let index = this.#buffer.indexOf('\n\n');
    while (index >= 0) {
      const raw = this.#buffer.slice(0, index);
      this.#buffer = this.#buffer.slice(index + 2);
      const frame = parseFrame(raw);
      if (frame !== null) this.#queue.push(frame);
      index = this.#buffer.indexOf('\n\n');
    }
  }

  async nextFrame(timeoutMs = 15_000): Promise<Frame | null> {
    while (this.#queue.length === 0) {
      if (this.#finished) return null;
      const chunk = await withTimeout(
        this.#reader.read(),
        timeoutMs,
        'timed out waiting for an SSE frame',
      );
      if (chunk.done) {
        this.#finished = true;
        this.#drain();
        return this.#queue.shift() ?? null;
      }
      const value = chunk.value;
      this.#buffer +=
        typeof value === 'string'
          ? value
          : this.#decoder.decode(value ?? new Uint8Array(), { stream: true });
      this.#drain();
    }
    return this.#queue.shift() ?? null;
  }

  async nextEvent(timeoutMs = 15_000): Promise<Frame> {
    for (;;) {
      const frame = await this.nextFrame(timeoutMs);
      if (frame === null) throw new Error('SSE stream closed before the next event');
      if (frame.event !== undefined) return frame;
    }
  }

  async collect(count: number, timeoutMs = 15_000): Promise<Frame[]> {
    const frames: Frame[] = [];
    for (let index = 0; index < count; index += 1) frames.push(await this.nextEvent(timeoutMs));
    return frames;
  }
}

function eventsRequest(
  analysisId: string,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Request {
  return new Request(`http://localhost/api/v1/analyses/${analysisId}/events`, {
    headers,
    ...(signal !== undefined ? { signal } : {}),
  });
}

function analyzeRequest(): Request {
  return new Request('http://localhost/api/v1/repositories/mock/gitg/analyze', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
}

async function queuedAnalysis(): Promise<string> {
  const response = await app.handle(analyzeRequest());
  expect(response.status).toBe(202);
  const body = (await response.json()) as { data: { analysisId: string } };
  createdAnalysisIds.add(body.data.analysisId);
  return body.data.analysisId;
}

async function openEvents(
  analysisId: string,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<SseStream> {
  const response = await app.handle(eventsRequest(analysisId, headers, signal));
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('text/event-stream');
  expect(response.headers.get('cache-control')).toBe('no-cache, no-transform');
  expect(response.headers.get('x-accel-buffering')).toBe('no');
  return new SseStream(response);
}

async function startRunner(): Promise<void> {
  if (runner !== null) return;
  runner = createAnalysisService({
    database,
    databaseUrl: TEST_DATABASE_URL,
    repositoryService: createRepositoryService({ hmacSecret: SECRET, logger }),
    logger,
    hmacSecret: SECRET,
    workerMode: 'inline',
    cleanupSchedule: false,
    jobTimeoutMs: 60_000,
    parseDeadlineMs: 45_000,
    queueName: QUEUE_NAME,
  });
  await runner.start();
}

async function stopRunner(): Promise<void> {
  const current = runner;
  runner = null;
  if (current !== null) await current.stop();
}

async function waitForSubscribers(expected: number, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (appService.activeEventSubscribers() === expected) return;
    await Bun.sleep(10);
  }
  throw new Error(
    `Expected ${expected} event subscribers but saw ${appService.activeEventSubscribers()}.`,
  );
}

async function waitForLog(message: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (logs.entries().some((entry) => entry.msg === message)) return;
    await Bun.sleep(10);
  }
  throw new Error(`Expected a "${message}" log entry.`);
}

/**
 * The `exclusive` pg-boss policy rejects a second job for the same
 * `singletonKey` while a stale one is queued, so tests that intentionally leave
 * an analysis queued drain it here before the next test reuses the key.
 */
async function drainQueuedAnalyses(): Promise<void> {
  if (createdAnalysisIds.size === 0) return;
  const pending = await database.pool.query<{ id: string }>(
    "SELECT id FROM analyses WHERE status IN ('queued', 'running') AND id = ANY($1::uuid[])",
    [[...createdAnalysisIds]],
  );
  if (pending.rowCount === 0) return;

  await startRunner();
  for (const row of pending.rows) {
    await waitForAnalysisCompletion(app, row.id, { timeoutMs: 20_000 }).catch(() => undefined);
  }
}

beforeAll(async () => {
  await runMigrations(TEST_DATABASE_URL);

  const parsed = parseEnv(TEST_ENV);
  env = parsed;
  logs = captureLogs();
  logger = createLogger({ level: parsed.LOG_LEVEL, destination: logs.destination });
  database = createDatabase(TEST_DATABASE_URL, { logger });
  repositoryService = createRepositoryService({ hmacSecret: SECRET, logger });

  appService = createAnalysisService({
    database,
    databaseUrl: TEST_DATABASE_URL,
    repositoryService,
    logger,
    hmacSecret: SECRET,
    workerMode: 'off',
    eventHeartbeatMs: HEARTBEAT_MS,
    queueName: QUEUE_NAME,
    applicationName: LISTENER_APPLICATION_NAME,
  });
  await appService.start();

  app = createApp({
    env,
    logger,
    checkHealth: () => Promise.resolve({ ok: true, database: 'ok', pgvector: true }),
    repositoryService,
    analysisService: appService,
  });
}, 60_000);

afterEach(async () => {
  await drainQueuedAnalyses();
  await stopRunner();
});

afterAll(async () => {
  await appService.stop();
  await database.close();
});

beforeEach(async () => {
  await database.pool.query(
    'TRUNCATE TABLE analyses, repositories, analysis_events, graph_snapshots RESTART IDENTITY CASCADE',
  );
  createdAnalysisIds.clear();
});

describe('GET /analyses/:id/events', () => {
  it('streams every stage in seq order to a subscriber connected before the job starts, then closes', async () => {
    const analysisId = await queuedAnalysis();
    const stream = await openEvents(analysisId);

    const first = await stream.nextEvent();
    expect(first.id).toBe(1);
    expect(first.event).toBe('analysis.queued');

    await startRunner();

    const rest = await stream.collect(STAGES.length - 1, 30_000);
    const events = [first, ...rest];
    expect(events.map((event) => event.event)).toEqual([...STAGES]);
    expect(events.map((event) => event.id)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(events[0]?.retry).toBe(3000);
    expect(events[1]?.retry).toBeUndefined();

    const firstData = events[0]?.data as {
      analysisId: string;
      timestamp: string;
      stage: string;
      progress: number;
    };
    expect(firstData.analysisId).toBe(analysisId);
    expect(firstData.stage).toBe('analysis.queued');
    expect(firstData.progress).toBe(0);
    expect(Number.isNaN(Date.parse(firstData.timestamp))).toBe(false);

    const completedData = events[5]?.data as { progress: number };
    expect(completedData.progress).toBe(100);

    expect(await stream.nextFrame(5_000)).toBeNull();
  }, 60_000);

  it('resumes after Last-Event-ID with only the missing events and no duplicates', async () => {
    const analysisId = await queuedAnalysis();

    const controller = new AbortController();
    const firstStream = await openEvents(analysisId, {}, controller.signal);
    await startRunner();

    const head = await firstStream.collect(2, 30_000);
    expect(head.map((event) => event.id)).toEqual([1, 2]);

    controller.abort();
    await waitForSubscribers(0);

    const resumed = await openEvents(analysisId, { 'last-event-id': '2' });
    const rest = await resumed.collect(4, 30_000);
    const ids = rest.map((event) => event.id);
    expect(ids).toEqual([3, 4, 5, 6]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(rest.map((event) => event.event)).toEqual([
      'repository.fetching',
      'repository.parsing',
      'graph.building',
      'analysis.completed',
    ]);
    expect(await resumed.nextFrame(5_000)).toBeNull();
  }, 60_000);

  it('replays a completed analysis history and closes', async () => {
    await startRunner();
    const analysisId = await queuedAnalysis();
    await waitForAnalysisCompletion(app, analysisId);

    const stream = await openEvents(analysisId);
    const events = await stream.collect(STAGES.length, 10_000);
    expect(events.map((event) => event.event)).toEqual([...STAGES]);
    expect(events.map((event) => event.id)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(await stream.nextFrame(5_000)).toBeNull();
  }, 60_000);

  it('replays only rows after Last-Event-ID on a completed analysis', async () => {
    await startRunner();
    const analysisId = await queuedAnalysis();
    await waitForAnalysisCompletion(app, analysisId);

    const stream = await openEvents(analysisId, { 'last-event-id': '4' });
    const events = await stream.collect(2, 10_000);
    expect(events.map((event) => event.id)).toEqual([5, 6]);
    expect(await stream.nextFrame(5_000)).toBeNull();
  }, 60_000);

  it('returns 404 as application/problem+json for an unknown id', async () => {
    const response = await app.handle(eventsRequest(crypto.randomUUID()));
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(response.headers.get('vary') ?? '').toContain('x-github-token');
    const body = (await response.json()) as { title: string; status: number; type: string };
    expect(body.status).toBe(404);
    expect(body.type).toBe('https://gitg.xyz/problems/repository-not-found');
    expect(body.title).toBe('Repository Not Found');
  }, 30_000);

  it('removes the subscriber when the request is aborted', async () => {
    const analysisId = await queuedAnalysis();
    const controller = new AbortController();
    const stream = await openEvents(analysisId, {}, controller.signal);
    await stream.nextEvent();
    expect(appService.activeEventSubscribers()).toBe(1);

    controller.abort();
    await waitForSubscribers(0);
  }, 30_000);

  it('keeps delivering later events after the LISTEN connection is terminated', async () => {
    const analysisId = await queuedAnalysis();
    const stream = await openEvents(analysisId);
    await stream.nextEvent();

    const terminated = await database.pool.query<{ terminated: boolean }>(
      'SELECT pg_terminate_backend(pid) AS terminated FROM pg_stat_activity WHERE application_name = $1 AND pid <> pg_backend_pid()',
      [LISTENER_APPLICATION_NAME],
    );
    expect(terminated.rows.some((row) => row.terminated)).toBe(true);
    await waitForLog('analysis events listener reconnected');

    await startRunner();
    const rest = await stream.collect(STAGES.length - 1, 30_000);
    expect(rest.map((event) => event.id)).toEqual([2, 3, 4, 5, 6]);
    expect(await stream.nextFrame(5_000)).toBeNull();
  }, 60_000);

  it('sends heartbeat comments while waiting for live events', async () => {
    const analysisId = await queuedAnalysis();
    const stream = await openEvents(analysisId);
    await stream.nextEvent();

    const heartbeat = await stream.nextFrame(5_000);
    expect(heartbeat?.comment).toBeDefined();
    expect(heartbeat?.event).toBeUndefined();
  }, 30_000);

  it('closes a live stream when its repository turns private', async () => {
    const analysisId = await queuedAnalysis();
    const stream = await openEvents(analysisId);
    await stream.nextEvent();

    await database.pool.query(
      "UPDATE repositories SET private = TRUE WHERE owner = 'mock' AND name = 'gitg'",
    );

    const deadline = Date.now() + 5_000;
    for (;;) {
      const frame = await stream.nextFrame(Math.max(1, deadline - Date.now()));
      if (frame === null) break;
      if (Date.now() >= deadline)
        throw new Error('stream kept emitting after the row turned private');
    }
  }, 30_000);

  it('closes live streams when the service shuts down', async () => {
    const service = createAnalysisService({
      database,
      databaseUrl: TEST_DATABASE_URL,
      repositoryService,
      logger,
      hmacSecret: SECRET,
      workerMode: 'off',
      eventHeartbeatMs: HEARTBEAT_MS,
      queueName: QUEUE_NAME,
    });
    await service.start();
    const scopedApp = createApp({
      env,
      logger,
      checkHealth: () => Promise.resolve({ ok: true, database: 'ok', pgvector: true }),
      repositoryService,
      analysisService: service,
    });

    try {
      const analyze = await scopedApp.handle(analyzeRequest());
      const body = (await analyze.json()) as { data: { analysisId: string } };
      const analysisId = body.data.analysisId;
      createdAnalysisIds.add(analysisId);

      const stream = new SseStream(await scopedApp.handle(eventsRequest(analysisId)));
      await stream.nextEvent();
      expect(service.activeEventSubscribers()).toBe(1);

      await service.stop();

      let closed = false;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        if ((await stream.nextFrame(2_000)) === null) {
          closed = true;
          break;
        }
      }
      expect(closed).toBe(true);
    } finally {
      await service.stop();
    }
  }, 30_000);

  it('documents the event-stream success and problem responses in OpenAPI', async () => {
    const response = await app.handle(new Request('http://localhost/openapi/json'));
    const spec = (await response.json()) as {
      paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
    };
    const operation = spec.paths['/api/v1/analyses/{id}/events']?.get;
    expect(operation).toBeDefined();

    const ok = operation?.responses['200'] as { content?: Record<string, unknown> } | undefined;
    expect(ok?.content?.['text/event-stream']).toBeDefined();

    const notFound = operation?.responses['404'] as
      | { content?: Record<string, unknown> }
      | undefined;
    expect(notFound?.content?.['application/problem+json']).toBeDefined();
  }, 30_000);
});
