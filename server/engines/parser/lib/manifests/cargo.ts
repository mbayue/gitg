import { baseName, directorySegments } from '../paths';
import {
  type CargoManifestInfo,
  MAX_WORKSPACE_GLOB_LENGTH,
  MAX_WORKSPACE_GLOBS,
  type ParseRun,
} from '../run';
import type { DependencyKind } from '../types';

/** Cargo dependency tables and the `DependencyKind` each one declares. */
const DEPENDENCY_TABLE_KINDS: ReadonlyMap<string, DependencyKind> = new Map<string, DependencyKind>(
  [
    ['dependencies', 'prod'],
    ['dev-dependencies', 'dev'],
    ['build-dependencies', 'build'],
  ],
);

interface WorkspaceGlobs {
  readonly members: readonly string[];
  readonly exclude: readonly string[];
  readonly malformed: boolean;
}

export function isCargoTomlPath(path: string): boolean {
  return baseName(path) === 'Cargo.toml';
}

/**
 * `Cargo.toml` via `Bun.TOML`: dependency tables (including `target.*`) become
 * `Dependency`s; `[workspace]` globs are collected for `finalizeCargoManifests`.
 * Repository content never throws: malformed TOML becomes a diagnostic.
 */
export function parseCargoToml(path: string, content: string, run: ParseRun): void {
  const directory = directorySegments(path).join('/');

  let doc: unknown;
  try {
    doc = Bun.TOML.parse(content);
  } catch {
    run.diagnose(path, 'manifest_malformed');
    return;
  }
  if (!isTable(doc)) {
    run.diagnose(path, 'manifest_malformed');
    return;
  }

  let malformed = false;
  for (const [table, kind] of DEPENDENCY_TABLE_KINDS) {
    if (!recordDependencyTable(doc, table, kind, path, directory, run)) malformed = true;
  }
  if (!recordTargetDependencies(doc, path, directory, run)) malformed = true;

  let packageName: string | undefined;
  if (Object.hasOwn(doc, 'package')) {
    const pkg = doc.package;
    if (isTable(pkg) && typeof pkg.name === 'string') packageName = pkg.name;
    else malformed = true;
  }

  const workspace = readWorkspaceGlobs(doc, path, run);
  if (workspace.malformed) malformed = true;
  if (malformed) run.diagnose(path, 'manifest_malformed');

  run.addCargoManifest({
    directory,
    manifestPath: path,
    ...(packageName === undefined ? {} : { packageName }),
    members: workspace.members,
    exclude: workspace.exclude,
  });
}

/** Adds the Cargo `Package`s that are only known once every manifest has been parsed. */
export function finalizeCargoManifests(run: ParseRun): void {
  const byDirectory = new Map<string, CargoManifestInfo>();
  for (const info of run.cargoManifests) byDirectory.set(info.directory, info);

  const root = byDirectory.get('');
  if (root !== undefined) {
    run.addPackage({
      ecosystem: 'cargo',
      manager: 'cargo',
      ...(root.packageName === undefined ? {} : { name: root.packageName }),
      rootPath: '',
      manifestPath: root.manifestPath,
    });
  }

  for (const info of run.cargoManifests) {
    if (info.members.length === 0) continue;
    for (const memberDirectory of matchMemberDirectories(info, run.cargoManifestDirectories, run)) {
      if (memberDirectory === info.directory) continue;
      const member = byDirectory.get(memberDirectory);
      run.addPackage({
        ecosystem: 'cargo',
        manager: 'cargo',
        ...(member?.packageName === undefined ? {} : { name: member.packageName }),
        rootPath: memberDirectory,
        manifestPath: member?.manifestPath ?? info.manifestPath,
      });
    }
  }

  for (const pkg of run.packages) {
    if (pkg.ecosystem !== 'cargo' || pkg.name === undefined) continue;
    // Cargo package names may use dashes; in Rust code the crate is the name with
    // dashes replaced by underscores (`gitg-util` is used as `gitg_util`).
    run.cargoWorkspaceCrates.set(pkg.name.replaceAll('-', '_'), pkg.rootPath);
  }
}

function recordDependencyTable(
  container: Record<string, unknown>,
  table: string,
  kind: DependencyKind,
  manifestPath: string,
  packageRootPath: string,
  run: ParseRun,
): boolean {
  if (!Object.hasOwn(container, table)) return true;
  const entries = container[table];
  if (!isTable(entries)) return false;

  let wellFormed = true;
  for (const [name, value] of Object.entries(entries)) {
    const versionSpec = dependencyVersion(value);
    if (versionSpec === null) {
      wellFormed = false;
      continue;
    }
    run.addDependency({
      ecosystem: 'cargo',
      name,
      ...(versionSpec === undefined ? {} : { versionSpec }),
      kind,
      manifestPath,
      packageRootPath,
    });
  }
  return wellFormed;
}

/**
 * A string value is the version spec; a table uses its `version` when present
 * (path, git, and `workspace = true` dependencies carry none). `null` means the
 * value is not a dependency the engine can record.
 */
