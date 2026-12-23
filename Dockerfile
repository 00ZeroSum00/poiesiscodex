# syntax=docker/dockerfile:1
# PoiesisCodex production image (multi-stage, non-root; FND-023, ADR-133). Telemetry and
# update checks are off in every stage. Base images are pinned by digest and pnpm by version,
# and dependencies install from the lockfile only, so a clean checkout builds the same image.
# Built by `pnpm prod:setup` through compose.yaml, which tags it poiesiscodex:<version>.
# No secret is ever a build argument: they reach the containers at run time only.

ARG NODE_IMAGE=node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f
# The backup service needs pg_dump from the same PostgreSQL release as the database
# (compose.yaml pins the same digest).
ARG POSTGRES_IMAGE=postgres:18.7-bookworm@sha256:e742a2668255221388004f3a42b6150a2103f5054ab3a4a93ae9e4f01e551c35

FROM ${NODE_IMAGE} AS base
ENV NEXT_TELEMETRY_DISABLED=1 \
    CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1 \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH
# openssl lets Prisma's tools detect the platform; without it every migration prints a
# misleading "install OpenSSL" warning. Only the build and migration stages have it; the
# runtime stage starts again from the bare base image.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl \
 && rm -rf /var/lib/apt/lists/*
# Corepack is not bundled with Node 26, so pnpm is installed at the pinned version.
RUN npm install -g pnpm@11.28.9 && npm cache clean --force
WORKDIR /app

# --- dependencies (also used by the one-shot migrate service) ---
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml prisma.config.ts ./
COPY prisma ./prisma
COPY scripts/run.ts ./scripts/run.ts
COPY scripts/lib/env.ts ./scripts/lib/env.ts
RUN pnpm install --frozen-lockfile

# --- one-shot tasks: migrations (default), the owner setup token and password reset ---
#   docker compose run --rm migrate node scripts/owner-setup-token.ts
FROM deps AS migrate
ARG APP_VERSION=unknown
LABEL org.opencontainers.image.title="PoiesisCodex migrations" \
      org.opencontainers.image.version="${APP_VERSION}"
COPY scripts/owner-setup-token.ts scripts/owner-reset-password.ts ./scripts/
COPY src/server/auth/setup-token-hash.ts ./src/server/auth/setup-token-hash.ts
USER node
CMD ["node", "scripts/run.ts", "prisma", "migrate", "deploy"]

# --- build ---
FROM deps AS build
COPY . .
RUN pnpm build

# --- runtime: only the standalone server, static files and migrations ---
FROM ${NODE_IMAGE} AS runtime
ARG APP_VERSION=unknown
LABEL org.opencontainers.image.title="PoiesisCodex" \
      org.opencontainers.image.description="Private, self-hosted novel-writing platform" \
      org.opencontainers.image.version="${APP_VERSION}"
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    ASSET_ROOT=/data/assets
WORKDIR /app
COPY --from=build --chown=node:node /app/.next/standalone ./
# /data/assets is the stored-files volume; .next/cache is a tmpfs when the root filesystem is
# read-only (compose.yaml).
RUN mkdir -p /data/assets /app/.next/cache && chown -R node:node /data /app/.next/cache
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.js"]

# --- backup: one-shot service of the production stack (ADR-134, P16-03) ---
# PostgreSQL's own image (pg_dump matches the server) plus the Node binary from the pinned
# Node image (both Debian bookworm), the app's pg driver and the backup scripts only.
FROM ${POSTGRES_IMAGE} AS backup
ARG APP_VERSION=unknown
LABEL org.opencontainers.image.title="PoiesisCodex backup" \
      org.opencontainers.image.version="${APP_VERSION}"
# Node needs libatomic, which the PostgreSQL image doesn't ship. The base image's self-signed
# "snakeoil" key pair (the same in every copy of that image) is removed: nothing here serves
# TLS, and an image should carry no private key (P16-07).
RUN apt-get update \
 && apt-get install -y --no-install-recommends libatomic1 \
 && rm -rf /var/lib/apt/lists/* \
 && rm -f /etc/ssl/private/ssl-cert-snakeoil.key /etc/ssl/certs/ssl-cert-snakeoil.pem
COPY --from=base /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=build /app/.next/standalone/node_modules ./node_modules
COPY package.json ./package.json
COPY scripts/prod-backup-run.ts scripts/prod-recover-run.ts ./scripts/
COPY scripts/lib/backup-core.ts scripts/lib/backup-format.ts scripts/lib/pg-snapshot.ts scripts/lib/proc.ts scripts/lib/retention.ts ./scripts/lib/
RUN node --version && pg_dump --version && pg_restore --version
ENV NODE_ENV=production
CMD ["node", "scripts/prod-backup-run.ts"]
