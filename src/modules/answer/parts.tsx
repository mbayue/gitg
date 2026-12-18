import type { GraphDiagnosticCode } from '@server/engines/graph';
import type { DependencyKind, DiagnosticCode } from '@server/engines/parser';
import type { ReactNode } from 'react';
import type { AnalysisView } from '@/api/contracts';
import { truncationNotice } from './facts';

/**
 * The small states every data `Answer component` shares, so a missing
 * analysis, an empty result and the `Analysis`-level cap read the same in all
 * of them.
 */

/** Rendered when a component is shown without the stored analysis. */
export function MissingAnalysis(): ReactNode {
  return <p className="text-[var(--wb-muted)] text-sm">The analysis is not available.</p>;
}

/** An explicit empty result in words, never a blank space. */
export function EmptyState({ children }: { readonly children: ReactNode }): ReactNode {
  return <p className="text-[var(--wb-muted)] text-sm">{children}</p>;
}

/** The cap notice for the `Analysis` itself, shown only when it was capped. */
export function TruncationNote({ view }: { readonly view: AnalysisView }): ReactNode {
  const notice = truncationNotice(view);
  if (notice === null) return null;
  return <p className="text-[var(--wb-muted)] text-sm">{notice}</p>;
}

const DEPENDENCY_KIND_LABELS: Readonly<Record<DependencyKind, string>> = {
  prod: 'Production',
  dev: 'Development',
  peer: 'Peer',
  optional: 'Optional',
  build: 'Build',
};

const dependencyKindLookup: Readonly<Record<string, string>> = DEPENDENCY_KIND_LABELS;

/** Formats a declared dependency kind (`prod`, `dev`, etc.) for display. */
export function formatDependencyKind(kind: string): string {
  return Object.hasOwn(dependencyKindLookup, kind) ? (dependencyKindLookup[kind] ?? kind) : kind;
}

const DIAGNOSTIC_TITLES: Readonly<Record<DiagnosticCode | GraphDiagnosticCode, string>> = {
  manifest_malformed: 'Malformed package manifest',
  config_malformed: 'Malformed configuration',
  source_parse_failed: 'Failed to parse source',
  source_parse_partial: 'Partial source parse',
  imports_capped: 'Import limit reached',
  dependencies_capped: 'Dependency limit reached',
  parse_budget_exhausted: 'Parse budget reached',
  deadline_exceeded: 'Time limit exceeded',
  name_too_long: 'Name too long',
  specifier_too_long: 'Import reference too long',
  tsconfig_extends_unsupported: 'Unsupported tsconfig extension',
  tsconfig_extends_cycle: 'Circular tsconfig extension',
  tsconfig_extends_too_deep: 'Deeply nested tsconfig extension',
  tsconfig_extends_unresolved: 'Unresolved tsconfig extension',
  paths_capped: 'Path alias limit reached',
  exports_capped: 'Export limit reached',
  workspace_globs_capped: 'Workspace glob limit reached',
  source_roots_capped: 'Source root limit reached',
  aborted: 'Analysis aborted',
  diagnostics_capped: 'Diagnostic limit reached',
  graph_nodes_capped: 'Graph node limit reached',
  graph_edges_capped: 'Graph edge limit reached',
};

const diagnosticTitleLookup: Readonly<Record<string, string>> = DIAGNOSTIC_TITLES;

/** Formats an analysis diagnostic code into a readable heading. */
export function formatDiagnosticTitle(code: string): string {
  if (Object.hasOwn(diagnosticTitleLookup, code)) {
    return diagnosticTitleLookup[code] ?? code;
  }
  const words = code.replace(/[_-]+/g, ' ').trim();
  if (words.length === 0) return code;
  return `${words[0]?.toUpperCase() ?? ''}${words.slice(1).toLowerCase()}`;
}
