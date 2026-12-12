import type { WorldLevel } from '@server/engines/graph';
import type { AnalysisView } from '@server/modules/analyses';

/**
 * The small, fixed-vocabulary summary of an `Analysis` the model may see.
 * Repository text (dependency names, paths, diagnostic messages) never enters
 * the prompt, so repository content cannot instruct the model.
 */
export interface AnalysisDigest {
  readonly repository: string;
  /**
   * The World's level word, when the analysis still has a stored World. It is
   * one of two fixed words, never an Island name or a path.
   */
  readonly worldLevel?: WorldLevel;
  readonly ecosystems: readonly string[];
  readonly dependencyKinds: readonly string[];
  readonly diagnosticCodes: readonly string[];
}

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

export function buildDigest(view: AnalysisView, worldLevel?: WorldLevel | null): AnalysisDigest {
  return {
    repository: repositoryName(view.repository.fullName),
    ...(worldLevel === 'packages' || worldLevel === 'folders' ? { worldLevel } : {}),
    ecosystems: vocabulary((view.dependencies ?? []).map((dependency) => dependency.ecosystem)),
    dependencyKinds: vocabulary((view.dependencies ?? []).map((dependency) => dependency.kind)),
    diagnosticCodes: vocabulary((view.diagnostics ?? []).map((diagnostic) => diagnostic.code)),
  };
}
