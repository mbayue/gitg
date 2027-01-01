import type { Database, RepositoryMetadataJson, RepositoryRow } from '@server/db';
import { analyses, graphSnapshots, repositories } from '@server/db';
import { GRAPH_FILE_CLASSES, type GraphLimits } from '@server/engines/graph';
import { ApiProblemError } from '@server/lib/http/problem';
import { serializeErrorForLog } from '@server/lib/logger';
import type { RepositoryResolution, RepositoryService } from '@server/modules/repositories';
import { and, asc, eq, gt, inArray, isNull, or, type SQL, sql } from 'drizzle-orm';
import type { Job, JobResult, JobWithMetadata } from 'pg-boss';
import type { Logger } from 'pino';
import { ComputeError, ComputePool } from './compute-pool';
import type { ComputeResult, ComputeStage } from './compute-protocol';
import { AnalysisEventHub } from './event-hub';
import {
  type AnalysisEventChunk,
  type AnalysisEventsQuery,
  streamAnalysisEvents,
} from './event-stream';
import { reportStage } from './events';
import {
  ANALYSIS_QUEUE,
  ANALYZER_VERSION,
  type AnalysisFileView,
  type AnalysisGraphFacts,
  type AnalysisGraphView,
  type AnalysisJobData,
  type AnalysisStage,
  type AnalysisStatus,
  type AnalysisView,
  STAGE_PROGRESS,
} from './model';
import {
  analysisNotFound,
  commitPrefixAmbiguous,
  privateAnalysisUnavailable,
  repositoryNotFound,
} from './problems';
import { type AnalysisQueueSettings, createAnalysisQueue, DEFAULT_QUEUE_SETTINGS } from './queue';
import { ACQUIRE_CREATION_LOCK, assertQueueCapacity } from './queue-cap';
import { decodeRepositoryListCursor, encodeRepositoryListCursor } from './repository-cursor';
import {
  DEFAULT_REPOSITORY_PAGE_SIZE,
  type RepositoryAnalysisSummary,
  type RepositoryDetailView,
  type RepositoryListItem,
  type RepositoryListResult,
} from './repository-model';
import { canReadAnalysis, normalizeToken, PUBLIC_SCOPE, resolveAnalysisScope } from './scope';
import { StreamLimiter } from './stream-limiter';
import { decryptToken, encryptToken } from './token-crypto';

export interface RequestAnalysisInput {
  readonly owner: string;
  readonly repo: string;
  readonly ref?: string;
  readonly token?: string;
  /**
   * Spends the caller's analyze quota at the moment the service knows whether
   * the request is a cache hit or a new analysis (never for an in-flight join),
   * and throws a `429` problem when the quota is exhausted.
   */
  readonly authorize?: () => void;
}

export type RequestAnalysisResult =
  | { readonly kind: 'completed'; readonly analysis: AnalysisView }
  | { readonly kind: 'accepted'; readonly analysisId: string; readonly status: AnalysisStatus };

export interface AnalysisReadQuery {
  readonly token?: string;
}

export interface AnalysisCancelQuery {
  readonly token?: string;
}

export interface CancelAnalysisResult {
  readonly analysisId: string;
  readonly status: AnalysisStatus;
}

export interface AnalysisGraphQuery {
  readonly owner: string;
  readonly repo: string;
  readonly ref?: string;
  readonly token?: string;
}

export interface RepositoryListQuery {
  readonly limit?: number;
  readonly cursor?: string;
}

export interface RepositoryDetailQuery {
  readonly saved?: string | undefined;
  readonly owner: string;
  readonly repo: string;
  readonly token?: string;
}

/** Public cached metadata used by SEO head injection; never touches private repos or GitHub APIs. */
export interface PublicRepositorySeo {
  readonly owner: string;
  readonly repo: string;
  readonly description: string | null;
}

/** Public repository entry included in `/sitemap.xml`. */
export interface SitemapRepositoryEntry {
  readonly owner: string;
  readonly repo: string;
  readonly completedAt: string;
}

/** Counts reported by one cleanup pass. */
export interface CleanupResult {
  readonly expiredPrivateAnalyses: number;
  readonly prunedPublicAnalyses: number;
  /** Public-scope failed/cancelled rows past their one-hour retention. */
  readonly stalePublicAnalyses: number;
  readonly sweptJobRows: number;
  /** Queued/running analyses whose pg-boss job no longer exists. */
  readonly orphanedAnalyses: number;
}

export interface AnalysisServiceOptions {
  readonly database: Database;
  readonly databaseUrl: string;
  readonly repositoryService: RepositoryService;
  readonly logger: Logger;
  readonly hmacSecret: string;
  readonly workerMode: 'inline' | 'off';
  /** `worker` is the standalone worker entry: consumer + pool + cleanup, no SSE hub. */
  readonly role?: 'api' | 'worker';
  readonly tokenEncryptionKey?: string;
  readonly now?: () => number;
  readonly jobTimeoutMs?: number;
  readonly parseDeadlineMs?: number;
  readonly queueSizeLimit?: number;
  /** Lowered graph caps for tests; production omits them and uses the named defaults. */
  readonly graphLimits?: Partial<GraphLimits>;
  /** Queue name override; tests use a unique name so shared databases never cross-consume. */
  readonly queueName?: string;
  /** Queue expiry, retry and heartbeat tunables (injectable for fast tests). */
  readonly queue?: AnalysisQueueSettings;
  /** Cleanup schedule cron; defaults to hourly. Injectable for fast tests. */
  readonly cleanupCron?: string;
  /** Register the cleanup schedule at boot. Defaults to `true`. */
  readonly cleanupSchedule?: boolean;
  /** How often pg-boss checks the cron schedule. Injectable for second precision. */
  readonly cronMonitorIntervalSeconds?: number;
  /**
   * Enable the deterministic `mock/gitg-*` lifecycle scenarios inside the
   * compute thread. Test-only: production never sets it, so anonymous callers
   * cannot reach the injected slow/stuck/retry paths.
   */
  readonly enableMockScenarios?: boolean;
  /** Heartbeat comment interval for live event streams. Defaults to 15 s. */
  readonly eventHeartbeatMs?: number;
  /** Maximum concurrent SSE streams per client IP. Defaults to 6. */
  readonly maxEventStreamsPerIp?: number;
  /** Maximum concurrent SSE streams per process. Defaults to 500. */
  readonly maxEventStreamsPerProcess?: number;
  /** pg application name for the event listener; tests use a unique name to target it. */
  readonly applicationName?: string;
}

export interface AnalysisService {
  start(): Promise<void>;
  stop(): Promise<void>;
  requestAnalysis(input: RequestAnalysisInput): Promise<RequestAnalysisResult>;
  getAnalysis(id: string, query?: AnalysisReadQuery): Promise<AnalysisView>;
  cancelAnalysis(id: string, query?: AnalysisCancelQuery): Promise<CancelAnalysisResult>;
  getGraph(query: AnalysisGraphQuery): Promise<AnalysisGraphView>;
  /** The stored graph bytes of one completed analysis, by immutable id. */
  getGraphByAnalysisId(id: string, query?: AnalysisReadQuery): Promise<AnalysisGraphView>;
  /**
   * The scope, expiry and completed checks of {@link getGraphByAnalysisId}
   * without reading the snapshot bytes (ETag revalidation). Throws the same
   * neutral `404`.
   */
  assertGraphReadable(id: string, query?: AnalysisReadQuery): Promise<void>;
  /**
   * One file as it was at the analysed commit. The stored scope is checked
   * before GitHub is asked, with the same neutral `404` as every other read.
   */
  getFileByAnalysisId(
    id: string,
    path: string,
    query?: AnalysisReadQuery,
  ): Promise<AnalysisFileView>;
  /** Fixed digest facts (file classes, booleans) of one completed analysis. */
  getGraphDigestFacts(id: string, query?: AnalysisReadQuery): Promise<AnalysisGraphFacts>;
  listRepositories(query?: RepositoryListQuery): Promise<RepositoryListResult>;
  getRepositoryDetail(query: RepositoryDetailQuery): Promise<RepositoryDetailView>;
  /** Reads DB-cached public metadata for one repository without calling GitHub. */
  getPublicRepositorySeo(owner: string, repo: string): Promise<PublicRepositorySeo | null>;
  /** Lists newest completed public repositories for `/sitemap.xml`. */
  listPublicRepositoriesForSitemap(limit?: number): Promise<readonly SitemapRepositoryEntry[]>;
  /** Deletes expired private analyses, prunes old public ones, and sweeps stored jobs. */
  runCleanup(): Promise<CleanupResult>;
  /** Validates scope, then streams one analysis's stage events (SSE route). */
  subscribeEvents(
    id: string,
    query: AnalysisEventsQuery,
  ): AsyncGenerator<AnalysisEventChunk, void, void>;
  /** Number of live event streams; drops to zero when a disconnect unsubscribes. */
  activeEventSubscribers(): number;
}

