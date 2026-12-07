import type { RawImport } from './imports';
import { baseName, directorySegments, joinPath, normalizeRepoPath } from './paths';
import { MAX_SPECIFIER_LENGTH, type ParseRun } from './run';
import type { ImportResolution } from './types';

const CRATE_ROOT_FILES: ReadonlySet<string> = new Set(['mod.rs', 'lib.rs', 'main.rs']);
const TARGET_ROOT_DIRECTORIES: ReadonlySet<string> = new Set(['examples', 'tests', 'benches']);

/**
 * Cargo gives every target entry file its own crate root: `src/bin/*.rs` and
 * the `.rs` files directly under `examples/`, `tests/`, and `benches/`. Those
 * directories only hold targets at a package root, the directory with the
 * `Cargo.toml`; elsewhere (`src/tests/foo.rs`) they are ordinary modules.
 */
function isTargetRootFile(path: string, run: ParseRun): boolean {
  if (!path.endsWith('.rs')) return false;
  const segments = directorySegments(path);
  const parent = segments[segments.length - 1];
  if (parent === undefined) return false;
  if (parent === 'bin' && segments[segments.length - 2] === 'src') {
    return holdsCargoManifest(segments.slice(0, -2), run);
  }
  if (!TARGET_ROOT_DIRECTORIES.has(parent)) return false;
  return holdsCargoManifest(segments.slice(0, -1), run);
}

function holdsCargoManifest(segments: readonly string[], run: ParseRun): boolean {
  return run.hasFile(joinPath(segments.join('/'), 'Cargo.toml'));
}

/**
 * Rust resolution (#21): `mod foo;` names a file relative to the declaring
 * module (2018 path rules: `foo.rs` then `foo/mod.rs`). In `mod.rs`, `lib.rs`,
 * and `main.rs` the module directory is the file's folder; elsewhere it is the
 * folder plus the file's stem. An inline `mod x { … }` moves the module
 * directory down by each enclosing module name. A `use` path starting with
 * `crate` walks from the crate root, `self` from the current module, and
 * `super` from each parent module; a glob or bare `self` resolves to the base
 * module file itself. A first segment naming a workspace member crate (or its
 * dependency alias) is `workspace`; anything else is `external`.
 */
export function createRustResolver(
  run: ParseRun,
): (fromPath: string, specifier: string, raw?: RawImport) => ImportResolution {
  const crateRoots = new Map<string, string>();
  const baseModuleDirectories = new Map<string, string>();
  const declaringManifests = new Map<string, string | null>();

  const crateRootFor = (fromPath: string): string => {
    let root = crateRoots.get(fromPath);
    if (root === undefined) {
      root = crateRootOf(fromPath, run);
      crateRoots.set(fromPath, root);
    }
    return root;
  };

  const moduleDirectoryFor = (fromPath: string, raw: RawImport | undefined): string => {
    let directory = baseModuleDirectories.get(fromPath);
    if (directory === undefined) {
      directory = moduleDirectoryOf(fromPath, run);
      baseModuleDirectories.set(fromPath, directory);
    }
    for (const inlineModule of raw?.inlineModules ?? []) {
      directory = joinPath(directory, inlineModule);
    }
    return directory;
  };

  /** Dependency aliases belong to the crate whose `Cargo.toml` encloses the importing file. */
  const aliasesFor = (fromPath: string): ReadonlyMap<string, string> | undefined => {
    if (declaringManifests.has(fromPath)) {
      const directory = declaringManifests.get(fromPath);
      return directory === null || directory === undefined
        ? undefined
        : run.cargoAliases.get(directory);
    }
    const segments = directorySegments(fromPath);
    for (let depth = segments.length; depth >= 0; depth -= 1) {
      const directory = segments.slice(0, depth).join('/');
      if (!run.cargoManifestDirectories.has(directory)) continue;
      declaringManifests.set(fromPath, directory);
      return run.cargoAliases.get(directory);
    }
    declaringManifests.set(fromPath, null);
    return undefined;
  };

  return (fromPath, specifier, raw) =>
    raw?.moduleRelative === true
      ? resolveModuleDeclaration(moduleDirectoryFor(fromPath, raw), specifier, fromPath, raw, run)
      : resolveUsePath(
          specifier,
          crateRootFor(fromPath),
          moduleDirectoryFor(fromPath, raw),
          run,
          aliasesFor(fromPath),
        );
}

function crateRootOf(fromPath: string, run: ParseRun): string {
  if (isTargetRootFile(fromPath, run)) return directorySegments(fromPath).join('/');
  const segments = directorySegments(fromPath);
  for (let depth = segments.length; depth >= 0; depth -= 1) {
    const directory = segments.slice(0, depth).join('/');
    if (isCrateRoot(directory, run)) return directory;
  }
  return segments.join('/');
}

function isCrateRoot(directory: string, run: ParseRun): boolean {
  return run.hasFile(joinPath(directory, 'lib.rs')) || run.hasFile(joinPath(directory, 'main.rs'));
}

/** The directory whose children are this file's child modules. */
function moduleDirectoryOf(fromPath: string, run: ParseRun): string {
  const segments = directorySegments(fromPath);
  const name = baseName(fromPath);
  if (CRATE_ROOT_FILES.has(name) || isTargetRootFile(fromPath, run)) return segments.join('/');
  const stem = name.endsWith('.rs') ? name.slice(0, -'.rs'.length) : name;
  return [...segments, stem].join('/');
}

function directoryParts(directory: string): string[] {
  return directory === '' ? [] : directory.split('/');
}

