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

/** The single `contains` parent of every contained node. */
function containmentParents(graph: Graph): Map<string, string> {
  const parents = new Map<string, string>();
  graph.forEachEdge((_edge, attributes, source, target) => {
    if (attributes.type === 'contains') parents.set(target, source);
  });
  return parents;
}

/** The node keys an `imports` edge ever targets (file, folder, package or repo). */
function importTargets(graph: Graph): Set<string> {
  const targets = new Set<string>();
  graph.forEachEdge((_edge, attributes, _source, target) => {
    if (attributes.type === 'imports') targets.add(target);
  });
  return targets;
}

/**
 * For every file, the containment ancestors that are `imports` targets. Go and
 * Java import directories and workspace imports can target a package without an
 * entry file, so reaching a file must also pull in the importers of those
 * ancestors. Precomputed once per call so the walk never scans them per node.
 */
function importsTargetAncestors(
  graph: Graph,
  parents: ReadonlyMap<string, string>,
  targets: ReadonlySet<string>,
): Map<string, string[]> {
  const ancestorsByFile = new Map<string, string[]>();
  graph.forEachNode((key, attributes) => {
    if (attributes.kind !== 'file') return;
    const ancestors: string[] = [];
    const seen = new Set<string>([key]);
    let current = parents.get(key);
    while (current !== undefined && !seen.has(current)) {
      seen.add(current);
      if (targets.has(current)) ancestors.push(current);
      current = parents.get(current);
    }
    if (ancestors.length > 0) ancestorsByFile.set(key, ancestors);
  });
  return ancestorsByFile;
}

/**
 * Files that directly or transitively import the selected file, or any file
 * inside the selected folder or package, following reversed `imports` edges.
 * Reaching a file also credits the importers of every containment ancestor that
 * is itself an `imports` target, and a folder or package seed credits its own
 * importers. Those count as one hop. The seeds are always part of the result;
 * `maxDepth` counts import hops, so 0 returns only the seed files.
 */
export function blastRadius(
  graph: Graph,
  seed: string,
  options: BlastRadiusOptions = {},
): string[] {
  if (!graph.hasNode(seed)) return [];

  const maxDepth = Math.max(0, options.maxDepth ?? Number.POSITIVE_INFINITY);
  const seedIsFile = nodeKind(graph, seed) === 'file';
  const seeds = seedIsFile ? [seed] : filesUnder(graph, seed);

  const reached = new Set(seeds);
  const queue: Array<{ key: string; depth: number }> = seeds.map((key) => ({ key, depth: 0 }));
  // A folder or package seed expands at depth 0 to credit its direct importers.
  if (!seedIsFile) queue.push({ key: seed, depth: 0 });

  const ancestorTargets = importsTargetAncestors(
    graph,
    containmentParents(graph),
    importTargets(graph),
  );

  const enqueueImportersOf = (node: string, depth: number): void => {
    graph.forEachInEdge(node, (_edge, attributes, source) => {
      if (attributes.type !== 'imports') return;
      if (reached.has(source)) return;
      reached.add(source);
      queue.push({ key: source, depth: depth + 1 });
    });
  };

  // Ancestors are shared by many files; expanding each one's in-edges once
  // keeps the walk linear instead of scanning a popular folder N times. BFS
  // visits shallower depths first, so the first expansion is the closest hop.
  const expandedAncestors = new Set<string>();

  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    if (current === undefined || current.depth >= maxDepth) continue;

    enqueueImportersOf(current.key, current.depth);
    for (const ancestor of ancestorTargets.get(current.key) ?? []) {
      if (expandedAncestors.has(ancestor)) continue;
      expandedAncestors.add(ancestor);
      enqueueImportersOf(ancestor, current.depth);
    }
  }

  return [...reached].sort(compareStrings);
}
