/**
 * Public entrypoint for the parser engine (ADR-0001): import only from this file.
 * Pure: performs no file or network I/O; the caller injects runtime and grammar bytes.
 */

export { createParserEngine } from './lib/engine';
export type {
  Dependency,
  DependencyKind,
  DependencyReference,
  DiagnosticCode,
  Ecosystem,
  FileMetrics,
  GrammarBytes,
  ImportReference,
  ImportResolution,
  Package,
  ParseDiagnostic,
  ParsedSnapshot,
  ParseFileInput,
  ParserEngine,
  ParserEngineInput,
  ParseSnapshotOptions,
} from './lib/types';
