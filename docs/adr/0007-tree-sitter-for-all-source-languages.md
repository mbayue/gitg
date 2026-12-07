# Tree-sitter for all source languages, including JS/TS

Status: accepted (supersedes the `Bun.Transpiler.scan()` part of ADR-0004)

The parser engine extracts imports and exports for TypeScript, TSX, JavaScript, Python, Go, Rust, and Java with **`web-tree-sitter`** and the official per-language grammar packages, instead of using `Bun.Transpiler.scan()` for JS/TS. The grammar and runtime `.wasm` bytes are passed in by the caller so the engine itself performs no I/O.

## Considered Options

- **`web-tree-sitter` for every language (chosen):** One extraction model with line positions for every language. It sees `import type`, inline `type` specifiers, `export type {}`, `export *`, and `require()`, all of which a probe on Bun 1.4.5 showed `Bun.Transpiler.scan()` drops (see `docs/research/m3-parser-engine.md`). Type-only imports matter for an architecture graph: without them, shared `types.ts` files look unconnected.
- **`Bun.Transpiler.scanImports()` for JS/TS:** About 37x faster on the probe's TS subset and native, but it loses type-only imports, gives no line positions, and threw on 16 of 2,162 real files.
- **Both:** Two parses per file and two sources of truth that can disagree.

## Consequences

- Parsing is the slowest stage: about 2.7 MB/s single-threaded (9,144 real and realistic files, including 705 synthetic ones, 94 MB, 35-40 s). The engine enforces a total parsed-bytes budget and a run deadline, marks the result `truncated` when either is reached, and checks for cancellation between files. Callers should run it off the HTTP event loop (in the `pg-boss` worker or a Bun Worker).
- Export counts are extracted for JS/TS only; the Python, Go, Rust, and Java grammars report 0 exports.
- Grammar packages are pinned exact versions, loaded from their shipped `.wasm`, with install scripts left blocked. `tree-sitter-wasms` is not used (its grammars fail to load in current `web-tree-sitter`).
- Each grammar needs its own query (TS and TSX share one; JS has its own).
- `pom.xml` uses the runtime's `Bun.XML.parse()` rather than an XML library, following the built-ins-first rule.
