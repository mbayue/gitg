# Deep Modules (`server/modules/` and `server/engines/`)

Each immediate child folder under `server/modules/<name>/` and `server/engines/<name>/` is a **deep module**: a lot of behaviour behind a small public interface.

```text
server/modules/<name>/
├── index.ts        # Public entry point (keep small; avoid barrel re-exporting everything)
├── lib/            # Private implementation: free to import each other, hidden from outside
└── tests/          # Module tests + fixtures: exercise the module only through its entry points
```

Import a module **only through its root entry points** (`index.ts` or another small root entry point — avoid giant barrel files that re-export an entire `lib/` subtree).

## Enforced boundary rules

Checked mechanically by `bun run lint:boundaries` (included in `bun run check` and CI via `.dependency-cruiser.cjs`):

1. **Entry-point boundary:** Code outside a module (app code or another module) may import only its root entry points, never files inside subfolders (`lib/`, `tests/`, etc.). `server/db` is likewise importable from outside only via `server/db/index.ts`.
2. **Intra-module freedom:** Files inside a module's `lib/` and root entry points may import each other freely.
3. **Tests through entry points:** Tests under `<module>/tests/` may import any module's entry points and their own `tests/` fixtures, but never any module's internal subfolders (not even their own).
4. **Private test fixtures & no cycles:** Non-test code may never import `<module>/tests/`, and circular dependencies are forbidden across `server/`.
