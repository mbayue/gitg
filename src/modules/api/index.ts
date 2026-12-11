import type {
  AnalysisView,
  ProblemDetails,
  RepositoryListResponse,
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

const PROBLEM_MESSAGES: Readonly<Record<string, string>> = {
  'https://gitg.xyz/problems/repository-not-found':
    'That repository was not found. Check the spelling, or add a GitHub token if it is private.',
  'https://gitg.xyz/problems/analyze-quota-exceeded':
    'Too many analyses from this network right now. Try again shortly.',
  'https://gitg.xyz/problems/analysis-queue-full':
    'The analysis queue is full. This is temporary; try again in a moment.',
  'https://gitg.xyz/problems/analysis-not-found':
    'This analysis is no longer available. It may have expired, or it may belong to a private repository.',
  'https://gitg.xyz/problems/event-stream-limit-exceeded':
    'Too many live analyses are open in this browser. Close another one and try again.',
  'https://gitg.xyz/problems/private-analysis-unavailable':
    'Private-repository analysis is not enabled on this server.',
  [NETWORK_PROBLEM]: 'Could not reach the server. Check your connection and try again.',
  [UNEXPECTED_PROBLEM]: 'The server sent something unexpected. Try again in a moment.',
};

/**
 * Maps a problem type to a calm message. Unknown types fall back to a generic
 * sentence keyed by status class, so an unfamiliar server error is still
 * readable and never echoes upstream text.
 */
export function problemMessage(type: string | undefined, status: number): string {
  const known = type === undefined ? undefined : PROBLEM_MESSAGES[type];
  if (known !== undefined) return known;
  if (status === 404) {
    return 'This analysis is no longer available. It may have expired, or it may belong to a private repository.';
  }
  if (status === 429) return 'Too many requests right now. Try again shortly.';
  if (status >= 500) return 'The server had a problem. Try again in a moment.';
  return 'That request could not be completed. Check the details and try again.';
}

function parseRetryAfter(header: string | null): number | null {
  if (header === null) return null;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds) : null;
}

async function toApiError(response: Response): Promise<ApiError> {
  const retryAfterSeconds = parseRetryAfter(response.headers.get('retry-after'));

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
