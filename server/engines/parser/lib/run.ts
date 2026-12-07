import { directorySegments } from './paths';
import type { WorkspaceEntry } from './resolve-workspace';
import type {
  Dependency,
  DependencyKind,
  DependencyReference,
  DiagnosticCode,
  Ecosystem,
  ImportReference,
  Package,
  ParseDiagnostic,
} from './types';

export const DEFAULT_PARSED_BYTES_BUDGET = 150 * 1024 * 1024;
export const MAX_DIAGNOSTICS = 10_000;
export const MAX_IMPORTS_PER_FILE = 5_000;
export const MAX_IMPORT_REFERENCES_PER_RUN = 250_000;
export const MAX_DEPENDENCIES_PER_MANIFEST = 2_000;
export const MAX_SPECIFIER_LENGTH = 1_024;
export const MAX_NAME_LENGTH = 1_024;
export const MAX_WORKSPACE_GLOBS = 200;
export const MAX_WORKSPACE_GLOB_LENGTH = 256;
export const MAX_EXPORTS_KEYS = 1_000;

const MESSAGES: Record<DiagnosticCode, string> = {
  manifest_malformed: 'Manifest could not be parsed and was skipped.',
  config_malformed: 'TypeScript config could not be parsed; its settings were skipped.',
  source_parse_failed: 'Source file contains syntax the grammar could not read.',
  source_parse_partial:
    'Source file was only partially parsed; the imports that were found are recorded.',
  imports_capped: 'An import reference limit was exceeded; extra imports were dropped.',
  dependencies_capped: 'Manifest exceeded the dependency limit; extra dependencies were dropped.',
  parse_budget_exhausted:
    'Parsing stopped at the aggregate byte budget before this file; it only has a line count.',
  deadline_exceeded: 'Parsing stopped at the deadline before this file; it only has a line count.',
  name_too_long: 'A name exceeded the length limit and was cut off.',
  specifier_too_long: 'Import specifier exceeded the length limit and was cut off.',
  tsconfig_extends_unsupported:
    'Config extends a package or absolute path, which is not followed; its settings were skipped.',
  tsconfig_extends_cycle:
    'Config extends chain loops back on itself; the repeated link was skipped.',
  tsconfig_extends_too_deep:
    'Config extends chain is deeper than 10 levels; the deeper links were skipped.',
  tsconfig_extends_unresolved: 'Config extends a file that is not in the snapshot; it was skipped.',
  paths_capped: 'Config paths exceeded the key or target limit; extra entries were dropped.',
  exports_capped: 'Package exports exceeded the key limit; extra entries were dropped.',
  workspace_globs_capped:
    'Workspace manifest exceeded the glob limits; extra patterns were dropped.',
  source_roots_capped: 'Python source roots exceeded the limit; extra roots were ignored.',
  aborted: 'Parsing was aborted; partial results are returned.',
  diagnostics_capped: 'Too many diagnostics; further diagnostics were dropped.',
};

export interface RunOptions {
  readonly parsedBytesBudget: number;
  readonly deadline: number | undefined;
  readonly signal: AbortSignal | undefined;
}

/** Why a run stopped early: the byte budget, the deadline, or an abort signal. */
export type StopCode = 'aborted' | 'parse_budget_exhausted' | 'deadline_exceeded';

/** A Go module declared by a `go.mod`, used to resolve module-path imports. */
export interface GoModuleInfo {
  readonly modulePath: string;
  readonly directory: string;
  readonly manifestPath: string;
}

/** A directory declared by a `go.work` `use` directive. */
export interface GoWorkspaceMember {
  readonly directory: string;
  readonly workPath: string;
}

/** A `go.work` `replace` directive, applied to every member module it overrides. */
export interface GoWorkspaceReplace {
  readonly workPath: string;
  readonly from: string;
  readonly fromVersion?: string;
  readonly to: string;
  readonly toVersion?: string;
}

/** A `path` dependency declared by a `Cargo.toml`, kept to index aliases and membership. */
export interface CargoPathDependency {
  /** The dependency table key, which is the name Rust code uses. */
  readonly alias: string;
  /** The `package` rename, when the real package has a different name. */
  readonly packageName?: string;
  /** The `path` value; absent when the dependency is renamed but not a path dependency. */
  readonly path?: string;
}

