# Production Deployment (Docker Compose)

`gitg` ships as a standard multi-stage container image ([Dockerfile](../Dockerfile)) and production Docker Compose stack ([docker-compose.yml](./docker-compose.yml)):

- `postgres` (`pgvector/pgvector:pg17`, internal network only)
- `migrate` (one-shot `bun run db:migrate`, including `CREATE EXTENSION IF NOT EXISTS vector`)
- `api` (non-root `bun`, serves `/api/v1/*`, `/sitemap.xml`, SSR SEO HTML, and `dist/` on port `3000`)
- `worker` (optional `split-worker` profile running `bun server/worker.ts`)

This works on any Docker host — plain `docker compose`, Dokploy, Coolify, or a VM behind Caddy, Nginx, or Traefik.

## 1. Quick start

Run from the repository root with your production environment variables exported or loaded via `--env-file`:

```sh
docker compose -f deploy/docker-compose.yml up -d --build
```

On Compose-managed platforms (Dokploy, Coolify), point the Compose service at `mbayue/gitg` with:

```text
Compose Path: deploy/docker-compose.yml
```

## 2. Environment variables

| Variable | Required | Notes |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | Yes | **Alphanumeric / URL-safe hex only** (interpolated directly into `DATABASE_URL`). |
| `TOKEN_HMAC_SECRET` | Yes | Minimum 32 random characters (`openssl rand -hex 32`). Shared by `api` and `worker`. |
| `TOKEN_ENCRYPTION_KEY` | Yes | Minimum 32 random characters (`openssl rand -hex 32`). Shared by `api` and `worker`. |
| `CORS_ORIGINS` | Recommended | `https://gitg.xyz` (comma-separated origins if multiple; defaults to `https://gitg.xyz`). |
| `TRUST_PROXY` | Recommended | Defaults to `true` in Compose so forwarded client IP headers isolate rate-limit buckets behind a reverse proxy. Set `false` only if clients hit `api` directly. |
| `GITHUB_TOKEN` | Optional | GitHub PAT to raise public API limits from 60 to 5,000 req/hr. |
| `THESYS_API_KEY` | Optional | Server-only OpenUI Gateway key for `Ask gitg` (`503` if left unset). |

Optional overrides (`POSTGRES_USER`, `POSTGRES_DB`, `RATE_LIMIT_MAX`, `ANALYZE_RATE_LIMIT_MAX`, `ANALYSIS_QUEUE_MAX`, `LOG_LEVEL`) have safe defaults in [docker-compose.yml](./docker-compose.yml).

## 3. Reverse proxy & SSE notes

Route public HTTPS traffic (`gitg.xyz`) to service `api` on internal container port `3000`. Keep `postgres` unexposed (no host `5432` port is published).

`/api/v1/analyses/:id/events` streams Server-Sent Events (`text/event-stream`), so disable proxy buffering on SSE responses:

- **Dokploy / Traefik:** Map the domain to service `api`, port `3000`. Avoid adding response-buffering middlewares on `/api/v1/analyses/:id/events`, and exclude `text/event-stream` if compression is enabled.
- **Caddy / Cloudflare:** Use `reverse_proxy <api-upstream>:3000 { flush_interval -1 }`, skip compression for `text/event-stream`, and keep `TRUST_PROXY=true` so `CF-Connecting-IP` / `X-Forwarded-For` is honored.
- **Nginx:** Set `proxy_buffering off;` and `proxy_cache off;` for `/api/v1/analyses/`.

## 4. Optional split-worker mode

By default `WORKER_MODE=inline` runs the `pg-boss` analysis consumer inside `api` (with its terminable Bun compute `Worker` thread). To run heavy AST/graph jobs in a dedicated container, enable the `split-worker` profile:

```text
COMPOSE_PROFILES=split-worker
WORKER_MODE=off
```

Both `api` and `worker` share the same `gitg-app:latest` image, `DATABASE_URL`, `TOKEN_HMAC_SECRET`, and `TOKEN_ENCRYPTION_KEY`.

## 5. Smoke verification

```sh
curl -fsS https://gitg.xyz/api/v1/health
curl -fsS https://gitg.xyz/ | grep -o "<title>.*</title>"
curl -fsS https://gitg.xyz/sitemap.xml | head -n 10
```
