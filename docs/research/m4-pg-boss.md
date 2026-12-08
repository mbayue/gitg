# M4 research: pg-boss 12 for analysis jobs

Researched against `pg-boss@12.41.0` (npm latest, schema version 48) on Bun 1.4.5 with its bundled `pg@^8.23.1` driver. Docs are cited at the `12.41.0` tag (`D:` = `https://github.com/timgit/pg-boss/blob/12.41.0/docs/`). Source is cited from the published package (`pg-boss@12.41.0/dist/*.js`). Probe output comes from `$env:TEMP\gitg-m4-pgboss\probe.ts`, run against `gitg_test` with `schema: 'pgboss_probe'`. The schema was dropped afterwards.

## Summary and recommendations

| Need | Recommendation | Evidence |
| - | - | - |
| Dedup per Analysis | `createQueue('analysis', { policy: 'exclusive' })` plus `singletonKey: owner/repo@sha@scope@analyzerVersion`. `send()` returns `null` while a job with that key is `created`, `retry` or `active`. `stately` and `short` still accept a second job while the first is active, so they would run duplicates. | Probe B, `D:api/queues.md` "Job states that hold a key" |
| Retries | Queue options `retryLimit: 2, retryDelay: 2, retryBackoff: true, retryDelayMax: 60`. For permanent errors, use `work(..., { perJobResults: true })` and return `{ status: 'deadletter' }`. With no DLQ configured, that fails the job terminally and skips the remaining retries. The other option is to catch the error, record it on the Analysis row, and return normally. | Probe F, `types.d.ts` `JobResult` |
| 120 s timeout | `expireInSeconds: 120` on the queue. pg-boss fails the attempt and aborts `job.signal`, but it **does not stop the handler**. The parser engine is synchronous (see repo memory), so the handler must check `job.signal` between files and pass it to `fetch`. Otherwise the worker slot stays busy (`handler_overrun` warning). | Probe C, `D:api/workers.md` |
| Cancel | `boss.cancel('analysis', id)` works for queued and active jobs, but it only changes state. A running handler finds out only if the queue sets `heartbeatSeconds` (min 10). The heartbeat then aborts `job.signal` with "no longer active under this worker's claim". Use `heartbeatSeconds: 10` and optionally `heartbeatRefreshSeconds` on `work()`. | Probe D |
| Token must not persist | pg-boss keeps finished jobs **in the same `job` table with `data` intact** for `deleteAfterSeconds` (default 7 days). The delete sweep runs only every `maintenanceIntervalSeconds` (default 1 day). So: (1) call `boss.deleteJob(name, job.id)` in the handler's `finally` on every terminal outcome (success, permanent failure, `retryCount >= retryLimit`); (2) on user cancel, call `cancel` and then `deleteJob` (or only `deleteJob`); (3) have the hourly cleanup job call `boss.deleteStoredJobs('analysis')` as a backstop for crashed workers; (4) set `deleteAfterSeconds` and `retentionSeconds` to about 3600 and lower `maintenanceIntervalSeconds`. Analysis status belongs in our own table, never in pg-boss `output`. | Probe E, `plans.js` `deletion()` |
| 50-job cap | Don't use `getQueue()`. Its counts come from a cache that is up to ~60 s stale (it returned 0 right after 3 sends). Count queued Analyses in our own table, or call `findJobs('analysis', { queued: true, limit: 51 })`, inside the enqueue transaction (`send(..., { db })`). | Probe G |
| Cleanup schedule | `boss.schedule('analysis-cleanup', '0 * * * *')` from every process at boot (idempotent). Each occurrence is sent once even with several instances running. | Probe H, `D:api/scheduling.md` |
| Schema | `new PgBoss({ connectionString, schema: 'pgboss' })`. `start()` creates and migrates its own schema under advisory locks. Keep it out of Drizzle: list only `public` in `drizzle.config.ts` `schemaFilter` so drizzle-kit never diffs or drops `pgboss.*`. | `D:install.md`, `D:api/ops.md` |
| Worker placement | The same code works in the API process or a separate one. Run `work()` in a worker process that calls `start()`. The API can `send()` from its own instance (`supervise`/`schedule` on one or both is fine, since they coordinate through the DB). Shut down with `stop({ graceful: true, timeout: 30000 })`. | `D:api/ops.md` |
| Errors | Register `boss.on('error', ...)` (pino) **before** `start()`, plus `boss.on('warning', ...)`. Without an error listener the EventEmitter throws and the process dies. | `D:api/events.md` |

## 1. API overview (v12)

