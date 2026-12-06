import type { Query, Tree } from 'web-tree-sitter';
import type { RawImport, SourceExtraction } from './imports';

/**
 * One `ImportReference` per import spec, single or grouped. Aliases (including
 * blank `_` and dot `.`) do not change the path, so only the path is captured.
 */
export function extractGoImports(tree: Tree, query: Query): SourceExtraction {
  const imports: RawImport[] = [];
  const seen = new Set<string>();

  for (const match of query.matches(tree.rootNode)) {
    const spec = match.captures.find((capture) => capture.name === 'import')?.node;
    const path = match.captures.find((capture) => capture.name === 'path')?.node;
    if (spec === undefined || path === undefined) continue;

    const key = `${spec.startIndex}:${spec.endIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);

    imports.push({
      specifier: path.text,
      line: spec.startPosition.row + 1,
      typeOnly: false,
      dynamicExpression: false,
    });
  }

  return { imports, exportCount: 0 };
}
