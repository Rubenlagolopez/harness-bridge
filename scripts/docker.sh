#!/bin/sh
# Docker-only development entry points for harness-bridge, for hosts without
# `make`. Mirrors the Makefile targets one-for-one; only Docker Engine + buildx
# are required (Node, npm and Bun never run on the host).
#
# Usage: sh scripts/docker.sh <command>
# Run `sh scripts/docker.sh help` for the command list.
set -eu

SCRIPT_DIR=$(CDPATH= cd "$(dirname "$0")" && pwd)
ROOT=$(CDPATH= cd "$SCRIPT_DIR/.." && pwd)
cd "$ROOT"

DOCKER=${DOCKER:-docker}
DOCKERFILE=docker/Dockerfile
DIST_BIN=dist/bin

# Keep in sync with the ARG defaults in docker/Dockerfile (and the Makefile),
# used by `lock`.
BUN_IMAGE=${BUN_IMAGE:-oven/bun:1.4.5-debian}

usage() {
  cat <<'EOF'
harness-bridge — Docker-only build pipeline

Usage: sh scripts/docker.sh <command>

  help          Show this help (default)
  test          Typecheck + full vitest suite (node:24 container)
  typecheck     tsc --noEmit only (node:24 container)
  bins          Cross-compile 6 standalone binaries into dist/bin/
                and verify dist/bin/SHA256SUMS
  test-binary   Full vitest suite against the compiled Linux binary
  smoke         Smoke-test the Linux binary in a Node/Bun-free container
  ci            test + bins (with checksum check) + test-binary + smoke
  lock          Regenerate bun.lock in the Bun container (host-owned)
  clean         Remove generated dist/bin/ artifacts

Equivalent Makefile targets exist for every command (`make test`, `make bins`,
`make ci`, ...) when GNU make is available.
EOF
}

verify_sums() {
  dist="$ROOT/$DIST_BIN"
  if [ ! -f "$dist/SHA256SUMS" ]; then
    echo "docker.sh: missing $DIST_BIN/SHA256SUMS" >&2
    exit 1
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$dist" && sha256sum -c SHA256SUMS)
  elif command -v shasum >/dev/null 2>&1; then
    (cd "$dist" && shasum -a 256 -c SHA256SUMS)
  else
    echo "docker.sh: neither sha256sum nor shasum is available; skipping SHA256SUMS verification" >&2
  fi
}

run_test() {
  echo "==> test: typecheck + vitest in node:24 container"
  "$DOCKER" buildx build -f "$ROOT/$DOCKERFILE" --target test "$ROOT"
}

run_typecheck() {
  echo "==> typecheck: tsc --noEmit in node:24 container"
  "$DOCKER" buildx build -f "$ROOT/$DOCKERFILE" --target typecheck "$ROOT"
}

run_bins() {
  echo "==> bins: cross-compiling binaries in Bun container -> $DIST_BIN/"
  rm -rf "$ROOT/$DIST_BIN"
  "$DOCKER" buildx build -f "$ROOT/$DOCKERFILE" --target export \
    --output "type=local,dest=$ROOT/$DIST_BIN" "$ROOT"
  echo "==> bins: verifying SHA256SUMS"
  verify_sums
}

run_test_binary() {
  echo "==> test-binary: full vitest suite against the compiled Linux binary"
  "$DOCKER" buildx build -f "$ROOT/$DOCKERFILE" --target test-binary "$ROOT"
}

run_smoke() {
  echo "==> smoke: Linux binary in Node/Bun-free debian container"
  "$DOCKER" buildx build -f "$ROOT/$DOCKERFILE" --target smoke "$ROOT"
}

run_ci() {
  run_test
  run_bins
  run_test_binary
  run_smoke
  echo "==> ci: verifying checksums"
  verify_sums
  echo "==> ci: all checks passed"
}

run_clean() {
  echo "==> clean: removing $DIST_BIN/"
  rm -rf "$ROOT/$DIST_BIN"
}

run_lock() {
  echo "==> lock: regenerating bun.lock in $BUN_IMAGE"
  rm -rf "$ROOT/.tmp-lock"
  mkdir -p "$ROOT/.tmp-lock"
  trap 'rm -rf "$ROOT/.tmp-lock"' 0 1 2 15
  cp "$ROOT/package.json" "$ROOT/package-lock.json" "$ROOT/.tmp-lock/"
  "$DOCKER" run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
    -v "$ROOT/.tmp-lock":/src -w /src "$BUN_IMAGE" bun install
  cp "$ROOT/.tmp-lock/bun.lock" "$ROOT/bun.lock"
  rm -rf "$ROOT/.tmp-lock"
  trap - 0 1 2 15
  echo "==> lock: wrote bun.lock"
}

cmd=${1:-help}
if [ "$#" -gt 0 ]; then
  shift
fi
if [ "$#" -gt 0 ]; then
  echo "docker.sh: unexpected argument: $1" >&2
  usage >&2
  exit 2
fi

case "$cmd" in
  help|-h|--help)
    usage
    ;;
  test) run_test ;;
  typecheck) run_typecheck ;;
  bins) run_bins ;;
  test-binary) run_test_binary ;;
  smoke) run_smoke ;;
  ci) run_ci ;;
  clean) run_clean ;;
  lock) run_lock ;;
  *)
    echo "docker.sh: unknown command: $cmd" >&2
    usage >&2
    exit 2
    ;;
esac
