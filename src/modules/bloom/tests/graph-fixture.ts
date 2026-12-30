import type { StoredGraphNode } from '@/api/contracts';
import { type ParsedGraph, parseGraphBody } from '@/modules/graph';

export interface FixtureFile {
  readonly path: string;
  readonly lines?: number;
  readonly fileClass?: string;
}

/** A stored `Graph` with these files, and imports given as pairs of paths. */
export function graphOf(
  files: readonly (string | FixtureFile)[],
  imports: readonly (readonly [string, string])[] = [],
  directories: readonly string[] = [],
): ParsedGraph {
  const nodes: StoredGraphNode[] = files.map((entry) => {
    const {
      path,
      lines = 100,
      fileClass = 'source',
    } = typeof entry === 'string' ? { path: entry } : entry;
    return {
      key: `file:${path}`,
      attributes: {
        kind: 'file',
        path,
        label: path.split('/').at(-1) ?? path,
        fileClass,
        metrics: { path, loc: lines, importCount: 0, exportCount: 0, complexityScore: 0 },
      },
    };
  });
  for (const path of directories) {
    nodes.push({ key: `folder:${path}`, attributes: { kind: 'folder', path, label: path } });
  }
  const keyOf = (path: string): string =>
    directories.includes(path) ? `folder:${path}` : `file:${path}`;
  return parseGraphBody({
    analysisId: '11111111-2222-4333-8444-555555555555',
    sha: 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678',
    truncated: false,
    graph: {
      options: {},
      attributes: {},
      nodes,
      edges: imports.map(([source, target], index) => ({
        key: `e${index}`,
        source: keyOf(source),
        target: keyOf(target),
        attributes: { type: 'imports' },
      })),
    },
  });
}

/** `count` files in one folder, each importing the next, so all of them are petals. */
export function chain(
  folder: string,
  count: number,
): { files: FixtureFile[]; imports: [string, string][] } {
  const files = Array.from({ length: count }, (_, index) => ({
    path: `${folder}/f${String(index).padStart(4, '0')}.ts`,
    lines: 10 + ((index * 37) % 900),
  }));
  const imports = files.flatMap((file, index): [string, string][] => {
    const next = files[index + 1];
    return next === undefined ? [] : [[file.path, next.path]];
  });
  return { files, imports };
}

/** Several chains as one `Graph`. */
export function graphOfChains(folders: Readonly<Record<string, number>>): ParsedGraph {
  const chains = Object.entries(folders).map(([folder, count]) => chain(folder, count));
  return graphOf(
    chains.flatMap((entry) => entry.files),
    chains.flatMap((entry) => entry.imports),
  );
}
