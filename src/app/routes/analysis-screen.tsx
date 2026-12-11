import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { Card, Screen } from '@/app/screen';
import { analysisViewKind, shortSha } from '@/modules/analysis';
import { ApiError, getAnalysis } from '@/modules/api';
import { currentToken, useCredentialStore } from '@/modules/credential';

/**
 * The one analysis address. It reads the stored analysis and renders the
 * matching view: progress while it runs, the summary once it completes, and a
 * neutral unavailable page for an unknown, expired or inaccessible analysis.
 *
 * The progress, summary, failure and recovery views are filled in by their own
 * slices; these placeholders keep the extension points and the honest states.
 */
export function AnalysisScreen(): ReactNode {
  const { analysisId } = useParams({ from: '/analyses/$analysisId' });
  const epoch = useCredentialStore((state) => state.epoch);

  const analysis = useQuery({
    queryKey: ['analysis', analysisId, epoch],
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

  if (analysis.isError) {
    const error = analysis.error;
    const unavailable = error instanceof ApiError && error.status === 404;
    return (
      <Screen width="mid" heading="Analysis unavailable">
        <Card>
          <h1 className="mb-2 text-[var(--text-display)] font-semibold">
            {unavailable ? 'Analysis unavailable' : 'Could not load this analysis'}
          </h1>
          <p className="mb-5 text-[var(--card-muted)]">
            {unavailable
              ? 'It may have expired, or it belongs to a private repository. Private results disappear one hour after they finish, and a refresh clears your token. Enter the repository again to start a new analysis.'
              : error instanceof ApiError
                ? error.message
                : 'Try again in a moment.'}
          </p>
          <a
            href="/"
            className="inline-flex h-12 items-center rounded-[var(--radius-sm)] bg-[var(--accent)] px-5 font-semibold text-[var(--accent-ink)]"
          >
            Back to search
          </a>
        </Card>
      </Screen>
    );
  }

  const view = analysis.data.data;
  const kind = analysisViewKind(view.status);

  if (kind === 'summary') {
    return (
      <Screen width="wide" heading="Analysis summary">
        <Card>
          <h1 className="mb-1 text-[var(--text-display)] font-semibold">
            {view.repository.fullName}
          </h1>
          <p className="mb-4 text-[var(--card-muted)] text-[var(--text-sm)]">
            {view.ref} @ {shortSha(view.commitSha)}
          </p>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat label="Files indexed" value={view.counts?.files ?? 0} />
            <Stat label="Packages" value={view.packages?.length ?? 0} />
            <Stat label="Package dependencies" value={view.dependencies?.length ?? 0} />
            <Stat label="Diagnostics" value={view.diagnostics?.length ?? 0} />
          </dl>
        </Card>
      </Screen>
    );
  }

  if (kind === 'failed' || kind === 'cancelled') {
    return (
      <Screen width="mid" heading="Analysis stopped">
        <Card>
          <h1 className="mb-2 text-[var(--text-display)] font-semibold">
            {kind === 'failed' ? 'Analysis failed' : 'Analysis cancelled'}
          </h1>
          <p className="text-[var(--card-muted)]">
            {kind === 'failed'
              ? 'The analysis stopped before it finished. Nothing was saved. This is usually temporary.'
              : 'This analysis was cancelled, so no result was saved.'}
          </p>
        </Card>
      </Screen>
    );
  }

  return (
    <Screen width="mid" heading="Analysis progress">
      <Card>
        <h1 className="mb-1 text-[var(--text-display)] font-semibold">
          {view.repository.fullName}
        </h1>
        <p className="mb-4 text-[var(--card-muted)] text-[var(--text-sm)]">
          {view.ref} · {view.status === 'queued' ? 'Queued' : 'Analyzing'}
        </p>
        <div
          className="h-1.5 overflow-hidden rounded-full bg-[var(--field)]"
          role="progressbar"
          aria-valuenow={view.progress}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div className="h-full bg-[var(--accent)]" style={{ width: `${view.progress}%` }} />
        </div>
        <p className="mt-2 text-[var(--card-muted)] text-[var(--text-sm)]" aria-live="polite">
          {view.stage} · {view.progress}%
        </p>
      </Card>
    </Screen>
  );
}

function Stat({ label, value }: { readonly label: string; readonly value: number }): ReactNode {
  return (
    <div>
      <dt className="text-[var(--card-muted)] text-[var(--text-sm)]">{label}</dt>
      <dd className="text-[var(--text-display)] font-semibold">{value.toLocaleString()}</dd>
    </div>
  );
}
