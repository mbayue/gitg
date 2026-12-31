import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useDocumentSeo } from '@/app/use-document-seo';
import { ApiError, NETWORK_PROBLEM, problemKind } from '@/modules/api';
import { useCredentialStore } from '@/modules/credential';

/**
 * Why an `Analysis` or a `Repository` cannot be shown, and the ways on. An unknown,
 * expired and inaccessible one are the same to a person, so nothing leaks about
 * whether a private result exists.
 */
export interface Unavailable {
  readonly heading: string;
  /** Missing, expired or private: a token can open it. */
  readonly unavailable: boolean;
  /** The start of a commit SHA that fits several commits. */
  readonly ambiguous: boolean;
  /** The server never answered. */
  readonly unreachable: boolean;
  /** Our own words for the failure, never text from the server. */
  readonly message: string | null;
  readonly retrying: boolean;
  readonly tryAgain: () => Promise<void>;
  readonly applyToken: (token: string) => Promise<void>;
}

export function useUnavailable(error: unknown, repository: boolean): Unavailable {
  const queryClient = useQueryClient();
  const setToken = useCredentialStore((state) => state.setToken);
  useDocumentSeo({
    title: 'Unavailable — gitg',
    robots: 'noindex, nofollow',
    canonicalPath: '/',
  });
  const ambiguous =
    repository &&
    error instanceof ApiError &&
    problemKind(error.code, error.status) === 'commit-prefix-ambiguous';
  const unavailable =
    error instanceof ApiError &&
    (error.status === 404 || (repository && [401, 403].includes(error.status)));
  const heading = unavailable
    ? repository
      ? 'Repository unavailable'
      : 'Analysis unavailable'
    : repository
      ? 'Could not load this repository'
      : 'Could not load this analysis';

  async function applyToken(token: string): Promise<void> {
    setToken(token);
    await queryClient.invalidateQueries({ queryKey: [repository ? 'repository' : 'analysis'] });
  }

  const [retrying, setRetrying] = useState(false);

  async function tryAgain(): Promise<void> {
    setRetrying(true);
    try {
      await queryClient.invalidateQueries({ queryKey: [repository ? 'repository' : 'analysis'] });
    } finally {
      setRetrying(false);
    }
  }

  return {
    heading,
    unavailable,
    ambiguous,
    unreachable: error instanceof ApiError && error.code === NETWORK_PROBLEM,
    message: error instanceof ApiError ? error.message : null,
    retrying,
    tryAgain,
    applyToken,
  };
}
