import { ApiProblemError } from '@server/lib/http/problem';

export const ANALYZE_QUOTA_EXCEEDED_TYPE = 'https://gitg.xyz/problems/analyze-quota-exceeded';
export const ANALYSIS_QUEUE_FULL_TYPE = 'https://gitg.xyz/problems/analysis-queue-full';
export const EVENT_STREAM_LIMIT_EXCEEDED_TYPE =
  'https://gitg.xyz/problems/event-stream-limit-exceeded';
export const PRIVATE_ANALYSIS_UNAVAILABLE_TYPE =
  'https://gitg.xyz/problems/private-analysis-unavailable';
export const COMMIT_PREFIX_AMBIGUOUS_TYPE = 'https://gitg.xyz/problems/commit-prefix-ambiguous';

/** The `429` returned when one client IP has spent its `analyze` quota. */
export function analyzeQuotaExceeded(retryAfterSeconds: number): ApiProblemError {
  return new ApiProblemError(
    429,
    'The analyze quota for this client has been reached. Retry after the quota window resets.',
    {
      type: ANALYZE_QUOTA_EXCEEDED_TYPE,
      title: 'Analyze Quota Exceeded',
      headers: { 'retry-after': String(Math.max(1, retryAfterSeconds)) },
    },
  );
}

/** The `503` returned when the number of queued analyses is at the cap. */
export function analysisQueueFull(retryAfterSeconds: number): ApiProblemError {
  return new ApiProblemError(503, 'The analysis queue is full. Try again shortly.', {
    type: ANALYSIS_QUEUE_FULL_TYPE,
    title: 'Analysis Queue Full',
    headers: { 'retry-after': String(Math.max(1, retryAfterSeconds)) },
  });
}

/** The `429` returned when a client or the process already holds too many streams. */
export function eventStreamLimitExceeded(retryAfterSeconds: number): ApiProblemError {
  return new ApiProblemError(429, 'Too many event streams are open. Retry after a stream closes.', {
    type: EVENT_STREAM_LIMIT_EXCEEDED_TYPE,
    title: 'Too Many Event Streams',
    headers: { 'retry-after': String(Math.max(1, retryAfterSeconds)) },
  });
}

/**
 * The `503` returned when a new private analysis is requested but the server
 * has no `TOKEN_ENCRYPTION_KEY`. Refusing before the row exists keeps no
 * analysis queued without an encryptable job.
 */
export function privateAnalysisUnavailable(): ApiProblemError {
  return new ApiProblemError(503, 'Private-repository analysis is not configured on this server.', {
    type: PRIVATE_ANALYSIS_UNAVAILABLE_TYPE,
    title: 'Private Analysis Unavailable',
  });
}

/** The `404` used when the graph for a revision is unknown (Spec story 17). */
export function analysisNotFound(): ApiProblemError {
  return new ApiProblemError(404, 'The analysis was not found.', {
    type: 'https://gitg.xyz/problems/analysis-not-found',
    title: 'Analysis Not Found',
  });
}

/**
 * The `404` that hides a private `Repository` (and its analyses) from any
 * caller that does not present the exact token that produced it. Reads and
 * cancels also answer an unknown analysis id with this problem, so an id's
 * existence never leaks.
 */
export function repositoryNotFound(): ApiProblemError {
  return new ApiProblemError(404, 'The repository was not found.', {
    type: 'https://gitg.xyz/problems/repository-not-found',
    title: 'Repository Not Found',
  });
}

/** The `409` returned when a short commit SHA matches multiple saved analyses. */
export function commitPrefixAmbiguous(): ApiProblemError {
  return new ApiProblemError(409, 'Multiple commits match this prefix. Use the full commit SHA.', {
    type: COMMIT_PREFIX_AMBIGUOUS_TYPE,
    title: 'Ambiguous Commit Prefix',
  });
}
