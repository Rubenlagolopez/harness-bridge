#!/bin/sh
# harness-bridge sandbox end-to-end test runner.
#
# Two modes:
#   - Host (via `sh sandbox/sandbox.sh test [args]` or directly): launches an
#     orchestrator container with the repo bind-mounted READ-ONLY at
#     /workspace, a dedicated writable report mount at /reports, and a
#     container-local work directory (fresh per run). The orchestrator has the
#     Docker CLI + socket only to spawn a FRESH isolated child container for
#     every live check (only that check's converted project + mcp-stub, no
#     repo/fixtures/reports, ephemeral HOME).
#   - Inside the hb-sandbox container: delegates to sandbox/tests/runner.mjs
#     (Node is required for the runner and the MCP stdio stub).
#
# All test options (--tool, --offline-only, --live-only, --keep, --report-dir,
# --timeout, --attempts, --no-reverse, --opencode-config) are forwarded to
# runner.mjs. A host-side --report-dir is created on the host and mounted at
# /reports; default is sandbox/reports/<UTC timestamp>/ on the host.
set -eu

HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

IN_CONTAINER=0
if [ "${HB_IN_SANDBOX:-0}" = "1" ] || [ -d /opt/hb-sandbox ]; then # as in runner.mjs; /.dockerenv is there in every container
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
KEY_FILE=${HB_NAN_ENV_FILE:-$HOME/.config/harness-sandbox/nan.env}
DOCKER=${DOCKER:-docker}
DOCKER_SOCKET=${HB_DOCKER_SOCKET:-/var/run/docker.sock}

if ! command -v "$DOCKER" >/dev/null 2>&1; then
  echo "run-tests: must run inside hb-sandbox:latest (or via sh sandbox/sandbox.sh test with docker on host)" >&2
  exit 2
fi
DOCKER_BIN=$(command -v "$DOCKER")
if ! "$DOCKER" image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "run-tests: image $IMAGE not found; build it with: sh sandbox/sandbox.sh build" >&2
  exit 2
fi
if [ ! -S "$DOCKER_SOCKET" ]; then
  echo "run-tests: docker socket $DOCKER_SOCKET not found (required to launch isolated live containers)" >&2
  exit 2
fi

if [ "$(id -u)" = "0" ]; then
  USER_ARG="sandbox"
else
  USER_ARG="$(id -u):$(id -g)"
fi

# Resolve a host-side --report-dir (absolute, or relative to the repo root)
# and the --keep flag without disturbing "$@" (POSIX sh has no arrays).
REPORT_ARG=""
KEEP_TEMP=0
prev=""
for a in "$@"; do
  if [ "$prev" = "--report-dir" ]; then
    REPORT_ARG=$a
  fi
  case "$a" in
    --report-dir=*) REPORT_ARG=${a#--report-dir=} ;;
    --keep) KEEP_TEMP=1 ;;
  esac
  prev=$a
done

