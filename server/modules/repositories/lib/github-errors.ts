/**
 * Maps upstream GitHub/Octokit failures to sanitized RFC 9457
 * `ApiProblemError`s. Details are fixed, client-safe strings: raw upstream
 * bodies, stack traces, and tokens are never echoed to the client. The original
 * error is attached only as `cause`, which the error handler redacts before
 * logging.
 */

import { ApiProblemError } from '@server/lib/http/problem';

function toRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

/** The HTTP status Octokit attached to a thrown request error, or `null`. */
export function upstreamStatus(error: unknown): number | null {
  const record = toRecord(error);
  if (!record) return null;
  const status = record.status;
  return typeof status === 'number' && Number.isInteger(status) ? status : null;
}

/** Reads a response header off an Octokit `RequestError` (`error.response.headers`). */
function headerOf(error: unknown, name: string): string | null {
  const record = toRecord(error);
  const response = toRecord(record?.response);
  const headers = toRecord(response?.headers);
  if (!headers) return null;

  const value = headers[name.toLowerCase()];
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return null;
}

/**
 * Octokit rewrites a `TimeoutError`/`AbortError` fetch rejection into a `500`
 * `RequestError`, so the abort signal only survives in the `cause` chain.
 */
export function isAbortLike(error: unknown): boolean {
  let current: unknown = error;

  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth += 1) {
    const record = toRecord(current);
    if (!record) return false;

    const name = record.name;
    if (name === 'AbortError' || name === 'TimeoutError') return true;

    const code = record.code;
    if (code === 'ABORT_ERR' || code === 23) return true;

    current = record.cause;
  }

  return false;
}

function isRateLimit(error: unknown): boolean {
  if (headerOf(error, 'x-ratelimit-remaining') === '0') return true;
  return headerOf(error, 'retry-after') !== null;
}

const MAX_RETRY_AFTER_SECONDS = 86_400;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function sanitizeRetryAfter(raw: string): string | null {
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) {
      return String(Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(0, parsed)));
    }
    return null;
  }

  // Reject control characters / CR-LF before attempting HTTP-date parsing.
  if (hasControlChar(trimmed)) return null;
  const timestamp = Date.parse(trimmed);
  if (!Number.isFinite(timestamp)) return null;
  const seconds = Math.ceil((timestamp - Date.now()) / 1000);
  return String(Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(0, seconds)));
}

/**
 * Seconds the client should wait before retrying. Prefers GitHub's
 * `retry-after` (sanitized); falls back to computing seconds until
 * `x-ratelimit-reset`.
 */
function retryAfterSeconds(error: unknown): string | null {
  const retryAfter = headerOf(error, 'retry-after');
  if (retryAfter !== null) {
    const sanitized = sanitizeRetryAfter(retryAfter);
    if (sanitized !== null) return sanitized;
  }

  const reset = headerOf(error, 'x-ratelimit-reset');
  if (reset !== null) {
    const epochSeconds = Number(reset);
    if (Number.isFinite(epochSeconds)) {
      const seconds = Math.min(
        MAX_RETRY_AFTER_SECONDS,
        Math.max(0, Math.ceil(epochSeconds - Date.now() / 1000)),
      );
      return String(seconds);
    }
  }

  return null;
}

function rateLimitProblem(error: unknown): ApiProblemError {
  const retryAfter = retryAfterSeconds(error);
  return new ApiProblemError(429, 'GitHub rate limit reached; retry later.', {
    cause: error,
    ...(retryAfter !== null ? { headers: { 'retry-after': retryAfter } } : {}),
  });
}

export const REVISION_NOT_FOUND_TYPE = 'https://gitg.xyz/problems/revision-not-found';

/** The `404` for a branch, tag or commit that a visible `Repository` does not have. */
export function revisionNotFound(
  owner: string,
  repo: string,
  ref: string,
  cause?: unknown,
): ApiProblemError {
  return new ApiProblemError(404, `Revision "${ref}" was not found in ${owner}/${repo}.`, {
    type: REVISION_NOT_FOUND_TYPE,
    title: 'Revision Not Found',
    cause,
  });
}

export const PULL_NOT_FOUND_TYPE = 'https://gitg.xyz/problems/pull-request-not-found';

/** The `404` for a pull request that a visible `Repository` does not have. */
export function pullNotFound(
  owner: string,
  repo: string,
  number: number,
  cause?: unknown,
): ApiProblemError {
  return new ApiProblemError(404, `${owner}/${repo} has no pull request #${number}.`, {
    type: PULL_NOT_FOUND_TYPE,
    title: 'Pull Request Not Found',
    cause,
  });
}

export interface MapGitHubErrorOptions {
  /** Whether the caller supplied an explicit BYOK token (`x-github-token`). */
  readonly hasCallerToken?: boolean;
}

/**
 * Normalizes any thrown value from an Octokit call into a sanitized RFC 9457
 * problem. `context` is a short, client-safe noun phrase (for example
 * `'repository "octo/hello"'`).
 */
export function mapGitHubError(
  error: unknown,
  context: string,
  options: MapGitHubErrorOptions = {},
): ApiProblemError {
  if (error instanceof ApiProblemError) return error;

  if (isAbortLike(error)) {
    return new ApiProblemError(504, `GitHub did not respond in time while fetching ${context}.`, {
      cause: error,
    });
  }

  const status = upstreamStatus(error);
  if (status === null) {
    return new ApiProblemError(502, `Could not reach GitHub while fetching ${context}.`, {
      cause: error,
    });
  }

  if (status === 401) {
    if (options.hasCallerToken === false) {
      return new ApiProblemError(502, 'GitHub is temporarily unavailable.', { cause: error });
    }
    return new ApiProblemError(401, 'GitHub rejected the supplied token.', { cause: error });
  }

  if (status === 429 || (status === 403 && isRateLimit(error))) {
    return rateLimitProblem(error);
  }

  if (status === 403) {
    return new ApiProblemError(403, 'GitHub denied access to the requested resource.', {
      cause: error,
    });
  }

  if (status === 404) {
    return new ApiProblemError(404, `GitHub could not find ${context}.`, { cause: error });
  }

  if (status === 413) {
    return new ApiProblemError(413, 'The repository archive exceeds the 100 MB size limit.', {
      cause: error,
    });
  }

  if (status >= 500) {
    return new ApiProblemError(502, 'GitHub is temporarily unavailable.', { cause: error });
  }

  return new ApiProblemError(502, `GitHub returned an unexpected response (${status}).`, {
    cause: error,
  });
}
