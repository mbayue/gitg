import type { ReactNode } from 'react';
import { Card, Screen } from '@/app/screen';

/** Failed or cancelled analysis. The recovery slice replaces this body. */
export function StoppedView({ kind }: { readonly kind: 'failed' | 'cancelled' }): ReactNode {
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
