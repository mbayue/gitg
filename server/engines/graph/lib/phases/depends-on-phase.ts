import type { Package } from '../../../parser/index';
import type { GraphBuildContext } from '../context';
import { compareStrings, dependsOnEdgeKey, packageNodeKey } from '../paths';

/** True when the `Dependency` names a Package inside this repository, target of a `depends_on` edge. */
function inRepositoryPackageNames(packages: readonly Package[]): ReadonlySet<string> {
  const names = new Set<string>();
  for (const pkg of packages) {
    if (pkg.name !== undefined && pkg.name.length > 0) {
      names.add(`${pkg.ecosystem}\u0000${pkg.name}`);
    }
  }
  return names;
}

/** Name and ecosystem to the sorted Package that owns that name; the first by path wins. */
function packageIndex(packages: readonly Package[]): ReadonlyMap<string, Package> {
  const index = new Map<string, Package>();
  const sorted = [...packages].sort(
    (a, b) =>
      compareStrings(a.rootPath, b.rootPath) || compareStrings(a.manifestPath, b.manifestPath),
  );
  for (const pkg of sorted) {
    if (pkg.name === undefined || pkg.name.length === 0) continue;
    const key = `${pkg.ecosystem}\u0000${pkg.name}`;
    if (!index.has(key)) index.set(key, pkg);
  }
  return index;
}

function nodeKeyFor(rootPath: string, context: GraphBuildContext): string | undefined {
  if (rootPath === '') {
    return context.repoPackages.length > 0 ? context.repoKey : undefined;
  }
  return context.packageDirectories.has(rootPath) ? packageNodeKey(rootPath) : undefined;
}

export interface DependsOnEdge {
  readonly key: string;
  readonly source: string;
  readonly target: string;
}

/**
 * Collect the `depends_on` edges between in-repo Packages, driven by workspace
 * `Dependency` names, sorted by key. A dependency whose name and ecosystem
 * match a Package in the graph becomes an edge from the declaring Package's
 * node to that Package's node. External dependencies never become nodes, and
 * self edges are skipped.
 */
export function collectDependsOnEdges(context: GraphBuildContext): DependsOnEdge[] {
  const { input } = context;
  const index = packageIndex(context.packages);
  const inRepository = inRepositoryPackageNames(context.packages);
  const edges = new Map<string, DependsOnEdge>();

  for (const dependency of input.parsed.dependencies) {
    if (!inRepository.has(`${dependency.ecosystem}\u0000${dependency.name}`)) continue;

    const source = nodeKeyFor(dependency.packageRootPath, context);
    if (source === undefined) continue;
    const targetPackage = index.get(`${dependency.ecosystem}\u0000${dependency.name}`);
    if (targetPackage === undefined) continue;
    const target = nodeKeyFor(targetPackage.rootPath, context);
    if (target === undefined || target === source) continue;

    const key = dependsOnEdgeKey(source, target);
    if (!edges.has(key)) edges.set(key, { key, source, target });
  }

  return [...edges.values()].sort((a, b) => compareStrings(a.key, b.key));
}

/**
 * Phase 2a-0 — collect the `depends_on` candidates once. The imports phase
 * needs their count for its budget and the depends-on phase inserts them, so
 * computing here keeps a single sorted collection for both.
 */
export function collectDependsOnPhase(context: GraphBuildContext): void {
  context.dependsOnEdges = collectDependsOnEdges(context);
}

/**
 * Phase 2b — insert the `depends_on` edges collected above, up to the budget
 * left after the containment tree and imports. The candidates are already
 * sorted by key, so a truncated dependents set is deterministic; every omitted
 * edge is recorded on the cap tracker.
 */
export function buildDependsOnPhase(context: GraphBuildContext): void {
  const edges = context.dependsOnEdges;
  const budget = Math.max(0, context.caps.limits.maxEdges - context.graph.size);
  const kept = edges.slice(0, budget);
  context.caps.omitEdges(edges.length - kept.length);

  for (const edge of kept) {
    context.graph.addEdgeWithKey(edge.key, edge.source, edge.target, { type: 'depends_on' });
  }
}
