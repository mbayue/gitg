import { z } from 'zod';
import { baseName, compareStrings, directorySegments } from '../paths';
import {
  MAX_WORKSPACE_GLOB_LENGTH,
  MAX_WORKSPACE_GLOBS,
  type NpmManifest,
  type NpmPackageEntry,
  type ParseRun,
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
    entry: readEntry(document),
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
  const declarations = activeDeclarations(run);
  const members = run.npmManifests.filter(
    (manifest) => manifest.directory === '' || isDeclared(manifest, declarations),
  );
  members.sort(
    (a, b) => compareStrings(a.directory, b.directory) || compareStrings(a.path, b.path),
  );

  const manager = workspaceManager(run);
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
      dependencies.push({ name, versionSpec: value, kind });
    }
  }

  if (malformed) run.diagnose(path, 'manifest_malformed');
  return dependencies;
}

function readEntry(document: Record<string, unknown>): NpmPackageEntry {
  return {
    ...(document.exports === undefined ? {} : { exports: document.exports }),
    ...(document.module === undefined ? {} : { module: document.module }),
    ...(document.main === undefined ? {} : { main: document.main }),
    ...(document.types === undefined ? {} : { types: document.types }),
  };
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

function workspaceManager(run: ParseRun): string {
  if (run.pnpmWorkspaces.length > 0) return 'pnpm';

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
 * pull more directories into the workspace. The closure runs to a fixed point,
 * so a declared member may declare its own members.
 */
function activeDeclarations(run: ParseRun): readonly WorkspaceGlobs[] {
  const declaredDirectories = new Set<string>(['']);
  const declarations = new Map<string, WorkspaceGlobs>();
  let changed = true;

  while (changed) {
    changed = false;

    for (const manifest of run.npmManifests) {
      if (manifest.workspacePatterns === undefined) continue;
      if (declarations.has(manifest.path)) continue;
      if (!declaredDirectories.has(manifest.directory)) continue;
      declarations.set(
        manifest.path,
        compilePatterns(manifest.directory, manifest.workspacePatterns),
      );
      changed = true;
    }
    for (const workspace of run.pnpmWorkspaces) {
      if (declarations.has(workspace.path)) continue;
      if (!declaredDirectories.has(workspace.directory)) continue;
      declarations.set(workspace.path, compilePatterns(workspace.directory, workspace.patterns));
      changed = true;
    }

    const active = [...declarations.values()];
    for (const manifest of run.npmManifests) {
      if (manifest.directory === '' || declaredDirectories.has(manifest.directory)) continue;
      if (!isDeclared(manifest, active)) continue;
      declaredDirectories.add(manifest.directory);
      changed = true;
    }
  }

  return [...declarations.values()];
}

function isDeclared(manifest: NpmManifest, declarations: readonly WorkspaceGlobs[]): boolean {
  for (const declaration of declarations) {
    const directory = relativeTo(manifest.directory, declaration.base);
    if (directory === undefined) continue;
    const packageJson = directory === '' ? 'package.json' : `${directory}/package.json`;
    if (matchesAny(declaration.exclude, directory, packageJson)) continue;
    if (matchesAny(declaration.include, directory, packageJson)) return true;
  }
  return false;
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

function compilePatterns(base: string, patterns: readonly string[]): WorkspaceGlobs {
  const include: Bun.Glob[] = [];
  const exclude: Bun.Glob[] = [];

  for (const raw of patterns) {
    const negated = raw.startsWith('!');
    const pattern = normalizePattern(negated ? raw.slice(1) : raw);
    if (pattern === '') continue;
    const glob = compileGlob(pattern);
    if (glob === undefined) continue;
    (negated ? exclude : include).push(glob);
  }
  return { base, include, exclude };
}

function normalizePattern(pattern: string): string {
  let normalized = pattern.replace(/\\/g, '/').trim();
  while (normalized.startsWith('./')) normalized = normalized.slice(2);
  while (normalized.length > 1 && normalized.endsWith('/')) normalized = normalized.slice(0, -1);
  return normalized;
}

function compileGlob(pattern: string): Bun.Glob | undefined {
  try {
    return new Bun.Glob(pattern);
  } catch {
    return undefined;
  }
}
