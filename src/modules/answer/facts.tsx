import { createContext, type ReactNode, useContext } from 'react';
import type { AnalysisView } from '@/api/contracts';
import type { ParsedGraph } from '@/modules/graph';
import type { GraphFocusRequest } from './extensions';
import type { QuestionRequest } from './question-template';

/**
 * The one place an `Answer component` reads the stored `Analysis`.
 *
 * Components never receive facts from the model: the panel provides the
 * analysis it already loaded, and every value on screen is read from it here.
 * One provider keeps the "analysis not loaded", truncation and row-window
 * rules in a single module instead of repeating them per component.
 */
export type TableRowRequest =
  | { readonly kind: 'package-dependencies'; readonly packageName: string }
  | { readonly kind: 'dependency-dependents'; readonly dependencyName: string };

export interface AnswerFacts {
  /** The stored analysis the panel is showing. */
  readonly view: AnalysisView;
  /** Asks a new, independent `Question` (a follow-up chip or a table row tap). */
  readonly ask: (question: string) => void;
  /**
   * The loaded graph snapshot the graph-backed components read, or `null`
   * while it is still loading (or on a surface with no graph). They render
   * an honest loading/empty state instead of a fact in that case.
   */
  readonly graph: ParsedGraph | null;
  /**
   * Asks one fixed question template. gitg writes the program from the
   * stored analysis and graph, so a follow-up chip costs no model call; a
   * surface without this seam falls back to {@link ask} with gitg's own
   * wording.
   */
  readonly askTemplate?: (question: QuestionRequest) => void;
  /**
   * Asks about one table row (`PackageTable`, `DependencyTable`,
   * `TopDependencies`) without a model call. Falls back to {@link ask} when
   * omitted.
   */
  readonly askTableRow?: (request: TableRowRequest) => void;
  /**
   * Focuses the Sigma graph on a `FocusGraph` slice without a model call
   * (graph table row tap). Falls back to a no-op when the surface has no
   * graph; the direction is resolved in the browser, never by the model.
   */
  readonly focusGraph?: (request: GraphFocusRequest) => void;
  /**
   * Selects one graph node without a model call (graph table row tap).
   * Falls back to a no-op when the surface has no graph.
   */
  readonly selectGraphNode?: (nodeId: string) => void;
  /**
   * Opens the workspace's blast radius view for one graph node, without a
   * model call (the Blast radius answer's action). Falls back to a no-op
   * when the surface has no such view. The node id is the seed the answer
   * already resolved, so the view opens on exactly that file.
   */
  readonly openBlastView?: (nodeId: string) => void;
  /**
   * The questions already asked in this visit, by gitg's wording. A chip never
   * offers one of these again.
   */
  readonly asked?: ReadonlySet<string>;
  /** The picture an `Answer` stands beside, for the words of a `Stage direction`. */
  readonly surface?: AnswerSurface;
}

/** Today's graph, or the flowers of Bloom (ADR 0013). */
export type AnswerSurface = 'graph' | 'garden';

const AnswerFactsContext = createContext<AnswerFacts | null>(null);

export function AnswerFactsProvider({
  view,
  ask,
  graph = null,
  askTemplate,
  askTableRow,
  focusGraph,
  selectGraphNode,
  openBlastView,
  asked,
  surface,
  children,
}: {
  readonly view: AnalysisView;
  readonly ask: (question: string) => void;
  readonly graph?: ParsedGraph | null;
  readonly askTemplate?: (question: QuestionRequest) => void;
  readonly askTableRow?: (request: TableRowRequest) => void;
  readonly focusGraph?: (request: GraphFocusRequest) => void;
  readonly selectGraphNode?: (nodeId: string) => void;
  readonly openBlastView?: (nodeId: string) => void;
  readonly asked?: ReadonlySet<string>;
  readonly surface?: AnswerSurface;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <AnswerFactsContext.Provider
      value={{
        view,
        ask,
        graph,
        ...(askTemplate ? { askTemplate } : {}),
        ...(askTableRow ? { askTableRow } : {}),
        ...(focusGraph ? { focusGraph } : {}),
        ...(selectGraphNode ? { selectGraphNode } : {}),
        ...(openBlastView ? { openBlastView } : {}),
        ...(asked !== undefined ? { asked } : {}),
        ...(surface !== undefined ? { surface } : {}),
      }}
    >
      {children}
    </AnswerFactsContext.Provider>
  );
}

/**
 * The stored analysis, or `null` when a component was rendered without one.
 * Components render a calm placeholder instead of a fact in that case.
 */
export function useAnswerFacts(): AnswerFacts | null {
  return useContext(AnswerFactsContext);
}

/** Every count `Stat` can show; the `Stat` schema's enum is built from this list. */
export const STAT_METRICS = [
  'files',
  'folders',
  'packages',
  'dependencies',
  'diagnostics',
] as const;

export type StatMetric = (typeof STAT_METRICS)[number];

const STAT_LABELS: Readonly<Record<StatMetric, string>> = {
  files: 'Files indexed',
  folders: 'Folders',
  packages: 'Packages',
  dependencies: 'Package dependencies',
  diagnostics: 'Diagnostics',
};

export function statLabel(metric: StatMetric): string {
  return STAT_LABELS[metric];
}

/**
 * Reads one count from the stored analysis. `null` means the analysis does not
 * carry the value (not completed, or never recorded); it is never shown as 0.
 */
export function statValue(view: AnalysisView, metric: StatMetric): number | null {
  switch (metric) {
    case 'files':
      return view.counts?.files ?? null;
    case 'folders':
      return view.counts?.folders ?? null;
    case 'packages':
      return view.packages?.length ?? null;
    case 'dependencies':
      return view.dependencies?.length ?? null;
    case 'diagnostics':
      return view.diagnostics?.length ?? null;
  }
}

/** The row limit every data component uses when the model does not set one. */
export const DEFAULT_ROW_LIMIT = 10;
export const MAX_ROW_LIMIT = 50;

export interface RowWindow<T> {
  readonly rows: readonly T[];
  readonly total: number;
  readonly hidden: number;
}

/**
 * The one row-window rule: show at most `limit`, and report how many rows exist
 * in total so a component can say how many more there are instead of hiding
 * them silently.
 */
export function limitRows<T>(rows: readonly T[] | null, limit: number | undefined): RowWindow<T> {
  const all = rows ?? [];
  const requested = limit ?? DEFAULT_ROW_LIMIT;
  const bounded = Math.min(Math.max(1, requested), MAX_ROW_LIMIT);
  return {
    rows: all.slice(0, bounded),
    total: all.length,
    hidden: Math.max(0, all.length - bounded),
  };
}

/** The `Analysis`-level cap notice every data component shows when capped. */
export function truncationNotice(view: AnalysisView): string | null {
  return view.truncated
    ? 'This repository is large, so some analysis limits were reached and these results may be incomplete.'
    : null;
}
