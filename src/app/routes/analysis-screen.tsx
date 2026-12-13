import { useQuery } from '@tanstack/react-query';
import { useParams, useSearch } from '@tanstack/react-router';
import { lazy, type ReactNode, Suspense } from 'react';
import { Card, Screen } from '@/app/screen';
import { analysisQueryKey, analysisViewKind } from '@/modules/analysis';
import { ApiError, getAnalysis } from '@/modules/api';
import { currentToken, useCredentialStore } from '@/modules/credential';

import { ProgressView } from './analysis/progress-view';
import { StoppedView } from './analysis/stopped-view';

import { UnavailableView } from './analysis/unavailable-view';

// Sigma ships in the workspace chunk only: the entry page never downloads it.
const GraphWorkspace = lazy(() =>
  import('./analysis/graph-workspace').then((module) => ({ default: module.GraphWorkspace })),
);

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
  const epoch = useCredentialStore((state) => state.epoch);
  const analysis = useQuery({
    queryKey: analysisQueryKey(analysisId, epoch),
    queryFn: ({ signal }) => getAnalysis(analysisId, { token: currentToken(), signal }),
    // No silent retry: the unavailable view offers "Try again", and a 404 (the
    // common failure: unknown, expired or private) would only be repeated.
    retry: false,
  });

  if (analysis.isPending) {
    return (
      <Screen width="mid" heading="Loading analysis">
        <Card>
          <p className="text-[var(--card-muted)]">Loading analysis…</p>
        </Card>
      </Screen>
    );
  }

  // A failed background refetch keeps the cached view; only a first failure or
  // an authoritative 404 replaces it with the neutral unavailable view.
  if (
    analysis.isError &&
    (analysis.data === undefined ||
      (analysis.error instanceof ApiError && analysis.error.status === 404))
  ) {
    return <UnavailableView error={analysis.error} />;
  }

  const view = analysis.data.data;
  const kind = analysisViewKind(view.status);

  if (kind === 'summary') {
    return (
      <Suspense
        fallback={
          <Screen width="mid" heading="Loading workspace">
            <Card>
              <p className="text-[var(--card-muted)]">Loading workspace…</p>
            </Card>
          </Screen>
        }
      >
        <GraphWorkspace view={view} activeView={search.view ?? 'graph'} />
      </Suspense>
    );
  }
  if (kind === 'failed' || kind === 'cancelled') {
    return <StoppedView view={view} kind={kind} />;
  }
  return <ProgressView view={view} />;
}
