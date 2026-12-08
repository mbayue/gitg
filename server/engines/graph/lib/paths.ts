/** Deterministic repository-path helpers shared by the graph build phases. */

export function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function basename(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? path : path.slice(index + 1);
}

/** The parent directory of a path, or `null` for a top-level entry. */
export function dirname(path: string): string | null {
  const index = path.lastIndexOf('/');
  return index === -1 ? null : path.slice(0, index);
}

/** Every ancestor directory of a file, outermost first. */
export function ancestorDirectories(path: string): string[] {
  const segments = path.split('/');
  const directories: string[] = [];
  let current = '';
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index];
    if (segment === undefined) continue;
    current = current.length === 0 ? segment : `${current}/${segment}`;
    directories.push(current);
  }
  return directories;
}

/** All directories needed to contain the given files, sorted. */
export function collectDirectories(paths: Iterable<string>): string[] {
  const directories = new Set<string>();
  for (const path of paths) {
    for (const directory of ancestorDirectories(path)) directories.add(directory);
  }
  return [...directories].sort(compareStrings);
}

export function repoNodeKey(owner: string, name: string): string {
  return `repo:${owner}/${name}`;
}

export function folderNodeKey(directory: string): string {
  return `folder:${directory}`;
}

export function fileNodeKey(path: string): string {
  return `file:${path}`;
}

export function packageNodeKey(directory: string): string {
  return `package:${directory}`;
}

/**
 * NUL cannot appear in a repository path, so an edge key can never be made
 * ambiguous by a path that itself looks like `...->file:...` and merge two
 * different endpoint pairs.
 */
const EDGE_KEY_SEPARATOR = '\u0000';

export function containsEdgeKey(parent: string, child: string): string {
  return `contains:${parent}${EDGE_KEY_SEPARATOR}${child}`;
}

export function importsEdgeKey(source: string, target: string): string {
  return `imports:${source}${EDGE_KEY_SEPARATOR}${target}`;
}

export function dependsOnEdgeKey(source: string, target: string): string {
  return `depends_on:${source}${EDGE_KEY_SEPARATOR}${target}`;
}

/** The node key a directory owns: a `package` node when it holds a Package, else a `folder`. */
export function directoryNodeKey(directory: string, hasPackage: boolean): string {
  return hasPackage ? packageNodeKey(directory) : folderNodeKey(directory);
}
