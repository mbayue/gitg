import type { ReactNode } from 'react';
import type { AnalysisView } from '@/api/contracts';
import { Card, Screen } from '@/app/screen';

/** Queued or running analysis. The progress slice replaces this body. */
export function ProgressView({ view }: { readonly view: AnalysisView }): ReactNode {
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
