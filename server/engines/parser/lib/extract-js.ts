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
  if (text.length < 2) return '';
  const inner = text.slice(1, -1);
  const quote = text[0] ?? '';
  if (quote !== "'" && quote !== '"') return inner;
  return decodeJsString(inner) ?? inner;
}

/**
 * Decodes the escape sequences of a JS `'…'` or `"…'` string. Returns
 * `undefined` when the text holds a malformed escape, so the caller can fall
 * back to the raw text.
 */
function decodeJsString(text: string): string | undefined {
  if (!text.includes('\\')) return text;

  let out = '';
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? '';
    if (char !== '\\') {
      out += char;
      index += 1;
      continue;
    }

    const escaped = text[index + 1];
    if (escaped === undefined) return undefined;
    index += 2;

    if (escaped === 'u') {
      const decoded = decodeUnicodeEscape(text, index);
      if (decoded === undefined) return undefined;
      out += decoded.value;
      index = decoded.next;
      continue;
    }
    if (escaped === 'x') {
      const digits = text.slice(index, index + 2);
      if (!/^[0-9a-fA-F]{2}$/.test(digits)) return undefined;
      out += String.fromCodePoint(Number.parseInt(digits, 16));
      index += 2;
      continue;
    }

    const mapped = SIMPLE_ESCAPES.get(escaped);
    if (mapped !== undefined) {
      out += mapped;
      continue;
    }
    if (escaped >= '0' && escaped <= '9') return undefined;
    out += escaped;
  }
  return out;
}

/** `\u0061` and `\u{1F600}`; returns the decoded character and the next index. */
function decodeUnicodeEscape(
  text: string,
  index: number,
): { readonly value: string; readonly next: number } | undefined {
  if (text[index] === '{') {
    const close = text.indexOf('}', index + 1);
    if (close < 0) return undefined;
    const digits = text.slice(index + 1, close);
    if (!/^[0-9a-fA-F]+$/.test(digits)) return undefined;
    const code = Number.parseInt(digits, 16);
    if (!Number.isInteger(code) || code > 0x10_ffff) return undefined;
    return { value: String.fromCodePoint(code), next: close + 1 };
  }

  const digits = text.slice(index, index + 4);
  if (!/^[0-9a-fA-F]{4}$/.test(digits)) return undefined;
  return { value: String.fromCharCode(Number.parseInt(digits, 16)), next: index + 4 };
}

const SIMPLE_ESCAPES: ReadonlyMap<string, string> = new Map([
  ['n', '\n'],
  ['t', '\t'],
  ['r', '\r'],
  ['b', '\b'],
  ['f', '\f'],
  ['v', '\v'],
  ['0', '\0'],
  ['\n', ''],
  ['\r', ''],
]);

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
