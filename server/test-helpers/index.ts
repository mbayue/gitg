import type { DestinationStream } from 'pino';

/**
 * Single source of truth for the integration-test database URL. Every suite
 * resolves the same default so CI and local runs cannot drift between host
 * ports (historically `5432` in one suite and `5433` in another).
 */
export function resolveTestDatabaseUrl(): string {
  return (
    process.env.TEST_DATABASE_URL ??
    process.env.DATABASE_URL ??
    'postgresql://gitg:gitg@localhost:5432/gitg_test'
  );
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
