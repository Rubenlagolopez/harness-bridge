#!/bin/sh
# Docker-only development entry points for harness-bridge. This is the single
# implementation of the build pipeline; the Makefile targets are one-line
# delegates to this script. Only Docker Engine + buildx are required (Node,
# npm and Bun never run on the host).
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
PREBUILT=0

# Read an ARG default from docker/Dockerfile so image tags/digests stay in a
# single place.
dockerfile_arg() {
  sed -n "s/^ARG $1=//p" "$ROOT/$DOCKERFILE" | head -n 1
}

# Keep in sync with the ARG defaults in docker/Dockerfile, used by `lock`.
BUN_IMAGE=${BUN_IMAGE:-$(dockerfile_arg BUN_IMAGE)}

usage() {
  cat <<'EOF'
harness-bridge — Docker-only build pipeline

Usage: sh scripts/docker.sh <command>

  help          Show this help (default)
  test          Typecheck + full vitest suite (node:24 container)
  typecheck     tsc --noEmit only (node:24 container)
  bins          Cross-compile 6 standalone binaries + release archives into
                dist/bin/ and verify dist/bin/SHA256SUMS
  test-binary   Full vitest suite against the compiled Linux binary
  smoke         Smoke-test the Linux binary in a Node/Bun-free container
  ci            test + bins (with checksum check) + test-binary + smoke
  lock          Regenerate bun.lock in the Bun container (host-owned)
  pins          Print current base-image digests and compare with Dockerfile pins
  clean         Remove generated dist/bin/ artifacts

Equivalent Makefile targets delegate to this script (`make test`, `make bins`,
`make ci`, ...).
EOF
}

verify_sums() {
  dist="$ROOT/$DIST_BIN"
  if [ ! -s "$dist/SHA256SUMS" ]; then
    echo "docker.sh: missing or empty $DIST_BIN/SHA256SUMS" >&2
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
  echo "==> bins: cross-compiling binaries and archives in Bun container -> $DIST_BIN/"
  rm -rf "$ROOT/$DIST_BIN"
  "$DOCKER" buildx build -f "$ROOT/$DOCKERFILE" --target export \
    --output "type=local,dest=$ROOT/$DIST_BIN" "$ROOT"
  echo "==> bins: verifying SHA256SUMS"
  verify_sums
  if [ ! -f "$ROOT/$DIST_BIN/harness-bridge-linux-x64" ]; then
    echo "docker.sh: missing $DIST_BIN/harness-bridge-linux-x64 after export" >&2
    exit 1
  fi
}

run_test_binary() {
  if [ "$PREBUILT" = 1 ] && [ -f "$ROOT/$DIST_BIN/harness-bridge-linux-x64" ]; then
    echo "==> test-binary: full vitest suite against prebuilt dist/bin Linux binary"
    "$DOCKER" buildx build -f "$ROOT/$DOCKERFILE" --target test-binary \
      --build-context "linux-bins=$ROOT/$DIST_BIN" \
      --build-arg BINS_SOURCE=linux-bins \
      --build-arg BINS_PREFIX=/ "$ROOT"
  else
    echo "==> test-binary: full vitest suite against a freshly built Linux binary"
    "$DOCKER" buildx build -f "$ROOT/$DOCKERFILE" --target test-binary "$ROOT"
  fi
}

run_smoke() {
  if [ "$PREBUILT" = 1 ] && [ -f "$ROOT/$DIST_BIN/harness-bridge-linux-x64" ]; then
    echo "==> smoke: prebuilt dist/bin Linux binary in Node/Bun-free debian container"
    "$DOCKER" buildx build -f "$ROOT/$DOCKERFILE" --target smoke \
      --build-context "linux-bins=$ROOT/$DIST_BIN" \
      --build-arg BINS_SOURCE=linux-bins \
      --build-arg BINS_PREFIX=/ "$ROOT"
  else
    echo "==> smoke: freshly built Linux binary in Node/Bun-free debian container"
    "$DOCKER" buildx build -f "$ROOT/$DOCKERFILE" --target smoke "$ROOT"
  fi
}

run_ci() {
  run_test
  run_bins
  # Reuse the bins artifact for the Linux checks: all 6 targets are compiled
  # exactly once per ci run.
  PREBUILT=1
  run_test_binary
  run_smoke
  PREBUILT=0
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

run_pins() {
  rc=0
  for var in BUN_IMAGE NODE_IMAGE DEBIAN_IMAGE; do
    ref=$(dockerfile_arg "$var")
    if [ -z "$ref" ]; then
      echo "docker.sh: missing ARG $var in $DOCKERFILE" >&2
      rc=1
      continue
    fi
    tag=${ref%%@*}
    pinned=""
    case "$ref" in
      *@sha256:*) pinned=${ref#*@} ;;
    esac
    echo "$var: $tag"
    echo "  pinned:  ${pinned:-(none)}"
    if out=$("$DOCKER" buildx imagetools inspect "$tag" 2>&1); then
      current=$(printf '%s\n' "$out" | awk '/^Digest:/ { print $2; exit }')
      if [ -z "$current" ]; then
        echo "  error:   could not parse digest from imagetools output" >&2
        rc=1
        continue
      fi
      echo "  current: $current"
      if [ -n "$pinned" ] && [ "$current" = "$pinned" ]; then
        echo "  status:  up to date"
      else
        echo "  status:  UPDATE NEEDED -> $tag@$current"
      fi
    else
      echo "  error:   imagetools inspect failed:" >&2
      printf '%s\n' "$out" | sed 's/^/    /' >&2
      rc=1
    fi
  done
  return "$rc"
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
  pins) run_pins ;;
  *)
    echo "docker.sh: unknown command: $cmd" >&2
    usage >&2
    exit 2
    ;;
esac
