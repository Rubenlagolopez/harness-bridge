#!/bin/sh
# hb-sandbox host wrapper (POSIX sh, Docker only).
#
# Usage: sh sandbox/sandbox.sh <command> [args]
#   build                 build dist/bin (if missing) and hb-sandbox:latest
#   shell                 interactive bash inside the sandbox
#   versions              print installed tool versions
#   run -- <cmd> [...]    run a command inside the sandbox
#   doctor                check key file presence, image, live NaN connectivity
#   test [args...]        delegate to sandbox/run-tests.sh if present
#
# The NaN key file (default /home/docker/.config/harness-sandbox/nan.env) is
# never read by this script; it is passed to Docker via --env-file and mounted
# read-only at /run/secrets/nan.env only when it exists. Never baked into image.
set -eu

SCRIPT_DIR=$(CDPATH= cd "$(dirname "$0")" && pwd)
ROOT=$(CDPATH= cd "$SCRIPT_DIR/.." && pwd)
SANDBOX_DIR="$SCRIPT_DIR"
IMAGE=${HB_SANDBOX_IMAGE:-hb-sandbox:latest}
KEY_FILE=${HB_NAN_ENV_FILE:-/home/docker/.config/harness-sandbox/nan.env}
DOCKER=${DOCKER:-docker}
DIST_BIN="$ROOT/dist/bin/harness-bridge-linux-x64"

usage() {
  cat <<'EOF'
hb-sandbox host wrapper

Usage: sh sandbox/sandbox.sh <command> [args]

  build                 Build dist/bin binary if missing, then hb-sandbox:latest
  shell                 Interactive bash inside the sandbox (repo at /workspace, read-only)
  versions              Print every installed harness CLI version
  run -- <cmd> [...]    Run one command in the sandbox (repo mounted read-only at /workspace)
  doctor                Check key file (presence only), image, live NaN GET /models
  test [args...]        Run sandbox/run-tests.sh on the host (RO repo + writable report mount)
  help                  Show this help

Environment overrides:
  HB_SANDBOX_IMAGE      Image tag (default hb-sandbox:latest)
  HB_NAN_ENV_FILE       Key file path (default /home/docker/.config/harness-sandbox/nan.env)
  DOCKER                Docker binary (default docker)
EOF
}

die() {
  echo "sandbox.sh: $*" >&2
  exit 1
}

# Common security posture for every container run:
#   --rm, non-root, no --privileged, no docker socket, --init (reap gateway),
#   repo bind-mounted READ-ONLY at /workspace, key file only if [ -f "$KEY_FILE" ].
run_user_args() {
  if [ "$(id -u)" = "0" ]; then
    printf '%s\n' "sandbox"
  else
    printf '%s:%s\n' "$(id -u)" "$(id -g)"
  fi
}

cmd_build() {
  if [ ! -f "$DIST_BIN" ]; then
    echo "==> dist/bin binary missing; running: sh scripts/docker.sh bins"
    (cd "$ROOT" && sh scripts/docker.sh bins)
  fi
  [ -f "$DIST_BIN" ] || die "missing $DIST_BIN after build"
  echo "==> building $IMAGE (context: sandbox/, bins=dist/bin)"
  (cd "$ROOT" && "$DOCKER" buildx build --load \
    -f sandbox/Dockerfile \
    --build-context bins=dist/bin \
    -t "$IMAGE" \
    sandbox)
  echo "==> built $IMAGE"
  "$DOCKER" image inspect "$IMAGE" --format 'image size: {{.Size}} bytes' 2>/dev/null || true
}