function resolveModuleDeclaration(
  moduleDirectory: string,
  name: string,
  fromPath: string,
  raw: RawImport,
  run: ParseRun,
): ImportResolution {
  const pathAttribute = raw.pathAttribute;
  if (pathAttribute !== undefined) {
    if (pathAttribute === '' || pathAttribute.length > MAX_SPECIFIER_LENGTH) {
      return { kind: 'unresolved' };
    }
    // Rust resolves #[path] against the source file's directory for a module
    // outside inline blocks, and against the inline module directory (each
    // enclosing module name appended) when it is declared inside one.
    const base =
      (raw.inlineModules?.length ?? 0) > 0
        ? directoryParts(moduleDirectory)
        : directorySegments(fromPath);
    const target = normalizeRepoPath([...base, ...pathAttribute.split('/')]);
    return target !== null && run.hasFile(target)
      ? { kind: 'file', targetPath: target }
      : { kind: 'unresolved' };
  }

  const base = directoryParts(moduleDirectory);
  const asFile = normalizeRepoPath([...base, `${name}.rs`]);
  if (asFile !== null && run.hasFile(asFile)) return { kind: 'file', targetPath: asFile };

  const asModule = normalizeRepoPath([...base, name, 'mod.rs']);
  if (asModule !== null && run.hasFile(asModule)) return { kind: 'file', targetPath: asModule };

  return { kind: 'unresolved' };
}

function resolveUsePath(
  specifier: string,
  crateRoot: string,
  moduleDirectory: string,
  run: ParseRun,
  aliases: ReadonlyMap<string, string> | undefined,
): ImportResolution {
  const segments = specifier.split('::').filter((segment) => segment !== '');
  const [first, ...rest] = segments;
  if (first === undefined) return { kind: 'unresolved' };

  if (first === 'crate') return resolveModulePath(rest, crateRoot, run);
  if (first === 'self') return resolveModulePath(rest, moduleDirectory, run);
  if (first === 'super') return resolveSuperPath(rest, moduleDirectory, crateRoot, run);

  // Cargo packages with dashes in their names are referenced with underscores,
  // and a dependency alias is another name for the crate its manifest declares.
  const normalized = first.replaceAll('-', '_');
  const packageRootPath = aliases?.get(normalized) ?? run.cargoWorkspaceCrates.get(normalized);
  if (packageRootPath !== undefined) {
    const entryFile = entryFileOf(packageRootPath, run);
    return entryFile === undefined
      ? { kind: 'workspace', packageRootPath }
      : { kind: 'workspace', packageRootPath, targetPath: entryFile };
  }
  return { kind: 'external', packageName: first };
}

/** `super::…` walks to each parent module, never above the crate root. */
function resolveSuperPath(
  rest: readonly string[],
  moduleDirectory: string,
  crateRoot: string,
  run: ParseRun,
): ImportResolution {
  const base = moduleDirectory === '' ? [] : moduleDirectory.split('/');
  const floor = crateRoot === '' ? 0 : crateRoot.split('/').length;

  let remaining = rest;
  let levels = 1;
  while (remaining[0] === 'super') {
    remaining = remaining.slice(1);
    levels += 1;
  }
  while (levels > 0 && base.length > floor) {
    base.pop();
    levels -= 1;
  }
  // `super` above the crate root names no module; Rust rejects it.
  if (levels > 0) return { kind: 'unresolved' };

  return resolveModulePath(remaining, base.join('/'), run);
}

/** Longest existing module file for a crate/module-relative path, per ticket #21. */
function resolveModulePath(
  segments: readonly string[],
  root: string,
  run: ParseRun,
): ImportResolution {
  const moduleSegments = segments.filter((segment) => segment !== 'self' && segment !== '*');
  if (moduleSegments.length === 0) return baseModuleFile(root, run);
  for (let end = moduleSegments.length; end >= 1; end -= 1) {
    const target = moduleFileOf(root, moduleSegments.slice(0, end), run);
    if (target !== undefined) return { kind: 'file', targetPath: target };
  }
  return { kind: 'unresolved' };
}

/**
 * The file that is the module of a directory: `<dir>.rs`, `<dir>/mod.rs`, or
 * the crate roots `lib.rs`/`main.rs`. Reached by `use crate::*`, `use self::*`,
 * and `use super::*`, which import the module itself rather than a child.
 */
function baseModuleFile(directory: string, run: ParseRun): ImportResolution {
  const candidates = [
    ...(directory === '' ? [] : [`${directory}.rs`]),
    joinPath(directory, 'mod.rs'),
    joinPath(directory, 'lib.rs'),
    joinPath(directory, 'main.rs'),
  ];
  for (const candidate of candidates) {
    if (run.hasFile(candidate)) return { kind: 'file', targetPath: candidate };
  }
  return { kind: 'unresolved' };
}

function moduleFileOf(
  root: string,
  segments: readonly string[],
  run: ParseRun,
): string | undefined {
  const baseSegments = root === '' ? [] : root.split('/');
  const base = normalizeRepoPath([...baseSegments, ...segments]);
  if (base === null) return undefined;

  const asFile = `${base}.rs`;
  if (run.hasFile(asFile)) return asFile;

  const asModule = normalizeRepoPath([...baseSegments, ...segments, 'mod.rs']);
  if (asModule !== null && run.hasFile(asModule)) return asModule;
  return undefined;
}

/** The entry file of a workspace member crate, when the snapshot holds one. */
function entryFileOf(packageRootPath: string, run: ParseRun): string | undefined {
  for (const name of ['src/lib.rs', 'src/main.rs', 'lib.rs', 'main.rs']) {
    const candidate: string | null = normalizeRepoPath([packageRootPath, ...name.split('/')]);
    if (candidate !== null && run.hasFile(candidate)) return candidate;
  }
  return undefined;
}
