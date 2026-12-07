import type { Query, Tree } from 'web-tree-sitter';
import type { RawImport, SourceExtraction } from './imports';
import { MAX_IMPORTS_PER_FILE } from './run';

/**
 * One `ImportReference` per import spec, single or grouped. Aliases (including
 * blank `_` and dot `.`) do not change the path, so only the path is captured.
 * Collection stops just past the per-file cap so a dense file never
 * materializes tens of thousands of raw imports.
 */
export function extractGoImports(tree: Tree, query: Query): SourceExtraction {
  const imports: RawImport[] = [];
  const seen = new Set<string>();

  for (const match of query.matches(tree.rootNode)) {
    if (imports.length > MAX_IMPORTS_PER_FILE) break;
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
