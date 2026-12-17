#!/bin/sh
# Wrapper installed as /usr/local/bin/claude. Starts the local LiteLLM
# Anthropic->OpenAI gateway on demand when Claude Code is wired through it,
# then execs the real Claude Code CLI (claude.real).
set -eu

REAL=/usr/local/bin/claude.real
if [ ! -x "$REAL" ]; then
  echo "claude-wrapper: $REAL not found" >&2
  exit 127
fi

if [ "${HB_CLAUDE_MODE:-}" = "gateway" ] && [ -n "${NAN_API_KEY:-}" ]; then
  need_gateway=1
  case "${1:-}" in
    mcp|doctor|auth|plugin|plugins|update|install|agents|attach|logs|stop|rm|respawn|purge|daemon|auto-mode|gateway|import|--help|-h|--version|-v)
      need_gateway=0
      ;;
  esac
  # Any prompt/print/model flag means a real session is being requested.
  for a in "$@"; do
    case "$a" in
      -p|--print|--model|--output-format|--dangerously-skip-permissions|--permission-mode)
        need_gateway=1
        ;;
    esac
  done
  if [ "$need_gateway" = 1 ]; then
    /usr/local/bin/hb-claude-gateway start || exit 1
  fi
fi

exec "$REAL" "$@"
