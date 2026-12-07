import { compareStrings } from './paths';
import type { BlastRadiusOptions, Graph } from './types';

function nodeKind(graph: Graph, key: string): unknown {
  return graph.getNodeAttribute(key, 'kind');
}

/** Every file node directly or transitively contained by a folder or package. */
function filesUnder(graph: Graph, root: string): string[] {
  const files: string[] = [];
  const stack = [root];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const key = stack.pop();
    if (key === undefined || seen.has(key)) continue;
    seen.add(key);
    if (nodeKind(graph, key) === 'file') {
      files.push(key);
      continue;
    }
    graph.forEachOutEdge(key, (_edge, attributes, _source, target) => {
      if (attributes.type === 'contains') stack.push(target);
    });
  }
  return files.sort(compareStrings);
}

/**
 * Files that directly or transitively import the selected file, or any file
 * inside the selected folder or package, following reversed `imports` edges
 * only. The seeds are always part of the result; `maxDepth` counts import hops,
 * so 0 returns only the seed files and 1 adds the direct importers.
 */
export function blastRadius(
  graph: Graph,
  seed: string,
  options: BlastRadiusOptions = {},
): string[] {
  if (!graph.hasNode(seed)) return [];

  const maxDepth = Math.max(0, options.maxDepth ?? Number.POSITIVE_INFINITY);
  const seeds = nodeKind(graph, seed) === 'file' ? [seed] : filesUnder(graph, seed);

  const reached = new Set(seeds);
  const queue: Array<{ key: string; depth: number }> = seeds.map((key) => ({ key, depth: 0 }));

  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    if (current === undefined || current.depth >= maxDepth) continue;

    graph.forEachInEdge(current.key, (_edge, attributes, source) => {
      if (attributes.type !== 'imports') return;
      if (reached.has(source)) return;
      reached.add(source);
      queue.push({ key: source, depth: current.depth + 1 });
    });
  }

  return [...reached].sort(compareStrings);
}