if [ -n "$REPORT_ARG" ]; then
  case "$REPORT_ARG" in
    /*) HOST_REPORT_DIR=$REPORT_ARG ;;
    *) HOST_REPORT_DIR="$ROOT/$REPORT_ARG" ;;
  esac
else
  HOST_REPORT_DIR="$ROOT/sandbox/reports/$(date -u +%Y-%m-%dT%H-%M-%S-%3NZ)"
fi
mkdir -p "$HOST_REPORT_DIR"

HOST_WORK=$(mktemp -d "${TMPDIR:-/tmp}/hb-sandbox-work-XXXXXX")
if [ "$(id -u)" = "0" ]; then
  chown 1001:1001 "$HOST_REPORT_DIR" "$HOST_WORK" 2>/dev/null || true
fi

cleanup() {
  if [ "$KEEP_TEMP" != "1" ]; then
    rm -rf "$HOST_WORK"
  fi
}
trap cleanup EXIT INT TERM HUP

# Use the CURRENT dist/bin binary when available (copied into container-local
# temp by runner.mjs); otherwise fall back to the binary baked into the image.
CLI_ENV=""
if [ -x "$ROOT/dist/bin/harness-bridge-linux-x64" ]; then
  CLI_ENV="/workspace/dist/bin/harness-bridge-linux-x64"
elif [ -n "${HB_CLI_BIN:-}" ]; then
  case "$HB_CLI_BIN" in
    "$ROOT"/*) CLI_ENV="/workspace/${HB_CLI_BIN#"$ROOT"/}" ;;
    /*) echo "run-tests: note: HB_CLI_BIN is outside the repo and not mounted; using image binary inside container" >&2 ;;
    *) CLI_ENV="/workspace/$HB_CLI_BIN" ;;
  esac
fi
[ -n "$CLI_ENV" ] || CLI_ENV=/usr/local/bin/harness-bridge

KEY_ENV_COUNT=0
if [ -f "$KEY_FILE" ]; then
  KEY_ENV_COUNT=1
fi

# Build the docker run invocation. All mount options for the repo are
# explicitly read-only; /reports is the only writable host bind besides the
# per-run container-local work dir.
if [ "$KEY_ENV_COUNT" = "1" ]; then
  "$DOCKER" run --rm --init --user "$USER_ARG" --workdir /workspace \
    --mount "type=bind,source=$ROOT,target=/workspace,readonly" \
    --mount "type=bind,source=$HOST_REPORT_DIR,target=/reports" \
    --mount "type=bind,source=$HOST_WORK,target=/work" \
    --mount "type=bind,source=$DOCKER_BIN,target=/usr/local/bin/docker,readonly" \
    --mount "type=bind,source=$DOCKER_SOCKET,target=/var/run/docker.sock" \
    --env-file "$KEY_FILE" \
    --mount "type=bind,source=$KEY_FILE,target=/run/secrets/nan.env,readonly" \
    -e HB_IN_SANDBOX=1 \
    -e HB_REPORT_DIR=/reports \
    -e "HB_HOST_REPORT_DIR=$HOST_REPORT_DIR" \
    -e HB_WORK_DIR=/work \
    -e "HB_WORK_HOST=$HOST_WORK" \
    -e "HB_SANDBOX_IMAGE=$IMAGE" \
    -e "HB_CONTAINER_USER=$USER_ARG" \
    -e "HB_HOST_REPO_ROOT=$ROOT" \
    -e "HB_KEY_FILE_HOST=$KEY_FILE" \
    -e HB_DOCKER_BIN=/usr/local/bin/docker \
    -e DOCKER_HOST=unix:///var/run/docker.sock \
    -e "HB_CLI_BIN=$CLI_ENV" \
    "$IMAGE" bash /workspace/sandbox/run-tests.sh "$@"
else
  "$DOCKER" run --rm --init --user "$USER_ARG" --workdir /workspace \
    --mount "type=bind,source=$ROOT,target=/workspace,readonly" \
    --mount "type=bind,source=$HOST_REPORT_DIR,target=/reports" \
    --mount "type=bind,source=$HOST_WORK,target=/work" \
    --mount "type=bind,source=$DOCKER_BIN,target=/usr/local/bin/docker,readonly" \
    --mount "type=bind,source=$DOCKER_SOCKET,target=/var/run/docker.sock" \
    -e HB_IN_SANDBOX=1 \
    -e HB_REPORT_DIR=/reports \
    -e "HB_HOST_REPORT_DIR=$HOST_REPORT_DIR" \
    -e HB_WORK_DIR=/work \
    -e "HB_WORK_HOST=$HOST_WORK" \
    -e "HB_SANDBOX_IMAGE=$IMAGE" \
    -e "HB_CONTAINER_USER=$USER_ARG" \
    -e "HB_HOST_REPO_ROOT=$ROOT" \
    -e HB_DOCKER_BIN=/usr/local/bin/docker \
    -e DOCKER_HOST=unix:///var/run/docker.sock \
    -e "HB_CLI_BIN=$CLI_ENV" \
    "$IMAGE" bash /workspace/sandbox/run-tests.sh "$@"
fi
