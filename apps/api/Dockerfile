# syntax=docker/dockerfile:1.7
# Build from the repo root: docker build -f apps/api/Dockerfile -t api .

# ---------- base ----------
FROM node:26-alpine AS base
# Keep in sync with "packageManager" in the root package.json (Node 26 has no corepack).
ARG PNPM_VERSION=12.16.1
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    HUSKY=0 \
    CI=1
RUN npm install -g pnpm@${PNPM_VERSION}
WORKDIR /app

# ---------- deps (full, for build) ----------
FROM base AS deps
RUN apk add --no-cache python3 make g++ libc6-compat
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/
RUN pnpm install --frozen-lockfile --filter api

# ---------- builder ----------
FROM deps AS builder
COPY apps/api ./apps/api
RUN pnpm --filter api run build

# ---------- prod deps (no dev) ----------
FROM base AS prod-deps
RUN apk add --no-cache python3 make g++ libc6-compat
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/
RUN pnpm install --frozen-lockfile --prod --filter api

# ---------- runner ----------
FROM node:26-alpine AS runner
RUN apk add --no-cache dumb-init libstdc++ \
    && addgroup -S app && adduser -S app -G app

# apps/api/node_modules links into /app/node_modules, so both keep their place.
WORKDIR /app/apps/api

ENV NODE_ENV=production \
    PORT=3000 \
    NODE_OPTIONS=--enable-source-maps

COPY --from=prod-deps --chown=app:app /app/node_modules          /app/node_modules
COPY --from=prod-deps --chown=app:app /app/apps/api/node_modules ./node_modules
COPY --from=builder   --chown=app:app /app/apps/api/dist         ./dist
COPY --from=builder   --chown=app:app /app/apps/api/drizzle      ./drizzle
COPY --chown=app:app  apps/api/package.json                      ./package.json
COPY --chown=app:app  apps/api/scripts/entrypoint.sh             ./entrypoint.sh

RUN chmod +x ./entrypoint.sh

USER app

EXPOSE 3000

ENTRYPOINT ["dumb-init", "--", "/app/apps/api/entrypoint.sh"]
