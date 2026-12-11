import type { ReactNode } from 'react';
import type { AnalysisView } from '@/api/contracts';
import { Card, Screen } from '@/app/screen';
import { shortSha } from '@/modules/analysis';

/** Completed analysis. The summary slice replaces this body. */
export function SummaryView({ view }: { readonly view: AnalysisView }): ReactNode {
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

function Stat({ label, value }: { readonly label: string; readonly value: number }): ReactNode {
  return (
    <div>
      <dt className="text-[var(--card-muted)] text-[var(--text-sm)]">{label}</dt>
      <dd className="text-[var(--text-display)] font-semibold">{value.toLocaleString()}</dd>
    </div>
  );
}
