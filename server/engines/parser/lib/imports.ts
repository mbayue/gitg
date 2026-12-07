import type { Query, Tree } from 'web-tree-sitter';

/** What a Java specifier names, so its resolver can pick a class file or a package directory. */
export type RawImportKind = 'single-type' | 'static' | 'wildcard' | 'static-wildcard';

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
  /** Rust: names of the enclosing inline `mod x { … }` items, outermost first. */
  readonly inlineModules?: readonly string[];
  /** Rust `#[path = "…"] mod foo;`: the attribute's file path. */
  readonly pathAttribute?: string;
  /** Python `from . import name`: the name may be a submodule or an `__init__.py` export. */
  readonly pythonImplicitModule?: boolean;
}

/** What every source extractor returns: imports, exports, and an optional package line. */
export interface SourceExtraction {
  readonly imports: readonly RawImport[];
  readonly exportCount: number;
  /** Java: the file's package declaration, used to find its implied source root. */
  readonly packageName?: string;
}

export type SourceExtractor = (tree: Tree, query: Query) => SourceExtraction;
