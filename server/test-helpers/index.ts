import type { DestinationStream } from 'pino';

/**
 * Single source of truth for the integration-test database URL. Tests never
 * fall back to `DATABASE_URL` (which may be the application database `gitg`):
 * they read `TEST_DATABASE_URL` and otherwise use the dedicated `gitg_test`
 * default so a missing variable can never run migrations or scratch-database
 * `DROP`s against application data.
 */
export function resolveTestDatabaseUrl(): string {
  return process.env.TEST_DATABASE_URL ?? 'postgresql://gitg:gitg@localhost:5432/gitg_test';
}

export interface LogCapture {
  readonly destination: DestinationStream;
  entries: () => Array<Record<string, unknown>>;
}

/**
 * Captures pino JSON lines in memory so tests can assert on structured
 * diagnostics without a file or console sink.
 */
export function captureLogs(): LogCapture {
  const chunks: string[] = [];

  return {
    destination: {
      write(chunk: string) {
        chunks.push(chunk);
      },
    },
    entries() {
      return chunks
        .join('')
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    },
  };
}
