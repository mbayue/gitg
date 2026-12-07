import { Language, Parser, Query, type Tree } from 'web-tree-sitter';
import type { RawImport, SourceExtraction, SourceExtractor } from './imports';
import { LANGUAGES, type LanguageDefinition, type SourceResolver } from './languages';
import { finalizeManifests, MANIFEST_PARSERS } from './manifests';
import { complexityScore, countLines } from './metrics';
import { compareStrings, extensionOf } from './paths';
import { createJavaResolutionContext } from './resolve-java';
import { createPythonResolutionContext } from './resolve-python';
import { capSpecifier, DEFAULT_PARSED_BYTES_BUDGET, MAX_IMPORTS_PER_FILE, ParseRun } from './run';
import { createTsConfigIndex } from './tsconfig';
import type {
  Dependency,
  FileMetrics,
  ImportReference,
  Package,
  ParseDiagnostic,
  ParsedSnapshot,
  ParseFileInput,
  ParserEngine,
  ParserEngineInput,
  ParseSnapshotOptions,
} from './types';

let runtimeReady: Promise<void> | undefined;
let runtimeBytes: Uint8Array | undefined;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

/**
 * The tree-sitter runtime is initialized once per process. A later engine must
 * pass the same runtime bytes (by content, not by array identity); anything
 * else is rejected so two engines never share a runtime they disagree on.
 */
function initRuntime(runtimeWasm: Uint8Array): Promise<void> {
  if (runtimeReady === undefined) {
    const bytes = runtimeWasm.slice();
    runtimeBytes = bytes;
    runtimeReady = Parser.init({ wasmBinary: bytes }).catch((error: unknown) => {
      runtimeReady = undefined;
      runtimeBytes = undefined;
      throw error;
    });
    return runtimeReady;
  }
  if (runtimeBytes !== undefined && !sameBytes(runtimeBytes, runtimeWasm)) {
    return Promise.reject(
      new Error('Parser runtime was already initialized with different runtimeWasm bytes'),
    );
  }
  return runtimeReady;
}

/** A grammar loaded once per engine, with its compiled query. */
interface PreparedGrammar {
  readonly definition: LanguageDefinition;
  readonly language: Language;
  readonly query: Query;
}

/** A prepared grammar plus this run's resolver and extractor, keyed by extension. */
interface PreparedLanguage extends PreparedGrammar {
  readonly extractor: SourceExtractor;
  readonly resolver: SourceResolver;
}