/** A parsed `Cargo.toml`, kept so `[workspace]` membership can be finalized after all manifests. */
export interface CargoManifestInfo {
  readonly directory: string;
  readonly manifestPath: string;
  readonly packageName?: string;
  /** The `[workspace]` table is present and well-formed enough to declare members. */
  readonly hasWorkspaceTable: boolean;
  /** The `[package]` table is present: this manifest is itself a crate. */
  readonly hasPackageTable: boolean;
  /** `[workspace]` `members` globs, already sanitized and capped. */
  readonly members: readonly string[];
  /** `[workspace]` `exclude` globs, already sanitized and capped. */
  readonly exclude: readonly string[];
  /** Declared `path`/renamed dependencies, already capped. */
  readonly pathDependencies: readonly CargoPathDependency[];
}

/** A Python manifest at the repository root; the root `Package` is finalized after all manifests. */
export interface PythonRootManifest {
  readonly path: string;
  readonly kind: 'pyproject' | 'requirements';
  readonly name?: string;
}

/** A Maven `<module>` entry; its `Package` is finalized once every pom is known. */
export interface MavenModuleInfo {
  readonly rootPath: string;
  readonly manifestPath: string;
  readonly declaredBy: string;
}

/** A parsed `pom.xml`, kept for the artifactId that names its module `Package`. */
export interface MavenManifestInfo {
  readonly manifestPath: string;
  readonly artifactId?: string;
}

/** The entry fields a workspace package exposes to bare imports. */
export interface NpmPackageEntry {
  readonly exports?: unknown;
  readonly module?: unknown;
  readonly main?: unknown;
  readonly types?: unknown;
}

export interface NpmDependencyInput {
  readonly name: string;
  readonly versionSpec?: string;
  readonly kind: DependencyKind;
}

/** A parsed `package.json`; membership and ownership are decided once every manifest is known. */
export interface NpmManifest {
  readonly path: string;
  readonly directory: string;
  readonly name?: string;
  /** The `packageManager` name when it is one gitg understands. */
  readonly manager?: string;
  readonly entry: NpmPackageEntry;
  readonly dependencies: readonly NpmDependencyInput[];
  /** Present when the manifest declares `workspaces`; patterns are capped at parse time. */
  readonly workspacePatterns?: readonly string[];
}

/** A parsed `pnpm-workspace.yaml`, relative to its own directory. */
export interface PnpmWorkspaceManifest {
  readonly path: string;
  readonly directory: string;
  readonly patterns: readonly string[];
}

export interface DependencyInput {
  readonly ecosystem: Ecosystem;
  readonly name: string;
  readonly versionSpec?: string;
  readonly kind: DependencyKind;
  readonly manifestPath: string;
  readonly packageRootPath: string;
  readonly indirect?: boolean;
  readonly replacedBy?: string;
  readonly reference?: DependencyReference;
  readonly scope?: string;
}

export function capSpecifier(specifier: string): {
  readonly specifier: string;
  readonly tooLong: boolean;
} {
  if (specifier.length <= MAX_SPECIFIER_LENGTH) return { specifier, tooLong: false };
  return { specifier: specifier.slice(0, MAX_SPECIFIER_LENGTH), tooLong: true };
}