const DEFAULT_PARSE_DEADLINE_MS = 90_000;
const DEFAULT_QUEUE_SIZE_LIMIT = 50;
const DEFAULT_EVENT_HEARTBEAT_MS = 15_000;
/** Heartbeat refresh; cancellation then reaches the handler well under one heartbeat. */
const HEARTBEAT_REFRESH_SECONDS = 1;
const DEFAULT_MAX_EVENT_STREAMS_PER_IP = 6;
const DEFAULT_MAX_EVENT_STREAMS_PER_PROCESS = 500;
/** Stable code recorded when the analysis row could not be given a live job. */
const ENQUEUE_FAILED_CODE = 'ANALYSIS_ENQUEUE_FAILED';
/** Stable code for an unexpected (non-transient) compute failure. */
const ANALYSIS_FAILED_CODE = 'ANALYSIS_FAILED';
/** Stable code when the job's encrypted token cannot be decrypted. */
const ANALYSIS_TOKEN_UNREADABLE_CODE = 'ANALYSIS_TOKEN_UNREADABLE';
/** Stable code when a queued/running analysis lost its pg-boss job. */
const ANALYSIS_ORPHANED_CODE = 'ANALYSIS_ORPHANED';
/**
 * Grace beyond the queue's job expiry before an analysis with no live job is
 * failed. It also covers the window between the analysis insert and `send()`.
 */
const ORPHAN_GRACE_MS = 60 * 60 * 1000;
/** Private analyses are readable for one hour after they finish, then never again. */
const PRIVATE_ANALYSIS_TTL_MS = 60 * 60 * 1000;
/**
 * How many completed public analyses each repository keeps. The newest one of the
 * default branch stays on top of these, however many old commits people open.
 */
const KEEP_COMPLETED_PUBLIC_ANALYSES = 5;
/** Public failed/cancelled analyses stay readable for one hour, then are removed. */
const STALE_PUBLIC_ANALYSIS_TTL_MS = 60 * 60 * 1000;
const DEFAULT_CLEANUP_CRON = '0 * * * *';
/**
 * Bound on memoized Ask graph facts. A completed snapshot never changes, so a
 * facts entry stays valid for its analysis id; the cap keeps caller-chosen ids
 * from growing memory.
 */
const MAX_GRAPH_FACTS_ENTRIES = 256;

type IdentityOutcome =
  | { readonly kind: 'completed'; readonly row: AnalysisRow }
  | { readonly kind: 'accepted'; readonly row: AnalysisRow }
  | { readonly kind: 'created'; readonly row: AnalysisRow };

type AnalysisRow = typeof analyses.$inferSelect;

interface AnalysisWithRepository {
  readonly analysis: AnalysisRow;
  readonly repository: RepositoryRow;
}

interface StoredGraphNode {
  readonly attributes?: {
    readonly kind?: unknown;
    readonly fileClass?: unknown;
    readonly community?: unknown;
  };
}

interface StoredGraphEdge {
  readonly attributes?: { readonly type?: unknown };
}

interface StoredGraphExport {
  readonly nodes: readonly StoredGraphNode[];
  readonly edges: readonly StoredGraphEdge[];
}

/**
 * One stored graph snapshot, decompressed and parsed. The snapshot is written
 * only by this service, so the graph envelope is trusted after the parse; a
 * corrupt row is treated as unknown rather than crashing the request; the
 * failure is logged (analysis id and error only, never the bytes).
 */
function readStoredGraphExport(
  bytes: Uint8Array,
  logger: Logger,
  analysisId: string,
): StoredGraphExport | null {
  try {
    const body = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(bytes)))) as {
      graph?: unknown;
    };
    const graph = body.graph;
    if (graph === null || typeof graph !== 'object' || !('nodes' in graph) || !('edges' in graph)) {
      logger.warn({ analysisId }, 'stored graph snapshot has no nodes/edges graph');
      return null;
    }
    // This service wrote the bytes; the guards prove only the fields the facts read.
    return graph as StoredGraphExport;
  } catch (error) {
    logger.warn(
      { err: serializeErrorForLog(error), analysisId },
      'stored graph snapshot failed to parse',
    );
    return null;
  }
}

/**
 * Fixed digest facts from a stored graph: the file classes present plus two
 * booleans. No path, folder name or dependency name is read here (ADR 0009).
 */
function digestFactsFromGraph(graph: StoredGraphExport): AnalysisGraphFacts {
  const fileClasses = new Set<string>();
  let hasCommunities = false;
  for (const node of graph.nodes) {
    if (node.attributes?.kind !== 'file') continue;
    const fileClass = node.attributes.fileClass;
    if (
      typeof fileClass === 'string' &&
      (GRAPH_FILE_CLASSES as readonly string[]).includes(fileClass)
    ) {
      fileClasses.add(fileClass);
    }
    if (typeof node.attributes.community === 'number') hasCommunities = true;
  }
  let hasInternalImports = false;
  for (const edge of graph.edges) {
    if (edge.attributes?.type === 'imports') {
      hasInternalImports = true;
      break;
    }
  }
  return { fileClasses: [...fileClasses].sort(), hasInternalImports, hasCommunities };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505'
  );
}

function analysisAlreadyFinished(status: AnalysisStatus): ApiProblemError {
  return new ApiProblemError(409, `The analysis is already ${status}.`, {
    type: 'https://gitg.xyz/problems/analysis-already-finished',
    title: 'Analysis Already Finished',
  });
}

function isTerminalStatus(status: AnalysisStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}

function isExpired(expiresAt: Date | null, nowMs: number): boolean {
  return expiresAt !== null && expiresAt.getTime() <= nowMs;
}

/** `completed_at + 1 hour` for a private scope, `NULL` for the public scope. */
function privateExpiry(now: Date): SQL {
  return sql`CASE WHEN ${analyses.scope} = ${PUBLIC_SCOPE} THEN NULL ELSE ${new Date(now.getTime() + PRIVATE_ANALYSIS_TTL_MS)}::timestamptz END`;
}

function toView(analysis: AnalysisRow, repository: RepositoryRow): AnalysisView {
  return {
    id: analysis.id,
    repository: {
      owner: repository.owner,
      repo: repository.name,
      fullName: repository.fullName,
    },
    commitSha: analysis.commitSha,
    ref: analysis.ref,
    status: analysis.status,
    stage: analysis.stage,
    progress: analysis.progress,
    errorCode: analysis.errorCode,
    truncated: analysis.truncated,
    counts: analysis.counts ?? null,
    packages: analysis.packages ?? null,
    dependencies: analysis.dependencies ?? null,
    diagnostics: analysis.diagnostics ?? null,
    createdAt: analysis.createdAt.toISOString(),
    updatedAt: analysis.updatedAt.toISOString(),
    startedAt: analysis.startedAt?.toISOString() ?? null,
    completedAt: analysis.completedAt?.toISOString() ?? null,
  };
}

function stageProgress(stage: ComputeStage): {
  readonly stage: AnalysisStage;
  readonly progress: number;
} {
  const mapped = stage as AnalysisStage;
  return { stage: mapped, progress: STAGE_PROGRESS[mapped] };
}

interface RepositoryListRow extends Record<string, unknown> {
  readonly owner: string;
  readonly name: string;
  readonly description: string | null;
  readonly language: string | null;
  readonly stars: number;
  readonly analysis_id: string;
  readonly ref: string;
  readonly commit_sha: string;
  /** ISO-8601 UTC, formatted by Postgres because raw `execute` yields text timestamps. */
  readonly completed_at: string;
}

interface PublicRepositorySeoRow extends Record<string, unknown> {
  readonly owner: string;
  readonly name: string;
  readonly description: string | null;
}

interface SitemapRepositoryRow extends Record<string, unknown> {
  readonly owner: string;
  readonly name: string;
  readonly completed_at: string;
}

interface RepositoryAnalysisRow extends Record<string, unknown> {
  readonly id: string;
  readonly ref: string;
  readonly commit_sha: string;
  readonly completed_at: string;
}

interface CleanupCountsRow extends Record<string, unknown> {
  readonly expired: number;
  readonly pruned: number;
  readonly stale: number;
}

interface OrphanRow extends Record<string, unknown> {
  readonly id: string;
}

