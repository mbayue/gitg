import type { RawImportKind } from './imports';
import { compareStrings, directorySegments, joinPath } from './paths';
import type { ParseRun } from './run';
import type { ImportResolution } from './types';

const STANDARD_ROOTS = ['src/main/java', 'src/test/java'] as const;
const MAX_SOURCE_ROOTS = 100;
/** Nested types deeper than this are not searched, so one import's work stays bounded. */
const MAX_CLASS_PREFIX_SEGMENTS = 32;

export interface JavaResolutionContext {
  /** Records the source root a file's `package` line implies. */
  readonly addPackageDeclaration: (path: string, packageName: string) => void;
  readonly resolve: (fromPath: string, specifier: string, kind: RawImportKind) => ImportResolution;
}

/**
 * A Java import names either a class file (single-type, static, and static
 * wildcard imports) or a package directory (non-static wildcard and the file's
 * own package declaration). Classes are looked up under `src/main/java`,
 * `src/test/java`, prefixed forms such as `service/src/main/java`, and the
 * source root each file's `package` line implies.
 */
export function createJavaResolutionContext(
  paths: readonly string[],
  run: ParseRun,
): JavaResolutionContext {
  const files = new Set(paths);
  const roots = new Set<string>(STANDARD_ROOTS);
  const javaDirectories = new Set<string>();
  const ownRoots = new Map<string, string>();
  let sortedRoots: readonly string[] | undefined;

  const addRoot = (root: string): void => {
    if (roots.has(root)) return;
    if (roots.size >= MAX_SOURCE_ROOTS) {
      run.cap(null, 'source_roots_capped');
      return;
    }
    roots.add(root);
    sortedRoots = undefined;
  };

  for (const path of paths) {
    if (!path.endsWith('.java')) continue;
    addJavaDirectories(path, javaDirectories);
    const root = standardRootOf(path);
    if (root !== undefined) addRoot(root);
  }

  const rootList = (): readonly string[] => {
    sortedRoots ??= [...roots].sort(compareStrings);
    return sortedRoots;
  };

  /** Tries the file's own root first, then standard roots, then every detected root. */
  const findUnderRoot = (
    fromPath: string,
    relative: string,
    exists: (candidate: string) => boolean,
  ): string | undefined => {
    const tryRoot = (root: string): string | undefined => {
      const candidate = joinPath(root, relative);
      return exists(candidate) ? candidate : undefined;
    };

    const own = ownRoots.get(fromPath);
    if (own !== undefined) {
      const found = tryRoot(own);
      if (found !== undefined) return found;
    }
    for (const root of STANDARD_ROOTS) {
      if (root === own) continue;
      const found = tryRoot(root);
      if (found !== undefined) return found;
    }
    for (const root of rootList()) {
      if (root === own || root === 'src/main/java' || root === 'src/test/java') continue;
      const found = tryRoot(root);
      if (found !== undefined) return found;
    }
    return undefined;
  };

  const classFile = (fromPath: string, segments: readonly string[]): string | undefined => {
    if (segments.length === 0) return undefined;
    return findUnderRoot(fromPath, `${segments.join('/')}.java`, (candidate) =>
      files.has(candidate),
    );
  };

  /** The longest dotted prefix that names a class file, so nested types find their outer class. */
  const longestClassFile = (fromPath: string, segments: readonly string[]): string | undefined => {
    const floor = Math.max(1, segments.length - MAX_CLASS_PREFIX_SEGMENTS + 1);
    for (let end = segments.length; end >= floor; end -= 1) {
      const target = classFile(fromPath, segments.slice(0, end));
      if (target !== undefined) return target;
    }
    return undefined;
  };

  const packageDirectory = (fromPath: string, segments: readonly string[]): string | undefined => {
    if (segments.length === 0) return undefined;
    return findUnderRoot(fromPath, segments.join('/'), (candidate) =>
      javaDirectories.has(candidate),
    );
  };

  const resolve = (fromPath: string, specifier: string, kind: RawImportKind): ImportResolution => {
    const segments = splitName(specifier);
    if (segments === undefined) return { kind: 'unresolved' };

    if (kind === 'wildcard') {
      const directory = packageDirectory(fromPath, segments);
      if (directory !== undefined) return { kind: 'directory', targetPath: directory };
      const targetPath = classFile(fromPath, segments);
      return targetPath === undefined
        ? external(specifier, specifier)
        : { kind: 'file', targetPath };
    }

    if (kind === 'static') {
      const targetPath = longestClassFile(fromPath, segments.slice(0, -1));
      return targetPath === undefined
        ? external(segments.slice(0, -2).join('.'), specifier)
        : { kind: 'file', targetPath };
    }

    const targetPath = longestClassFile(fromPath, segments);
    return targetPath === undefined
      ? external(segments.slice(0, -1).join('.'), specifier)
      : { kind: 'file', targetPath };
  };

  const addPackageDeclaration = (path: string, packageName: string): void => {
    const packageSegments = splitName(packageName);
    if (packageSegments === undefined) return;

    const directory = directorySegments(path);
    if (directory.length < packageSegments.length) return;
    const offset = directory.length - packageSegments.length;
    for (let index = 0; index < packageSegments.length; index += 1) {
      if (directory[offset + index] !== packageSegments[index]) return;
    }

    const root = directory.slice(0, offset).join('/');
    addRoot(root);
    ownRoots.set(path, root);
  };

  return { addPackageDeclaration, resolve };
}

function external(packageName: string, fallback: string): ImportResolution {
  return { kind: 'external', packageName: packageName === '' ? fallback : packageName };
}

function splitName(specifier: string): string[] | undefined {
  if (specifier === '') return undefined;
  const segments = specifier.split('.');
  return segments.some((segment) => segment === '') ? undefined : segments;
}

function addJavaDirectories(path: string, directories: Set<string>): void {
  directories.add('');
  let current = '';
  for (const segment of directorySegments(path)) {
    current = joinPath(current, segment);
    directories.add(current);
  }
}

/** The source root a prefixed standard layout implies, such as `service/src/main/java`. */
function standardRootOf(path: string): string | undefined {
  for (const standard of STANDARD_ROOTS) {
    if (path.startsWith(`${standard}/`)) return standard;
    const marker = `/${standard}/`;
    const index = path.indexOf(marker);
    if (index >= 0) return path.slice(0, index + marker.length - 1);
  }
  return undefined;
}
