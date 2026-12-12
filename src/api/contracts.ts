/**
 * The wire contracts the frontend codes against, declared independently of the
 * server so `contracts.check.ts` can prove them equivalent to the server's own
 * Zod schemas: a server shape change that the client has not followed fails the
 * frontend's typecheck.
 *
 * Eden Treaty's inferred client is not usable here. Every route registrar takes
 * a generic `App extends AnyElysia`, and TypeScript resolves `app.get(...)`
 * against that constraint, so `App['~Routes']` collapses to `any` and the
 * inferred client type is a union of callables rather than a route tree.
 */

export type AnalysisStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface AnalysisCounts {
  readonly files: number;
  readonly folders: number;
  readonly nodes: number;
  readonly edges: number;
}

export interface AnalysisPackage {
  readonly ecosystem: string;
  readonly manager: string;
  readonly name?: string;
  readonly rootPath: string;
  readonly manifestPath: string;
}

export interface AnalysisDependency {
  readonly ecosystem: string;
  readonly name: string;
  readonly versionSpec?: string;
  readonly kind: string;
  readonly manifestPath: string;
  readonly packageRootPath: string;
  readonly indirect?: boolean;
  readonly replacedBy?: string;
  readonly reference?: string;
  readonly scope?: string;
}

export interface AnalysisDiagnostic {
  readonly path: string | null;
  readonly code: string;
  readonly message: string;
}

/** `GET /api/v1/analyses/:id` payload. */
export interface AnalysisView {
  readonly id: string;
  readonly repository: {
    readonly owner: string;
    readonly repo: string;
    readonly fullName: string;
  };
  readonly commitSha: string;
  readonly ref: string;
  readonly status: AnalysisStatus;
  readonly stage: string;
  readonly progress: number;
  readonly errorCode: string | null;
  readonly truncated: boolean;
  readonly counts: AnalysisCounts | null;
  packages: AnalysisPackage[] | null;
  dependencies: AnalysisDependency[] | null;
  diagnostics: AnalysisDiagnostic[] | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

/** `POST /api/v1/repositories/:owner/:repo/analyze` `202` payload. */
export interface AnalyzeAccepted {
  readonly analysisId: string;
  readonly status: AnalysisStatus;
}

/** One Island of a World: a Package (or, later, a folder or the repository root). */
export interface WorldSubfolder {
  readonly path: string;
  readonly label: string;
  readonly files: number;
}

export interface WorldIsland {
  /** Stable key; positions are derived from it in the browser. */
  readonly key: string;
  readonly label: string;
  readonly kind: 'package' | 'folder' | 'root' | 'kind' | 'other';
  readonly path: string;
  readonly files: number;
  readonly subfolders: WorldSubfolder[];
}

export interface WorldBridge {
  readonly from: string;
  readonly to: string;
  readonly weight: number;
}

export interface WorldDiagnosticCount {
  readonly island: string;
  readonly count: number;
}

/** `GET /api/v1/analyses/:id/world` payload. */
export interface WorldView {
  readonly level: 'packages' | 'folders';
  readonly islands: WorldIsland[];
  readonly bridges: WorldBridge[];
  readonly diagnosticsByIsland: WorldDiagnosticCount[];
  readonly truncated: boolean;
}

export interface RepositoryAnalysisSummary {
  readonly id: string;
  /** The Revision the analysis was produced at (branch, tag or commit). */
  readonly ref: string;
  readonly commitSha: string;
  readonly completedAt: string;
}

/** One row of `GET /api/v1/repositories`. */
export interface RepositoryListItem {
  readonly owner: string;
  readonly name: string;
  readonly description: string | null;
  readonly language: string | null;
  readonly stars: number;
  readonly latestAnalysis: RepositoryAnalysisSummary;
}

/** RFC 9457 problem details body. */
export interface ProblemDetails {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly detail: string;
  readonly instance: string;
  readonly requestId: string;
  errors?: { readonly path: string; readonly message: string; readonly code?: string }[];
}

/** The `{ data, meta }` success envelope, parameterized by its payload. */
export interface SuccessEnvelope<T> {
  readonly data: T;
  readonly meta: { readonly requestId: string };
}

export interface RepositoryListResponse {
  data: RepositoryListItem[];
  readonly meta: { readonly requestId: string; readonly nextCursor: string | null };
}

export type AnalysisResponse = SuccessEnvelope<AnalysisView>;
export type WorldResponse = SuccessEnvelope<WorldView>;
export type AnalyzeAcceptedResponse = SuccessEnvelope<AnalyzeAccepted>;
