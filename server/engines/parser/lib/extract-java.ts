import type { Query, Tree } from 'web-tree-sitter';
import type { RawImport, RawImportKind } from './extract-js';

export interface JavaExtraction {
  readonly imports: readonly RawImport[];
  readonly exportCount: number;
  readonly packageName?: string;
}

/**
 * Java has one import per declaration: a single type (`import a.b.C;`), a
 * static member (`import static a.b.C.m;`), or a wildcard (`import a.b.*;`).
 * The declaration's `package` line is recorded as its own reference.
 */
export function extractJava(tree: Tree, query: Query): JavaExtraction {
  const imports: RawImport[] = [];
  const seen = new Set<number>();
  let packageName: string | undefined;

  for (const match of query.matches(tree.rootNode)) {
    const packageNode = match.captures.find((capture) => capture.name === 'package')?.node;
    if (packageNode !== undefined) {
      if (seen.has(packageNode.startIndex)) continue;
      seen.add(packageNode.startIndex);
      packageName ??= packageNode.text;
      imports.push({
        specifier: packageNode.text,
        line: packageNode.startPosition.row + 1,
        typeOnly: false,
        dynamicExpression: false,
        javaKind: 'package',
      });
      continue;
    }

    const declaration = match.captures.find((capture) => capture.name === 'import')?.node;
    const name = match.captures.find((capture) => capture.name === 'name')?.node;
    if (declaration === undefined || name === undefined) continue;
    if (seen.has(declaration.startIndex)) continue;
    seen.add(declaration.startIndex);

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
