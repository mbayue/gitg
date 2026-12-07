import { ApiProblemError } from '@server/lib/http/problem';
import { GITHUB_TOKEN_HEADER } from '@server/modules/repositories';

/**
 * Adds cache-isolation headers to a thrown problem and rethrows it. Every
 * endpoint that varies on `x-github-token` uses this on both success and error
 * paths.
 */
export function rethrowWithIsolation(error: unknown, hasToken: boolean): never {
  if (error instanceof ApiProblemError) {
    throw new ApiProblemError(error.status, error.detail, {
      type: error.type,
      title: error.title,
      errors: error.errors,
      cause: error.cause,
      headers: {
        ...error.headers,
        vary: GITHUB_TOKEN_HEADER,
        ...(hasToken ? { 'cache-control': 'private, no-store' } : {}),
      },
    });
  }
  throw error;
}
