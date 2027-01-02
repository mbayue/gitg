import { Link, Navigate, useParams } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { BloomWait } from '@/app/bloom-frame';
import { workspaceLocation } from '@/app/workspace-search';
import { ApiError, problemKind } from '@/modules/api';
import { parseRepositoryInput } from '@/modules/repository-input';
import { BloomMessage } from './bloom/message';
import { BloomNotFound, BloomUnavailable } from './bloom/screens';
import { usePull } from './use-pull';

/**
 * The address of a pull request on GitHub, on gitg. It leads to the address of its newest
 * commit compared with the one where it began, which shows the same for good.
 */
export function PullScreen(): ReactNode {
  const { owner, repo, number } = useParams({ from: '/$owner/$repo/pull/$number' });
  const parsed = parseRepositoryInput(`${owner}/${repo}`);
  if (
    parsed.kind !== 'valid' ||
    parsed.owner !== owner ||
    parsed.repo !== repo ||
    !/^[1-9]\d{0,8}$/.test(number)
  )
    return <BloomNotFound />;
  return <PullLookup owner={owner} repo={repo} number={Number(number)} />;
}

function PullLookup({
  owner,
  repo,
  number,
}: {
  readonly owner: string;
  readonly repo: string;
  readonly number: number;
}): ReactNode {
  const { data: pull, error, isFetching, isPaused } = usePull(owner, repo, number, { fresh: true });
  // Offline, the new lookup is paused, and the cached commit may be an old one.
  if (isFetching || isPaused) return <BloomWait>Loading the pull request…</BloomWait>;
  if (error !== null) {
    const kind = error instanceof ApiError ? problemKind(error.code, error.status) : null;
    if (kind === 'pull-request-not-found') {
      return (
        <BloomMessage heading={`There is no pull request #${number}`} mood="bare">
          <p className="bloom-lead">
            <span translate="no">
              {owner}/{repo}
            </span>{' '}
            has none with that number. It may be an issue instead.
          </p>
          <Link to="/$owner/$repo" params={{ owner, repo }} className="home-go self-start">
            Open the repository
          </Link>
        </BloomMessage>
      );
    }
    return <BloomUnavailable error={error} repository />;
  }
  if (pull !== undefined) {
    return (
      <Navigate
        {...workspaceLocation('', { owner, repo, sha: pull.head.sha }, 'graph', {
          compare: pull.from,
          pull: number,
        })}
        replace
      />
    );
  }
  return <BloomWait>Loading the pull request…</BloomWait>;
}
