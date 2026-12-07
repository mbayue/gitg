/** Repository-relative, `/`-separated paths. Returns `null` when a path climbs above the root. */
export function normalizeRepoPath(segments: readonly string[]): string | null {
  const out: string[] = [];
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(segment);
  }
  return out.join('/');
}

/** Joins a repo-relative directory with a relative path. Returns `null` for absolute paths or paths that climb above the root. */
export function joinRepoPath(directory: string, relative: string): string | null {
  if (relative.startsWith('/')) return null;
  return normalizeRepoPath([...directory.split('/'), ...relative.split('/')]);
}

export function directorySegments(path: string): string[] {
  const parts = path.split('/');
  parts.pop();
  return parts;
}

/** Joins a repo-relative directory with a relative name; the repo root is `''`. */
export function joinPath(directory: string, name: string): string {
  return directory === '' ? name : `${directory}/${name}`;
}

export function extensionOf(path: string): string {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot).toLowerCase();
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}
