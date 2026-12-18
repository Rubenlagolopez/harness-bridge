# syntax=docker/dockerfile:1
#
# Multi-stage build for harness-bridge.
#
#   test        node:24-bookworm-slim  npm ci + typecheck + vitest suite
#   typecheck   node:24-bookworm-slim  tsc --noEmit only
#   build       oven/bun:1.4.5-debian cross-compile all targets + release archives
#   build-linux oven/bun:1.4.5-debian linux-x64 only (for standalone test-binary/smoke)
#   test-binary node:24-bookworm-slim  full vitest suite driving the compiled Linux binary
#   smoke       debian:bookworm-slim   Node-free/Bun-free smoke test of the Linux binary
#   export      scratch                /out (raw binaries + archives + SHA256SUMS)
#
# Base images are pinned by tag and multi-arch index digest. Refresh the digests
# with `sh scripts/docker.sh pins` (or `make pins`) and update the ARG defaults
# below.
#
# Pinned index digests (verified 2026-12-18):
#   oven/bun:1.4.5-debian  sha256:3dddea58e1f8f2240eca906b023fedb944f9a8352515a35309fd0c879fe00aaa
#   node:24-bookworm-slim  sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
#   debian:bookworm-slim   sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e

ARG BUN_IMAGE=oven/bun:1.4.5-debian@sha256:3dddea58e1f8f2240eca906b023fedb944f9a8352515a35309fd0c879fe00aaa
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
ARG DEBIAN_IMAGE=debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e

# Source of the prebuilt Linux binary consumed by test-binary and smoke.
# Default: the build-linux stage (compiles linux-x64 only). CI overrides it
# with the prebuilt `dist/bin` artifact via a named build context:
#   --build-context linux-bins=<dir> --build-arg BINS_SOURCE=linux-bins --build-arg BINS_PREFIX=/
ARG BINS_SOURCE=build-linux
ARG BINS_PREFIX=/out

# ---------------------------------------------------------------------------
# Node dependency layer shared by typecheck / test / test-binary
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS node-deps
WORKDIR /src
# curl is required by the install.sh end-to-end tests; the slim image ships
# neither curl nor wget.
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl \
 && rm -rf /var/lib/apt/lists/*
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
# Cross-compiled standalone binaries (Bun runs only in these throwaway stages)
# ---------------------------------------------------------------------------
FROM ${BUN_IMAGE} AS bun-deps
WORKDIR /src
# zip and xz are used by scripts/build-binaries.sh to package release archives.
RUN apt-get update \
 && apt-get install -y --no-install-recommends zip xz-utils \
 && rm -rf /var/lib/apt/lists/*
# Cache mount keeps both package tarballs and cross-compile target runtimes
# between builds (without it every build re-downloads the target runtimes).
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production
COPY tsconfig.json ./
COPY src ./src
COPY scripts/build-binaries.sh ./scripts/build-binaries.sh
RUN chmod +x scripts/build-binaries.sh

# All release targets (override with --build-arg TARGETS="linux-x64 ...").
FROM bun-deps AS build
ARG TARGETS="linux-x64 linux-arm64 darwin-x64 darwin-arm64 windows-x64 linux-x64-baseline"
RUN --mount=type=cache,target=/root/.bun/install/cache \
    TARGETS="$TARGETS" OUT_DIR=/out sh scripts/build-binaries.sh

# Single-target build for standalone test-binary / smoke runs.
FROM bun-deps AS build-linux
RUN --mount=type=cache,target=/root/.bun/install/cache \
    TARGETS="linux-x64" OUT_DIR=/out sh scripts/build-binaries.sh

# Alias stage for the prebuilt Linux binary. With the defaults it is
# build-linux (/out); with BINS_SOURCE=linux-bins it is the named build context
# passed by CI/docker.sh pointing at dist/bin, with BINS_PREFIX=/.
FROM ${BINS_SOURCE} AS bins

# ---------------------------------------------------------------------------
# Full test suite driving the compiled Linux binary via HB_CLI_BIN
# ---------------------------------------------------------------------------
FROM source AS test-binary
ARG BINS_PREFIX
COPY --from=bins ${BINS_PREFIX}/harness-bridge-linux-x64 /usr/local/bin/harness-bridge
RUN chmod +x /usr/local/bin/harness-bridge
USER node
RUN HB_CLI_BIN=/usr/local/bin/harness-bridge npx vitest run

# ---------------------------------------------------------------------------
# Smoke test on a Node-free, Bun-free Debian image
# ---------------------------------------------------------------------------
FROM ${DEBIAN_IMAGE} AS smoke
ARG BINS_PREFIX
COPY --from=bins ${BINS_PREFIX}/harness-bridge-linux-x64 /usr/local/bin/harness-bridge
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
