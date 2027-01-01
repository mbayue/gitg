import type { FileChange, RepositoryChanges } from '@/api/contracts';
import type { Bloom, PetalChange } from '@/modules/bloom';
import type { ParsedGraph } from '@/modules/graph';

/**
 * What is different between two commits, as `Bloom` and the words beside it show
 * it. Everything here is pure; `modules/api` reads the comparison.
 */

/** A file that only the other commit has, drawn as a fallen petal. */
export interface FallenFile {
  readonly path: string;
  /**
   * A file that still is where this one was, to tell its flower. `null` when none is: a file
   * of another folder would put it in a flower it was never in.
   */
  readonly near: number | null;
}

/** A comparison, for the files that are in the open `Bloom`. */
export interface BloomChanges {
  /** The same for every reload of the same two commits. */
  readonly key: string;
  readonly changeOf: ReadonlyMap<number, PetalChange>;
  /** Where a moved file was before. */
  readonly movedFrom: ReadonlyMap<number, string>;
  readonly fallen: readonly FallenFile[];
}

const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** One file for each folder: the first one directly in it, or else the first one below it. */
function firstFileOfFolders(bloom: Bloom): ReadonlyMap<string, number> {
  const first = new Map<string, number>();
  bloom.files.forEach(({ path }, file) => {
    const folder = parentOf(path);
    if (!first.has(folder)) first.set(folder, file);
  });
  bloom.files.forEach(({ path }, file) => {
    for (let folder = parentOf(path); folder !== ''; ) {
      folder = parentOf(folder);
      // The folders above it have one already, from the same file or an earlier one.
      if (folder === '' || first.has(folder)) break;
      first.set(folder, file);
    }
  });
  return first;
}

/** A changed file that the `Analysis` does not have is left out, because nothing can show it. */
export function readChanges(bloom: Bloom, changes: RepositoryChanges): BloomChanges {
  const changeOf = new Map<number, PetalChange>();
  const movedFrom = new Map<number, string>();
  const fallen: FallenFile[] = [];
  const firstFile = firstFileOfFolders(bloom);
  for (const { path, change, from } of changes.files) {
    if (change === 'removed') {
      let folder = parentOf(path);
      while (folder !== '' && !firstFile.has(folder)) folder = parentOf(folder);
      fallen.push({ path, near: firstFile.get(folder) ?? null });
      continue;
    }
    const file = bloom.fileByKey(`file:${path}`);
    if (file === undefined) continue;
    changeOf.set(file, change);
    if (from !== null) movedFrom.set(file, from);
  }
  return { key: `${changes.from}..${changes.head}`, changeOf, movedFrom, fallen };
}

/** How many files there are of each change, in some files of the `Bloom`. */
export function countChanges(
  { changeOf }: BloomChanges,
  files: readonly number[],
  fallen: number,
): Readonly<Record<FileChange, number>> {
  const counts = { new: 0, edited: 0, moved: 0, removed: fallen };
  for (const file of files) {
    const change = changeOf.get(file);
    if (change !== undefined) counts[change] += 1;
  }
  return counts;
}

const NUMBER_FORMAT = new Intl.NumberFormat();
const ORDER = ['new', 'edited', 'moved', 'removed'] as const;

/** `117 new, 129 edited and 2 removed`; empty when there is nothing. */
export function countWords(counts: Readonly<Record<FileChange, number>>): string {
  const parts = ORDER.filter((change) => counts[change] > 0).map(
    (change) => `${NUMBER_FORMAT.format(counts[change])} ${change}`,
  );
  const last = parts.pop();
  if (last === undefined) return '';
  return parts.length === 0 ? last : `${parts.join(', ')} and ${last}`;
}

/** Every `Import` of a file, as text that is the same in both graphs. */
function importsOf(graph: ParsedGraph, nameOf: (key: string) => string): ReadonlySet<string> {
  const imports = new Set<string>();
  for (const { source, target, attributes } of graph.edges) {
    if (attributes.type === 'imports') imports.add(`${nameOf(source)}\n${nameOf(target)}`);
  }
  return imports;
}

/** How many `Import`s are new or gone. One between files that only moved is neither. */
export function compareImports(
  before: ParsedGraph,
  after: ParsedGraph,
  changes: RepositoryChanges,
): { readonly added: number; readonly gone: number } {
  const movedTo = new Map<string, string>(
    changes.files.flatMap(({ path, from }) =>
      from === null ? [] : [[`file:${from}`, `file:${path}`] as const],
    ),
  );
  const old = importsOf(before, (key) => movedTo.get(key) ?? key);
  const now = importsOf(after, (key) => key);
  const countMissing = (from: ReadonlySet<string>, other: ReadonlySet<string>): number =>
    [...from].filter((entry) => !other.has(entry)).length;
  return { added: countMissing(now, old), gone: countMissing(old, now) };
}
