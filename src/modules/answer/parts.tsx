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

const DEPENDENCY_KIND_LABELS: Readonly<Record<string, string>> = {
  prod: 'Production',
  dev: 'Development',
  peer: 'Peer',
  optional: 'Optional',
  build: 'Build',
};

/** Formats a declared dependency kind (`prod`, `dev`, etc.) for display. */
export function formatDependencyKind(kind: string): string {
  return Object.hasOwn(DEPENDENCY_KIND_LABELS, kind)
    ? (DEPENDENCY_KIND_LABELS[kind] ?? kind)
    : kind;
}

const DIAGNOSTIC_TITLES: Readonly<Record<string, string>> = {
  source_parse_partial: 'Partial source parse',
  source_parse_failed: 'Failed to parse source',
  graph_nodes_capped: 'Graph node cap reached',
  graph_edges_capped: 'Graph edge cap reached',
  diagnostics_capped: 'Diagnostic limit reached',
  imports_capped: 'Import limit reached',
  deadline_exceeded: 'Time limit exceeded',
  config_malformed: 'Malformed configuration',
  manifest_malformed: 'Malformed package manifest',
  tsconfig_extends_unsupported: 'Unsupported tsconfig extension',
};

/** Formats an analysis diagnostic code into a readable heading. */
export function formatDiagnosticTitle(code: string): string {
  if (Object.hasOwn(DIAGNOSTIC_TITLES, code)) {
    return DIAGNOSTIC_TITLES[code] ?? code;
  }
  const words = code.replace(/[_-]+/g, ' ').trim();
  if (words.length === 0) return code;
  return `${words[0]?.toUpperCase() ?? ''}${words.slice(1).toLowerCase()}`;
}
