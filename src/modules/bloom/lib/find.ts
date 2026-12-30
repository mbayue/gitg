import { type Bloom, linkCount } from './bloom';

export interface FoundFiles {
  /** Folders whose own name matches, shortest path first. */
  readonly folders: readonly { readonly path: string; readonly files: number }[];
  /** Best matches first. */
  readonly files: readonly number[];
}

/** A shorter text matches too much of a large `Repository` to be useful. */
const MIN_QUERY = 2;

export const isQuery = (text: string): boolean => text.trim().length >= MIN_QUERY;

/** Finds files and folders by name or path. File names come before paths. */
export function findFiles(bloom: Bloom, text: string): FoundFiles {
  if (!isQuery(text)) return { folders: [], files: [] };
  const query = text.trim().toLowerCase();
  const rank = (file: number): number => {
    const entry = bloom.files[file];
    if (entry === undefined) return 4;
    const name = entry.name.toLowerCase();
    if (name === query || entry.path.toLowerCase() === query) return 0;
    if (name.startsWith(query)) return 1;
    return name.includes(query) ? 2 : 3;
  };
  const files: number[] = [];
  const folders = new Map<string, number>();
  bloom.files.forEach((file, index) => {
    const path = file.path.toLowerCase();
    if (path.includes(query)) files.push(index);
    // Lower-casing can change the length of some text, so match each segment.
    const segments = file.path.split('/');
    for (let depth = 1; depth < segments.length; depth += 1) {
      const folder = segments.slice(0, depth).join('/');
      const lower = folder.toLowerCase();
      if (!segments[depth - 1]?.toLowerCase().includes(query) && lower !== query) continue;
      folders.set(folder, (folders.get(folder) ?? 0) + 1);
    }
  });
  const ranks = new Map(files.map((file) => [file, rank(file)]));
  files.sort(
    (a, b) =>
      (ranks.get(a) ?? 0) - (ranks.get(b) ?? 0) ||
      linkCount(bloom, b) - linkCount(bloom, a) ||
      a - b,
  );
  return {
    files,
    folders: [...folders]
      .map(([path, count]) => ({ path, files: count }))
      .sort((a, b) => a.path.length - b.path.length || (a.path < b.path ? -1 : 1)),
  };
}
