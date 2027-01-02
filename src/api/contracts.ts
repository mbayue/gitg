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

/** One node of a stored graph snapshot (`graphology` export attributes). */
export interface StoredGraphNodeAttributes {
  readonly kind: 'repo' | 'folder' | 'file' | 'package';
  readonly path: string;
  readonly label: string;
  readonly fileClass?: string;
  readonly size?: number;
  readonly importsIn?: number;
  readonly importsOut?: number;
  readonly community?: number;
  readonly externalImports?: number;
  readonly unresolvedImports?: number;
  readonly dependencyCount?: number;
  readonly prodDependencyCount?: number;
  readonly devDependencyCount?: number;
  readonly metrics?: {
    readonly path: string;
    readonly loc: number;
    readonly importCount: number;
    readonly exportCount: number;
    readonly complexityScore: number;
  };
  readonly packages?: {
    readonly ecosystem: string;
    readonly manager: string;
    readonly name?: string;
    readonly manifestPath: string;
  }[];
}

export interface StoredGraphNode {
  readonly key: string;
  readonly attributes: StoredGraphNodeAttributes;
}

export interface StoredGraphEdgeAttributes {
  readonly type: 'contains' | 'imports' | 'depends_on';
  readonly weight?: number;
  readonly typeOnly?: boolean;
}

export interface StoredGraphEdge {
  readonly key: string;
  readonly source: string;
  readonly target: string;
  readonly attributes: StoredGraphEdgeAttributes;
}

/**
 * Raw body of `GET /api/v1/analyses/:id/graph` (and the live-ref graph
 * route). Deliberately no `{ data, meta }` envelope: the stored gzip bytes
 * are served verbatim.
 */
export interface StoredGraphBody {
  readonly analysisId: string;
  readonly sha: string;
  readonly truncated: boolean;
  readonly graph: {
    readonly options: Record<string, unknown>;
    readonly attributes: Record<string, unknown>;
    readonly nodes: StoredGraphNode[];
    readonly edges: StoredGraphEdge[];
  };
}

/** `GET /api/v1/analyses/:id/file?path=` payload: one file at the analysed commit. */
export interface AnalysisFile {
  readonly analysisId: string;
  readonly commitSha: string;
  readonly file: {
    readonly path: string;
    readonly name: string;
    readonly size: number;
    readonly fileClass: 'entry' | 'source' | 'test' | 'config' | 'doc' | 'asset' | 'other';
    readonly isManifest: boolean;
    readonly language: string | null;
    readonly isBinary: boolean;
    /** The whole text, or `null` with the reason in `omittedReason`. */
    readonly content: string | null;
    readonly contentTruncated: boolean;
    readonly omittedReason?: 'binary' | 'too_large';
  };
}

export interface RepositoryAnalysisSummary {
  readonly id: string;
  /** The Revision the analysis was produced at (branch, tag or commit). */
  readonly ref: string;
  readonly commitSha: string;
  readonly completedAt: string;
}

export type RevisionKind = 'branch' | 'tag' | 'commit';

/** One branch, tag or commit that can be opened. */
export interface RevisionItem {
  /** The name of the branch or tag, or the full commit SHA. */
  readonly ref: string;
  /** The commit it stands for, when GitHub said so. */
  readonly sha: string | null;
  /** The first line of the commit message; `null` for a branch or tag. */
  readonly title: string | null;
  readonly committedAt: string | null;
}

/** `GET /api/v1/repositories/:owner/:repo/revisions`. */
export interface RevisionList {
  readonly kind: RevisionKind;
  readonly defaultBranch: string;
  readonly items: RevisionItem[];
  readonly hasMore: boolean;
}

export type FileChange = 'new' | 'edited' | 'moved' | 'removed';

/** `GET /api/v1/repositories/:owner/:repo/pulls/:number`. */
export interface PullRequest {
  readonly number: number;
  /** Written by a stranger, so it is only ever shown as plain text. */
  readonly title: string;
  readonly state: 'open' | 'draft' | 'merged' | 'closed';
  /** The branch it is for. */
  readonly base: string;
  /** The branch it comes from, with the owner in front for a fork, and its newest commit. */
  readonly head: { readonly ref: string; readonly sha: string };
  /** The commit where it left its base branch. */
  readonly from: string;
}

/** `GET /api/v1/repositories/:owner/:repo/changes`: what is different at `head`. */
export interface RepositoryChanges {
  /** How `head` stands to `base`: `ahead` when it is newer, `behind` when it is older. */
  readonly relation: 'identical' | 'ahead' | 'behind' | 'diverged' | 'unrelated';
  readonly base: {
    readonly sha: string;
    readonly title: string | null;
    readonly committedAt: string | null;
  };
  /** The commit whose files are compared: `base`, or where the two split. */
  readonly from: string;
  readonly head: string;
  readonly files: {
    readonly path: string;
    readonly change: FileChange;
    /** Where a moved file was before. */
    readonly from: string | null;
  }[];
  readonly isComplete: boolean;
}

/** `GET /api/v1/repositories/:owner/:repo/history`: what the 90 days up to `head` changed. */
export interface RepositoryHistory {
  readonly head: string;
  readonly since: string;
  readonly until: string;
  /** `false` when only the newest commits of that time could be counted. */
  readonly isComplete: boolean;
  readonly commits: number;
  readonly people: number;
  /** Only files that were changed. */
  readonly files: {
    readonly path: string;
    readonly commits: number;
    readonly people: number;
    /** Its newest commits, as places in the list `latest` below. */
    readonly latest: number[];
  }[];
  /** Titles and names are written by strangers, so they are only ever shown as plain text. */
  readonly latest: {
    readonly sha: string;
    readonly title: string;
    readonly author: string;
    readonly committedAt: string;
  }[];
}

/** `GET /api/v1/repositories/:owner/:repo/files?path=`: one file at any commit. */
export interface RepositoryFile {
  readonly mode: 'file';
  readonly repository: RepositoryDetail['repository'];
  readonly revision: { readonly ref: string; readonly sha: string | null };
  readonly file: AnalysisFile['file'];
}

export interface RepositoryDetail {
  readonly repository: AnalysisView['repository'] & {
    readonly url: string;
    readonly description: string | null;
    readonly defaultBranch: string;
    readonly private: boolean;
    readonly stars: number;
    readonly forks: number;
    readonly language: string | null;
    readonly topics: string[];
    readonly license: string | null;
    readonly createdAt: string;
    readonly updatedAt: string;
  };
  readonly latestAnalysis: RepositoryAnalysisSummary | null;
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
export type StoredGraphResponse = StoredGraphBody;
export type AnalysisFileResponse = SuccessEnvelope<AnalysisFile>;
export type RepositoryDetailResponse = SuccessEnvelope<RepositoryDetail>;
export type AnalyzeAcceptedResponse = SuccessEnvelope<AnalyzeAccepted>;
