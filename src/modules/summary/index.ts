import type { AnalysisDiagnostic, AnalysisView } from '@/api/contracts';
import { shortSha } from '@/modules/analysis';

/**
 * The summary screen's pure view model. It maps the stored analysis to exactly
 * the values the screen shows, so the screen itself is a dumb renderer and the
 * mapping is testable without a browser.
 *
 * Everything here comes from the stored analysis. Nothing is read from the
 * graph, and nothing is invented: a value the analysis does not carry is
 * `null` so the screen can say so plainly instead of showing a fake zero.
 */

/** One row of the Packages table. */
export interface SummaryPackageRow {
  readonly name: string;
  readonly path: string;
  /** The package ecosystem from its manifest, for example `npm` or `cargo`. */
  readonly ecosystem: string;
  readonly dependencies: number;
}

/** One row of the Diagnostics list. */
export interface SummaryDiagnosticRow {
  readonly code: string;
  /** `null` for a diagnostic that covers the whole repository. */
  readonly path: string | null;
  readonly message: string;
}

export interface SummaryCounts {
  /** 
ull when the stored analysis carries no file count. */
  readonly files: number | null;
  readonly packages: number;
  readonly dependencies: number;
  readonly diagnostics: number;
}

export interface SummaryModel {
  readonly repository: string;
  readonly revision: string;
  readonly shortSha: string;
  /** ISO completion time, or `null` if the analysis has not completed. */
  readonly completedAt: string | null;
  readonly counts: SummaryCounts;
  readonly packages: readonly SummaryPackageRow[];
  readonly diagnostics: readonly SummaryDiagnosticRow[];
  readonly truncated: boolean;
  /**
   * Whether this result was already saved before the visitor arrived. A result
   * that completed while the page was open was watched, not reopened.
   */
  readonly alreadySaved: boolean;
}

function countDependencies(
  dependencies: AnalysisView['dependencies'],
  manifestPath: string,
): number {
  if (dependencies === null) return 0;
  let count = 0;
  for (const dependency of dependencies) {
    if (dependency.manifestPath === manifestPath) count += 1;
  }
  return count;
}

function diagnosticRows(diagnostics: AnalysisView['diagnostics']): readonly SummaryDiagnosticRow[] {
  if (diagnostics === null) return [];
  return diagnostics.map((diagnostic: AnalysisDiagnostic) => ({
    code: diagnostic.code,
    path: diagnostic.path,
    message: diagnostic.message,
  }));
}

export interface SummaryOptions {
  /** When this page was opened, in epoch milliseconds. */
  readonly pageLoadedAt: number;
  /**
   * Whether this session watched the analysis run. When known it decides the
   * wording; when omitted the completion time is compared with the page load.
   */
  readonly watched?: boolean;
}

const watchedAnalyses = new Set<string>();

/** Records that this session watched the analysis progress screen. */
export function markWatched(analysisId: string): void {
  watchedAnalyses.add(analysisId);
}

/** Whether this session watched the analysis progress screen. */
export function wasWatched(analysisId: string): boolean {
  return watchedAnalyses.has(analysisId);
}

/** Maps the stored analysis to the summary screen's view model. */
export function summaryView(view: AnalysisView, options: SummaryOptions): SummaryModel {
  const packages = view.packages ?? [];
  const diagnostics = diagnosticRows(view.diagnostics);
  const completedMs = view.completedAt === null ? null : Date.parse(view.completedAt);

  return {
    repository: view.repository.fullName,
    revision: view.ref,
    shortSha: shortSha(view.commitSha),
    completedAt: view.completedAt,
    counts: {
      files: view.counts?.files ?? null,
      packages: packages.length,
      dependencies: view.dependencies?.length ?? 0,
      diagnostics: diagnostics.length,
    },
    packages: packages.map((pkg) => ({
      // The manifest name when present, else the manifest path; never blank.
      name: pkg.name !== undefined && pkg.name.length > 0 ? pkg.name : pkg.manifestPath,
      // A Package at the repository root has an empty path: label it instead.
      path: pkg.rootPath.length === 0 ? 'Repository root' : pkg.rootPath,
      ecosystem: pkg.ecosystem,
      dependencies: countDependencies(view.dependencies, pkg.manifestPath),
    })),
    diagnostics,
    truncated: view.truncated,
    // Completed before this document loaded: the visitor opened a saved
    // result. A result that finishes while the page is open was watched.
    alreadySaved:
      completedMs !== null &&
      (options.watched === undefined ? completedMs < options.pageLoadedAt : !options.watched),
  };
}

export interface FormatCompletedAtOptions {
  readonly locale?: string;
  readonly timeZone?: string;
}

/**
 * Formats an ISO completion time for the summary meta row. Returns `null` when
 * the analysis has no completion time, so the screen can omit the sentence
 * rather than print an invalid date.
 */
export function formatCompletedAt(
  iso: string | null,
  options: FormatCompletedAtOptions = {},
): string | null {
  if (iso === null) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;

  return new Intl.DateTimeFormat(options.locale ?? undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...(options.timeZone !== undefined ? { timeZone: options.timeZone } : {}),
  }).format(date);
}
