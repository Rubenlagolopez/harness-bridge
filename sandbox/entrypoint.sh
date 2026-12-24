#!/bin/sh
# hb-sandbox entrypoint: loads the NaN key from env or a read-only secret mount,
# renders per-tool config templates into the ephemeral HOME, exports non-secret
# env vars, probes the NaN Anthropic endpoint for Claude Code, and execs the
# requested command. Never prints or copies the API key.
set -eu

TEMPLATES=/opt/hb-sandbox/configs

ensure_home() {
  if [ -z "${HOME:-}" ] || [ ! -d "$HOME" ] || [ ! -w "$HOME" ]; then
    HOME="/tmp/hb-home-$(id -u)"
    export HOME
  fi
  mkdir -p "$HOME" 2>/dev/null || true
  chmod 700 "$HOME" 2>/dev/null || true
  : "${XDG_CONFIG_HOME:=$HOME/.config}"
  : "${XDG_CACHE_HOME:=$HOME/.cache}"
  : "${XDG_DATA_HOME:=$HOME/.local/share}"
  : "${XDG_STATE_HOME:=$HOME/.local/state}"
  export XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME
  mkdir -p "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_DATA_HOME" \
    "$XDG_STATE_HOME" "$HOME/.cache/hb-sandbox"
}

# Load NAN_API_KEY from /run/secrets/nan.env, unless the env has another key.
# `docker --env-file` passes the same line on with its quotes, so a key in
# quotes is read from the file again.
# Accepts `NAN_API_KEY=...` (optionally `export `, optional quotes/CRLF).
load_key_from_secret_file() {
  case "${NAN_API_KEY:-}" in
    ''|\"*|\'*) ;;
    *) return 0 ;;
  esac
  [ -r /run/secrets/nan.env ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    line=$(printf '%s' "$line" | tr -d '\r')
    case "$line" in
      export\ NAN_API_KEY=*) line=${line#export } ;;
    esac
    case "$line" in
      NAN_API_KEY=*)
        val=${line#NAN_API_KEY=}
        case "$val" in
          \"*\") val=${val#\"}; val=${val%\"} ;;
          \'*\') val=${val#\'}; val=${val%\'} ;;
        esac
        if [ -n "$val" ]; then
          export NAN_API_KEY="$val"
        fi
        ;;
    esac
  done < /run/secrets/nan.env
}

export_common_env() {
  export NAN_BASE_URL="https://api.nan.builders/v1"
  export NAN_ANTHROPIC_BASE_URL="https://api.nan.builders"
  export NAN_MODEL="qwen4-35b-a3b"
  export NAN_REASONING_EFFORT="high"

  # Generic OpenAI-compatible env (Aider, LiteLLM, custom scripts)
  export OPENAI_BASE_URL="$NAN_BASE_URL"
  export OPENAI_API_BASE="$NAN_BASE_URL"
  if [ -n "${NAN_API_KEY:-}" ]; then
    export OPENAI_API_KEY="$NAN_API_KEY"
  fi

  # Non-interactive / no telemetry / no auto-update
  export CI=1
  export NO_COLOR=1
  export DO_NOT_TRACK=1
  export PYTHONUNBUFFERED=1
  export DISABLE_AUTOUPDATER=1
  export DISABLE_TELEMETRY=1
  export DISABLE_ERROR_REPORTING=1
  export DISABLE_BUG_COMMAND=1
  export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
  export CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1
  export COPILOT_AUTO_UPDATE=false
  export COPILOT_OFFLINE=true
  export GROK_DISABLE_AUTOUPDATER=1
  export KIRO_LOG_NO_COLOR=1
  export GEMINI_CLI_NO_UPDATE_NOTIFIER=1
  export CLINE_TRUST_WORKSPACE=1
  export CLINE_SESSION_BACKEND_MODE=local
  export CLAUDE_CODE_AUTO_CONNECT_IDE=false
  export AIDER_CHECK_UPDATE=false
  export AIDER_ANALYTICS_DISABLE=true
  export LITELLM_LOG=ERROR
  export LITELLM_TELEMETRY=False
  export LITELLM_USE_CHAT_COMPLETIONS_URL_FOR_ANTHROPIC_MESSAGES=True
}