- **Import and constructor:** `import { PgBoss } from 'pg-boss'` takes `new PgBoss(connectionString | options)`. The options cover connection settings (`connectionString`, `max` = 10, `connectionTimeoutMillis`, `schema` = `pgboss`, `db` to bring your own pool) and the switches `supervise`, `schedule`, `migrate`, `createSchema` (all default true). The intervals are `superviseIntervalSeconds` 60, `monitorIntervalSeconds` 60, `maintenanceIntervalSeconds` 86400, `cronMonitorIntervalSeconds` 30 (allowed 1 to 45). Also `useListenNotify`. Sources: `D:api/constructor.md`, `dist/types.d.ts` `ConstructorOptions`, `dist/attorney.js:711`.
- **start/stop:** `start({ attempts })` installs or migrates the schema, then starts maintenance and cron. `stop({ graceful = true, timeout = 30000 ms, close = true })` stops fetching and waits for active handlers up to `timeout`. Jobs still running after that are failed and their signals aborted. Source: `D:api/ops.md`.
- **createQueue is required:** probe A printed `send w/o createQueue threw: Queue nope does not exist`. `createQueue` is idempotent and should run at boot.
- **Policies** (`D:api/queues.md`):

| Policy | States that hold a key | Meaning for gitg |
| - | - | - |
| `standard` | none | no dedup |
| `short` | `created` | dedups only while queued |
| `singleton` | `active` | unlimited queued, 1 active per key |
| `stately` | one job each in `created`, `retry`, `active` | 1 queued + 1 active per key; a retry may be forced to `failed` |
| `exclusive` | one job across `created`/`retry`/`active` | **one live job per key (our case)** |

- **Queue/send options** (`QueueOptions`, can be overridden per `send()`): `expireInSeconds` (default 900, range 1 to 1209600), `retentionSeconds` (how long a job may wait in created/retry, default 14 d), `deleteAfterSeconds` (how long finished jobs are kept, default 7 d, `0` = never delete), `retryLimit` (default **2**), `retryDelay` (0), `retryBackoff` (false), `retryDelayMax`, `heartbeatSeconds` (≥10). Job options: `id`, `priority`, `startAfter`, `singletonKey`, `singletonSeconds`, `deadLetter`, `group`. Pass `db` to enqueue inside a caller transaction (adapters exist for Drizzle and others, see README). v12 has no `archive*` options and no archive table (probe E lists the tables: `bam,instance,job,job_common,job_dependency,queue,queue_stats*,schedule,subscription,version,warning`).
- **work():** `work(name, options?, handler)` with `batchSize` (1), `pollingIntervalSeconds` (2, min 0.5), `localConcurrency`, `groupConcurrency`, `heartbeatRefreshSeconds`, `perJobResults`, `transactional`, `includeMetadata`. The handler is `(jobs: Job[]) => Promise<output>`, always an **array**, and each job is `{ id, name, data, retryCount, expireInSeconds, heartbeatSeconds, signal }`. A throw fails the whole batch and retries it under the retry policy. Sources: `D:api/workers.md`, `types.d.ts` `WorkHandler`/`Job`.
- **Fail without retry:** a perJobResults result with `status: 'deadletter'` "fails the job terminally ... bypassing any remaining retries" (`types.d.ts` `JobResult`, `dist/manager.js` `reinsertFailedJobs` `canRetry = !forceTerminal && ...`). Nothing marks a thrown error as unretryable.

```text
probe F (retryLimit 2, backoff): permanent -> state failed retryCount 0 | transient -> state retry retryCount 0
```

## 2. Dedup probe (send twice with the same key, fetch the first so it goes active, send twice more)

```text
B standard:  queued1=true queued2=<uuid> afterActive3=id   afterActive4=id
B short:     queued1=true queued2=null   afterActive3=id   afterActive4=null
B singleton: queued1=true queued2=<uuid> afterActive3=id   afterActive4=id
B stately:   queued1=true queued2=null   afterActive3=id   afterActive4=null
B exclusive: queued1=true queued2=null   afterActive3=null afterActive4=null
```

A rejected `send()` resolves to `null`; it does not throw. The API should treat `null` as "already queued or running" and look up the existing Analysis by key.

## 3. Timeout probe (`expireInSeconds: 2`, `retryLimit: 0`, handler sleeps 4 s)

```text
[4.0s] warning event: handler_overrun
[6.0s] C handler body finished anyway (not killed)
[7.5s] C aborted after 2003ms | state failed retryCount 0 output {"message":"handler execution exceeded 2s",...}
```