export class ParseRun {
  readonly importReferences: ImportReference[] = [];
  readonly packages: Package[] = [];
  readonly dependencies: Dependency[] = [];
  readonly diagnostics: ParseDiagnostic[] = [];
  readonly goModules: GoModuleInfo[] = [];
  readonly goWorkspaceMembers: GoWorkspaceMember[] = [];
  readonly goWorkspaceReplaces: GoWorkspaceReplace[] = [];
  readonly cargoManifests: CargoManifestInfo[] = [];
  /** Cargo crate name to package root path, filled by `finalizeManifests`. */
  readonly cargoWorkspaceCrates = new Map<string, string>();
  /** Cargo dependency aliases declared by each manifest directory, for its own crate only. */
  readonly cargoAliases = new Map<string, ReadonlyMap<string, string>>();
  /** Root Python manifests; nested manifests never become `Package`s. */
  readonly pythonRootManifests: PythonRootManifest[] = [];
  /** Maven `<module>` entries, finalized after every pom is parsed. */
  readonly mavenModules: MavenModuleInfo[] = [];
  readonly mavenManifests: MavenManifestInfo[] = [];
  /** Every valid `package.json`, including nested ones that no workspace declares. */
  readonly npmManifests: NpmManifest[] = [];
  readonly pnpmWorkspaces: PnpmWorkspaceManifest[] = [];
  /** Directories that hold at least one `.go` file, so Go imports only link to real packages. */
  readonly goPackageDirectories: ReadonlySet<string>;
  /** Directories that hold a `Cargo.toml`, so workspace globs only match real manifests. */
  readonly cargoManifestDirectories: ReadonlySet<string>;
  /** npm workspace `Package`s by package name, for bare-import resolution. */
  readonly workspaces = new Map<string, WorkspaceEntry>();
  truncated = false;
  bytesUsed = 0;

  readonly #options: RunOptions;
  readonly #paths: ReadonlySet<string>;
  readonly #dependencyCounts = new Map<string, number>();
  readonly #cappedOnce = new Set<string>();
  readonly #mavenModulePaths = new Set<string>();
  readonly #mavenManifestPaths = new Set<string>();
  readonly #goWorkspaceMemberDirectories = new Set<string>();
  #stopped = false;
  #stopCode: StopCode | undefined;
  #diagnosticsCapped = false;

  constructor(options: RunOptions, paths: ReadonlySet<string>) {
    this.#options = options;
    this.#paths = paths;

    const goPackageDirectories = new Set<string>();
    const cargoManifestDirectories = new Set<string>();
    for (const path of paths) {
      if (path.endsWith('.go')) goPackageDirectories.add(directorySegments(path).join('/'));
      if (path === 'Cargo.toml' || path.endsWith('/Cargo.toml')) {
        cargoManifestDirectories.add(directorySegments(path).join('/'));
      }
    }
    this.goPackageDirectories = goPackageDirectories;
    this.cargoManifestDirectories = cargoManifestDirectories;
  }

  get bytesBudget(): number {
    return this.#options.parsedBytesBudget;
  }

  get isStopped(): boolean {
    return this.#stopped;
  }

  /** Why the run stopped, when it stopped early. */
  get stopCode(): StopCode | undefined {
    return this.#stopCode;
  }

  hasFile(path: string): boolean {
    return this.#paths.has(path);
  }

  isCancelled(): boolean {
    return this.cancellationCode() !== undefined;
  }

  /** Checks cancellation; returns true when the run must not continue. */
  stopIfCancelled(): boolean {
    if (!this.#stopped) {
      const code = this.cancellationCode();
      if (code !== undefined) this.stop(code);
    }
    return this.#stopped;
  }

