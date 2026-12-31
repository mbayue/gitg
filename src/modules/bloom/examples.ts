import type { ParsedGraph } from '@/modules/graph';
import { type Bloom, growBloom } from './lib/bloom';

/**
 * Example repositories, small enough to download with the home page. This is
 * its own entry point, so that only the home page has the data.
 *
 * `examples.json` is written by `scripts/grow-examples.ts`.
 */
export interface Example {
  /** `owner/repo`. */
  readonly name: string;
  readonly folders: readonly string[];
  /** Pairs: a folder, and how many of the next files are directly in it. */
  readonly runs: readonly number[];
  /** Lines of code of each file. */
  readonly lines: readonly number[];
  /** For each file, how many files it imports, and then each of those. */
  readonly imports: readonly number[];
}

/** Downloads the examples, on their own and only once. */
export const loadExamples = async (): Promise<readonly Example[]> =>
  (await import('./examples.json')).default;

/** A petal is as long as the logarithm of its lines, so two digits are enough. */
const rounded = (lines: number): number => {
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, lines))) - 1);
  return Math.round(lines / unit) * unit;
};

export function packExample(bloom: Bloom, name: string): Example {
  const folders: string[] = [];
  const places = new Map<string, number>();
  const runs: number[] = [];
  for (const { path } of bloom.files) {
    const folder = path.slice(0, Math.max(0, path.lastIndexOf('/')));
    let place = places.get(folder);
    if (place === undefined) {
      place = folders.push(folder) - 1;
      places.set(folder, place);
    }
    if (runs.at(-2) === place) runs.push((runs.pop() ?? 0) + 1);
    else runs.push(place, 1);
  }
  return {
    name,
    folders,
    runs,
    lines: bloom.files.map(({ lines }) => rounded(lines ?? 0)),
    imports: bloom.imports.flatMap((targets) => [targets.length, ...targets]),
  };
}

/** Grows an example. Its files have numbers for names. */
export function growExample({ name, folders, runs, lines, imports }: Example): Bloom {
  const keys: string[] = [];
  for (let run = 0; run < runs.length; run += 2) {
    const folder = folders[runs[run] ?? 0];
    for (let left = runs[run + 1] ?? 0; left > 0; left -= 1) {
      const file = String(keys.length).padStart(5, '0');
      keys.push(folder === '' ? file : `${folder}/${file}`);
    }
  }
  const edges: ParsedGraph['edges'][number][] = [];
  let at = 0;
  for (const source of keys) {
    const end = at + 1 + (imports[at] ?? 0);
    for (at += 1; at < end; at += 1) {
      const target = keys[imports[at] ?? -1];
      if (target === undefined) continue;
      edges.push({ key: String(edges.length), source, target, attributes: { type: 'imports' } });
    }
  }
  const nodes = keys.map((path, file) => ({
    key: path,
    attributes: {
      kind: 'file' as const,
      path,
      label: path,
      fileClass: 'source' as const,
      metrics: {
        path,
        loc: lines[file] ?? 0,
        importCount: 0,
        exportCount: 0,
        complexityScore: 0,
      },
    },
  }));
  return growBloom({ analysisId: '', sha: '', truncated: false, nodes, edges }, name);
}
