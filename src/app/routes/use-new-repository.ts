import { useNavigate, useSearch } from '@tanstack/react-router';
import { useState } from 'react';
import type { RepositoryDetail } from '@/api/contracts';
import { useDocumentSeo } from '@/app/use-document-seo';
import type { RepositoryAddress } from '@/app/workspace-search';
import { startFailure, useStartAnalysis } from '@/modules/analysis';
import { ApiError } from '@/modules/api';

export interface NewRepositoryProps {
  readonly address: RepositoryAddress;
  readonly repository: RepositoryDetail['repository'];
  readonly graph: boolean;
}

/** A `Repository` that nobody analyzed yet, and the action that starts it. */
export function useNewRepository({ address, repository, graph }: NewRepositoryProps): {
  readonly pending: boolean;
  readonly analyze: () => Promise<void>;
  /** Why it could not start. */
  readonly message: string | null;
  /** GitHub refused: the `Repository` is as good as not there. */
  readonly refusal: ApiError | null;
} {
  const start = useStartAnalysis();
  const navigate = useNavigate();
  const search = useSearch({ from: '/$owner/$repo' });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const isAuthUnavailable = error instanceof ApiError && [401, 403].includes(error.status);
  useDocumentSeo(
    isAuthUnavailable
      ? null
      : {
          title: `${repository.fullName} — gitg`,
          description: repository.private ? null : repository.description,
          robots: repository.private ? 'noindex, nofollow' : 'noindex, follow',
          canonicalPath: repository.private
            ? '/'
            : `/${address.owner.toLowerCase()}/${address.repo.toLowerCase()}`,
        },
  );
  async function analyze(): Promise<void> {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const outcome = await start({
        owner: address.owner,
        repo: address.repo,
        ...(address.sha ? { ref: address.sha } : {}),
      });
      await navigate({
        to: '/analyses/$analysisId',
        params: { analysisId: outcome.analysisId },
        search: { ...search, view: graph ? 'graph' : 'summary' },
        state: { afterAnalysis: address.sha ? 'commit' : 'latest' },
        replace: true,
      });
    } catch (cause) {
      setError(cause);
    } finally {
      setPending(false);
    }
  }

  return {
    pending,
    analyze,
    message: error === null ? null : startFailure(error).message,
    refusal: isAuthUnavailable ? error : null,
  };
}
