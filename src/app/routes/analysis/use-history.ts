import { useQuery } from '@tanstack/react-query';
import type { AnalysisView } from '@/api/contracts';
import { ApiError, getRepositoryHistory } from '@/modules/api';
import { currentToken, useCredentialStore } from '@/modules/credential';

const MAX_WAITS = 5;
const WAIT_MS = 4_000;

/** Too many others are reading a history, which is over in a moment. */
const isBusy = (error: unknown): boolean => error instanceof ApiError && error.status === 503;

/**
 * The commits of the last 90 days before the open one. The server downloads them when somebody
 * asks for the first time, so they are only asked for where they are shown.
 */
export function useHistory(view: AnalysisView, isShown: boolean) {
  const { owner, repo } = view.repository;
  const head = view.commitSha;
  const epoch = useCredentialStore((state) => state.epoch);
  return useQuery({
    queryKey: ['history', `${owner}/${repo}`, epoch, head],
    queryFn: async ({ signal }) =>
      (await getRepositoryHistory(owner, repo, head, { token: currentToken(), signal })).data,
    enabled: isShown,
    retry: (failures, error) => isBusy(error) && failures < MAX_WAITS,
    retryDelay: WAIT_MS,
    // What came before a commit never changes.
    staleTime: Number.POSITIVE_INFINITY,
    // One that failed would be downloaded again each time somebody comes back to the page.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/** Why there is no history, in words. */
export function historyFailure(error: unknown): string {
  if (error instanceof ApiError && error.status === 404) {
    return 'GitHub no longer has this commit, or the repository is private now.';
  }
  return error instanceof ApiError ? error.message : 'Try again in a moment.';
}
