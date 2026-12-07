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

/**
 * Phase 2b — `depends_on` edges between in-repo Packages, driven by workspace
 * `Dependency` names. A dependency whose name and ecosystem match a Package in
 * the graph becomes an edge from the declaring Package's node to that
 * Package's node. External dependencies never become nodes, and self edges are
 * skipped.
 */
export function buildDependsOnPhase(context: GraphBuildContext): void {
  const { graph, input } = context;
  const index = packageIndex(context.packages);
  const inRepository = inRepositoryPackageNames(context.packages);
  const edges = new Map<string, { source: string; target: string }>();

  for (const dependency of input.parsed.dependencies) {
    if (!inRepository.has(`${dependency.ecosystem}\u0000${dependency.name}`)) continue;

    const source = nodeKeyFor(dependency.packageRootPath, context);
    if (source === undefined) continue;
    const targetPackage = index.get(`${dependency.ecosystem}\u0000${dependency.name}`);
    if (targetPackage === undefined) continue;
    const target = nodeKeyFor(targetPackage.rootPath, context);
    if (target === undefined || target === source) continue;

    const key = dependsOnEdgeKey(source, target);
    if (!edges.has(key)) edges.set(key, { source, target });
  }

  for (const key of [...edges.keys()].sort(compareStrings)) {
    const edge = edges.get(key);
    if (edge === undefined) continue;
    graph.addEdgeWithKey(key, edge.source, edge.target, { type: 'depends_on' });
  }
}
