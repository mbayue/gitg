import type { StoredGraphNode } from '@/api/contracts';
import { neighborsOf, type ParsedGraph } from './data';

/**
 * `FocusGraph` stage directions (Spec #67): one composable direction names a
 * slice of the loaded `Graph`; the resolver here turns it into node ids
 * purely in the browser. Directions never carry facts — every id is read
 * from the stored snapshot, so a model-written direction cannot invent one
 * (ADR 0009). The workspace flies the camera to the result; table rows and
 * later `Answer component`s reuse the same resolver.
 */

export type FocusGraphDirection =
  | { readonly kind: 'hubs'; readonly limit?: number }
  | { readonly kind: 'blastRadius'; readonly nodeId?: string; readonly path?: string }
  | { readonly kind: 'package'; readonly name?: string; readonly path?: string }
  | { readonly kind: 'folder'; readonly path?: string }
  | { readonly kind: 'fileClass'; readonly fileClass: string }
  | { readonly kind: 'community'; readonly community: number }
  | { readonly kind: 'diagnostics' }
  | { readonly kind: 'isolated' };

export interface FocusGraphResult {
  readonly kind: FocusGraphDirection['kind'];
  readonly ids: readonly string[];
  /** Short human label for the focused slice; never a stored fact. */
  readonly label: string;
}

export interface FocusGraphOptions {
  /** Paths carrying diagnostics, by reference from the stored analysis. */
  readonly diagnosticPaths?: ReadonlySet<string>;
  readonly maxDepth?: number;
}

const DEFAULT_HUB_LIMIT = 10;

function findNode(graph: ParsedGraph, nodeId?: string, path?: string): StoredGraphNode | undefined {
  if (nodeId !== undefined) {
    const byKey = graph.nodes.find((node) => node.key === nodeId);
    if (byKey !== undefined) return byKey;
  }
  if (path !== undefined && path.length > 0) {
    const wanted = path.toLowerCase();
    return (
      graph.nodes.find((node) => node.attributes.path.toLowerCase() === wanted) ??
      graph.nodes.find((node) => node.attributes.label.toLowerCase() === wanted) ??
      graph.nodes.find((node) => node.attributes.path.toLowerCase().includes(wanted))
    );
  }
  return undefined;
}

/** Files contained under a folder/package node (`contains` descendants). */
function containedFileIds(graph: ParsedGraph, seedIds: readonly string[]): Set<string> {
  const children = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (edge.attributes.type !== 'contains') continue;
    const list = children.get(edge.source) ?? [];
    list.push(edge.target);
    children.set(edge.source, list);
  }
  const found = new Set<string>(seedIds);
  const queue = [...seedIds];
  while (queue.length > 0) {
    const current = queue.pop();
    if (current === undefined) break;
    for (const child of children.get(current) ?? []) {
      if (!found.has(child)) {
        found.add(child);
        queue.push(child);
      }
    }
  }
  return found;
}

/**
 * Blast radius of the seeds: the seeds plus every file that directly or
 * transitively imports them (reverse `imports` walk, depth-capped).
 */
export function blastRadiusIds(
  graph: ParsedGraph,
  seedIds: readonly string[],
  maxDepth = Number.POSITIVE_INFINITY,
): Set<string> {
  const importers = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (edge.attributes.type !== 'imports') continue;
    const list = importers.get(edge.target) ?? [];
    list.push(edge.source);
    importers.set(edge.target, list);
  }
  const found = new Set<string>(seedIds);
  let frontier = [...seedIds];
  let depth = 0;
  while (frontier.length > 0 && depth < maxDepth) {
    const next: string[] = [];
    for (const current of frontier) {
      for (const importer of importers.get(current) ?? []) {
        if (!found.has(importer)) {
          found.add(importer);
          next.push(importer);
        }
      }
    }
    frontier = next;
    depth += 1;
  }
  return found;
}

