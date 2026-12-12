import type { ParserEngine } from '@server/engines/parser';
import { ApiProblemError } from '@server/lib/http/problem';
import type { RepositoryService } from '@server/modules/repositories';
import type {
  ComputeDiagnostic,
  ComputeJobInput,
  ComputeRequestMessage,
  ComputeWorkerMessage,
} from './compute-protocol';
import { loadProductionParserInput } from './wasm-loader';

interface WorkerScope {
  onmessage: ((event: MessageEvent<ComputeRequestMessage>) => void) | null;
  postMessage(message: ComputeWorkerMessage, transfer?: ArrayBuffer[]): void;
}

const scope = globalThis as unknown as WorkerScope;

let enginePromise: Promise<ParserEngine> | undefined;

function getEngine(): Promise<ParserEngine> {
  enginePromise ??= (async () => {
    const [parser, wasm] = await Promise.all([
      import('@server/engines/parser'),
      loadProductionParserInput(),
    ]);
    return parser.createParserEngine(wasm.input);
  })().catch((error: unknown) => {
    enginePromise = undefined;
    throw error;
  });
  return enginePromise;
}

let repositoryServicePromise: Promise<RepositoryService> | undefined;

/**
 * One repositories service per worker thread, so its client instance (and the
 * mock scenario attempt counter with it) survives `pg-boss` retries of the
 * same job instead of resetting per attempt. The service's ticket flag is
 * constant for a worker because each analysis service owns its own pool.
 */
function getRepositoryService(enableMockScenarios: boolean): Promise<RepositoryService> {
  repositoryServicePromise ??= (async () => {
    const repositories = await import('@server/modules/repositories');
    return repositories.createRepositoryService({
      hmacSecret: 'compute-worker-scope',
      // Scenarios are enabled only by test wiring, which is offline: any
      // repository other than the mock fixtures must fail instead of reaching
      // GitHub from the worker.
      ...(enableMockScenarios
        ? {
            enableMockScenarios: true,
            fetch: (async () => {
              throw new Error('Unexpected GitHub request from a test-mode compute worker');
            }) as unknown as typeof fetch,
          }
        : {}),
    });
  })().catch((error: unknown) => {
    repositoryServicePromise = undefined;
    throw error;
  });
  return repositoryServicePromise;
}

function errorCode(status: number): string {
  switch (status) {
    case 401:
      return 'GITHUB_UNAUTHORIZED';
    case 403:
      return 'REPO_FORBIDDEN';
    case 404:
      return 'REPO_NOT_FOUND';
    case 413:
      return 'REPO_TOO_LARGE';
    case 422:
      return 'REPO_INVALID';
    case 429:
      return 'GITHUB_RATE_LIMITED';
    case 500:
    case 502:
    case 503:
      return 'GITHUB_UNAVAILABLE';
    case 504:
      return 'GITHUB_TIMEOUT';
    default:
      return 'ANALYSIS_FAILED';
  }
}

/**
 * Only a GitHub 5xx/429 (the client maps network and timeout failures to 502
 * and 504) is transient. Parser, graph and gzip exceptions are corrupt-input
 * failures, so an unknown error is permanent.
 */
function classify(error: unknown): { readonly code: string; readonly transient: boolean } {
  if (error instanceof ApiProblemError) {
    const status = error.status;
    return {
      code: errorCode(status),
      transient: status === 429 || status >= 500,
    };
  }
  return { code: 'ANALYSIS_FAILED', transient: false };
}

async function runJob(job: ComputeJobInput): Promise<void> {
  const [graphEngine, repositoryService] = await Promise.all([
    import('@server/engines/graph'),
    getRepositoryService(job.enableMockScenarios === true),
  ]);

  scope.postMessage({
    type: 'stage',
    analysisId: job.analysisId,
    stage: 'repository.fetching',
  });

  const snapshot = await repositoryService.getSnapshot({
    owner: job.owner,
    repo: job.repo,
    ref: job.commitSha,
    ...(job.token !== undefined ? { token: job.token } : {}),
  });

  scope.postMessage({
    type: 'stage',
    analysisId: job.analysisId,
    stage: 'repository.parsing',
  });

  const engine = await getEngine();
  const files = [...snapshot.files.values()];
  const parsed = await engine.parseSnapshot(
    files.map((file) => ({ path: file.path, content: file.content })),
    { deadline: job.jobStartedAt + job.parseDeadlineMs },
  );

  scope.postMessage({
    type: 'stage',
    analysisId: job.analysisId,
    stage: 'graph.building',
  });

  const result = graphEngine.buildGraph({
    repository: { owner: job.owner, name: job.repo },
    files: files.map((file) => ({
      path: file.path,
      size: file.size,
      fileClass: file.fileClass,
    })),
    parsed,
    ...(job.graphLimits !== undefined ? { limits: job.graphLimits } : {}),
  });

  let folders = 0;
  result.graph.forEachNode((_key, attributes) => {
    if (attributes.kind === 'folder') folders += 1;
  });

  const diagnostics: ComputeDiagnostic[] = [
    ...parsed.diagnostics.map((diagnostic) => ({
      path: diagnostic.path,
      code: diagnostic.code,
      message: diagnostic.message,
    })),
    ...result.diagnostics.map((diagnostic) => ({
      path: diagnostic.path,
      code: diagnostic.code,
      message: diagnostic.message,
    })),
  ];

  const truncated = parsed.truncated || snapshot.truncated || result.truncated;
  // Build the endpoint body in the worker so the API can serve the stored
  // bytes verbatim: `graph` is embedded as the already-serialized JSON.
  const body = `{"analysisId":${JSON.stringify(job.analysisId)},"sha":${JSON.stringify(job.commitSha)},"truncated":${truncated},"graph":${result.serialized}}`;
  const gzip = Bun.gzipSync(body);
  const bytes = gzip instanceof Uint8Array ? gzip : new Uint8Array(gzip);
  scope.postMessage(
    {
      type: 'result',
      analysisId: job.analysisId,
      body: bytes,
      counts: {
        files: snapshot.indexedFiles,
        folders,
        nodes: result.graph.order,
        edges: result.graph.size,
      },
      packages: parsed.packages,
      dependencies: parsed.dependencies,
      diagnostics,
      truncated,
    },
    [bytes.buffer],
  );
}

// Install the handler before any asynchronous work so no message is dropped.
scope.onmessage = (event): void => {
  const message = event.data;
  if (message.type !== 'run') return;
  runJob(message.job).catch((error: unknown) => {
    const { code, transient } = classify(error);
    scope.postMessage({ type: 'error', analysisId: message.job.analysisId, code, transient });
  });
};

scope.postMessage({
  type: 'ready',
  mainThread: Bun.isMainThread,
  envKeys: Object.keys(process.env),
});

// Warm the one long-lived parser engine so the first job does not pay init.
void getEngine().catch(() => {
  enginePromise = undefined;
});
