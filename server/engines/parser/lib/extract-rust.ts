import type { Node, Query, Tree } from 'web-tree-sitter';
import type { RawImport, SourceExtraction } from './imports';
import { MAX_IMPORTS_PER_FILE } from './run';

/** Inline `mod` nesting deeper than this is not carried into resolution. */
const MAX_INLINE_MODULE_DEPTH = 64;

const EMPTY_INLINE_MODULES: readonly string[] = [];

/**
 * One `ImportReference` per `mod foo;` declaration, per flattened leaf of a
 * `use` tree (nested braces, `self`, globs), and per `extern crate`. Inline
 * `mod x { … }` bodies are not module references. Collection stops just past
 * the per-file cap, including inside one flattened `use` tree.
 */
export function extractRustImports(tree: Tree, query: Query): SourceExtraction {
  const imports: RawImport[] = [];
  const seen = new Set<string>();
  const inlineModulesFor = createInlineModuleChains(tree);

  for (const match of query.matches(tree.rootNode)) {
    if (imports.length > MAX_IMPORTS_PER_FILE) break;
    const modDeclaration = match.captures.find((capture) => capture.name === 'mod_decl')?.node;
    const useDeclaration = match.captures.find((capture) => capture.name === 'use')?.node;
    const externDeclaration = match.captures.find((capture) => capture.name === 'extern')?.node;

    if (modDeclaration !== undefined) {
      const name = match.captures.find((capture) => capture.name === 'mod')?.node;
      if (name === undefined) continue;
      const inlineModules = inlineModulesFor(modDeclaration);
      const pathAttribute = pathAttributeOf(modDeclaration);
      push(imports, seen, {
        specifier: name.text,
        line: modDeclaration.startPosition.row + 1,
        typeOnly: false,
        dynamicExpression: false,
        moduleRelative: true,
        ...(inlineModules.length === 0 ? {} : { inlineModules }),
        ...(pathAttribute === undefined ? {} : { pathAttribute }),
      });
      continue;
    }

    if (useDeclaration !== undefined) {
      const useTree = match.captures.find((capture) => capture.name === 'use_tree')?.node;
      if (useTree === undefined) continue;
      const line = useDeclaration.startPosition.row + 1;
      const inlineModules = inlineModulesFor(useDeclaration);
      for (const specifier of flattenUseTree(useTree, MAX_IMPORTS_PER_FILE + 1)) {
        if (imports.length > MAX_IMPORTS_PER_FILE) break;
        push(imports, seen, {
          specifier,
          line,
          typeOnly: false,
          dynamicExpression: false,
          ...(inlineModules.length === 0 ? {} : { inlineModules }),
        });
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

/**
 * The names of the inline `mod x { … }` items that enclose a node, outermost
 * first. Walking up from every declaration made a deeply nested file
 * quadratic, so each visited ancestor records its chain once and every
 * descendant reuses the nearest recorded chain.
 */
function createInlineModuleChains(tree: Tree): (node: Node) => readonly string[] {
  const chains = new Map<number, readonly string[]>([[tree.rootNode.id, EMPTY_INLINE_MODULES]]);

  return (node) => {
    const cached = chains.get(node.id);
    if (cached !== undefined) return cached;

    const pending: Node[] = [];
    let current: Node | null = node;
    while (current !== null) {
      const known = chains.get(current.id);
      if (known !== undefined) break;
      pending.push(current);
      current = current.parent;
    }

    let parent = current;
    let parentChain =
      current === null ? EMPTY_INLINE_MODULES : (chains.get(current.id) ?? EMPTY_INLINE_MODULES);
    for (let index = pending.length - 1; index >= 0; index -= 1) {
      const child = pending[index];
      if (child === undefined) continue;
      const chain =
        parent !== null && isInlineModule(parent)
          ? appendInlineModule(parentChain, inlineModuleName(parent))
          : parentChain;
      chains.set(child.id, chain);
      parent = child;
      parentChain = chain;
    }
    return parentChain;
  };
}

function isInlineModule(node: Node): boolean {
  return node.type === 'mod_item' && node.childForFieldName('body') !== null;
}

function inlineModuleName(node: Node): string | undefined {
  return node.childForFieldName('name')?.text;
}

function appendInlineModule(chain: readonly string[], name: string | undefined): readonly string[] {
  if (name === undefined || name === '') return chain;
  if (chain.length < MAX_INLINE_MODULE_DEPTH) return [...chain, name];
  return [...chain.slice(chain.length - MAX_INLINE_MODULE_DEPTH + 1), name];
}

const PATH_ATTRIBUTE = /^\s*#\s*\[\s*path\s*=\s*"([^"]*)"\s*\]/;

/** The value of a `#[path = "…"]` attribute on a `mod` item, when present. */
function pathAttributeOf(node: Node): string | undefined {
  let current = node.previousNamedSibling;
  while (current !== null && current.type === 'attribute_item') {
    const match = PATH_ATTRIBUTE.exec(current.text);
    if (match?.[1] !== undefined) return match[1];
    current = current.previousNamedSibling;
  }
  return undefined;
}

/** Flattens a Rust `use` tree into one `::`-joined path per imported name. */
function flattenUseTree(node: Node, limit: number): string[] {
  const paths: string[] = [];
  walkUseTree(node, [], paths, limit);
  return paths;
}

function walkUseTree(node: Node, prefix: readonly string[], paths: string[], limit: number): void {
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
