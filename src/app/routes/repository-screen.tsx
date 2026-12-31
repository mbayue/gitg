import { useQuery } from '@tanstack/react-query';
import { Link, useMatch, useParams } from '@tanstack/react-router';
import { type ReactNode, useMemo } from 'react';
import { BloomWait, inBloom } from '@/app/bloom-screens';
import { Card, Screen } from '@/app/screen';
import type { RepositoryAddress } from '@/app/workspace-search';
import { Button } from '@/components/ui/button';
import { ApiError, getSavedRepository } from '@/modules/api';
import { isBloomOn } from '@/modules/bloom/setting';
import { currentToken, useCredentialStore } from '@/modules/credential';
import { parseRepositoryInput } from '@/modules/repository-input';
import { UnavailableView as TodayUnavailable } from './analysis/unavailable-view';
import { AnalysisResult } from './analysis-screen';
import { NotFoundScreen as TodayNotFound } from './not-found-screen';
import { type NewRepositoryProps, useNewRepository } from './use-new-repository';

const NotFoundScreen = inBloom(TodayNotFound, (screens) => screens.BloomNotFound);
const UnavailableView = inBloom(TodayUnavailable, (screens) => screens.BloomUnavailable);
const NewRepository = inBloom(TodayNewRepository, (screens) => screens.BloomNewRepository);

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
    return <NotFoundScreen />;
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
  if (result.isPending)
    return isBloomOn() ? (
      <BloomWait>Loading the repository…</BloomWait>
    ) : (
      <Screen heading="Loading repository">
        <Card>
          <p role="status">Loading repository…</p>
        </Card>
      </Screen>
    );
  if (
    result.isError &&
    (result.data === undefined ||
      (result.error instanceof ApiError && [401, 403, 404].includes(result.error.status)))
  )
    return <UnavailableView error={result.error} repository />;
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
    <NewRepository
      key={repository.fullName + (sha ?? '')}
      address={address}
      repository={repository}
      graph={graph}
    />
  );
}

function TodayNewRepository(props: NewRepositoryProps): ReactNode {
  const { address, repository } = props;
  const { pending, analyze, message, refusal } = useNewRepository(props);
  if (refusal !== null) return <UnavailableView error={refusal} repository />;
  return (
    <Screen heading="Repository">
      <Card>
        <h1
          translate="no"
          className="text-display font-semibold tracking-tight [overflow-wrap:anywhere]"
        >
          {repository.fullName}
        </h1>
        <p className="mt-2 text-sm text-[var(--card-muted)] [overflow-wrap:anywhere]">
          {repository.private ? 'Private' : 'Public'} ·{' '}
          {repository.language && `${repository.language} · `}
          {repository.stars.toLocaleString()} stars
        </p>
        {repository.description && (
          <p className="mt-4 text-pretty [overflow-wrap:anywhere]">{repository.description}</p>
        )}
        <p className="mt-6 text-sm text-[var(--card-muted)] [overflow-wrap:anywhere]">
          No saved analysis for{' '}
          <code translate="no">{address.sha ?? repository.defaultBranch}</code> yet.
        </p>
        {message !== null && (
          <p role="alert" className="mt-3 text-sm text-[var(--danger)]">
            {message}
          </p>
        )}
        <Button
          type="button"
          disabled={pending}
          onClick={() => void analyze()}
          className="mt-4 h-12 w-full font-semibold"
        >
          {pending ? 'Starting…' : 'Analyze'}
        </Button>
        <Link
          to="/"
          search={{ repo: repository.fullName, ref: address.sha }}
          className="mt-3 inline-flex min-h-11 items-center text-sm text-[var(--accent)] hover:underline"
        >
          Choose another revision
        </Link>
      </Card>
    </Screen>
  );
}
