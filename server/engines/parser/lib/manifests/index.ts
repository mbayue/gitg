import type { ParseRun } from '../run';
import type { Ecosystem } from '../types';
import { isDockerfilePath, parseDockerfile } from './dockerfile';
import { isPyprojectPath, parsePyproject } from './pyproject';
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
  { ecosystem: 'pip', manager: 'pip', matches: isPyprojectPath, parse: parsePyproject },
  { ecosystem: 'pip', manager: 'pip', matches: isRequirementsPath, parse: parseRequirements },
];
