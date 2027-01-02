import { useQuery } from '@tanstack/react-query';
import { getPullRequest } from '@/modules/api';
import { currentToken, useCredentialStore } from '@/modules/credential';

/**
 * A pull request. It can get newer commits at any time, so a pinned commit view
 * reuses it briefly while opening `/pull/:number` asks GitHub again.
 */
export function usePull(
  owner: string,
  repo: string,
  number: number | undefined,
  options: { readonly fresh?: boolean } = {},
) {
  const epoch = useCredentialStore((state) => state.epoch);
  const fresh = options.fresh === true;
  return useQuery({
    queryKey: ['repository', `${owner}/${repo}`, epoch, `pull/${number}`],
    queryFn: async ({ signal }) =>
      (await getPullRequest(owner, repo, number ?? 0, { token: currentToken(), signal })).data,
    enabled: number !== undefined,
    retry: false,
    staleTime: fresh ? 0 : 60_000,
    ...(fresh && { refetchOnMount: 'always' as const }),
  });
}
