import { z } from 'zod';
import { compileWorkspaceGlobs } from '../globs';
import { baseName, compareStrings, directorySegments, joinPath } from '../paths';
import {
  MAX_DEPENDENCIES_PER_MANIFEST,
  MAX_EXPORTS_KEYS,
  MAX_WORKSPACE_GLOB_LENGTH,
  MAX_WORKSPACE_GLOBS,
  type NpmManifest,
  type NpmPackageEntry,
  type ParseRun,
  type PnpmWorkspaceManifest,
} from '../run';
import type { DependencyKind } from '../types';
import { isRecord } from '../values';

const MANAGERS: ReadonlySet<string> = new Set(['npm', 'yarn', 'bun', 'pnpm']);

const DEPENDENCY_TABLES: readonly (readonly [string, DependencyKind])[] = [
  ['dependencies', 'prod'],
  ['devDependencies', 'dev'],
  ['peerDependencies', 'peer'],
  ['optionalDependencies', 'optional'],
];

const STRING_ARRAY = z.array(z.string());

interface WorkspaceGlobs {
  /** The directory of the manifest that declared the patterns. */
  readonly base: string;
  readonly include: readonly Bun.Glob[];
  readonly exclude: readonly Bun.Glob[];
}

export function isPackageJsonPath(path: string): boolean {
  return baseName(path) === 'package.json';
}

export function isPnpmWorkspacePath(path: string): boolean {
  return baseName(path) === 'pnpm-workspace.yaml';
}

export function parsePackageJson(path: string, content: string, run: ParseRun): void {
  let document: unknown;
  try {
    document = JSON.parse(content);
  } catch {
    run.diagnose(path, 'manifest_malformed');
    return;
  }
  if (!isRecord(document)) {
    run.diagnose(path, 'manifest_malformed');
    return;
  }

  const patterns = workspacePatterns(document.workspaces);
  if (patterns === null) {
    run.diagnose(path, 'manifest_malformed');
    return;
  }

  const dependencies = readDependencies(document, path, run);
  const manager = managerOf(document.packageManager);
  run.addNpmManifest({
    path,
    directory: directorySegments(path).join('/'),
    ...(typeof document.name === 'string' ? { name: document.name } : {}),
    ...(manager === undefined ? {} : { manager }),
    entry: readEntry(document, path, run),
    dependencies,
    ...(patterns === undefined
      ? {}
      : { workspacePatterns: capWorkspacePatterns(patterns, path, run) }),
  });
}

export function parsePnpmWorkspace(path: string, content: string, run: ParseRun): void {
  let document: unknown;
  try {
    document = Bun.YAML.parse(content);
  } catch {
    run.diagnose(path, 'manifest_malformed');
    return;
  }
  if (!isRecord(document)) {
    run.diagnose(path, 'manifest_malformed');
    return;
  }

  const patterns = STRING_ARRAY.safeParse(document.packages);
  if (!patterns.success) {
    run.diagnose(path, 'manifest_malformed');
    return;
  }

  run.addPnpmWorkspace({
    path,
    directory: directorySegments(path).join('/'),
    patterns: capWorkspacePatterns(patterns.data, path, run),
  });
}

/**
 * The root `package.json` is always a `Package`. A nested `package.json` is one
 * only when a declaration from the root, or from a directory that is itself
 * declared, matches it. Every manifest's `Dependency`s are recorded under its
 * own directory, whether or not it becomes a `Package`.
 */
export function finalizeNpmManifests(run: ParseRun): void {
  const memberDirectories = activeWorkspaceMemberDirectories(run);
  const members = run.npmManifests.filter((manifest) => memberDirectories.has(manifest.directory));
  members.sort(
    (a, b) => compareStrings(a.directory, b.directory) || compareStrings(a.path, b.path),
  );

  const manager = workspaceManager(run, memberDirectories);
  for (const manifest of members) {
    run.addPackage({
      ecosystem: 'npm',
      manager,
      ...(manifest.name === undefined ? {} : { name: manifest.name }),
      rootPath: manifest.directory,
      manifestPath: manifest.path,
    });
    if (manifest.name !== undefined && manifest.name !== '') {
      run.addWorkspace(manifest.path, manifest.name, {
        packageRootPath: manifest.directory,
        ...manifest.entry,
      });
    }
  }

  for (const manifest of run.npmManifests) {
    for (const dependency of manifest.dependencies) {
      run.addDependency({
        ecosystem: 'npm',
        name: dependency.name,
        ...(dependency.versionSpec === undefined ? {} : { versionSpec: dependency.versionSpec }),
        kind: dependency.kind,
        manifestPath: manifest.path,
        packageRootPath: manifest.directory,
      });
    }
  }
}

