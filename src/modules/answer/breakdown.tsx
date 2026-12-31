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
 * also text, and a visually hidden table gives the chart one text alternative.
 */

/** More distinct ecosystems or kinds than this are not a readable chart. */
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
  const rows = groups.slice(0, MAX_BREAKDOWN_GROUPS);

  const total = view.dependencies.length;
  const axis = by === 'ecosystem' ? 'ecosystem' : 'dependency kind';
  const formatGroupLabel = (label: string): string =>
    by === 'kind' ? formatDependencyKind(label) : label;

  if (facts.garden !== undefined) {
    return (
      <section aria-label={`Dependencies by ${axis}`} className="flex flex-col gap-2">
        <p>
          <strong>{plural(total, 'declared dependency', 'declared dependencies')}</strong>, by{' '}
          {axis}.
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

  return (
    <figure
      aria-label={`Dependencies by ${axis}: ${rows
        .map((row) => `${formatGroupLabel(row.label)} ${row.count}`)
        .join(', ')}`}
      className="flex flex-col gap-3 rounded-[var(--radius-sm)] border border-[var(--wb-line)] px-4 py-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="font-medium text-sm">Dependencies by {axis}</span>
        <span className="text-[var(--wb-muted)] text-sm tabular-nums">
          {total.toLocaleString()} declared {total === 1 ? 'dependency' : 'dependencies'}
        </span>
      </div>

      <ul aria-hidden="true" className="flex flex-col gap-2">
        {rows.map((row) => (
          <li key={row.label} className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span translate="no" className="min-w-0 [overflow-wrap:anywhere]">
                {formatGroupLabel(row.label)}
              </span>
              <span className="shrink-0 text-[var(--wb-muted)] tabular-nums">
                {row.count.toLocaleString()} · {row.share}%
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--wb-surface)]">
              <div
                style={{ width: `${row.share}%` }}
                className="h-full rounded-full bg-[var(--wb-accent)]"
              />
            </div>
          </li>
        ))}
      </ul>

      <table className="sr-only">
        <caption>Dependencies by {axis}</caption>
        <thead>
          <tr>
            <th scope="col">{axis}</th>
            <th scope="col">Dependencies</th>
            <th scope="col">Share</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label}>
              <th scope="row">{formatGroupLabel(row.label)}</th>
              <td>{row.count}</td>
              <td>{row.share}%</td>
            </tr>
          ))}
        </tbody>
      </table>

      {rows.length < groups.length ? (
        <p className="text-[var(--wb-muted)] text-sm">
          Showing the largest {rows.length} of {groups.length} groups.
        </p>
      ) : null}
      <TruncationNote view={view} />
    </figure>
  );
}
