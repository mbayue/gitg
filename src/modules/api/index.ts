import type {
  AnalysisFile,
  AnalysisView,
  ProblemDetails,
  PullRequest,
  RepositoryChanges,
  RepositoryDetail,
  RepositoryFile,
  RepositoryHistory,
  RepositoryListResponse,
  RevisionKind,
  RevisionList,
  StoredGraphBody,
  SuccessEnvelope,
} from '@/api/contracts';

/**
 * The one HTTP entry point for the frontend. Every call is same-origin (Vite
 * proxies in development, the server serves the app in production) and sends
 * the GitHub token only as a request header.
 */

/** Header the server reads for a caller-supplied GitHub token. */
export const GITHUB_TOKEN_HEADER = 'x-github-token';

export interface RequestOptions {
  /** In-memory GitHub token; travels in a header, never in the URL. */
  readonly token?: string | null;
  readonly signal?: AbortSignal;
}

/**
 * A calm, user-facing failure. `code` is a stable problem type (or a synthetic
 * one for transport failures); `message` is written for a person. Raw server
 * text and upstream bodies never reach either field.
 */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryAfterSeconds: number | null;

  constructor(code: string, status: number, message: string, retryAfterSeconds: number | null) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Synthetic problem codes for failures that never reached the server. */
export const NETWORK_PROBLEM = 'https://gitg.xyz/problems/network-unreachable';
export const UNEXPECTED_PROBLEM = 'https://gitg.xyz/problems/unexpected-response';

export const REPOSITORY_NOT_FOUND_PROBLEM = 'https://gitg.xyz/problems/repository-not-found';
export const REVISION_NOT_FOUND_PROBLEM = 'https://gitg.xyz/problems/revision-not-found';
export const PULL_NOT_FOUND_PROBLEM = 'https://gitg.xyz/problems/pull-request-not-found';
export const HISTORY_TOO_LARGE_PROBLEM = 'https://gitg.xyz/problems/history-too-large';
export const ANALYZE_QUOTA_EXCEEDED_PROBLEM = 'https://gitg.xyz/problems/analyze-quota-exceeded';
export const ANALYSIS_QUEUE_FULL_PROBLEM = 'https://gitg.xyz/problems/analysis-queue-full';
export const ANALYSIS_NOT_FOUND_PROBLEM = 'https://gitg.xyz/problems/analysis-not-found';
export const EVENT_STREAM_LIMIT_PROBLEM = 'https://gitg.xyz/problems/event-stream-limit-exceeded';
export const PRIVATE_ANALYSIS_UNAVAILABLE_PROBLEM =
  'https://gitg.xyz/problems/private-analysis-unavailable';
export const COMMIT_PREFIX_AMBIGUOUS_PROBLEM = 'https://gitg.xyz/problems/commit-prefix-ambiguous';
export const ASK_RATE_LIMITED_PROBLEM = 'https://gitg.xyz/problems/ask-rate-limited';
export const ASK_UNAVAILABLE_PROBLEM = 'https://gitg.xyz/problems/ask-unavailable';
export const ASK_UPSTREAM_FAILURE_PROBLEM = 'https://gitg.xyz/problems/ask-upstream-failure';

/** A stable problem class the screens act on; never derived from server text. */
export type ProblemKind =
  | 'repository-not-found'
  | 'revision-not-found'
  | 'pull-request-not-found'
  | 'analysis-unavailable'
  | 'rate-limit'
  | 'queue-full'
  | 'stream-limit'
  | 'private-disabled'
  | 'commit-prefix-ambiguous'
  | 'ask-unavailable'
  | 'ask-upstream'
  | 'network'
  | 'unknown';

/**
 * Classifies a problem by its type URI, falling back to the status. The screens
 * branch on this rather than on `detail`, so no upstream text reaches them.
 */
