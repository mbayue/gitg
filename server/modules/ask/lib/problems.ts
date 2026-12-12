import { ApiProblemError } from '@server/lib/http/problem';

export const ASK_RATE_LIMITED_TYPE = 'https://gitg.xyz/problems/ask-rate-limited';
export const ASK_UNAVAILABLE_TYPE = 'https://gitg.xyz/problems/ask-unavailable';
export const ASK_UPSTREAM_FAILURE_TYPE = 'https://gitg.xyz/problems/ask-upstream-failure';

/** `429` — the per-client Ask quota or the global daily cap is spent. */
export function askRateLimited(retryAfterSeconds: number): ApiProblemError {
  return new ApiProblemError(429, 'Ask is rate limited. Try again when the quota resets.', {
    type: ASK_RATE_LIMITED_TYPE,
    title: 'Ask Rate Limited',
    headers: { 'retry-after': String(Math.max(1, Math.ceil(retryAfterSeconds))) },
  });
}

/** `503` — Ask is not configured on this server (no provider key). */
export function askUnavailable(): ApiProblemError {
  return new ApiProblemError(503, 'Ask is not available on this server.', {
    type: ASK_UNAVAILABLE_TYPE,
    title: 'Ask Unavailable',
  });
}

/** `502` — the provider failed; its raw message never reaches the caller. */
export function askUpstreamFailure(): ApiProblemError {
  return new ApiProblemError(502, 'Ask could not compose an answer. Try again.', {
    type: ASK_UPSTREAM_FAILURE_TYPE,
    title: 'Ask Upstream Failure',
  });
}

/** The neutral `404` for an analysis that is not a completed public Analysis. */
export function askAnalysisNotFound(): ApiProblemError {
  return new ApiProblemError(404, 'The analysis was not found.', {
    type: 'https://gitg.xyz/problems/analysis-not-found',
    title: 'Analysis Not Found',
  });
}
