/**
 * Drizzle schema root for `gitg`.
 *
 * `pg-boss` owns its own `pgboss` schema and is deliberately not modelled here;
 * `drizzle.config.ts` limits diffing to `public`, so migrations never touch it.
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export type AnalysisStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface AnalysisCountsJson {
  readonly files: number;
  readonly folders: number;
  readonly nodes: number;
  readonly edges: number;
}

export interface PackageJson {
  readonly ecosystem: string;
  readonly manager: string;
  readonly name?: string;
  readonly rootPath: string;
  readonly manifestPath: string;
}

export interface DependencyJson {
  readonly ecosystem: string;
  readonly name: string;
  readonly versionSpec?: string;
  readonly kind: string;
  readonly manifestPath: string;
  readonly packageRootPath: string;
  /** Go: a `// indirect` require. */
  readonly indirect?: boolean;
  /** Go: the replacement expression from a `replace` directive. */
  readonly replacedBy?: string;
  /** requirements.txt: a reference line, editable install, or option. */
  readonly reference?: 'requirements' | 'editable' | 'option';
  /** Maven: the dependency's declared scope. */
  readonly scope?: string;
}

export interface DiagnosticJson {
  readonly path: string | null;
  readonly code: string;
  readonly message: string;
}

export interface RepositoryMetadataJson {
  readonly fullName: string;
  readonly url: string;
  readonly description: string | null;
  readonly defaultBranch: string;
  /** Where the default branch was when gitg last asked; only for a public repository. */
  readonly defaultSha?: string;
  readonly stars: number;
  readonly forks: number;
  readonly language: string | null;
  readonly topics: readonly string[];
  readonly license: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Raw `bytea` storage for a gzipped graph; the pg driver exchanges Buffer values. */
const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => 'bytea',
  toDriver: (value: Uint8Array) => Buffer.from(value),
});

export const repositories = pgTable(
  'repositories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    owner: text('owner').notNull(),
    name: text('name').notNull(),
    fullName: text('full_name').notNull(),
    private: boolean('private').notNull().default(false),
    metadata: jsonb('metadata').$type<RepositoryMetadataJson>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('repositories_owner_name_unique').on(table.owner, table.name)],
);

export const analyses = pgTable(
  'analyses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    repositoryId: uuid('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    commitSha: text('commit_sha').notNull(),
    ref: text('ref').notNull(),
    scope: text('scope').notNull(),
    analyzerVersion: integer('analyzer_version').notNull(),
    status: text('status').$type<AnalysisStatus>().notNull(),
    stage: text('stage').notNull(),
    progress: integer('progress').notNull().default(0),
    errorCode: text('error_code'),
    truncated: boolean('truncated').notNull().default(false),
    counts: jsonb('counts').$type<AnalysisCountsJson>(),
    packages: jsonb('packages').$type<readonly PackageJson[]>(),
    dependencies: jsonb('dependencies').$type<readonly DependencyJson[]>(),
    diagnostics: jsonb('diagnostics').$type<readonly DiagnosticJson[]>(),
    jobId: text('job_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('analyses_identity_unique')
      .on(table.repositoryId, table.commitSha, table.scope, table.analyzerVersion)
      .where(sql`status in ('queued', 'running', 'completed')`),
    index('analyses_status_idx').on(table.status),
  ],
);

export const analysisEvents = pgTable(
  'analysis_events',
  {
    analysisId: uuid('analysis_id')
      .notNull()
      .references(() => analyses.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    stage: text('stage').notNull(),
    progress: integer('progress').notNull(),
    message: text('message'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.analysisId, table.seq] })],
);

export const graphSnapshots = pgTable('graph_snapshots', {
  analysisId: uuid('analysis_id')
    .primaryKey()
    .references(() => analyses.id, { onDelete: 'cascade' }),
  sha: text('sha').notNull(),
  bytes: bytea('bytes').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type RepositoryRow = typeof repositories.$inferSelect;
export type AnalysisRow = typeof analyses.$inferSelect;
export type AnalysisEventRow = typeof analysisEvents.$inferSelect;
export type GraphSnapshotRow = typeof graphSnapshots.$inferSelect;
