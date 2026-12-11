import type { RepositoryResolution } from '@server/modules/repositories';

/** Live repository metadata as returned by the repositories module. */
export type RepositoryMetadataView = RepositoryResolution['repository'];

/** `GET /repositories` page size: the default, and the hard maximum the route enforces. */
export const DEFAULT_REPOSITORY_PAGE_SIZE = 20;
export const MAX_REPOSITORY_PAGE_SIZE = 100;

/** The small completed-analysis summary embedded in repository responses. */
export interface RepositoryAnalysisSummary {
  readonly id: string;
  /** The Revision the analysis was produced at (branch, tag or commit). */
  readonly ref: string;
  readonly commitSha: string;
  readonly completedAt: string;
}

/** One row of `GET /repositories`. */
export interface RepositoryListItem {
  readonly owner: string;
  readonly name: string;
  readonly description: string | null;
  readonly language: string | null;
  readonly stars: number;
  readonly latestAnalysis: RepositoryAnalysisSummary;
}

export interface RepositoryListResult {
  readonly items: readonly RepositoryListItem[];
  /** `null` when this is the last page. */
  readonly nextCursor: string | null;
}

/** The `GET /repositories/:owner/:repo` body. */
export interface RepositoryDetailView {
  readonly repository: RepositoryMetadataView;
  readonly latestAnalysis: RepositoryAnalysisSummary | null;
}
