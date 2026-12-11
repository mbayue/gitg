import type { AnalysisStatus, AnalysisView } from '@/api/contracts';
import { type StartAnalysisResponse, startAnalysis } from '@/modules/api';
import { currentToken } from '@/modules/credential';

/**
 * The analysis module's public surface: the start action the entry screen
 * calls, the status→view mapping the analysis route renders, and the pure
 * progress rules the progress view applies to streamed events.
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
 * Kept for the entry screen, which names this error to say something honest
 * when the start action is unavailable. Starting is implemented now, so this is
 * never thrown; it stays exported so that import keeps compiling.
 */
export class AnalysisStartUnavailableError extends Error {
  constructor() {
    super('Starting an analysis is not available yet.');
    this.name = 'AnalysisStartUnavailableError';
  }
}

/**
 * Reads the analysis address out of either success shape. A `200` is a
 * completed result; a `202` is an accepted analysis whose status must be read,
 * because queuing can already have failed.
 */
export function startOutcome(response: StartAnalysisResponse): StartOutcome {
  if (response.kind === 'completed') {
    return { analysisId: response.response.data.id, status: response.response.data.status };
  }
  return {
    analysisId: response.response.data.analysisId,
    status: response.response.data.status,
  };
}

/**
 * The start action: one `POST` through the shared API client, with the token in
 * a header. A mutation is never retried automatically, so a failure surfaces
 * once and the visitor decides.
 */
export async function runStartAnalysis(request: StartRequest): Promise<StartOutcome> {
  const ref = request.ref?.trim() ?? '';
  return startOutcome(
    await startAnalysis(
      {
        owner: request.owner,
        repo: request.repo,
        ...(ref.length > 0 ? { ref } : {}),
      },
      { token: currentToken() },
    ),
  );
}

/** The start action the entry screen calls. */
export function useStartAnalysis(): StartAnalysis {
  return runStartAnalysis;
}

/** Which view the analysis route renders for a stored analysis. */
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

/**
 * The TanStack Query key for one analysis. It varies on the credential epoch,
 * which is opaque and changes with the token, so a late response fetched with
 * an old credential can never land on the current key. The token itself is
 * never part of a key.
 */
export function analysisQueryKey(
  analysisId: string,
  epoch: number,
): readonly ['analysis', string, number] {
  return ['analysis', analysisId, epoch];
}

/** The six stages the progress screen shows, in order. */
export const PROGRESS_STAGES = [
  'Fetching archive',
  'Indexing files',
  'Parsing sources',
  'Resolving packages',
  'Building graph',
  'Saving result',
] as const;

export type TerminalStatus = 'completed' | 'failed' | 'cancelled';

/** The terminal status a stage reports, or `null` for a stage that keeps running. */
export function terminalStatusForStage(stage: string): TerminalStatus | null {
  switch (stage) {
    case 'analysis.completed':
      return 'completed';
    case 'analysis.failed':
      return 'failed';
    case 'analysis.cancelled':
      return 'cancelled';
    default:
      return null;
  }
}

/**
 * Which of the six displayed stages a server stage belongs to. Server stages
 * are coarser than the display list: parsing covers indexing and parsing, and
 * package resolution finishes inside the graph build.
 */
export function progressStageIndex(stage: string): number {
  switch (stage) {
    case 'repository.parsing':
      return 2;
    case 'graph.building':
      return 4;
    case 'analysis.completed':
      return 5;
    default:
      return 0;
  }
}

/** A running update derived from one stream event. */
export interface ProgressUpdate {
  readonly status: 'running';
  readonly stage: string;
  readonly progress: number;
}

/**
 * The cache update for a non-terminal event, or `null` when the event is
 * terminal and must be reconciled by reading the stored analysis. Reaching 100
 * percent is never turned into a completed status here.
 */
export function progressUpdate(event: {
  readonly stage: string;
  readonly progress: number;
}): ProgressUpdate | null {
  if (terminalStatusForStage(event.stage) !== null) return null;
  return { status: 'running', stage: event.stage, progress: event.progress };
}

/**
 * The status to show when a terminal event cannot be reconciled. A failed or
 * cancelled analysis is never left looking like it is running; a completed
 * event is never shown as success without the stored analysis confirming it.
 */
export function unreconciledTerminalStatus(stage: string): 'failed' | 'cancelled' | null {
  const terminal = terminalStatusForStage(stage);
  return terminal === 'failed' || terminal === 'cancelled' ? terminal : null;
}