function readDependencies(
  document: Record<string, unknown>,
  path: string,
  run: ParseRun,
): NpmManifest['dependencies'] {
  const dependencies: { name: string; versionSpec?: string; kind: DependencyKind }[] = [];
  let malformed = false;
  let capped = false;

  for (const [field, kind] of DEPENDENCY_TABLES) {
    const table = document[field];
    if (table === undefined) continue;
    if (!isRecord(table)) {
      malformed = true;
      continue;
    }
    for (const [name, value] of Object.entries(table)) {
      if (typeof value !== 'string') {
        malformed = true;
        continue;
      }
      if (dependencies.length >= MAX_DEPENDENCIES_PER_MANIFEST) {
        capped = true;
        break;
      }
      dependencies.push({ name, versionSpec: value, kind });
    }
    if (capped) break;
  }

  if (malformed) run.diagnose(path, 'manifest_malformed');
  if (capped) run.cap(path, 'dependencies_capped');
  return dependencies;
}

function readEntry(
  document: Record<string, unknown>,
  path: string,
  run: ParseRun,
): NpmPackageEntry {
  const exports = document.exports;
  return {
    ...(exports === undefined ? {} : { exports: capExports(exports, path, run) }),
    ...(document.module === undefined ? {} : { module: document.module }),
    ...(document.main === undefined ? {} : { main: document.main }),
    ...(document.types === undefined ? {} : { types: document.types }),
  };
}

/**
 * An `exports` map with tens of thousands of keys costs a scan per import.
 * Only `.`-prefixed keys name subpaths, so keeping the first 1,000 bounds that
 * work while the rest stay unreachable at the package root.
 */
function capExports(exports: unknown, path: string, run: ParseRun): unknown {
  if (!isRecord(exports)) return exports;
  const keys = Object.keys(exports).filter((key) => key.startsWith('.'));
  if (keys.length <= MAX_EXPORTS_KEYS) return exports;

  run.cap(path, 'exports_capped');
  const kept: Record<string, unknown> = {};
  for (const key of keys.slice(0, MAX_EXPORTS_KEYS)) kept[key] = exports[key];
  return kept;
}

/**
 * `workspaces` is either an array of patterns or `{ packages: [...] }`.
 * Returns `undefined` when the field is absent and `null` when it is malformed.
 */
function workspacePatterns(value: unknown): readonly string[] | null | undefined {
  if (value === undefined) return undefined;

  const list = STRING_ARRAY.safeParse(value);
  if (list.success) return list.data;

  if (isRecord(value)) {
    const packages = STRING_ARRAY.safeParse(value.packages);
    if (packages.success) return packages.data;
  }
  return null;
}

function capWorkspacePatterns(
  patterns: readonly string[],
  path: string,
  run: ParseRun,
): readonly string[] {
  let capped = false;
  const kept: string[] = [];

  for (const pattern of patterns.slice(0, MAX_WORKSPACE_GLOBS)) {
    if (pattern.length > MAX_WORKSPACE_GLOB_LENGTH) {
      capped = true;
      continue;
    }
    kept.push(pattern);
  }
  if (patterns.length > MAX_WORKSPACE_GLOBS) capped = true;

  if (capped) run.capWorkspaceGlobs(path);
  return kept;
}

function managerOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.split('@')[0] ?? '';
  return MANAGERS.has(name) ? name : undefined;
}

