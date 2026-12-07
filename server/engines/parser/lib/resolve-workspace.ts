import { joinPath, normalizeRepoPath } from './paths';
import type { ImportResolution } from './types';
import { isRecord } from './values';

export interface WorkspaceEntry {
  readonly packageRootPath: string;
  readonly exports?: unknown;
  readonly module?: unknown;
  readonly main?: unknown;
  readonly types?: unknown;
}

/** Finds a file for a base path, trying the extension candidates in order. */
export type FileFinder = (base: string) => string | undefined;

const CONDITIONS: ReadonlySet<string> = new Set(['types', 'import', 'default']);
const MAX_NESTING = 16;
const MAX_TARGETS_PER_KEY = 20;

/** Resolved target per package entry and subpath, so repeated imports reuse one search. */
const RESOLVED_TARGETS = new WeakMap<WorkspaceEntry, Map<string, string | undefined>>();

interface ExportPattern {
  readonly key: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly target: unknown;
}

/** An `exports` field parsed once per package: exact keys plus its single-`*` patterns. */
interface ExportIndex {
  readonly exact: Map<string, unknown>;
  readonly patterns: readonly ExportPattern[];
}

const EXPORT_INDEX = new WeakMap<WorkspaceEntry, ExportIndex | null>();

/**
 * `subpath` is `.` for the bare package name, or `./sub/path` for a subpath.
 * When `exports` names an entry that is not in the snapshot (typically a build
 * output such as `./dist/index.js`), fall back to the package fields and, for
 * `.`, `src/index.*` and `index.*`, so the source still links.
 */
export function resolveWorkspaceImport(
  entry: WorkspaceEntry,
  subpath: string,
  findFile: FileFinder,
): ImportResolution {
  let cache = RESOLVED_TARGETS.get(entry);
  if (cache === undefined) {
    cache = new Map<string, string | undefined>();
    RESOLVED_TARGETS.set(entry, cache);
  }

  let targetPath = cache.get(subpath);
  if (!cache.has(subpath)) {
    if (entry.exports === undefined) {
      targetPath = resolveUnexported(entry, subpath, findFile);
    } else {
      const exported = resolveExported(entry, subpath, findFile);
      // A listed subpath whose target is absent from the snapshot still links to
      // the package source; anything else `exports` blocks stays at the root.
      targetPath =
        exported.path ??
        (exported.matched && exported.attempted
          ? resolveUnexported(entry, subpath, findFile)
          : undefined);
    }
    cache.set(subpath, targetPath);
  }

  return targetPath === undefined
    ? { kind: 'workspace', packageRootPath: entry.packageRootPath }
    : { kind: 'workspace', packageRootPath: entry.packageRootPath, targetPath };
}

function resolveUnexported(
  entry: WorkspaceEntry,
  subpath: string,
  findFile: FileFinder,
): string | undefined {
  if (subpath !== '.') return resolveRelative(entry.packageRootPath, subpath, undefined, findFile);

  for (const field of [entry.module, entry.main, entry.types]) {
    if (typeof field !== 'string') continue;
    const relative = field.startsWith('./') ? field : `./${field}`;
    const found = resolveRelative(entry.packageRootPath, relative, undefined, findFile);
    if (found !== undefined) return found;
  }
  for (const folder of ['src/index', 'index']) {
    const found = findFile(joinPath(entry.packageRootPath, folder));
    if (found !== undefined) return found;
  }
  return undefined;
}

interface ExportedResolution {
  readonly matched: boolean;
  readonly attempted: boolean;
  readonly path: string | undefined;
}

interface TargetResolution {
  readonly attempted: boolean;
  readonly path: string | undefined;
}