export async function createParserEngine(input: ParserEngineInput): Promise<ParserEngine> {
  await initRuntime(input.runtimeWasm);

  const grammars = new Map<string, PreparedGrammar>();
  for (const definition of LANGUAGES) {
    const language = await Language.load(input.grammars[definition.grammar]);
    const prepared: PreparedGrammar = {
      definition,
      language,
      query: new Query(language, definition.query),
    };
    for (const extension of definition.extensions) grammars.set(extension, prepared);
  }

  const parser = new Parser();
  return {
    parseSnapshot: async (files, options) => parseFiles(files, options, parser, grammars),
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

interface PendingReference {
  readonly fromPath: string;
  readonly raw: RawImport;
  readonly resolver: SourceResolver;
}

function parseFiles(
  files: readonly ParseFileInput[],
  options: ParseSnapshotOptions | undefined,
  parser: Parser,
  grammars: ReadonlyMap<string, PreparedGrammar>,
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
  const paths = textFiles.map((entry) => entry.path);
  const tsconfigs = createTsConfigIndex(textFiles, run);
  const python = createPythonResolutionContext(paths, run);
  const java = createJavaResolutionContext(paths, run);
  const resolvers = new Map<string, PreparedLanguage>();
  for (const [extension, prepared] of grammars) {
    resolvers.set(extension, {
      ...prepared,
      extractor: prepared.definition.extractor,
      resolver: prepared.definition.createResolver({ run, python, java, tsconfigs }),
    });
  }
  const pending: PendingReference[] = [];
  const attempted = new Set<string>();

  for (const entry of textFiles) {
    if (run.stopIfCancelled()) break;
    const manifest = MANIFEST_PARSERS.find((candidate) => candidate.matches(entry.path));
    if (manifest === undefined) continue;
    manifest.parse(entry.path, entry.content, run);
  }
  finalizeManifests(run);

  for (const entry of textFiles) {
    if (run.stopIfCancelled()) break;
    const language = resolvers.get(extensionOf(entry.path));
    if (language === undefined) continue;

    const size = Buffer.byteLength(entry.content, 'utf8');
    if (run.bytesUsed + size > run.bytesBudget) {
      run.stop('parse_budget_exhausted');
      break;
    }
    run.bytesUsed += size;
    attempted.add(entry.path);

    const extraction = parseSource(
      parser,
      language.language,
      language.query,
      language.extractor,
      entry.content,
      run,
      entry.path,
    );
    if (extraction === undefined) continue;

    const rawImports = extraction.imports;
    if (rawImports.length > MAX_IMPORTS_PER_FILE) run.cap(entry.path, 'imports_capped');
    for (const raw of rawImports.slice(0, MAX_IMPORTS_PER_FILE)) {
      pending.push({ fromPath: entry.path, raw, resolver: language.resolver });
    }
    if (extraction.packageName !== undefined) {
      java.addPackageDeclaration(entry.path, extraction.packageName);
    }
    exportCounts.set(entry.path, extraction.exportCount);
  }

  reportLeftoverSourceFiles(run, textFiles, attempted, resolvers);

  const referencesByPath = new Map<string, ImportReference[]>();
  let unresolvedFrom = -1;
  for (let index = 0; index < pending.length; index += 1) {
    if (run.isCancelled()) {
      unresolvedFrom = index;
      run.stopIfCancelled();
      break;
    }
    const pendingReference = pending[index];
    if (pendingReference === undefined) break;
    const reference = toReference(
      pendingReference.fromPath,
      pendingReference.raw,
      run,
      pendingReference.resolver,
    );
    const references = referencesByPath.get(pendingReference.fromPath) ?? [];
    references.push(reference);
    referencesByPath.set(pendingReference.fromPath, references);
  }
  if (unresolvedFrom >= 0) reportUnresolvedPending(run, pending, unresolvedFrom);
  for (const [path, references] of referencesByPath) {
    const kept = run.addImports(path, references);
    const specifiers = new Set<string>();
    for (const reference of kept) specifiers.add(reference.specifier);
    specifierSets.set(path, specifiers);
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

function reportLeftoverSourceFiles(
  run: ParseRun,
  textFiles: readonly (ParseFileInput & { content: string })[],
  attempted: ReadonlySet<string>,
  languages: ReadonlyMap<string, PreparedLanguage>,
): void {
  const code = run.stopCode;
  if (code !== 'parse_budget_exhausted' && code !== 'deadline_exceeded') return;
  for (const entry of textFiles) {
    if (attempted.has(entry.path)) continue;
    if (!languages.has(extensionOf(entry.path))) continue;
    run.diagnose(entry.path, code);
  }
}

/**
 * The deadline or abort stopped resolution: every file that still had pending
 * references gets one diagnostic, so a stopped run never silently drops them.
 */
function reportUnresolvedPending(
  run: ParseRun,
  pending: readonly PendingReference[],
  from: number,
): void {
  const code = run.stopCode;
  if (code !== 'deadline_exceeded' && code !== 'aborted') return;
  const diagnosed = new Set<string>();
  for (let index = from; index < pending.length; index += 1) {
    const reference = pending[index];
    if (reference === undefined || diagnosed.has(reference.fromPath)) continue;
    diagnosed.add(reference.fromPath);
    run.diagnose(reference.fromPath, code);
  }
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
      const code = run.stopCode;
      if (code === 'parse_budget_exhausted' || code === 'deadline_exceeded') {
        run.diagnose(path, code);
      } else if (!run.isStopped) {
        run.diagnose(path, 'source_parse_failed');
      }
      return undefined;
    }
    if (tree.rootNode.hasError) run.diagnose(path, 'source_parse_partial');
    try {
      return extractor(tree, query);
    } catch {
      run.diagnose(path, 'source_parse_failed');
      return undefined;
    }
  } finally {
    tree?.delete();
  }
}

function toReference(
  fromPath: string,
  raw: RawImport,
  run: ParseRun,
  resolver: SourceResolver,
): ImportReference {
  const capped = capSpecifier(raw.specifier);
  if (capped.tooLong) run.cap(fromPath, 'specifier_too_long');
  const resolution =
    capped.tooLong || raw.dynamicExpression
      ? ({ kind: 'unresolved' } as const)
      : resolver(fromPath, capped.specifier, raw);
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
  const diagnostics = [...run.diagnostics].sort(compareDiagnostics);
  return {
    importReferences,
    packages,
    dependencies,
    fileMetrics: sortedMetrics,
    diagnostics,
    truncated: run.truncated,
  };
}

/** Run-level diagnostics (null path) first, then by path, then by code. */
function compareDiagnostics(a: ParseDiagnostic, b: ParseDiagnostic): number {
  if (a.path === null || b.path === null) {
    if (a.path === b.path) return compareStrings(a.code, b.code);
    return a.path === null ? -1 : 1;
  }
  return compareStrings(a.path, b.path) || compareStrings(a.code, b.code);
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