cmd_shell() {
  uid_args=$(run_user_args)
  if [ -f "$KEY_FILE" ]; then
    if [ -t 0 ] && [ -t 1 ]; then
      exec "$DOCKER" run --rm --init -it \
        --user "$uid_args" \
        --workdir /workspace \
        --mount "type=bind,source=$ROOT,target=/workspace,readonly" \
        --env-file "$KEY_FILE" \
        --mount "type=bind,source=$KEY_FILE,target=/run/secrets/nan.env,readonly" \
        "$IMAGE" bash
    else
      exec "$DOCKER" run --rm --init \
        --user "$uid_args" \
        --workdir /workspace \
        --mount "type=bind,source=$ROOT,target=/workspace,readonly" \
        --env-file "$KEY_FILE" \
        --mount "type=bind,source=$KEY_FILE,target=/run/secrets/nan.env,readonly" \
        "$IMAGE" bash
    fi
  else
    if [ -t 0 ] && [ -t 1 ]; then
      exec "$DOCKER" run --rm --init -it \
        --user "$uid_args" \
        --workdir /workspace \
        --mount "type=bind,source=$ROOT,target=/workspace,readonly" \
        "$IMAGE" bash
    else
      exec "$DOCKER" run --rm --init \
        --user "$uid_args" \
        --workdir /workspace \
        --mount "type=bind,source=$ROOT,target=/workspace,readonly" \
        "$IMAGE" bash
    fi
  fi
}

cmd_run() {
  # Accept: run -- <cmd> [...]
  if [ "$#" -gt 0 ] && [ "$1" = "--" ]; then
    shift
  fi
  [ "$#" -gt 0 ] || die "run needs a command, e.g. sh sandbox/sandbox.sh run -- claude --version"
  uid_args=$(run_user_args)
  if [ -f "$KEY_FILE" ]; then
    exec "$DOCKER" run --rm --init \
      --user "$uid_args" \
      --workdir /workspace \
      --mount "type=bind,source=$ROOT,target=/workspace,readonly" \
      --env-file "$KEY_FILE" \
      --mount "type=bind,source=$KEY_FILE,target=/run/secrets/nan.env,readonly" \
      "$IMAGE" "$@"
  else
    exec "$DOCKER" run --rm --init \
      --user "$uid_args" \
      --workdir /workspace \
      --mount "type=bind,source=$ROOT,target=/workspace,readonly" \
      "$IMAGE" "$@"
  fi
}

cmd_versions() {
  uid_args=$(run_user_args)
  script='
for b in claude opencode codex gemini copilot kiro-cli cline grok aider devin; do
  if command -v "$b" >/dev/null 2>&1; then
    v=$(timeout 25 "$b" --version 2>&1 | head -n 1 || true)
    [ -n "$v" ] || v=$(timeout 25 "$b" version 2>&1 | head -n 1 || true)
    printf "%s: %s\n" "$b" "$v"
  else
    printf "%s: NOT INSTALLED\n" "$b"
  fi
done
printf "harness-bridge: %s\n" "$(harness-bridge --version 2>&1 | head -n 1)"
if [ -s /opt/hb-sandbox/install-failures.txt ]; then
  echo "install failures:"
  cat /opt/hb-sandbox/install-failures.txt
else
  echo "install failures: none"
fi
'
  if [ -f "$KEY_FILE" ]; then
    exec "$DOCKER" run --rm --init \
      --user "$uid_args" \
      --workdir /workspace \
      --env-file "$KEY_FILE" \
      --mount "type=bind,source=$KEY_FILE,target=/run/secrets/nan.env,readonly" \
      "$IMAGE" sh -c "$script"
  else
    exec "$DOCKER" run --rm --init \
      --user "$uid_args" \
      --workdir /workspace \
      "$IMAGE" sh -c "$script"
  fi
}

