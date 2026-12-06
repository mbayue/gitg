import type { ParseRun } from '../run';
import type { Ecosystem } from '../types';
import { isDockerfilePath, parseDockerfile } from './dockerfile';

export interface ManifestParser {
  readonly ecosystem: Ecosystem;
  readonly manager: string;
  readonly matches: (path: string) => boolean;
  readonly parse: (path: string, content: string, run: ParseRun) => void;
}

/** Manifests run before source files. Later ecosystems register their parsers here. */
export const MANIFEST_PARSERS: readonly ManifestParser[] = [
  { ecosystem: 'docker', manager: 'docker', matches: isDockerfilePath, parse: parseDockerfile },
];
