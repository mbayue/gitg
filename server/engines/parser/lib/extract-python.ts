import type { Node, Query, Tree } from 'web-tree-sitter';
import type { RawImport, SourceExtraction } from './imports';
import { MAX_IMPORTS_PER_FILE } from './run';

const STATEMENT_CAPTURES: ReadonlySet<string> = new Set(['import', 'from']);

/**
 * Python has no type-only imports, so every statement is a plain import. For a
 * bare relative module (`from . import x`) the imported names may themselves be
 * submodules, so each becomes its own specifier (`.x`); an explicit module part
 * (`from .pkg import x`) stays one specifier for that module. Collection stops
 * just past the per-file cap, including inside one statement's name list.
 */
export function extractPython(tree: Tree, query: Query): SourceExtraction {
  const imports: RawImport[] = [];
  const seen = new Set<number>();

  for (const match of query.matches(tree.rootNode)) {
    if (imports.length > MAX_IMPORTS_PER_FILE) break;
    const capture = match.captures[0];
    if (capture === undefined || !STATEMENT_CAPTURES.has(capture.name)) continue;

    const statement = capture.node;
    if (seen.has(statement.startIndex)) continue;
    seen.add(statement.startIndex);

    const line = statement.startPosition.row + 1;
    if (capture.name === 'import') {
      for (const name of importedNames(statement)) {
        if (imports.length > MAX_IMPORTS_PER_FILE) break;
        imports.push({
          specifier: joinDotted(name.text),
          line,
          typeOnly: false,
          dynamicExpression: false,
        });
      }
      continue;
    }

    for (const { specifier, implicit } of fromSpecifiers(statement)) {
      if (imports.length > MAX_IMPORTS_PER_FILE) break;
      imports.push({
        specifier,
        line,
        typeOnly: false,
        dynamicExpression: false,
        ...(implicit ? { pythonImplicitModule: true } : {}),
      });
    }
  }

  return { imports, exportCount: 0 };
}

interface FromSpecifier {
  readonly specifier: string;
  /** `from . import name`: the name may be an `__init__.py` export, not only a submodule. */
  readonly implicit: boolean;
}

function fromSpecifiers(statement: Node): FromSpecifier[] {
  const module = statement.childForFieldName('module_name');
  if (module === null) return [];

  if (module.type !== 'relative_import') {
    return [{ specifier: joinDotted(module.text), implicit: false }];
  }

  const prefix = module.namedChildren.find((child) => child.type === 'import_prefix');
  const dots = prefix?.text ?? '.';
  const rest = module.text.slice(dots.length);
  if (rest !== '') return [{ specifier: joinDotted(`${dots}${rest}`), implicit: false }];

  const wildcard = statement.namedChildren.some((child) => child.type === 'wildcard_import');
  if (wildcard) return [{ specifier: dots, implicit: true }];

  const names = importedNames(statement);
  if (names.length === 0) return [{ specifier: dots, implicit: true }];
  return names.map((name) => ({ specifier: joinDotted(`${dots}${name.text}`), implicit: true }));
}

/** Dotted names may carry whitespace around the dots; Python ignores it (`pkg . sub`). */
function joinDotted(text: string): string {
  return text.replace(/\s*\.\s*/g, '.');
}

function importedNames(statement: Node): Node[] {
  const names: Node[] = [];
  for (const child of statement.childrenForFieldName('name')) {
    if (child.type === 'aliased_import') {
      const target = child.childForFieldName('name');
      if (target !== null) names.push(target);
      continue;
    }
    names.push(child);
  }
  return names;
}
