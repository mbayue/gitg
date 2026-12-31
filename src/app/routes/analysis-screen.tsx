import { buildRepositorySeo, DEFAULT_SEO_TITLE } from '@shared/seo';
import { useQuery } from '@tanstack/react-query';
import { CatchBoundary, Navigate, useLocation, useParams, useSearch } from '@tanstack/react-router';
import { lazy, type ReactNode, Suspense } from 'react';
import { BloomWait, inBloom } from '@/app/bloom-screens';
import { Card, Screen } from '@/app/screen';
import { type DocumentSeoInput, useDocumentSeo } from '@/app/use-document-seo';
import {
  type RepositoryAddress,
  repositoryLocation,
  type WorkspaceSearch,
} from '@/app/workspace-search';
import { Button } from '@/components/ui/button';
import { analysisQueryKey, analysisViewKind } from '@/modules/analysis';
import { ApiError, getAnalysis } from '@/modules/api';
import { isBloomOn } from '@/modules/bloom/setting';
import { currentToken, useCredentialStore } from '@/modules/credential';
import type { WorkspaceView } from './analysis/graph-workspace';
import { ProgressView as TodayProgress } from './analysis/progress-view';
import { StoppedView as TodayStopped } from './analysis/stopped-view';
import { UnavailableView as TodayUnavailable } from './analysis/unavailable-view';

const ProgressView = inBloom(TodayProgress, (screens) => screens.BloomProgress);
const StoppedView = inBloom(TodayStopped, (screens) => screens.BloomStopped);
const UnavailableView = inBloom(TodayUnavailable, (screens) => screens.BloomUnavailable);

// Sigma ships in the workspace chunk only: the entry page never downloads it.
const GraphWorkspace = lazy(() =>
  import('./analysis/graph-workspace').then((module) => ({ default: module.GraphWorkspace })),
);

// Behind the hidden setting until it replaces the workspace above (ADR 0013).
const BloomWorkspace = lazy(() =>
  import('./analysis/bloom-workspace').then((module) => ({ default: module.BloomWorkspace })),
);

/**
 * Shown when the workspace chunk fails to load (an old chunk deleted by a
 * deploy, or a dropped connection) or the workspace throws while rendering
 * (for example Sigma failing to get a WebGL context). The copy stays neutral
 * because it covers every case. `lazy` caches a failed import, so only a full
 * reload can fetch the chunk again.
 */
function TodayLoadError(): ReactNode {
  return (
    <Screen width="mid" heading="Workspace unavailable">
      <Card>
        <h1 className="mb-2 text-display font-semibold">The workspace could not load</h1>
        <p className="mb-5 text-[var(--card-muted)]">
          Something went wrong loading the workspace. Reload the page to try again.
        </p>
        <Button
          type="button"
          onClick={() => window.location.reload()}
          className="h-10 px-4 font-semibold transition-[background-color,opacity] duration-[140ms] ease-[var(--ease)]"
        >
          Reload
        </Button>
      </Card>
    </Screen>
  );
}

const WorkspaceLoadError = inBloom(TodayLoadError, (screens) => screens.BloomLoadError);

/** Shared graph links with graph-only params open Graph; bare URLs default to Summary. */
function defaultWorkspaceView(search: WorkspaceSearch): WorkspaceView {
  if (search.view !== undefined) return search.view === 'files' ? 'graph' : search.view;
  if (
    search.node !== undefined ||
    search.kinds !== undefined ||
    search.classes !== undefined ||
    search.colorBy !== undefined ||
    search.sizeBy !== undefined ||
    search.scope !== undefined ||
    search.trace !== undefined ||
    search.layout !== undefined
  ) {
    return 'graph';
  }
  return 'summary';
}

/**
 * The one analysis address. It reads the stored analysis and renders the
 * matching view. Each view lives in its own file under `analysis/`, so the
 * progress, summary and recovery slices each replace one file.
 *
 * The query key carries the opaque credential epoch. The router removes
 * everything fetched under an older epoch when the token changes, so a late
 * response from the previous credential can never repopulate the view.
 */
export function AnalysisScreen(): ReactNode {
  const { analysisId } = useParams({ from: '/analyses/$analysisId' });
  const search = useSearch({ from: '/analyses/$analysisId' });
  const afterAnalysis = useLocation({ select: (location) => location.state.afterAnalysis });
  return (
    <AnalysisResult
      analysisId={analysisId}
      activeView={defaultWorkspaceView(search)}
      afterAnalysis={afterAnalysis}
    />
  );
}