function resolveExported(
  entry: WorkspaceEntry,
  subpath: string,
  findFile: FileFinder,
): ExportedResolution {
  const index = exportIndex(entry);
  if (index === undefined) return { matched: false, attempted: false, path: undefined };

  if (index.exact.has(subpath)) {
    const target = resolveTarget(entry, index.exact.get(subpath), undefined, findFile, 0);
    return { matched: true, attempted: target.attempted, path: target.path };
  }

  let best: ExportPattern | undefined;
  for (const pattern of index.patterns) {
    if (subpath.length < pattern.prefix.length + pattern.suffix.length) continue;
    if (!subpath.startsWith(pattern.prefix) || !subpath.endsWith(pattern.suffix)) continue;
    if (
      best === undefined ||
      pattern.prefix.length > best.prefix.length ||
      (pattern.prefix.length === best.prefix.length && pattern.key.length > best.key.length)
    ) {
      best = pattern;
    }
  }
  if (best === undefined) return { matched: false, attempted: false, path: undefined };

  const star = subpath.slice(best.prefix.length, subpath.length - best.suffix.length);
  const target = resolveTarget(entry, best.target, star, findFile, 0);
  return { matched: true, attempted: target.attempted, path: target.path };
}

/** Builds and caches the exact-key map and single-`*` pattern list once per package entry. */
function exportIndex(entry: WorkspaceEntry): ExportIndex | undefined {
  if (!EXPORT_INDEX.has(entry)) EXPORT_INDEX.set(entry, buildExportIndex(entry.exports));
  return EXPORT_INDEX.get(entry) ?? undefined;
}

function buildExportIndex(exports: unknown): ExportIndex | null {
  const map = exportsMap(exports);
  if (map === undefined) return null;

  const patterns: ExportPattern[] = [];
  for (const [key, target] of map) {
    const star = key.indexOf('*');
    if (star < 0 || key.indexOf('*', star + 1) >= 0) continue;
    patterns.push({ key, prefix: key.slice(0, star), suffix: key.slice(star + 1), target });
  }
  return { exact: map, patterns };
}

function exportsMap(exports: unknown): Map<string, unknown> | undefined {
  if (typeof exports === 'string' || Array.isArray(exports)) {
    return new Map([['.', exports]]);
  }
  if (!isRecord(exports)) return undefined;

  const entries = Object.entries(exports);
  if (entries.length === 0) return undefined;
  if (!entries.some(([key]) => key.startsWith('.'))) return new Map([['.', exports]]);
  return new Map(entries.filter(([key]) => key.startsWith('.')));
}

function resolveTarget(
  entry: WorkspaceEntry,
  target: unknown,
  star: string | undefined,
  findFile: FileFinder,
  depth: number,
): TargetResolution {
  if (depth > MAX_NESTING) return { attempted: false, path: undefined };
  if (typeof target === 'string') {
    return {
      attempted: true,
      path: resolveRelative(entry.packageRootPath, target, star, findFile),
    };
  }
  if (Array.isArray(target)) {
    let attempted = false;
    for (const item of target.slice(0, MAX_TARGETS_PER_KEY)) {
      const found = resolveTarget(entry, item, star, findFile, depth + 1);
      attempted = attempted || found.attempted;
      if (found.path !== undefined) return { attempted: true, path: found.path };
    }
    return { attempted, path: undefined };
  }
  if (isRecord(target)) {
    let attempted = false;
    for (const [condition, value] of Object.entries(target)) {
      if (!CONDITIONS.has(condition)) continue;
      const found = resolveTarget(entry, value, star, findFile, depth + 1);
      attempted = attempted || found.attempted;
      if (found.path !== undefined) return { attempted: true, path: found.path };
    }
    return { attempted, path: undefined };
  }
  return { attempted: false, path: undefined };
}

function resolveRelative(
  packageRootPath: string,
  target: string,
  star: string | undefined,
  findFile: FileFinder,
): string | undefined {
  if (!target.startsWith('./')) return undefined;
  if (star === undefined && target.includes('*')) return undefined;
  const replaced = star === undefined ? target : target.split('*').join(star);
  const segments = replaced.slice(2).split('/');
  if (segments.includes('..')) return undefined;

  const root = packageRootPath === '' ? [] : packageRootPath.split('/');
  const base = normalizeRepoPath([...root, ...segments]);
  return base === null ? undefined : findFile(base);
}
