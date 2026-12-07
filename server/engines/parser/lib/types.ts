export interface ParseFileInput {
  readonly path: string;
  readonly content: string | null;
}

export interface GrammarBytes {
  readonly typescript: Uint8Array;
  readonly tsx: Uint8Array;
  readonly javascript: Uint8Array;
  readonly python: Uint8Array;
  readonly go: Uint8Array;
  readonly rust: Uint8Array;
  readonly java: Uint8Array;
}

export interface ParserEngineInput {
  readonly runtimeWasm: Uint8Array;
  readonly grammars: GrammarBytes;
}

export interface ParseSnapshotOptions {
  /** Maximum UTF-8 bytes of source to parse before the remaining files are left unparsed. */
  readonly parsedBytesBudget?: number;
  /** Epoch milliseconds (as from `Date.now()`) after which no further parsing starts. */
  readonly deadline?: number;
  readonly signal?: AbortSignal;
}

export interface ParserEngine {
  parseSnapshot(
    files: readonly ParseFileInput[],
    options?: ParseSnapshotOptions,
  ): Promise<ParsedSnapshot>;
}

export type ImportResolution =
  | { readonly kind: 'file'; readonly targetPath: string }
  | { readonly kind: 'directory'; readonly targetPath: string }
  | { readonly kind: 'workspace'; readonly packageRootPath: string; readonly targetPath?: string }
  | { readonly kind: 'external'; readonly packageName: string }
  | { readonly kind: 'unresolved' };

export interface ImportReference {
  readonly fromPath: string;
  readonly specifier: string;
  readonly line: number;
  readonly typeOnly: boolean;
  readonly resolution: ImportResolution;
}

export type Ecosystem = 'npm' | 'cargo' | 'go' | 'pip' | 'maven' | 'docker';

export interface Package {
  readonly ecosystem: Ecosystem;
  readonly manager: string;
  readonly name?: string;
  readonly rootPath: string;
  readonly manifestPath: string;
}

export type DependencyKind = 'prod' | 'dev' | 'peer' | 'optional' | 'build';

/** A requirements.txt line that is recorded but not followed. */
export type DependencyReference = 'requirements' | 'editable' | 'option';

export interface Dependency {
  readonly ecosystem: Ecosystem;
  readonly name: string;
  readonly versionSpec?: string;
  readonly kind: DependencyKind;
  readonly manifestPath: string;
  readonly packageRootPath: string;
  /** Go: a `// indirect` require. */
  readonly indirect?: boolean;
  /** Go: the replacement expression from a `replace` directive, as `path[ version]`. */
  readonly replacedBy?: string;
  /** requirements.txt: the line is a reference to another file, an editable install, or an option. */
  readonly reference?: DependencyReference;
  /** Maven: the dependency's declared scope, when it has one. */
  readonly scope?: string;
}

export interface FileMetrics {
  readonly path: string;
  readonly loc: number;
  readonly importCount: number;
  readonly exportCount: number;
  readonly complexityScore: number;
}

export type DiagnosticCode =
  | 'manifest_malformed'
  | 'config_malformed'
  | 'source_parse_failed'
  | 'source_parse_partial'
  | 'imports_capped'
  | 'dependencies_capped'
  | 'parse_budget_exhausted'
  | 'deadline_exceeded'
  | 'name_too_long'
  | 'specifier_too_long'
  | 'tsconfig_extends_unsupported'
  | 'tsconfig_extends_cycle'
  | 'tsconfig_extends_too_deep'
  | 'tsconfig_extends_unresolved'
  | 'paths_capped'
  | 'exports_capped'
  | 'workspace_globs_capped'
  | 'source_roots_capped'
  | 'aborted'
  | 'diagnostics_capped';

export interface ParseDiagnostic {
  /** The file the diagnostic is about, or `null` for a run-level diagnostic. */
  readonly path: string | null;
  readonly code: DiagnosticCode;
  readonly message: string;
}

export interface ParsedSnapshot {
  readonly importReferences: readonly ImportReference[];
  readonly packages: readonly Package[];
  readonly dependencies: readonly Dependency[];
  readonly fileMetrics: readonly FileMetrics[];
  readonly diagnostics: readonly ParseDiagnostic[];
  readonly truncated: boolean;
}
