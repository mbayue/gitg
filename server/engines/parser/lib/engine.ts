import { Language, Parser, Query, type Tree } from 'web-tree-sitter';
import {
  GRAMMAR_IDS,
  GRAMMAR_QUERIES,
  type GrammarId,
  SOURCE_EXTRACTORS,
  type SourceExtraction,
  type SourceExtractor,
  sourceLanguageFor,
} from './languages';
import { finalizeManifests, MANIFEST_PARSERS } from './manifests';
import { complexityScore, countLines } from './metrics';
import { compareStrings, extensionOf } from './paths';
import { resolveGoImport } from './resolve-go';
import { resolveJsImport } from './resolve-js';
import { capSpecifier, DEFAULT_PARSED_BYTES_BUDGET, ParseRun } from './run';
import { createTsConfigIndex } from './tsconfig';
import type {
  Dependency,
  FileMetrics,
  ImportReference,
  ImportResolution,
  Package,
  ParsedSnapshot,
  ParseFileInput,
  ParserEngine,
  ParserEngineInput,
  ParseSnapshotOptions,
} from './types';

let runtimeReady: Promise<void> | undefined;

function initRuntime(runtimeWasm: Uint8Array): Promise<void> {
  runtimeReady ??= Parser.init({ wasmBinary: runtimeWasm }).catch((error: unknown) => {
    runtimeReady = undefined;
    throw error;
  });
  return runtimeReady;
}

export async function createParserEngine(input: ParserEngineInput): Promise<ParserEngine> {
  await initRuntime(input.runtimeWasm);

  const languages = new Map<GrammarId, Language>();
  for (const grammar of GRAMMAR_IDS) {
    languages.set(grammar, await Language.load(input.grammars[grammar]));
  }

  const queries = new Map<GrammarId, Query>();
  for (const [grammar, source] of GRAMMAR_QUERIES) {
    const language = languages.get(grammar);
    if (language !== undefined) queries.set(grammar, new Query(language, source));
  }

  const parser = new Parser();
  return {
    parseSnapshot: async (files, options) => parseFiles(files, options, parser, languages, queries),
  };
}

function validateOptions(options: ParseSnapshotOptions | undefined): void {
  if (options?.parsedBytesBudget !== undefined) {
    const budget = options.parsedBytesBudget;
    if (!Number.isFinite(budget) || budget < 0) {
      throw new TypeError('parsedBytesBudget must be a finite, non-negative number');
    }
  }
  if (options?.deadline !== undefined && !Number.isFinite(options.deadline)) {
    throw new TypeError('deadline must be a finite epoch-millisecond number');
  }
}

function parseFiles(
  files: readonly ParseFileInput[],
  options: ParseSnapshotOptions | undefined,
  parser: Parser,
  languages: ReadonlyMap<GrammarId, Language>,
  queries: ReadonlyMap<GrammarId, Query>,
): ParsedSnapshot {
  validateOptions(options);

  const ordered = [...files].sort((a, b) => compareStrings(a.path, b.path));
  const textFiles = ordered.filter((entry): entry is ParseFileInput & { content: string } => {
    return entry.content !== null;
  });
  const run = new ParseRun(
    {
      parsedBytesBudget: options?.parsedBytesBudget ?? DEFAULT_PARSED_BYTES_BUDGET,
      deadline: options?.deadline,
      signal: options?.signal,
    },
    new Set(textFiles.map((entry) => entry.path)),
  );
  const fileMetrics: FileMetrics[] = [];
  const specifierSets = new Map<string, Set<string>>();
  const exportCounts = new Map<string, number>();
  const tsconfigs = createTsConfigIndex(textFiles, run);

  for (const entry of textFiles) {
    if (run.isStopped) break;
    run.stopIfCancelled();
    if (run.isStopped) break;
    const manifest = MANIFEST_PARSERS.find((candidate) => candidate.matches(entry.path));
    if (manifest === undefined) continue;
    manifest.parse(entry.path, entry.content, run);
  }
  finalizeManifests(run);

  for (const entry of textFiles) {
    if (run.isStopped) break;
    run.stopIfCancelled();
    if (run.isStopped) break;
    const language = sourceLanguageFor(extensionOf(entry.path));
    if (language === undefined) continue;
    const query = queries.get(language.grammar);
    const grammar = languages.get(language.grammar);
    const extractor = SOURCE_EXTRACTORS.get(language.grammar);
    if (query === undefined || grammar === undefined || extractor === undefined) continue;

    const size = Buffer.byteLength(entry.content, 'utf8');
    if (run.bytesUsed + size > run.bytesBudget) {
      run.stop('parse_budget_exhausted');
      break;
    }
    run.bytesUsed += size;

    const extraction = parseSource(
      parser,
      grammar,
      query,
      extractor,
      entry.content,
      run,
      entry.path,
    );
    if (extraction === undefined) continue;

    const project = tsconfigs.forFile(entry.path);
    const resolver: (specifier: string) => ImportResolution =
      language.grammar === 'go'
        ? (specifier) => resolveGoImport(specifier, run.goModules, run.goPackageDirectories)
        : (specifier) =>
            resolveJsImport(entry.path, specifier, (path) => run.hasFile(path), project);
    const references = extraction.imports.map((raw) => toReference(entry.path, raw, run, resolver));
    run.addImports(entry.path, references);
    exportCounts.set(entry.path, extraction.exportCount);
    const specifiers = specifierSets.get(entry.path) ?? new Set<string>();
    for (const reference of references) specifiers.add(reference.specifier);
    specifierSets.set(entry.path, specifiers);
  }

  for (const entry of textFiles) {
    const loc = countLines(entry.content);
    const importCount = specifierSets.get(entry.path)?.size ?? 0;
    const exportCount = exportCounts.get(entry.path) ?? 0;
    fileMetrics.push({
      path: entry.path,
      loc,
      importCount,
      exportCount,
      complexityScore: complexityScore(loc, importCount, exportCount),
    });
  }

  return finalize(run, fileMetrics);
}