const COMPLETED_AT_ISO_SQL = sql`to_char(a.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

function toAnalysisSummary(row: {
  readonly id: string;
  readonly ref: string;
  readonly commit_sha: string;
  readonly completed_at: string;
}): RepositoryAnalysisSummary {
  return {
    id: row.id,
    ref: row.ref,
    commitSha: row.commit_sha,
    completedAt: row.completed_at,
  };
}

function toRepositoryListItem(row: RepositoryListRow): RepositoryListItem {
  return {
    owner: row.owner,
    name: row.name,
    description: row.description,
    language: row.language,
    stars: row.stars,
    latestAnalysis: toAnalysisSummary({
      id: row.analysis_id,
      ref: row.ref,
      commit_sha: row.commit_sha,
      completed_at: row.completed_at,
    }),
  };
}

/**
 * The single analysis service: it owns creating and transitioning `analyses`
 * rows, writes every stage through {@link reportStage}, and drives the
 * `pg-boss` consumer plus the warm compute worker.
 */
class AnalysisServiceImpl implements AnalysisService {
  readonly #database: Database;
  readonly #databaseUrl: string;
  readonly #repositoryService: RepositoryService;
  readonly #logger: Logger;
  readonly #hmacSecret: string;
  readonly #workerMode: 'inline' | 'off';
  readonly #role: 'api' | 'worker';
  readonly #tokenEncryptionKey: string | undefined;
  readonly #now: () => number;
  readonly #jobTimeoutMs: number | undefined;
  readonly #parseDeadlineMs: number;
  readonly #queueSizeLimit: number;
  readonly #graphLimits: Partial<GraphLimits> | undefined;
  readonly #queueName: string;
  readonly #cleanupQueueName: string;
  readonly #queueSettings: AnalysisQueueSettings;
  readonly #retryLimit: number;
  readonly #cleanupCron: string;
  readonly #cleanupSchedule: boolean;
  readonly #cronMonitorIntervalSeconds: number | undefined;
  readonly #enableMockScenarios: boolean;
  readonly #eventHeartbeatMs: number;
  readonly #streamLimiter: StreamLimiter;
  readonly #applicationName: string | undefined;
  /** Ask graph facts per completed analysis id; see {@link MAX_GRAPH_FACTS_ENTRIES}. */
  readonly #graphFacts = new Map<string, AnalysisGraphFacts>();

  #boss: Awaited<ReturnType<typeof createAnalysisQueue>> | null = null;
  #pool: ComputePool | null = null;
  #eventHub: AnalysisEventHub | null = null;
  #started = false;
  #stopping = false;

  constructor(options: AnalysisServiceOptions) {
    this.#database = options.database;
    this.#databaseUrl = options.databaseUrl;
    this.#repositoryService = options.repositoryService;
    this.#logger = options.logger;
    this.#hmacSecret = options.hmacSecret;
    this.#workerMode = options.workerMode;
    this.#role = options.role ?? 'api';
    this.#tokenEncryptionKey = options.tokenEncryptionKey;
    this.#now = options.now ?? (() => Date.now());
    this.#jobTimeoutMs = options.jobTimeoutMs;
    this.#parseDeadlineMs = options.parseDeadlineMs ?? DEFAULT_PARSE_DEADLINE_MS;
    this.#queueSizeLimit = options.queueSizeLimit ?? DEFAULT_QUEUE_SIZE_LIMIT;
    this.#graphLimits = options.graphLimits;
    this.#queueName = options.queueName ?? ANALYSIS_QUEUE;
    this.#cleanupQueueName = `${this.#queueName}_cleanup`;
    this.#queueSettings = options.queue ?? {};
    this.#retryLimit = this.#queueSettings.retryLimit ?? DEFAULT_QUEUE_SETTINGS.retryLimit;
    this.#cleanupCron = options.cleanupCron ?? DEFAULT_CLEANUP_CRON;
    this.#cleanupSchedule = options.cleanupSchedule !== false;
    this.#cronMonitorIntervalSeconds = options.cronMonitorIntervalSeconds;
    this.#enableMockScenarios = options.enableMockScenarios === true;
    this.#eventHeartbeatMs = options.eventHeartbeatMs ?? DEFAULT_EVENT_HEARTBEAT_MS;
    this.#applicationName = options.applicationName;
    this.#streamLimiter = new StreamLimiter({
      maxPerIp: options.maxEventStreamsPerIp ?? DEFAULT_MAX_EVENT_STREAMS_PER_IP,
      maxPerProcess: options.maxEventStreamsPerProcess ?? DEFAULT_MAX_EVENT_STREAMS_PER_PROCESS,
    });
  }

  async start(): Promise<void> {
    if (this.#started) return;
    this.#started = true;
    this.#stopping = false;

    try {
      this.#boss = await createAnalysisQueue({
        connectionString: this.#databaseUrl,
        logger: this.#logger,
        queueName: this.#queueName,
        cleanupQueueName: this.#cleanupQueueName,
        ...(this.#cronMonitorIntervalSeconds !== undefined
          ? { cronMonitorIntervalSeconds: this.#cronMonitorIntervalSeconds }
          : {}),
        ...this.#queueSettings,
      });

      if (this.#role === 'api') {
        this.#eventHub = new AnalysisEventHub({
          connectionString: this.#databaseUrl,
          logger: this.#logger,
          ...(this.#applicationName !== undefined
            ? { applicationName: this.#applicationName }
            : {}),
        });
        await this.#eventHub.start();
      }

      if (this.#consumesJobs()) {
        this.#pool = new ComputePool({
          logger: this.#logger,
          ...(this.#jobTimeoutMs !== undefined ? { jobTimeoutMs: this.#jobTimeoutMs } : {}),
        });
        await this.#pool.start();
        await this.#boss.work<AnalysisJobData>(
          this.#queueName,
          {
            batchSize: 1,
            pollingIntervalSeconds: 0.5,
            heartbeatRefreshSeconds: HEARTBEAT_REFRESH_SECONDS,
            perJobResults: true,
          },
          async (jobs) => {
            const results: JobResult[] = [];
            for (const job of jobs) results.push(await this.#handleJob(job));
            return results;
          },
        );
        await this.#boss.work(
          this.#cleanupQueueName,
          { batchSize: 1, pollingIntervalSeconds: 0.5 },
          async () => {
            await this.#runCleanup();
          },
        );
      }

      // Only processes that run jobs own the schedule: the worker entry, or an
      // inline development API. A `WORKER_MODE=off` API leaves it to the worker.
      if (this.#cleanupSchedule && this.#consumesJobs()) await this.#scheduleCleanup();
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  async stop(): Promise<void> {
    // Signal abort from a graceful stop must not be recorded as a hard timeout:
    // pg-boss will retry the attempt once the worker comes back.
    this.#stopping = true;
    await this.#stopEventHub();

    const pool = this.#pool;
    this.#pool = null;
    if (pool !== null) await pool.stop();

    const boss = this.#boss;
    this.#boss = null;
    if (boss !== null) await boss.stop({ graceful: true, timeout: 30_000 });

    this.#started = false;
  }

  #consumesJobs(): boolean {
    return this.#role === 'worker' || this.#workerMode === 'inline';
  }

  async #scheduleCleanup(): Promise<void> {
    const boss = this.#boss;
    if (boss === null) return;
    // A seconds field (six-part cron) only fires with second precision.
    const secondPrecision = this.#cleanupCron.trim().split(/\s+/).length >= 6;
    await boss.schedule(
      this.#cleanupQueueName,
      this.#cleanupCron,
      {},
      {
        missed: 'once',
        ...(secondPrecision ? { precision: 'second' as const } : {}),
      },
    );
  }

  async #stopEventHub(): Promise<void> {
    const hub = this.#eventHub;
    this.#eventHub = null;
    if (hub !== null) await hub.stop();
  }

  async *subscribeEvents(
    id: string,
    query: AnalysisEventsQuery,
  ): AsyncGenerator<AnalysisEventChunk, void, void> {
    const hub = this.#eventHub;
    if (hub === null) {
      throw new ApiProblemError(503, 'The analysis event stream is unavailable.');
    }

    // Acquire before the stream starts so a rejected client never receives a
    // frame; the slot is released when the stream closes or the client aborts.
    const release = this.#streamLimiter.acquire(query.clientKey ?? 'unknown');
    try {
      yield* streamAnalysisEvents(
        {
          database: this.#database,
          hub,
          hmacSecret: this.#hmacSecret,
          heartbeatMs: this.#eventHeartbeatMs,
          now: this.#now,
        },
        id,
        query,
      );
    } finally {
      release();
    }
  }

  activeEventSubscribers(): number {
    return this.#eventHub?.subscriberCount() ?? 0;
  }

  async requestAnalysis(input: RequestAnalysisInput): Promise<RequestAnalysisResult> {
    const token = normalizeToken(input.token);
    const resolution = await this.#repositoryService.resolveRepository({
      owner: input.owner,
      repo: input.repo,
      ...(input.ref !== undefined ? { ref: input.ref } : {}),
      ...(token !== null ? { token } : {}),
    });

    const sha = resolution.revision.sha;
    if (sha === null) {
      throw new ApiProblemError(422, 'The repository has no commits to analyze.');
    }

    const owner = resolution.repository.owner.toLowerCase();
    const repo = resolution.repository.repo.toLowerCase();
    const scope = resolveAnalysisScope(resolution.repository, token, this.#hmacSecret);
    // A new private analysis carries an encrypted token in its job. Refuse
    // before the row exists when the key is missing; a cache hit or an
    // in-flight join needs no token and may still succeed.
    if (resolution.repository.private && this.#tokenEncryptionKey === undefined) {
      const existing = await this.#findExisting(owner, repo, sha, scope);
      if (existing === null) throw privateAnalysisUnavailable();
    }

    const metadata: RepositoryMetadataJson = {
      fullName: resolution.repository.fullName,
      url: resolution.repository.url,
      description: resolution.repository.description,
      defaultBranch: resolution.repository.defaultBranch,
      ...(!resolution.repository.private &&
        resolution.revision.ref === resolution.repository.defaultBranch && { defaultSha: sha }),
      stars: resolution.repository.stars,
      forks: resolution.repository.forks,
      language: resolution.repository.language,
      topics: resolution.repository.topics,
      license: resolution.repository.license,
      createdAt: resolution.repository.createdAt,
      updatedAt: resolution.repository.updatedAt,
    };

    let outcome: IdentityOutcome;
    try {
      outcome = await this.#createOrJoin({
        owner,
        repo,
        sha,
        ref: resolution.revision.ref,
        scope,
        metadata,
        isPrivate: resolution.repository.private,
        ...(input.authorize !== undefined ? { authorize: input.authorize } : {}),
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const existing = await this.#findExisting(owner, repo, sha, scope);
      if (existing === null) throw error;
      outcome =
        existing.analysis.status === 'completed'
          ? { kind: 'completed', row: existing.analysis }
          : { kind: 'accepted', row: existing.analysis };
    }

    let status: AnalysisStatus = outcome.row.status;
    if (outcome.kind === 'created') {
      status = await this.#enqueue(outcome.row, {
        owner,
        repo,
        sha,
        scope,
        ...(token !== null && resolution.repository.private ? { token } : {}),
      });
    }

    if (outcome.kind === 'completed') {
      return {
        kind: 'completed',
        analysis: toView(outcome.row, await this.#repositoryRow(outcome.row)),
      };
    }

    return { kind: 'accepted', analysisId: outcome.row.id, status };
  }

  async getAnalysis(id: string, query: AnalysisReadQuery = {}): Promise<AnalysisView> {
    const [row] = await this.#database.db
      .select({ analysis: analyses, repository: repositories })
      .from(analyses)
      .innerJoin(repositories, eq(repositories.id, analyses.repositoryId))
      .where(eq(analyses.id, id))
      .limit(1);

    if (row === undefined) throw repositoryNotFound();

    const token = normalizeToken(query.token);
    if (!canReadAnalysis(row.analysis.scope, row.repository.private, token, this.#hmacSecret)) {
      throw repositoryNotFound();
    }
    if (isExpired(row.analysis.expiresAt, this.#now())) throw repositoryNotFound();

    return toView(row.analysis, row.repository);
  }

  async cancelAnalysis(id: string, query: AnalysisCancelQuery = {}): Promise<CancelAnalysisResult> {
    const [row] = await this.#database.db
      .select({ analysis: analyses, repository: repositories })
      .from(analyses)
      .innerJoin(repositories, eq(repositories.id, analyses.repositoryId))
      .where(eq(analyses.id, id))
      .limit(1);

    if (row === undefined) throw repositoryNotFound();

    const token = normalizeToken(query.token);
    if (!canReadAnalysis(row.analysis.scope, row.repository.private, token, this.#hmacSecret)) {
      throw repositoryNotFound();
    }
    if (isExpired(row.analysis.expiresAt, this.#now())) throw repositoryNotFound();
    if (isTerminalStatus(row.analysis.status)) {
      throw analysisAlreadyFinished(row.analysis.status);
    }

    const cancelled = await this.#cancelIfActive(id);
    if (!cancelled) {
      throw analysisAlreadyFinished(await this.#statusOf(id));
    }

    // Queued work is deleted outright; a running handler is aborted through
    // `job.signal` by the heartbeat, then deletes its own job row.
    if (row.analysis.jobId !== null) {
      try {
        if (row.analysis.status === 'queued') {
          await this.#boss?.deleteJob(this.#queueName, row.analysis.jobId);
        } else {
          await this.#boss?.cancel(this.#queueName, row.analysis.jobId);
        }
      } catch (error) {
        this.#logger.warn(
          { err: serializeErrorForLog(error), analysisId: id },
          'failed to cancel the analysis job',
        );
      }
    }

    return { analysisId: id, status: 'cancelled' };
  }

  async getGraphByAnalysisId(
    id: string,
    query: AnalysisReadQuery = {},
  ): Promise<AnalysisGraphView> {
    return this.#readCompletedSnapshot(id, query);
  }

  async assertGraphReadable(id: string, query: AnalysisReadQuery = {}): Promise<void> {
    await this.#assertCompletedReadable(id, query);
  }

  async getFileByAnalysisId(
    id: string,
    path: string,
    query: AnalysisReadQuery = {},
  ): Promise<AnalysisFileView> {
    const { analysis, repository } = await this.#assertCompletedReadable(id, query);
    const token = normalizeToken(query.token);
    const { file } = await this.#repositoryService.getFile({
      owner: repository.owner,
      repo: repository.name,
      // The commit, never `analysis.ref`: a branch moves on.
      ref: analysis.commitSha,
      path,
      ...(token !== null ? { token } : {}),
    });
    return { analysisId: analysis.id, commitSha: analysis.commitSha, file };
  }

  async getGraphDigestFacts(
    id: string,
    query: AnalysisReadQuery = {},
  ): Promise<AnalysisGraphFacts> {
    const remembered = this.#graphFacts.get(id);
    if (remembered !== undefined) {
      // A completed snapshot never changes, so only the scope, expiry and
      // status checks run again; the stored graph is not re-read or re-parsed.
      await this.#assertCompletedReadable(id, query);
      return remembered;
    }

    const { bytes } = await this.#readCompletedSnapshot(id, query);
    const graph = readStoredGraphExport(bytes, this.#logger, id);
    if (graph === null) throw repositoryNotFound();
    const facts = digestFactsFromGraph(graph);
    // Bounded, insertion-order eviction: analysis ids are caller-chosen.
    this.#graphFacts.delete(id);
    this.#graphFacts.set(id, facts);
    while (this.#graphFacts.size > MAX_GRAPH_FACTS_ENTRIES) {
      const oldest = this.#graphFacts.keys().next();
      if (oldest.done === true) break;
      this.#graphFacts.delete(oldest.value);
    }
    return facts;
  }

  /**
   * The same checks as {@link #readCompletedSnapshot} without reading the
   * snapshot bytes: the analysis is completed, unexpired, readable by the
   * caller and has a stored graph.
   */
  async #assertCompletedReadable(
    id: string,
    query: AnalysisReadQuery,
  ): Promise<AnalysisWithRepository> {
    const [row] = await this.#database.db
      .select({ analysis: analyses, repository: repositories })
      .from(analyses)
      .innerJoin(repositories, eq(repositories.id, analyses.repositoryId))
      .innerJoin(graphSnapshots, eq(graphSnapshots.analysisId, analyses.id))
      .where(eq(analyses.id, id))
      .limit(1);

    return this.#checkCompletedReadable(row, query);
  }

  /** Every miss (unknown, out of scope, expired, still running) is the same neutral `404`. */
  #checkCompletedReadable<Row extends AnalysisWithRepository>(
    row: Row | undefined,
    query: AnalysisReadQuery,
  ): Row {
    if (row === undefined) throw repositoryNotFound();

    const token = normalizeToken(query.token);
    if (!canReadAnalysis(row.analysis.scope, row.repository.private, token, this.#hmacSecret)) {
      throw repositoryNotFound();
    }
    if (isExpired(row.analysis.expiresAt, this.#now())) throw repositoryNotFound();
    if (row.analysis.status !== 'completed') throw repositoryNotFound();
    return row;
  }

  /**
   * The stored graph of one completed, unexpired analysis the caller may
   * read. Every miss (unknown, out of scope, expired, still running) is the
   * same neutral `404`: a running analysis has no graph yet.
   */
  async #readCompletedSnapshot(id: string, query: AnalysisReadQuery): Promise<AnalysisGraphView> {
    const [found] = await this.#database.db
      .select({ analysis: analyses, snapshot: graphSnapshots, repository: repositories })
      .from(analyses)
      .innerJoin(repositories, eq(repositories.id, analyses.repositoryId))
      .innerJoin(graphSnapshots, eq(graphSnapshots.analysisId, analyses.id))
      .where(eq(analyses.id, id))
      .limit(1);

    const row = this.#checkCompletedReadable(found, query);
    return { analysisId: row.analysis.id, bytes: row.snapshot.bytes };
  }

  async getGraph(query: AnalysisGraphQuery): Promise<AnalysisGraphView> {
    const token = normalizeToken(query.token);
    const resolution = await this.#repositoryService.resolveRepository({
      owner: query.owner,
      repo: query.repo,
      ...(query.ref !== undefined ? { ref: query.ref } : {}),
      ...(token !== null ? { token } : {}),
    });

    const sha = resolution.revision.sha;
    if (sha === null) throw analysisNotFound();

    const owner = resolution.repository.owner.toLowerCase();
    const repo = resolution.repository.repo.toLowerCase();
    const scope = resolveAnalysisScope(resolution.repository, token, this.#hmacSecret);
    await this.#syncRepositoryPrivacy(owner, repo, resolution.repository.private);

    const [row] = await this.#database.db
      .select({ analysis: analyses, snapshot: graphSnapshots, repository: repositories })
      .from(analyses)
      .innerJoin(repositories, eq(repositories.id, analyses.repositoryId))
      .innerJoin(graphSnapshots, eq(graphSnapshots.analysisId, analyses.id))
      .where(
        and(
          eq(repositories.owner, owner),
          eq(repositories.name, repo),
          eq(analyses.commitSha, sha),
          eq(analyses.scope, scope),
          eq(analyses.analyzerVersion, ANALYZER_VERSION),
          eq(analyses.status, 'completed'),
          or(isNull(analyses.expiresAt), gt(analyses.expiresAt, new Date(this.#now()))),
        ),
      )
      .limit(1);

    if (row === undefined) throw analysisNotFound();
    if (!canReadAnalysis(row.analysis.scope, row.repository.private, token, this.#hmacSecret)) {
      throw repositoryNotFound();
    }

    return { analysisId: row.analysis.id, bytes: row.snapshot.bytes };
  }

  async listRepositories(query: RepositoryListQuery = {}): Promise<RepositoryListResult> {
    const limit = query.limit ?? DEFAULT_REPOSITORY_PAGE_SIZE;

    const cursor =
      query.cursor !== undefined && query.cursor.length > 0
        ? decodeRepositoryListCursor(query.cursor, this.#hmacSecret)
        : null;

    const cursorPredicate =
      cursor === null
        ? sql``
        : sql`AND (
            date_trunc('milliseconds', a.completed_at) < ${cursor.completedAt}
            OR (
              date_trunc('milliseconds', a.completed_at) = ${cursor.completedAt}
              AND a.id::text < ${cursor.analysisId}
            )
          )`;

    const now = new Date(this.#now());
    const result = await this.#database.db.execute<RepositoryListRow>(sql`
      SELECT
        r.owner,
        r.name,
        r.metadata->>'description' AS description,
        r.metadata->>'language' AS language,
        COALESCE((r.metadata->>'stars')::int, 0) AS stars,
        a.id AS analysis_id,
        a.ref,
        a.commit_sha,
        ${COMPLETED_AT_ISO_SQL} AS completed_at
      FROM (
        SELECT DISTINCT ON (a.repository_id)
          a.id,
          a.repository_id,
          a.ref,
          a.commit_sha,
          a.completed_at
        FROM analyses a
        INNER JOIN repositories r2 ON r2.id = a.repository_id
        WHERE a.status = 'completed'
          AND a.analyzer_version = ${ANALYZER_VERSION}
          AND a.completed_at IS NOT NULL
          AND (a.expires_at IS NULL OR a.expires_at > ${now})
          AND a.scope = ${PUBLIC_SCOPE}
          AND r2.private = FALSE
        ORDER BY
          a.repository_id,
          (a.ref = COALESCE(r2.metadata->>'defaultBranch', '')) DESC,
          (a.commit_sha = COALESCE(r2.metadata->>'defaultSha', '')) DESC,
          a.completed_at DESC,
          a.id DESC
      ) a
      INNER JOIN repositories r ON r.id = a.repository_id
      WHERE r.private = FALSE
      ${cursorPredicate}
      ORDER BY date_trunc('milliseconds', a.completed_at) DESC, a.id DESC
      LIMIT ${limit + 1}
    `);

    const rows = result.rows;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last !== undefined
        ? encodeRepositoryListCursor(
            { completedAt: new Date(last.completed_at), analysisId: last.analysis_id },
            this.#hmacSecret,
          )
        : null;

    return { items: page.map(toRepositoryListItem), nextCursor };
  }

  async #syncRepositoryPrivacy(owner: string, repo: string, isPrivate: boolean): Promise<void> {
    await this.#database.db.execute(sql`
      UPDATE repositories
      SET private = ${isPrivate}
      WHERE owner = ${owner} AND name = ${repo} AND private IS DISTINCT FROM ${isPrivate}
    `);
  }

  /**
   * The commit the default branch is at now can be stored under a tag, another
   * branch or its SHA. Under the name of the default branch it is found as its
   * newest `Analysis`. The list and cleanup never ask GitHub, so for them the
   * commit of a public `Repository` is remembered.
   */
  async #nameDefaultBranch(
    target: { readonly owner: string; readonly repo: string; readonly scope: string },
    defaultBranch: string,
    sha: string,
  ): Promise<void> {
    await this.#database.db.execute(sql`
      UPDATE analyses a
      SET ref = ${defaultBranch}
      FROM repositories r
      WHERE r.id = a.repository_id
        AND r.owner = ${target.owner}
        AND r.name = ${target.repo}
        AND a.scope = ${target.scope}
        AND a.commit_sha = ${sha}
        AND a.analyzer_version = ${ANALYZER_VERSION}
        AND a.status = 'completed'
        AND a.ref <> ${defaultBranch}
    `);
    if (target.scope !== PUBLIC_SCOPE) return;
    const known = sql`jsonb_build_object('defaultBranch', ${defaultBranch}::text, 'defaultSha', ${sha}::text)`;
    await this.#database.db.execute(sql`
      UPDATE repositories
      SET metadata = metadata || ${known}
      WHERE owner = ${target.owner} AND name = ${target.repo} AND NOT metadata @> ${known}
    `);
  }

  async getRepositoryDetail(query: RepositoryDetailQuery): Promise<RepositoryDetailView> {
    const token = normalizeToken(query.token);

    let resolution: RepositoryResolution;
    try {
      resolution = await this.#repositoryService.resolveRepository({
        owner: query.owner,
        repo: query.repo,
        ...(token !== null ? { token } : {}),
      });
    } catch (error) {
      if (error instanceof ApiProblemError && error.status === 404) throw repositoryNotFound();
      throw error;
    }

    const owner = resolution.repository.owner.toLowerCase();
    const repo = resolution.repository.repo.toLowerCase();
    const scope = resolveAnalysisScope(resolution.repository, token, this.#hmacSecret);
    await this.#syncRepositoryPrivacy(owner, repo, resolution.repository.private);

    const { defaultBranch } = resolution.repository;
    const head = resolution.revision.sha;
    if (head !== null) await this.#nameDefaultBranch({ owner, repo, scope }, defaultBranch, head);

    const saved = query.saved;
    const prefix = saved === undefined || saved === 'latest' ? null : saved.toLowerCase();
    const refFilter = saved === undefined ? sql`AND a.ref = ${defaultBranch}` : sql``;
    const prefixFilter = prefix === null ? sql`` : sql`AND starts_with(a.commit_sha, ${prefix})`;
    const orderBy =
      prefix === null
        ? // A branch can move to a commit that was analyzed before the one it was at.
          sql`ORDER BY (a.commit_sha = ${head ?? ''}) DESC, (a.ref = ${defaultBranch}) DESC, a.completed_at DESC, a.id DESC`
        : sql`ORDER BY a.completed_at DESC, a.id DESC`;
    const limit = prefix === null ? 1 : 2;

    const result = await this.#database.db.execute<RepositoryAnalysisRow>(sql`
      SELECT a.id, a.ref, a.commit_sha, ${COMPLETED_AT_ISO_SQL} AS completed_at
      FROM analyses a
      INNER JOIN repositories r ON r.id = a.repository_id
      WHERE r.owner = ${owner}
        AND r.name = ${repo}
        AND a.status = 'completed'
        AND a.scope = ${scope}
        AND a.analyzer_version = ${ANALYZER_VERSION}
        ${refFilter}
        AND a.completed_at IS NOT NULL
        AND (a.expires_at IS NULL OR a.expires_at > ${new Date(this.#now())})
        ${prefixFilter}
      ${orderBy}
      LIMIT ${limit}
    `);

    const match = result.rows[0];
    if (
      prefix !== null &&
      match !== undefined &&
      result.rows.some((row) => row.commit_sha !== match.commit_sha)
    ) {
      throw commitPrefixAmbiguous();
    }

    return {
      repository: resolution.repository,
      latestAnalysis: match === undefined ? null : toAnalysisSummary(match),
    };
  }

  async getPublicRepositorySeo(owner: string, repo: string): Promise<PublicRepositorySeo | null> {
    const normalizedOwner = owner.toLowerCase();
    const normalizedRepo = repo.toLowerCase();
    const now = new Date(this.#now());

    const result = await this.#database.db.execute<PublicRepositorySeoRow>(sql`
      SELECT
        r.owner,
        r.name,
        r.metadata->>'description' AS description
      FROM analyses a
      INNER JOIN repositories r ON r.id = a.repository_id
      WHERE r.owner = ${normalizedOwner}
        AND r.name = ${normalizedRepo}
        AND r.private = FALSE
        AND a.scope = ${PUBLIC_SCOPE}
        AND a.status = 'completed'
        AND a.completed_at IS NOT NULL
        AND (a.expires_at IS NULL OR a.expires_at > ${now})
      ORDER BY a.completed_at DESC, a.id DESC
      LIMIT 1
    `);

    const row = result.rows[0];
    if (row === undefined) return null;
    return {
      owner: row.owner,
      repo: row.name,
      description: row.description,
    };
  }

  async listPublicRepositoriesForSitemap(limit = 500): Promise<readonly SitemapRepositoryEntry[]> {
    const cappedLimit = Math.max(1, Math.min(Math.trunc(limit), 5_000));
    const now = new Date(this.#now());

    const result = await this.#database.db.execute<SitemapRepositoryRow>(sql`
      SELECT
        r.owner,
        r.name,
        ${COMPLETED_AT_ISO_SQL} AS completed_at
      FROM (
        SELECT DISTINCT ON (repository_id)
          id,
          repository_id,
          completed_at
        FROM analyses
        WHERE status = 'completed'
          AND completed_at IS NOT NULL
          AND scope = ${PUBLIC_SCOPE}
          AND (expires_at IS NULL OR expires_at > ${now})
        ORDER BY repository_id, completed_at DESC, id DESC
      ) a
      INNER JOIN repositories r ON r.id = a.repository_id
      WHERE r.private = FALSE
      ORDER BY date_trunc('milliseconds', a.completed_at) DESC, a.id DESC
      LIMIT ${cappedLimit}
    `);

    return result.rows.map((row) => ({
      owner: row.owner,
      repo: row.name,
      completedAt: row.completed_at,
    }));
  }

  async runCleanup(): Promise<CleanupResult> {
    const now = new Date(this.#now());

    // One statement so expired private rows, surplus public rows and stale
    // public failures are removed with the same snapshot. Events and graphs
    // cascade from the analyses rows. Expired rows are terminal by
    // construction (only terminal analyses set expires_at), only completed
    // public rows are ranked, and the stale branch is limited to failed and
    // cancelled rows, so queued or running work is never touched.
    const staleBefore = new Date(now.getTime() - STALE_PUBLIC_ANALYSIS_TTL_MS);
    const result = await this.#database.db.execute<CleanupCountsRow>(sql`
      WITH expired AS (
        DELETE FROM analyses
        WHERE expires_at IS NOT NULL
          AND expires_at <= ${now}
          AND status IN ('completed', 'failed', 'cancelled')
        RETURNING id
      ), pruned AS (
        DELETE FROM analyses a
        USING (
          SELECT id
          FROM (
            SELECT
              c.id,
              row_number() OVER (
                PARTITION BY c.repository_id
                ORDER BY c.completed_at DESC, c.id DESC
              ) AS position,
              c.ref = r.metadata->>'defaultBranch' AS is_default,
              row_number() OVER (
                PARTITION BY c.repository_id, c.ref
                ORDER BY
                  (
                    c.commit_sha = COALESCE(r.metadata->>'defaultSha', '')
                    AND c.analyzer_version = ${ANALYZER_VERSION}
                  ) DESC,
                  c.completed_at DESC,
                  c.id DESC
              ) AS position_in_ref
            FROM analyses c
            INNER JOIN repositories r ON r.id = c.repository_id
            WHERE c.scope = ${PUBLIC_SCOPE}
              AND c.status = 'completed'
              AND c.completed_at IS NOT NULL
          ) ranked
          WHERE ranked.position > ${KEEP_COMPLETED_PUBLIC_ANALYSES}
            AND NOT (COALESCE(ranked.is_default, FALSE) AND ranked.position_in_ref = 1)
        ) doomed
        WHERE a.id = doomed.id
        RETURNING a.id
      ), stale AS (
        DELETE FROM analyses
        WHERE scope = ${PUBLIC_SCOPE}
          AND status IN ('failed', 'cancelled')
          AND updated_at <= ${staleBefore}
        RETURNING id
      )
      SELECT
        (SELECT count(*) FROM expired)::int AS expired,
        (SELECT count(*) FROM pruned)::int AS pruned,
        (SELECT count(*) FROM stale)::int AS stale
    `);

    const row = result.rows[0];
    const sweptJobRows =
      this.#boss === null ? 0 : await this.#boss.deleteStoredJobs(this.#queueName);
    const orphanedAnalyses = await this.#reconcileOrphanedAnalyses(now);

    const summary: CleanupResult = {
      expiredPrivateAnalyses: row?.expired ?? 0,
      prunedPublicAnalyses: row?.pruned ?? 0,
      stalePublicAnalyses: row?.stale ?? 0,
      sweptJobRows,
      orphanedAnalyses,
    };

    if (
      summary.expiredPrivateAnalyses > 0 ||
      summary.prunedPublicAnalyses > 0 ||
      summary.stalePublicAnalyses > 0 ||
      summary.sweptJobRows > 0 ||
      summary.orphanedAnalyses > 0
    ) {
      this.#logger.info(summary, 'analysis cleanup removed stored data');
    }

    return summary;
  }

  /**
   * Fail any queued/running analysis that outlived the queue's job expiry and
   * has no live pg-boss job (created, retry or active). Without this, a job
   * deleted by retention would leave its analysis `queued` forever and counted
   * against the queue cap.
   */
  async #reconcileOrphanedAnalyses(now: Date): Promise<number> {
    const expireSeconds =
      this.#queueSettings.expireInSeconds ?? DEFAULT_QUEUE_SETTINGS.expireInSeconds;
    const orphanBefore = new Date(now.getTime() - (expireSeconds * 1000 + ORPHAN_GRACE_MS));

    const result = await this.#database.db.execute<OrphanRow>(sql`
      SELECT a.id
      FROM analyses a
      WHERE a.status IN ('queued', 'running')
        AND a.created_at < ${orphanBefore}
        AND NOT EXISTS (
          SELECT 1
          FROM pgboss.job j
          WHERE j.name = ${this.#queueName}
            AND j.state IN ('created', 'retry', 'active')
            AND j.data->>'analysisId' = a.id::text
        )
    `);

    let orphaned = 0;
    for (const orphan of result.rows) {
      if (await this.#fail(orphan.id, ANALYSIS_ORPHANED_CODE)) orphaned += 1;
    }
    return orphaned;
  }

  async #runCleanup(): Promise<void> {
    try {
      await this.runCleanup();
    } catch (error) {
      this.#logger.error(
        { err: serializeErrorForLog(error) },
        'analysis cleanup failed; pg-boss will retry',
      );
      throw error;
    }
  }

  #encryptToken(token: string, analysisId: string): string {
    if (this.#tokenEncryptionKey === undefined) throw privateAnalysisUnavailable();
    return encryptToken(this.#tokenEncryptionKey, token, analysisId);
  }

  #decryptToken(payload: string, analysisId: string): string {
    if (this.#tokenEncryptionKey === undefined) throw privateAnalysisUnavailable();
    return decryptToken(this.#tokenEncryptionKey, payload, analysisId);
  }

  async #createOrJoin(input: {
    readonly owner: string;
    readonly repo: string;
    readonly sha: string;
    readonly ref: string;
    readonly scope: string;
    readonly metadata: RepositoryMetadataJson;
    readonly isPrivate: boolean;
    readonly authorize?: () => void;
  }): Promise<IdentityOutcome> {
    const now = new Date(this.#now());

    return this.#database.db.transaction(async (tx) => {
      const [repository] = await tx
        .insert(repositories)
        .values({
          owner: input.owner,
          name: input.repo,
          fullName: input.metadata.fullName,
          private: input.isPrivate,
          metadata: input.metadata,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [repositories.owner, repositories.name],
          set: {
            fullName: input.metadata.fullName,
            private: input.isPrivate,
            // Opening another `Revision` does not tell where the default branch is.
            metadata: sql`${repositories.metadata} || excluded.metadata`,
            updatedAt: now,
          },
        })
        .returning();

      if (repository === undefined) {
        throw new Error('Repository upsert returned no row.');
      }

      const findActive = async (): Promise<AnalysisRow | undefined> => {
        const [row] = await tx
          .select()
          .from(analyses)
          .where(
            and(
              eq(analyses.repositoryId, repository.id),
              eq(analyses.commitSha, input.sha),
              eq(analyses.scope, input.scope),
              eq(analyses.analyzerVersion, ANALYZER_VERSION),
              inArray(analyses.status, ['queued', 'running', 'completed']),
            ),
          )
          .orderBy(asc(analyses.createdAt))
          .limit(1);
        return row;
      };

      // A cache hit still spends quota; joining an in-flight analysis never does.
      // An expired private analysis is treated as absent so it is never served.
      const classify = (row: AnalysisRow | undefined): IdentityOutcome | null => {
        if (row === undefined) return null;
        if (isExpired(row.expiresAt, now.getTime())) return null;
        if (row.status === 'completed') {
          input.authorize?.();
          return { kind: 'completed', row };
        }
        return { kind: 'accepted', row };
      };

      // Someone may have opened this commit by a tag or its SHA first. Under the name
      // of the default branch it counts as the newest `Analysis` of that branch.
      const nameDefaultBranch = async (found: IdentityOutcome): Promise<IdentityOutcome> => {
        if (input.ref !== input.metadata.defaultBranch || found.row.ref === input.ref) return found;
        await tx.update(analyses).set({ ref: input.ref }).where(eq(analyses.id, found.row.id));
        return { ...found, row: { ...found.row, ref: input.ref } };
      };

      const fast = classify(await findActive());
      if (fast !== null) return nameDefaultBranch(fast);

      // Serialise the queued-count check and the insert so concurrent creates
      // cannot jointly exceed the cap. Re-read after taking the lock: a
      // concurrent transaction for the same key may have committed meanwhile.
      await tx.execute(ACQUIRE_CREATION_LOCK);

      const recheckedRow = await findActive();
      const rechecked = classify(recheckedRow);
      if (rechecked !== null) return nameDefaultBranch(rechecked);
      if (recheckedRow !== undefined) {
        // Only an expired private analysis remains for this identity; delete it
        // (events and graph cascade) so the same commit can be analyzed again.
        await tx.delete(analyses).where(eq(analyses.id, recheckedRow.id));
      }

      const [queued] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(analyses)
        .where(eq(analyses.status, 'queued'));
      assertQueueCapacity(queued?.count ?? 0, this.#queueSizeLimit);

      input.authorize?.();

      const [created] = await tx
        .insert(analyses)
        .values({
          repositoryId: repository.id,
          commitSha: input.sha,
          ref: input.ref,
          scope: input.scope,
          analyzerVersion: ANALYZER_VERSION,
          status: 'queued',
          stage: 'analysis.queued',
          progress: STAGE_PROGRESS['analysis.queued'],
          updatedAt: now,
        })
        .returning();

      if (created === undefined) {
        throw new Error('Analysis insert returned no row.');
      }

      await reportStage(tx, {
        analysisId: created.id,
        stage: 'analysis.queued',
        progress: STAGE_PROGRESS['analysis.queued'],
      });

      return { kind: 'created', row: created };
    });
  }

  async #findExisting(
    owner: string,
    repo: string,
    sha: string,
    scope: string,
  ): Promise<AnalysisWithRepository | null> {
    const [row] = await this.#database.db
      .select({ analysis: analyses, repository: repositories })
      .from(analyses)
      .innerJoin(repositories, eq(repositories.id, analyses.repositoryId))
      .where(
        and(
          eq(repositories.owner, owner),
          eq(repositories.name, repo),
          eq(analyses.commitSha, sha),
          eq(analyses.scope, scope),
          eq(analyses.analyzerVersion, ANALYZER_VERSION),
          inArray(analyses.status, ['queued', 'running', 'completed']),
          or(isNull(analyses.expiresAt), gt(analyses.expiresAt, new Date(this.#now()))),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async #repositoryRow(analysis: AnalysisRow): Promise<RepositoryRow> {
    const [repository] = await this.#database.db
      .select()
      .from(repositories)
      .where(eq(repositories.id, analysis.repositoryId))
      .limit(1);
    if (repository === undefined) throw analysisNotFound();
    return repository;
  }

  async #enqueue(
    analysis: AnalysisRow,
    input: {
      readonly owner: string;
      readonly repo: string;
      readonly sha: string;
      readonly scope: string;
      /** Plaintext token for a private repository; encrypted here, never stored. */
      readonly token?: string;
    },
  ): Promise<AnalysisStatus> {
    const boss = this.#boss;
    if (boss === null) {
      await this.#failEnqueue(analysis.id);
      return 'failed';
    }
    const singletonKey = `${input.owner}/${input.repo}@${input.sha}@${input.scope}@${ANALYZER_VERSION}`;

    try {
      // The analysis id is the AAD, so it must exist before encryption; only
      // the ciphertext enters the job payload. Any throw here (missing key
      // included) fails the row instead of leaving it queued.
      const encryptedToken =
        input.token !== undefined ? this.#encryptToken(input.token, analysis.id) : undefined;
      const jobData: AnalysisJobData = {
        analysisId: analysis.id,
        owner: input.owner,
        repo: input.repo,
        commitSha: input.sha,
        ...(encryptedToken !== undefined ? { encryptedToken } : {}),
      };

      const jobId = await boss.send(this.#queueName, jobData, { singletonKey });
      if (jobId !== null) {
        await this.#recordJob(analysis.id, jobId);
        return 'queued';
      }

      // The exclusive policy holds the key while a created/retry/active job
      // exists. Reuse our own live job if it survived a lost enqueue write;
      // otherwise the holder is stale (a different or vanished analysis) and
      // must be discarded before one resend.
      const holder = await this.#findLiveJob(singletonKey);
      if (holder !== undefined) {
        const holderAnalysisId = (holder.data as Partial<AnalysisJobData> | undefined)?.analysisId;
        if (holderAnalysisId === analysis.id) {
          await this.#recordJob(analysis.id, holder.id);
          return 'queued';
        }
        await this.#discardJob(holder.id);
      }

      const resent = await boss.send(this.#queueName, jobData, { singletonKey });
      if (resent !== null) {
        await this.#recordJob(analysis.id, resent);
        return 'queued';
      }

      await this.#failEnqueue(analysis.id);
      return 'failed';
    } catch (error) {
      this.#logger.error(
        { err: serializeErrorForLog(error), analysisId: analysis.id },
        'failed to enqueue analysis job',
      );
      await this.#failEnqueue(analysis.id);
      return 'failed';
    }
  }

  async #findLiveJob(singletonKey: string): Promise<JobWithMetadata<AnalysisJobData> | undefined> {
    const boss = this.#boss;
    if (boss === null) return undefined;
    const jobs = await boss.findJobs<AnalysisJobData>(this.#queueName, {
      key: singletonKey,
      limit: 20,
    });
    return jobs.find(
      (job) => job.state === 'created' || job.state === 'retry' || job.state === 'active',
    );
  }

  async #recordJob(analysisId: string, jobId: string): Promise<void> {
    await this.#database.db
      .update(analyses)
      .set({ jobId, updatedAt: new Date(this.#now()) })
      .where(eq(analyses.id, analysisId));
  }

  async #discardJob(jobId: string): Promise<void> {
    try {
      await this.#boss?.cancel(this.#queueName, jobId);
    } catch (error) {
      this.#logger.warn(
        { err: serializeErrorForLog(error), jobId },
        'failed to cancel a stale analysis job',
      );
    }
    await this.#deleteJob(jobId);
  }

  async #failEnqueue(analysisId: string): Promise<void> {
    this.#logger.error(
      { analysisId, code: ENQUEUE_FAILED_CODE },
      'analysis could not be enqueued; failing it',
    );
    await this.#fail(analysisId, ENQUEUE_FAILED_CODE);
  }

  async #handleJob(job: Job<AnalysisJobData>): Promise<JobResult> {
    const { analysisId, commitSha } = job.data;
    const started = await this.#startJob(analysisId);
    if (!started) {
      await this.#deleteJob(job.id);
      return { id: job.id, status: 'completed' };
    }

    const jobStartedAt = this.#now();
    let stageChain = Promise.resolve();
    const onStage = (stage: ComputeStage): void => {
      const mapped = stageProgress(stage);
      stageChain = stageChain
        .then(() =>
          this.#database.db.transaction((tx) =>
            reportStage(tx, {
              analysisId,
              stage: mapped.stage,
              progress: mapped.progress,
            }),
          ),
        )
        .catch((error: unknown) => {
          this.#logger.error(
            { err: serializeErrorForLog(error), analysisId },
            'failed to report analysis stage',
          );
        });
    };

    let token: string | undefined;
    if (job.data.encryptedToken !== undefined) {
      try {
        token = this.#decryptToken(job.data.encryptedToken, analysisId);
      } catch (error) {
        await stageChain.catch(() => undefined);
        if (this.#stopping) return { id: job.id, status: 'failed' };

        // A ciphertext this deployment cannot read never becomes readable on a
        // retry, so fail it once, terminally, and drop the job row.
        this.#logger.error(
          { err: serializeErrorForLog(error), analysisId, code: ANALYSIS_TOKEN_UNREADABLE_CODE },
          'analysis failed permanently',
        );
        await this.#fail(analysisId, ANALYSIS_TOKEN_UNREADABLE_CODE);
        await this.#deleteJob(job.id);
        return { id: job.id, status: 'deadletter' };
      }
    }

    try {
      if (this.#pool === null) {
        throw new ComputeError('ANALYSIS_FAILED', 'The compute worker is unavailable.', true);
      }

      const result = await this.#pool.run(
        {
          analysisId,
          owner: job.data.owner,
          repo: job.data.repo,
          commitSha,
          jobStartedAt,
          parseDeadlineMs: this.#parseDeadlineMs,
          ...(this.#enableMockScenarios ? { enableMockScenarios: true } : {}),
          ...(this.#graphLimits !== undefined ? { graphLimits: this.#graphLimits } : {}),
          ...(token !== undefined ? { token } : {}),
        },
        { onStage, signal: job.signal },
      );

      await stageChain;
      await this.#complete(analysisId, commitSha, result);
      await this.#deleteJob(job.id);
      return { id: job.id, status: 'completed' };
    } catch (error) {
      await stageChain.catch(() => undefined);

      if (this.#stopping) {
        return { id: job.id, status: 'failed' };
      }

      // Anything that is not a classified compute failure (a parser, graph or
      // gzip exception) is permanent: retrying the same input cannot help.
      if (!(error instanceof ComputeError)) {
        this.#logger.error(
          { err: serializeErrorForLog(error), analysisId, code: ANALYSIS_FAILED_CODE },
          'analysis failed permanently',
        );
        await this.#fail(analysisId, ANALYSIS_FAILED_CODE);
        await this.#deleteJob(job.id);
        return { id: job.id, status: 'deadletter' };
      }

      const computeError = error;

      if (computeError.code === 'ANALYSIS_CANCELLED') {
        const status = await this.#statusOf(analysisId);
        if (isTerminalStatus(status)) {
          await this.#deleteJob(job.id);
          return { id: job.id, status: 'completed' };
        }

        // No cancel request reached the row: `pg-boss` aborted the signal at
        // its hard expiry. The pool already terminated the thread, so fail the
        // analysis once, terminally, and never retry it.
        this.#logger.error({ analysisId, code: 'ANALYSIS_TIMEOUT' }, 'analysis failed permanently');
        await this.#fail(analysisId, 'ANALYSIS_TIMEOUT');
        await this.#deleteJob(job.id);
        return { id: job.id, status: 'deadletter' };
      }

      if (computeError.transient && job.retryCount < this.#retryLimit) {
        this.#logger.warn(
          { analysisId, code: computeError.code, retryCount: job.retryCount },
          'transient analysis failure; pg-boss will retry',
        );
        return { id: job.id, status: 'failed' };
      }

      this.#logger.error({ analysisId, code: computeError.code }, 'analysis failed permanently');
      await this.#fail(analysisId, computeError.code);
      await this.#deleteJob(job.id);
      return { id: job.id, status: 'deadletter' };
    }
  }

  async #startJob(analysisId: string): Promise<boolean> {
    const now = new Date(this.#now());

    return this.#database.db.transaction(async (tx) => {
      const [row] = await tx.select().from(analyses).where(eq(analyses.id, analysisId)).limit(1);

      if (row === undefined) return false;
      if (row.status !== 'queued' && row.status !== 'running') return false;

      const [updated] = await tx
        .update(analyses)
        .set({
          status: 'running',
          stage: 'analysis.started',
          progress: STAGE_PROGRESS['analysis.started'],
          startedAt: row.startedAt ?? now,
          updatedAt: now,
        })
        .where(and(eq(analyses.id, analysisId), inArray(analyses.status, ['queued', 'running'])))
        .returning({ id: analyses.id });

      if (updated === undefined) return false;

      if (row.status === 'queued') {
        await reportStage(tx, {
          analysisId,
          stage: 'analysis.started',
          progress: STAGE_PROGRESS['analysis.started'],
        });
      }

      return true;
    });
  }

  async #statusOf(analysisId: string): Promise<AnalysisStatus> {
    const [row] = await this.#database.db
      .select({ status: analyses.status })
      .from(analyses)
      .where(eq(analyses.id, analysisId))
      .limit(1);
    if (row === undefined) throw analysisNotFound();
    return row.status;
  }

  async #complete(analysisId: string, sha: string, result: ComputeResult): Promise<boolean> {
    const now = new Date(this.#now());

    return this.#database.db.transaction(async (tx) => {
      // Never overwrite a row that a cancel or another attempt already settled.
      const [updated] = await tx
        .update(analyses)
        .set({
          status: 'completed',
          stage: 'analysis.completed',
          progress: STAGE_PROGRESS['analysis.completed'],
          truncated: result.truncated,
          counts: result.counts,
          packages: result.packages,
          dependencies: result.dependencies,
          diagnostics: result.diagnostics,
          errorCode: null,
          expiresAt: privateExpiry(now),
          completedAt: now,
          updatedAt: now,
        })
        .where(and(eq(analyses.id, analysisId), inArray(analyses.status, ['queued', 'running'])))
        .returning({ id: analyses.id });

      if (updated === undefined) return false;

      await tx
        .insert(graphSnapshots)
        .values({ analysisId, sha, bytes: result.body })
        .onConflictDoUpdate({
          target: graphSnapshots.analysisId,
          set: { sha, bytes: result.body },
        });

      await reportStage(tx, {
        analysisId,
        stage: 'analysis.completed',
        progress: STAGE_PROGRESS['analysis.completed'],
      });

      return true;
    });
  }

  async #fail(analysisId: string, code: string): Promise<boolean> {
    const now = new Date(this.#now());
    return this.#database.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(analyses)
        .set({
          status: 'failed',
          stage: 'analysis.failed',
          progress: STAGE_PROGRESS['analysis.failed'],
          errorCode: code,
          expiresAt: privateExpiry(now),
          completedAt: now,
          updatedAt: now,
        })
        .where(and(eq(analyses.id, analysisId), inArray(analyses.status, ['queued', 'running'])))
        .returning({ id: analyses.id });

      if (updated === undefined) return false;

      await reportStage(tx, {
        analysisId,
        stage: 'analysis.failed',
        progress: STAGE_PROGRESS['analysis.failed'],
      });
      return true;
    });
  }

  async #cancelIfActive(analysisId: string): Promise<boolean> {
    const now = new Date(this.#now());
    return this.#database.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(analyses)
        .set({
          status: 'cancelled',
          stage: 'analysis.cancelled',
          progress: STAGE_PROGRESS['analysis.cancelled'],
          expiresAt: privateExpiry(now),
          completedAt: now,
          updatedAt: now,
        })
        .where(and(eq(analyses.id, analysisId), inArray(analyses.status, ['queued', 'running'])))
        .returning({ id: analyses.id });

      if (updated === undefined) return false;

      await reportStage(tx, {
        analysisId,
        stage: 'analysis.cancelled',
        progress: STAGE_PROGRESS['analysis.cancelled'],
      });
      return true;
    });
  }

  async #deleteJob(jobId: string): Promise<void> {
    try {
      await this.#boss?.deleteJob(this.#queueName, jobId);
    } catch (error) {
      this.#logger.warn(
        { err: serializeErrorForLog(error), jobId },
        'failed to delete analysis job row',
      );
    }
  }
}

export function createAnalysisService(options: AnalysisServiceOptions): AnalysisService {
  return new AnalysisServiceImpl(options);
}
