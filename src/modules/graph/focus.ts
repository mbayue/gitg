import type { StoredGraphNode } from '@/api/contracts';
import type { ParsedGraph } from './data';
import { formatFileClassLabel } from './overlay';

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

/** Folder nodes only: a folder name never focuses a file or package it happens to contain. */
function findFolder(graph: ParsedGraph, path?: string): StoredGraphNode | undefined {
  if (path === undefined || path.length === 0) return undefined;
  const wanted = path.toLowerCase();
  const folders = graph.nodes.filter((node) => node.attributes.kind === 'folder');
  return (
    folders.find((node) => node.attributes.path.toLowerCase() === wanted) ??
    folders.find((node) => node.attributes.label.toLowerCase() === wanted) ??
    folders.find((node) => node.attributes.path.toLowerCase().includes(wanted))
  );
}

/** Import degree: every import into the node plus every import out of it. */
export function hubDegree(node: StoredGraphNode): number {
  return (node.attributes.importsIn ?? 0) + (node.attributes.importsOut ?? 0);
}

/**
 * The one hub ranking: import degree, then imports in, then key. `FocusGraph`
 * hubs and the hub tables sort with it so both views rank files identically.
 */
export function compareHubNodes(left: StoredGraphNode, right: StoredGraphNode): number {
  return (
    hubDegree(right) - hubDegree(left) ||
    (right.attributes.importsIn ?? 0) - (left.attributes.importsIn ?? 0) ||
    (left.key < right.key ? -1 : left.key > right.key ? 1 : 0)
  );
}

/** A `Community` has only a number, so in Bloom it goes by its busiest file. */
export const communityName = (busiestFile: string): string => `Around ${busiestFile}`;

/** The seeds plus every node contained under them (`contains` descendants). */
export function containedFileIds(graph: ParsedGraph, seedIds: readonly string[]): Set<string> {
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
 * Reverse-`imports` hop depth from the seeds: every seed at hop 0, then each
 * file that directly (hop 1) or transitively imports them, depth-capped.
 *
 * Mirrors the server engine's `blastRadius` (`server/engines/graph`): Go and
 * Java directory imports and workspace imports target a folder or package
 * rather than a file, so reaching a file also credits the importers of every
 * containment ancestor (folder, package or repo) that is itself an `imports`
 * target. Those importers count as one hop from the file, and each ancestor
 * expands once, so a popular folder is never rescanned per contained file.
 */
export function blastRadiusHops(
  graph: ParsedGraph,
  seedIds: readonly string[],
  maxDepth = Number.POSITIVE_INFINITY,
): Map<string, number> {
  const importers = new Map<string, string[]>();
  const parents = new Map<string, string>();
  for (const edge of graph.edges) {
    if (edge.attributes.type === 'contains') {
      parents.set(edge.target, edge.source);
      continue;
    }
    if (edge.attributes.type !== 'imports') continue;
    const list = importers.get(edge.target) ?? [];
    list.push(edge.source);
    importers.set(edge.target, list);
  }
  const fileIds = new Set(
    graph.nodes.filter((node) => node.attributes.kind === 'file').map((node) => node.key),
  );

  /** Containment ancestors of one file that some `imports` edge targets. */
  const importTargetAncestors = (fileId: string): string[] => {
    const ancestors: string[] = [];
    const seen = new Set<string>([fileId]);
    let current = parents.get(fileId);
    while (current !== undefined && !seen.has(current)) {
      seen.add(current);
      if (importers.has(current)) ancestors.push(current);
      current = parents.get(current);
    }
    return ancestors;
  };

  const hops = new Map<string, number>(seedIds.map((id) => [id, 0]));
  const expanded = new Set<string>();
  const creditImportersOf = (target: string, depth: number, next: string[]): void => {
    if (expanded.has(target)) return;
    expanded.add(target);
    for (const importer of importers.get(target) ?? []) {
      if (!hops.has(importer)) {
        hops.set(importer, depth);
        next.push(importer);
      }
    }
  };
  let frontier = [...hops.keys()];
  let depth = 0;
  while (frontier.length > 0 && depth < maxDepth) {
    depth += 1;
    const next: string[] = [];
    for (const current of frontier) {
      creditImportersOf(current, depth, next);
      if (!fileIds.has(current)) continue;
      for (const ancestor of importTargetAncestors(current)) {
        creditImportersOf(ancestor, depth, next);
      }
    }
    frontier = next;
  }
  return hops;
}

/**
 * Blast radius of the seeds: the seeds plus every file that directly or
 * transitively imports them, or a containing folder or package of them
 * (see `blastRadiusHops`), depth-capped.
 */
export function blastRadiusIds(
  graph: ParsedGraph,
  seedIds: readonly string[],
  maxDepth = Number.POSITIVE_INFINITY,
): Set<string> {
  return new Set(blastRadiusHops(graph, seedIds, maxDepth).keys());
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
        .sort(compareHubNodes)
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
      const seed = findFolder(graph, direction.path);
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
      return {
        kind: 'fileClass',
        ids: sorted(ids),
        label: formatFileClassLabel(direction.fileClass),
      };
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
      // One pass over the edges: a file is isolated when no `imports` edge
      // touches it. `contains` and `depends_on` edges are structure, not coupling.
      const coupled = new Set<string>();
      for (const edge of graph.edges) {
        if (edge.attributes.type !== 'imports') continue;
        coupled.add(edge.source);
        coupled.add(edge.target);
      }
      const ids = graph.nodes
        .filter((node) => node.attributes.kind === 'file' && !coupled.has(node.key))
        .map((node) => node.key);
      return { kind: 'isolated', ids: sorted(ids), label: 'Isolated files' };
    }
  }
}
