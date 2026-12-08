import { compileWorkspaceGlobs } from '../globs';
import { baseName, directorySegments, normalizeRepoPath } from '../paths';
import {
  type CargoManifestInfo,
  type CargoPathDependency,
  MAX_DEPENDENCIES_PER_MANIFEST,
  MAX_NAME_LENGTH,
  MAX_WORKSPACE_GLOB_LENGTH,
  MAX_WORKSPACE_GLOBS,
  type ParseRun,
} from '../run';
import type { DependencyKind } from '../types';
import { isRecord } from '../values';

/** Cargo dependency tables and the `DependencyKind` each one declares. */
const DEPENDENCY_TABLE_KINDS: ReadonlyMap<string, DependencyKind> = new Map<string, DependencyKind>(
  [
    ['dependencies', 'prod'],
    ['dev-dependencies', 'dev'],
    ['build-dependencies', 'build'],
  ],
);

interface WorkspaceGlobs {
  /** The `[workspace]` table was present and readable. */
  readonly hasTable: boolean;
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
  if (!isRecord(doc)) {
    run.diagnose(path, 'manifest_malformed');
    return;
  }

  let malformed = false;
  const pathDependencies: CargoPathDependency[] = [];
  for (const [table, kind] of DEPENDENCY_TABLE_KINDS) {
    if (!recordDependencyTable(doc, table, kind, path, directory, run, pathDependencies)) {
      malformed = true;
    }
  }
  if (!recordTargetDependencies(doc, path, directory, run, pathDependencies)) malformed = true;

  let packageName: string | undefined;
  let hasPackageTable = false;
  if (Object.hasOwn(doc, 'package')) {
    const pkg = doc.package;
    if (isRecord(pkg)) {
      hasPackageTable = true;
      if (typeof pkg.name === 'string') packageName = pkg.name;
      else malformed = true;
    } else {
      malformed = true;
    }
  }

  const workspace = readWorkspaceGlobs(doc, path, run);
  if (workspace.malformed) malformed = true;
  if (malformed) run.diagnose(path, 'manifest_malformed');

