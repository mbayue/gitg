import type { Query, Tree } from 'web-tree-sitter';
import type { RawImport, RawImportKind, SourceExtraction } from './imports';
import { MAX_IMPORTS_PER_FILE } from './run';

/**
 * Java has one import per declaration: a single type (`import a.b.C;`), a
 * static member (`import static a.b.C.m;`), or a wildcard (`import a.b.*;`).
 * The file's `package` declaration is returned separately: it locates the
 * source root but is not an import statement and is not an `ImportReference`.
 * Import collection stops just past the per-file cap; the `package`
 * declaration is still read from later matches.
 */
export function extractJava(tree: Tree, query: Query): SourceExtraction {
  const imports: RawImport[] = [];
  const seen = new Set<number>();
  let packageName: string | undefined;

  for (const match of query.matches(tree.rootNode)) {
    const packageNode = match.captures.find((capture) => capture.name === 'package')?.node;
    if (packageNode !== undefined) {
      packageName ??= packageNode.text;
      continue;
    }

    const declaration = match.captures.find((capture) => capture.name === 'import')?.node;
    const name = match.captures.find((capture) => capture.name === 'name')?.node;
    if (declaration === undefined || name === undefined) continue;
    if (seen.has(declaration.startIndex)) continue;
    seen.add(declaration.startIndex);
    if (imports.length > MAX_IMPORTS_PER_FILE) continue;

    imports.push({
      specifier: name.text,
      line: declaration.startPosition.row + 1,
      typeOnly: false,
      dynamicExpression: false,
      javaKind: importKind(declaration.children),
    });
  }

  return {
    imports,
    exportCount: 0,
    ...(packageName === undefined ? {} : { packageName }),
  };
}

function importKind(children: readonly { readonly type: string }[]): RawImportKind {
  const isStatic = children.some((child) => child.type === 'static');
  const isWildcard = children.some((child) => child.type === 'asterisk');
  if (isStatic) return isWildcard ? 'static-wildcard' : 'static';
  return isWildcard ? 'wildcard' : 'single-type';
}
