import { baseName, compareStrings, directorySegments } from './paths';
import type { ParseRun } from './run';
import type { ImportResolution } from './types';

const MAX_SOURCE_ROOTS = 100;
const MAX_ABSOLUTE_SEGMENTS = 64;
const INIT_MODULE = '__init__.py';

export interface PythonResolutionContext {
  readonly roots: readonly string[];
  readonly hasFile: (path: string) => boolean;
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
  for (const path of paths) {
    const name = baseName(path);
    if (name === 'pyproject.toml' || name === 'setup.py') {
      projectRoots.add(directorySegments(path).join('/'));
    }
  }

  const roots: string[] = ['', 'src'];
  const seen = new Set(roots);
  for (const root of [...projectRoots].sort(compareStrings)) {
    if (seen.has(root)) continue;
    if (roots.length >= MAX_SOURCE_ROOTS) {
      run.truncated = true;
      run.diagnose(null, 'source_roots_capped');
      break;
    }
    seen.add(root);
    roots.push(root);
  }

  return { roots, hasFile: (path) => run.hasFile(path) };
}

export function resolvePythonImport(
  fromPath: string,
  specifier: string,
  context: PythonResolutionContext,
): ImportResolution {
  if (specifier.startsWith('.')) return resolveRelative(fromPath, specifier, context);

  const segments = specifier.split('.');
  if (segments.length > MAX_ABSOLUTE_SEGMENTS) return { kind: 'unresolved' };
  if (segments.some((segment) => segment === '')) return { kind: 'unresolved' };

  // The longest existing module path wins, across every source root.
  for (let length = segments.length; length >= 1; length -= 1) {
    const module = segments.slice(0, length);
    for (const root of context.roots) {
      const resolution = moduleFile(root === '' ? [] : root.split('/'), module, context);
      if (resolution !== undefined) return resolution;
    }
  }

  return { kind: 'external', packageName: segments[0] ?? specifier };
}

function resolveRelative(
  fromPath: string,
  specifier: string,
  context: PythonResolutionContext,
): ImportResolution {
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

  // `from . import name`: the name may be a submodule (pkg/name.py) or a
  // name the package's own `__init__.py` exports, so fall back to it.
  return (
    moduleFile(base, segments, context) ?? moduleFile(base, [], context) ?? { kind: 'unresolved' }
  );
}

function moduleFile(
  base: readonly string[],
  segments: readonly string[],
  context: PythonResolutionContext,
): ImportResolution | undefined {
  const modulePath = [...base, ...segments].join('/');

  if (segments.length > 0) {
    const source = `${modulePath}.py`;
    if (context.hasFile(source)) return { kind: 'file', targetPath: source };
  }

  const init = modulePath === '' ? INIT_MODULE : `${modulePath}/${INIT_MODULE}`;
  if (context.hasFile(init)) return { kind: 'file', targetPath: init };

  return undefined;
}
