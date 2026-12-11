import type { AnalysisStatus, AnalysisView } from '@/api/contracts';
import { ApiError, problemKind, type StartAnalysisResponse, startAnalysis } from '@/modules/api';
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

/** What the entry screen should do with a failed start, in calm user terms. */
export type StartFailure =
  | { readonly kind: 'private-access'; readonly message: string }
  | { readonly kind: 'rate-limit'; readonly message: string; readonly retryAfterSeconds: number }
  | { readonly kind: 'queue-full'; readonly message: string }
  | { readonly kind: 'other'; readonly message: string };

/** The explanation shown when a repository is missing or private. */
export const PRIVATE_ACCESS_MESSAGE =
  'This repository was not found, or it is private. Add a GitHub token with access to it, then press Analyze again.';

const GENERIC_START_FAILURE = 'That did not work. Try again in a moment.';
const DEFAULT_RATE_LIMIT_SECONDS = 30;

/**
 * Maps a start failure to the entry screen's next step. Only stable problem
 * kinds and the client's own calm messages are read, so server text, an
 * upstream body or the token can never reach the screen through this path.
 */
export function startFailure(error: unknown): StartFailure {
  if (!(error instanceof ApiError)) {
    return { kind: 'other', message: GENERIC_START_FAILURE };
  }

  const kind = problemKind(error.code, error.status);
  if (kind === 'repository-not-found') {
    return { kind: 'private-access', message: PRIVATE_ACCESS_MESSAGE };
  }
  // GitHub rejects an unauthenticated or under-scoped token with 401/403.
  if (error.status === 401 || error.status === 403) {
    return { kind: 'private-access', message: PRIVATE_ACCESS_MESSAGE };
  }
  if (kind === 'rate-limit') {
    return {
      kind: 'rate-limit',
      message: error.message,
      retryAfterSeconds: error.retryAfterSeconds ?? DEFAULT_RATE_LIMIT_SECONDS,
    };
  }
  if (kind === 'queue-full') {
    return { kind: 'queue-full', message: error.message };
  }
  return { kind: 'other', message: error.message };
}

const FAILURE_EXPLANATIONS: Readonly<Record<string, string>> = {
  ANALYSIS_TIMEOUT:
    'The analysis took too long and was stopped. Nothing was saved. This is usually temporary.',
  REPO_NOT_FOUND:
    'The repository or revision could not be found when the analysis started. Nothing was saved.',
  GITHUB_UNAVAILABLE:
    'GitHub was unavailable while the repository was downloaded. Nothing was saved. This is usually temporary.',
  ANALYSIS_TOKEN_UNREADABLE:
    'The stored GitHub token could not be read. Enter the token again, then analyze again.',
  ANALYSIS_ENQUEUE_FAILED:
    'The analysis could not be queued. Nothing was saved. This is usually temporary.',
  ANALYSIS_ORPHANED:
    'The analysis stopped receiving work. Nothing was saved. This is usually temporary.',
  ANALYSIS_FAILED: 'The analysis stopped before it finished. Nothing was saved.',
};

const GENERIC_FAILURE =
  'The analysis stopped before it finished. Nothing was saved. This is usually temporary.';

/**
 * Plain words for a stopped analysis. A cancelled analysis is always described
 * as cancelled, never as failed; the stored error code is never shown.
 */
export function failureExplanation(
  status: 'failed' | 'cancelled',
  errorCode: string | null,
): string {
  if (status === 'cancelled') return 'This analysis was cancelled, so no result was saved.';
  if (errorCode !== null && Object.hasOwn(FAILURE_EXPLANATIONS, errorCode)) {
    return FAILURE_EXPLANATIONS[errorCode] ?? GENERIC_FAILURE;
  }
  return GENERIC_FAILURE;
}

/** The honest reconnect sentence: attempt counts, and the job is not lost. */
export function reconnectMessage(attempt: number, maxAttempts: number): string {
  return `Reconnecting, attempt ${attempt} of ${maxAttempts}. The analysis keeps running on the server.`;
}
