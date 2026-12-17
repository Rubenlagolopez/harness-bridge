# syntax=docker/dockerfile:1
# hb-sandbox: verification sandbox with real harness CLIs.
# Build (context = sandbox/):
#   docker buildx build -f sandbox/Dockerfile --build-context bins=dist/bin \
#     -t hb-sandbox:latest sandbox
# Never bake NAN_API_KEY into this image; it is provided at runtime only.
FROM node:24-bookworm

ARG CLAUDE_CODE_VERSION=2.1.352
ARG OPENCODE_VERSION=1.19.6
ARG CODEX_VERSION=0.178.0
ARG GEMINI_CLI_VERSION=0.74.1
ARG COPILOT_CLI_VERSION=1.0.128
ARG CLINE_VERSION=3.0.77
ARG AIDER_VERSION=0.86.2
ARG LITELLM_VERSION=1.114.0
ARG UV_VERSION=0.13.17
ARG KIRO_CLI_VERSION=3.12.0
ARG GROK_VERSION=1.0.112
ARG DEVIN_VERSION=3000.17.20

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl git jq unzip zip tar xz-utils zstd \
      python3 python3-venv python3-pip build-essential libsecret-1-dev \
      procps bubblewrap socat bash less \
 && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home --home-dir /home/sandbox --shell /bin/bash --uid 1001 --user-group sandbox \
 && mkdir -p /workspace /opt/hb-sandbox /opt/hb-fixtures /opt/grok-install /opt/devin-home \
 && chmod 1777 /opt/hb-fixtures \
 && touch /opt/hb-sandbox/install-failures.txt

COPY configs/ /opt/hb-sandbox/configs/
COPY TOOLS.md /opt/hb-sandbox/TOOLS.md
COPY entrypoint.sh /usr/local/bin/hb-entrypoint
RUN chmod 755 /usr/local/bin/hb-entrypoint \
 && chmod -R a+rX /opt/hb-sandbox

# ---------------------------------------------------------------------------
# harness-bridge binary (from named build context `bins` = dist/bin)
# ---------------------------------------------------------------------------
COPY --from=bins harness-bridge-linux-x64 /usr/local/bin/harness-bridge
RUN chmod 755 /usr/local/bin/harness-bridge

# ---------------------------------------------------------------------------
# npm-based CLIs (pinned). Each failure is recorded, not fatal, so the image
# still builds; `sandbox/TOOLS.md` and `install-failures.txt` record gaps.
# ---------------------------------------------------------------------------
RUN set -u; \
    npm_fail=/opt/hb-sandbox/install-failures.txt; \
    npm_install() { \
      pkg=$1; ver=$2; allow=$3; \
      attempt=1; \
      while [ "$attempt" -le 3 ]; do \
        echo "==> npm install -g $pkg@$ver (attempt $attempt, allow-scripts: $allow)"; \
        if [ -n "$allow" ]; then \
          npm install -g --allow-scripts="$allow" "$pkg@$ver" && return 0; \
        else \
          npm install -g "$pkg@$ver" && return 0; \
        fi; \
        attempt=$((attempt + 1)); \
        npm cache clean --force >/dev/null 2>&1 || true; \
        sleep 5; \
      done; \
      echo "npm:$pkg@$ver" >> "$npm_fail"; \
    }; \
    npm_install @anthropic-ai/claude-code "$CLAUDE_CODE_VERSION" "@anthropic-ai/claude-code"; \
    npm_install opencode-ai "$OPENCODE_VERSION" "opencode-ai"; \
    npm_install @openai/codex "$CODEX_VERSION" ""; \
    npm_install @google/gemini-cli "$GEMINI_CLI_VERSION" "node-pty,@github/keytar"; \
    npm_install @github/copilot "$COPILOT_CLI_VERSION" ""; \
    npm_install cline "$CLINE_VERSION" "cline,protobufjs"; \
    npm cache clean --force 2>/dev/null || true; \
    rm -rf /root/.npm; \
    if [ -e /usr/local/bin/claude ] && [ ! -e /usr/local/bin/claude.real ]; then \
      mv /usr/local/bin/claude /usr/local/bin/claude.real; \
    fi; \
    install -m 755 /opt/hb-sandbox/configs/claude-wrapper.sh /usr/local/bin/claude; \
    install -m 755 /opt/hb-sandbox/configs/claude-gateway.sh /usr/local/bin/hb-claude-gateway; \
    if [ -e /usr/local/bin/opencode ] && [ ! -e /usr/local/bin/opencode.real ]; then \
      mv /usr/local/bin/opencode /usr/local/bin/opencode.real; \
    fi; \
    install -m 755 /opt/hb-sandbox/configs/opencode-wrapper.sh /usr/local/bin/opencode; \
    true

# ---------------------------------------------------------------------------
# Python tools: uv, Aider, LiteLLM proxy (for Claude Code gateway)
# ---------------------------------------------------------------------------
ENV UV_PYTHON_INSTALL_DIR=/opt/uv-python \
    UV_TOOL_DIR=/opt/uv-tools \
    UV_TOOL_BIN_DIR=/usr/local/bin \
    UV_CACHE_DIR=/tmp/uv-cache \
    UV_LINK_MODE=copy

