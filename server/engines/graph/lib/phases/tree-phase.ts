import { applyNodeCap } from '../caps';
import type { GraphBuildContext } from '../context';
import { describePackages, packageLabel, resolvePackages } from '../packages';
import {
  basename,
  collectDirectories,
  compareStrings,
  containsEdgeKey,
  directoryNodeKey,
  dirname,
  fileNodeKey,
  repoNodeKey,
} from '../paths';
import type { GraphNodeAttributes } from '../types';

/**
 * Phase 1 — containment tree. Inserts one `repo` node, then one node per
 * directory (`package` when it holds a Package, else `folder`), then `file`
 * nodes in sorted key order, and one `contains` edge per child. Root Packages
 * become attributes of the `repo` node. The node cap is applied here while
 * collecting, so a truncated build never materializes the dropped files.
 */
export function buildTreePhase(context: GraphBuildContext): void {
  const { input, graph, caps } = context;
  const { repository } = input;
  const repoKey = repoNodeKey(repository.owner, repository.name);
  context.repoKey = repoKey;

  const capped = applyNodeCap(input.files, caps.limits.maxNodes);
  caps.omitNodes(capped.omittedNodes);

  const filePaths = capped.files.map((file) => file.path).sort(compareStrings);
  const directoryPaths = collectDirectories(filePaths);
  context.filePaths = filePaths;
  context.directoryPaths = directoryPaths;
  context.packages = input.parsed.packages;

  const resolved = resolvePackages(input.parsed.packages, new Set(directoryPaths));
  context.packagesByDirectory = resolved.byDirectory;
  context.repoPackages = resolved.root;
  context.packageDirectories = new Set(resolved.byDirectory.keys());

  const filesByPath = new Map(capped.files.map((file) => [file.path, file]));

  const nodes: Array<{ key: string; attributes: GraphNodeAttributes }> = [
    {
      key: repoKey,
      attributes: {
        kind: 'repo',
        path: '',
        label: `${repository.owner}/${repository.name}`,
        packages: describePackages(resolved.root),
      },
    },
  ];

  for (const directory of directoryPaths) {
    const packages = context.packagesByDirectory.get(directory);
    if (packages !== undefined) {
      nodes.push({
        key: directoryNodeKey(directory, true),
        attributes: {
          kind: 'package',
          path: directory,
          label: packageLabel(directory, packages),
          packages: describePackages(packages),
        },
      });
      continue;
    }
    nodes.push({
      key: directoryNodeKey(directory, false),
      attributes: { kind: 'folder', path: directory, label: basename(directory) },
    });
  }

  for (const path of filePaths) {
    const file = filesByPath.get(path);
    if (file === undefined) continue;
    nodes.push({
      key: fileNodeKey(path),
      attributes: {
        kind: 'file',
        path,
        label: basename(path),
        fileClass: file.fileClass,
        size: file.size,
      },
    });
  }

  nodes.sort((a, b) => compareStrings(a.key, b.key));
  for (const node of nodes) {
    graph.addNode(node.key, node.attributes);
  }

  const hasPackage = (directory: string): boolean => context.packageDirectories.has(directory);

  const edges: Array<{ key: string; parent: string; child: string }> = [];
  for (const directory of directoryPaths) {
    const parentDirectory = dirname(directory);
    const parent =
      parentDirectory === null
        ? repoKey
        : directoryNodeKey(parentDirectory, hasPackage(parentDirectory));
    const child = directoryNodeKey(directory, hasPackage(directory));
    edges.push({ key: containsEdgeKey(parent, child), parent, child });
  }
  for (const path of filePaths) {
    const parentDirectory = dirname(path);
    const parent =
      parentDirectory === null
        ? repoKey
        : directoryNodeKey(parentDirectory, hasPackage(parentDirectory));
    const child = fileNodeKey(path);
    edges.push({ key: containsEdgeKey(parent, child), parent, child });
  }

  edges.sort((a, b) => compareStrings(a.key, b.key));
  for (const edge of edges) {
    graph.addEdgeWithKey(edge.key, edge.parent, edge.child, { type: 'contains' });
  }
}