export function problemKind(type: string | undefined, status: number): ProblemKind {
  switch (type) {
    case REPOSITORY_NOT_FOUND_PROBLEM:
      return 'repository-not-found';
    case REVISION_NOT_FOUND_PROBLEM:
      return 'revision-not-found';
    case PULL_NOT_FOUND_PROBLEM:
      return 'pull-request-not-found';
    case ANALYZE_QUOTA_EXCEEDED_PROBLEM:
      return 'rate-limit';
    case EVENT_STREAM_LIMIT_PROBLEM:
      return 'stream-limit';
    case ANALYSIS_QUEUE_FULL_PROBLEM:
      return 'queue-full';
    case ANALYSIS_NOT_FOUND_PROBLEM:
      return 'analysis-unavailable';
    case PRIVATE_ANALYSIS_UNAVAILABLE_PROBLEM:
      return 'private-disabled';
    case COMMIT_PREFIX_AMBIGUOUS_PROBLEM:
      return 'commit-prefix-ambiguous';
    case ASK_UNAVAILABLE_PROBLEM:
      return 'ask-unavailable';
    case ASK_UPSTREAM_FAILURE_PROBLEM:
      return 'ask-upstream';
    case NETWORK_PROBLEM:
      return 'network';
    default:
      break;
  }
  if (status === 404) return 'analysis-unavailable';
  if (status === 429) return 'rate-limit';
  return 'unknown';
}

const GENERIC_PROBLEM_MESSAGE =
  'That request could not be completed. Check the details and try again.';

const PROBLEM_MESSAGES: Readonly<Record<string, string>> = {
  [HISTORY_TOO_LARGE_PROBLEM]: 'They are too many, or GitHub took too long to send them.',
  'https://gitg.xyz/problems/repository-not-found':
    'That repository was not found. Check the spelling, or add a GitHub token if it is private.',
  [REVISION_NOT_FOUND_PROBLEM]:
    'This repository has no branch, tag or commit with that name. Check the spelling.',
  [PULL_NOT_FOUND_PROBLEM]: 'This repository has no pull request with that number.',
  'https://gitg.xyz/problems/analyze-quota-exceeded':
    'Too many analyses from this network right now. Try again shortly.',
  'https://gitg.xyz/problems/analysis-queue-full':
    'The analysis queue is full. This is temporary; try again in a moment.',
  'https://gitg.xyz/problems/analysis-not-found':
    'This analysis is no longer available. It may have expired, or it may belong to a private repository.',
  'https://gitg.xyz/problems/event-stream-limit-exceeded':
    'Too many live analyses are open in this browser. Close another one and try again.',
  'https://gitg.xyz/problems/private-analysis-unavailable':
    'Private-repository analysis is not enabled here.',
  [COMMIT_PREFIX_AMBIGUOUS_PROBLEM]:
    'Multiple saved commits match that prefix. Use the full commit SHA.',
  [NETWORK_PROBLEM]: 'Could not reach the server. Check your connection and try again.',
  [UNEXPECTED_PROBLEM]: 'The server sent something unexpected. Try again in a moment.',
  [ASK_RATE_LIMITED_PROBLEM]:
    'Ask has answered as many questions as it can right now. Try again when the quota resets.',
  [ASK_UNAVAILABLE_PROBLEM]: 'Ask is not available right now. The rest of the summary still works.',
  [ASK_UPSTREAM_FAILURE_PROBLEM]:
    'Ask could not finish that answer. Try the question again in a moment.',
};

/**
 * Maps a problem type to a calm message. Unknown types fall back to a generic
 * sentence keyed by status class, so an unfamiliar server error is still
 * readable and never echoes upstream text.
 */
export function problemMessage(type: string | undefined, status: number): string {
  // `type` is server-supplied, so look it up as an own key only: a type such as
  // constructor must never resolve to an inherited member.
  if (type !== undefined && Object.hasOwn(PROBLEM_MESSAGES, type)) {
    return PROBLEM_MESSAGES[type] ?? GENERIC_PROBLEM_MESSAGE;
  }
  if (status === 404) {
    return 'This analysis is no longer available. It may have expired, or it may belong to a private repository.';
  }
  if (status === 429) return 'Too many requests right now. Try again shortly.';
  if (status >= 500) return 'The server had a problem. Try again in a moment.';
  return GENERIC_PROBLEM_MESSAGE;
}

/**
 * Reads `Retry-After` as whole seconds, accepting either the delay-seconds and
 * HTTP-date forms. An unreadable value yields `null`, never an invented delay.
 */
export function parseRetryAfterHeader(header: string | null, now = Date.now()): number | null {
  if (header === null) return null;
  const trimmed = header.trim();
  if (trimmed.length === 0) return null;

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isSafeInteger(seconds) ? seconds : null;
  }

  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return null;
  return Math.max(0, Math.ceil((date - now) / 1000));
}