`job.signal` (an `AbortSignal`, new in v12's `Job` type) is aborted at expiry, and the attempt is failed or retried at once. The handler keeps running. `dist/manager.js` `#awaitHandlerOverrun` says "The timeout only stops the wait for a handler, not the handler", and the worker fetches nothing until the handler returns. Workers that crash are expired by the supervisor's monitor pass (every `monitorIntervalSeconds`).

## 4. Cancel probe

```text
D cancel queued -> affected 1, state cancelled
D active heartbeat=off: signal aborted after 4002ms (= only when the handler itself returned); final state=cancelled output=null
D active heartbeat=10 (refresh 1s): signal aborted after 1003ms: job ... is no longer active under this worker's claim; final state=cancelled
```

`cancel` is a single `UPDATE ... SET state='cancelled' WHERE state < 'completed'` (`dist/plans.js` `cancelJobs`). In the heartbeat-off run, the signal fired only because pg-boss aborts its own controller when the handler returns, so the cancel itself sent no notification. The handler's later return value is discarded (output stays `null`). With `heartbeatSeconds`, the per-job signal fires within one refresh interval.

**Note (ADR-0008):** the handler does not rely on `job.signal` alone to stop CPU work. ADR-0008's `ComputePool` terminates the worker thread when `job.signal` aborts, so a running parse stops within one heartbeat refresh instead of continuing to completion.

## 5. Data retention and the token

- Finished jobs (completed, failed, cancelled) stay in `pgboss.job` with `data` unchanged (`[21.1s] E completed job row: state completed data {"token":"enc:secret1"} deleteAfterSeconds 604800`).
- Deletion criteria (`dist/plans.js` `deletion()`): `completed_on + deletion_seconds < now()`, or a queued job whose `keep_until` has passed. This runs only on the maintenance sweep (`maintenanceIntervalSeconds`, default 1 day) or on `boss.supervise()`.
- `deleteJob` works from inside the handler, and the completion that follows is a harmless no-op: `E deleteJob from inside handler -> affected 1`, then `still present? 0`. It also works after completion (`remaining 0`). The docs show this pattern ("work() with active job deletion", `D:api/workers.md`).
- `update()` cannot clear `data` on a finished job (`{"jobs":[],"updated":0}`). It only edits jobs that have not started.
- Bulk helpers: `deleteStoredJobs(name)` removes completed, failed and cancelled jobs; `deleteQueuedJobs`; `deleteAllJobs`.
- **Guarantee:** an explicit `deleteJob` on terminal outcomes, plus an hourly `deleteStoredJobs` backstop, bounds token lifetime to about 1 h even after a crash. Retries reuse the same row (same id), so the token must stay in place until the final attempt. Delete on success, on a permanent error, on `retryCount >= retryLimit`, and on cancel.

## 6. Queue size for the 50 cap

```text
G getQueue right after 3 sends: queuedCount 0 activeCount 0 totalCount 0
G getQueueStats force:  [{"queued":3,"active":0,"total":3}]
G findJobs queued:true length 3
```

`getQueue`/`getQueues` read cached counts, refreshed by the monitor about every 60 s. `getQueueStats({ force: true })` recomputes, but "still reuses anything computed in the last minute" (`types.d.ts` `QueueStatsOptions.force`). Neither is safe for an admission check. Use our own Analysis table, or `findJobs`, in the same transaction as the `send`.

## 7. Schedules across processes

```text
H two instances, '*/2 * * * * *' precision second, 9 s -> 4 jobs, created at :06.4 :08.4 :10.4 :12.4 (no duplicates)
```

Per `D:api/scheduling.md`: "Each schedule records the latest occurrence it has sent, and the statement that sends a job moves that record in the same step. Two instances therefore cannot send the same occurrence." Schedules are checked every 30 s (`cronMonitorIntervalSeconds`), and minute precision is the default. Calling `schedule()` again with the same definition at boot "changes nothing". `missed: 'skip'` is the default; use `'once'` so cleanup runs after downtime. At least one instance with `schedule: true` must be running.

## 8. Schema install and migration

- `start()` creates the schema and migrates it automatically, inside `pg_advisory_xact_lock`. Running it from several processes at once is safe (`D:api/ops.md`).
- It needs `CREATE` on the database (`GRANT CREATE ON DATABASE db TO role`), or `createSchema: false` with a schema created beforehand. Runtime-only roles can use `migrate: false` with the documented grants (`D:install.md` "Runtime roles"). The CLI `pg-boss migrate` / `plans` can output the SQL instead.
- Coexistence with Drizzle: pg-boss owns its own schema (`pgboss` by default; schema names must be ≤50 bytes, `[A-Za-z0-9_]` unquoted). Drizzle migrations stay in `public`. Set `schemaFilter: ['public']` (drizzle-kit's default) so `generate`/`push` ignore `pgboss`. Don't reference `pgboss.job` with foreign keys. Uninstall is `DROP SCHEMA pgboss CASCADE`. Test runs can isolate themselves with a per-run `schema` and drop it afterwards, as this probe did.

## 9. Bun compatibility and errors

- The README lists "Node 22.12 or higher, or Bun" and "PostgreSQL 13 or higher". The probe ran every section above under `bun 1.4.5` with the bundled `pg` driver, and no `error` events fired.
- `on('error')` is strongly encouraged, because without a listener Node's EventEmitter throws and exits (`D:api/events.md`). Workers emit `error` on each failed poll while the DB is down and resume when it returns. With a bad port, `start()` rejected; `start({ attempts: n })` retries with backoff. The rejection's message was empty (`I start() rejected: `; the error type was not inspected), so log the whole error object (`code`, nested `errors`), not just `.message`.
- Useful `warning` types: `handler_overrun`, `queue_backlog`, `clock_skew`, `schema_newer`.
