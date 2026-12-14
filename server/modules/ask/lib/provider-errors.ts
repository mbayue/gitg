import { askRateLimited, askUnavailable, askUpstreamFailure } from './problems';

/**
 * Maps a provider failure to gitg's own problem, by provider `type` first and
 * HTTP status second. Raw provider messages and bodies are never returned or
 * logged.
 */

const DEFAULT_RETRY_AFTER_SECONDS = 60;

const RATE_LIMIT_TYPES: Readonly<Record<string, true>> = {
  limit_exceeded: true,
  promotion_blocked: true,
  ERR_QUOTA_EXCEEDED: true,
  ERR_FREE_MODEL_LIMIT: true,
  rate_limit_exceeded: true,
};

const UNAVAILABLE_TYPES: Readonly<Record<string, true>> = {
  invalid_api_key: true,
  authentication_error: true,
  permission_error: true,
  insufficient_balance: true,
  org_blocked: true,
  org_inactive: true,
  enrollment_incomplete: true,
  ERR_BILLING_THRESHOLD_EXCEEDED: true,
};

const UPSTREAM_TYPES: Readonly<Record<string, true>> = {
  internal_server_error: true,
  api_error: true,
};

interface ErrorShape {
  readonly status?: unknown;
  readonly statusCode?: unknown;
  readonly type?: unknown;
  readonly error?: unknown;
  readonly data?: unknown;
  readonly cause?: unknown;
}

/** The provider error is untrusted SDK data; everything read from it is narrowed. */
function asShape(value: unknown): ErrorShape | null {
  return typeof value === 'object' && value !== null ? (value as ErrorShape) : null;
}

function readErrorType(error: unknown): string | null {
  const shape = asShape(error);
  if (shape === null) return null;
  if (typeof shape.type === 'string' && shape.type.length > 0) return shape.type;

  const data = asShape(shape.data);
  const nested = data === null ? null : asShape(data.error);
  if (nested !== null && typeof nested.type === 'string' && nested.type.length > 0) {
    return nested.type;
  }
  return null;
}

function readStatus(error: unknown): number | null {
  const shape = asShape(error);
  if (shape === null) return null;
  for (const value of [shape.statusCode, shape.status]) {
    if (typeof value === 'number' && Number.isInteger(value)) return value;
  }
  return null;
}

export function providerProblem(error: unknown, depth = 0): unknown {
  const type = readErrorType(error);
  const status = readStatus(error);

  if (type !== null && Object.hasOwn(RATE_LIMIT_TYPES, type)) {
    return askRateLimited(DEFAULT_RETRY_AFTER_SECONDS);
  }
  if (type !== null && Object.hasOwn(UNAVAILABLE_TYPES, type)) return askUnavailable();
  if (status === 429) return askRateLimited(DEFAULT_RETRY_AFTER_SECONDS);
  if (status === 401 || status === 403) return askUnavailable();
  if (status !== null && status >= 500) return askUpstreamFailure();
  if (type !== null && Object.hasOwn(UPSTREAM_TYPES, type)) return askUpstreamFailure();

  // A provider error from the AI SDK also nests the real error in `cause`.
  const shape = asShape(error);
  if (depth < 2 && shape !== null && typeof shape.cause === 'object' && shape.cause !== null) {
    if (shape.cause !== error) return providerProblem(shape.cause, depth + 1);
  }

  return askUpstreamFailure();
}
