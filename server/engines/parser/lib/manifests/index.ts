import type { ParseRun } from '../run';
import type { Ecosystem } from '../types';
import { isDockerfilePath, parseDockerfile } from './dockerfile';
import { finalizeGoManifests, isGoModPath, isGoWorkPath, parseGoMod, parseGoWork } from './go';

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
];

/** Adds Packages that depend on facts from more than one manifest (for example `go.work`). */
export function finalizeManifests(run: ParseRun): void {
  finalizeGoManifests(run);
}
