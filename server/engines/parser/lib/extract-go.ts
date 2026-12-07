import type { Query, Tree } from 'web-tree-sitter';
import type { RawImport, SourceExtraction } from './imports';
import { MAX_IMPORTS_PER_FILE } from './run';

/**
 * One `ImportReference` per import spec, single or grouped. Aliases (including
 * blank `_` and dot `.`) do not change the path, so only the path is captured.
 * The whole string literal is captured and Go-unquoted (`\\x2f`, `\\u0061`,
 * `\\\"`, `\\\\`); raw strings are taken verbatim. Collection stops just past
 * the per-file cap so a dense file never materializes tens of thousands of
 * raw imports.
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
      specifier: goUnquote(path.text),
      line: spec.startPosition.row + 1,
      typeOnly: false,
      dynamicExpression: false,
    });
  }

  return { imports, exportCount: 0 };
}

/** Strips the quotes of a Go string literal, unescaping interpreted strings. */
function goUnquote(literal: string): string {
  if (literal.length >= 2 && literal.startsWith('`') && literal.endsWith('`')) {
    return literal.slice(1, -1);
  }
  if (literal.length >= 2 && literal.startsWith('"') && literal.endsWith('"')) {
    return unescapeGoString(literal.slice(1, -1));
  }
  return literal;
}

const SINGLE_ESCAPES: ReadonlyMap<string, string> = new Map([
  ['a', '\x07'],
  ['b', '\x08'],
  ['f', '\x0C'],
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
  ['v', '\x0B'],
  ['\\', '\\'],
  ['"', '"'],
  ["'", "'"],
]);

/** Go escape sequences: `\x2f`, `\u0061`, `\U0001F600`, octal, and single chars. */
function unescapeGoString(text: string): string {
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
    if (escaped === undefined) {
      out += '\\';
      break;
    }

    if (escaped === 'x' || escaped === 'u' || escaped === 'U') {
      const width = escaped === 'x' ? 2 : escaped === 'u' ? 4 : 8;
      const digits = text.slice(index + 2, index + 2 + width);
      if (digits.length === width && /^[0-9a-fA-F]+$/.test(digits)) {
        const codePoint = Number.parseInt(digits, 16);
        // `String.fromCodePoint` throws above U+10FFFF; keep such an escape as written.
        if (codePoint <= 0x10ffff) {
          out += String.fromCodePoint(codePoint);
          index += 2 + width;
          continue;
        }
      }
    } else if (escaped >= '0' && escaped <= '7') {
      const digits = text.slice(index + 1, index + 4);
      if (/^[0-7]{3}$/.test(digits)) {
        out += String.fromCharCode(Number.parseInt(digits, 8));
        index += 4;
        continue;
      }
    } else {
      const mapped = SINGLE_ESCAPES.get(escaped);
      if (mapped !== undefined) {
        out += mapped;
        index += 2;
        continue;
      }
    }

    // Unknown or truncated escape: keep it as written.
    out += `\\${escaped}`;
    index += 2;
  }
  return out;
}
