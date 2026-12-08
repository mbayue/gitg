# Analysis jobs run in a terminable Bun Worker thread, with the private token encrypted in the job

Status: accepted

Each `AnalysisJob` is a `pg-boss` job on an `exclusive` queue keyed by `owner/repo@sha@scope@analyzerVersion`. The job handler hands the whole compute pipeline (tarball download, parse, graph build) to a long-lived **Bun `Worker` thread** and enforces the 120 s timeout and cancellation by calling `worker.terminate()` and spawning a fresh thread. A private repository's GitHub token travels in the job payload only as AES-256-GCM ciphertext under a dedicated `TOKEN_ENCRYPTION_KEY`, and the job row is deleted on every terminal outcome.

## Considered Options

- **Terminable Worker thread (chosen):** `parseSnapshot` is synchronous CPU work that only sees an `AbortSignal` between files, and `pg-boss` aborts `job.signal` on expiry or cancel but never stops the handler. Terminating the thread stops a running parse in 19-55 ms, frees its memory, and keeps the HTTP event loop responsive whether the consumer runs inside the API process or as its own process (see `docs/research/m4-bun-workers.md`).
- **Parse directly in the `pg-boss` handler:** Simpler, but blocks the API event loop when the worker runs in-process, and a timed-out job keeps burning CPU until the parse ends.
- **Child process per job:** Strong isolation, but re-initialises the tree-sitter runtime and seven grammars for every job (about 0.5-1 s) and needs its own IPC.
- **Token held only in API memory (private analyses not queued):** Keeps the token out of Postgres, but breaks the separate-worker topology and loses work on restart.

## Consequences

- `pg-boss` keeps finished jobs and their `data` for 7 days by default, so the handler deletes the job row on every terminal outcome (success, permanent failure, the last retry, and cancel), and the hourly cleanup removes any row left by a failed delete or a crash (`docs/research/m4-pg-boss.md`).
- Cancelling a running job reaches the handler through `job.signal` only when the queue sets `heartbeatSeconds`, so cancellation latency is bounded by the heartbeat interval.
- The thread is spawned with an empty `env` and receives the decrypted token in its job message, so database URLs and server secrets never enter it.
- A pure WebAssembly loop that never calls back into JS cannot be terminated (oven-sh/bun#44886); tree-sitter parsing calls back often enough, but any future WASM engine must be checked for this.
- The worker entry is loaded with `new Worker(new URL(...))`, so production runs from source; a bundled build must list it as a separate entrypoint.
