import type { Node, Query, Tree } from 'web-tree-sitter';
import type { RawImport, SourceExtraction } from './imports';
import { MAX_IMPORTS_PER_FILE } from './run';

/**
 * One `ImportReference` per `mod foo;` declaration, per flattened leaf of a
 * `use` tree (nested braces, `self`, globs), and per `extern crate`. Inline
 * `mod x { … }` bodies are not module references. Collection stops just past
 * the per-file cap, including inside one flattened `use` tree.
 */
export function extractRustImports(tree: Tree, query: Query): SourceExtraction {
  const imports: RawImport[] = [];
  const seen = new Set<string>();

  for (const match of query.matches(tree.rootNode)) {
    if (imports.length > MAX_IMPORTS_PER_FILE) break;
    const modDeclaration = match.captures.find((capture) => capture.name === 'mod_decl')?.node;
    const useDeclaration = match.captures.find((capture) => capture.name === 'use')?.node;
    const externDeclaration = match.captures.find((capture) => capture.name === 'extern')?.node;

    if (modDeclaration !== undefined) {
      const name = match.captures.find((capture) => capture.name === 'mod')?.node;
      if (name === undefined) continue;
      push(imports, seen, {
        specifier: name.text,
        line: modDeclaration.startPosition.row + 1,
        typeOnly: false,
        dynamicExpression: false,
        moduleRelative: true,
      });
      continue;
    }

    if (useDeclaration !== undefined) {
      const useTree = match.captures.find((capture) => capture.name === 'use_tree')?.node;
      if (useTree === undefined) continue;
      const line = useDeclaration.startPosition.row + 1;
      for (const specifier of flattenUseTree(useTree, MAX_IMPORTS_PER_FILE + 1)) {
        if (imports.length > MAX_IMPORTS_PER_FILE) break;
        push(imports, seen, { specifier, line, typeOnly: false, dynamicExpression: false });
      }
      continue;
    }

    if (externDeclaration !== undefined) {
      const crate = match.captures.find((capture) => capture.name === 'crate')?.node;
      if (crate === undefined) continue;
      push(imports, seen, {
        specifier: crate.text,
        line: externDeclaration.startPosition.row + 1,
        typeOnly: false,
        dynamicExpression: false,
      });
    }
  }

  return { imports, exportCount: 0 };
}

function push(imports: RawImport[], seen: Set<string>, raw: RawImport): void {
  const key = `${raw.moduleRelative === true ? 'mod' : 'use'}:${raw.line}:${raw.specifier}`;
  if (seen.has(key)) return;
  seen.add(key);
  imports.push(raw);
}

/** Flattens a Rust `use` tree into one `::`-joined path per imported name. */
function flattenUseTree(node: Node, limit: number): string[] {
  const paths: string[] = [];
  walkUseTree(node, [], paths, limit);
  return paths;
}

function walkUseTree(
  node: Node,
  prefix: readonly string[],
  paths: string[],
  limit: number,
): void {
  if (paths.length >= limit) return;
  switch (node.type) {
    case 'scoped_use_list': {
      const path = node.childForFieldName('path');
      const list = node.childForFieldName('list');
      if (list === null) return;
      walkUseTree(list, path === null ? prefix : [...prefix, path.text], paths, limit);
      return;
    }
    case 'use_list': {
      for (const child of node.namedChildren) {
        if (child !== null) walkUseTree(child, prefix, paths, limit);
      }
      return;
    }
    case 'use_as_clause': {
      const path = node.childForFieldName('path');
      if (path !== null) walkUseTree(path, prefix, paths, limit);
      return;
    }
    case 'use_wildcard': {
      const target = node.namedChildren.find((child) => child !== null);
      if (paths.length < limit) {
        paths.push([...prefix, ...(target === undefined ? [] : [target.text]), '*'].join('::'));
      }
      return;
    }
    default:
      if (paths.length < limit) paths.push([...prefix, node.text].join('::'));
  }
}