cmd_doctor() {
  rc=0
  echo "== hb-sandbox doctor =="

  if [ -f "$KEY_FILE" ]; then
    echo "key file: present ($KEY_FILE; contents not read by host script)"
  else
    echo "key file: ABSENT ($KEY_FILE)"
    echo "  live checks unavailable until the file exists; offline commands still work"
    rc=1
  fi

  if "$DOCKER" image inspect "$IMAGE" >/dev/null 2>&1; then
    size=$("$DOCKER" image inspect "$IMAGE" --format '{{.Size}}' 2>/dev/null || echo '?')
    echo "image: present ($IMAGE, $size bytes)"
  else
    echo "image: ABSENT ($IMAGE); run: sh sandbox/sandbox.sh build"
    exit 1
  fi

  if [ ! -f "$KEY_FILE" ]; then
    exit "$rc"
  fi

  uid_args=$(run_user_args)
  probe='
set -eu
base="${NAN_BASE_URL:-https://api.nan.builders/v1}"
if [ -z "${NAN_API_KEY:-}" ]; then
  echo "nan: key not visible inside container"
  exit 1
fi
models_out=$(mktemp)
code=$(printf "header = \"Authorization: Bearer %s\"\n" "$NAN_API_KEY" | \
  curl -sS -o "$models_out" -w "%{http_code}" --max-time 20 -K - "$base/models" 2>/dev/null || printf 000)
echo "nan models: HTTP $code"
if [ "$code" = "200" ]; then
  if jq -e ".data[]? | select(.id == \"qwen4-35b-a3b\")" "$models_out" >/dev/null 2>&1; then
    echo "nan model: qwen4-35b-a3b present"
  else
    echo "nan model: qwen4-35b-a3b NOT listed"
  fi
fi
rm -f "$models_out"

msg_code=$(printf "header = \"x-api-key: %s\"\n" "$NAN_API_KEY" | \
  curl -sS -o /dev/null -w "%{http_code}" --max-time 30 -K - \
    -X POST "https://api.nan.builders/v1/messages" \
    -H "anthropic-version: 2023-06-01" \
    -H "content-type: application/json" \
    --data "{\"model\":\"qwen4-35b-a3b\",\"max_tokens\":8,\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}" \
    2>/dev/null || printf 000)
echo "nan /v1/messages (qwen4-35b-a3b): HTTP $msg_code"
if [ "$msg_code" = "200" ]; then
  echo "claude code wiring: direct /v1/messages"
else
  echo "claude code wiring: local LiteLLM gateway (probe did not return 200)"
fi
'
  if "$DOCKER" run --rm --init \
      --user "$uid_args" \
      --workdir /workspace \
      --env-file "$KEY_FILE" \
      --mount "type=bind,source=$KEY_FILE,target=/run/secrets/nan.env,readonly" \
      "$IMAGE" sh -c "$probe"; then
    :
  else
    rc=1
  fi

  # Report the decision recorded by entrypoint (no secrets).
  mode=$("$DOCKER" run --rm --init --user "$uid_args" \
      --env-file "$KEY_FILE" \
      --mount "type=bind,source=$KEY_FILE,target=/run/secrets/nan.env,readonly" \
      "$IMAGE" sh -c 'cat "$HOME/.cache/hb-sandbox/claude-mode" 2>/dev/null || echo unknown' 2>/dev/null || echo unknown)
  echo "claude code entrypoint mode: $mode"
  exit "$rc"
}

cmd_test() {
  if [ ! -f "$SANDBOX_DIR/run-tests.sh" ]; then
    echo "sandbox.sh: sandbox/run-tests.sh is not present yet (owned by the test-runner developer)" >&2
    exit 2
  fi
  # run-tests.sh is the host launcher: it mounts the repo READ-ONLY and the
  # per-run report directory writable, and runs runner.mjs in an orchestrator
  # container which spawns a fresh isolated child container per live check.
  exec sh "$SANDBOX_DIR/run-tests.sh" "$@"
}

case "${1:-help}" in
  build) shift || true; cmd_build "$@" ;;
  shell) shift || true; cmd_shell "$@" ;;
  versions) shift || true; cmd_versions "$@" ;;
  run) shift || true; cmd_run "$@" ;;
  doctor) shift || true; cmd_doctor "$@" ;;
  test) shift || true; cmd_test "$@" ;;
  help|-h|--help) usage ;;
  *) echo "sandbox.sh: unknown command: $1" >&2; usage >&2; exit 2 ;;
esac
