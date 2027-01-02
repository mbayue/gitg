import { useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import type { AnalysisView, RevisionItem } from '@/api/contracts';
import { pictureSearch, workspaceLocation } from '@/app/workspace-search';
import { startFailure, useStartAnalysis } from '@/modules/analysis';
import { getSavedRepository } from '@/modules/api';
import { currentToken } from '@/modules/credential';

/**
 * Opens the `Repository` of `view` at another `Revision`, at the address of that
 * commit. One that is already analyzed opens without using the visitor's quota.
 */
export function useOpenRevision(
  view: AnalysisView,
  /** Compares what opens with this commit SHA, instead of with the one it was compared with. */
  compare?: string,
): {
  /** The `Revision` that is being opened. */
  readonly opening: string | null;
  /** Why the last one could not be opened. */
  readonly message: string | null;
  /** Takes `message` away, once something else is looked for. */
  readonly forget: () => void;
  readonly open: (revision: Pick<RevisionItem, 'ref' | 'sha'>) => Promise<void>;
} {
  const navigate = useNavigate();
  const startAnalysis = useStartAnalysis();
  // Another commit is not that of the pull request.
  const { pull: _, ...kept } = pictureSearch(useSearch({ strict: false }));
  const picture = { ...kept, ...(compare !== undefined && { compare }) };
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
      if (sha !== null) {
        const saved = await getSavedRepository(owner, repo, sha, { token: currentToken() });
        if (isGone.current) return;
        const stored = saved.data.latestAnalysis;
        if (stored !== null) {
          // `sha` can be the short one that somebody typed.
          const address = { owner, repo, sha: stored.commitSha };
          await navigate({
            ...workspaceLocation('', address, 'graph', picture),
            state: { isAnotherCommit: true },
          });
          return;
        }
      }
      const { analysisId } = await startAnalysis({ owner, repo, ref });
      if (isGone.current) return;
      await navigate({
        to: '/analyses/$analysisId',
        params: { analysisId },
        search: { ...picture, view: 'graph' },
        state: { afterAnalysis: 'commit', isAnotherCommit: true },
      });
    } catch (error) {
      if (!isGone.current) setMessage(startFailure(error).message);
    } finally {
      if (!isGone.current) setOpening(null);
    }
  }

  return { opening, message, forget: () => setMessage(null), open };
}