function parseSource(
  parser: Parser,
  grammar: Language,
  query: Query,
  extractor: SourceExtractor,
  content: string,
  run: ParseRun,
  path: string,
): SourceExtraction | undefined {
  parser.setLanguage(grammar);
  let tree: Tree | null = null;
  try {
    tree = parser.parse(content, null, { progressCallback: () => run.isCancelled() });
    if (tree === null) {
      parser.reset();
      run.stopIfCancelled();
      if (!run.isStopped) run.diagnose(path, 'source_parse_failed');
      return undefined;
    }
    if (tree.rootNode.hasError) run.diagnose(path, 'source_parse_failed');
    return extractor(tree, query);
  } finally {
    tree?.delete();
  }
}

function toReference(
  fromPath: string,
  raw: {
    readonly specifier: string;
    readonly line: number;
    readonly typeOnly: boolean;
    readonly dynamicExpression: boolean;
  },
  run: ParseRun,
  resolver: (specifier: string) => ImportResolution,
): ImportReference {
  const capped = capSpecifier(raw.specifier);
  if (capped.tooLong) run.diagnose(fromPath, 'specifier_too_long');
  const resolution = raw.dynamicExpression
    ? ({ kind: 'unresolved' } as const)
    : resolver(capped.specifier);
  return {
    fromPath,
    specifier: capped.specifier,
    line: raw.line,
    typeOnly: raw.typeOnly,
    resolution,
  };
}

function finalize(run: ParseRun, fileMetrics: readonly FileMetrics[]): ParsedSnapshot {
  const importReferences = [...run.importReferences].sort(compareReferences);
  const packages = [...run.packages].sort(comparePackages);
  const dependencies = [...run.dependencies].sort(compareDependencies);
  const sortedMetrics = [...fileMetrics].sort((a, b) => compareStrings(a.path, b.path));
  return {
    importReferences,
    packages,
    dependencies,
    fileMetrics: sortedMetrics,
    diagnostics: run.diagnostics,
    truncated: run.truncated,
  };
}

function compareReferences(a: ImportReference, b: ImportReference): number {
  return (
    compareStrings(a.fromPath, b.fromPath) ||
    a.line - b.line ||
    compareStrings(a.specifier, b.specifier) ||
    Number(a.typeOnly) - Number(b.typeOnly)
  );
}

function comparePackages(a: Package, b: Package): number {
  return compareStrings(a.rootPath, b.rootPath) || compareStrings(a.manifestPath, b.manifestPath);
}

function compareDependencies(a: Dependency, b: Dependency): number {
  return (
    compareStrings(a.manifestPath, b.manifestPath) ||
    compareStrings(a.name, b.name) ||
    compareStrings(a.kind, b.kind) ||
    compareStrings(a.versionSpec ?? '', b.versionSpec ?? '')
  );
}
