import type { Node, Query, Tree } from 'web-tree-sitter';
import type { RawImport, SourceExtraction } from './imports';
import { MAX_IMPORTS_PER_FILE } from './run';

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
]);

/** `x as T` and `x satisfies T` hold a value and a type; only the type side is type context. */
const TYPE_SIDE_EXPRESSIONS: ReadonlySet<string> = new Set([
  'as_expression',
  'satisfies_expression',
]);

/**
 * Extracts JS/TS imports, stopping collection just past the per-file cap so a
 * dense file never materializes tens of thousands of raw imports.
 */
export function extractJsLike(tree: Tree, query: Query): SourceExtraction {
  const seen = new Set<string>();
  const imports: RawImport[] = [];

  for (const match of query.matches(tree.rootNode)) {
    if (imports.length > MAX_IMPORTS_PER_FILE) break;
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
  let child = node;
  for (let ancestor = node.parent; ancestor !== null; ancestor = ancestor.parent) {
    if (TYPE_SIDE_EXPRESSIONS.has(ancestor.type)) {
      const typeNode = ancestor.namedChildren[1];
      if (
        typeNode !== undefined &&
        child.startIndex === typeNode.startIndex &&
        child.endIndex === typeNode.endIndex
      ) {
        return true;
      }
    } else if (TYPE_CONTEXT_NODES.has(ancestor.type)) {
      return true;
    }
    child = ancestor;
  }
  return false;
}
