# syntax=docker/dockerfile:1

# ---- 1. production dependencies (no devDependencies or test tooling) ----
FROM oven/bun:1.4.5-slim AS prod-deps
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# ---- 2. full install + Vite client bundle ----
FROM oven/bun:1.4.5-slim AS web-builder
WORKDIR /app

COPY package.json bun.lock tsconfig.json tsconfig.app.json vite.config.ts index.html ./
RUN bun install --frozen-lockfile

COPY public ./public
COPY shared ./shared
COPY src ./src
COPY server ./server
RUN bun run build

# ---- 3. minimal non-root runtime ----
FROM oven/bun:1.4.5-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# Git reads which files the last commits changed.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git \
  && rm -rf /var/lib/apt/lists/*

COPY --chown=bun:bun package.json tsconfig.json ./
COPY --chown=bun:bun --from=prod-deps /app/node_modules ./node_modules
COPY --chown=bun:bun shared ./shared
COPY --chown=bun:bun server ./server
COPY --chown=bun:bun --from=web-builder /app/dist ./dist

USER bun
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/v1/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["bun", "server/index.ts"]
