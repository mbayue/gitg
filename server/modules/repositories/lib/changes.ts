/**
 * What is different between the files of two commits. Git names the contents of a
 * file by their SHA, so the two lists are enough and no file is ever read.
 */

import type { CommitFile, CommitFiles } from './github-client';
import { isSafeRelativePath } from './schemas';
import { candidateRank, compareCandidateRanks, isNoisePath, MAX_FILES } from './tarball';

export const FILE_CHANGES = ['new', 'edited', 'moved', 'removed'] as const;
export type FileChange = (typeof FILE_CHANGES)[number];

export interface ChangedFile {
  /** Where the file is now, or where it was when it is removed. */
  readonly path: string;
  readonly change: FileChange;
  /** Where a moved file was before; `null` for every other change. */
  readonly from: string | null;
}

/** Keep full membership so a change in ranking alone never creates a deletion or addition. */
function visibleFiles(files: Map<string, string>): [string, string][] {
  const paths = [...files];
  if (paths.length <= MAX_FILES) return paths;
  return paths
    .map((entry) => ({ entry, rank: candidateRank(entry[0]) }))
    .sort((a, b) => compareCandidateRanks(a.rank, b.rank))
    .slice(0, MAX_FILES)
    .map((item) => item.entry);
}

/** The files a `Snapshot` would have, so that nothing is counted that gitg never shows. */
function eligibleFiles(files: readonly CommitFile[]): Map<string, string> {
  return new Map(
    files
      .filter(({ path }) => isSafeRelativePath(path) && !isNoisePath(path))
      .map(({ path, blob }) => [path, blob]),
  );
}

/** The files a `Snapshot` of one commit would have, from the paths of all of them. */
export function shownPaths(paths: readonly string[]): ReadonlySet<string> {
  return new Set(
    visibleFiles(eligibleFiles(paths.map((path) => ({ path, blob: '' })))).map(([path]) => path),
  );
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * A new file with the contents of a removed one has moved. When several have the
 * same contents, such as empty ones, a file goes with one of its own name first.
 */
function findMoves(
  added: readonly (readonly [path: string, blob: string])[],
  removed: readonly (readonly [path: string, blob: string])[],
): Map<string, string> {
  const left = new Map<string, Map<string, string[]>>();
  for (const [path, blob] of removed) {
    const names = left.get(blob) ?? new Map<string, string[]>();
    left.set(blob, names);
    const paths = names.get(nameOf(path)) ?? [];
    names.set(nameOf(path), paths);
    paths.push(path);
  }
  // `pop` takes from the end, and the first path should go first.
  for (const names of left.values()) for (const paths of names.values()) paths.reverse();

  const moves = new Map<string, string>();
  const take = (path: string, names: Map<string, string[]> | undefined, name: string): boolean => {
    const from = names?.get(name)?.pop();
    if (names === undefined || from === undefined) return false;
    if (names.get(name)?.length === 0) names.delete(name);
    moves.set(path, from);
    return true;
  };
  const renamed = added.filter(([path, blob]) => !take(path, left.get(blob), nameOf(path)));
  for (const [path, blob] of renamed) {
    const names = left.get(blob);
    const [name] = names?.keys() ?? [];
    if (name !== undefined) take(path, names, name);
  }
  return moves;
}

/**
 * Every changed file, sorted by path. A file that an incomplete list does not have
 * can still be there, so it is never called new, moved or removed because of that.
 */
export function compareFiles(
  before: CommitFiles,
  after: CommitFiles,
): { files: readonly ChangedFile[]; isComplete: boolean } {
  const old = eligibleFiles(before.files);
  const now = eligibleFiles(after.files);
  const current = visibleFiles(now);
  const previous = visibleFiles(old);
  // Pair moves across the visibility cutoff before choosing what to display.
  const added = before.isComplete ? [...now].filter(([path]) => !old.has(path)) : [];
  const removed = after.isComplete ? [...old].filter(([path]) => !now.has(path)) : [];
  const moves = findMoves(added, removed);
  const sources = new Set(moves.values());

  const changed: ChangedFile[] = [];
  for (const [path, blob] of current) {
    const was = old.get(path);
    if (was === undefined && before.isComplete) {
      const from = moves.get(path) ?? null;
      changed.push({ path, change: from === null ? 'new' : 'moved', from });
    } else if (was !== undefined && was !== blob) {
      changed.push({ path, change: 'edited', from: null });
    }
  }
  for (const [path] of previous) {
    if (after.isComplete && !now.has(path) && !sources.has(path)) {
      changed.push({ path, change: 'removed', from: null });
    }
  }
  return {
    isComplete:
      before.isComplete && after.isComplete && old.size <= MAX_FILES && now.size <= MAX_FILES,
    files: changed.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  };
}