function dependencyVersion(value: unknown): string | undefined | null {
  if (typeof value === 'string') return value;
  if (!isTable(value)) return null;
  if (!Object.hasOwn(value, 'version')) return undefined;
  return typeof value.version === 'string' ? value.version : null;
}

function recordTargetDependencies(
  doc: Record<string, unknown>,
  manifestPath: string,
  packageRootPath: string,
  run: ParseRun,
): boolean {
  if (!Object.hasOwn(doc, 'target')) return true;
  const targets = doc.target;
  if (!isTable(targets)) return false;

  let wellFormed = true;
  for (const value of Object.values(targets)) {
    if (!isTable(value)) {
      wellFormed = false;
      continue;
    }
    for (const [table, kind] of DEPENDENCY_TABLE_KINDS) {
      if (!recordDependencyTable(value, table, kind, manifestPath, packageRootPath, run)) {
        wellFormed = false;
      }
    }
  }
  return wellFormed;
}

function readWorkspaceGlobs(
  doc: Record<string, unknown>,
  manifestPath: string,
  run: ParseRun,
): WorkspaceGlobs {
  if (!Object.hasOwn(doc, 'workspace')) return { members: [], exclude: [], malformed: false };
  const workspace = doc.workspace;
  if (!isTable(workspace)) return { members: [], exclude: [], malformed: true };

  const members = collectPatterns(workspace.members, manifestPath, run);
  const exclude = collectPatterns(
    Object.hasOwn(workspace, 'exclude') ? workspace.exclude : undefined,
    manifestPath,
    run,
  );

  const combined = [...members.patterns, ...exclude.patterns];
  if (combined.length > MAX_WORKSPACE_GLOBS) {
    run.capWorkspaceGlobs(manifestPath);
    const kept = combined.slice(0, MAX_WORKSPACE_GLOBS);
    return {
      members: kept.slice(0, members.patterns.length),
      exclude: kept.slice(members.patterns.length),
      malformed: members.malformed || exclude.malformed,
    };
  }

  return {
    members: members.patterns,
    exclude: exclude.patterns,
    malformed: members.malformed || exclude.malformed,
  };
}

function collectPatterns(
  source: unknown,
  manifestPath: string,
  run: ParseRun,
): { readonly patterns: string[]; readonly malformed: boolean } {
  if (source === undefined) return { patterns: [], malformed: false };
  if (!Array.isArray(source)) return { patterns: [], malformed: true };

  const patterns: string[] = [];
  let malformed = false;
  for (const entry of source) {
    if (typeof entry !== 'string') {
      malformed = true;
      continue;
    }
    const pattern = sanitizeGlob(entry);
    if (pattern === '') continue;
    if (pattern.length > MAX_WORKSPACE_GLOB_LENGTH) {
      run.capWorkspaceGlobs(manifestPath);
      continue;
    }
    patterns.push(pattern);
  }
  return { patterns, malformed };
}

/**
 * `Bun.Glob` treats a leading `!` as negation and a leading `./` never matches,
 * so both are stripped to keep attacker-chosen patterns literal.
 */
function sanitizeGlob(pattern: string): string {
  let result = pattern;
  while (result.startsWith('./') || result.startsWith('!')) {
    result = result.startsWith('./') ? result.slice(2) : result.slice(1);
  }
  return result;
}

/**
 * Members are manifest directories whose path relative to the workspace
 * manifest's own directory matches a `members` glob and no `exclude` glob.
 */
function matchMemberDirectories(
  info: CargoManifestInfo,
  manifestDirectories: ReadonlySet<string>,
  run: ParseRun,
): readonly string[] {
  const base = info.directory === '' ? [] : info.directory.split('/');
  const relativeToBase = (directory: string): string | undefined => {
    const segments = directory === '' ? [] : directory.split('/');
    if (segments.length < base.length) return undefined;
    for (let index = 0; index < base.length; index += 1) {
      if (segments[index] !== base[index]) return undefined;
    }
    return segments.slice(base.length).join('/');
  };

  const excluded = new Set<string>();
  for (const pattern of info.exclude) {
    const glob = compileGlob(pattern, info.manifestPath, run);
    if (glob === undefined) continue;
    for (const directory of manifestDirectories) {
      const relative = relativeToBase(directory);
      if (relative !== undefined && glob.match(relative)) excluded.add(directory);
    }
  }

  const members = new Set<string>();
  for (const pattern of info.members) {
    const glob = compileGlob(pattern, info.manifestPath, run);
    if (glob === undefined) continue;
    for (const directory of manifestDirectories) {
      const relative = relativeToBase(directory);
      if (relative === undefined || relative === '' || excluded.has(directory)) continue;
      if (glob.match(relative)) members.add(directory);
    }
  }
  return [...members].sort();
}

/** Compiles a hostile glob without throwing; a rejected pattern is malformed content. */
function compileGlob(pattern: string, manifestPath: string, run: ParseRun): Bun.Glob | undefined {
  try {
    return new Bun.Glob(pattern);
  } catch {
    run.diagnose(manifestPath, 'manifest_malformed');
    return undefined;
  }
}

function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
