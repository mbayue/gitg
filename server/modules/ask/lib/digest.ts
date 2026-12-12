import type { AnalysisView } from '@server/modules/analyses';

/**
 * The small, fixed-vocabulary summary of an `Analysis` the model may see.
 * Repository text (dependency names, paths, diagnostic messages) never enters
 * the prompt, so repository content cannot instruct the model.
 */
export interface AnalysisDigest {
  readonly repository: string;
  readonly ecosystems: readonly string[];
  readonly dependencyKinds: readonly string[];
  readonly diagnosticCodes: readonly string[];
}

function sortedUnique(values: readonly (string | undefined)[]): string[] {
  return [
    ...new Set(
      values.filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0,
      ),
    ),
  ].sort();
}

export function buildDigest(view: AnalysisView): AnalysisDigest {
  return {
    repository: view.repository.fullName,
    ecosystems: sortedUnique((view.dependencies ?? []).map((dependency) => dependency.ecosystem)),
    dependencyKinds: sortedUnique((view.dependencies ?? []).map((dependency) => dependency.kind)),
    diagnosticCodes: sortedUnique((view.diagnostics ?? []).map((diagnostic) => diagnostic.code)),
  };
}
