# M2 Research Notes — GitHub Ingestion & Untrusted Tarball Boundary

Primary-source verification against our M2 plan ([Issue #8](https://github.com/mbayue/gitg/issues/8)) prior to slicing tickets and implementing.

## 1. `@octokit/rest` Streaming Downloads (`parseSuccessResponseBody: false`)

- **Verified latest versions (npm registry):**
  - `@octokit/rest@22.0.1` (built-in TypeScript types)
  - `@octokit/plugin-retry@8.1.1` (built-in TypeScript types)
  - `@octokit/plugin-throttling@11.0.5` (built-in TypeScript types)
- **Primary source (`octokit/request.js` `src/fetch-wrapper.ts`, lines 23–25 & 145–149):**
  ```ts
  const parseSuccessResponseBody =
    requestOptions.request?.parseSuccessResponseBody !== false;
  // ...
  octokitResponse.data = parseSuccessResponseBody
    ? await getResponseData(fetchResponse)
    : fetchResponse.body;
  ```
- **Implication for M2:**
  - Passing `request: { parseSuccessResponseBody: false, signal }` to `octokit.rest.repos.downloadTarballArchive(...)` returns `response.data` as the raw **`ReadableStream<Uint8Array> | null`** (`fetchResponse.body`) — *not* the `Response` object itself and *not* a buffered `ArrayBuffer`.
  - Check `response.headers['content-length']` first for an immediate `413` early rejection, then wrap the `ReadableStream` in our 100 MB compressed byte-counting guard before piping into `DecompressionStream('gzip')`.
  - On HTTP `status >= 400`, `fetch-wrapper.ts` still parses the error response and throws `RequestError` with `.status` and `.response.headers`, regardless of `parseSuccessResponseBody: false`.

## 2. `@octokit/plugin-retry` & `@octokit/plugin-throttling` Gotchas

- **Primary sources:** `octokit/plugin-throttling.js`, `octokit/plugin-retry.js`.
- **Throttling constructor requirement:** `@octokit/plugin-throttling` **throws at construction time** if either `throttle.onRateLimit` or `throttle.onSecondaryRateLimit` is omitted. Both handlers receive `(retryAfter, options, octokit, retryCount)` where `retryAfter` is in seconds; returning `true` sleeps and retries, returning `false` throws immediately.
  - For M2: return `true` only when `retryAfter <= 5` and `retryCount < 2` (never stall inside a 120s timeout budget).
- **Retry `doNotRetry` must include `409` and `429`:**
  - `@octokit/plugin-retry`'s default `doNotRetry` does **not** exclude `409` (empty GitHub repo!) or `429` (handled by throttling). Always set `retry: { doNotRetry: [400, 401, 403, 404, 409, 422, 429, 451], retries: 2 }` so empty repositories and rate-limited requests are never spuriously retried by `plugin-retry`.

## 3. GitHub REST API Status Codes for `getCommit` & `downloadTarballArchive`

- **Primary source:** GitHub REST API docs (`GET /repos/{owner}/{repo}/commits/{ref}`).
- **`409 Conflict`:** Returned when the repository is empty (zero commits). M2 maps this to an empty `Snapshot` (`tree: []`, zero counts, `truncated: false`).
- **`422 Unprocessable Entity` vs `404 Not Found` on `getCommit`:** GitHub returns `422` ("No commit found for SHA: ...") for certain nonexistent or unresolvable refs on an otherwise existing repo, and `404` for others.
  - **Plan refinement:** When `repos.get` succeeds and `repos.getCommit` fails with **`404` or `422`**, map both to RFC 9457 **`404 Not Found`** (`Revision not found`) instead of letting `422` leak as an archive/validation error.
- **GitHub `git archive` `pax_global_header` entry:** GitHub tarballs begin with a top-level `pax_global_header` PAX metadata entry (containing the commit SHA comment) with no `<owner>-<repo>-<sha>/` prefix.
  - **Plan refinement:** In `tar-stream` v3, PAX metadata entries (`pax_global_header`, extended pax headers) are consumed internally and surfaced as `header.pax` on the following entry — the shipped `Header.type` union is `'file' | 'link' | 'symlink' | 'directory' | 'block-device' | 'character-device' | 'fifo' | 'contiguous-file'`, with no `'pax-header'`/`'pax-global-header'` values. Still check `header.type !== 'file'` before validating `<root>/` path prefixes (drain and skip non-`'file'` entries cleanly) and make traversal checks reject unsafe regular file paths regardless.

## 4. `tar-stream` + Bun `1.4.5` `DecompressionStream('gzip')`

- **Verified latest version:** `tar-stream@3.3.0` ships built-in TypeScript types (`@types/tar-stream` is not needed).
- **Empirically verified on local Bun `1.4.5`:**
  - `DecompressionStream('gzip')` streams cleanly: a 2 MB zero-filled buffer compresses to 2,067 bytes (~1,000:1 gzip bomb), and cancelling the reader at a 100 KB cap stops decompression at 131,072 bytes without expanding the rest of the stream.
  - Corrupt gzip input rejects with `TypeError: unexpected end of file` (catch and map to RFC 9457 `422 Unprocessable Content`).
- **Stream drainage rule in `tar-stream`:** Every `extract.on('entry', (header, stream, next) => ...)` handler MUST drain `stream` (`stream.resume()` + call `next()` on `'end'`) even for skipped entries, or the extractor stalls; on fatal cap/zip-slip errors, call `extract.destroy(err)` and cancel upstream readers cleanly.

## 5. `lru-cache` v11 Native `maxEntrySize`

- **Verified latest version:** `lru-cache@11.5.4` (built-in TypeScript types).
- **Primary source:** `isaacs/node-lru-cache` docs (`maxSize`, `maxEntrySize`, `sizeCalculation`).
- `maxEntrySize` is built directly into `LRUCache` options alongside `max`, `maxSize`, and `sizeCalculation`. Setting `{ max: 20, maxSize: 128 * 1024 * 1024, maxEntrySize: 64 * 1024 * 1024, sizeCalculation }` natively skips caching snapshots over 64 MB without custom wrapper logic, while per-entry TTL (`cache.set(key, value, { ttl })`) handles 15 min public vs 5 min private isolation cleanly.
