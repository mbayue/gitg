import type { ReactNode } from 'react';
import type { AnalysisDependency } from '@/api/contracts';
import { useAnswerFacts } from './facts';
import { plural } from './garden';
import { EmptyState, formatDependencyKind, MissingAnalysis, TruncationNote } from './parts';

/**
 * `DependencyBreakdown`: the mix of declared dependencies as a bar chart.
 *
 * The group labels and counts are read from the stored `Analysis`; only the
 * grouping (`by`) comes from the model. Bars are decoration: every value is
 * also text.
 */

/** More ecosystems or kinds than this wait behind the button under the list. */
const MAX_BREAKDOWN_GROUPS = 12;

export interface MixRow {
  readonly label: string;
  readonly count: number;
  readonly share: number;
}

export function mixRows(
  dependencies: readonly AnalysisDependency[],
  by: 'ecosystem' | 'kind',
): MixRow[] {
  const counts = new Map<string, number>();
  for (const dependency of dependencies) {
    const key = by === 'ecosystem' ? dependency.ecosystem : dependency.kind;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const total = dependencies.length;
  return [...counts.entries()]
    .map(([label, count]) => ({
      label,
      count,
      share: total === 0 ? 0 : Math.round((count / total) * 100),
    }))
    .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label));
}

export function DependencyBreakdownView({ by }: { readonly by: 'ecosystem' | 'kind' }): ReactNode {
  const facts = useAnswerFacts();
  if (facts === null) return <MissingAnalysis />;

  const { view } = facts;
  if (view.dependencies === null) {
    return <EmptyState>This analysis does not include a dependency list.</EmptyState>;
  }

  const groups = mixRows(view.dependencies, by);
  if (groups.length === 0) {
    return <EmptyState>No dependencies were recorded in this analysis.</EmptyState>;
  }

  const total = view.dependencies.length;
  const axis = by === 'ecosystem' ? 'ecosystem' : 'dependency kind';
  const formatGroupLabel = (label: string): string =>
    by === 'kind' ? formatDependencyKind(label) : label;

  return (
    <section aria-label={`Dependencies by ${axis}`} className="flex flex-col gap-2">
      <p>
        <strong>{plural(total, 'declared dependency', 'declared dependencies')}</strong>, by {axis}.
      </p>
      {facts.garden.rows({
        items: groups,
        first: MAX_BREAKDOWN_GROUPS,
        rowOf: (row) => ({
          key: row.label,
          name: formatGroupLabel(row.label),
          value: `${row.count.toLocaleString()}, ${row.share}%`,
          share: row.share,
        }),
      })}
      <TruncationNote view={view} />
    </section>
  );
}