  run.addCargoManifest({
    directory,
    manifestPath: path,
    ...(packageName === undefined ? {} : { packageName }),
    hasWorkspaceTable: workspace.hasTable,
    hasPackageTable,
    members: workspace.members,
    exclude: workspace.exclude,
    pathDependencies,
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

  // A manifest that is both a workspace root and a crate (common for nested
  // workspaces) is a Package for its own directory, not only for the repo root.
  for (const info of run.cargoManifests) {
    if (!info.hasWorkspaceTable || !info.hasPackageTable) continue;
    run.addPackage({
      ecosystem: 'cargo',
      manager: 'cargo',
      ...(info.packageName === undefined ? {} : { name: info.packageName }),
      rootPath: info.directory,
      manifestPath: info.manifestPath,
    });
  }

  // A member whose Cargo.toml failed to parse gets no Package; the declaring
  // workspace manifest is diagnosed instead, the same way Go and Maven report
  // a member that could not be read.
  const memberships = new Map<string, WorkspaceMembership>();
  for (const info of run.cargoManifests) {
    if (!info.hasWorkspaceTable) continue;
    memberships.set(info.directory, workspaceMembership(info, run.cargoManifestDirectories, run));
  }

  const brokenDeclarers = new Set<string>();
  for (const info of run.cargoManifests) {
    const membership = memberships.get(info.directory);
    if (membership === undefined) continue;
    for (const memberDirectory of membership.members) {
      if (memberDirectory === info.directory) continue;
      const member = byDirectory.get(memberDirectory);
      if (member === undefined) {
        brokenDeclarers.add(info.manifestPath);
        continue;
      }
      run.addPackage({
        ecosystem: 'cargo',
        manager: 'cargo',
        ...(member.packageName === undefined ? {} : { name: member.packageName }),
        rootPath: memberDirectory,
        manifestPath: member.manifestPath,
      });
    }
  }
  for (const manifestPath of [...brokenDeclarers].sort()) {
    run.diagnose(manifestPath, 'manifest_malformed');
  }

  // Cargo's find_members: a path dependency is a member only when the
  // workspace root or an already-established member declares it, and each
  // newly added member is searched in turn. A path dependency declared by a
  // non-member never promotes its target.
  for (const info of run.cargoManifests) {
    const membership = memberships.get(info.directory);
    if (membership === undefined) continue;
    const established = new Set<string>([info.directory, ...membership.members]);
    const queue = [...established];
    while (queue.length > 0) {
      const directory = queue.pop();
      if (directory === undefined) continue;
      const manifest = byDirectory.get(directory);
      if (manifest === undefined) continue;
      for (const dependency of manifest.pathDependencies) {
        if (dependency.path === undefined) continue;
        const target = pathDependencyTarget(directory, dependency.path);
        if (target === null || target === directory) continue;
        if (!isWithinWorkspace(target, info.directory)) continue;
        if (membership.excluded.has(target) || established.has(target)) continue;
        const member = byDirectory.get(target);
        if (member === undefined) continue;
        established.add(target);
        queue.push(target);
        run.addPackage({
          ecosystem: 'cargo',
          manager: 'cargo',
          ...(member.packageName === undefined ? {} : { name: member.packageName }),
          rootPath: member.directory,
          manifestPath: member.manifestPath,
        });
      }
    }
  }

  for (const pkg of run.packages) {
    if (pkg.ecosystem !== 'cargo' || pkg.name === undefined) continue;
    // Cargo package names may use dashes; in Rust code the crate is the name with
    // dashes replaced by underscores (`gitg-util` is used as `gitg_util`).
    run.cargoWorkspaceCrates.set(pkg.name.replaceAll('-', '_'), pkg.rootPath);
  }

  const cargoRoots = new Set<string>();
  for (const pkg of run.packages) {
    if (pkg.ecosystem === 'cargo') cargoRoots.add(pkg.rootPath);
  }

  // A renamed dependency's alias is another name for the same workspace crate,
  // but only for the manifest that declares it.
  for (const info of run.cargoManifests) {
    let aliases: Map<string, string> | undefined;
    for (const dependency of info.pathDependencies) {
      const alias = dependency.alias.replaceAll('-', '_');
      if (aliases?.has(alias) === true) continue;
      let target: string | undefined;
      if (dependency.path !== undefined) {
        const directory = pathDependencyTarget(info.directory, dependency.path);
        if (directory !== null && cargoRoots.has(directory)) target = directory;
      }
      if (target === undefined && dependency.packageName !== undefined) {
        target = run.cargoWorkspaceCrates.get(dependency.packageName.replaceAll('-', '_'));
      }
      if (target === undefined) continue;
      aliases ??= new Map<string, string>();
      aliases.set(alias, target);
    }
    if (aliases !== undefined) run.cargoAliases.set(info.directory, aliases);
  }
}

interface WorkspaceMembership {
  /** Manifest directories selected by `members` minus `exclude`. */
  readonly members: readonly string[];
  /** Manifest directories matched by `exclude`. */
  readonly excluded: ReadonlySet<string>;
}

function pathDependencyTarget(directory: string, path: string): string | null {
  const normalized = path.replace(/\\/g, '/');
  // A Cargo `path` may be absolute, including a Windows drive letter; an
  // absolute path never names a repository directory.
  if (isAbsolutePath(normalized)) return null;
  const base = directory === '' ? [] : directory.split('/');
  return normalizeRepoPath([...base, ...normalized.split('/')]);
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:\//.test(path);
}

function isWithinWorkspace(target: string, workspaceRoot: string): boolean {
  return workspaceRoot === '' || target === workspaceRoot || target.startsWith(`${workspaceRoot}/`);
}

function recordDependencyTable(
  container: Record<string, unknown>,
  table: string,
  kind: DependencyKind,
  manifestPath: string,
  packageRootPath: string,
  run: ParseRun,
  pathDependencies: CargoPathDependency[],
): boolean {
  if (!Object.hasOwn(container, table)) return true;
  const entries = container[table];
  if (!isRecord(entries)) return false;

  let wellFormed = true;
  for (const [key, value] of Object.entries(entries)) {
    const versionSpec = dependencyVersion(value);
    if (versionSpec === null) {
      wellFormed = false;
      continue;
    }
    // `alias = { package = "real-name" }` records the real package, so
    // `depends_on` can match the workspace Package that declares it.
    const renamed =
      isRecord(value) && typeof value.package === 'string' ? value.package : undefined;
    run.addDependency({
      ecosystem: 'cargo',
      name: renamed ?? key,
      ...(versionSpec === undefined ? {} : { versionSpec }),
      kind,
      manifestPath,
      packageRootPath,
    });
    recordPathDependency(key, value, manifestPath, run, pathDependencies);
  }
  return wellFormed;
}

/** Keeps a `path` or renamed dependency so its alias and membership can be finalized. */
function recordPathDependency(
  alias: string,
  value: unknown,
  manifestPath: string,
  run: ParseRun,
  pathDependencies: CargoPathDependency[],
): void {
  if (!isRecord(value)) return;
  const packageName = typeof value.package === 'string' ? value.package : undefined;
  const path = typeof value.path === 'string' ? value.path : undefined;
  if (packageName === undefined && path === undefined) return;
  if (alias.length > MAX_NAME_LENGTH) return;
  if (path !== undefined && path.length > MAX_NAME_LENGTH) return;

  if (pathDependencies.length >= MAX_DEPENDENCIES_PER_MANIFEST) {
    run.cap(manifestPath, 'dependencies_capped');
    return;
  }
  pathDependencies.push({
    alias,
    ...(packageName === undefined ? {} : { packageName }),
    ...(path === undefined ? {} : { path }),
  });
}

/**
 * A string value is the version spec; a table uses its `version` when present
 * (path, git, and `workspace = true` dependencies carry none). `null` means the
 * value is not a dependency the engine can record.
 */
function dependencyVersion(value: unknown): string | undefined | null {
  if (typeof value === 'string') return value;
  if (!isRecord(value)) return null;
  if (!Object.hasOwn(value, 'version')) return undefined;
  return typeof value.version === 'string' ? value.version : null;
}

function recordTargetDependencies(
  doc: Record<string, unknown>,
  manifestPath: string,
  packageRootPath: string,
  run: ParseRun,
  pathDependencies: CargoPathDependency[],
): boolean {
  if (!Object.hasOwn(doc, 'target')) return true;
  const targets = doc.target;
  if (!isRecord(targets)) return false;

  let wellFormed = true;
  for (const value of Object.values(targets)) {
    if (!isRecord(value)) {
      wellFormed = false;
      continue;
    }
    for (const [table, kind] of DEPENDENCY_TABLE_KINDS) {
      if (
        !recordDependencyTable(
          value,
          table,
          kind,
          manifestPath,
          packageRootPath,
          run,
          pathDependencies,
        )
      ) {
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
  if (!Object.hasOwn(doc, 'workspace')) {
    return { hasTable: false, members: [], exclude: [], malformed: false };
  }
  const workspace = doc.workspace;
  if (!isRecord(workspace)) return { hasTable: false, members: [], exclude: [], malformed: true };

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
      hasTable: true,
      members: kept.slice(0, members.patterns.length),
      exclude: kept.slice(members.patterns.length),
      malformed: members.malformed || exclude.malformed,
    };
  }

  return {
    hasTable: true,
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
 * `Bun.Glob` treats a leading `./` as never matching, so it is stripped to keep
 * attacker-chosen patterns literal. A leading `!` is kept for the shared
 * include/exclude compiler.
 */
function sanitizeGlob(pattern: string): string {
  let result = pattern.replace(/\\/g, '/').trim();
  while (result.startsWith('./')) result = result.slice(2);
  return result;
}

/**
 * Members are manifest directories whose path relative to the workspace
 * manifest's own directory matches a `members` glob and no `exclude` glob.
 * Both lists compile through the same helper npm uses, so `!` and bad globs
 * behave identically.
 */
function workspaceMembership(
  info: CargoManifestInfo,
  manifestDirectories: ReadonlySet<string>,
  run: ParseRun,
): WorkspaceMembership {
  const base = info.directory === '' ? [] : info.directory.split('/');
  const relativeToBase = (directory: string): string | undefined => {
    const segments = directory === '' ? [] : directory.split('/');
    if (segments.length < base.length) return undefined;
    for (let index = 0; index < base.length; index += 1) {
      if (segments[index] !== base[index]) return undefined;
    }
    return segments.slice(base.length).join('/');
  };

  // Cargo has no `!` exclusion in `members`: such a pattern is literal and
  // matches nothing. Exclusion is `[workspace].exclude`, compiled separately.
  const memberGlobs = compileWorkspaceGlobs(
    info.members.filter((pattern) => !pattern.startsWith('!')),
    info.manifestPath,
    run,
  );
  const excludeGlobs = compileWorkspaceGlobs(
    info.exclude.map((pattern) => `!${pattern.replace(/^!+/, '')}`),
    info.manifestPath,
    run,
  );

  const excluded = new Set<string>();
  for (const glob of excludeGlobs.exclude) {
    for (const directory of manifestDirectories) {
      const relative = relativeToBase(directory);
      if (relative !== undefined && glob.match(relative)) excluded.add(directory);
    }
  }

  const members = new Set<string>();
  for (const glob of memberGlobs.include) {
    for (const directory of manifestDirectories) {
      const relative = relativeToBase(directory);
      if (relative === undefined || relative === '' || excluded.has(directory)) continue;
      if (glob.match(relative)) members.add(directory);
    }
  }
  return { members: [...members].sort(), excluded };
}
