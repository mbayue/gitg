import { ApiProblemError } from '@server/lib/http/problem';

/** The `404` used when an analysis id is unknown or outside the caller's scope. */
export function analysisNotFound(): ApiProblemError {
  return new ApiProblemError(
    404,
    'No completed analysis exists for this repository and revision.',
    {
      type: 'https://gitg.xyz/problems/analysis-not-found',
      title: 'Analysis Not Found',
    },
  );
}

/**
 * The `404` that hides a private `Repository` (and its analyses) from any
 * caller that does not present the exact token that produced it.
 */
export function repositoryNotFound(): ApiProblemError {
  return new ApiProblemError(404, 'The repository was not found.', {
    type: 'https://gitg.xyz/problems/repository-not-found',
    title: 'Repository Not Found',
  });
}
