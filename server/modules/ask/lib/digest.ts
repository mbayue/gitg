import { GRAPH_FILE_CLASSES } from '@server/engines/graph';
import type { AnalysisView } from '@server/modules/analyses';

/**
 * The small, fixed-vocabulary summary of an `Analysis` the model may see.
 * Owner-chosen repository text (the repository name, dependency names, paths,
 * folder names, diagnostic messages) never enters the prompt, so repository
 * content cannot instruct the model (ADR 0009). Only analyzer enums and
 * booleans travel: the model only chooses components, and every component
 * reads its facts from the stored analysis.
 */
export interface AnalysisDigest {
  readonly ecosystems: readonly string[];
  readonly dependencyKinds: readonly string[];
  readonly diagnosticCodes: readonly string[];
  /** Fixed analyzer file classes present in the graph, e.g. `source`, `test`. */
  readonly fileClasses: readonly string[];
  readonly hasMultiplePackages: boolean;
  readonly hasInternalImports: boolean;
  readonly hasCommunities: boolean;
}

/**
 * Graph-derived booleans and file classes for one analysis, read by the
 * composition root from the stored graph snapshot. Every value is a fixed
 * analyzer enum or boolean; a missing reader leaves safe defaults.
 */
export interface GraphDigestFacts {
  readonly fileClasses?: readonly string[];
  readonly hasInternalImports?: boolean;
  readonly hasCommunities?: boolean;
}

/**
 * Analyzer vocabularies only: an ecosystem, a dependency kind or a diagnostic
 * code. Anything else (a dependency name, a path, a message) is dropped.
 */
const VOCABULARY_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;

/** Keeps only values that are analyzer vocabulary, deduplicated and sorted. */
function vocabulary(values: readonly (string | undefined)[]): string[] {
  const kept = new Set<string>();
  for (const value of values) {
    if (typeof value === 'string' && VOCABULARY_TOKEN.test(value)) kept.add(value);
  }
  return [...kept].sort();
}

export function buildDigest(view: AnalysisView, facts?: GraphDigestFacts | null): AnalysisDigest {
  const fileClasses = new Set<string>();
  for (const value of facts?.fileClasses ?? []) {
    if (typeof value === 'string' && (GRAPH_FILE_CLASSES as readonly string[]).includes(value)) {
      fileClasses.add(value);
    }
  }
  return {
    ecosystems: vocabulary((view.dependencies ?? []).map((dependency) => dependency.ecosystem)),
    dependencyKinds: vocabulary((view.dependencies ?? []).map((dependency) => dependency.kind)),
    diagnosticCodes: vocabulary((view.diagnostics ?? []).map((diagnostic) => diagnostic.code)),
    fileClasses: [...fileClasses].sort(),
    hasMultiplePackages: (view.packages ?? []).length > 1,
    hasInternalImports: facts?.hasInternalImports === true,
    hasCommunities: facts?.hasCommunities === true,
  };
}
