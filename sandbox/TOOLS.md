# Harness CLI contract — `hb-sandbox:latest`

This file is the contract between the sandbox image and the test runner under
`sandbox/tests/` + `sandbox/run-tests.sh`. It lists, for every harness CLI
installed in the image: binary name, pinned version, headless invocation,
offline introspection commands, how it is wired to NaN, auth requirements, and
known limitations.

Status: **initial draft, verified against the built image below** (see
"Verification status" at the end; commands marked `verified` were actually run
inside the container).

## Common environment (set by `sandbox/entrypoint.sh`)

- Model: `qwen4-35b-a3b` (`NAN_MODEL`), reasoning effort `high`
  (`NAN_REASONING_EFFORT=high`).
- NaN OpenAI-compatible base URL: `https://api.nan.builders/v1`
  (`NAN_BASE_URL`); Anthropic Messages endpoint: `https://api.nan.builders`
  (`/v1/messages`, Claude models only per NaN docs).
- `NAN_API_KEY` comes from Docker `--env-file` or a read-only mount at
  `/run/secrets/nan.env`. It is never baked into the image or written to
  non-ephemeral files.
- `HOME` is ephemeral per container. Entrypoint renders templates from
  `/opt/hb-sandbox/configs/` into `$HOME` at start (so `$HOME` may be
  `/home/sandbox`, or `/tmp/hb-home-<uid>` when the container is launched with
  the host UID). Always use `$HOME` in commands, never hard-code
  `/home/sandbox`.
- `OPENAI_API_KEY` and `OPENAI_BASE_URL`/`OPENAI_API_BASE` are exported when a
  key is present (for tools that use the OpenAI env vars).
- `CI=1`, `NO_COLOR=1`, telemetry/auto-update disabled for every tool.
- Working directory in `sandbox.sh run/shell`: `/workspace` (repo root bind
  mounted **read-only** at `/workspace`). Fixtures live at
  `/workspace/sandbox/fixtures` on the host, but the test runner copies them
  into container-local temp; live child containers never see `/workspace`.
- Without `NAN_API_KEY`, entrypoint prints a notice to stderr and still renders
  configs and runs offline commands.
- **Live check isolation (T-1/T-3):** `sandbox.sh test` launches the runner
  inside an orchestrator container with the repo read-only and a dedicated
  writable report mount (`/reports`). Every live attempt and every negative
  control runs in a **fresh child container** with only that check's converted
  project mounted at `/project` (and the MCP stub mounted read-only at
  `/opt/hb-fixtures` for live checks), an ephemeral rendered `$HOME`, and no
  `/workspace`, source fixture, other targets' project trees, reports, or
  Docker socket. `entrypoint.sh` supports `HB_TRUST_PROJECT=/project` to trust
  the throwaway project for tools that need it (Claude `~/.claude.json`
  `projects["/project"].hasTrustDialogAccepted`, Codex
  `[projects."/project"] trust_level = "trusted"`, Copilot `trustedFolders`);
  Grok uses `--trust`, Cline uses `CLINE_TRUST_WORKSPACE=1`.