  stop(code: StopCode): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#stopCode = code;
    this.truncated = true;
    if (code === 'aborted') this.diagnose(null, 'aborted');
  }

  /** A cap was hit: the run is truncated and the diagnostic is reported once. */
  cap(path: string | null, code: DiagnosticCode): void {
    this.truncated = true;
    const key = `${path === null ? '' : path}\u0000${code}`;
    if (this.#cappedOnce.has(key)) return;
    this.#cappedOnce.add(key);
    this.diagnose(path, code);
  }

  /** Cuts an attacker-chosen name to the limit, reporting once per manifest. */
  capName(manifestPath: string, name: string): string {
    if (name.length <= MAX_NAME_LENGTH) return name;
    this.cap(manifestPath, 'name_too_long');
    return name.slice(0, MAX_NAME_LENGTH);
  }

  diagnose(path: string | null, code: DiagnosticCode): void {
    if (this.diagnostics.length < MAX_DIAGNOSTICS) {
      this.diagnostics.push({ path, code, message: MESSAGES[code] });
      return;
    }
    if (this.#diagnosticsCapped) return;
    this.#diagnosticsCapped = true;
    this.truncated = true;
    this.diagnostics.push({
      path: null,
      code: 'diagnostics_capped',
      message: MESSAGES.diagnostics_capped,
    });
  }

  /** One Package per directory and ecosystem. */
  addPackage(pkg: Package): void {
    const exists = this.packages.some(
      (existing) => existing.rootPath === pkg.rootPath && existing.ecosystem === pkg.ecosystem,
    );
    if (exists) return;
    this.packages.push(
      pkg.name === undefined ? pkg : { ...pkg, name: this.capName(pkg.manifestPath, pkg.name) },
    );
  }

  addDependency(dependency: DependencyInput): void {
    const count = this.#dependencyCounts.get(dependency.manifestPath) ?? 0;
    if (count >= MAX_DEPENDENCIES_PER_MANIFEST) {
      this.cap(dependency.manifestPath, 'dependencies_capped');
      return;
    }
    this.#dependencyCounts.set(dependency.manifestPath, count + 1);
    this.dependencies.push({
      ...dependency,
      name: this.capName(dependency.manifestPath, dependency.name),
    });
  }

  addGoModule(info: GoModuleInfo): void {
    if (this.goModules.some((existing) => existing.directory === info.directory)) return;
    this.goModules.push(info);
  }

  addGoWorkspaceMember(member: GoWorkspaceMember): void {
    if (this.#goWorkspaceMemberDirectories.has(member.directory)) return;
    this.#goWorkspaceMemberDirectories.add(member.directory);
    this.goWorkspaceMembers.push(member);
  }

  addGoWorkspaceReplace(replacement: GoWorkspaceReplace): void {
    this.goWorkspaceReplaces.push(replacement);
  }

  addCargoManifest(info: CargoManifestInfo): void {
    if (this.cargoManifests.some((existing) => existing.manifestPath === info.manifestPath)) return;
    this.cargoManifests.push(info);
  }

  /** Marks a manifest-level workspace glob cap hit: truncated plus a diagnostic. */
  capWorkspaceGlobs(manifestPath: string): void {
    this.cap(manifestPath, 'workspace_globs_capped');
  }

  addPythonRootManifest(manifest: PythonRootManifest): void {
    this.pythonRootManifests.push(manifest);
  }

  addMavenModule(module: MavenModuleInfo): void {
    if (this.#mavenModulePaths.has(module.manifestPath)) return;
    this.#mavenModulePaths.add(module.manifestPath);
    this.mavenModules.push(module);
  }

  addMavenManifest(manifest: MavenManifestInfo): void {
    if (this.#mavenManifestPaths.has(manifest.manifestPath)) return;
    this.#mavenManifestPaths.add(manifest.manifestPath);
    this.mavenManifests.push(manifest);
  }

  addNpmManifest(manifest: NpmManifest): void {
    this.npmManifests.push(manifest);
  }

  addPnpmWorkspace(workspace: PnpmWorkspaceManifest): void {
    this.pnpmWorkspaces.push(workspace);
  }

  addWorkspace(manifestPath: string, name: string, entry: WorkspaceEntry): void {
    // An overlong name is still reported and its Package keeps the cut-off name,
    // but it never enters the lookup, so the truncation cannot alias a real name.
    if (name.length > MAX_NAME_LENGTH) {
      this.cap(manifestPath, 'name_too_long');
      return;
    }
    if (!this.workspaces.has(name)) this.workspaces.set(name, entry);
  }

  addImports(path: string, references: readonly ImportReference[]): readonly ImportReference[] {
    if (references.length > MAX_IMPORTS_PER_FILE) this.cap(path, 'imports_capped');
    const kept = references.slice(0, MAX_IMPORTS_PER_FILE);
    const room = MAX_IMPORT_REFERENCES_PER_RUN - this.importReferences.length;
    if (room <= 0) {
      this.cap(null, 'imports_capped');
      return [];
    }
    if (kept.length > room) {
      this.cap(null, 'imports_capped');
      const fit = kept.slice(0, room);
      this.importReferences.push(...fit);
      return fit;
    }
    this.importReferences.push(...kept);
    return kept;
  }

  private cancellationCode(): 'aborted' | 'deadline_exceeded' | undefined {
    if (this.#options.signal?.aborted) return 'aborted';
    const deadline = this.#options.deadline;
    if (deadline !== undefined && Date.now() > deadline) return 'deadline_exceeded';
    return undefined;
  }
}
