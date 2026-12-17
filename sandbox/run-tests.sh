#!/bin/sh
# harness-bridge sandbox end-to-end test runner.
#
# Two modes:
#   - Host (via `sh sandbox/sandbox.sh test [args]` or directly): launches
#     hb-sandbox:latest with the repo bind-mounted at /workspace, the NaN key
#     file passed via --env-file + read-only /run/secrets mount when present,
#     and re-invokes this script inside the container.
#   - Inside the hb-sandbox container: delegates to sandbox/tests/runner.mjs
#     (Node is required for the runner and the MCP stdio stub).
#
# All test options (--tool, --offline-only, --live-only, --keep, --report-dir,
# --timeout, --attempts, --no-reverse) are forwarded to runner.mjs.
set -eu

HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

IN_CONTAINER=0
if [ "${HB_IN_SANDBOX:-0}" = "1" ] || [ -f /.dockerenv ]; then
  IN_CONTAINER=1
fi

if [ "$IN_CONTAINER" = "1" ]; then
  if ! command -v node >/dev/null 2>&1; then
    echo "run-tests: node is required inside the sandbox (runner + MCP stdio stub)" >&2
    exit 127
  fi
  exec node "$HERE/tests/runner.mjs" "$@"
fi

# ---- host launcher --------------------------------------------------------
ROOT=${HB_SANDBOX_ROOT:-$(CDPATH= cd -- "$HERE/.." && pwd)}
IMAGE=${HB_SANDBOX_IMAGE:-hb-sandbox:latest}
KEY_FILE=${HB_NAN_ENV_FILE:-/home/docker/.config/harness-sandbox/nan.env}
DOCKER=${DOCKER:-docker}

if ! command -v "$DOCKER" >/dev/null 2>&1; then
  echo "run-tests: must run inside hb-sandbox:latest (or via sh sandbox/sandbox.sh test with docker on host)" >&2
  exit 2
fi
if ! "$DOCKER" image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "run-tests: image $IMAGE not found; build it with: sh sandbox/sandbox.sh build" >&2
  exit 2
fi

if [ "$(id -u)" = "0" ]; then
  USER_ARG="sandbox"
else
  USER_ARG="$(id -u):$(id -g)"
fi

# Support an absolute --report-dir on the host by bind-mounting it at the same
# path inside the container. Relative report dirs land under --workdir
# /workspace (i.e. inside the repo mount) and are visible on the host.
REPORT_MOUNT=""
prev=""
for a in "$@"; do
  if [ "$prev" = "--report-dir" ]; then
    case "$a" in
      /*) REPORT_MOUNT=$a ;;
    esac
  fi
  case "$a" in
    --report-dir=/*) REPORT_MOUNT=${a#--report-dir=} ;;
  esac
  prev=$a
done
if [ -n "$REPORT_MOUNT" ]; then
  mkdir -p "$REPORT_MOUNT"
fi

# Explicit dispatch without losing "$@" (POSIX sh has no arrays).
if [ -f "$KEY_FILE" ] && [ -n "$REPORT_MOUNT" ]; then
  "$DOCKER" run --rm --init --user "$USER_ARG" --workdir /workspace \
    --mount "type=bind,source=$ROOT,target=/workspace" \
    --env-file "$KEY_FILE" \
    --mount "type=bind,source=$KEY_FILE,target=/run/secrets/nan.env,readonly" \
    --mount "type=bind,source=$REPORT_MOUNT,target=$REPORT_MOUNT" \
    -e HB_IN_SANDBOX=1 \
    "$IMAGE" bash /workspace/sandbox/run-tests.sh "$@"
elif [ -f "$KEY_FILE" ]; then
  "$DOCKER" run --rm --init --user "$USER_ARG" --workdir /workspace \
    --mount "type=bind,source=$ROOT,target=/workspace" \
    --env-file "$KEY_FILE" \
    --mount "type=bind,source=$KEY_FILE,target=/run/secrets/nan.env,readonly" \
    -e HB_IN_SANDBOX=1 \
    "$IMAGE" bash /workspace/sandbox/run-tests.sh "$@"
elif [ -n "$REPORT_MOUNT" ]; then
  "$DOCKER" run --rm --init --user "$USER_ARG" --workdir /workspace \
    --mount "type=bind,source=$ROOT,target=/workspace" \
    --mount "type=bind,source=$REPORT_MOUNT,target=$REPORT_MOUNT" \
    -e HB_IN_SANDBOX=1 \
    "$IMAGE" bash /workspace/sandbox/run-tests.sh "$@"
else
  "$DOCKER" run --rm --init --user "$USER_ARG" --workdir /workspace \
    --mount "type=bind,source=$ROOT,target=/workspace" \
    -e HB_IN_SANDBOX=1 \
    "$IMAGE" bash /workspace/sandbox/run-tests.sh "$@"
fi
