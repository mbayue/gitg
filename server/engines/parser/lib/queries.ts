/**
 * One query per grammar (ADR-0007). Only string-literal sources are captured
 * here; type-only markers are read from the matched node in `extract-js.ts`.
 */
export const JS_QUERY = `
(import_statement source: (string) @source) @import
(export_statement source: (string) @source) @reexport
(call_expression
  function: (identifier) @_fn (#eq? @_fn "require")
  arguments: (arguments . (string) @source .)) @require
(call_expression
  function: (import)
  arguments: (arguments . (_) @dynamic_arg)) @dynamic_import
`;

/**
 * Python statements only. `extract-python.ts` walks each matched statement to
 * read the module name and (for bare relative imports) the imported names.
 */
export const PYTHON_QUERY = `
(import_statement) @import
(import_from_statement) @from
(future_import_statement) @future
`;

export const GO_QUERY = `
(import_spec
  name: (_)? @alias
  path: [(interpreted_string_literal (interpreted_string_literal_content) @path)
         (raw_string_literal (raw_string_literal_content) @path)]) @import
`;

/**
 * Java declarations. Static and wildcard markers are read from the matched
 * `import_declaration` node in `extract-java.ts`, so one match per statement.
 */
export const JAVA_QUERY = `
(package_declaration [(scoped_identifier) (identifier)] @package)
(import_declaration [(scoped_identifier) (identifier)] @name) @import
`;

export const RUST_QUERY = `
(mod_item !body name: (identifier) @mod) @mod_decl
(use_declaration argument: (_) @use_tree) @use
(extern_crate_declaration name: (identifier) @crate) @extern
`;

export const TS_QUERY = `
(import_statement source: (string) @source) @import
(import_statement (import_require_clause source: (string) @source)) @import_equals
(export_statement source: (string) @source) @reexport
(call_expression
  function: (identifier) @_fn (#eq? @_fn "require")
  arguments: (arguments . (string) @source .)) @require
(call_expression
  function: (import)
  arguments: (arguments . (_) @dynamic_arg)) @dynamic_import
`;
