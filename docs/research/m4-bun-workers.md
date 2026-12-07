# M4 Research Notes: Bun Worker for the compute pipeline

Primary-source check of running download + parse + graph build in a Bun `Worker` per pg-boss job, with `terminate()` on deadline or cancel.

- **Probe environment:** Windows 11, Bun `1.4.5`, `bun-types@1.4.5`, scratch dir `%TEMP%\gitg-m4-workers` (outside the repo). Probes import `server/engines/parser/index.ts` and the grammar wasm from the repo's `node_modules` by absolute path. Run on 2026-12-07.
- Sources: [Bun Workers docs](https://bun.com/docs/runtime/workers) (source: `oven-sh/bun` `docs/runtime/workers.mdx`), `docs/compiler/executables.mdx`, `node_modules/bun-types/bun.d.ts` (`interface WorkerOptions`, line 648), GitHub issues cited inline. Anything not confirmed is marked **unverified**.

## Summary and recommendations

1. **The plan works.** Each worker gets its own JS realm and its own copy of the parser engine's module state, so `Parser.init` runs once per worker and two workers parse at the same time (§2).
2. **`terminate()` is fast for our workload but not for every workload.** A JS busy loop and a running `parseSnapshot` both closed in 4–89 ms with no CPU left burning. A WebAssembly loop that never calls back into JS is **never** stopped ([oven-sh/bun#44886](https://github.com/oven-sh/bun/issues/44886), reproduced here). tree-sitter parsing calls JS often enough (input callback, `progressCallback`) to stay killable. Keep the engine's `progressCallback` and never add a pure-wasm hot loop. As a backstop, the pg-boss handler should fail the job and replace the worker even if `close` never arrives, and log a `worker_terminate_stuck` metric.
3. **Keep one long-lived warm worker per process; respawn only after `terminate()`.** Spawn + engine init costs 0.3–1.0 s and the first parse runs about 1.7x slower than a warm one (§6). Pre-spawn the replacement right after a terminate so the next job does not pay it.
4. **Return the graph as a JSON string (or a transferred `Uint8Array`), not as an object.** A 19 MB structured-clone object took 605 ms and stalled the main loop for 137 ms; a string took 13 ms and a transfer 0 ms (§5). Have the main thread hand the string to Postgres (`$1::jsonb`) without `JSON.parse`, which would cost about 155 ms of main-thread time.
5. **Install `self.onmessage` before any top-level `await`, and load the engine with dynamic `import()`.** Bun drops messages that arrive while no handler is installed, including during a statically imported module's top-level await (docs; [#44574](https://github.com/oven-sh/bun/issues/44574) closed as intended).
6. **Pass `env: {}` (or a small allowlist) and send the GitHub token in the job message.** By default the worker inherits all of `process.env`, which includes `DATABASE_URL` and other secrets the compute thread does not need.
7. **Layout:** `server/modules/<module>/lib/compute.worker.ts` spawned with `new Worker(new URL('./compute.worker.ts', import.meta.url), { env: {} })` from a sibling file in the same `lib/`. In Docker, run source (`bun server/index.ts`, as `package.json` `start` already does) with `node_modules` installed. Resolve wasm inside the worker with `import.meta.resolve('<pkg>/<file>.wasm')` and read it with `Bun.file` (§7). Do not use plain `bun build --outdir`, which leaves the `.ts` URL unrewritten.

## 1. Worker API in Bun 1.4.5

- **Creation:** `new Worker(url | string, options)`. `type: "module"` is unnecessary ("In Bun, this does nothing", `bun.d.ts`); ESM/TS work without a build step. String specifiers resolve "relative to the project root (like typing `bun ./path/to/file.js`)" (docs), so use `new URL('./x.ts', import.meta.url)`, which resolves relative to the calling file. A script that fails to resolve emits `error` (probe: `BuildMessage: ModuleNotFound resolving ".../out5/lib/compute.worker.ts"`).
- **Options (`bun.d.ts` `WorkerOptions`):** `name`, `smol` (JSC small heap, "less memory, slower"), `ref`, `argv` (appended to `Bun.argv`), `env` (initial `process.env`; `SHARE_ENV` shares it), `preload` (string or array, like `--preload`). Probe: `argv: ['--flag']` gave `Bun.argv.slice(2) = ["--flag"]`; `env: { ONLY: '1' }` gave `Object.keys(process.env) = ["ONLY"]` with no `PATH`.
- **Lifetime:** workers are ref'd by default (docs). The `bun-types` comment `@default false` on `ref` is wrong: probe `refm.ts` with a `message` listener kept the process alive for more than 4 s by default and exited at once after `unref()`.
- **Events:** `open` (Bun-only, fired 84 ms after `new Worker`), `message`, `error`, `close` (Bun-only; fires "when a worker has been marked as terminated. The worker itself can take some time to fully exit"; `code` is the `process.exit()` code or 0). Messages posted before the worker script has run are queued, then delivered to whatever handler the synchronous part of the script installed.
- **postMessage:** HTML structured clone, with fast paths for pure strings and flat objects of primitives (docs). Transferables work: after `postMessage(u8, [u8.buffer])` the worker-side length was 0.
- **APIs inside a worker (probe `worker.ts` `apis`):** all worked. `Bun.isMainThread=false`; `Bun.file().json()`; `fetch` to a `Bun.serve` on the main thread; `new Bun.CryptoHasher('sha256', key)` (HMAC); `node:zlib` `gzipSync`/`gunzipSync`; `node:stream/promises` `pipeline(Readable, createGunzip(), …)`; web `DecompressionStream('gzip')`. Each decoded 500 bytes correctly.

## 2. web-tree-sitter inside workers (per-thread state)

Each worker is a separate JS global, so `engine.ts`'s module-level `runtimeReady`/`runtimeBytes` and Emscripten's module state are per worker. Probe `bun main.ts two` started two workers at once, each running `createParserEngine` + `parseSnapshot` on 250 generated files (200 TS + 50 Python):

```
A: initMs 916, parseMs 1236, imports 500, metrics 250, diagnostics 0
B: initMs 918, parseMs 1301, imports 500, metrics 250, diagnostics 0   wall 2264 ms
warm A (2nd parse, same worker): parseMs 747
```

## 3. `terminate()`: latency, CPU, memory, known bugs

Probe `bun main.ts busy` (`close` latency, then process CPU over the next second):

```
busy loop: terminate->close 18.0 / 4.0 / 3.9 ms; CPU next 1 s: 78 ms (≈ idle, threads gone)
mid-parseSnapshot (6000 TS + 1500 py files, 1.5 s in): 54.8 / 49.5 / 18.9 ms; CPU next 1 s: 0 ms; no late 'parsed' message
```

Probe `wasm-main.ts` (one process per mode, CPU measured 0.5–2.5 s after terminate, SharedArrayBuffer stamp written by JS):

```
wasm (pure (loop (br 0))):        close NEVER; CPU 1907 ms / 2 s  -> thread keeps spinning (#44886)
wasm-call (loop calls a JS import): close 2 ms;  CPU 0 ms
ts-big (31 MB TS, Parser.parse, no callback):     close 30-89 ms; CPU 0 ms
ts-big + progressCallback:                        close 10-61 ms; CPU 0 ms
```

`process.exit()` on the main thread still exits with a stuck wasm worker.

**Memory (`bun main.ts rss N`):** after the first cycle RSS levels off and does not grow.

```
10 full cycles (spawn, init, parse 1000 files, terminate):  baseline 18.2 MB, peak 112-121, after 49.8-55.1, final 51.7 MB
25 cycles terminated 1.5 s into a parse:                     baseline 19.1 MB, peak 92-116, after 48.0-58.0, final 54.8 MB
```

**Relevant Bun issues:** docs warn the API "is still experimental (particularly for terminating workers)".
- [#44886](https://github.com/oven-sh/bun/issues/44886) (open): terminate does not stop a worker running WebAssembly. Reproduced above for pure wasm only.
- [#44216](https://github.com/oven-sh/bun/issues/44216) (open): a busy worker keeps running JS for tens to hundreds of ms after terminate. Matches the 4–89 ms seen here. Any side effects the worker performs (it should have none beyond `postMessage`) could still happen in that window.
- [#45252](https://github.com/oven-sh/bun/issues/45252) (open): terminate during N-API addon load aborts the process. gitg's worker loads no native addons; keep it that way.
- [#41022](https://github.com/oven-sh/bun/issues/41022) (closed, fixed in 1.4.x): segfault terminating a still-loading worker. Fixed, but waiting for a `ready` message before handing out jobs avoids that window anyway.
- [#49611](https://github.com/oven-sh/bun/issues/49611) (closed): one fd + 528 KiB leaked per worker in 1.3.14; fixed in 1.4.0 (#37075).

## 4. Main event-loop responsiveness

Probe `bun main.ts jitter`: a 10 ms `setInterval` on the main thread, extra delay over 10 ms:

```
baseline, no worker (5 s sleep):     ticks 417, p50 1.4  p99 10.8  max 95.1 ms, >50 ms: 1
worker parsing 3750 files (11.7 s):  ticks 981, p50 1.2  p99 22.5  max 65.2 ms, >50 ms: 2
worker posts 19 MB object:           max 137.5 ms (main-thread deserialize)
worker posts 19 MB string:           max 6.0 ms
```

The worker's parsing does not block the main loop: the median stays at about 1 ms and the rare 50–95 ms outliers also show up with no worker running (Windows timer noise). The one real stall comes from receiving a large cloned object.

## 5. Message cost (≈19 MB graphology-shaped export: 60k nodes, 90k edges)

```
object:   stringify n/a, postMessage call 458 ms (worker), post->receive 605 ms, main decode 0 ms
string:   JSON.stringify 114 ms (worker), postMessage 12 ms, post->receive 13 ms, JSON.parse on main 155 ms
transfer: JSON.stringify + TextEncoder in worker, postMessage 0 ms, receive 0 ms, decode+parse on main 155 ms
```

Use a string or a transferred `Uint8Array`. Keep the small dependency lists as plain objects.

## 6. Startup cost and warm workers

- `new Worker` to the first message: 118 ms on a cold transpile cache (`open` at 84 ms).
- Engine init in a fresh worker (dynamic import + read 5.4 MB of wasm + `Parser.init` + 7 `Language.load`): 181–451 ms per spawn when alone (one outlier of 887 ms), 916 ms when two workers start together.
- JIT warm-up: the same 250-file parse took 1236 ms cold and 747 ms warm in the same worker.

Respawning per job would add about 0.5–1.5 s to every job. A warm worker that is replaced only after a terminate is clearly worth it. Process RSS peaked at 92–121 MB while a worker parsed 1000 files (§3); idle warm-worker RSS was not measured separately.

## 7. File layout, bundling and wasm loading

```
server/modules/<module>/lib/compute.worker.ts   // self.onmessage first, then `await import('../../../engines/parser')`
server/modules/<module>/lib/compute-pool.ts     // new Worker(new URL('./compute.worker.ts', import.meta.url), { env: {} })
```

Bundling probe (`%TEMP%\gitg-m4-workers\b`, worker at `src/lib/compute.worker.ts`):

```
bun src/index2.ts                                               -> echo:hi
bun build src/index2.ts --target bun --outdir out5; bun out5/index2.js -> ERR ModuleNotFound ".../out5/lib/compute.worker.ts"
bun build src/index.ts src/lib/compute.worker.ts --outdir out2  -> emits lib/compute.worker.js, but index.js still points at ".ts"; worker never starts
bun build src/index.ts --compile                                -> worker never starts (not an entrypoint)
bun build src/index.ts src/lib/compute.worker.ts --compile      -> echo:hi
```

This matches `docs/compiler/executables.mdx`: "`bun build --compile` needs the worker file listed as an entrypoint", and `new Worker(new URL("./my-worker.ts", import.meta.url))` is a supported form. Recommendation: no bundling. The Docker image runs `bun server/index.ts` from source with `node_modules`. If a single executable is wanted later, list the worker as a second `--compile` entrypoint.

**Wasm bytes:** read them inside the worker from `node_modules`, resolved with the module resolver instead of hard-coded paths. `Bun.resolveSync(spec, 'server/modules/x')` resolved all 8 specifiers (`web-tree-sitter/web-tree-sitter.wasm`, `tree-sitter-typescript/tree-sitter-{typescript,tsx}.wasm`, `tree-sitter-{javascript,python,go,rust,java}/tree-sitter-*.wasm`). `web-tree-sitter` explicitly exports `./web-tree-sitter.wasm`; the grammar packages have no `exports` field, so any subpath resolves. `import.meta.resolve` uses the same resolver (**unverified** by a separate probe). Reading 5.4 MB per spawn is cheap compared to `Parser.init`. Copying assets is only needed for `--compile`, where a `with { type: "file" }` import would embed them (**unverified**).
