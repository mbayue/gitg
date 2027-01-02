import { useQuery } from '@tanstack/react-query';
import { getPullRequest } from '@/modules/api';
import { currentToken, useCredentialStore } from '@/modules/credential';

/** A pull request. It can get newer commits at any time, so it is asked for again now and then. */
export function usePull(owner: string, repo: string, number: number | undefined) {
  const epoch = useCredentialStore((state) => state.epoch);
  return useQuery({
    queryKey: ['repository', `${owner}/${repo}`, epoch, `pull/${number}`],
    queryFn: async ({ signal }) =>
      (await getPullRequest(owner, repo, number ?? 0, { token: currentToken(), signal })).data,
    enabled: number !== undefined,
    retry: false,
    staleTime: 60_000,
  });
}
