import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import type {
  AnalysisView,
  RepositoryChanges,
  RepositoryDetail,
  RevisionItem,
  SuccessEnvelope,
} from '@/api/contracts';
import { pictureSearch, type RepositoryAddress, workspaceLocation } from '@/app/workspace-search';
import { ApiError, compareRevisions } from '@/modules/api';
import { currentToken, useCredentialStore } from '@/modules/credential';
import type { useOpenRevision } from './use-open-revision';

/** Two commits never change, so what is different between them is only asked for once. */
function changesQuery(view: AnalysisView, base: string, epoch: number) {
  const { owner, repo } = view.repository;
  const head = view.commitSha;
  return queryOptions({
    queryKey: ['changes', `${owner}/${repo}`, epoch, base, head],
    queryFn: async ({ signal }) =>
      (await compareRevisions(owner, repo, { base, head }, { token: currentToken(), signal })).data,
    retry: false,
    // A typed branch, tag or short SHA must be resolved again on selection.
    staleTime: /^[a-f0-9]{40}$/i.test(base) ? Number.POSITIVE_INFINITY : 0,
  });
}

/** What is different from the commit in the address. */
export function useChanges(view: AnalysisView, compare: string | undefined) {
  const epoch = useCredentialStore((state) => state.epoch);
  return useQuery({
    ...changesQuery(view, compare?.toLowerCase() ?? '', epoch),
    enabled: compare !== undefined,
  });
}

/** Why two commits could not be compared, in words. */
export function changesFailure(error: unknown): string {
  return error instanceof ApiError
    ? error.message
    : 'The two commits could not be compared. Try again in a moment.';
}

/**
 * Compares the open commit with another `Revision`. Both are in the address after that,
 * so the same comparison opens from a link. Nothing is analyzed for it.
 */
export function useCompareRevision(
  view: AnalysisView,
  address: RepositoryAddress | undefined,
): ReturnType<typeof useOpenRevision> {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const epoch = useCredentialStore((state) => state.epoch);
  // Another comparison is not that of the pull request.
  const { pull: _, ...picture } = pictureSearch(useSearch({ strict: false }));
  const [opening, setOpening] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // Who left the list meanwhile is not taken anywhere.
  const isGone = useRef(false);
  useEffect(() => {
    isGone.current = false;
    return () => {
      isGone.current = true;
    };
  }, []);

  async function open({ ref, sha }: Pick<RevisionItem, 'ref' | 'sha'>): Promise<void> {
    if (opening !== null) return;
    setOpening(ref);
    setMessage(null);
    const { owner, repo } = view.repository;
    try {
      const changes: RepositoryChanges = await queryClient.fetchQuery(
        changesQuery(view, sha ?? ref, epoch),
      );
      if (isGone.current) return;
      if (changes.relation === 'identical') {
        setMessage('That is the commit that is open, so there is nothing to compare.');
        return;
      }
      const compare = changes.base.sha;
      queryClient.setQueryData(changesQuery(view, compare, epoch).queryKey, changes);
      const pinned = address && { owner, repo, sha: view.commitSha };
      if (pinned) {
        // The address now names the open commit too. It is the same page, so nothing loads again.
        const key = ['repository', `${address.owner}/${address.repo}`, epoch];
        const known = queryClient.getQueryData<SuccessEnvelope<RepositoryDetail>>([
          ...key,
          address.sha ?? 'latest',
        ]);
        if (known !== undefined) {
          queryClient.setQueryData(
            ['repository', `${owner}/${repo}`, epoch, view.commitSha],
            known,
          );
        }
      }
      await navigate(workspaceLocation(view.id, pinned, 'graph', { ...picture, compare }));
    } catch (error) {
      if (!isGone.current) setMessage(changesFailure(error));
    } finally {
      if (!isGone.current) setOpening(null);
    }
  }

  return { opening, message, forget: () => setMessage(null), open };
}
