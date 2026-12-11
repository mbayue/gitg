import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { type ReactNode, useEffect, useRef } from 'react';
import { Card, Screen } from '@/app/screen';
import { analysisQueryKey, analysisViewKind } from '@/modules/analysis';
import { getAnalysis } from '@/modules/api';
import { currentToken, useCredentialStore } from '@/modules/credential';
import { ProgressView } from './analysis/progress-view';
import { StoppedView } from './analysis/stopped-view';
import { SummaryView } from './analysis/summary-view';
import { UnavailableView } from './analysis/unavailable-view';

/**
 * The one analysis address. It reads the stored analysis and renders the
 * matching view. Each view lives in its own file under `analysis/`, so the
 * progress, summary and recovery slices each replace one file.
 *
 * The query key carries the opaque credential epoch. When the token changes,
 * everything fetched under an older epoch is removed, not just hidden: a late
 * response from the previous credential can never repopulate the view.
 */
export function AnalysisScreen(): ReactNode {
  const { analysisId } = useParams({ from: '/analyses/$analysisId' });
  const epoch = useCredentialStore((state) => state.epoch);
  const queryClient = useQueryClient();
  const previousEpoch = useRef(epoch);

  useEffect(() => {
    if (previousEpoch.current === epoch) return;
    previousEpoch.current = epoch;
    queryClient.removeQueries({
      queryKey: ['analysis'],
      predicate: (query) => query.queryKey[2] !== epoch,
    });
  }, [epoch, queryClient]);

  const analysis = useQuery({
    queryKey: analysisQueryKey(analysisId, epoch),
    queryFn: ({ signal }) => getAnalysis(analysisId, { token: currentToken(), signal }),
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

  if (analysis.isError) return <UnavailableView error={analysis.error} />;

  const view = analysis.data.data;
  const kind = analysisViewKind(view.status);

  if (kind === 'summary') return <SummaryView view={view} />;
  if (kind === 'failed' || kind === 'cancelled') {
    return <StoppedView view={view} kind={kind} />;
  }
  return <ProgressView view={view} />;
}
