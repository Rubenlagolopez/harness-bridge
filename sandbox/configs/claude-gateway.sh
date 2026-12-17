#!/bin/sh
# Start/stop/status helper for the local LiteLLM Anthropic gateway used by
# Claude Code on NaN open models. Installed as /usr/local/bin/hb-claude-gateway.
set -eu

PORT="${HB_CLAUDE_GATEWAY_PORT:-4000}"
CONFIG="${HOME:?}/.config/hb-sandbox/litellm.yaml"
LOG_DIR="${HOME}/.cache/hb-sandbox"
LOG="$LOG_DIR/litellm.log"
LITELLM_BIN="${HB_LITELLM_BIN:-/opt/litellm/bin/litellm}"
URL="http://127.0.0.1:$PORT"

is_up() {
  curl -fsS -o /dev/null --max-time 2 "$URL/health/liveliness" 2>/dev/null
}

case "${1:-start}" in
  status)
    if is_up; then echo "up"; else echo "down"; fi
    ;;
  stop)
    pkill -f "litellm --config $CONFIG" 2>/dev/null || true
    ;;
  start)
    if is_up; then exit 0; fi
    if [ ! -f "$CONFIG" ]; then
      echo "hb-claude-gateway: missing $CONFIG (did entrypoint run?)" >&2
      exit 1
    fi
    if [ ! -x "$LITELLM_BIN" ]; then
      echo "hb-claude-gateway: $LITELLM_BIN not found" >&2
      exit 1
    fi
    mkdir -p "$LOG_DIR"
    LITELLM_LOG=ERROR DO_NOT_TRACK=1 LITELLM_TELEMETRY=False \
      LITELLM_USE_CHAT_COMPLETIONS_URL_FOR_ANTHROPIC_MESSAGES=True \
      nohup "$LITELLM_BIN" --config "$CONFIG" --host 127.0.0.1 --port "$PORT" \
      >"$LOG" 2>&1 &
    i=0
    while [ "$i" -lt 120 ]; do
      if is_up; then exit 0; fi
      i=$((i + 1))
      sleep 0.5
    done
    echo "hb-claude-gateway: failed to become ready after 60s; last log lines:" >&2
    sed -E 's/sk-[A-Za-z0-9_-]+/[REDACTED]/g' "$LOG" 2>/dev/null | tail -n 25 >&2 || true
    exit 1
    ;;
  *)
    echo "usage: hb-claude-gateway {start|stop|status}" >&2
    exit 2
    ;;
esac
