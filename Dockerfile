# syntax=docker/dockerfile:1

# Build with bun, run on node.
#
# Both images must sit on the same Debian release. Prisma downloads its schema
# engine for the platform it is *installed* on, and the entrypoint resolves that
# same binary at runtime to run `prisma migrate deploy`. oven/bun:1.3-debian is
# Debian 13 (trixie, OpenSSL 3.5), so the runtime is node:24-trixie-slim.
# Changing one of these tags without the other breaks migrations at boot.
ARG BUN_IMAGE=oven/bun:1.3-debian
ARG NODE_IMAGE=node:24-trixie-slim

# prisma.config.ts resolves the datasource from the environment, so every
# prisma invocation needs a URL present — including the ones at build time that
# never open a connection.
ARG BUILD_DATABASE_URL=postgresql://build:build@localhost:5432/build

# ---- Build: full dependency tree, generated client, compiled dist ----
FROM ${BUN_IMAGE} AS build
ARG BUILD_DATABASE_URL
ENV DATABASE_URL=${BUILD_DATABASE_URL}
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .
RUN bun x prisma generate && bun run build

# ---- Production dependencies: same install, dev packages omitted ----
FROM ${BUN_IMAGE} AS prod-deps
ARG BUILD_DATABASE_URL
ENV DATABASE_URL=${BUILD_DATABASE_URL}
WORKDIR /app

COPY package.json bun.lock prisma.config.ts ./
COPY prisma ./prisma
RUN bun install --frozen-lockfile --production && bun x prisma generate

# ---- Runtime ----
FROM ${NODE_IMAGE} AS runtime
ARG BUILD_DATABASE_URL
ENV NODE_ENV=production \
    PORT=8000 \
    CHECKPOINT_DISABLE=1
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates openssl \
  && rm -rf /var/lib/apt/lists/*

# --chown on the copies rather than a `chown -R` afterwards: recursively
# rewriting node_modules would duplicate every file into a second layer.
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
# Keep Bun available for package.json maintenance commands in the container.
COPY --from=build /usr/local/bin/bun /usr/local/bin/bun
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json prisma.config.ts ./
COPY --chown=node:node prisma ./prisma
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/entrypoint.sh

# Resolving the schema engine here fails the build if the bun and node images
# ever drift onto different Debian releases, instead of failing the deploy.
RUN ln -s /usr/local/bin/bun /usr/local/bin/bunx \
  && bun --version > /dev/null \
  && bunx --version > /dev/null \
  && DATABASE_URL=${BUILD_DATABASE_URL} node node_modules/prisma/build/index.js version > /dev/null

USER node
EXPOSE 8000

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["node", "dist/src/main.js"]
