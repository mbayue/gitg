import { buildRepositorySeo, DEFAULT_SEO_TITLE } from '@shared/seo';
import { useQuery } from '@tanstack/react-query';
import { CatchBoundary, Navigate, useLocation, useParams, useSearch } from '@tanstack/react-router';
import { lazy, type ReactNode, Suspense } from 'react';
import { BloomWait } from '@/app/bloom-frame';
import { type DocumentSeoInput, useDocumentSeo } from '@/app/use-document-seo';
import {
  type RepositoryAddress,
  repositoryLocation,
  type WorkspaceSearch,
  type WorkspaceView,
} from '@/app/workspace-search';
import { analysisQueryKey, analysisViewKind } from '@/modules/analysis';
import { ApiError, getAnalysis } from '@/modules/api';
import { currentToken, useCredentialStore } from '@/modules/credential';
import { BloomLoadError, BloomProgress, BloomStopped, BloomUnavailable } from './bloom/screens';

const BloomWorkspace = lazy(() =>
  import('./analysis/bloom-workspace').then((module) => ({ default: module.BloomWorkspace })),
);

/**
 * Which page the title and the address name. What a person sees without a `view`
 * is the garden; `bloom-workspace` decides that.
 */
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
    search.layout !== undefined ||
    search.compare !== undefined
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
  const isAnotherCommit = useLocation({ select: ({ state }) => state.isAnotherCommit });
  return (
    <AnalysisResult
      analysisId={analysisId}
      activeView={defaultWorkspaceView(search)}
      afterAnalysis={afterAnalysis}
      isAnotherCommit={isAnotherCommit}
    />
  );
}

export function AnalysisResult({
  analysisId,
  activeView,
  address,
  afterAnalysis,
  isAnotherCommit,
  repositoryPrivate,
  repositoryDescription,
}: {
  analysisId: string;
  activeView: WorkspaceView;
  address?: RepositoryAddress;
  afterAnalysis?: 'latest' | 'commit' | undefined;
  isAnotherCommit?: boolean | undefined;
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
    return <BloomWait>Loading the analysis…</BloomWait>;
  }

  if (isFatalError) {
    return <BloomUnavailable error={analysis.error} />;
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
        {...(isAnotherCommit && { state: { isAnotherCommit } })}
        replace
      />
    );
  }
  if (kind === 'summary') {
    return (
      <CatchBoundary getResetKey={() => view.id} errorComponent={() => <BloomLoadError />}>
        <Suspense fallback={<BloomWait>Loading the garden…</BloomWait>}>
          <BloomWorkspace key={view.id} view={view} address={address} />
        </Suspense>
      </CatchBoundary>
    );
  }
  if (kind === 'failed' || kind === 'cancelled') {
    return <BloomStopped view={view} kind={kind} />;
  }
  return <BloomProgress view={view} />;
}