render_configs() {
  mkdir -p "$HOME/.config/opencode" "$HOME/.codex" "$HOME/.claude" \
    "$HOME/.grok" "$HOME/.copilot" "$HOME/.gemini" "$HOME/.cline/data/settings" \
    "$HOME/.kiro" "$HOME/.config/hb-sandbox" "$HOME/.config/devin"

  install -m 644 "$TEMPLATES/opencode.json" "$HOME/.config/opencode/opencode.json"
  install -m 644 "$TEMPLATES/codex-config.toml" "$HOME/.codex/config.toml"
  install -m 644 "$TEMPLATES/claude-settings.json" "$HOME/.claude/settings.json"
  install -m 600 "$TEMPLATES/claude-state.json" "$HOME/.claude.json"
  install -m 644 "$TEMPLATES/claude-litellm.yaml" "$HOME/.config/hb-sandbox/litellm.yaml"
  install -m 644 "$TEMPLATES/grok-config.toml" "$HOME/.grok/config.toml"
  install -m 644 "$TEMPLATES/copilot-providers.json" "$HOME/.copilot/providers.json"
  install -m 644 "$TEMPLATES/copilot-settings.json" "$HOME/.copilot/settings.json"
  install -m 644 "$TEMPLATES/aider.conf.yml" "$HOME/.aider.conf.yml"
  install -m 644 "$TEMPLATES/aider.model.settings.yml" "$HOME/.aider.model.settings.yml"
  install -m 644 "$TEMPLATES/gemini-settings.json" "$HOME/.gemini/settings.json"

  # Cline: provider config needs the key in JSON, so render it at container
  # start into the ephemeral HOME (mode 0600) from the non-secret template.
  if [ -f "$TEMPLATES/cline/providers.json" ]; then
    cline_out="$HOME/.cline/data/settings/providers.json"
    cline_ts=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
    if [ -n "${NAN_API_KEY:-}" ]; then
      jq --arg ts "$cline_ts" \
        '.providers["openai-compatible"].settings.apiKey = env.NAN_API_KEY
         | .providers["openai-compatible"].updatedAt = $ts' \
        "$TEMPLATES/cline/providers.json" >"$cline_out.tmp"
    else
      jq --arg ts "$cline_ts" \
        '.providers["openai-compatible"].settings.apiKey = ""
         | .providers["openai-compatible"].updatedAt = $ts' \
        "$TEMPLATES/cline/providers.json" >"$cline_out.tmp"
    fi
    chmod 600 "$cline_out.tmp"
    mv "$cline_out.tmp" "$cline_out"
  fi

  if [ -f "$TEMPLATES/cline/global-settings.json" ]; then
    install -m 644 "$TEMPLATES/cline/global-settings.json" \
      "$HOME/.cline/data/settings/global-settings.json"
  fi

  if [ -f "$TEMPLATES/devin-config.json" ]; then
    install -m 644 "$TEMPLATES/devin-config.json" "$HOME/.config/devin/config.json"
  fi
}

# Trust a single project directory inside this throwaway container. Live checks
# run in a fresh container with the converted project mounted at /project, so
# the normal interactive trust prompt cannot be answered; this does the
# equivalent trust step for the tools that require it (see tests/TOOLS notes).
apply_project_trust() {
  trust_dir="${HB_TRUST_PROJECT:-}"
  [ -n "$trust_dir" ] || return 0

  # Claude Code: ~/.claude.json projects["<dir>"].hasTrustDialogAccepted
  if [ -f "$HOME/.claude.json" ]; then
    if jq --arg dir "$trust_dir" \
      '.projects = ((.projects // {}) + {($dir): (((.projects // {})[$dir] // {}) + {hasTrustDialogAccepted: true})})' \
      "$HOME/.claude.json" >"$HOME/.claude.json.tmp" 2>/dev/null; then
      chmod 600 "$HOME/.claude.json.tmp" 2>/dev/null || true
      mv "$HOME/.claude.json.tmp" "$HOME/.claude.json"
    else
      rm -f "$HOME/.claude.json.tmp"
    fi
  fi

  # Codex CLI: [projects."<dir>"] trust_level = "trusted"
  if [ -f "$HOME/.codex/config.toml" ]; then
    if ! grep -Fq "[projects.\"$trust_dir\"]" "$HOME/.codex/config.toml"; then
      printf '\n[projects."%s"]\ntrust_level = "trusted"\n' "$trust_dir" >>"$HOME/.codex/config.toml"
    fi
  fi

  # GitHub Copilot CLI: ~/.copilot/config.json trustedFolders
  mkdir -p "$HOME/.copilot"
  copilot_cfg="$HOME/.copilot/config.json"
  if [ -f "$copilot_cfg" ]; then
    if jq --arg dir "$trust_dir" \
      '.trustedFolders = (((.trustedFolders // []) + [$dir]) | unique)' \
      "$copilot_cfg" >"$copilot_cfg.tmp" 2>/dev/null; then
      chmod 600 "$copilot_cfg.tmp" 2>/dev/null || true
      mv "$copilot_cfg.tmp" "$copilot_cfg"
    else
      rm -f "$copilot_cfg.tmp"
    fi
  else
    printf '{"trustedFolders":["%s"]}\n' "$trust_dir" >"$copilot_cfg"
    chmod 600 "$copilot_cfg" 2>/dev/null || true
  fi
}

