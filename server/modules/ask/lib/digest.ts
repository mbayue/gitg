import type { AnalysisView } from '@server/modules/analyses';

/**
 * The small, fixed-vocabulary summary of an `Analysis` the model may see.
 * Repository text (dependency names, paths, folder names, diagnostic
 * messages) never enters the prompt, so repository content cannot instruct
 * the model (ADR 0009). Only analyzer enums and booleans travel.
 */
export interface AnalysisDigest {
  readonly repository: string;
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

/** The analyzer's fixed file-class vocabulary; anything else is dropped. */
const FILE_CLASS_VOCABULARY: Record<string, true> = {
  entry: true,
  source: true,
  test: true,
  config: true,
  doc: true,
  asset: true,
  other: true,
};

/**
 * Analyzer vocabularies only: an ecosystem, a dependency kind or a diagnostic
 * code. Anything else (a dependency name, a path, a message) is dropped.
 */
const VOCABULARY_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;

/** GitHub's own repository-name charset, so no repository text can break the block. */
const REPOSITORY_NAME = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/;
const MAX_REPOSITORY_LENGTH = 140;
const UNKNOWN_REPOSITORY = 'unknown repository';

/** Keeps only values that are analyzer vocabulary, deduplicated and sorted. */
function vocabulary(values: readonly (string | undefined)[]): string[] {
  const kept = new Set<string>();
  for (const value of values) {
    if (typeof value === 'string' && VOCABULARY_TOKEN.test(value)) kept.add(value);
  }
  return [...kept].sort();
}

/**
 * The digest carries the repository name only when it is a real GitHub name.
 * A stored value that is not (control characters, markup, prompt text) becomes
 * the fixed fallback instead of reaching the model.
 */
function repositoryName(fullName: string): string {
  return fullName.length <= MAX_REPOSITORY_LENGTH && REPOSITORY_NAME.test(fullName)
    ? fullName
    : UNKNOWN_REPOSITORY;
}

export function buildDigest(view: AnalysisView, facts?: GraphDigestFacts | null): AnalysisDigest {
  const fileClasses = new Set<string>();
  for (const value of facts?.fileClasses ?? []) {
    if (typeof value === 'string' && Object.hasOwn(FILE_CLASS_VOCABULARY, value)) {
      fileClasses.add(value);
    }
  }
  return {
    repository: repositoryName(view.repository.fullName),
    ecosystems: vocabulary((view.dependencies ?? []).map((dependency) => dependency.ecosystem)),
    dependencyKinds: vocabulary((view.dependencies ?? []).map((dependency) => dependency.kind)),
    diagnosticCodes: vocabulary((view.diagnostics ?? []).map((diagnostic) => diagnostic.code)),
    fileClasses: [...fileClasses].sort(),
    hasMultiplePackages: (view.packages ?? []).length > 1,
    hasInternalImports: facts?.hasInternalImports === true,
    hasCommunities: facts?.hasCommunities === true,
  };
}
