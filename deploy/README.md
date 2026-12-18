# Production Deployment (Docker Compose)

`gitg` ships as a standard multi-stage container image ([Dockerfile](../Dockerfile)) and production Docker Compose stack ([docker-compose.yml](./docker-compose.yml)):

- `postgres` (`pgvector/pgvector:pg17`, internal network only)
- `migrate` (one-shot `bun run db:migrate`, including `CREATE EXTENSION IF NOT EXISTS vector`)
- `api` (non-root `bun`, serves `/api/v1/*`, `/sitemap.xml`, SSR SEO HTML, and `dist/` on port `3000`)
- `worker` (optional `split-worker` profile running `bun server/worker.ts`)

This works on any Docker host — plain `docker compose`, Dokploy, Coolify, or a VM behind Caddy, Nginx, or Traefik.

## 1. Quick start

Run from the repository root with a dedicated production env file (avoid reusing the local dev `.env`, which sets `CORS_ORIGINS=http://localhost:5173`):

```sh
# Containerized proxy / shared Docker network (routes to internal api:3000):
docker compose --env-file .env.production -f deploy/docker-compose.yml up -d --build

# Host-installed reverse proxy (Caddy/Nginx/Traefik binding 127.0.0.1:3000):
docker compose --env-file .env.production -f deploy/docker-compose.yml -f deploy/docker-compose.host-port.yml up -d --build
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
| `TRUST_PROXY` | Recommended | Defaults to `true` in Compose so sanitized forwarded client IP headers isolate rate-limit buckets (`CF-Connecting-IP` → `X-Real-IP` → leftmost `X-Forwarded-For`). Set `false` only if clients hit `api` directly. |
| `GITHUB_TOKEN` | Optional | GitHub PAT to raise public API limits from 60 to 5,000 req/hr. |
| `THESYS_API_KEY` | Optional | Server-only OpenUI Gateway key for `Ask gitg` (`503` if left unset). |

Optional overrides (`POSTGRES_USER`, `POSTGRES_DB`, `RATE_LIMIT_MAX`, `ANALYZE_RATE_LIMIT_MAX`, `ANALYSIS_QUEUE_MAX`, `LOG_LEVEL`, plus `API_HOST_PORT` and `API_BIND_HOST` when using [docker-compose.host-port.yml](./docker-compose.host-port.yml)) have safe defaults in [docker-compose.yml](./docker-compose.yml) and [docker-compose.host-port.yml](./docker-compose.host-port.yml).

## 3. Reverse proxy & SSE notes

Keep `postgres` unexposed (no host `5432` port is published). Choose the upstream matching how your proxy runs:

- **Containerized proxy (Dokploy / Coolify / Docker network):** Route traffic to internal container address `api:3000` on the shared Compose network.
- **Host-installed proxy (Caddy / Nginx / Traefik on the VM host):** Layer [docker-compose.host-port.yml](./docker-compose.host-port.yml) and proxy to `127.0.0.1:3000`.

`/api/v1/analyses/:id/events` streams Server-Sent Events (`text/event-stream`), so disable response buffering and sanitize client IP headers to match `TRUST_PROXY=true`:

- **Cloudflare:** Lock origin ingress to Cloudflare IPs or Cloudflare Tunnel so clients cannot hit the origin directly and forge `CF-Connecting-IP`. `gitg` checks `CF-Connecting-IP` before `X-Forwarded-For` because Cloudflare preserves client-supplied `X-Forwarded-For` values by default.
- **Dokploy / Traefik:** Route to `api:3000`. Exclude `text/event-stream` if compression/buffering middlewares are enabled. If **not** behind Cloudflare, strip incoming `CF-Connecting-IP` at Traefik (`headers.customRequestHeaders.CF-Connecting-IP: ""`) so clients cannot spoof rate-limit buckets.
- **Caddy:** Skip compression for `text/event-stream`. When **not** behind Cloudflare, clear spoofable headers and set `X-Real-IP`:

  ```caddy
  reverse_proxy 127.0.0.1:3000 {
      flush_interval -1
      header_up -CF-Connecting-IP
      header_up X-Real-IP {remote_host}
  }
  ```

  Use `api:3000` when Caddy runs in the same Docker network, and omit `header_up -CF-Connecting-IP` when all traffic arrives exclusively through Cloudflare.
- **Nginx:** Set `proxy_buffering off;` and `proxy_cache off;` for `/api/v1/analyses/`, and target `http://127.0.0.1:3000` (or `http://api:3000` on the Docker network). When **not** behind Cloudflare, also set `proxy_set_header CF-Connecting-IP "";` and `proxy_set_header X-Real-IP $remote_addr;`.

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
