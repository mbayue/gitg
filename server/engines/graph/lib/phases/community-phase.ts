import { UndirectedGraph } from 'graphology';
import louvain from 'graphology-communities-louvain';
import type { GraphBuildContext } from '../context';
import { compareStrings, fileNodeKey } from '../paths';

/**
 * Fixed seed for Louvain's random walk, so identical input yields identical
 * community ids in every process.
 */
const COMMUNITY_SEED = 0x9e3779b9;

/** Mulberry32: a tiny seeded PRNG returning floats in `[0, 1)`. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface ProjectedEdge {
  readonly source: string;
  readonly target: string;
  readonly weight: number;
}

/**
 * The undirected weighted projection of file-to-file `imports` edges: both
 * directions of an ordered pair are summed into one edge. Folder, package and
 * repo targets are not files and stay out of the projection.
 */
function projectFileImports(
  context: GraphBuildContext,
  fileKeys: readonly string[],
): ProjectedEdge[] {
  const files = new Set(fileKeys);
  const pairs = new Map<string, ProjectedEdge>();

  context.graph.forEachEdge((_edge, attributes, source, target) => {
    if (attributes.type !== 'imports') return;
    if (!files.has(source) || !files.has(target)) return;

    const [first, second] =
      compareStrings(source, target) <= 0 ? [source, target] : [target, source];
    const key = `${first}\u0000${second}`;
    const existing = pairs.get(key);
    const weight = attributes.weight ?? 1;
    if (existing === undefined) {
      pairs.set(key, { source: first, target: second, weight });
    } else {
      pairs.set(key, { ...existing, weight: existing.weight + weight });
    }
  });

  return [...pairs.entries()].sort(([a], [b]) => compareStrings(a, b)).map(([, edge]) => edge);
}

/**
 * Phase 4 — deterministic Louvain communities over the undirected weighted
 * projection of file-to-file `imports`. Nodes and edges enter the projection in
 * sorted order and Louvain gets a fixed seed, so the partition is stable across
 * runs and processes. Every file node, isolated ones included, receives an
 * integer community id; `communityCount` records how many there are.
 */
export function buildCommunityPhase(context: GraphBuildContext): void {
  const fileKeys = context.filePaths.map(fileNodeKey).sort(compareStrings);
  if (fileKeys.length === 0) {
    context.communityCount = 0;
    return;
  }

  const projection = new UndirectedGraph();
  for (const key of fileKeys) projection.addNode(key);

  for (const edge of projectFileImports(context, fileKeys)) {
    projection.addEdgeWithKey(`${edge.source}\u0000${edge.target}`, edge.source, edge.target, {
      weight: edge.weight,
    });
  }

  const result = louvain.detailed(projection, { rng: mulberry32(COMMUNITY_SEED) });
  for (const key of fileKeys) {
    const community = result.communities[key];
    if (typeof community === 'number' && context.graph.hasNode(key)) {
      context.graph.setNodeAttribute(key, 'community', community);
    }
  }
  context.communityCount = result.count;
}
