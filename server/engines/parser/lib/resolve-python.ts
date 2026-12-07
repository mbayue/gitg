import { baseName, compareStrings, directorySegments, joinPath } from './paths';
import type { ParseRun } from './run';
import type { ImportResolution } from './types';

const MAX_SOURCE_ROOTS = 100;
const MAX_ABSOLUTE_SEGMENTS = 64;
const INIT_MODULE = '__init__.py';

export interface PythonResolutionContext {
  readonly roots: readonly string[];
  /** The roots as a set, so a relative import can tell whether its directory is a source root. */
  readonly rootSet: ReadonlySet<string>;
  readonly hasFile: (path: string) => boolean;
  /** Every directory present in the snapshot, so a missing prefix stops a walk at once. */
  readonly directories: ReadonlySet<string>;
  /** Absolute specifier to its resolution; absolute results do not depend on the importer. */
  readonly absoluteCache: Map<string, ImportResolution>;
}

/**
 * Absolute imports are tried against the repo root, `src/`, and every directory
 * that holds a `pyproject.toml` or `setup.py`, in that order. Project roots are
 * sorted so the root list is deterministic, and capped at 100.
 */
export function createPythonResolutionContext(
  paths: readonly string[],
  run: ParseRun,
): PythonResolutionContext {
  const projectRoots = new Set<string>();
  const directories = new Set<string>(['']);
  for (const path of paths) {
    const name = baseName(path);
    if (name === 'pyproject.toml' || name === 'setup.py') {
      projectRoots.add(directorySegments(path).join('/'));
    }
    const segments = path.split('/');
    let directory = '';
    for (let index = 0; index < segments.length - 1; index += 1) {
      directory = joinPath(directory, segments[index] ?? '');
      directories.add(directory);
    }
  }

  const roots: string[] = ['', 'src'];
  const seen = new Set(roots);
  for (const root of [...projectRoots].sort(compareStrings)) {
    if (seen.has(root)) continue;
    if (roots.length >= MAX_SOURCE_ROOTS) {
      run.cap(null, 'source_roots_capped');
      break;
    }
    seen.add(root);
    roots.push(root);
  }

  return {
    roots,
    rootSet: new Set(roots),
    hasFile: (path) => run.hasFile(path),
    directories,
    absoluteCache: new Map<string, ImportResolution>(),
  };
}

export function resolvePythonImport(
  fromPath: string,
  specifier: string,
  context: PythonResolutionContext,
  implicitModule = false,
): ImportResolution {
  if (specifier.startsWith('.')) {
    return resolveRelative(fromPath, specifier, context, implicitModule);
  }

  const cached = context.absoluteCache.get(specifier);
  if (cached !== undefined) return cached;

  const segments = specifier.split('.');
  let resolution: ImportResolution = { kind: 'unresolved' };
  if (segments.length <= MAX_ABSOLUTE_SEGMENTS && !segments.some((segment) => segment === '')) {
    resolution = resolveAbsolute(segments, context);
  }
  context.absoluteCache.set(specifier, resolution);
  return resolution;
}

/**
 * The longest module path wins across every source root. Each root walks the
 * segments once and stops at the first missing directory, so a hostile
 * specifier costs O(roots) directory lookups, not one path probe per prefix.
 */
function resolveAbsolute(
  segments: readonly string[],
  context: PythonResolutionContext,
): ImportResolution {
  let bestDepth = 0;
  let best: ImportResolution | undefined;

  for (const root of context.roots) {
    let directory = root;
    for (let index = 0; index < segments.length; index += 1) {
      const modulePath = joinPath(directory, segments[index] ?? '');
      const candidate = moduleFileAt(modulePath, context);
      if (candidate !== undefined && index + 1 > bestDepth) {
        bestDepth = index + 1;
        best = candidate;
      }
      if (!context.directories.has(modulePath)) break;
      directory = modulePath;
    }
  }

  return best ?? { kind: 'external', packageName: segments[0] ?? '' };
}

function moduleFileAt(
  modulePath: string,
  context: PythonResolutionContext,
): ImportResolution | undefined {
  // A regular package (`foo/__init__.py`) wins over a same-named module (`foo.py`).
  const init = joinPath(modulePath, INIT_MODULE);
  if (context.hasFile(init)) return { kind: 'file', targetPath: init };

  const source = `${modulePath}.py`;
  if (context.hasFile(source)) return { kind: 'file', targetPath: source };
  return undefined;
}

function resolveRelative(
  fromPath: string,
  specifier: string,
  context: PythonResolutionContext,
  implicitModule: boolean,
): ImportResolution {
  const directory = directorySegments(fromPath).join('/');
  // A file directly at a source root without `__init__.py` is not part of a
  // package, so a relative import there has no package to resolve against.
  if (context.rootSet.has(directory) && !context.hasFile(joinPath(directory, INIT_MODULE))) {
    return { kind: 'unresolved' };
  }

  let dots = 0;
  while (specifier[dots] === '.') dots += 1;

  const rest = specifier.slice(dots);
  const segments = rest === '' ? [] : rest.split('.');
  if (segments.some((segment) => segment === '')) return { kind: 'unresolved' };

  const base = directorySegments(fromPath);
  for (let level = 1; level < dots; level += 1) {
    if (base.length === 0) return { kind: 'unresolved' };
    base.pop();
  }

  // `from . import name`: the name may be a submodule (pkg/name.py) or a name
  // the package's own `__init__.py` exports, so fall back to it. An explicit
  // `from .missing import value` names a module, so it never falls back.
  return (
    moduleFile(base, segments, context) ??
    (implicitModule ? moduleFile(base, [], context) : undefined) ?? { kind: 'unresolved' }
  );
}

function moduleFile(
  base: readonly string[],
  segments: readonly string[],
  context: PythonResolutionContext,
): ImportResolution | undefined {
  const modulePath = [...base, ...segments].join('/');

  // A regular package (`foo/__init__.py`) wins over a same-named module (`foo.py`).
  const init = joinPath(modulePath, INIT_MODULE);
  if (context.hasFile(init)) return { kind: 'file', targetPath: init };

  if (segments.length > 0) {
    const source = `${modulePath}.py`;
    if (context.hasFile(source)) return { kind: 'file', targetPath: source };
  }

  return undefined;
}
