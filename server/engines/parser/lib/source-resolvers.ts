import type { RawImport } from './extract-js';
import type { GrammarId } from './languages';
import { resolveGoImport } from './resolve-go';
import type { JavaResolutionContext } from './resolve-java';
import { resolveJsImport } from './resolve-js';
import { type PythonResolutionContext, resolvePythonImport } from './resolve-python';
import { createRustResolver } from './resolve-rust';
import type { ParseRun } from './run';
import type { TsConfigIndex } from './tsconfig';
import type { ImportResolution } from './types';

export type SourceResolver = (
  fromPath: string,
  specifier: string,
  raw?: RawImport,
) => ImportResolution;

/**
 * The per-language resolution registry. Built once per run so Python can use
 * its source roots, Go its module sets, JS/TS each file's tsconfig aliases,
 * and Java the roots it discovers from `package` declarations while sources
 * are parsed.
 */
export function createSourceResolvers(
  run: ParseRun,
  python: PythonResolutionContext,
  java: JavaResolutionContext,
  tsconfigs: TsConfigIndex,
): ReadonlyMap<GrammarId, SourceResolver> {
  const js: SourceResolver = (fromPath, specifier) =>
    resolveJsImport(
      fromPath,
      specifier,
      (path) => run.hasFile(path),
      tsconfigs.forFile(fromPath),
      run.workspaces,
    );

  return new Map<GrammarId, SourceResolver>([
    ['typescript', js],
    ['tsx', js],
    ['javascript', js],
    ['python', (fromPath, specifier) => resolvePythonImport(fromPath, specifier, python)],
    [
      'go',
      (_fromPath, specifier) => resolveGoImport(specifier, run.goModules, run.goPackageDirectories),
    ],
    ['rust', createRustResolver(run)],
    [
      'java',
      (fromPath, specifier, raw) =>
        java.resolve(fromPath, specifier, raw?.javaKind ?? 'single-type'),
    ],
  ]);
}