RUN set -eu; \
    python3 -m venv /opt/uv; \
    /opt/uv/bin/pip install --no-cache-dir "uv==${UV_VERSION}"; \
    ln -sf /opt/uv/bin/uv /usr/local/bin/uv; \
    ln -sf /opt/uv/bin/uvx /usr/local/bin/uvx; \
    uv python install 3.12; \
    if ! uv tool install --python 3.12 "aider-chat==${AIDER_VERSION}"; then \
      echo "pypi:aider-chat@${AIDER_VERSION}" >> /opt/hb-sandbox/install-failures.txt; \
    fi; \
    uv venv /opt/litellm --python 3.12; \
    if ! uv pip install --python /opt/litellm/bin/python "litellm[proxy]==${LITELLM_VERSION}" "a2a-sdk>=1.1.0,<2.0"; then \
      echo "pypi:litellm[proxy]@${LITELLM_VERSION}" >> /opt/hb-sandbox/install-failures.txt; \
    fi; \
    rm -rf /tmp/uv-cache; \
    chmod -R a+rX /opt/uv-python /opt/uv-tools /opt/litellm 2>/dev/null || true

# Patch LiteLLM 1.114.0 Anthropic streaming adapter: NaN can send the last
# reasoning_content token and the first content token in the same SSE chunk
# (e.g. {"reasoning_content":".","content":"HB-S"}). LiteLLM translated that
# chunk to a thinking_delta and dropped the text, truncating the leading
# characters of Claude Code replies. Prefer the text delta when both are set.
RUN python3 - <<'PY'
p = "/opt/litellm/lib/python3.12/site-packages/litellm/llms/anthropic/messages/adapters/transformation.py"
src = open(p).read()
old = '        elif reasoning_content:\n            return "thinking_delta", ContentThinkingBlockDelta(type="thinking_delta", thinking=reasoning_content)'
new = '        elif reasoning_content and not text:\n            return "thinking_delta", ContentThinkingBlockDelta(type="thinking_delta", thinking=reasoning_content)'
assert src.count(old) == 1, src.count(old)
open(p, "w").write(src.replace(old, new, 1))
print("patched litellm dual reasoning+content chunk")
PY

# ---------------------------------------------------------------------------
# Kiro CLI (pinned via official installer)
# ---------------------------------------------------------------------------
RUN set -u; \
    curl -fsSL https://cli.kiro.dev/install -o /tmp/kiro-install.sh \
      && Q_INSTALL_GLOBAL=1 bash /tmp/kiro-install.sh --version "${KIRO_CLI_VERSION}" --force --no-modify-path \
      || echo "kiro-cli@${KIRO_CLI_VERSION}" >> /opt/hb-sandbox/install-failures.txt; \
    rm -f /tmp/kiro-install.sh; \
    rm -rf /root/.*kiro-install* /root/.cache 2>/dev/null || true; \
    true

# ---------------------------------------------------------------------------
# Grok Build (formerly Cursor CLI), pinned via official installer
# ---------------------------------------------------------------------------
RUN set -u; \
    curl -fsSL https://x.ai/cli/install.sh -o /tmp/grok-install.sh \
      && HOME=/opt/grok-install GROK_BIN_DIR=/opt/grok-install/bin bash /tmp/grok-install.sh "${GROK_VERSION}" \
      || { echo "grok@${GROK_VERSION}" >> /opt/hb-sandbox/install-failures.txt; true; }; \
    bin=$(find /opt/grok-install/.grok/downloads -maxdepth 1 -type f -name 'grok-*' 2>/dev/null | head -n 1); \
    if [ -n "$bin" ] && [ -x "$bin" ]; then \
      cp "$bin" /usr/local/bin/grok.bin; \
      chmod 755 /usr/local/bin/grok.bin; \
      ln -sf grok.bin /usr/local/bin/grok; \
      ln -sf grok.bin /usr/local/bin/agent; \
      ln -sf grok.bin /usr/local/bin/gork; \
    fi; \
    rm -rf /opt/grok-install /tmp/grok-install.sh; \
    true

# ---------------------------------------------------------------------------
# Devin CLI (pinned via versioned setup script)
# ---------------------------------------------------------------------------
RUN set -u; \
    mkdir -p /opt/devin-home; \
    curl -fsSL "https://static.devin.ai/cli/${DEVIN_VERSION}/setup.sh" -o /tmp/devin-setup.sh || true; \
    if [ -s /tmp/devin-setup.sh ]; then \
      HOME=/opt/devin-home bash /tmp/devin-setup.sh >/tmp/devin-setup.log 2>&1 || true; \
    fi; \
    if [ -x /opt/devin-home/.local/share/devin/cli/_versions/current/bin/devin ]; then \
      ln -sf /opt/devin-home/.local/share/devin/cli/_versions/current/bin/devin /usr/local/bin/devin; \
      chmod -R a+rX /opt/devin-home; \
    else \
      echo "devin@${DEVIN_VERSION}" >> /opt/hb-sandbox/install-failures.txt; \
    fi; \
    rm -f /tmp/devin-setup.sh /tmp/devin-setup.log; \
    true

RUN chown -R sandbox:sandbox /home/sandbox \
 && chmod 644 /opt/hb-sandbox/install-failures.txt

USER sandbox
ENV HOME=/home/sandbox
WORKDIR /home/sandbox

ENTRYPOINT ["/usr/local/bin/hb-entrypoint"]
CMD ["bash"]