async function toApiError(response: Response): Promise<ApiError> {
  const retryAfterSeconds = parseRetryAfterHeader(response.headers.get('retry-after'));

  if ((response.headers.get('content-type') ?? '').includes('application/problem+json')) {
    const problem = (await response.json().catch(() => null)) as ProblemDetails | null;
    const type = problem?.type;
    return new ApiError(
      type ?? UNEXPECTED_PROBLEM,
      response.status,
      problemMessage(type, response.status),
      retryAfterSeconds,
    );
  }

  return new ApiError(
    UNEXPECTED_PROBLEM,
    response.status,
    problemMessage(UNEXPECTED_PROBLEM, response.status),
    retryAfterSeconds,
  );
}

function requestHeaders(token: string | null | undefined, hasBody: boolean): HeadersInit {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (hasBody) headers['content-type'] = 'application/json';
  if (token !== null && token !== undefined && token.length > 0) {
    headers[GITHUB_TOKEN_HEADER] = token;
  }
  return headers;
}

async function send(path: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, signal === undefined ? init : { ...init, signal });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError(NETWORK_PROBLEM, 0, problemMessage(NETWORK_PROBLEM, 0), null);
  }

  if (!response.ok) throw await toApiError(response);
  return response;
}

export async function getSavedRepository(
  owner: string,
  repo: string,
  commit: string | undefined,
  options: RequestOptions = {},
): Promise<SuccessEnvelope<RepositoryDetail>> {
  const response = await send(
    `/api/v1/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}?saved=${encodeURIComponent(commit ?? 'latest')}`,
    { method: 'GET', headers: requestHeaders(options.token, false) },
    options.signal,
  );
  return (await response.json()) as SuccessEnvelope<RepositoryDetail>;
}

/** `GET /api/v1/repositories/:owner/:repo/revisions` — what can be opened instead. */
export async function listRevisions(
  owner: string,
  repo: string,
  query: { readonly kind: RevisionKind; readonly startsWith?: string; readonly from?: string },
  options: RequestOptions = {},
): Promise<SuccessEnvelope<RevisionList>> {
  const response = await send(
    `/api/v1/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/revisions?${new URLSearchParams(query)}`,
    { method: 'GET', headers: requestHeaders(options.token, false) },
    options.signal,
  );
  return (await response.json()) as SuccessEnvelope<RevisionList>;
}

/** `GET /api/v1/repositories/:owner/:repo/pulls/:number` — a pull request and its two commits. */
export async function getPullRequest(
  owner: string,
  repo: string,
  number: number,
  options: RequestOptions = {},
): Promise<SuccessEnvelope<PullRequest>> {
  const response = await send(
    `/api/v1/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}`,
    { method: 'GET', headers: requestHeaders(options.token, false) },
    options.signal,
  );
  return (await response.json()) as SuccessEnvelope<PullRequest>;
}

/** `GET /api/v1/repositories/:owner/:repo/changes` — what is different at `head`. */
export async function compareRevisions(
  owner: string,
  repo: string,
  query: { readonly base: string; readonly head: string },
  options: RequestOptions = {},
): Promise<SuccessEnvelope<RepositoryChanges>> {
  const response = await send(
    `/api/v1/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/changes?${new URLSearchParams(query)}`,
    { method: 'GET', headers: requestHeaders(options.token, false) },
    options.signal,
  );
  return (await response.json()) as SuccessEnvelope<RepositoryChanges>;
}

/** `GET /api/v1/repositories/:owner/:repo/history` — what the 90 days up to `head` changed. */
export async function getRepositoryHistory(
  owner: string,
  repo: string,
  head: string,
  options: RequestOptions = {},
): Promise<SuccessEnvelope<RepositoryHistory>> {
  const response = await send(
    `/api/v1/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/history?${new URLSearchParams({ head })}`,
    { method: 'GET', headers: requestHeaders(options.token, false) },
    options.signal,
  );
  return (await response.json()) as SuccessEnvelope<RepositoryHistory>;
}

/** `GET /api/v1/repositories/:owner/:repo/files?path=` — one file at a commit nobody analyzed. */
export async function getRepositoryFile(
  owner: string,
  repo: string,
  query: { readonly ref: string; readonly path: string },
  options: RequestOptions = {},
): Promise<SuccessEnvelope<RepositoryFile>> {
  const response = await send(
    `/api/v1/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/files?${new URLSearchParams(query)}`,
    { method: 'GET', headers: requestHeaders(options.token, false) },
    options.signal,
  );
  return (await response.json()) as SuccessEnvelope<RepositoryFile>;
}

