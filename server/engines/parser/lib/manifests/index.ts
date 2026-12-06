import type { ParseRun } from '../run';
import type { Ecosystem } from '../types';
import { finalizeCargoManifests, isCargoTomlPath, parseCargoToml } from './cargo';
import { isDockerfilePath, parseDockerfile } from './dockerfile';
import { finalizeGoManifests, isGoModPath, isGoWorkPath, parseGoMod, parseGoWork } from './go';
import {
  finalizeNpmManifests,
  isPackageJsonPath,
  isPnpmWorkspacePath,
  parsePackageJson,
  parsePnpmWorkspace,
} from './npm';
import { isPomPath, parsePom, finalizeMavenManifests } from './pom';
import { isPyprojectPath, parsePyproject } from './pyproject';
import { finalizePythonManifests } from './python';
import { isRequirementsPath, parseRequirements } from './requirements';

export interface ManifestParser {
  readonly ecosystem: Ecosystem;
  readonly manager: string;
  readonly matches: (path: string) => boolean;
  readonly parse: (path: string, content: string, run: ParseRun) => void;
}

/** Manifests run before source files. Later ecosystems register their parsers here. */
export const MANIFEST_PARSERS: readonly ManifestParser[] = [
  { ecosystem: 'docker', manager: 'docker', matches: isDockerfilePath, parse: parseDockerfile },
  { ecosystem: 'go', manager: 'go', matches: isGoModPath, parse: parseGoMod },
  { ecosystem: 'go', manager: 'go', matches: isGoWorkPath, parse: parseGoWork },
  { ecosystem: 'cargo', manager: 'cargo', matches: isCargoTomlPath, parse: parseCargoToml },
  { ecosystem: 'pip', manager: 'pip', matches: isPyprojectPath, parse: parsePyproject },
  { ecosystem: 'pip', manager: 'pip', matches: isRequirementsPath, parse: parseRequirements },
  { ecosystem: 'maven', manager: 'maven', matches: isPomPath, parse: parsePom },
  { ecosystem: 'npm', manager: 'npm', matches: isPackageJsonPath, parse: parsePackageJson },
  { ecosystem: 'npm', manager: 'pnpm', matches: isPnpmWorkspacePath, parse: parsePnpmWorkspace },
];

/** Adds Packages that depend on facts from more than one manifest (for example `go.work`). */
export function finalizeManifests(run: ParseRun): void {
  const finalizers = [
    finalizeGoManifests,
    finalizeCargoManifests,
    finalizePythonManifests,
    finalizeNpmManifests,
    finalizeMavenManifests,
  ];
  for (const finalize of finalizers) {
    if (run.stopIfCancelled()) return;
    finalize(run);
  }
}
