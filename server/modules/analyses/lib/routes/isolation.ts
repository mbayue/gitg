import { ApiProblemError } from '@server/lib/http/problem';
import { appendVaryValue } from '@server/lib/http/vary';
import { GITHUB_TOKEN_HEADER } from '@server/modules/repositories';

/**
 * Adds cache-isolation headers to a thrown problem and rethrows it. Every
 * endpoint that varies on `x-github-token` uses this on both success and error
 * paths.
 */
export function rethrowWithIsolation(
  error: unknown,
  hasToken: boolean,
  vary: string = GITHUB_TOKEN_HEADER,
): never {
  if (error instanceof ApiProblemError) {
    const rebuilt = new ApiProblemError(error.status, error.detail, {
      type: error.type,
      title: error.title,
      errors: error.errors,
      cause: error.cause,
      headers: {
        ...error.headers,
        vary: appendVaryValue(error.headers?.vary, vary),
        ...(hasToken ? { 'cache-control': 'private, no-store' } : {}),
      },
    });
    // Diagnostics must point at the origin of the failure, not this rebuild.
    if (error.stack !== undefined) rebuilt.stack = error.stack;
    throw rebuilt;
  }
  throw error;
}