export function AnalysisResult({
  analysisId,
  activeView,
  address,
  afterAnalysis,
  repositoryPrivate,
  repositoryDescription,
}: {
  analysisId: string;
  activeView: WorkspaceView;
  address?: RepositoryAddress;
  afterAnalysis?: 'latest' | 'commit' | undefined;
  repositoryPrivate?: boolean;
  repositoryDescription?: string | null;
}): ReactNode {
  const search = useSearch({ strict: false });
  const epoch = useCredentialStore((state) => state.epoch);
  const analysis = useQuery({
    queryKey: analysisQueryKey(analysisId, epoch),
    queryFn: ({ signal }) => getAnalysis(analysisId, { token: currentToken(), signal }),
    // No silent retry: the unavailable view offers "Try again", and a 404 (the
    // common failure: unknown, expired or private) would only be repeated.
    retry: false,
  });

  // A failed background refetch keeps the cached view; only a first failure or
  // an authoritative 404 replaces it with the neutral unavailable view.
  const isFatalError =
    analysis.isError &&
    (analysis.data === undefined ||
      (analysis.error instanceof ApiError && analysis.error.status === 404));

  const seo: DocumentSeoInput | null = (() => {
    if (analysis.isPending) {
      if (address !== undefined && repositoryPrivate !== true) {
        return buildRepositorySeo({
          owner: address.owner,
          repo: address.repo,
          graph: activeView === 'graph',
          hasSha: address.sha !== undefined,
          description: repositoryDescription,
        });
      }
      return {
        title: DEFAULT_SEO_TITLE,
        robots: 'noindex, nofollow',
        canonicalPath: '/',
      };
    }
    if (isFatalError) {
      return null;
    }
    const view = analysis.data.data;
    const kind = analysisViewKind(view.status);
    if (kind === 'summary') {
      const isPrivate = repositoryPrivate === true;
      const hasAddress = !isPrivate && address !== undefined;
      if (!hasAddress) {
        return {
          title: `${view.repository.fullName}${activeView === 'graph' ? ' graph' : ''} — gitg`,
          description: null,
          robots: 'noindex, nofollow',
          canonicalPath: '/',
        };
      }
      return buildRepositorySeo({
        owner: view.repository.owner,
        repo: view.repository.repo,
        fullName: view.repository.fullName,
        graph: activeView === 'graph',
        hasSha: address.sha !== undefined,
        description: repositoryDescription,
      });
    }
    if (kind === 'failed' || kind === 'cancelled') {
      return {
        title: 'Analysis stopped — gitg',
        robots: 'noindex, nofollow',
        canonicalPath: '/',
      };
    }
    return {
      title: `Analyzing ${view.repository.fullName} — gitg`,
      robots: 'noindex, nofollow',
      canonicalPath: '/',
    };
  })();
  useDocumentSeo(seo);

  if (analysis.isPending) {
    return isBloomOn() ? (
      <BloomWait>Loading the analysis…</BloomWait>
    ) : (
      <Screen width="mid" heading="Loading analysis">
        <Card>
          <p className="text-[var(--card-muted)]">Loading analysis…</p>
        </Card>
      </Screen>
    );
  }

  if (isFatalError) {
    return <UnavailableView error={analysis.error} />;
  }

  const view = analysis.data.data;
  const kind = analysisViewKind(view.status);

  if (kind === 'summary' && afterAnalysis) {
    const { owner, repo } = view.repository;
    const target =
      afterAnalysis === 'commit' ? { owner, repo, sha: view.commitSha } : { owner, repo };
    return (
      <Navigate
        {...repositoryLocation(target, activeView)}
        search={{ ...search, view: undefined }}
        replace
      />
    );
  }
  if (kind === 'summary') {
    const Workspace = isBloomOn() ? BloomWorkspace : GraphWorkspace;
    return (
      <CatchBoundary getResetKey={() => view.id} errorComponent={() => <WorkspaceLoadError />}>
        <Suspense
          fallback={
            isBloomOn() ? (
              <BloomWait>Loading the garden…</BloomWait>
            ) : (
              <Screen width="mid" heading="Loading workspace">
                <Card>
                  <p className="text-[var(--card-muted)]">Loading workspace…</p>
                </Card>
              </Screen>
            )
          }
        >
          <Workspace key={view.id} view={view} activeView={activeView} address={address} />
        </Suspense>
      </CatchBoundary>
    );
  }
  if (kind === 'failed' || kind === 'cancelled') {
    return <StoppedView view={view} kind={kind} />;
  }
  return <ProgressView view={view} />;
}
