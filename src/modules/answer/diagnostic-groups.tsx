import { type ReactNode, useMemo } from 'react';
import type { AnalysisDiagnostic } from '@/api/contracts';
import { limitRows, useAnswerFacts } from './facts';
import { plural } from './garden';
import { EmptyState, formatDiagnosticTitle, MissingAnalysis, TruncationNote } from './parts';

/**
 * `DiagnosticGroups`: diagnostics grouped by code, with a few example paths
 * per group. Codes and paths are read from the stored `Analysis`; only the
 * optional code filter and row limit come from the model.
 */

/** Example paths shown per group; the full list stays out of the answer. */
const EXAMPLE_PATHS_PER_GROUP = 3;

export interface DiagnosticGroup {
  readonly code: string;
  readonly total: number;
  readonly examples: readonly string[];
}

export function groupDiagnostics(
  diagnostics: readonly AnalysisDiagnostic[],
  code: string | undefined,
): DiagnosticGroup[] {
  const groups = new Map<string, { total: number; examples: string[] }>();
  for (const diagnostic of diagnostics) {
    if (code !== undefined && diagnostic.code !== code) continue;
    let group = groups.get(diagnostic.code);
    if (group === undefined) {
      group = { total: 0, examples: [] };
      groups.set(diagnostic.code, group);
    }
    group.total += 1;
    if (
      diagnostic.path !== null &&
      group.examples.length < EXAMPLE_PATHS_PER_GROUP &&
      !group.examples.includes(diagnostic.path)
    ) {
      group.examples.push(diagnostic.path);
    }
  }

  return [...groups.entries()]
    .map(([groupCode, group]) => ({
      code: groupCode,
      total: group.total,
      examples: group.examples,
    }))
    .sort((left, right) => right.total - left.total || left.code.localeCompare(right.code));
}

export function DiagnosticGroupsView({
  code,
  limit,
  examplePaths,
}: {
  readonly code?: string | null;
  readonly limit?: number | null;
  readonly examplePaths?: boolean | null;
}): ReactNode {
  const facts = useAnswerFacts();
  const graph = facts?.graph ?? null;
  const nodeByPath = useMemo(() => {
    const byPath = new Map<string, NonNullable<typeof graph>['nodes'][number]>();
    for (const node of graph?.nodes ?? []) {
      if (node.attributes.path !== '' && !byPath.has(node.attributes.path)) {
        byPath.set(node.attributes.path, node);
      }
    }
    return byPath;
  }, [graph]);
  if (facts === null) return <MissingAnalysis />;

  const { view } = facts;
  if (view.diagnostics === null) {
    return <EmptyState>This analysis does not include diagnostics.</EmptyState>;
  }
  if (view.diagnostics.length === 0) {
    return <EmptyState>No diagnostics were reported for this analysis.</EmptyState>;
  }

  const filter = code ?? undefined;
  const groups = groupDiagnostics(view.diagnostics, filter);
  if (groups.length === 0) {
    return (
      <EmptyState>
        No diagnostics with the code{' '}
        <code translate="no" className="font-mono">
          {filter}
        </code>{' '}
        were reported.
      </EmptyState>
    );
  }

  const window = limitRows(groups, limit ?? undefined);
  const total = groups.reduce((sum, group) => sum + group.total, 0);
  const showExamples = examplePaths ?? true;

  const { garden } = facts;
  if (garden !== undefined) {
    return (
      <section aria-label="Diagnostics" className="flex flex-col gap-4">
        {window.rows.map((group) => (
          <div key={group.code}>
            <p className="[overflow-wrap:anywhere]">
              <strong>{formatDiagnosticTitle(group.code)}</strong>, {plural(group.total, 'time')}
              <span className="block text-sm" translate="no">
                {group.code}
              </span>
            </p>
            {showExamples &&
              group.examples.length > 0 &&
              garden.rows({
                items: group.examples,
                first: EXAMPLE_PATHS_PER_GROUP,
                rowOf: (path) => {
                  const node = nodeByPath.get(path);
                  const select = facts.selectGraphNode;
                  return {
                    key: path,
                    name: path,
                    ...(node !== undefined && {
                      nodeId: node.key,
                      ...(select !== undefined && { onUse: () => select(node.key) }),
                    }),
                  };
                },
              })}
          </div>
        ))}
        {window.hidden > 0 && (
          <p className="text-sm">
            Showing the {window.rows.length.toLocaleString()} most frequent of{' '}
            {window.total.toLocaleString()} codes.
          </p>
        )}
        <TruncationNote view={view} />
      </section>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="font-medium text-sm">
          {filter === undefined ? 'Diagnostics by code' : 'Diagnostics with this code'}
        </span>
        <span className="text-[var(--wb-muted)] text-sm tabular-nums">
          {total.toLocaleString()} {total === 1 ? 'diagnostic' : 'diagnostics'} in {groups.length}{' '}
          {groups.length === 1 ? 'code' : 'codes'}
        </span>
      </div>

      <ul className="flex flex-col gap-2">
        {window.rows.map((group) => (
          <li
            key={group.code}
            className="flex flex-col gap-1 rounded-[var(--radius-sm)] border border-[var(--wb-line)] px-4 py-3"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-sm font-semibold [overflow-wrap:anywhere]">
                  {formatDiagnosticTitle(group.code)}
                </span>
                <code
                  translate="no"
                  className="font-mono text-sm text-[var(--wb-muted)] [overflow-wrap:anywhere]"
                >
                  {group.code}
                </code>
              </div>
              <span className="text-[var(--wb-muted)] text-sm tabular-nums">
                {group.total.toLocaleString()} {group.total === 1 ? 'diagnostic' : 'diagnostics'}
              </span>
            </div>
            {showExamples && group.examples.length > 0 ? (
              <ul className="mt-1 flex flex-col gap-0.5">
                {group.examples.map((path) => (
                  <li key={path}>
                    <code
                      translate="no"
                      className="text-[var(--wb-muted)] text-sm [overflow-wrap:anywhere]"
                    >
                      {path}
                    </code>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>

      {window.hidden > 0 ? (
        <p className="text-[var(--wb-muted)] text-sm">
          Showing the {window.rows.length} most frequent of {window.total} codes.
        </p>
      ) : null}
      <TruncationNote view={view} />
    </div>
  );
}