- **Transcript validation:** the runner extracts the *final answer text* from
  each tool's JSON/JSONL output (never from tool outputs or reasoning) and
  parses its tool calls. If a passing answer for an instructions/rules/agents/
  skills/**commands** check was preceded by a read/grep/shell call whose
  arguments touch the artifact file (any converted file containing that
  sentinel) or contain the sentinel/`HB-` prefix, the status is
  **`pass-via-file-read`** (warning, not pass). Prompt-driven `/hb-echo`
  dispatch must not need the model to read the command/skill/workflow file.
  **MCP launch proof:** the source fixture `.mcp.json` sets
  `HB_MCP_LAUNCH_TOKEN=<fixed hex>` (from `sentinels.json` `mcpStub.launchToken`);
  the stub logs `HB_MCP_LAUNCH_TOKEN=present|absent|mismatch` on every request
  line, and a live.mcp check passes only if a `tools/call name=hb_sentinel` log
  line has `HB_MCP_LAUNCH_TOKEN=present` (proving the harness launched the stub
  from its config with the env). If the converter drops MCP env, the check
  records that finding (no pass). A shell/exec/read tool call that runs
  `server.mjs`, touches the stub path, sets the launch-token env, or pipes
  JSON-RPC to it is a manual workaround and is classified
  **`pass-via-file-read`** (warning, not pass) even if the stub call was
  logged. Negative controls run the same prompt in an empty project: any
  sentinel in the output fails the control and invalidates the live check.
  Suffix-only token matches (missing leading `HB-`, T-5) are accepted but
  reported as a **quality note**.

### Per-tool live contract for isolation / parsing / restrictions

| Tool | Live output format parsed | Answer extraction | Tool restriction used by the runner | Trust / config notes |
|---|---|---|---|---|
| Claude Code | `--output-format stream-json --verbose` (JSONL; also handles `json`) | `result.result` (fallback: assistant text blocks) | `--disallowedTools` per check: instructions/rules.always/skills/commands/mcp deny `Bash,Read,Grep,Glob,Write,Edit,NotebookEdit,WebFetch,WebSearch,Task,Agent,ToolSearch,ListAgents` + cron/worktree/messaging tools; rules.glob and skills.notes keep `Read` (need src/app.py / notes.md) and deny shell/search/edit/agent tools; agents keeps Task/Agent and denies file/shell tools; hooks unrestricted (needs Bash) | `~/.claude.json` trust via `HB_TRUST_PROJECT`; gateway per child container |
| OpenCode | `opencode run --format json` (JSONL events) | `text` event `part.text` | V1 permission denies via `HB_OPENCODE_DENY_TOOLS` (entrypoint writes `permission` and exports `OPENCODE_CONFIG` loaded last): instructions/rules.always/skills/commands/mcp/agents deny `read,bash,edit,webfetch,glob,grep`; rules.glob/skills.notes deny `bash,edit,webfetch,glob,grep` (keep read); hooks unrestricted | V1 config default (`--opencode-config v1` when converter supports it, omitted otherwise); no trust flag; live.commands uses `--command hb-echo` with message `live-arg` (OpenCode 1.19.6 `run` does not expand positional `/hb-echo live-arg`); MCP env propagation verified via launch token |
| OpenAI Codex CLI | `codex exec --json` (JSONL) | `item.completed` `item.type=agent_message` `text` | No per-invocation tool restriction in codex-cli 0.178 (shell tool cannot be disabled without breaking rules.glob/read); transcript `command_execution.command` (and `mcp_tool_call`) is parsed and file reads are flagged `pass-via-file-read` | `[projects."/project"] trust_level = "trusted"` via entrypoint; `--dangerously-bypass-hook-trust` for hook check |
| GitHub Copilot CLI | `--output-format json` (JSONL) | `assistant.message` non-empty `data.content` | `--excluded-tools bash view glob grep edit write` for instructions/rules.always/skills/agents; rules.glob/skills.notes exclude `bash glob grep edit write` and keep `view`; commands/mcp/hooks unrestricted (commands file reads are still flagged via transcript) | `trustedFolders += /project` via entrypoint; `--allow-all-tools`; BYOK; MCP env propagation verified via launch token |
| Cline CLI | `--json` (JSONL `agent_event`/`run_result`) | `run_result.text` / `agent_event done.text` | No tool-selection restriction flag in cline 3.0.77; `content_start/content_end` tool events (`read_files`, execute/search tools) are parsed, `submit_and_exit` excluded as the answer channel; file reads flagged `pass-via-file-read` | `CLINE_TRUST_WORKSPACE=1`; provider rendered in ephemeral HOME |
| Grok Build | `--output-format stream-json` (JSONL) | assistant text blocks (fallback `result.result`) | `--disallowed-tools` per check: instructions/rules.always/skills/agents deny `read,bash,grep,glob,edit,write`; rules.glob/skills.notes keep `read` and deny the rest; commands/mcp/hooks unrestricted (commands file reads are still flagged via transcript) | `--trust` per invocation; `[model.qwen4]` chat_completions; MCP env propagation verified via launch token |
| Aider | text stdout + `.aider.chat.history.md` | section after `► **ANSWER**` (never `► **THINKING**`) | No tool-call protocol in headless `--message`; Aider auto-adds `CONVENTIONS.md` itself | no trust step; MCP/agents/hooks are not loadable (dropped diagnostics) |

Negative control checks (`type=control`, `kind=control`, ids `control.<base>`)
run with the same prompt/argv/env/restrictions in an empty `/project` with no
MCP stub; status is `pass` if no sentinel token appears in the output, `fail`
if any sentinel appears (all live checks for that base are then invalidated and
marked `fail`). Controls run with up to 3 concurrent child containers per tool
(`HB_CONTROL_CONCURRENCY` override) and a 120 s cap per prompt by default
(`HB_CONTROL_TIMEOUT_SEC` override; also bounded by `--timeout`), enforced
inside the container with GNU `timeout -s KILL` (the Node kill is a backup); a
timeout with no sentinel is recorded as pass with the timeout in the detail.

Expectation policy: whole-item `dropped` diagnostics → **expected-unsupported**
(fail = expected-unsupported, pass = **unexpected-pass**, i.e. true
under-claim); whole-item `approximated`/`lossy` → **expected-approximated** (a
pass counts as `pass`, counted separately as **approximated-pass**; a fail is
**soft-fail**, a soft finding and not a hard failure). Field-level diagnostics
(frontmatter fields, command `argumentHint`/description, supporting files,
hook matcher/timeout, `settings.$schema`) do not change the expectation.

## Coverage matrix

| Harness | Container binary | Install | Live with NaN `qwen4-35b-a3b`? | Offline-only? | Why / caveat |
|---|---|---|---|---|---|
| Claude Code | `claude` | npm `@anthropic-ai/claude-code` | via local LiteLLM gateway (direct `/v1/messages` refuses non-Claude models, re-probed at start) | no (live works via gateway) | NaN `/v1/messages` serves only Claude models; gateway translates Anthropic ↔ OpenAI |
| OpenCode | `opencode` | npm `opencode-ai` | **yes (verified live)** | no | 1.19.6 is V1: use V1 `provider` config, not V2 `providers`; `opencode` wrapper ignores V2 `--standalone` |
| OpenAI Codex CLI | `codex` | npm `@openai/codex` | **yes (verified live)** | no | Codex ≥0.154 requires `wire_api = "responses"`; NaN `/v1/responses` answered 200 for `qwen4-35b-a3b` |
| GitHub Copilot CLI | `copilot` | npm `@github/copilot` | **yes (verified live)** via BYOK (`providers.json`, `COPILOT_OFFLINE=true`) | no | BYOK works without GitHub auth; needs `COPILOT_OFFLINE=true` to avoid login |
| Cline CLI | `cline` | npm `cline` | **yes (verified live)** | no | key written to ephemeral `$HOME/.cline` at container start only; `updatedAt` required in providers.json |
| Cursor CLI → Grok Build | `grok` | `https://x.ai/cli/install.sh` (pinned) | yes (custom `[model.*]` with `api_backend = "chat_completions"`) | no | Cursor CLI was renamed Grok Build on 2026-11-30; `cursor-agent` no longer installed |
| Aider | `aider` | uv tool `aider-chat` | yes (`openai/qwen4-35b-a3b`) | no | `openai/` prefix required; env vars + `~/.aider.conf.yml` |
| Gemini CLI | `gemini` | npm `@google/gemini-cli` | no | **offline checks only** | no OpenAI-compatible base URL support (upstream issue #23385 closed "not planned"); needs Google auth/Gemini API |
| Kiro CLI | `kiro-cli` | `https://cli.kiro.dev/install` (pinned) | no | **offline checks only (auth-gated)** | no custom base URL / OpenAI-compatible provider; 3.12 requires Kiro login even for `mcp list`/`agent list` (only `--version`, `settings list`, `diagnostic` work unauthenticated) |
| Devin CLI (Windsurf lineage) | `devin` | `https://cli.devin.ai/install.sh` (pinned) | no | **offline checks only** | standard build authenticates to Devin cloud / `WINDSURF_API_KEY`; custom OpenAI endpoint only exists in separate federal air-gapped build; `mcp/skills/rules/doctor` work unauthenticated |
| Zed | — | — | — | skipped | editor-only surface, no headless CLI |
| Roo Code | — | — | — | skipped | archived VS Code extension |

Install failure policy: any installer failure is recorded below and in the
build log; the image still builds.

## Per-tool details

### Claude Code (`claude`)

- **Install:** `npm install -g @anthropic-ai/claude-code@2.1.352` (pinned via
  `ARG CLAUDE_CODE_VERSION`). Binary: `/usr/local/bin/claude` (wrapper that
  lazily starts the gateway, then execs the real CLI
  `/usr/local/bin/claude.real`).
- **Headless prompt (live template):**
  ```sh
  claude -p "Reply with exactly: HB-SANDBOX-OK" \
    --model qwen4-35b-a3b \
    --output-format json \
    --dangerously-skip-permissions
  ```
  The e2e runner uses `--output-format stream-json --verbose` so tool calls are
  visible in the transcript (see the isolation/restriction table above).
  (`--dangerously-skip-permissions` is safe here: throwaway container, non-root
  user, no docker socket, repo mount only.) `--permission-mode bypassPermissions`
  is equivalent. `--output-format text` also works.
- **Offline commands** (no key required):
  ```sh
  claude --version
  claude mcp list
  claude agents --json
  claude doctor
  ```
  (`claude mcp list` exits 0 with no servers configured; `claude doctor` prints
  install health.)
- **Config wiring / NaN:**
  - Direct path (only if the runtime probe at container start sees HTTP 200
    for `qwen4-35b-a3b` on `/v1/messages`):
    `ANTHROPIC_BASE_URL=https://api.nan.builders`,
    `ANTHROPIC_AUTH_TOKEN=$NAN_API_KEY`.
  - Default (documented NaN behavior: `/v1/messages` answers **400** for
    non-Claude models; only `claude-haiku-5-5` / `claude-sonnet-5-5` /
    `claude-opus-5-5` are served there): entrypoint starts **LiteLLM proxy**
    (pinned `litellm[proxy]`, version `1.114.0`, avoiding the compromised
    1.82.7/1.82.8) lazily on `127.0.0.1:4000`:
    `ANTHROPIC_BASE_URL=http://127.0.0.1:4000`,
    `ANTHROPIC_AUTH_TOKEN=hb-sandbox-local-master-key` (local gateway key, not
    the NaN key), `ANTHROPIC_MODEL=qwen4-35b-a3b`, and
    `ANTHROPIC_DEFAULT_OPUS_MODEL` / `ANTHROPIC_DEFAULT_SONNET_MODEL` /
    `ANTHROPIC_DEFAULT_HAIKU_MODEL=qwen4-35b-a3b`. LiteLLM config
    (`$HOME/.config/hb-sandbox/litellm.yaml`) maps model `qwen4-35b-a3b` to
    `openai/qwen4-35b-a3b` at `https://api.nan.builders/v1` with
    `api_key: os.environ/NAN_API_KEY` and `reasoning_effort: high`.
  - `$HOME/.claude/settings.json` and `$HOME/.claude.json` disable first-run
    onboarding/theme prompts and telemetry; env disables auto-updater and
    non-essential traffic.
- **Limitations:** model id in Claude Code requests is `qwen4-35b-a3b` (gateway
  alias); direct `/v1/messages` path only works for NaN Claude models; gateway
  adds ~3–10 s cold start on first `claude` call (wrapper waits for
  `/health/liveliness`). `claude agents --json` is offline-only/session-list
  and requires a TTY for interactive view, `--json` prints JSON array.
- **Sources (fetched 2026-12-17):**
  https://nan.builders/api/docs/claude-code.md ,
  https://nan.builders/api/docs/models.md#anthropic-messages-api-v1messages ,
  https://code.claude.com/docs/en/cli-reference.md ,
  https://code.claude.com/docs/en/headless.md . Confidence: high (install/CLI
  flags), high (gateway route per NaN docs; live probe result recorded below).

### OpenCode (`opencode`)

- **Install:** `npm install -g opencode-ai@1.19.6` (ARG `OPENCODE_VERSION`).
- **Headless prompt (live template):**
  ```sh
  opencode run -m nan/qwen4-35b-a3b "Reply with exactly: HB-SANDBOX-OK"
  ```
  The e2e runner adds `--format json` to parse text/tool_use events and may set
  `HB_OPENCODE_DENY_TOOLS` (rendered into the ephemeral V1 user config and
  loaded via `OPENCODE_CONFIG`) for restricted live checks.
  (`opencode` 1.19.6 is the **V1** CLI: it does **not** accept the V2
  `--standalone` flag on `run` and prints usage if given it. The image's
  `opencode` wrapper silently drops `--standalone` so both templates work;
  prefer omitting it. `-m nan/qwen4-35b-a3b#high` selects the high variant if
  added, and model options set `reasoningEffort: high` by default.)
- **Offline commands (all verified, exit 0 without network/auth):**
  ```sh
  opencode --version
  opencode models nan          # includes nan/qwen4-35b-a3b from rendered config
  opencode agent list
  opencode mcp list
  ```
- **Config wiring / NaN:** `$HOME/.config/opencode/opencode.json` — OpenCode
  1.19.6 loads the **V1** `provider` block (the V2 `providers` block is
  ignored with a warning `"Omitted native setting that cannot be represented
  in V1"`):
  ```json
  {
    "$schema": "https://opencode.ai/config.json",
    "model": "nan/qwen4-35b-a3b",
    "autoupdate": false,
    "provider": {
      "nan": {
        "npm": "@ai-sdk/openai-compatible",
        "name": "NaN",
        "options": {
          "baseURL": "https://api.nan.builders/v1",
          "apiKey": "{env:NAN_API_KEY}"
        },
        "models": {
          "qwen4-35b-a3b": {
            "name": "Qwen4 35B A3B (NaN)",
            "attachment": true, "reasoning": true, "tool_call": true,
            "limit": { "context": 262144, "output": 65536 },
            "modalities": { "input": ["text", "image"], "output": ["text"] },
            "options": { "reasoningEffort": "high" }
          }
        }
      }
    }
  }
  ```
  The key is referenced via `{env:NAN_API_KEY}`, never stored in the file.
  `opencode debug config` shows `apiKey: "***"`.
- **Limitations:** `opencode.ai/docs` documents V2 while the latest stable npm
  release (1.19.6) implements V1 config/CLI; always use the V1 `provider`
  shape here. `opencode models nan` also lists 11 models from the models.dev
  `nan` catalog and adds `nan/qwen4-35b-a3b` from the config. Live smoke
  verified: `> build · qwen4-35b-a3b` → `HB-SANDBOX-OK`.
- **Sources:** https://nan.builders/api/docs/opencode.md ,
  https://opencode.ai/v1/docs/config , https://opencode.ai/v1/docs/models ,
  https://opencode.ai/config.json . Confidence: high (verified in container).

### OpenAI Codex CLI (`codex`)

- **Install:** `npm install -g @openai/codex@0.178.0` (ARG `CODEX_VERSION`).
- **Headless prompt (live template):**
  ```sh
  codex exec --skip-git-repo-check \
    --dangerously-bypass-approvals-and-sandbox \
    -m qwen4-35b-a3b "Reply with exactly: HB-SANDBOX-OK"
  ```
  (Also `--json` for JSONL events; the e2e runner always passes `--json` and
  parses `agent_message` / `command_execution` items; `-c
  model_reasoning_effort=high` overrides config.)
- **Offline commands (verified: `codex mcp list` exit 0; `codex login status`
  exits 1 with `Not logged in`, expected without OpenAI auth):**
  ```sh
  codex --version
  codex mcp list
  codex login status
  ```
- **Config wiring / NaN:** `$HOME/.codex/config.toml`:
  ```toml
  model_provider = "nan"
  model = "qwen4-35b-a3b"
  model_context_window = 262144
  model_reasoning_effort = "high"
  approval_policy = "never"
  sandbox_mode = "danger-full-access"

  [model_providers.nan]
  name = "NaN"
  base_url = "https://api.nan.builders/v1"
  env_key = "NAN_API_KEY"
  wire_api = "responses"
  ```
  Codex ≥0.154 rejects `wire_api = "chat"`. NaN docs list `/v1/responses` as
  supported for chat models (with function-tool/JSON-schema restrictions on
  some models); direct check of `POST /v1/responses` with `qwen4-35b-a3b`
  returned **HTTP 200**, and live `codex exec` smoke returned
  `HB-SANDBOX-OK` (exit 0). Codex prints a harmless
  `Model metadata for qwen4-35b-a3b not found. Defaulting to fallback
  metadata` warning.
- **Limitations:** if `/v1/responses` refuses or mangles `qwen4-35b-a3b`, the
  fallback is a LiteLLM gateway exposing `/v1/responses` (not enabled by
  default). `codex exec` in an empty dir needs `--skip-git-repo-check`.
- **Sources:** https://nan.builders/api/docs/codex.md ,
  https://learn.chatgpt.com/docs/config-file/config-reference ,
  https://nan.builders/api/docs/api.md . Confidence: high (config), live
  result below.

### GitHub Copilot CLI (`copilot`)

- **Install:** `npm install -g @github/copilot@1.0.128` (ARG
  `COPILOT_CLI_VERSION`).
- **Headless prompt (live template):**
  ```sh
  copilot -p "Reply with exactly: HB-SANDBOX-OK" -s \
    --model nan/qwen4-35b-a3b --allow-all-tools --no-auto-update
  ```
  The e2e runner uses `--output-format json` and adds `--excluded-tools` for
  restricted live checks (see table above).
- **Offline commands (all verified, exit 0 without GitHub auth thanks to
  `COPILOT_OFFLINE=true`):**
  ```sh
  copilot --version
  copilot help
  copilot mcp list           # prints built-in computer-use (disabled)
  copilot skill list         # built-in skills
  copilot plugin list
  copilot instruction list --json
  ```
- **Config wiring / NaN:** `$HOME/.copilot/providers.json`:
  provider `nan`, `type: "openai"`, `baseUrl: "https://api.nan.builders/v1"`,
  `wireApi: "completions"`, `apiKeyCommand: "printenv NAN_API_KEY"` (key stays
  out of the file, read from env per request); model `qwen4-35b-a3b` with
  `maxPromptTokens: 262144`-safe limits, `capabilities.supports.toolCalls:
  true`, `streaming: true`, `vision: true`,
  `reasoning_effort: ["low","medium","high","max"]`. `COPILOT_OFFLINE=true`
  disables GitHub auth/telemetry per GitHub docs; no GitHub account needed
  with BYOK. `$HOME/.copilot/settings.json` sets model and effort.
- **Live result (verified):** `copilot -p ... -s --model nan/qwen4-35b-a3b
  --allow-all-tools --no-auto-update` printed only `HB-SANDBOX-OK` (exit 0).
  `providers[].apiKeyCommand: "printenv NAN_API_KEY"` resolved the key on each
  request without writing it to `providers.json`.
- **Limitations:** GitHub docs note BYOK disables GitHub-hosted features
  (`/delegate`, GitHub MCP, code search) — irrelevant here. No GitHub token is
  present in the sandbox; live smoke passed with `HB-SANDBOX-OK`.
  `--reasoning-effort high` can also be passed; `settings.json` sets model +
  effort by default.
- **Sources:** https://nan.builders/api/docs/vscode.md (CLI not covered there;
  BYOK added Apr 2026),
  https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/use-byok-models ,
  https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference ,
  https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference ,
  https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli . Confidence:
  high (verified in container).

### Cline CLI (`cline`)

- **Install:** `npm install -g cline@3.0.77` (ARG `CLINE_VERSION`).
- **Headless prompt (live template):**
  ```sh
  cline --json --auto-approve true --thinking high \
    -P openai-compatible -m qwen4-35b-a3b \
    "Reply with exactly: HB-SANDBOX-OK"
  ```
  (exact provider id verified below; `CLINE_TRUST_WORKSPACE=1` exported for
  non-interactive runs in arbitrary folders.)
- **Offline commands (verified):**
  ```sh
  cline --version
  cline config --json
  cline config mcp --json
  cline skill list
  cline mcp --help
  ```
- **Config wiring / NaN:** provider id is `openai-compatible`. Entrypoint
  renders `$HOME/.cline/data/settings/providers.json` (mode 0600) from a
  non-secret template, substituting the key and a fresh `updatedAt` at
  container start (ephemeral HOME only; key never in the image/repo):
  ```json
  {
    "version": 1,
    "lastUsedProvider": "openai-compatible",
    "modes": {},
    "providers": {
      "openai-compatible": {
        "settings": {
          "provider": "openai-compatible",
          "apiKey": "<rendered from NAN_API_KEY at container start>",
          "model": "qwen4-35b-a3b",
          "baseUrl": "https://api.nan.builders/v1"
        },
        "updatedAt": "<UTC timestamp rendered at container start>",
        "tokenSource": "manual"
      }
    }
  }
  ```
  `--thinking high` sends `reasoning_effort: "high"` (confirmed in request
  body). `CLINE_SESSION_BACKEND_MODE=local` and `CLINE_TRUST_WORKSPACE=1` are
  exported by entrypoint.
- **Live result (verified):** JSONL run completed with
  `finishReason: "completed"`, `model: {id: "qwen4-35b-a3b", provider:
  "openai-compatible"}` and `HB-SANDBOX-OK` in the output.
- **Limitations:** Cline's CLI stores the provider key in plaintext JSON under
  `$HOME/.cline`; only safe because `$HOME` is ephemeral inside the container
  and never bind-mounted. `updatedAt` must be present in `providers.json` for
  Cline 3.0.77 to apply the custom `baseUrl` (a file without it silently fell
  back to `api.openai.com`). Cline's `skill list` in 3.0.77 reads Claude-compat
  `.claude/skills`; project `.cline/skills` appear in `cline config --json`.
  `cline` hub daemon may start; entrypoint sets local backend.
- **Sources:** https://docs.cline.bot/usage/cli-overview ,
  https://docs.cline.bot/cli/cli-reference.md ,
  https://docs.cline.bot/provider-config/openai-compatible , https://nan.builders/api/docs/cline.md . Confidence:
  high (install/flags, verified live).

### Cursor CLI → Grok Build (`grok`)

- **Install:** `curl -fsSL https://x.ai/cli/install.sh | bash -s 1.0.112` with
  `GROK_BIN_DIR=/usr/local/bin` (ARG `GROK_VERSION`). Cursor CLI was renamed
  **Grok Build** on 2026-11-30; the installer now installs `grok` (and an
  `agent` alias), not `cursor-agent`.
- **Headless prompt (live template):**
  ```sh
  grok --no-auto-update -p "Reply with exactly: HB-SANDBOX-OK" \
    -m qwen4 --output-format json --always-approve
  ```
  The e2e runner uses `--output-format stream-json` and `--disallowed-tools`
  for restricted live checks (see table above).
  (`--output-format plain|json|streaming-json`; config default model `qwen4`
  maps to NaN model id `qwen4-35b-a3b`.)
- **Offline commands (verified, exit 0):**
  ```sh
  grok --version
  grok inspect
  grok --help
  ```
  `grok inspect` prints which configs/rules/skills/agents/MCP servers/hooks
  are picked up for the current project (e.g. `Project Instructions`,
  `Skills`, `Agents`, `MCP Servers`, `Config Sources`).
- **Config wiring / NaN:** `$HOME/.grok/config.toml` (or `$GROK_HOME`):
  ```toml
  [models]
  default = "qwen4"
  default_reasoning_effort = "high"

  [model.qwen4]
  model = "qwen4-35b-a3b"
  base_url = "https://api.nan.builders/v1"
  name = "Qwen4 35B A3B (NaN)"
  env_key = "NAN_API_KEY"
  api_backend = "chat_completions"
  context_window = 262144
  supports_reasoning_effort = true
  reasoning_effort = "high"

  [cli]
  auto_update = false
  ```
  Auth via `env_key = "NAN_API_KEY"` (no `XAI_API_KEY`/SpaceXSI login needed
  for custom models; verified live). `GROK_DISABLE_AUTOUPDATER=1` also set.
- **Live result (verified):** `grok --no-auto-update -p ... -m qwen4
  --output-format json --always-approve` returned a `type: "result"`,
  `subtype: "success"`, `result: "HB-SANDBOX-OK"` envelope (exit 0; 27
  reasoning tokens).
- **Limitations:** custom model `api_backend` supports `chat_completions`,
  `responses`, `messages`; we use `chat_completions` because that is NaN's
  primary surface. The default model alias in `config.toml` is `qwen4`
  (`model = "qwen4-35b-a3b"` sent to NaN).
- **Sources:** https://docs.grok.com/build/cli/headless-scripting ,
  https://docs.grok.com/build/settings/reference ,
  https://docs.grok.com/build/settings ,
  https://docs.x.ai/build/overview.md ,
  https://github.com/xai-org/grok-build . Confidence: high (docs), live result
  below.

### Aider (`aider`)

- **Install:** `uv tool install --python 3.12 aider-chat==0.86.2` with
  `UV_TOOL_BIN_DIR=/usr/local/bin` (ARG `AIDER_VERSION`; uv bootstrapped from
  PyPI/pip in a dedicated venv). Binary: `/usr/local/bin/aider`.
- **Headless prompt (live template, verified):**
  ```sh
  aider --yes-always --no-auto-commits --no-check-update --no-git \
    --no-show-model-warnings --model openai/qwen4-35b-a3b \
    --message "Reply with exactly: HB-SANDBOX-OK"
  ```
  (`--no-git` lets it run in a non-git directory; without it Aider creates a
  git repo and `.gitignore`. `--message` sends one message and exits.)
- **Offline commands (verified, exit 0 without key/network):**
  ```sh
  aider --version
  aider --show-prompts
  aider --show-repo-map      # in a git repo with files (empty dir prints 0 files)
  aider --help
  ```
  `--show-prompts` prints the rendered prompts and exits without a model call.
  Without `--no-git`, Aider auto-initialises a git repo and `.gitignore` in an
  empty directory (`--show-prompts` did this in our empty-dir test); pass
  `--no-git` if that is undesirable.
- **Config wiring / NaN:** `$HOME/.aider.conf.yml`:
  ```yaml
  openai-api-base: https://api.nan.builders/v1
  model: openai/qwen4-35b-a3b
  weak-model: openai/qwen4-35b-a3b
  yes-always: true
  check-update: false
  analytics-disable: true
  ```
  Env: `OPENAI_API_KEY=$NAN_API_KEY`, `OPENAI_API_BASE`/`OPENAI_API_BASE`
  `https://api.nan.builders/v1`. `openai/` prefix is required per NaN docs.
  `$HOME/.aider.model.settings.yml` optionally sets
  `extra_params: {reasoning_effort: high}` for `openai/qwen4-35b-a3b`.
- **Limitations:** Aider uses `litellm` internally; unknown model id may emit
  a "not recognized" warning, use `--no-show-model-warnings` if noisy. Model
  metadata/context window may need `--context-window`/`--map-tokens`.
- **Sources:** https://nan.builders/api/docs/other-tools.md ,
  https://aider.chat/docs/config/options.html ,
  https://aider.chat/docs/install.html (via GitHub mirror), PyPI
  `aider-chat` 0.86.2. Confidence: high (install/flags), live result below.

### Gemini CLI (`gemini`) — offline only

- **Install:** `npm install -g @google/gemini-cli@0.74.1` (ARG
  `GEMINI_CLI_VERSION`).
- **Live:** **not supported against NaN.** Gemini CLI speaks the Gemini API
  (`generateContent`); the official request for OpenAI-compatible endpoints
  (google-gemini/gemini-cli#23385) was closed as not planned on 2026-05-09.
  `GOOGLE_GEMINI_BASE_URL` expects a Gemini-API-compatible endpoint, not NaN's
  OpenAI API. Auth requires Google login or `GEMINI_API_KEY`.
- **Offline commands (verified, exit 0, no Google auth):**
  ```sh
  gemini --version
  gemini mcp list
  gemini extensions list
  gemini skills list     # prints "Skipping project agents due to untrusted folder", rc 0
  gemini --help
  ```
- **Config:** `$HOME/.gemini/settings.json` rendered with
  `usageStatisticsEnabled: false`, telemetry disabled, auto-update checks
  disabled; no NaN credentials written.
- **Sources:** https://github.com/google-gemini/gemini-cli/issues/23385 ,
  https://nan.builders/api/docs/agent-setup.md (Gemini not listed),
  https://github.com/google-gemini/gemini-cli . Confidence: high (no BYO
  OpenAI endpoint), offline commands verified below.

### Kiro CLI (`kiro-cli`) — offline only

- **Install:** `curl -fsSL https://cli.kiro.dev/install -o /tmp/kiro-install.sh`
  then `Q_INSTALL_GLOBAL=1 bash /tmp/kiro-install.sh --version 3.12.0 --force --no-modify-path`
  (ARG `KIRO_CLI_VERSION`). Binary: `/usr/local/bin/kiro-cli`.
- **Live:** **not supported against NaN.** Kiro CLI talks only to Kiro's
  managed Bedrock-backed service; authentication is a Kiro account login (or
  `KIRO_API_KEY`, Pro+ plans). No base-URL / custom OpenAI-compatible endpoint
  setting exists in the CLI (BYOK issue open upstream; `~/.kiro/settings.json`
  model providers only exist for Kiro IDE/other surfaces, not CLI 3.x).
- **Offline commands — IMPORTANT VERIFIED LIMITATION:** `kiro-cli@3.12.0`
  refuses all config/agent/MCP introspection without a logged-in Kiro account:
  ```sh
  kiro-cli mcp list        # error: You are not logged in, please log in with kiro-cli login (rc 1)
  kiro-cli agent list      # same error (rc 1)
  kiro-cli agent validate --path <file>  # same error (rc 1)
  kiro-cli chat --list-models            # Not logged in... (rc 0, no output)
  ```
  With `KIRO_API_KEY=dummy`, `kiro-cli mcp list` exits 0 but prints
  `Failed to retrieve MCP settings; MCP functionality disabled.` (no servers
  listed). Only these work offline without auth:
  ```sh
  kiro-cli --version
  kiro-cli mcp --help
  kiro-cli settings list --all
  kiro-cli diagnostic --format json-pretty
  ```
  Kiro project artifact loading (`agent list`, `mcp list`) therefore cannot
  be verified offline without Kiro credentials; test runner should treat
  those checks as auth-gated / unsupported rather than tool failures.
- **Config:** `$HOME/.kiro/settings/mcp.json` / `~/.kiro/agents` are read from
  project `.kiro/` as usual; no NaN config needed.
- **Sources:** https://kiro.dev/docs/cli/headless/ ,
  https://kiro.dev/docs/reference/cli-commands ,
  https://nan.builders/api/docs/agent-setup.md (Kiro not listed; docs list
  only OpenAI-compatible tools). Confidence: medium-high (no custom endpoint in
  CLI docs; issue search corroborates), offline commands verified below.

### Devin CLI (`devin`) — offline only

- **Install:** pinned setup script
  `https://static.devin.ai/cli/3000.17.20/setup.sh` (pinned from manifest
  version `3000.17.20`, ARG `DEVIN_VERSION`); installer places versioned
  bundle under `/opt/devin` and symlinks `/usr/local/bin/devin`.
- **Live:** **not supported against NaN.** Standard Devin CLI authenticates
  with a Devin account (`devin auth login` / `WINDSURF_API_KEY` for ACP) and
  lists models from the Devin service (`devin models list`). A custom
  OpenAI-compatible models file (`$DEVIN_MODELS_FILE` /
  `/etc/devin/models.json`) exists only in the separate **federal air-gapped
  build** (`manifest-federal.json`), not the standard public CLI.
- **Offline commands (verified):**
  ```sh
  devin --version
  devin mcp list          # rc 0, lists project/user MCP servers
  devin skills list       # rc 0, lists built-in + project skills
  devin rules list        # rc 0, lists rules
  devin doctor --json     # rc 0
  ```
  `devin plugins list` and `devin models list` require a Devin login (rc 1);
  they are auth-gated, not usable offline.
- **Config:** reads `.devin/`, `.agents/`, `.windsurf/` project conventions per
  harness-bridge research; no NaN wiring possible in standard build.
- **Sources:** https://docs.devin.ai/cli/reference/commands ,
  https://docs.devin.ai/cli/models ,
  https://docs.devin.ai/federal/air-gapped/models-file ,
  https://cli.devin.ai/install.sh manifest. Confidence: high (no standard
  BYOK endpoint), offline commands verified below.

### Skipped

- **Zed** — editor GUI only, no headless CLI usable for artifact-loading
  verification in a container.
- **Roo Code** — archived VS Code extension, no Linux CLI.

## Offline command quick reference (copy for the test runner)

```sh
# Container build/run wrapper: sh sandbox/sandbox.sh run -- <cmd>
harness-bridge --version            # 0.1.1

# Versions
claude --version; opencode --version; codex --version; gemini --version
copilot --version; kiro-cli --version; cline --version; grok --version
aider --version; devin --version

# Introspection (all verified exit 0 in an empty project unless noted)
claude mcp list
claude agents --json
opencode models nan; opencode agent list; opencode mcp list
codex mcp list                  # codex login status exits 1 "Not logged in" (expected)
gemini mcp list; gemini extensions list; gemini skills list
copilot mcp list; copilot skill list; copilot plugin list; copilot instruction list --json
cline config mcp --json; cline skill list
grok inspect
aider --show-prompts; aider --show-repo-map
devin mcp list; devin skills list; devin rules list; devin doctor --json
# Kiro CLI 3.12 unauthenticated (mcp/agent list need Kiro login):
kiro-cli --version; kiro-cli mcp --help; kiro-cli settings list --all; kiro-cli diagnostic --format json-pretty
```

## Verification status

Verified 2026-12-17/18 against `hb-sandbox:latest` (image size 7.68 GB;
`harness-bridge --version` = `0.1.1` inside the container). Build uses pinned
ARGs; no installer failures in the final build (`/opt/hb-sandbox/install-failures.txt`
is empty).

### Versions installed

| Binary | Version string |
|---|---|
| `claude` | `2.1.352 (Claude Code)` |
| `opencode` | `1.19.6` (wrapper over `/usr/local/bin/opencode.real`) |
| `codex` | `codex-cli 0.178.0` |
| `gemini` | `0.74.1` |
| `copilot` | `GitHub Copilot CLI 1.0.128.` |
| `kiro-cli` | `kiro-cli 3.12.0` |
| `cline` | `3.0.77` |
| `grok` | `grok 1.0.112 (87734434fd21)` (aliases `agent`, `gork`) |
| `aider` | `aider 0.86.2` |
| `devin` | `devin 3000.17.20 (5f23852263c1)` |
| `harness-bridge` | `0.1.1` |
| LiteLLM proxy | `1.114.0` + `a2a-sdk 1.4.1` in `/opt/litellm` (local streaming patch applied, see below) |

### Live smoke results (`qwen4-35b-a3b`, reasoning effort high, prompt
"Reply with exactly: HB-SANDBOX-OK")

| Tool | Route | Result |
|---|---|---|
| Claude Code | local LiteLLM gateway `127.0.0.1:4000` (`/v1/messages` → NaN `/v1/chat/completions`) | **PASS** — text, `-p` and `--output-format json` both returned `HB-SANDBOX-OK` (json `result` field = `HB-SANDBOX-OK`, `is_error:false`). Direct `POST /v1/messages` with `qwen4-35b-a3b` = **HTTP 400** (verified by entrypoint probe + `doctor`), as NaN docs state; gateway fallback is automatic. A local LiteLLM streaming patch (see below) avoids intermittent loss of the first answer characters. |
| OpenCode | native provider `nan/qwen4-35b-a3b` (`chat/completions`) | **PASS** — `opencode run -m nan/qwen4-35b-a3b` (with or without legacy `--standalone` via wrapper) returned `HB-SANDBOX-OK`. |
| OpenAI Codex CLI | provider `nan`, `wire_api = "responses"` | **PASS** — `codex exec --skip-git-repo-check --dangerously-bypass-approvals-and-sandbox -m qwen4-35b-a3b` returned `HB-SANDBOX-OK`; direct `POST /v1/responses` = HTTP 200. |
| GitHub Copilot CLI | BYOK `providers.json` (`apiKeyCommand`) + `COPILOT_OFFLINE=true` | **PASS** — `copilot -p ... -s --model nan/qwen4-35b-a3b --allow-all-tools --no-auto-update` printed `HB-SANDBOX-OK`. |
| Cline CLI | `openai-compatible` provider, rendered `providers.json` | **PASS** — `cline --json --auto-approve true --thinking high -P openai-compatible -m qwen4-35b-a3b` completed with `run_result` containing `HB-SANDBOX-OK`. |
| Grok Build | `[model.qwen4]` `chat_completions` at NaN | **PASS** — `grok --no-auto-update -p ... -m qwen4 --output-format json --always-approve` returned `result: "HB-SANDBOX-OK"`, `is_error:false`. |
| Aider | `openai/qwen4-35b-a3b` via env + `~/.aider.conf.yml` | **PASS** — `aider --yes-always --no-auto-commits --no-check-update --no-git --no-show-model-warnings --model openai/qwen4-35b-a3b --message ...` replied `HB-SANDBOX-OK`. |
| Gemini CLI | — | offline only (no NaN-compatible endpoint/auth) |
| Kiro CLI | — | offline only (no custom endpoint; also requires Kiro auth for mcp/agent introspection) |
| Devin CLI | — | offline only (no custom endpoint in standard build) |

### Offline findings / caveats for the test runner

- `claude mcp list`, `claude agents --json`, `claude doctor`: rc 0.
- `opencode models nan` lists `nan/qwen4-35b-a3b` from the rendered V1 config;
  `opencode agent list` / `opencode mcp list`: rc 0. Use V1 `provider` config;
  V2 `providers` is rejected/ignored by 1.19.6.
- `codex mcp list`: rc 0; `codex login status` rc 1 (`Not logged in`, expected).
- `gemini mcp list`, `gemini extensions list`, `gemini skills list`: rc 0.
- `copilot mcp list`, `copilot skill list`, `copilot plugin list`,
  `copilot instruction list --json`: rc 0 with `COPILOT_OFFLINE=true` and no
  GitHub login.
- `cline config mcp --json`, `cline skill list`: rc 0. In 3.0.77 `cline skill
  list` reports Claude-compat `.claude/skills`; `.cline/skills` is visible in
  `cline config --json` (observed by test-runner probe). Live requests require
  `updatedAt` in `providers.json`; entrypoint sets it.
- `grok inspect` lists project instructions/rules/skills/agents/MCP/hooks: rc 0.
- `aider --show-prompts`, `aider --show-repo-map`: rc 0; without `--no-git`
  Aider initialises a git repo in an empty directory.
- `devin mcp list`, `devin skills list`, `devin rules list`,
  `devin doctor --json`: rc 0; `devin plugins list` / `devin models list`
  require login (rc 1).
- **Kiro CLI 3.12 requires login** for `mcp list`, `agent list` and
  `agent validate` (`error: You are not logged in, please log in with
  kiro-cli login`, rc 1). With a dummy `KIRO_API_KEY`, `mcp list` exits 0 with
  `Failed to retrieve MCP settings; MCP functionality disabled.` and lists
  nothing. Only `--version`, `mcp --help`, `settings list --all`,
  `diagnostic` work unauthenticated. Offline artifact-loading checks for Kiro
  cannot pass without a Kiro account; the test-runner developer should mark
  them auth-gated/unsupported (see `sandbox/tests/harnesses.json`).
- **LiteLLM streaming truncation (diagnosed and patched in image):** Two
  issues combined to occasionally truncate leading characters of Claude Code
  replies (`ANDBOX-OK` / `-SANDBOX-OK` instead of `HB-SANDBOX-OK`):
  1. LiteLLM 1.114.0 routes `/v1/messages` for `openai/*` models through the
     Responses API (`/v1/responses`) by default. NaN's streaming
     `/v1/responses` intermittently drops the first text chunk after the
     reasoning item (same issue seen with Codex direct). Fix: the gateway
     starts LiteLLM with
     `LITELLM_USE_CHAT_COMPLETIONS_URL_FOR_ANTHROPIC_MESSAGES=True`
     (`configs/claude-gateway.sh`, also exported by entrypoint), so
     `/v1/messages` bridges through `/v1/chat/completions` instead.
  2. On the chat-completions path, NaN sometimes coalesces the last
     `reasoning_content` token and the first `content` token into one SSE
     chunk (e.g. `{"reasoning_content":".","content":"HB-S"}`). LiteLLM's
     Anthropic adapter picked `thinking_delta` over `text_delta` and dropped
     the text (upstream issues BerriAI/litellm#30014 / #30765). Fix: the
     Dockerfile patches
     `litellm/llms/anthropic/messages/adapters/transformation.py` so the text
     delta wins when both fields are present in one chunk (one reasoning
     character is dropped from the thinking trace instead of answer text).
  With both changes, 10/10 raw `/v1/messages` streams and 6/6 Claude Code runs
  returned the full `HB-SANDBOX-OK`. Both fixes are image-local; re-check on
  LiteLLM upgrades.
- **Codex CLI / direct `/v1/responses` occasional prefix loss:** NaN's
  streaming `/v1/responses` endpoint itself can drop the first text chunk
  after its reasoning output (observed `ANDBOX-OK` in a direct streaming test
  and once in Codex, ~1/6–1/10); Codex therefore still has a small flake rate
  even with retries. Non-streaming `/v1/responses` returned full text 5/5.
- **Claude Code via gateway:** the gateway runs on `127.0.0.1:4000` and is
  started lazily by `/usr/local/bin/claude` (`hb-claude-gateway start`,
  `~/.cache/hb-sandbox/litellm.log`). Cold start is ~5–10 s; subsequent calls
  are fast. If direct `/v1/messages` ever serves `qwen4-35b-a3b` (HTTP 200),
  entrypoint switches to direct mode automatically.
- **OpenCode 1.19.6** was built against V1 config/CLI; V2 docs are ahead of
  the npm stable release. `opencode` wrapper drops `--standalone` so templates
  from both doc generations work.
- **Cline CLI** stores the provider key in plaintext in ephemeral
  `$HOME/.cline/data/settings/providers.json` (mode 0600); `updatedAt` must be
  present. `cline skill list` only lists `.claude/skills` (Claude compat).
- **Image size** is ~7.68 GB (Kiro CLI bundle ~1.8 GB, LiteLLM Python venv,
  native harness binaries).
