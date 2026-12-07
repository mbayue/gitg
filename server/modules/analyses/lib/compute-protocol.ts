import type { GraphLimits } from '@server/engines/graph';
import type { Dependency, Package } from '@server/engines/parser';

/** Inputs the main thread sends to the compute worker for one analysis. */
export interface ComputeJobInput {
  readonly analysisId: string;
  readonly owner: string;
  readonly repo: string;
  readonly commitSha: string;
  /** Decrypted caller token, only for private repositories. */
  readonly token?: string;
  /** Epoch milliseconds when the `pg-boss` handler started this attempt. */
  readonly jobStartedAt: number;
  /** Parse deadline in milliseconds from the start of the job attempt. */
  readonly parseDeadlineMs: number;
  /** Test-only: let the thread's repositories service serve mock lifecycle scenarios. */
  readonly enableMockScenarios?: boolean;
  /** Lowered graph caps for tests; production omits them and uses the named defaults. */
  readonly graphLimits?: Partial<GraphLimits>;
}

/** The graph build stage reported from inside the worker. */
export type ComputeStage = 'repository.fetching' | 'repository.parsing' | 'graph.building';

export interface ComputeCounts {
  readonly files: number;
  readonly folders: number;
  readonly nodes: number;
  readonly edges: number;
}

export interface ComputeDiagnostic {
  readonly path: string | null;
  readonly code: string;
  readonly message: string;
}

export interface ComputeResult {
  /**
   * Gzipped complete success body for the graph endpoint:
   * `{ analysisId, sha, truncated, graph }`. Built and compressed in the
   * worker so the API never parses or re-gzips the graph.
   */
  readonly body: Uint8Array;
  readonly counts: ComputeCounts;
  readonly packages: readonly Package[];
  readonly dependencies: readonly Dependency[];
  readonly diagnostics: readonly ComputeDiagnostic[];
  readonly truncated: boolean;
}

export interface ComputeReadyMessage {
  readonly type: 'ready';
  readonly mainThread: boolean;
  readonly envKeys: readonly string[];
}

export interface ComputeRunMessage {
  readonly type: 'run';
  readonly job: ComputeJobInput;
}

export interface ComputeStageMessage {
  readonly type: 'stage';
  readonly analysisId: string;
  readonly stage: ComputeStage;
}

export interface ComputeResultMessage extends ComputeResult {
  readonly type: 'result';
  readonly analysisId: string;
}

export interface ComputeErrorMessage {
  readonly type: 'error';
  readonly analysisId: string;
  readonly code: string;
  readonly transient: boolean;
}

export type ComputeRequestMessage = ComputeRunMessage;

export type ComputeWorkerMessage =
  | ComputeReadyMessage
  | ComputeStageMessage
  | ComputeResultMessage
  | ComputeErrorMessage;
