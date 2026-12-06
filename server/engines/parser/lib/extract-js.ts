import type { Node, Query, Tree } from 'web-tree-sitter';

/** What a Java specifier names, so its resolver can pick a class file or a package directory. */
export type RawImportKind = 'single-type' | 'static' | 'wildcard' | 'static-wildcard' | 'package';

export interface RawImport {
  readonly specifier: string;
  readonly line: number;
  readonly typeOnly: boolean;
  /** `import(expression)` with a non-literal argument; never resolved. */
  readonly dynamicExpression: boolean;
  /** Java: the declaration kind; unset for every other language. */
  readonly javaKind?: RawImportKind;
  /** Rust `mod foo;`: the specifier names a module relative to the declaring file. */
  readonly moduleRelative?: boolean;
}

export interface JsExtraction {
  readonly imports: readonly RawImport[];
  readonly exportCount: number;
}

const STATEMENT_CAPTURES: ReadonlySet<string> = new Set([
  'import',
  'import_equals',
  'reexport',
  'require',
  'dynamic_import',
]);

const TYPE_CONTEXT_NODES: ReadonlySet<string> = new Set([
  'type_alias_declaration',
  'type_annotation',
  'type_arguments',
  'type_query',
  'as_expression',
]);

export function extractJsLike(tree: Tree, query: Query): JsExtraction {
  const seen = new Set<string>();
  const imports: RawImport[] = [];

  for (const match of query.matches(tree.rootNode)) {
    const statementCapture = match.captures.find((capture) => STATEMENT_CAPTURES.has(capture.name));
    if (statementCapture === undefined) continue;

    const statement = statementCapture.node;
    const key = `${statementCapture.name}:${statement.startIndex}:${statement.endIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const line = statement.startPosition.row + 1;

    if (statementCapture.name === 'dynamic_import') {
      const argument = match.captures.find((capture) => capture.name === 'dynamic_arg')?.node;
      if (argument === undefined) continue;
      const literal = argument.type === 'string';
      imports.push({
        specifier: literal ? unquote(argument.text) : argument.text,
        line,
        typeOnly: inTypeContext(statement),
        dynamicExpression: !literal,
      });
      continue;
    }

    const source = match.captures.find((capture) => capture.name === 'source')?.node;
    if (source === undefined) continue;

    const typeOnly =
      statementCapture.name === 'require'
        ? inTypeContext(statement)
        : hasTypeKeyword(statement) || onlyTypeSpecifiers(statement);

    imports.push({
      specifier: unquote(source.text),
      line,
      typeOnly,
      dynamicExpression: false,
    });
  }

  return {
    imports,
    exportCount: tree.rootNode.descendantsOfType('export_statement').length,
  };
}

function unquote(text: string): string {
  return text.length >= 2 ? text.slice(1, -1) : '';
}

function hasTypeKeyword(node: Node): boolean {
  return node.children.some((child) => child.type === 'type' && !child.isNamed);
}

function onlyTypeSpecifiers(statement: Node): boolean {
  const specifiers = statement.descendantsOfType(['import_specifier', 'export_specifier']);
  if (specifiers.length === 0 || !specifiers.every(hasTypeKeyword)) return false;

  // A default or namespace binding imports a value, whatever the named specifiers say.
  const clause = statement.namedChildren.find((child) => child.type === 'import_clause');
  if (clause === undefined) return true;
  return clause.namedChildren.every((child) => child.type === 'named_imports');
}

function inTypeContext(node: Node): boolean {
  for (let ancestor = node.parent; ancestor !== null; ancestor = ancestor.parent) {
    if (TYPE_CONTEXT_NODES.has(ancestor.type)) return true;
  }
  return false;
}
