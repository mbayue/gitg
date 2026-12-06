import type { RawImportKind } from './extract-js';
import { compareStrings, directorySegments } from './paths';
import type { ImportResolution } from './types';

const STANDARD_ROOTS = ['src/main/java', 'src/test/java'] as const;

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
export function createJavaResolutionContext(paths: readonly string[]): JavaResolutionContext {
  const files = new Set(paths);
  const roots = new Set<string>(STANDARD_ROOTS);
  const javaDirectories = new Set<string>();
  const ownRoots = new Map<string, string>();
  let sortedRoots: readonly string[] | undefined;

  for (const path of paths) {
    if (!path.endsWith('.java')) continue;
    addJavaDirectories(path, javaDirectories);
    addStandardRoot(path, roots);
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
      const candidate = root === '' ? relative : `${root}/${relative}`;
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

  const packageDirectory = (fromPath: string, segments: readonly string[]): string | undefined => {
    if (segments.length === 0) return undefined;
    return findUnderRoot(fromPath, segments.join('/'), (candidate) =>
      javaDirectories.has(candidate),
    );
  };

  const resolve = (fromPath: string, specifier: string, kind: RawImportKind): ImportResolution => {
    if (kind === 'package') {
      const directory = directorySegments(fromPath).join('/');
      return javaDirectories.has(directory)
        ? { kind: 'directory', targetPath: directory }
        : { kind: 'unresolved' };
    }

    const segments = splitName(specifier);
    if (segments === undefined) return { kind: 'unresolved' };

    if (kind === 'wildcard') {
      const targetPath = packageDirectory(fromPath, segments);
      return targetPath === undefined
        ? external(specifier, specifier)
        : { kind: 'directory', targetPath };
    }

    if (kind === 'static') {
      const targetPath = classFile(fromPath, segments.slice(0, -1));
      return targetPath === undefined
        ? external(segments.slice(0, -2).join('.'), specifier)
        : { kind: 'file', targetPath };
    }

    const targetPath = classFile(fromPath, segments);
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
    roots.add(root);
    ownRoots.set(path, root);
    sortedRoots = undefined;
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
    current = current === '' ? segment : `${current}/${segment}`;
    directories.add(current);
  }
}

function addStandardRoot(path: string, roots: Set<string>): void {
  for (const standard of STANDARD_ROOTS) {
    if (path.startsWith(`${standard}/`)) {
      roots.add(standard);
      continue;
    }
    const marker = `/${standard}/`;
    const index = path.indexOf(marker);
    if (index >= 0) roots.add(path.slice(0, index + marker.length - 1));
  }
}
