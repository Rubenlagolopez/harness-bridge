#!/bin/bash
# Wrapper installed as /usr/local/bin/opencode (real CLI: opencode.real).
# OpenCode 1.19.6 (V1 CLI/config) rejects the V2 `--standalone` flag with a
# usage error. The V2 docs mention `--standalone`, so accept and ignore it
# here to stay compatible with both command templates.
args=()
for a in "$@"; do
  if [ "$a" = "--standalone" ]; then
    continue
  fi
  args+=("$a")
done
exec /usr/local/bin/opencode.real "${args[@]}"