function workspaceManager(run: ParseRun, members: ReadonlySet<string>): string {
  // Only a root-level or active pnpm-workspace.yaml means pnpm; one inside an
  // undeclared nested directory does not describe this workspace.
  if (run.pnpmWorkspaces.some((workspace) => members.has(workspace.directory))) return 'pnpm';

  const root = run.npmManifests.find((manifest) => manifest.directory === '');
  if (root?.manager !== undefined) return root.manager;

  for (const manifest of run.npmManifests) {
    if (manifest.manager !== undefined) return manifest.manager;
  }
  return 'npm';
}

/**
 * Workspace declarations whose base directory is the repo root or a directory
 * that is itself declared. A nested manifest that no declaration reaches cannot
 * pull more directories into the workspace. A worklist processes each active
 * directory once, and a declaration returns as soon as every manifest
 * directory is already a member, so thousands of members that all declare `**`
 * stay linear instead of one full candidate walk per member.
 */
function activeWorkspaceMemberDirectories(run: ParseRun): ReadonlySet<string> {
  const npmByDirectory = new Map<string, NpmManifest[]>();
  for (const manifest of run.npmManifests) {
    const list = npmByDirectory.get(manifest.directory) ?? [];
    list.push(manifest);
    npmByDirectory.set(manifest.directory, list);
  }
  const pnpmByDirectory = new Map<string, PnpmWorkspaceManifest[]>();
  for (const workspace of run.pnpmWorkspaces) {
    const list = pnpmByDirectory.get(workspace.directory) ?? [];
    list.push(workspace);
    pnpmByDirectory.set(workspace.directory, list);
  }

  // The manifest directories are indexed once; `remaining` counts the ones no
  // declaration has claimed yet, so a declaration that cannot add anything
  // (every member already claimed) returns without walking the index again.
  const manifestDirectories = [...npmByDirectory.keys()];
  const memberDirectories = new Set<string>(['']);
  let remaining = 0;
  for (const directory of manifestDirectories) {
    if (!memberDirectories.has(directory)) remaining += 1;
  }
  const pending: string[] = [''];
  const processed = new Set<string>();

  const declareMembers = (declaration: WorkspaceGlobs): void => {
    if (remaining === 0 || run.stopIfCancelled()) return;
    for (const directory of manifestDirectories) {
      if (memberDirectories.has(directory)) continue;
      if (!matchesDeclaration(directory, declaration)) continue;
      memberDirectories.add(directory);
      pending.push(directory);
      remaining -= 1;
      if (remaining === 0) return;
    }
  };

  while (pending.length > 0) {
    if (run.stopIfCancelled()) break;
    const directory = pending.pop();
    if (directory === undefined || processed.has(directory)) continue;
    processed.add(directory);

    for (const manifest of npmByDirectory.get(directory) ?? []) {
      if (manifest.workspacePatterns === undefined) continue;
      declareMembers(
        compilePatterns(manifest.directory, manifest.workspacePatterns, manifest.path, run),
      );
    }
    for (const workspace of pnpmByDirectory.get(directory) ?? []) {
      declareMembers(compilePatterns(workspace.directory, workspace.patterns, workspace.path, run));
    }
  }

  return memberDirectories;
}

function matchesDeclaration(directory: string, declaration: WorkspaceGlobs): boolean {
  const relative = relativeTo(directory, declaration.base);
  if (relative === undefined) return false;
  const packageJson = joinPath(relative, 'package.json');
  if (matchesAny(declaration.exclude, relative, packageJson)) return false;
  return matchesAny(declaration.include, relative, packageJson);
}

function relativeTo(directory: string, base: string): string | undefined {
  if (base === '') return directory;
  if (directory === base) return '';
  const prefix = `${base}/`;
  return directory.startsWith(prefix) ? directory.slice(prefix.length) : undefined;
}

function matchesAny(globs: readonly Bun.Glob[], directory: string, packageJson: string): boolean {
  return globs.some((glob) => glob.match(directory) || glob.match(packageJson));
}

function compilePatterns(
  base: string,
  patterns: readonly string[],
  manifestPath: string,
  run: ParseRun,
): WorkspaceGlobs {
  const { include, exclude } = compileWorkspaceGlobs(patterns, manifestPath, run);
  return { base, include, exclude };
}
