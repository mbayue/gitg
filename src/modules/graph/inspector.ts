import type { AnalysisDependency, AnalysisPackage, StoredGraphNode } from '@/api/contracts';
import type { GraphEdgeType, GraphNodeKind, ParsedGraph } from './data';
import { resolveFocusGraph } from './focus';

/**
 * Pure Node Inspector view-model and local action resolvers (Spec #67, slice
 * #70): every fact shown on node selection is read from the stored `Graph`
 * snapshot and `Analysis`, so opening the inspector, walking its connections,
 * and firing its one-tap actions are instant with zero model calls. Nothing
 * here imports Sigma or the DOM, so `bun test` stays safe off-browser.
 */
/** A local focus slice: node ids plus its human label, for `setFocus`. */
export interface InspectorFocusResult {
  readonly ids: readonly string[];
  readonly label: string;
}

export interface InspectorConnection {
  readonly key: string;
  readonly label: string;
  readonly path: string;
  readonly kind: GraphNodeKind;
  readonly edgeType: GraphEdgeType;
  readonly typeOnly: boolean;
}

export interface InspectorPackage {
  readonly name?: string;
  readonly ecosystem: string;
  readonly manager: string;
  readonly rootPath: string;
  readonly manifestPath: string;
}

export interface InspectorMetrics {
  readonly loc: number;
  readonly importCount: number;
  readonly exportCount: number;
  readonly complexityScore: number;
}

export interface NodeInspection {
  readonly key: string;
  readonly label: string;
  readonly path: string;
  readonly kind: GraphNodeKind;
  readonly fileClass?: string;
  readonly community?: number;
  /** Files sharing this node's `Community`; absent without a community. */
  readonly communityFileCount?: number;
  /** `Package` memberships resolved from the node, its path, or a manifest. */
  readonly packages: readonly InspectorPackage[];
  /** Recorded `FileMetrics` only; absent metrics stay absent (never `0`). */
  readonly metrics?: InspectorMetrics;
  readonly importsIn?: number;
  readonly importsOut?: number;
  readonly externalImports?: number;
  readonly unresolvedImports?: number;
  readonly dependencyCount?: number;
  readonly prodDependencyCount?: number;
  readonly devDependencyCount?: number;
  /** Declared `Dependency`s of a `package`/`repo` node, from the `Analysis`. */
  readonly declaredDependencies: readonly AnalysisDependency[];
  readonly incoming: readonly InspectorConnection[];
  readonly outgoing: readonly InspectorConnection[];
}

