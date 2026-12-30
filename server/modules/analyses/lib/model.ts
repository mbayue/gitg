import type {
  AnalysisCountsJson,
  AnalysisStatus,
  DependencyJson,
  DiagnosticJson,
  PackageJson,
} from '@server/db';
import type { RepositoryFile } from '@server/modules/repositories';

export type { AnalysisCountsJson, AnalysisStatus } from '@server/db';

/** Bumped whenever deterministic parser or graph output changes. */
export const ANALYZER_VERSION = 1;

/** The single pg-boss queue for analyses. */
export const ANALYSIS_QUEUE = 'analysis';

/** Per-stage progress percentages from the M4 spec. */
export const STAGE_PROGRESS = {
  'analysis.queued': 0,
  'analysis.started': 5,
  'repository.fetching': 10,
  'repository.parsing': 30,
  'graph.building': 80,
  'analysis.completed': 100,
  'analysis.failed': 100,
  'analysis.cancelled': 100,
} as const;

export type AnalysisStage = keyof typeof STAGE_PROGRESS;

/** Stages that end the stream and must be written once. */
export const TERMINAL_STAGES: ReadonlySet<AnalysisStage> = new Set([
  'analysis.completed',
  'analysis.failed',
  'analysis.cancelled',
]);

export interface AnalysisRepositoryView {
  readonly owner: string;
  readonly repo: string;
  readonly fullName: string;
}

/** The wire shape of `GET /analyses/:id`, also embedded in analyze responses. */
export interface AnalysisView {
  readonly id: string;
  readonly repository: AnalysisRepositoryView;
  readonly commitSha: string;
  readonly ref: string;
  readonly status: AnalysisStatus;
  readonly stage: string;
  readonly progress: number;
  readonly errorCode: string | null;
  readonly truncated: boolean;
  readonly counts: AnalysisCountsJson | null;
  readonly packages: readonly PackageJson[] | null;
  readonly dependencies: readonly DependencyJson[] | null;
  readonly diagnostics: readonly DiagnosticJson[] | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

/** One file of an analysed `Repository`, read at the analysed commit. */
export interface AnalysisFileView {
  readonly analysisId: string;
  readonly commitSha: string;
  readonly file: RepositoryFile;
}

export interface AnalysisGraphView {
  readonly analysisId: string;
  /**
   * The stored gzip of the complete graph-endpoint success body
   * (`{ analysisId, sha, truncated, graph }`). Served verbatim when the client
   * accepts gzip; decompressed once otherwise.
   */
  readonly bytes: Uint8Array;
}

/**
 * Fixed graph facts for the Ask digest (ADR 0009): analyzer file classes and
 * booleans only, never a path, folder name or dependency name.
 */
export interface AnalysisGraphFacts {
  readonly fileClasses: readonly string[];
  readonly hasInternalImports: boolean;
  readonly hasCommunities: boolean;
}

/** Job payload handed to `pg-boss`; the token is ciphertext under the encryption key. */
export interface AnalysisJobData {
  readonly analysisId: string;
  readonly owner: string;
  readonly repo: string;
  readonly commitSha: string;
  readonly encryptedToken?: string;
}
