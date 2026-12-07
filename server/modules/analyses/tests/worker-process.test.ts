import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { createDatabase, type Database, runMigrations } from '@server/db';
import { createLogger } from '@server/lib/logger';
import { type AnalysisService, createAnalysisService } from '@server/modules/analyses';
import { createRepositoryService, type RepositoryService } from '@server/modules/repositories';
import {
  captureLogs,
  resolveTestDatabaseUrl,
  waitForAnalysisCompletion,
} from '@server/test-helpers';
import { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';

const TEST_DATABASE_URL = resolveTestDatabaseUrl();
const SECRET = 'worker-process-hmac-secret-at-least-32-chars';
const ENCRYPTION_KEY = 'worker-process-encryption-key-at-least-32-chars';
const QUEUE_NAME = `analysis_worker_${randomUUID().replaceAll('-', '').slice(0, 12)}`;

const TEST_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_DATABASE_URL,
  CORS_ORIGINS: 'http://allowed.test',
  LOG_LEVEL: 'error',
  RATE_LIMIT_MAX: '10000',
  ANALYZE_RATE_LIMIT_MAX: '10000',
  ANALYZE_RATE_LIMIT_WINDOW_MS: '3600000',
  WORKER_MODE: 'off',
  TOKEN_HMAC_SECRET: SECRET,
  TOKEN_ENCRYPTION_KEY: ENCRYPTION_KEY,
} as const;

let database: Database;
let logger: Logger;
let repositoryService: RepositoryService;
let appService: AnalysisService;
let app: ReturnType<typeof createApp>;
let worker: Bun.Subprocess | null = null;
let workerOutput: LineCollector | null = null;

function request(path: string, init?: RequestInit): Request {
  return new Request(`http://localhost${path}`, init);
}

function analyzeRequest(): Request {
  return request('/api/v1/repositories/mock/gitg/analyze', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
}

function outputStream(value: unknown): ReadableStream<Uint8Array> | null {
  return value instanceof ReadableStream ? (value as ReadableStream<Uint8Array>) : null;
}

async function readAll(value: unknown): Promise<string> {
  const stream = outputStream(value);
  if (stream === null) return '';
  return await new Response(stream).text();
}

async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Collects a subprocess's stdout lines in the background so a test can wait
 * for a readiness message without blocking later output, and can dump the log
 * on failure.
 */
class LineCollector {
  readonly lines: string[] = [];
  readonly #waiters: Array<{
    needle: string;
    resolve: () => void;
    reject: (error: Error) => void;
  }> = [];
  #closed = false;

  constructor(stream: ReadableStream<Uint8Array> | null) {
    if (stream !== null) void this.#read(stream);
  }

  async #read(stream: ReadableStream<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of stream) {
      buffer += decoder.decode(chunk, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        this.#push(line);
        newline = buffer.indexOf('\n');
      }
    }
    if (buffer.length > 0) this.#push(buffer);
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) {
      waiter.reject(new Error(`process closed before logging "${waiter.needle}"\n${this.text()}`));
    }
  }

  #push(line: string): void {
    this.lines.push(line);
    for (const waiter of [...this.#waiters]) {
      if (!line.includes(waiter.needle)) continue;
      this.#waiters.splice(this.#waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
  }

  text(): string {
    return this.lines.join('\n');
  }

  waitFor(needle: string, timeoutMs: number): Promise<void> {
    if (this.lines.some((line) => line.includes(needle))) return Promise.resolve();
    if (this.#closed) {
      return Promise.reject(new Error(`process closed before logging "${needle}"\n${this.text()}`));
    }
    return withTimeout(
      new Promise<void>((resolve, reject) => {
        this.#waiters.push({ needle, resolve, reject });
      }),
      timeoutMs,
      `process did not log "${needle}" within ${timeoutMs}ms\n${this.text()}`,
    );
  }
}

function workerEnv(
  overrides: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.TOKEN_HMAC_SECRET;
  delete env.TOKEN_ENCRYPTION_KEY;
  delete env.WORKER_MODE;
  delete env.ANALYSIS_QUEUE_NAME;
  return {
    ...env,
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL,
    CORS_ORIGINS: 'http://allowed.test',
    LOG_LEVEL: 'info',
    TOKEN_HMAC_SECRET: SECRET,
    TOKEN_ENCRYPTION_KEY: ENCRYPTION_KEY,
    ANALYSIS_QUEUE_NAME: QUEUE_NAME,
    ...overrides,
  };
}

