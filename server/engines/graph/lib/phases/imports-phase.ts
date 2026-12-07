import type { ImportReference } from '../../../parser/index';
import type { GraphBuildContext } from '../context';
import {
  compareStrings,
  directoryNodeKey,
  fileNodeKey,
  importsEdgeKey,
  packageNodeKey,
} from '../paths';

interface PendingImportEdge {
  readonly source: string;
  readonly target: string;
  weight: number;
  typeOnly: boolean;
}

/** The graph node one `ImportReference` resolution points at, or `undefined` for no edge. */
function resolveImportTarget(
  reference: ImportReference,
  context: GraphBuildContext,
  keptFiles: ReadonlySet<string>,
  keptDirectories: ReadonlySet<string>,
): string | undefined {
  const resolution = reference.resolution;

  if (resolution.kind === 'file') {
    return keptFiles.has(resolution.targetPath) ? fileNodeKey(resolution.targetPath) : undefined;
  }

  if (resolution.kind === 'directory') {
    if (!keptDirectories.has(resolution.targetPath)) return undefined;
    return directoryNodeKey(
      resolution.targetPath,
      context.packageDirectories.has(resolution.targetPath),
    );
  }

  if (resolution.kind === 'workspace') {
    if (resolution.targetPath !== undefined && keptFiles.has(resolution.targetPath)) {
      return fileNodeKey(resolution.targetPath);
    }
    if (resolution.packageRootPath === '') return context.repoKey;
    if (context.packageDirectories.has(resolution.packageRootPath)) {
      return packageNodeKey(resolution.packageRootPath);
    }
    if (keptDirectories.has(resolution.packageRootPath)) {
      return directoryNodeKey(resolution.packageRootPath, false);
    }
    return undefined;
  }

  return undefined;
}

/**
 * Phase 2a — `imports` edges. One edge per ordered (source, target) node pair,
 * weighted by the number of references and type-only only when every reference
 * is type-only. External and unresolved references produce no edge (their
 * counts live on the file node); self-imports are skipped.
 */
export function buildImportsPhase(context: GraphBuildContext): void {
  const { graph, input } = context;
  const keptFiles = new Set(context.filePaths);
  const keptDirectories = new Set(context.directoryPaths);
  const pending = new Map<string, PendingImportEdge>();

  for (const reference of input.parsed.importReferences) {
    if (!keptFiles.has(reference.fromPath)) continue;
    const source = fileNodeKey(reference.fromPath);
    const target = resolveImportTarget(reference, context, keptFiles, keptDirectories);
    if (target === undefined || target === source) continue;

    const key = importsEdgeKey(source, target);
    const existing = pending.get(key);
    if (existing === undefined) {
      pending.set(key, { source, target, weight: 1, typeOnly: reference.typeOnly });
    } else {
      existing.weight += 1;
      existing.typeOnly = existing.typeOnly && reference.typeOnly;
    }
  }

  for (const key of [...pending.keys()].sort(compareStrings)) {
    const edge = pending.get(key);
    if (edge === undefined) continue;
    graph.addEdgeWithKey(key, edge.source, edge.target, {
      type: 'imports',
      weight: edge.weight,
      typeOnly: edge.typeOnly,
    });
  }
}
