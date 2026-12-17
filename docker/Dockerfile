# syntax=docker/dockerfile:1
#
# Multi-stage build for harness-bridge.
#
#   test        node:24-bookworm-slim  npm ci + typecheck + vitest suite
#   typecheck   node:24-bookworm-slim  tsc --noEmit only
#   build       oven/bun:1.4.5-debian bun install --production + cross-compile 6 binaries
#   test-binary node:24-bookworm-slim  full vitest suite driving the compiled Linux binary
#   smoke       debian:bookworm-slim   Node-free/Bun-free smoke test of the Linux binary
#   export      scratch                /out (binaries + SHA256SUMS) for buildx --output
#
# Base images are pinned by tag through the ARGs below. For fully reproducible
# builds, pin the multi-arch index digest as well:
#
#   docker buildx imagetools inspect oven/bun:1.4.5-debian
#   docker buildx imagetools inspect node:24-bookworm-slim
#   docker buildx imagetools inspect debian:bookworm-slim
#
# and either pass --build-arg BUN_IMAGE=<repo>:<tag>@sha256:<digest> (same for
# NODE_IMAGE / DEBIAN_IMAGE) or append @sha256:<digest> to the defaults below.
#
# Current index digests (recorded 2026-12-17):
#   oven/bun:1.4.5-debian  sha256:3dddea58e1f8f2240eca906b023fedb944f9a8352515a35309fd0c879fe00aaa
#   node:24-bookworm-slim  sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
#   debian:bookworm-slim   sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e

ARG BUN_IMAGE=oven/bun:1.4.5-debian
ARG NODE_IMAGE=node:24-bookworm-slim
ARG DEBIAN_IMAGE=debian:bookworm-slim

# ---------------------------------------------------------------------------
# Node dependency layer shared by typecheck / test / test-binary
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS node-deps
WORKDIR /src
COPY package.json package-lock.json ./
# Cache mount keeps npm's download cache between builds; node_modules stays in
# the layer. npm ci runs as root here, then /src is handed to the node user so
# test stages never run as root.
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund \
 && chown -R node:node /src

# Repository snapshot (node_modules is excluded by .dockerignore).
FROM node-deps AS source
COPY --chown=node:node . .

FROM source AS typecheck
USER node
RUN npm run typecheck

FROM source AS test
USER node
RUN npm run typecheck && npm test

# ---------------------------------------------------------------------------
# Cross-compiled standalone binaries (Bun runs only in this throwaway stage)
# ---------------------------------------------------------------------------
FROM ${BUN_IMAGE} AS build
WORKDIR /src
# Cache mount keeps both package tarballs and cross-compile target runtimes
# between builds (without it every build re-downloads the 5 target runtimes).
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production
COPY tsconfig.json ./
COPY src ./src
COPY scripts/build-binaries.sh ./scripts/build-binaries.sh
RUN --mount=type=cache,target=/root/.bun/install/cache \
    chmod +x scripts/build-binaries.sh \
 && OUT_DIR=/out sh scripts/build-binaries.sh

# ---------------------------------------------------------------------------
# Full test suite driving the compiled Linux binary via HB_CLI_BIN
# ---------------------------------------------------------------------------
FROM source AS test-binary
COPY --from=build /out/harness-bridge-linux-x64 /usr/local/bin/harness-bridge
RUN chmod +x /usr/local/bin/harness-bridge
USER node
RUN HB_CLI_BIN=/usr/local/bin/harness-bridge npx vitest run

# ---------------------------------------------------------------------------
# Smoke test on a Node-free, Bun-free Debian image
# ---------------------------------------------------------------------------
FROM ${DEBIAN_IMAGE} AS smoke
COPY --from=build /out/harness-bridge-linux-x64 /usr/local/bin/harness-bridge
RUN chmod 0755 /usr/local/bin/harness-bridge
# Minimal repository layout expected by scripts/smoke-binary.sh.
COPY package.json /repo/package.json
COPY scripts/smoke-binary.sh /repo/scripts/smoke-binary.sh
COPY test/fixtures /repo/test/fixtures
RUN chmod 0755 /repo/scripts/smoke-binary.sh
WORKDIR /repo
USER nobody
RUN sh /repo/scripts/smoke-binary.sh /usr/local/bin/harness-bridge /repo

# ---------------------------------------------------------------------------
# Exportable artifact root for `docker buildx build --target export --output type=local,dest=dist/bin`
# ---------------------------------------------------------------------------
FROM scratch AS export
COPY --from=build /out /
