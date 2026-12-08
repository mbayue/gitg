export { createDatabase, type Database } from './client';
export {
  type CheckDatabaseHealthOptions,
  checkDatabaseHealth,
  createDatabaseHealthCheck,
  type DatabaseHealth,
} from './health';
export { type RunMigrationsOptions, runMigrations } from './migrate';
export {
  type AnalysisCountsJson,
  type AnalysisEventRow,
  type AnalysisRow,
  type AnalysisStatus,
  analyses,
  analysisEvents,
  type DependencyJson,
  type DiagnosticJson,
  type GraphSnapshotRow,
  graphSnapshots,
  type PackageJson,
  type RepositoryMetadataJson,
  type RepositoryRow,
  repositories,
} from './schema';