function spawnWorker(env: Record<string, string | undefined>): Bun.Subprocess {
  return Bun.spawn({
    cmd: [process.execPath, 'server/worker.ts'],
    cwd: process.cwd(),
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

async function removeQueue(): Promise<void> {
  const boss = new PgBoss({ connectionString: TEST_DATABASE_URL, schema: 'pgboss' });
  boss.on('error', () => undefined);
  await boss.start();
  try {
    await boss.unschedule(`${QUEUE_NAME}_cleanup`).catch(() => undefined);
    await boss.deleteQueue(`${QUEUE_NAME}_cleanup`).catch(() => undefined);
    await boss.deleteQueue(QUEUE_NAME).catch(() => undefined);
  } finally {
    await boss.stop({ graceful: true }).catch(() => undefined);
  }
}

beforeAll(async () => {
  await runMigrations(TEST_DATABASE_URL);

  const env = parseEnv(TEST_ENV);
  logger = createLogger({ level: 'error', destination: captureLogs().destination });
  database = createDatabase(TEST_DATABASE_URL, { logger });
  repositoryService = createRepositoryService({ hmacSecret: SECRET, logger });

  appService = createAnalysisService({
    database,
    databaseUrl: TEST_DATABASE_URL,
    repositoryService,
    logger,
    hmacSecret: SECRET,
    tokenEncryptionKey: ENCRYPTION_KEY,
    workerMode: 'off',
    queueName: QUEUE_NAME,
    cleanupSchedule: false,
  });
  await appService.start();

  app = createApp({
    env,
    logger,
    checkHealth: () => Promise.resolve({ ok: true, database: 'ok', pgvector: true }),
    repositoryService,
    analysisService: appService,
  });

  worker = spawnWorker(workerEnv({}));
  workerOutput = new LineCollector(outputStream(worker.stdout));
  const workerErrors = new LineCollector(outputStream(worker.stderr));

  await workerOutput.waitFor('analysis worker ready', 30_000).catch((error: unknown) => {
    throw new Error(`${String(error)}\n${workerErrors.text()}`);
  });
}, 90_000);

afterAll(async () => {
  if (worker !== null) {
    worker.kill();
    await Promise.race([worker.exited, Bun.sleep(10_000)]);
    if (worker.exitCode === null) worker.kill('SIGKILL');
  }
  await appService.stop();
  await removeQueue();
  await database.close();
}, 30_000);

describe('separate worker process', () => {
  it('completes an analysis in the worker and streams its stages to an API subscriber', async () => {
    const cleanup = async (): Promise<void> => {
      await database.pool.query(
        'TRUNCATE TABLE analyses, repositories, analysis_events, graph_snapshots RESTART IDENTITY CASCADE',
      );
    };
    await cleanup();

    const analyze = await app.handle(analyzeRequest());
    expect(analyze.status).toBe(202);
    const analyzeBody = (await analyze.json()) as { data: { analysisId: string } };
    const analysisId = analyzeBody.data.analysisId;

    // The API has no inline consumer; only the spawned worker can complete it.
    const events = await app.handle(request(`/api/v1/analyses/${analysisId}/events`));
    expect(events.status).toBe(200);
    expect(events.headers.get('content-type')).toBe('text/event-stream');

    const stream = await withTimeout(events.text(), 60_000, 'SSE stream did not finish');
    const stages = stream
      .split('\n')
      .filter((line) => line.startsWith('event: '))
      .map((line) => line.slice('event: '.length).trim());

    expect(stages).toEqual([
      'analysis.queued',
      'analysis.started',
      'repository.fetching',
      'repository.parsing',
      'graph.building',
      'analysis.completed',
    ]);

    const analysis = await waitForAnalysisCompletion(app, analysisId, { timeoutMs: 60_000 });
    expect(analysis.status).toBe('completed');
  }, 90_000);
});

describe('worker startup secrets', () => {
  it('fails without TOKEN_HMAC_SECRET, naming it and not the provided encryption key', async () => {
    const providedKey = 'worker-spawn-encryption-key-value-1234567890';
    const proc = spawnWorker(
      workerEnv({ TOKEN_HMAC_SECRET: undefined, TOKEN_ENCRYPTION_KEY: providedKey }),
    );
    const [code, stdout, stderr] = await Promise.all([
      proc.exited,
      readAll(proc.stdout),
      readAll(proc.stderr),
    ]);
    const output = `${stdout}\n${stderr}`;

    expect(code).not.toBe(0);
    expect(output).toContain('TOKEN_HMAC_SECRET');
    expect(output).not.toContain(providedKey);
  }, 30_000);

  it('fails without TOKEN_ENCRYPTION_KEY, naming it and not the provided HMAC secret', async () => {
    const providedSecret = 'worker-spawn-hmac-secret-value-1234567890';
    const proc = spawnWorker(
      workerEnv({ TOKEN_HMAC_SECRET: providedSecret, TOKEN_ENCRYPTION_KEY: undefined }),
    );
    const [code, stdout, stderr] = await Promise.all([
      proc.exited,
      readAll(proc.stdout),
      readAll(proc.stderr),
    ]);
    const output = `${stdout}\n${stderr}`;

    expect(code).not.toBe(0);
    expect(output).toContain('TOKEN_ENCRYPTION_KEY');
    expect(output).not.toContain(providedSecret);
  }, 30_000);
});
