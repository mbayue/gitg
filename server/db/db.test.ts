import { beforeAll, describe, expect, test } from 'bun:test';
import { checkDatabaseHealth, createDatabase, runMigrations } from './index';

const TEST_DATABASE_URL =
  Bun.env.TEST_DATABASE_URL ??
  Bun.env.DATABASE_URL ??
  'postgresql://gitg:gitg@localhost:5432/gitg_test';

let scratchCounter = 0;

async function withScratchDatabase(run: (databaseUrl: string) => Promise<void>): Promise<void> {
  const admin = createDatabase(TEST_DATABASE_URL);
  const databaseName = `gitg_test_scratch_${process.pid}_${scratchCounter++}`;

  try {
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    const scratchUrl = new URL(TEST_DATABASE_URL);
    scratchUrl.pathname = `/${databaseName}`;

    await run(scratchUrl.toString());
  } finally {
    await admin.pool.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin.close();
  }
}

beforeAll(async () => {
  await runMigrations(TEST_DATABASE_URL);
});

describe('createDatabase', () => {
  test('opens a working pool and closes it cleanly', async () => {
    const database = createDatabase(TEST_DATABASE_URL);

    const result = await database.pool.query<{ value: number }>('SELECT 1 AS value');
    expect(result.rows[0]?.value).toBe(1);

    await database.close();

    await expect(database.pool.query('SELECT 1')).rejects.toThrow();
  });
});

describe('runMigrations', () => {
  test('applies the initial migration to a fresh database and is idempotent', async () => {
    await withScratchDatabase(async (databaseUrl) => {
      await runMigrations(databaseUrl);

      const database = createDatabase(databaseUrl);

      try {
        const vector = await database.pool.query<{ extname: string }>(
          "SELECT extname FROM pg_extension WHERE extname = 'vector'",
        );
        expect(vector.rows).toHaveLength(1);

        const applied = await database.pool.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations',
        );
        expect(applied.rows[0]?.count).toBe('1');
      } finally {
        await database.close();
      }

      await runMigrations(databaseUrl);

      const rerun = createDatabase(databaseUrl);

      try {
        const applied = await rerun.pool.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations',
        );
        expect(applied.rows[0]?.count).toBe('1');
      } finally {
        await rerun.close();
      }
    });
  });
});

describe('checkDatabaseHealth', () => {
  test('reports PostgreSQL and pgvector ready on a migrated database', async () => {
    const database = createDatabase(TEST_DATABASE_URL);

    try {
      await expect(checkDatabaseHealth(database.pool)).resolves.toEqual({
        ok: true,
        database: 'ok',
        pgvector: true,
      });
    } finally {
      await database.close();
    }
  });

  test('reports pgvector unavailable before migrations run', async () => {
    await withScratchDatabase(async (databaseUrl) => {
      const database = createDatabase(databaseUrl);

      try {
        await expect(checkDatabaseHealth(database.pool)).resolves.toEqual({
          ok: true,
          database: 'ok',
          pgvector: false,
        });
      } finally {
        await database.close();
      }
    });
  });

  test('returns a typed failure without leaking connection details when PostgreSQL is unreachable', async () => {
    const unreachableUrl = 'postgresql://gitg:sup3r-s3cret-pw@127.0.0.1:59999/gitg_test';
    const database = createDatabase(unreachableUrl);

    try {
      const health = await checkDatabaseHealth(database.pool);

      expect(health).toEqual({
        ok: false,
        database: 'error',
        pgvector: false,
        reason: expect.any(String),
      });

      if (health.ok) {
        throw new Error('Expected the database health check to fail');
      }

      expect(health.reason.length).toBeGreaterThan(0);

      const serialized = JSON.stringify(health);
      expect(serialized).not.toContain('sup3r-s3cret-pw');
      expect(serialized).not.toContain('127.0.0.1');
      expect(serialized).not.toContain('59999');
      expect(serialized).not.toContain('postgresql://');
      expect(health.reason).not.toContain(' at ');
    } finally {
      await database.close();
    }
  });
});
