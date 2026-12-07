# M3 Research Notes — Deterministic Parser Engine

Primary-source verification of the M3 parser-engine design (`server/engines/parser`, pure, `parseSnapshot(files)`) before slicing tickets.

- **Probe environment:** Windows 11, Bun `1.4.5`, scratch project `%TEMP%\gitg-m3-probe` (outside the repo, nothing committed). Probe scripts referenced below (`probe1.ts`, `perf.ts`, …) live there.
- **Registry snapshot:** `npm view` / `gh api` on 2026-12-06.
- Anything not confirmed by a primary source or a local probe is marked **unverified**.

## 1. `web-tree-sitter` API, cancellation, and Bun 1.4.5

- **Verified latest version:** `web-tree-sitter@0.27.2` (npm `latest`; GitHub release [`v0.27.2`](https://github.com/tree-sitter/tree-sitter/releases/tag/v0.27.2), 2026-11-07). Ships its own types (`web-tree-sitter.d.ts`), ESM + CJS builds, and `web-tree-sitter.wasm` (210 KB). Zero runtime dependencies (`package.json`).
- **Supported grammar ABI range:** `MIN_COMPATIBLE_VERSION = 13`, `LANGUAGE_VERSION = 15` (printed by `probe1.ts`). `Parser#setLanguage` throws `Incompatible language version N. Compatibility range 13 through 15.` outside that range (`web-tree-sitter.js` lines 3246–3250).
- **API in 0.27.2 (from the shipped `web-tree-sitter.d.ts`):**
  ```ts
  import { Parser, Language, Query } from "web-tree-sitter";
  await Parser.init({ wasmBinary });                 // once per process/worker; Partial<EmscriptenModule>
  const lang = await Language.load(bytes);           // string | URL | Uint8Array
  const parser = new Parser(); parser.setLanguage(lang);
  const tree = parser.parse(text, null, { progressCallback }); // Tree | null (sync)
  const q = new Query(lang, source);                 // throws QueryError on bad node/field names
  q.matches(tree.rootNode, opts); q.captures(tree.rootNode, opts);
  tree.delete(); q.delete(); parser.delete();         // free WASM heap memory
  ```
  - `Language.query()` is deprecated in favour of `new Query(lang, src)`, and `QueryMatch.pattern` was renamed `patternIndex` ([v0.25.0 release notes](https://github.com/tree-sitter/tree-sitter/releases/tag/v0.25.0), "Breaking").
  - Capture syntax per the [query syntax docs](https://tree-sitter.github.io/tree-sitter/using-parsers/queries/1-syntax.html): `(node field: (child) @capture)`, negated fields `!field`, anonymous tokens in quotes (`"type"`), wildcard `(_)`, alternation `[...]`, quantifier `?`, anchors `.`, predicates such as `(#eq? @c "require")`. All of these are exercised in §4.
- **Cancellation / time limits (current vs deprecated):**
  - The v0.25.0 release notes say parsing and querying "should be cancelled using the 'progress callback', rather than setting a timeout or a cancellation flag, which are now deprecated … in the next release the old way of timing out parsing will be removed." In 0.27.2 the `.d.ts` has no `setTimeoutMicros`/`timeoutMicros` at all (grep: zero hits), so **progressCallback is the only mechanism**.
  - `ParseOptions.progressCallback` is typed `(state: ParseState) => void`, but the doc comment and the runtime (`_tree_sitter_progress_callback` returns the callback's value, line 2734) treat a truthy return as "cancel". The separate exported `ProgressCallback` type is `=> boolean`. Cast or use `ProgressCallback` to return `true`.
  - `QueryOptions.progressCallback` works the same way for `matches()`/`captures()`; `QueryOptions.matchLimit` (1–65536) caps in-progress matches.
  - **Probe (`probe1.ts`):** on a 520 KB TS file, a callback returning `performance.now() > deadline` cancelled after 26 calls at 5.2 ms and `parse()` returned `null`. A callback returning `signal.aborted` on an already-aborted `AbortController` also returned `null`. A query callback cancelled `captures()` after 3 calls (150 of 40,000 captures returned, i.e. partial results, not an error). After a cancelled parse, call `parser.reset()` before the next parse (documented on `Parser#reset`).
- **Parse is synchronous.** `Parser#parse` runs to completion on the calling thread (`web-tree-sitter.js` lines 3276–3326). A full 520 KB TS parse took ~400 ms in `probe1.ts`, blocking the event loop for that time.
- **Syntax errors don't throw.** `parse()` returns a tree with `ERROR`/`MISSING` nodes; `rootNode.hasError` flags it. 160 of 9,144 real files had `hasError` in §3 and still produced captures.
- **Bun 1.4.5 compatibility (probe `probe1.ts`, `p1c.ts`):** `await Bun.file(p).bytes()` returns a `Uint8Array`; `Language.load(bytes)` loaded all 7 official grammars (2–18 ms each); `Parser.init()` took 58 ms. Bad bytes reject with `Error: need to see wasm magic number`. 300 × (parse 520 KB + `tree.delete()`) left RSS flat (−5.2 MB delta).
- **Zero-I/O init:** by default `Parser.init()` fetches `web-tree-sitter.wasm` relative to `import.meta.url` (`findWasmBinary`, line 1730). Passing `Parser.init({ wasmBinary: bytes })` skips that read: with a bogus `locateFile` pointing at `Z:/does-not-exist/`, init and parsing still succeeded (`p1c.ts`).
- **Bun `Worker` works:** the same init/load/parse runs inside `new Worker(...)` (`wm.ts`); see §3 for scaling.
- **Decision impact:** Use `web-tree-sitter@0.27.2`. The engine must take **both** `web-tree-sitter.wasm` bytes and the grammar bytes as injected inputs (`Parser.init({ wasmBinary })`), or it is not I/O-free. Cancellation = one `progressCallback` that returns `signal.aborted || now > fileDeadline`, plus an `await`/signal check between files. Always `delete()` trees, and `reset()` the parser after a cancel. Treat `hasError` as data, not failure.

## 2. Grammar `.wasm` sourcing and ABI compatibility

- **Official npm packages all ship prebuilt `.wasm` at the package root** (`files` includes `*.wasm`; found on disk after `bun add`). The `.wasm` files on npm are byte-identical to the GitHub release assets (SHA-256 match for go and java: `9504573F…`, `4FDEAC4C…`).

  | Package (npm `latest`) | `.wasm` path in package | Size | ABI | `setLanguage` on 0.27.2 |
  |---|---|---|---|---|
  | `tree-sitter-typescript@0.23.2` | `tree-sitter-typescript.wasm`, `tree-sitter-tsx.wasm` | 1.41 / 1.45 MB | 14 | ok |
  | `tree-sitter-javascript@0.25.0` | `tree-sitter-javascript.wasm` | 0.41 MB | 15 | ok |
  | `tree-sitter-python@0.25.0` | `tree-sitter-python.wasm` | 0.46 MB | 15 | ok |
  | `tree-sitter-go@0.25.0` | `tree-sitter-go.wasm` | 0.22 MB | 15 | ok |
  | `tree-sitter-rust@0.24.0` | `tree-sitter-rust.wasm` | 1.10 MB | 14 | ok |
  | `tree-sitter-java@0.23.5` | `tree-sitter-java.wasm` | 0.41 MB | 14 | ok |

  ABI values come from `Language#abiVersion` in `probe1.ts`. ABI-15 grammars also expose `name` and `metadata` (`{major,minor,patch}`); ABI-14 ones return `null`.
- **Version drift:** GitHub has `tree-sitter-rust` releases [`v0.24.1`/`v0.24.2`](https://github.com/tree-sitter/tree-sitter-rust/releases) (2026-03) with `.wasm` assets, but npm `latest` is still `0.24.0` (`npm view tree-sitter-rust dist-tags`). The v0.24.2 release `.wasm` loads as ABI 15 (its `metadata` reports `0.24.1`, `p2b.ts`). The TypeScript and Java grammars have had no release since 2024-11 / 2024-12 (`gh api …/releases`).
- **Package side-effects:** every grammar package declares `node-addon-api` + `node-gyp-build` dependencies and an `install: node-gyp-build` script, with `tree-sitter` as an *optional* peer (each `package.json`). Bun blocked all of these install scripts by default (`bun pm untrusted`), and the `.wasm` loads without them. On-disk sizes are large because the packages include C sources and native prebuilds: typescript 42.5 MB, rust 14.4 MB, python 7.2 MB, javascript 6.2 MB, java 5.9 MB, go 3.7 MB. `tree-sitter-typescript` also pulls a nested `tree-sitter-javascript@0.23.x`.
- **`tree-sitter-wasms@0.1.13` is incompatible:** all 7 needed grammars fail in `Language.load` with a bare `Error` thrown from `getDylinkMetadata` (`p1b.ts`). Its `devDependencies` pin `tree-sitter-cli ^0.20.8` and 0.20-era grammars, an older Emscripten dylink format. The repo ([Gregoor/tree-sitter-wasms](https://github.com/Gregoor/tree-sitter-wasms)) has no GitHub releases, and npm shows 0.1.12 (2024-09) → 0.1.13 (2025-10). License is Unlicense.
- **Recommendation:** use the official grammar packages, **exact-pinned** as runtime dependencies next to `web-tree-sitter@0.27.2`: `tree-sitter-typescript@0.23.2`, `tree-sitter-javascript@0.25.0`, `tree-sitter-python@0.25.0`, `tree-sitter-go@0.25.0`, `tree-sitter-rust@0.24.0`, `tree-sitter-java@0.23.5`. Do **not** add them to `trustedDependencies`, so their native install scripts never run. Upgrade `tree-sitter-rust` to 0.24.2 only once it reaches npm.
- **Decision impact:** grammar bytes come from `node_modules/<pkg>/<name>.wasm` in the caller (worker/bootstrap), read with `Bun.file().bytes()`, and are injected into the engine. A boot-time check should assert `abiVersion` is between 13 and 15 per grammar. Rule out `tree-sitter-wasms`. Expect about 80 MB of extra `node_modules`, or about 5.3 MB if a Docker build copies only the `.wasm` files.

## 3. Performance on a ~10k-file workload

- **Workload (`perf.ts`):** 9,144 real or realistic files, all ≤ 500 KB, held in memory before timing starts (the engine receives strings):
  - 2,157 `.ts` from this repo's `node_modules`, 1,700 `.js/.mjs/.cjs` from the same, 1,082 CPython 3.15 stdlib `.py`, 2,000 Go stdlib `.go`, 1,500 OpenJDK 25 `java.base` `.java`.
  - 300 synthetic `.tsx` and 400 synthetic `.rs` files.
  - 5 synthetic 495 KB `.ts` files.
  - Total 94.4 M chars. Size percentiles: p10 0.3 KB, p50 3.4 KB, p90 22.9 KB, p99 109 KB, max 495 KB.
- **Results (single thread, release build of `web-tree-sitter`, parse + language import query + `delete()`):**

  | Language | Files | MB | ms | MB/s | Slowest file |
  |---|---|---|---|---|---|
  | typescript | 2,162 | 17.1 | 5,776 | 3.0 | 188 ms (495 KB synthetic) |
  | javascript | 1,700 | 10.1 | 5,095 | 2.0 | 132 ms (`tsx/dist/cli.mjs`) |
  | python | 1,082 | 16.2 | 6,656 | 2.4 | 122 ms (`idna/uts46data.py`) |
  | go | 2,000 | 20.0 | 9,220 | 2.2 | 242 ms (`unicode/norm/tables17.0.0.go`) |
  | java | 1,500 | 27.0 | 5,540 | 4.9 | 111 ms (`MethodHandles.java`) |
  | tsx | 300 | 1.3 | 924 | 1.4 | 11 ms |
  | rust | 400 | 2.7 | 1,922 | 1.4 | 12 ms |
  | **total** | **9,144** | **94.4** | **35,154** | **~2.7** | 242 ms |

  - Init + load 7 grammars + compile 7 queries: 169–251 ms.
  - Repeat runs (`perf2.ts`) took 40.6 s and 39.8 s, about 15% run-to-run variance. Parse is about 76% of the time and the query about 21%. Feeding the parser 4 KB chunks through a callback made no difference.
  - **Memory:** peak RSS 304 MB, +141 MB over a 162 MB baseline that already held the 94 MB corpus. `heapUsed` stayed at 115 MB. No growth across files because every tree was `delete()`d.
  - A per-file 2 s `progressCallback` deadline never fired (0 cancellations).
  - **Bun vs Node:** the same 1,500-file Java parse ran at 4.1–5.3 MB/s on Bun and 4.5–5.2 MB/s on Node 26.14 (`rt.mjs`), so Bun is not the bottleneck.
  - **Workers (`wm.ts`, 8 logical CPUs):** 1,500 Java files took 5.3 s with 1 worker, 2.9 s with 2, and 2.6 s with 4.
- **`Bun.Transpiler` comparison (TS subset, 2,162 files / 17.1 MB):** `scanImports` took 157 ms and `scan()` 210 ms, about 37× faster than tree-sitter's 5,776 ms. But `scanImports` **threw on 16 of the 2,162 files**, and it still has the gaps noted in the decided design (no `import type`/`export type {}`/`require()` in `scan()`, no line numbers).
- **Verdict:** tree-sitter fits the 120 s budget for typical repos. A 10k-file repo with a realistic size mix lands around 35–45 s single-threaded, which is 2.7–3.4× headroom. It is **not guaranteed** for adversarial repos: the caps allow 10,000 × 500 KB ≈ 5 GB, and at ~2.5 MB/s only about 250–300 MB of source parses in 120 s.
- **Decision impact:**
  - Add an aggregate guard: a run-level deadline checked in `progressCallback` and between files, which stops and sets `truncated: true` (or an aggregate parsed-bytes budget, e.g. ≤ 200 MB, **unverified** as the right number).
  - Run `parseSnapshot` in a Bun `Worker`, or yield between files, so a ~40 s synchronous parse does not stall Elysia. That is the caller's concern; the engine stays pure.
  - Two workers roughly halve wall time if needed.

## 4. Tree-sitter node types and tested queries

All snippets were compiled and run against samples in `probe4b.ts` / `p4c.ts`–`p4e.ts` and over the §3 corpus. Queries are **grammar-specific**: the JavaScript grammar rejects `import_require_clause` and the `"type"` token with `QueryError: Bad node name …`, so JS needs its own query. Grammar per extension:

- `.ts`/`.mts`/`.cts` → `typescript`. The TS grammar fails on JSX (`hasError=true`).
- `.tsx` → `tsx`. The TSX grammar fails on `<any>y` casts.
- `.js`/`.jsx`/`.mjs`/`.cjs` → `javascript`, which parses JSX cleanly.
- The TS grammar parsed `satisfies`, `accessor`, `using`, and `import … with { type: 'json' }` without errors.

**TypeScript / TSX** (`typescript`, `tsx` grammars):
```scheme
(import_statement source: (string (string_fragment) @source)) @import
(import_statement (import_require_clause source: (string (string_fragment) @source))) @import_equals
(export_statement source: (string (string_fragment) @source)) @reexport
(export_statement !source) @export_local
(call_expression
  function: (identifier) @_fn (#eq? @_fn "require")
  arguments: (arguments . (string (string_fragment) @source) .)) @require
(call_expression
  function: (import)
  arguments: (arguments . (string (string_fragment) @source))) @dynamic_import
; type-only markers (anonymous "type" keyword token)
(import_statement "type" @type_only)
(export_statement "type" @type_only)
(import_specifier "type" @type_spec)
(export_specifier "type" @type_spec)
```
Verified matches:
- `import type {A}` → `@import` plus `@type_only`. `import {b, type C}` → `@type_spec` on the specifier.
- `import D, * as NS`, side-effect `import "./x"`, and `import fs = require("fs")` (`@import_equals`) all match.
- `export * from`, `export * as ns from`, `export type {T} from` (`@type_only`), and `export {x, type Y} from` all match `@reexport`.
- `export {local}`, `export default function`, and `export const` match `@export_local`.
- `require("req")` matches. `obj.require("no")` does **not** (member call). `await import("./dyn")` matches; `import(name)` with a non-literal does not.
- **Caveat:** the type-level `type Q = import("./t").Q` also matches `@dynamic_import`, because the TS grammar parses it as a `call_expression`. Classify it by checking for a `type_alias_declaration` or type-annotation ancestor if the distinction matters.

**JavaScript:** same as above minus the `import_require_clause` line and the four `"type"` lines. Verified on ESM `import`, `export * from`, `require('./c')`, and `import('./d').then(...)`.

**Python:**
```scheme
(import_statement name: (dotted_name) @module) @import
(import_statement name: (aliased_import name: (dotted_name) @module)) @import
(import_from_statement module_name: (dotted_name) @module) @from
(import_from_statement module_name: (relative_import) @relative) @from
(future_import_statement) @future
```
Verified:
- `import os.path as osp, sys` → `os.path`, `sys`.
- `from . import x` → relative `.`; `from .. import x` → `..`; `from .pkg.mod import t` → `.pkg.mod`; `from ...deep import x` → `...deep`.
- `from typing import (List, Dict)` → `typing`. `from __future__ import …` is a separate `future_import_statement`.
- The leading-dot count is the text of the `import_prefix` child of `relative_import`. For `from . import sibling`, the imported `name:` fields (`dotted_name`) may themselves be submodules, so capture them too when resolving.

**Go:**
```scheme
(package_clause (package_identifier) @package)
(import_spec
  name: (_)? @alias
  path: [(interpreted_string_literal (interpreted_string_literal_content) @path)
         (raw_string_literal (raw_string_literal_content) @path)]) @import
```
Verified: single and grouped imports; alias `f`, blank `_`, and dot `.` names; a backtick raw-string path with an alias (`p4d.ts`).

**Rust:**
```scheme
(mod_item !body name: (identifier) @mod) @mod_decl        ; `mod foo;` only, not inline `mod x { }`
(use_declaration argument: (_) @use_tree) @use
(extern_crate_declaration name: (identifier) @crate alias: (identifier)? @alias) @extern
```
The use tree is flattened by a small walker (verified in `p4e.ts`):
```ts
function flatten(n: Node, prefix: string[], out: string[]) {
  switch (n.type) {
    case "scoped_use_list": { const p = n.childForFieldName("path");
      flatten(n.childForFieldName("list")!, p ? [...prefix, p.text] : prefix, out); break; }
    case "use_list": for (const c of n.namedChildren) flatten(c!, prefix, out); break;
    case "use_as_clause": flatten(n.childForFieldName("path")!, prefix, out); break;
    case "use_wildcard": { const i = n.namedChildren[0];
      out.push([...prefix, ...(i ? [i.text] : []), "*"].join("::")); break; }
    default: out.push([...prefix, n.text].join("::")); // identifier | scoped_identifier | crate | self | super
  }
}
```
Output:
- `use crate::a::{b, c::d as e, self}` → `crate::a::b | crate::a::c::d | crate::a::self`.
- `use {crate::m1, super::m2::{n, o::*}}` → `crate::m1 | super::m2::n | super::m2::o::*`.
- `use super::*` and `use self::inline::x` pass through. `pub use ::abs::path` keeps the leading `::`.
- `extern crate foo as bar` → crate `foo`, alias `bar`. `pub mod b;` matches `@mod_decl`.

**Java:**
```scheme
(package_declaration [(scoped_identifier) (identifier)] @package)
(import_declaration [(scoped_identifier) (identifier)] @name) @import
(import_declaration "static" @static)
(import_declaration (asterisk) @wildcard)
```
Verified: `import java.util.*` → name `java.util` plus `@wildcard`. `import static java.lang.Math.max` → `@static`, name `java.lang.Math.max`. `import static java.lang.Math.*` → `@static` and `@wildcard`. Group the captures per `@import` node, for example with `matches()` plus a position check, because `static` and `*` arrive as separate matches.

- **Decision impact:** keep one query string per grammar (TS/TSX share one; JS gets its own), compiled once per worker. Use the `.` anchors so `require(a, b)` and `require(x + y)` don't match. Rust needs the walker on top of the query. Report `startPosition.row + 1` as the line number.

## 5. Bun built-ins: `JSONC`, `YAML`, `TOML`, `Glob`

- **Docs:** [YAML](https://bun.com/docs/runtime/yaml), [TOML](https://bun.com/docs/runtime/toml), [Glob](https://bun.com/docs/api/glob). `Bun.JSONC` has no docs page (`https://bun.com/docs/runtime/jsonc` returns 404). Its primary source is `bun-types@1.4.5` `bun.d.ts` `namespace JSONC`: "Supports both single-line (`//`) and block comments …, as well as trailing commas … `@throws {SyntaxError}`".
- **Error types on malformed input (`probe5.ts`):** all three throw `SyntaxError`:
  - `JSONC Parse error: Unexpected }`; an empty string gives `Unexpected end of input`.
  - `YAML Parse error: Unexpected token`.
  - `TOML Parse error: Expected a value but found '='`.
  - TOML duplicate keys and tables are rejected: `Cannot redefine key 'a'` / `Cannot redefine table 'a'`.
  - **Deep nesting** (`[`×100,000) throws **`RangeError: Maximum call stack size exceeded`** from JSONC, YAML, and TOML. `JSON.parse` handles the same depth. Catch both `SyntaxError` and `RangeError`.
- **YAML (untrusted input):**
  - The docs say aliased collections "share identity" and that an alias "may refer to a collection that contains it, so `Bun.YAML.parse` can return cyclic objects". Probe: `packages: &p\n  - *p` gives `o.packages[0] === o.packages`, and `JSON.stringify` throws `TypeError … cyclic structures`.
  - **Billion laughs, bounded:** 7 levels × fan-out 10 (10⁷ logical leaves, 276 bytes) parsed in 69 ms with shared references and no RSS growth. Expanding one level of 10⁶ leaves via `JSON.stringify` took 35 ms and 4.2 MB. A 9-level document (10⁹ leaves, 372 bytes) is **rejected**: `SyntaxError: YAML Parse error: Excessive aliasing`. The exact limit is not documented (**unverified**).
  - Multi-document input returns an **array**. `<<` merge keys are applied. Tags like `!!js/function` and `!Ref` are ignored, yielding plain strings, so no code execution.
  - `__proto__:` becomes an own key and does not pollute `Object.prototype` (same for JSONC and TOML).
- **TOML edge cases:**
  - The docs describe a full TOML v1.1.0 parser.
  - Integers outside ±(2⁵³−1) **throw**: `Integer cannot be losslessly represented…`.
  - Date-times return **`Temporal`** objects (`Temporal.Instant` was observed for an offset date-time).
  - Works: `[[bin]]` arrays of tables, `[target.'cfg(windows)'.dependencies]` (quoted key preserved as `cfg(windows)`), multi-line and literal strings, and `[dependency-groups]` with inline `{include-group = "lint"}` tables.
- **`Bun.Glob#match`:**
  - `packages/*` matches `packages/a` but not `packages/a/b` or `./packages/a` (a leading `./` must be stripped first).
  - `**/test/**` matches both `a/test/x` and `test/x`. `{a,b}/*` works.
  - `*` **matches dotfiles** (`.hidden` → `true`).
  - On Windows, `crates/*` matched `crates\a`. The docs say `*` matches anything "except for path separators (/ or \)", so both separators count.
  - `new Bun.Glob("!x").match("y")` returns `true`: per the docs, a leading `!` "negates the result". Workspace lists (pnpm `!**/test/**`, Cargo `exclude`) must be handled as include/exclude sets by our code.
- **Decision impact:**
  - Wrap every manifest parse in `try/catch (SyntaxError | RangeError)` and emit a diagnostic, never a 5xx.
  - Validate the parsed value with Zod immediately and read only the needed fields. Never recurse over or `JSON.stringify` raw YAML, because it can be cyclic.
  - Treat TOML datetimes and big ints as non-fatal: a whole Cargo.toml or pyproject.toml fails to parse if any integer exceeds 2⁵³, which is rare, so report it as a manifest diagnostic.
  - Normalize paths to `/` without a leading `./` before calling `Glob#match`.

## 6. `fast-xml-parser` (and `Bun.XML`) for `pom.xml`

- **Verified latest version:** `fast-xml-parser@5.12.1` (2026-11-13, `CHANGELOG.md`). It ships TypeScript types (`src/fxp.d.ts`, `lib/fxp.d.cts`).
- **Relevant options (`fxp.d.ts`):**
  - `processEntities?: boolean | ProcessEntitiesOptions`, where `ProcessEntitiesOptions` has `maxEntitySize`, `maxTotalExpansions`, `maxExpandedLength`, and `maxEntityCount`.
  - Other options: `htmlEntities`, `ignoreDeclaration`, `ignorePiTags`, `ignoreAttributes`, `parseTagValue`, `isArray(tagName, jPath, isLeaf, isAttr)`, `stopNodes`.
  - There is no separate "disable DOCTYPE" flag in the types (**unverified** beyond the `.d.ts`).
- **Probe (`probe6.ts`, `processEntities: false, ignoreAttributes: true, parseTagValue: false, isArray`):**
  - A sample pom parsed correctly: `parent`, `modules.module: ["core","web"]`, `properties["junit.version"]`, `dependencyManagement` import BOM, and `${project.version}` kept literal. `isArray` keeps single `<module>`/`<dependency>` children as arrays.
  - Billion laughs gives `artifactId: "&lol9;"`, not expanded. `&amp;`/`&lt;` are also left **raw**.
  - XXE `<!ENTITY x SYSTEM "file:///…">` throws `Error: External entities are not supported`.
  - A `__proto__` tag throws `[SECURITY] Invalid name …`.
  - **Malformed XML is accepted silently:** `<project><a></project>` → `{project:{a:""}}`. Only `XMLValidator.validate` reports `InvalidTag`.
- **Advisories (GitHub Advisory DB, `gh api /advisories?affects=fast-xml-parser`):** 12 advisories published in 2026 alone. All are fixed in ≤ 5.12.1:

  | GHSA / CVE | Severity | Issue | Fixed in |
  |---|---|---|---|
  | GHSA-7cfw-w2rf-f3jc / CVE-2026-141469 | medium | quadratic XMLValidator attribute scan | 5.12.1 |
  | GHSA-474x-hrwr-fgx4 / CVE-2026-126066 | low | quadratic unterminated stop-node scan | 5.12.0 |
  | GHSA-8r6m-32jq-jx6q / CVE-2026-73569 | high | repeated DOCTYPE resets expansion limits | 5.10.1 |
  | GHSA-gh4j-gqv2-49f6 / CVE-2026-41650 | medium | XMLBuilder comment/CDATA injection | 5.7.0 |
  | GHSA-jp2q-39xq-3w4g / CVE-2026-33349 | medium | expansion limits bypassed when set to 0 | 5.5.7 |
  | GHSA-8gc5-j5rx-235r / CVE-2026-33036 | high | numeric entity expansion bypasses limits | 5.5.6 |
  | GHSA-fj3w-jwp8-x2g3 / CVE-2026-27942 | low | XMLBuilder stack overflow (preserveOrder) | 5.3.8 |
  | GHSA-m7jm-9gc2-mpf2 / CVE-2026-25896 | critical | regex injection in DOCTYPE entity names | 5.3.5 |
  | GHSA-jmr7-xgp7-cmfj / CVE-2026-26278 | high | DOCTYPE entity expansion DoS | 5.3.6 |
  | GHSA-37qj-frw5-hhjh / CVE-2026-25128 | high | numeric entity RangeError DoS | 5.3.4 |

  Older advisories: CVE-2024-41818 (ReDoS, fixed 4.4.1), CVE-2023-26920 (prototype pollution, fixed 4.1.2), CVE-2023-34104 (fixed 4.2.4).
- **`Bun.XML` exists in Bun 1.4.5** (`bun-types@1.4.5` `namespace XML`; `typeof Bun.XML.parse === "function"`). The doc comment calls it "a conforming, non-validating XML processor"; "Internal entities are expanded (within an expansion limit)…; External DTDs and external entities are never read. Nothing is coerced: every value is a string." It throws `SyntaxError` for malformed input or exceeded expansion limits, and `RangeError` for over-deep nesting. Probe:
  - The pom parsed, with `@xmlns` attribute keys and `modules.module: ["core","web"]`.
  - Billion laughs → `SyntaxError: … Entity expansion exceeds the amplification limit`.
  - XXE → entity kept as text `&x;`, no file read.
  - `&amp;` decoded to `&`.
  - Malformed → `SyntaxError: Expected closing tag </a>`.
  - 100k-deep → `RangeError`. `__proto__` → own key, no pollution.
  - There is **no `isArray` option**: a single `<module>` comes back as a string, not `[string]`, so normalize with a `toArray()` helper.
- **Decision impact:** this **contradicts the decided design**. Per the AGENTS.md "built-ins first" rule, `Bun.XML.parse` is the better fit for `pom.xml`: no dependency, strict well-formedness, never reads external entities, and a built-in amplification limit. If `fast-xml-parser` is kept, pin `>=5.12.1`, run `XMLValidator.validate` first, and keep `processEntities: false`.

## 7. TypeScript path-alias semantics to mirror

Sources: [Modules reference — `paths`, `baseUrl`, extension substitution, `exports`](https://www.typescriptlang.org/docs/handbook/modules/reference.html), [tsconfig `extends`](https://www.typescriptlang.org/tsconfig/extends.html), [TS 5.0 release notes (array `extends`)](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-0.html), [TS 6.0 release notes](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-6-0.html), [Node.js packages](https://nodejs.org/api/packages.html).

- **`paths`:**
  - Values resolve relative to `baseUrl` if set, otherwise relative to the tsconfig that defines them.
  - Each pattern may contain **a single `*`**, which binds any string and is substituted into each target.
  - When several patterns match, "the pattern with the longest matching prefix before any `*` token is used". In the docs example, `foo/bar` beats `foo/*`, which beats `*`.
  - Target arrays are **fallbacks**, tried in order until one resolves.
  - `paths` applies only to bare specifiers. After substitution, resolution proceeds as a relative path, so `exports` is **not** applied to a `paths` hit.
- **`baseUrl`:**
  - It resolves bare specifiers before `node_modules` lookups and never affects relative specifiers. It has not been required for `paths` since TS 4.1.
  - **TS 6.0 deprecated `baseUrl`**: it "will no longer be considered a look-up root", and "TypeScript 7.0 will not support any of these deprecated options". npm `typescript` `latest` is now `7.0.2`.
  - Repos in the wild still carry `baseUrl`, so mirroring TS 5.x behaviour (prefix for `paths` plus lookup root) remains the useful choice. Flag it as legacy.
- **`extends`:**
  - A string path to another config file; "may use Node.js style resolution" (package names such as `@tsconfig/strictest/tsconfig.json`).
  - The base loads first, then is overridden. Relative paths in each file resolve **relative to the file they originated in**.
  - `files`/`include`/`exclude` from the child overwrite the base's. `references` is not inherited. Circular `extends` is not allowed.
  - **Array form (TS 5.0+):** `["a","b","c"]` behaves "like extending c directly, where c extends b, and b extends a"; later entries win.
- **`.js` → `.ts` mapping:** extension substitution applies in every mode. A runtime lookup of `./mod.js` makes TS try `./mod.ts`, `./mod.tsx`, `./mod.d.ts`, then `./mod.js`. `.mjs` maps to `.mts`/`.d.mts` and `.cjs` to `.cts`/`.d.cts`. TS "never supports omitting a `.mjs/.mts` or `.cjs/.cts` extension".
  - `bundler`: extensionless relative paths and directory `index` modules are supported.
  - `node16`/`nodenext`: per the docs' "Supported features" table, `import` requires full relative paths (no extensionless, no directory modules), while `require` allows both. The ✅/❌ glyphs were lost in text extraction, so this per-cell reading is **partly unverified**; the docs prose confirms "Extensionless relative paths are not supported in import paths in Node.js".
- **`exports` (workspace packages):**
  - Under `node16`/`nodenext`/`bundler`, TS "follows Node.js's package.json `exports` spec … exactly", then applies extension substitution to the result.
  - TS always matches `types` and `default`. `node16`/`nodenext` add `node` plus `import` or `require` by syntax; `bundler` adds `import` or `require` by syntax. `customConditions` adds more.
  - Node: "key order is significant. During condition matching, earlier entries have higher priority." Nested condition objects are allowed.
  - `*` subpath patterns are pure string replacement; all `*` on the right are replaced, `/` included. `null` targets exclude subpaths.
  - Any `exports` blocks subpaths not listed.
- **Decision impact:**
  - The alias resolver implements single-`*` patterns with longest-prefix selection, ordered fallbacks, per-file-relative `extends` (string or array, last wins), and `.js`/`.mjs`/`.cjs` → TS extension substitution.
  - Workspace-package `exports` resolution walks conditions in object order against `["types","import","default"]` (or `require` for CJS syntax). Do not apply `exports` after a `paths` hit.
  - `extends` that points into `node_modules` cannot be resolved from a source tarball; record it as unresolved.

## 8. Manifest grammars (facts the hand parsers need)

- **PEP 508 / [dependency specifiers](https://packaging.python.org/en/latest/specifications/dependency-specifiers/):**
  - `specification = wsp* (url_req | name_req) wsp*`.
  - `name_req = name wsp* extras? wsp* versionspec? wsp* quoted_marker?`; `url_req = name wsp* extras? wsp* urlspec (wsp+ quoted_marker?)?` (`name @ url`). `extras = '[' a, b ']'`; `quoted_marker = ';' marker`.
  - Names are letters/digits with `-_.` inside. Parenthesized version specs are accepted for compatibility, e.g. Poetry 2 writes `"requests (>=2.23.0,<3.0.0)"` ([Poetry docs](https://python-poetry.org/docs/dependency-specification/)).
  - Compare names after [normalization](https://packaging.python.org/en/latest/specifications/name-normalization/).
- **`requirements.txt` ([pip format](https://pip.pypa.io/en/stable/reference/requirements-file-format/)):**
  - A line ending in an unescaped `\` continues onto the next line. A line starting with `#`, or whitespace followed by `#`, is a comment; comments are stripped *after* continuations are joined.
  - Lines may be options (`-r`, `-c`, `-e`, `-i`, `--index-url`, `-f`, `--hash`, …), requirement specifiers, archive URLs or paths, or `-e` VCS URLs.
  - `${VAR}` environment variables are expanded by pip. Never expand them; treat them as literal text.
- **PEP 621 [`[project]`](https://packaging.python.org/en/latest/specifications/pyproject-toml/):** `dependencies` is an array of dependency-specifier strings. `optional-dependencies` is a table of extra name → array of specifiers, and may self-reference `"proj[gui]"`. Both may be listed in `dynamic`, so a static list may be incomplete.
- **PEP 735 [`[dependency-groups]`](https://packaging.python.org/en/latest/specifications/dependency-groups/):** group name → list of specifier strings or `{include-group = "name"}` tables. Normalize names; error on duplicates after normalization. Includes expand in place and must not cycle; the reference implementation raises on a cycle.
- **Poetry ([managing dependencies](https://python-poetry.org/docs/managing-dependencies/)):**
  - Main dependencies live in `project.dependencies` (PEP 621) or legacy `[tool.poetry.dependencies]`: TOML tables of name → string constraint or table (`version`, `path`, `git`, `url`, `optional`, `extras`, `markers`, …).
  - Groups live in `[dependency-groups]` (PEP 735) or `[tool.poetry.group.<group>.dependencies]`.
  - `python = "^3.10"` sits in `tool.poetry.dependencies` and is not a package (Poetry convention; **unverified** in the fetched page).
  - Legacy `[tool.poetry.dev-dependencies]` is **unverified** (not on the current docs page).
- **Cargo ([specifying dependencies](https://doc.rust-lang.org/cargo/reference/specifying-dependencies.html), [workspaces](https://doc.rust-lang.org/cargo/reference/workspaces.html)):**
  - Dependency tables: `[dependencies]`, `[dev-dependencies]`, `[build-dependencies]`, and `[target.'<cfg or triple>'.{dependencies,dev-dependencies,build-dependencies}]`.
  - Values are a version string or a table with `version`/`path`/`git`/`registry`/`package` (rename)/`optional`/`features`.
  - `workspace = true` inherits from `[workspace.dependencies]`; only `optional`, `features`, and `default-features` may be combined with it.
  - `[workspace]` has `members` (paths; "supports globs … like `*` and `?`") and `exclude`. Path dependencies inside the workspace directory automatically become members.
- **Go ([go.mod reference](https://go.dev/ref/mod)):**
  - Lexer: newlines are significant. `//` comments run to end of line; `/* */` is not allowed. Strings are `"…"` (with `\` escapes) or `` `…` `` (raw); identifiers are runs of non-whitespace.
  - Every directive has a single form and a `( … )` block form.
  - `go.mod` directives: `module` (exactly one), `go`, `toolchain`, `godebug`, `require` (`path version` with an optional `// indirect` comment), `exclude`, `replace` (`path [version] => filepath` or `=> path version`), `retract` (`version` or `[v1, v2]`), `tool` (Go 1.24+), `ignore`.
  - The EBNF `Directive` production omits `toolchain` and `godebug`, but both have their own productions on the same page.
  - `go.work` has `go`, `toolchain`, `use` (`FilePath`, block form allowed), and `replace` (same grammar as `go.mod`).
- **Decision impact:**
  - The hand parsers for `requirements.txt` and `go.mod`/`go.work` follow these grammars line by line: join continuations, strip comments, then tokenize. Unknown directives or options are skipped with a diagnostic, never an error.
  - Python dependency names are normalized for comparison. Cargo workspace membership is `glob(members) − exclude` plus path dependencies. `replace => ./local` in `go.mod` and `use` in `go.work` are the local-module edges.
