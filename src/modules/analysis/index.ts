import type { AnalysisStatus, AnalysisView } from '@/api/contracts';

/**
 * The analysis module's public surface: the start-action seam the entry screen
 * calls, and the status→view mapping the analysis route renders.
 *
 * Starting an analysis for real (request, redirect, live progress) lands in the
 * progress slice. This slice lands the interface and a stub so the entry screen
 * and the progress screen can be built independently.
 */

export interface StartRequest {
  readonly owner: string;
  readonly repo: string;
  readonly ref?: string;
}

/** Where a started analysis sends the visitor: its own analysis address. */
export interface StartOutcome {
  readonly analysisId: string;
  readonly status: AnalysisStatus;
}

export type StartAnalysis = (request: StartRequest) => Promise<StartOutcome>;

/**
 * Raised by the placeholder start action. Typed rather than a bare `Error` so
 * the entry screen can say something honest instead of echoing an error string.
 */
export class AnalysisStartUnavailableError extends Error {
  constructor() {
    super('Starting an analysis is not available yet.');
    this.name = 'AnalysisStartUnavailableError';
  }
}

/** The not-implemented stub the progress slice replaces. */
export const notImplementedStart: StartAnalysis = () =>
  Promise.reject(new AnalysisStartUnavailableError());

/**
 * The start action the entry screen calls. The progress slice replaces what
 * this returns; the entry screen keeps calling the hook unchanged.
 */
export function useStartAnalysis(): StartAnalysis {
  return notImplementedStart;
}

/** Which placeholder view the analysis route renders for a stored analysis. */
export type AnalysisViewKind = 'progress' | 'summary' | 'failed' | 'cancelled' | 'unavailable';

export function analysisViewKind(status: AnalysisStatus | 'unavailable'): AnalysisViewKind {
  switch (status) {
    case 'completed':
      return 'summary';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    case 'queued':
    case 'running':
      return 'progress';
    case 'unavailable':
      return 'unavailable';
  }
}

/** Short commit SHA for display; never invented, only shortened. */
export function shortSha(commitSha: string): string {
  return commitSha.slice(0, 7);
}

/** Repository label for headings: `owner/repo`, from the stored analysis. */
export function repositoryLabel(analysis: Pick<AnalysisView, 'repository'>): string {
  return analysis.repository.fullName;
}