function numberOrUndefined(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function byPathThenKey(a: InspectorConnection, b: InspectorConnection): number {
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  if (a.label !== b.label) return a.label < b.label ? -1 : 1;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function connection(
  neighbor: StoredGraphNode,
  edgeType: GraphEdgeType,
  typeOnly: boolean,
): InspectorConnection {
  return {
    key: neighbor.key,
    label: neighbor.attributes.label,
    path: neighbor.attributes.path,
    kind: neighbor.attributes.kind,
    edgeType,
    typeOnly,
  };
}

/**
 * Connections of one node, split by direction and deduplicated per
 * (neighbor, edge type) so parallel edges never list a neighbor twice.
 * Neighbors missing from the snapshot are skipped, not invented.
 */
function connectionsOf(
  graph: ParsedGraph,
  byKey: ReadonlyMap<string, StoredGraphNode>,
  nodeId: string,
): {
  readonly incoming: readonly InspectorConnection[];
  readonly outgoing: readonly InspectorConnection[];
} {
  const incoming = new Map<string, InspectorConnection>();
  const outgoing = new Map<string, InspectorConnection>();
  for (const edge of graph.edges) {
    if (edge.source === nodeId) {
      const neighbor = byKey.get(edge.target);
      if (neighbor !== undefined) {
        const item = connection(neighbor, edge.attributes.type, edge.attributes.typeOnly === true);
        outgoing.set(`${item.key}:${item.edgeType}`, item);
      }
    }
    if (edge.target === nodeId) {
      const neighbor = byKey.get(edge.source);
      if (neighbor !== undefined) {
        const item = connection(neighbor, edge.attributes.type, edge.attributes.typeOnly === true);
        incoming.set(`${item.key}:${item.edgeType}`, item);
      }
    }
  }
  return {
    incoming: [...incoming.values()].sort(byPathThenKey),
    outgoing: [...outgoing.values()].sort(byPathThenKey),
  };
}

/** Longest-`rootPath` package containing a path (`''` is the repo root). */
function containingPackage(
  packages: readonly AnalysisPackage[],
  path: string,
): AnalysisPackage | undefined {
  let best: AnalysisPackage | undefined;
  for (const pkg of packages) {
    const root = pkg.rootPath;
    const contains = root === '' ? true : path === root || path.startsWith(`${root}/`);
    if (contains && (best === undefined || root.length > best.rootPath.length)) best = pkg;
  }
  return best;
}

function matchingPackages(
  node: StoredGraphNode,
  analysisPackages: readonly AnalysisPackage[],
): readonly InspectorPackage[] {
  const attrs = node.attributes;
  if (attrs.kind === 'package' || attrs.kind === 'repo') {
    const own = attrs.packages ?? [];
    const matched: InspectorPackage[] = [];
    const seenManifests = new Set<string>();
    for (const pkg of own) {
      const fromAnalysis = analysisPackages.find(
        (entry) => entry.manifestPath === pkg.manifestPath,
      );
      matched.push({
        name: fromAnalysis?.name ?? pkg.name,
        ecosystem: pkg.ecosystem,
        manager: pkg.manager,
        rootPath: fromAnalysis?.rootPath ?? attrs.path,
        manifestPath: pkg.manifestPath,
      });
      seenManifests.add(pkg.manifestPath);
    }
    for (const entry of analysisPackages) {
      if (seenManifests.has(entry.manifestPath)) continue;
      if (entry.rootPath === attrs.path) {
        matched.push({ ...entry });
        seenManifests.add(entry.manifestPath);
      }
    }
    if (matched.length === 0) {
      const containing = containingPackage(analysisPackages, attrs.path);
      if (containing !== undefined) matched.push({ ...containing });
    }
    return matched;
  }
  const containing = containingPackage(analysisPackages, attrs.path);
  return containing === undefined ? [] : [{ ...containing }];
}

function declaredDependenciesOf(
  node: StoredGraphNode,
  packages: readonly InspectorPackage[],
  analysisDependencies: readonly AnalysisDependency[],
): readonly AnalysisDependency[] {
  if (node.attributes.kind !== 'package' && node.attributes.kind !== 'repo') return [];
  const manifests = new Set(packages.map((pkg) => pkg.manifestPath));
  const roots = new Set(packages.map((pkg) => pkg.rootPath));
  return analysisDependencies.filter(
    (dependency) => manifests.has(dependency.manifestPath) || roots.has(dependency.packageRootPath),
  );
}

/**
 * The deterministic view-model for one selected node, or `null` when the id
 * is not in the snapshot. Absent metrics/counts stay `undefined` so the UI
 * only ever shows recorded numbers.
 */
export function inspectNode(
  graph: ParsedGraph,
  analysisView: {
    readonly packages?: readonly AnalysisPackage[] | null;
    readonly dependencies?: readonly AnalysisDependency[] | null;
  } | null,
  nodeId: string,
): NodeInspection | null {
  const byKey = new Map(graph.nodes.map((node) => [node.key, node]));
  const node = byKey.get(nodeId);
  if (node === undefined) return null;
  const attrs = node.attributes;

  const analysisPackages = analysisView?.packages ?? [];
  const packages = matchingPackages(node, analysisPackages);

  const community = numberOrUndefined(attrs.community);
  const communityFileCount =
    community === undefined
      ? undefined
      : graph.nodes.filter(
          (candidate) =>
            candidate.attributes.kind === 'file' && candidate.attributes.community === community,
        ).length;

  const metrics =
    attrs.metrics === undefined
      ? undefined
      : {
          loc: attrs.metrics.loc,
          importCount: attrs.metrics.importCount,
          exportCount: attrs.metrics.exportCount,
          complexityScore: attrs.metrics.complexityScore,
        };

  const { incoming, outgoing } = connectionsOf(graph, byKey, nodeId);

  return {
    key: node.key,
    label: attrs.label,
    path: attrs.path,
    kind: attrs.kind,
    fileClass: attrs.fileClass,
    community,
    communityFileCount,
    packages,
    metrics,
    importsIn: numberOrUndefined(attrs.importsIn),
    importsOut: numberOrUndefined(attrs.importsOut),
    externalImports: numberOrUndefined(attrs.externalImports),
    unresolvedImports: numberOrUndefined(attrs.unresolvedImports),
    dependencyCount: numberOrUndefined(attrs.dependencyCount),
    prodDependencyCount: numberOrUndefined(attrs.prodDependencyCount),
    devDependencyCount: numberOrUndefined(attrs.devDependencyCount),
    declaredDependencies: declaredDependenciesOf(node, packages, analysisView?.dependencies ?? []),
    incoming,
    outgoing,
  };
}

function findNode(graph: ParsedGraph, nodeId: string): StoredGraphNode | undefined {
  return graph.nodes.find((node) => node.key === nodeId);
}

/**
 * Local *"Trace blast radius"*: direct and transitive importers of the node
 * (through `blastRadiusIds` over its contained files), no model call.
 */
export function traceBlastRadiusFocus(
  graph: ParsedGraph,
  nodeId: string,
): InspectorFocusResult | null {
  if (findNode(graph, nodeId) === undefined) return null;
  return resolveFocusGraph(graph, { kind: 'blastRadius', nodeId });
}

/** Local *"Focus community"*; `null` when the node has no `Community`. */
export function focusCommunityAction(
  graph: ParsedGraph,
  nodeId: string,
): InspectorFocusResult | null {
  const node = findNode(graph, nodeId);
  const community = node === undefined ? undefined : numberOrUndefined(node.attributes.community);
  if (node === undefined || community === undefined) return null;
  return resolveFocusGraph(graph, { kind: 'community', community });
}

/**
 * Local *"Who depends on this?"*: the node plus every node that directly
 * `imports` or `depends_on` it (direct incoming neighbors only).
 */
export function dependentsFocus(graph: ParsedGraph, nodeId: string): InspectorFocusResult | null {
  const node = findNode(graph, nodeId);
  if (node === undefined) return null;
  const ids = new Set<string>([nodeId]);
  for (const edge of graph.edges) {
    if (edge.target !== nodeId) continue;
    if (edge.attributes.type === 'imports' || edge.attributes.type === 'depends_on') {
      ids.add(edge.source);
    }
  }
  return {
    ids: [...ids].sort(),
    label: `Dependents of ${node.attributes.label}`,
  };
}
