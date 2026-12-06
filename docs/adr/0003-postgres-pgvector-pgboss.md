# PostgreSQL with pgvector, Drizzle ORM, and pg-boss (no Redis upfront)

Status: accepted

We use **PostgreSQL + `pgvector` + Drizzle ORM** as the single persistent data store for `Analysis` snapshots, metrics, Git history, and `CodeChunk` vector embeddings, and **`pg-boss`** on the same Postgres database for durable background `AnalysisJob` processing (with SSE progress streaming). We deliberately omit Redis until load benchmarks justify adding a second stateful service.

## Considered Options

- **PostgreSQL + `pgvector` + `pg-boss` (chosen):** Fixes v3's volatile in-memory cache and vector store, provides ACID snapshots and `pgvector` retrieval, and avoids hand-rolling a `FOR UPDATE SKIP LOCKED` job queue with retries, heartbeats, and dead-letter handling.
- **SQLite (`bun:sqlite`) + `sqlite-vec`:** Zero external containers, but weaker write concurrency and native vector-extension friction on Windows/Bun.
- **PostgreSQL + Redis + custom worker queue:** Extra stateful service to run and keep synchronized before traffic requires it.

## Consequences

- Local development requires Docker Compose (`pgvector/pgvector`) for Postgres, including a dedicated `gitg_test` database for integration tests.
- Cached public `Analysis` records keyed by `owner/repo@sha` return immediately (`200`) without re-enqueuing work; uncached or heavy indexing runs asynchronously (`202`) with live SSE progress over `/api/v1/analyses/:id/events`.
- `AnalysisJob` follows the lifecycle `pending` → `running` → `completed` | `failed` | `retry_wait` | `cancelled`, relying on `pg-boss` for `singletonKey` idempotency/per-repo deduplication, retry limits with exponential backoff, 120s leases/timeouts, stale-job recovery, and cancellation (`AbortSignal` checked between stages).
- SSE progress streams emit `{ analysisId, timestamp, stage, progress, message? }` across stages (`analysis.queued`, `analysis.started`, `repository.fetching`, `repository.indexing`, `repository.parsing`, `graph.building`, `metrics.calculating`, `search.indexing`, and terminal `analysis.completed` / `analysis.failed` / `analysis.cancelled`), coordinated via Postgres (`analysis_jobs` + `LISTEN/NOTIFY`).
- If high-concurrency pub/sub or sub-millisecond caching is later needed, Redis can be introduced behind a narrow adapter without changing domain modules.
