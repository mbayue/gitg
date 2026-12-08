import type { FileMetrics, Package } from '../../../parser/index';
import type { GraphBuildContext } from '../context';
import { compareStrings, fileNodeKey, packageNodeKey } from '../paths';

const EMPTY_METRICS: Omit<FileMetrics, 'path'> = {
  loc: 0,
  importCount: 0,
  exportCount: 0,
  complexityScore: 0,
};

interface DependencyCounts {
  prod: number;
  dev: number;
  total: number;
}

function bump(counts: DependencyCounts, kind: string): void {
  counts.total += 1;
  if (kind === 'prod') counts.prod += 1;
  else if (kind === 'dev') counts.dev += 1;
}

/** Every named Package as `ecosystem\0name`, so workspace dependencies are not "external". */
function inRepositoryNames(packages: readonly Package[]): ReadonlySet<string> {
  const names = new Set<string>();
  for (const pkg of packages) {
    if (pkg.name !== undefined && pkg.name.length > 0) {
      names.add(`${pkg.ecosystem}\u0000${pkg.name}`);
    }
  }
  return names;
}

function emptyCounts(): DependencyCounts {
  return { prod: 0, dev: 0, total: 0 };
}

function normalizeDegrees(
  degrees: Map<string, number>,
  key: 'importsIn' | 'importsOut',
  context: GraphBuildContext,
): void {
  for (const [node, degree] of degrees) {
    context.graph.mergeNodeAttributes(node, { [key]: degree });
  }
}

/**
 * Phase 3 — node metrics. Attaches `FileMetrics` to every file node (zeros for
 * binary/unparsed files), counts import in/out degrees on every node, and
 * counts external, unresolved and dependency references. Package and repo
 * dependency counts exclude in-repo Packages, which are `depends_on` edges.
 */
export function buildNodeMetricsPhase(context: GraphBuildContext): void {
  const { graph, input } = context;

  const metricsByPath = new Map<string, FileMetrics>();
  for (const metrics of input.parsed.fileMetrics) metricsByPath.set(metrics.path, metrics);
  context.metricsByPath = metricsByPath;

  const externalByPath = new Map<string, number>();
  const unresolvedByPath = new Map<string, number>();
  for (const reference of input.parsed.importReferences) {
    if (reference.resolution.kind === 'external') {
      externalByPath.set(reference.fromPath, (externalByPath.get(reference.fromPath) ?? 0) + 1);
    } else if (reference.resolution.kind === 'unresolved') {
      unresolvedByPath.set(reference.fromPath, (unresolvedByPath.get(reference.fromPath) ?? 0) + 1);
    }
  }

  for (const path of context.filePaths) {
    const key = fileNodeKey(path);
    if (!graph.hasNode(key)) continue;
    const metrics = metricsByPath.get(path) ?? { path, ...EMPTY_METRICS };
    graph.mergeNodeAttributes(key, {
      metrics,
      externalImports: externalByPath.get(path) ?? 0,
      unresolvedImports: unresolvedByPath.get(path) ?? 0,
    });
  }

  const inDegrees = new Map<string, number>();
  const outDegrees = new Map<string, number>();
  graph.forEachEdge((_edge, attributes, source, target) => {
    if (attributes.type !== 'imports') return;
    outDegrees.set(source, (outDegrees.get(source) ?? 0) + 1);
    inDegrees.set(target, (inDegrees.get(target) ?? 0) + 1);
  });
  for (const node of graph.nodes()) {
    if (!inDegrees.has(node)) inDegrees.set(node, 0);
    if (!outDegrees.has(node)) outDegrees.set(node, 0);
  }
  normalizeDegrees(inDegrees, 'importsIn', context);
  normalizeDegrees(outDegrees, 'importsOut', context);

  const inRepository = inRepositoryNames(context.packages);
  const countsByRoot = new Map<string, DependencyCounts>();
  for (const dependency of input.parsed.dependencies) {
    if (inRepository.has(`${dependency.ecosystem}\u0000${dependency.name}`)) continue;
    const counts = countsByRoot.get(dependency.packageRootPath) ?? emptyCounts();
    bump(counts, dependency.kind);
    countsByRoot.set(dependency.packageRootPath, counts);
  }

  const directories = [...context.packageDirectories].sort(compareStrings);
  for (const directory of directories) {
    const counts = countsByRoot.get(directory) ?? emptyCounts();
    graph.mergeNodeAttributes(packageNodeKey(directory), {
      prodDependencyCount: counts.prod,
      devDependencyCount: counts.dev,
      dependencyCount: counts.total,
    });
  }

  const repoCounts = countsByRoot.get('') ?? emptyCounts();
  graph.mergeNodeAttributes(context.repoKey, {
    prodDependencyCount: repoCounts.prod,
    devDependencyCount: repoCounts.dev,
    dependencyCount: repoCounts.total,
  });
}
