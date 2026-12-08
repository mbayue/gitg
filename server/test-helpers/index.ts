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

export interface AnalysisPollPayload {
  readonly id: string;
  readonly status: string;
  readonly stage: string;
  readonly errorCode: string | null;
  readonly [key: string]: unknown;
}

export interface WaitForAnalysisOptions {
  readonly timeoutMs?: number;
  readonly intervalMs?: number;
  readonly token?: string;
}

/**
 * Shared integration-test helper: poll `GET /analyses/:id` until the analysis
 * settles. Later fan-out tickets reuse it instead of hardcoding their own wait
 * loops.
 */
export async function waitForAnalysisCompletion(
  app: { handle(request: Request): Promise<Response> },
  analysisId: string,
  options: WaitForAnalysisOptions = {},
): Promise<AnalysisPollPayload> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const intervalMs = options.intervalMs ?? 25;
  const deadline = Date.now() + timeoutMs;
  const headers: Record<string, string> = {};
  if (options.token !== undefined) headers['x-github-token'] = options.token;

  let last: AnalysisPollPayload | undefined;
  while (Date.now() < deadline) {
    const response = await app.handle(
      new Request(`http://localhost/api/v1/analyses/${analysisId}`, { headers }),
    );
    if (response.status === 404) {
      throw new Error(`Analysis ${analysisId} was not found (HTTP 404).`);
    }
    if (response.status === 200) {
      const body = (await response.json()) as { data: AnalysisPollPayload };
      last = body.data;
      if (last.status === 'completed') return last;
      if (last.status === 'failed' || last.status === 'cancelled') {
        throw new Error(
          `Analysis ${analysisId} settled as ${last.status} (${last.errorCode ?? 'no code'}).`,
        );
      }
    }
    await Bun.sleep(intervalMs);
  }

  throw new Error(
    `Analysis ${analysisId} did not complete within ${timeoutMs}ms (last status: ${last?.status ?? 'unknown'}).`,
  );
}
