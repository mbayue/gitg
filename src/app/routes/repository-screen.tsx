import { useQuery } from '@tanstack/react-query';
import { useMatch, useParams } from '@tanstack/react-router';
import { type ReactNode, useMemo } from 'react';
import { BloomWait } from '@/app/bloom-frame';
import type { RepositoryAddress } from '@/app/workspace-search';
import { ApiError, getSavedRepository } from '@/modules/api';
import { currentToken, useCredentialStore } from '@/modules/credential';
import { parseRepositoryInput } from '@/modules/repository-input';
import { AnalysisResult } from './analysis-screen';
import { BloomNewRepository, BloomNotFound, BloomUnavailable } from './bloom/screens';

export function RepositoryScreen(): ReactNode {
  const { owner, repo } = useParams({ from: '/$owner/$repo' });
  const commit = useMatch({ from: '/$owner/$repo/commit/$sha', shouldThrow: false });
  const sha = commit?.params.sha;
  const graph = useMatch({ from: '/$owner/$repo/graph', shouldThrow: false });
  const pinnedGraph = useMatch({ from: '/$owner/$repo/commit/$sha/graph', shouldThrow: false });
  const address = useMemo(() => (sha ? { owner, repo, sha } : { owner, repo }), [owner, repo, sha]);
  const parsed = parseRepositoryInput(`${owner}/${repo}`);
  if (
    parsed.kind !== 'valid' ||
    parsed.owner !== owner ||
    parsed.repo !== repo ||
    (sha !== undefined && !/^[0-9a-f]{7,40}$/i.test(sha))
  )
    return <BloomNotFound />;
  return <RepositoryLookup address={address} graph={Boolean(graph || pinnedGraph)} />;
}

function RepositoryLookup({
  address,
  graph,
}: {
  address: RepositoryAddress;
  graph: boolean;
}): ReactNode {
  const epoch = useCredentialStore((state) => state.epoch);
  const { owner, repo, sha } = address;
  const result = useQuery({
    queryKey: ['repository', `${owner}/${repo}`, epoch, sha ?? 'latest'],
    queryFn: ({ signal }) =>
      getSavedRepository(owner, repo, sha, { token: currentToken(), signal }),
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  if (result.isPending) return <BloomWait>Loading the repository…</BloomWait>;
  if (
    result.isError &&
    (result.data === undefined ||
      (result.error instanceof ApiError && [401, 403, 404].includes(result.error.status)))
  )
    return <BloomUnavailable error={result.error} repository />;
  if (result.data === undefined) return null;
  const { repository, latestAnalysis } = result.data.data;
  if (latestAnalysis)
    return (
      <AnalysisResult
        analysisId={latestAnalysis.id}
        activeView={graph ? 'graph' : 'summary'}
        address={address}
        repositoryPrivate={repository.private}
        repositoryDescription={repository.description}
      />
    );
  return (
    <BloomNewRepository
      key={repository.fullName + (sha ?? '')}
      address={address}
      repository={repository}
      graph={graph}
    />
  );
}
