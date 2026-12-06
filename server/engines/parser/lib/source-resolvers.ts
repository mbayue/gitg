import type { RawImport } from './extract-js';
import type { GrammarId } from './languages';
import { resolveGoImport } from './resolve-go';
import type { JavaResolutionContext } from './resolve-java';
import { resolveJsImport } from './resolve-js';
import { type PythonResolutionContext, resolvePythonImport } from './resolve-python';
import type { ParseRun } from './run';
import type { ImportResolution } from './types';

/** Resolves one raw specifier from a source file. Built per run to close over its facts. */
export type SourceResolver = (
  fromPath: string,
  specifier: string,
  raw: RawImport,
) => ImportResolution;

/**
 * The per-language resolution registry. Built once per run so Python can use
 * its source roots, Go its module sets, and Java the roots it discovers from
 * `package` declarations while sources are parsed.
 */
export function createSourceResolvers(
  run: ParseRun,
  python: PythonResolutionContext,
  java: JavaResolutionContext,
): ReadonlyMap<GrammarId, SourceResolver> {
  const js: SourceResolver = (fromPath, specifier) =>
    resolveJsImport(fromPath, specifier, (path) => run.hasFile(path));

  return new Map<GrammarId, SourceResolver>([
    ['typescript', js],
    ['tsx', js],
    ['javascript', js],
    ['python', (fromPath, specifier) => resolvePythonImport(fromPath, specifier, python)],
    [
      'go',
      (_fromPath, specifier) => resolveGoImport(specifier, run.goModules, run.goPackageDirectories),
    ],
    [
      'java',
      (fromPath, specifier, raw) =>
        java.resolve(fromPath, specifier, raw.javaKind ?? 'single-type'),
    ],
  ]);
}
