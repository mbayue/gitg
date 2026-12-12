import type { ReactNode } from 'react';
import type { AnalysisView } from '@/api/contracts';
import { truncationNotice } from './facts';

/**
 * The small states every data `Answer component` shares, so a missing
 * analysis, an empty result and the `Analysis`-level cap read the same in all
 * of them.
 */

/** Rendered when a component is shown without the stored analysis. */
export function MissingAnalysis(): ReactNode {
  return <p className="text-[var(--card-muted)] text-sm">The analysis is not available.</p>;
}

/** An explicit empty result in words, never a blank space. */
export function EmptyState({ children }: { readonly children: ReactNode }): ReactNode {
  return <p className="text-[var(--card-muted)] text-sm">{children}</p>;
}

/** The cap notice for the `Analysis` itself, shown only when it was capped. */
export function TruncationNote({ view }: { readonly view: AnalysisView }): ReactNode {
  const notice = truncationNotice(view);
  if (notice === null) return null;
  return <p className="text-[var(--card-muted)] text-xs">{notice}</p>;
}