# Optional per-check tool restriction for OpenCode V1. The runner sets
# HB_OPENCODE_DENY_TOOLS (comma-separated V1 permission keys) for live checks
# where loading should be automatic and file/shell tools must not be used.
# Rendered into the ephemeral user config and exported via OPENCODE_CONFIG so
# it is applied after project config.
apply_opencode_restrictions() {
  deny="${HB_OPENCODE_DENY_TOOLS:-}"
  [ -n "$deny" ] || return 0
  cfg="$HOME/.config/opencode/opencode.json"
  [ -f "$cfg" ] || return 0
  out="$cfg.hb-restricted"
  cp "$cfg" "$out"
  for tool in $(printf '%s' "$deny" | tr ',' ' '); do
    case "$tool" in
      read|bash|edit|webfetch|glob|grep) ;;
      *) continue ;;
    esac
    if jq --arg t "$tool" '.permission = ((.permission // {}) + {($t): "deny"})' "$out" >"$out.tmp" 2>/dev/null; then
      mv "$out.tmp" "$out"
    else
      rm -f "$out.tmp"
    fi
  done
  mv "$out" "$cfg"
  restricted="$HOME/.config/hb-sandbox/opencode-restricted.json"
  cp "$cfg" "$restricted"
  export OPENCODE_CONFIG="$restricted"
}

# Decide whether Claude Code can talk directly to NaN /v1/messages with
# qwen4-35b-a3b (docs say only Claude models are served there), or needs the
# local LiteLLM gateway. Writes the decision to $HOME/.cache/hb-sandbox/claude-mode.
probe_claude_direct() {
  HB_CLAUDE_MODE="gateway"
  if [ -n "${NAN_API_KEY:-}" ]; then
    code=$(printf 'header = "x-api-key: %s"\n' "$NAN_API_KEY" | \
      curl -sS -o /dev/null -w '%{http_code}' --max-time 15 -K - \
        -X POST "$NAN_ANTHROPIC_BASE_URL/v1/messages" \
        -H 'anthropic-version: 2023-06-01' \
        -H 'content-type: application/json' \
        --data '{"model":"qwen4-35b-a3b","max_tokens":16,"messages":[{"role":"user","content":"hi"}]}' \
        2>/dev/null || printf '000')
    if [ "$code" = "200" ]; then
      HB_CLAUDE_MODE="direct"
    fi
  fi
  export HB_CLAUDE_MODE
  printf '%s\n' "$HB_CLAUDE_MODE" >"$HOME/.cache/hb-sandbox/claude-mode"
}

export_claude_env() {
  # Claude Code adds /v1/messages itself, so the direct base URL has no /v1.
  export ANTHROPIC_MODEL="qwen4-35b-a3b"
  export ANTHROPIC_DEFAULT_OPUS_MODEL="qwen4-35b-a3b"
  export ANTHROPIC_DEFAULT_SONNET_MODEL="qwen4-35b-a3b"
  export ANTHROPIC_DEFAULT_HAIKU_MODEL="qwen4-35b-a3b"
  export ANTHROPIC_SMALL_FAST_MODEL="qwen4-35b-a3b"
  if [ "${HB_CLAUDE_MODE:-gateway}" = "direct" ]; then
    export ANTHROPIC_BASE_URL="$NAN_ANTHROPIC_BASE_URL"
    export ANTHROPIC_AUTH_TOKEN="${NAN_API_KEY:-}"
    unset ANTHROPIC_API_KEY 2>/dev/null || true
  else
    export ANTHROPIC_BASE_URL="http://127.0.0.1:${HB_CLAUDE_GATEWAY_PORT:-4000}"
    export ANTHROPIC_AUTH_TOKEN="hb-sandbox-local-master-key"
    unset ANTHROPIC_API_KEY 2>/dev/null || true
  fi
}

ensure_home
load_key_from_secret_file
export_common_env
render_configs
apply_project_trust
apply_opencode_restrictions
probe_claude_direct
export_claude_env

if [ -z "${NAN_API_KEY:-}" ]; then
  echo "harness-bridge sandbox: NAN_API_KEY is not set. Offline commands work; live model calls will fail." >&2
  echo "harness-bridge sandbox: provide it via --env-file or mount it read-only at /run/secrets/nan.env." >&2
elif [ "${HB_SANDBOX_VERBOSE:-0}" = "1" ]; then
  echo "harness-bridge sandbox: key loaded; model=$NAN_MODEL effort=$NAN_REASONING_EFFORT claude_mode=$HB_CLAUDE_MODE" >&2
fi

if [ "$#" -eq 0 ]; then
  set -- bash
fi
exec "$@"
