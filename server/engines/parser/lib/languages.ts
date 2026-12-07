import { extractGoImports } from './extract-go';
import { extractJava } from './extract-java';
import { extractJsLike } from './extract-js';
import { extractPython } from './extract-python';
import { extractRustImports } from './extract-rust';
import type { RawImport, SourceExtractor } from './imports';
import { GO_QUERY, JAVA_QUERY, JS_QUERY, PYTHON_QUERY, RUST_QUERY, TS_QUERY } from './queries';
import { resolveGoImport } from './resolve-go';
import type { JavaResolutionContext } from './resolve-java';
import { resolveJsImport } from './resolve-js';
import { type PythonResolutionContext, resolvePythonImport } from './resolve-python';
import { createRustResolver } from './resolve-rust';
import type { ParseRun } from './run';
import type { TsConfigIndex } from './tsconfig';
import type { GrammarBytes, ImportResolution } from './types';

export type GrammarId = keyof GrammarBytes;

export type SourceResolver = (
  fromPath: string,
  specifier: string,
  raw?: RawImport,
) => ImportResolution;

/** Everything a per-language resolver factory may need, built once per run. */
export interface LanguageResolverContext {
  readonly run: ParseRun;
  readonly python: PythonResolutionContext;
  readonly java: JavaResolutionContext;
  readonly tsconfigs: TsConfigIndex;
}

/** One entry per grammar: everything needed to load, extract, and resolve it. */
export interface LanguageDefinition {
  readonly grammar: GrammarId;
  readonly extensions: readonly string[];
  readonly query: string;
  readonly extractor: SourceExtractor;
  readonly createResolver: (context: LanguageResolverContext) => SourceResolver;
}

const jsResolver = (context: LanguageResolverContext): SourceResolver => {
  return (fromPath, specifier) =>
    resolveJsImport(
      fromPath,
      specifier,
      (path) => context.run.hasFile(path),
      context.tsconfigs.forFile(fromPath),
      context.run.workspaces,
    );
};

const pythonResolver =
  (context: LanguageResolverContext): SourceResolver =>
  (fromPath, specifier, raw) =>
    resolvePythonImport(fromPath, specifier, context.python, raw?.pythonImplicitModule === true);

const goResolver =
  (context: LanguageResolverContext): SourceResolver =>
  (_fromPath, specifier) =>
    resolveGoImport(specifier, context.run.goModules, context.run.goPackageDirectories);

const rustResolver = (context: LanguageResolverContext): SourceResolver =>
  createRustResolver(context.run);

const javaResolver =
  (context: LanguageResolverContext): SourceResolver =>
  (fromPath, specifier, raw) =>
    context.java.resolve(fromPath, specifier, raw?.javaKind ?? 'single-type');

export const LANGUAGES: readonly LanguageDefinition[] = [
  {
    grammar: 'typescript',
    extensions: ['.ts', '.mts', '.cts'],
    query: TS_QUERY,
    extractor: extractJsLike,
    createResolver: jsResolver,
  },
  {
    grammar: 'tsx',
    extensions: ['.tsx'],
    query: TS_QUERY,
    extractor: extractJsLike,
    createResolver: jsResolver,
  },
  {
    grammar: 'javascript',
    extensions: ['.js', '.jsx', '.mjs', '.cjs'],
    query: JS_QUERY,
    extractor: extractJsLike,
    createResolver: jsResolver,
  },
  {
    grammar: 'python',
    extensions: ['.py'],
    query: PYTHON_QUERY,
    extractor: extractPython,
    createResolver: pythonResolver,
  },
  {
    grammar: 'go',
    extensions: ['.go'],
    query: GO_QUERY,
    extractor: extractGoImports,
    createResolver: goResolver,
  },
  {
    grammar: 'rust',
    extensions: ['.rs'],
    query: RUST_QUERY,
    extractor: extractRustImports,
    createResolver: rustResolver,
  },
  {
    grammar: 'java',
    extensions: ['.java'],
    query: JAVA_QUERY,
    extractor: extractJava,
    createResolver: javaResolver,
  },
];
