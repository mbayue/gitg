import { describe, expect, it } from 'bun:test';
import { createLogger } from '@server/lib/logger';
import { ComputeError, type ComputeJobInput, ComputePool } from '@server/modules/analyses';

const logger = createLogger({ level: 'silent' });

function workerFrom(name: string): Worker {
  return new Worker(new URL(`./fixtures/${name}`, import.meta.url), { env: {} });
}

function job(analysisId: string): ComputeJobInput {
  return {
    analysisId,
    owner: 'mock',
    repo: 'gitg',
    commitSha: '0123456789abcdef0123456789abcdef01234567',
    jobStartedAt: Date.now(),
    parseDeadlineMs: 1_000,
  };
}

describe('compute pool failures', () => {
  it('rejects a job whose thread crashes and completes the next job', async () => {
    const pool = new ComputePool({
      logger,
      createWorker: () => workerFrom('compute-crash.worker.ts'),
    });

    try {
      await pool.start();

      const failure = await pool.run(job('boom')).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ComputeError);
      if (!(failure instanceof ComputeError)) throw new Error('expected a ComputeError');
      expect(failure.code).toBe('ANALYSIS_FAILED');
      expect(failure.transient).toBe(true);

      const result = await pool.run(job('ok'));
      expect(result.body).toEqual(new Uint8Array([1, 2, 3]));
    } finally {
      await pool.stop();
    }
  }, 30_000);

  it('recovers after a worker fails to spawn before it is ready', async () => {
    let spawns = 0;
    const pool = new ComputePool({
      logger,
      createWorker: () => {
        spawns += 1;
        return workerFrom(
          spawns === 1 ? 'compute-spawn-fail.worker.ts' : 'compute-crash.worker.ts',
        );
      },
    });

    try {
      const failure = await pool.run(job('ok')).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ComputeError);
      if (!(failure instanceof ComputeError)) throw new Error('expected a ComputeError');
      expect(failure.code).toBe('ANALYSIS_FAILED');
      expect(failure.transient).toBe(true);

      const result = await pool.run(job('ok'));
      expect(result.body).toEqual(new Uint8Array([1, 2, 3]));
    } finally {
      await pool.stop();
    }
  }, 30_000);

  it('fails a thread that never reports ready and spawns a fresh one for the next job', async () => {
    let spawns = 0;
    const pool = new ComputePool({
      logger,
      readinessTimeoutMs: 150,
      createWorker: () => {
        spawns += 1;
        return workerFrom(
          spawns === 1 ? 'compute-not-ready.worker.ts' : 'compute-crash.worker.ts',
        );
      },
    });

    try {
      const failure = await pool.run(job('ok')).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ComputeError);
      if (!(failure instanceof ComputeError)) throw new Error('expected a ComputeError');
      expect(failure.code).toBe('ANALYSIS_FAILED');
      expect(failure.transient).toBe(true);

      const result = await pool.run(job('ok'));
      expect(result.body).toEqual(new Uint8Array([1, 2, 3]));
    } finally {
      await pool.stop();
    }
  }, 30_000);

  it('rejects a pending spawn when stop() is called before ready', async () => {
    const pool = new ComputePool({
      logger,
      readinessTimeoutMs: 5_000,
      createWorker: () => workerFrom('compute-not-ready.worker.ts'),
    });

    const starting = pool.start().catch((error: unknown) => error);
    await Bun.sleep(50);
    await pool.stop();

    const failure = await starting;
    expect(failure).toBeInstanceOf(ComputeError);
    if (!(failure instanceof ComputeError)) throw new Error('expected a ComputeError');
    expect(failure.code).toBe('ANALYSIS_CANCELLED');
  }, 30_000);
});
