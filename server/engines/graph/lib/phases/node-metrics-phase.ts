import type { FileMetrics } from '../../../parser/index';
import type { GraphBuildContext } from '../context';
import { fileNodeKey } from '../paths';

const EMPTY_METRICS: Omit<FileMetrics, 'path'> = {
  loc: 0,
  importCount: 0,
  exportCount: 0,
  complexityScore: 0,
};

/**
 * Phase 3 — node metrics. Attaches `FileMetrics` to every file node (zeros for
 * binary/unparsed files) and counts import in/out degrees plus external and
 * unresolved import references. Later tickets extend this for package
 * dependency counts and folder aggregation.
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
      importsIn: 0,
      importsOut: 0,
      externalImports: externalByPath.get(path) ?? 0,
      unresolvedImports: unresolvedByPath.get(path) ?? 0,
    });
  }

  graph.forEachEdge((_edge, attributes, source, target) => {
    if (attributes.type !== 'imports') return;
    graph.mergeNodeAttributes(source, {
      importsOut: (graph.getNodeAttribute(source, 'importsOut') ?? 0) + 1,
    });
    graph.mergeNodeAttributes(target, {
      importsIn: (graph.getNodeAttribute(target, 'importsIn') ?? 0) + 1,
    });
  });
}