function sorted(ids: Iterable<string>): string[] {
  return [...ids].sort();
}

/** Resolves one stage direction against the loaded graph. Pure and total. */
export function resolveFocusGraph(
  graph: ParsedGraph,
  direction: FocusGraphDirection,
  options: FocusGraphOptions = {},
): FocusGraphResult {
  switch (direction.kind) {
    case 'hubs': {
      const limit = direction.limit ?? DEFAULT_HUB_LIMIT;
      const hubs = graph.nodes
        .filter((node) => node.attributes.kind === 'file')
        .sort((a, b) => {
          const degree = (node: StoredGraphNode): number =>
            (node.attributes.importsIn ?? 0) + (node.attributes.importsOut ?? 0);
          return degree(b) - degree(a) || (a.key < b.key ? -1 : 1);
        })
        .slice(0, Math.max(1, limit))
        .map((node) => node.key);
      return { kind: 'hubs', ids: hubs, label: 'Most connected files' };
    }
    case 'blastRadius': {
      const seed = findNode(graph, direction.nodeId, direction.path);
      if (seed === undefined) return { kind: 'blastRadius', ids: [], label: 'Blast radius' };
      const seeds = containedFileIds(graph, [seed.key]);
      const ids = blastRadiusIds(graph, [...seeds], options.maxDepth);
      return {
        kind: 'blastRadius',
        ids: sorted(ids),
        label: `Blast radius of ${seed.attributes.label}`,
      };
    }
    case 'package': {
      const wanted = (direction.name ?? direction.path ?? '').toLowerCase();
      const packages =
        wanted.length === 0
          ? graph.nodes.filter((node) => node.attributes.kind === 'package')
          : graph.nodes.filter(
              (node) =>
                node.attributes.kind === 'package' &&
                (node.attributes.label.toLowerCase().includes(wanted) ||
                  node.attributes.path.toLowerCase().includes(wanted) ||
                  (node.attributes.packages ?? []).some((pkg) =>
                    (pkg.name ?? '').toLowerCase().includes(wanted),
                  )),
            );
      const ids = containedFileIds(
        graph,
        packages.map((node) => node.key),
      );
      return { kind: 'package', ids: sorted(ids), label: 'Package' };
    }
    case 'folder': {
      const seed = findNode(graph, undefined, direction.path);
      if (seed === undefined) return { kind: 'folder', ids: [], label: 'Folder' };
      return {
        kind: 'folder',
        ids: sorted(containedFileIds(graph, [seed.key])),
        label: seed.attributes.label,
      };
    }
    case 'fileClass': {
      const ids = graph.nodes
        .filter(
          (node) =>
            node.attributes.kind === 'file' && node.attributes.fileClass === direction.fileClass,
        )
        .map((node) => node.key);
      return { kind: 'fileClass', ids: sorted(ids), label: direction.fileClass };
    }
    case 'community': {
      const ids = graph.nodes
        .filter(
          (node) =>
            node.attributes.kind === 'file' && node.attributes.community === direction.community,
        )
        .map((node) => node.key);
      return { kind: 'community', ids: sorted(ids), label: `Community ${direction.community}` };
    }
    case 'diagnostics': {
      const paths = options.diagnosticPaths ?? new Set<string>();
      const ids = graph.nodes
        .filter((node) => node.attributes.kind === 'file' && paths.has(node.attributes.path))
        .map((node) => node.key);
      return { kind: 'diagnostics', ids: sorted(ids), label: 'Files with diagnostics' };
    }
    case 'isolated': {
      const ids = graph.nodes
        .filter((node) => {
          if (node.attributes.kind !== 'file') return false;
          const { incoming, outgoing } = neighborsOf(graph, node.key);
          return incoming.size === 0 && outgoing.size === 0;
        })
        .map((node) => node.key);
      return { kind: 'isolated', ids: sorted(ids), label: 'Isolated files' };
    }
  }
}
