import type { RawImport } from './extract-js';
import { directorySegments, normalizeRepoPath } from './paths';
import type { ParseRun } from './run';
import type { ImportResolution } from './types';

const CRATE_RELATIVE_PREFIXES: ReadonlySet<string> = new Set(['crate', 'super', 'self']);

/**
 * Rust resolution (#21): `mod foo;` names a file relative to the declaring
 * module (2018 path rules: `foo.rs` then `foo/mod.rs`). A `use` path starting
 * with `crate`, `super`, or `self` walks the longest existing module file from
 * the crate root (the folder holding `lib.rs` or `main.rs`). A first segment
 * naming a workspace member crate is `workspace`; anything else is `external`.
 */
export function createRustResolver(
  run: ParseRun,
): (fromPath: string, specifier: string, raw?: RawImport) => ImportResolution {
  const crateRoots = new Map<string, string>();
  const crateRootFor = (fromPath: string): string => {
    const cached = crateRoots.get(fromPath);
    if (cached !== undefined) return cached;
    const root = crateRootOf(fromPath, run);
    crateRoots.set(fromPath, root);
    return root;
  };

  return (fromPath, specifier, raw) =>
    raw?.moduleRelative === true
      ? resolveModuleDeclaration(fromPath, specifier, run)
      : resolveUsePath(specifier, crateRootFor(fromPath), run);
}

function crateRootOf(fromPath: string, run: ParseRun): string {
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

function resolveModuleDeclaration(fromPath: string, name: string, run: ParseRun): ImportResolution {
  const directory = directorySegments(fromPath).join('/');
  const asFile = normalizeRepoPath([directory, `${name}.rs`]);
  if (asFile !== null && run.hasFile(asFile)) return { kind: 'file', targetPath: asFile };

  const asModule = normalizeRepoPath([directory, name, 'mod.rs']);
  if (asModule !== null && run.hasFile(asModule)) return { kind: 'file', targetPath: asModule };

  return { kind: 'unresolved' };
}

function resolveUsePath(specifier: string, crateRoot: string, run: ParseRun): ImportResolution {
  const segments = specifier.split('::').filter((segment) => segment !== '');
  const [first, ...rest] = segments;
  if (first === undefined) return { kind: 'unresolved' };

  if (CRATE_RELATIVE_PREFIXES.has(first)) return resolveModulePath(rest, crateRoot, run);

  // Cargo packages with dashes in their names are referenced with underscores.
  const packageRootPath = run.cargoWorkspaceCrates.get(first.replaceAll('-', '_'));
  if (packageRootPath !== undefined) {
    const entryFile = entryFileOf(packageRootPath, run);
    return entryFile === undefined
      ? { kind: 'workspace', packageRootPath }
      : { kind: 'workspace', packageRootPath, targetPath: entryFile };
  }
  return { kind: 'external', packageName: first };
}

/** Longest existing module file for a crate-relative path, per ticket #21. */
function resolveModulePath(
  segments: readonly string[],
  crateRoot: string,
  run: ParseRun,
): ImportResolution {
  const moduleSegments = segments.filter((segment) => segment !== 'self' && segment !== '*');
  for (let end = moduleSegments.length; end >= 1; end -= 1) {
    const target = moduleFileOf(crateRoot, moduleSegments.slice(0, end), run);
    if (target !== undefined) return { kind: 'file', targetPath: target };
  }
  return { kind: 'unresolved' };
}

function moduleFileOf(
  root: string,
  segments: readonly string[],
  run: ParseRun,
): string | undefined {
  const base = normalizeRepoPath([root, ...segments]);
  if (base === null) return undefined;

  const asFile = `${base}.rs`;
  if (run.hasFile(asFile)) return asFile;

  const asModule = normalizeRepoPath([base, 'mod.rs']);
  if (asModule !== null && run.hasFile(asModule)) return asModule;
  return undefined;
}

/** The entry file of a workspace member crate, when the snapshot holds one. */
function entryFileOf(packageRootPath: string, run: ParseRun): string | undefined {
  for (const name of ['src/lib.rs', 'src/main.rs', 'lib.rs', 'main.rs']) {
    const candidate = normalizeRepoPath([packageRootPath, ...name.split('/')]);
    if (candidate !== null && run.hasFile(candidate)) return candidate;
  }
  return undefined;
}

function joinPath(directory: string, name: string): string {
  return directory === '' ? name : `${directory}/${name}`;
}