/** `GET /api/v1/repositories` — public repositories with a completed analysis. */
export async function listRepositories(
  options: RequestOptions & { readonly limit?: number; readonly cursor?: string } = {},
): Promise<RepositoryListResponse> {
  const query = new URLSearchParams();
  if (options.limit !== undefined) query.set('limit', String(options.limit));
  if (options.cursor !== undefined) query.set('cursor', options.cursor);
  const suffix = query.size > 0 ? `?${query.toString()}` : '';

  const response = await send(
    `/api/v1/repositories${suffix}`,
    { method: 'GET', headers: requestHeaders(options.token, false) },
    options.signal,
  );
  return (await response.json()) as RepositoryListResponse;
}

/** The earlier question and `Answer program` a typed follow-up refines (ADR 0012). */
export interface AskPrevious {
  readonly question: string;
  readonly program: string;
}

/**
 * `POST /api/v1/analyses/:id/ask` — starts one streamed `Answer program`. A
 * failure before the first byte is an `ApiError`; a later failure breaks the
 * body stream and the panel offers a retry for that question.
 */
export async function askAnalysis(
  id: string,
  question: string,
  options: Pick<RequestOptions, 'signal'> & { readonly previous?: AskPrevious } = {},
): Promise<Response> {
  const { previous } = options;
  return send(
    `/api/v1/analyses/${encodeURIComponent(id)}/ask`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/plain' },
      body: JSON.stringify({ question, ...(previous !== undefined ? { previous } : {}) }),
    },
    options.signal,
  );
}

/** `GET /api/v1/analyses/:id` — the stored analysis, or an `ApiError` (404). */
export async function getAnalysis(
  id: string,
  options: RequestOptions = {},
): Promise<SuccessEnvelope<AnalysisView>> {
  const response = await send(
    `/api/v1/analyses/${encodeURIComponent(id)}`,
    { method: 'GET', headers: requestHeaders(options.token, false) },
    options.signal,
  );
  return (await response.json()) as SuccessEnvelope<AnalysisView>;
}

/**
 * `GET /api/v1/analyses/:id/graph` — the stored graph of one completed
 * analysis by immutable id. Raw body (no envelope), mirroring the server.
 */
export async function getAnalysisGraph(
  id: string,
  options: RequestOptions = {},
): Promise<StoredGraphBody> {
  const response = await send(
    `/api/v1/analyses/${encodeURIComponent(id)}/graph`,
    { method: 'GET', headers: requestHeaders(options.token, false) },
    options.signal,
  );
  return (await response.json()) as StoredGraphBody;
}

/** `GET /api/v1/analyses/:id/file` — one file as it was at the analysed commit. */
export async function getAnalysisFile(
  id: string,
  path: string,
  options: RequestOptions = {},
): Promise<SuccessEnvelope<AnalysisFile>> {
  const response = await send(
    `/api/v1/analyses/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}`,
    { method: 'GET', headers: requestHeaders(options.token, false) },
    options.signal,
  );
  return (await response.json()) as SuccessEnvelope<AnalysisFile>;
}

export type StartAnalysisResponse =
  | { readonly kind: 'completed'; readonly response: SuccessEnvelope<AnalysisView> }
  | {
      readonly kind: 'accepted';
      readonly response: SuccessEnvelope<{ analysisId: string; status: AnalysisView['status'] }>;
    };

/**
 * `POST /api/v1/repositories/:owner/:repo/analyze` — start or join an analysis.
 * A `200` is a completed result and a `202` is an accepted (or already failed)
 * analysis; callers must read the status on both. This is a mutation, so it is
 * never retried automatically.
 */
export async function startAnalysis(
  input: {
    readonly owner: string;
    readonly repo: string;
    readonly ref?: string;
  },
  options: RequestOptions = {},
): Promise<StartAnalysisResponse> {
  const body = input.ref === undefined ? {} : { ref: input.ref };
  const response = await send(
    `/api/v1/repositories/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/analyze`,
    {
      method: 'POST',
      headers: requestHeaders(options.token, true),
      body: JSON.stringify(body),
    },
    options.signal,
  );

  if (response.status === 202) {
    const accepted = (await response.json()) as SuccessEnvelope<{
      analysisId: string;
      status: AnalysisView['status'];
    }>;
    return { kind: 'accepted', response: accepted };
  }

  return { kind: 'completed', response: (await response.json()) as SuccessEnvelope<AnalysisView> };
}
