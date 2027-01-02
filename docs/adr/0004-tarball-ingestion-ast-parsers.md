# Octokit tarball snapshot ingestion and AST-based parser adapters

Status: accepted (JS/TS extraction via `Bun.Transpiler.scan()` superseded by ADR-0007)

We use **`@octokit/rest`** (with official retry and throttling plugins) to resolve revisions and download repository snapshots via **`downloadTarballArchive`** in a single API call, parsed through a per-language parser adapter interface backed by **`Bun.Transpiler.scan()`** (+ `tsconfig.json` path-alias resolution), **`Bun.TOML.parse()`**, **`JSON.parse()`**, and **`web-tree-sitter`** (Python, Go, Rust, Java).

## Considered Options

- **Octokit + tarball ingestion + AST parsers (chosen):** Eliminates v3's 50-file content ceiling and regex fragility, enabling full import graphs and complete semantic search indexing per `Revision`.
- **Individual GitHub REST file fetches + regex heuristics:** Simpler archive surface, but hits GitHub rate limits quickly and misses path aliases, multi-line imports, and non-trivial manifests.

## Consequences

- Repository archives are untrusted input and must enforce strict guardrails: max tarball size **100 MB**, max extracted/indexed files **10,000** (prioritizing manifests and source files, setting `truncated: true`), max parsed file **500 KB**, job timeout **120s**, strict zip-slip/path-traversal rejection, and zero execution of repository scripts or lifecycle hooks.
- Octokit remains the single GitHub client for branches, tags, commits, churn, and contributors, wrapped behind an injectable interface so unit tests stay 100% offline via Octokit's `request.fetch` option.

## Amendment (2027-01-02): Git reads the History

Octokit does not read the `History`, because GitHub's API needs a request for every commit or file (#113). `server/modules/history` runs Git itself, which downloads commits and folder lists without the contents of any file, and deletes them after counting. Time, disk, memory and what Git prints are limited, and no hook, filter or configuration of the `Repository` is used. Its tests stay offline: they read from a folder in place of GitHub.
