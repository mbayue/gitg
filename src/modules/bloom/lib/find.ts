import { type Bloom, linkCount } from './bloom';
import { byText } from './files';

export interface FoundFiles {
  /** Folders whose own name or path matches, shortest path first. */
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
  bloom.files.forEach((file, index) => {
    if (file.path.toLowerCase().includes(query)) files.push(index);
  });
  const folderQuery = query.replace(/\/+$/, '');
  const hasSlash = folderQuery.includes('/');
  const folders: { path: string; files: number }[] = [];
  if (folderQuery.length > 0) {
    for (const folder of bloom.folders) {
      if (hasSlash) {
        const lower = folder.path.toLowerCase();
        const slash = lower.lastIndexOf('/');
        const parent = slash < 0 ? '' : lower.slice(0, slash);
        if (!lower.includes(folderQuery) || parent.includes(folderQuery)) continue;
      } else if (!folder.name.toLowerCase().includes(folderQuery)) {
        continue;
      }
      folders.push({ path: folder.path, files: folder.files });
    }
  }
  const ranks = new Map(files.map((file) => [file, rank(file)]));
  files.sort(
    (a, b) =>
      (ranks.get(a) ?? 0) - (ranks.get(b) ?? 0) ||
      linkCount(bloom, b) - linkCount(bloom, a) ||
      a - b,
  );
  folders.sort((a, b) => a.path.length - b.path.length || byText(a.path, b.path));
  return { files, folders };
}
