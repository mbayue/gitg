import type { RepositoryHistory } from '@/api/contracts';
import type { Bloom, CommitCounts } from '@/modules/bloom';

/**
 * Which files the last commits changed, as `Bloom` and the words beside it show it.
 * Everything here is pure; `modules/api` reads the history.
 */

export type HistoryCommit = RepositoryHistory['latest'][number];

/** The commits that changed one file. */
export interface FileCommits {
  readonly commits: number;
  readonly people: number;
  /** The newest of them, newest first. */
  readonly latest: readonly HistoryCommit[];
}

/** A history, for the files that are in the open `Bloom`. */
export interface BloomHistory extends CommitCounts {
  readonly ofFile: (file: number) => FileCommits;
}

const NO_COMMITS: FileCommits = { commits: 0, people: 0, latest: [] };

export function readHistory(bloom: Bloom, history: RepositoryHistory): BloomHistory {
  const files = new Map<number, RepositoryHistory['files'][number]>();
  for (const entry of history.files) {
    const file = bloom.fileByKey(`file:${entry.path}`);
    if (file !== undefined) files.set(file, entry);
  }
  return {
    key: `commits ${history.head}`,
    countOf: (file) => files.get(file)?.commits ?? 0,
    ofFile: (file) => {
      const entry = files.get(file);
      if (entry === undefined) return NO_COMMITS;
      const { commits, people } = entry;
      return { commits, people, latest: entry.latest.flatMap((at) => history.latest[at] ?? []) };
    },
  };
}

/** From here on a file changes often, and is more than simple. */
const OFTEN = 3;
const COMPLEX = 16;

/**
 * Files of this place that are complex and change often, the most of both first. Mistakes
 * are likely there. Tests are left out: they change along with what they test. So is what
 * is not lit up, when `only` says what is.
 */
export function findHotspots(
  bloom: Bloom,
  history: BloomHistory,
  files: readonly number[],
  only: ReadonlySet<number> | null,
): readonly number[] {
  return files
    .filter((file) => only === null || only.has(file))
    .flatMap((file) => {
      const { complexity = 0, fileClass } = bloom.files[file] ?? {};
      const commits = history.countOf(file);
      const isCode = fileClass === 'source' || fileClass === 'entry';
      return isCode && commits >= OFTEN && complexity >= COMPLEX
        ? [{ file, weight: commits * complexity }]
        : [];
    })
    .sort((a, b) => b.weight - a.weight || a.file - b.file)
    .map(({ file }) => file);
}
