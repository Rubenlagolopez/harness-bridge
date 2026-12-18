# harness-bridge verification sandbox (`hb-sandbox`)

A disposable Docker sandbox containing the **real harness CLIs** (Claude Code,
OpenCode, Codex CLI, Gemini CLI, GitHub Copilot CLI, Cline CLI, Kiro CLI,
Grok Build / formerly Cursor CLI, Aider, Devin CLI) plus the compiled
`harness-bridge` Linux binary. It exists to verify that artifacts produced by
`harness-bridge` are actually loaded and interpreted by each real tool, and to
run live model smoke tests against the NaN cluster using `qwen4-35b-a3b`
(reasoning effort `high`).

The per-tool contract for test authors (binaries, offline introspection
commands, live prompt templates, config paths, limitations, sources) is in
[`TOOLS.md`](./TOOLS.md).

## Prerequisites

- Docker Engine with `buildx` (Linux x86_64 host; works without Node/Bun on
  the host).
- A NaN API key, **only needed for live checks**, stored outside the repo at:

  ```
  ~/.config/harness-sandbox/nan.env
  ```

  Mode `600`, single line: `NAN_API_KEY=sk-...`. Override the path with
  `HB_NAN_ENV_FILE=/path/to/nan.env` if needed. The file is optional; without
  it the sandbox still builds and every offline command works.
- Override the image tag with `HB_SANDBOX_IMAGE` (default `hb-sandbox:latest`).

## Commands

Run from the repo root:

```sh
sh sandbox/sandbox.sh build       # build dist/bin binary if missing, then hb-sandbox:latest
sh sandbox/sandbox.sh versions    # print every installed tool version + harness-bridge --version
sh sandbox/sandbox.sh shell       # interactive bash, repo mounted READ-ONLY at /workspace
sh sandbox/sandbox.sh run -- <cmd> [...]   # one command (repo mounted READ-ONLY at /workspace)
sh sandbox/sandbox.sh doctor      # host key-file presence, image, live NaN status/model id
sh sandbox/sandbox.sh test [args] # host launcher: RO repo, writable report mount, isolated live children
```

Examples:

```sh
sh sandbox/sandbox.sh run -- harness-bridge --version
sh sandbox/sandbox.sh run -- bash -lc 'claude mcp list'
sh sandbox/sandbox.sh run -- bash -lc 'claude -p "Reply with exactly: HB-SANDBOX-OK" --model qwen4-35b-a3b --output-format json --dangerously-skip-permissions'
```

`build` runs `sh scripts/docker.sh bins` first if
`dist/bin/harness-bridge-linux-x64` is missing, then builds with a narrow
context (`sandbox/`) and a named build context for the binary:

```sh
docker buildx build --load -f sandbox/Dockerfile \
  --build-context bins=dist/bin -t hb-sandbox:latest sandbox
```

`doctor` checks the key file **presence only** on the host (never reads it),
verifies the image exists, and inside the container performs:
`GET https://api.nan.builders/v1/models` (prints only HTTP status and whether
`qwen4-35b-a3b` is listed) and a probe of
`POST https://api.nan.builders/v1/messages` with `qwen4-35b-a3b` (prints only
HTTP status) to confirm the Claude Code wiring path. It never prints the key.

## Layout

| Path | Purpose |
|---|---|
| `sandbox/Dockerfile` | image definition (base `node:24-bookworm`, pinned ARGs) |
| `sandbox/configs/` | per-tool config templates rendered into ephemeral `$HOME` at container start |
| `sandbox/entrypoint.sh` | loads key from env or `/run/secrets/nan.env`, renders configs, exports env, probes Claude route, execs command |
| `sandbox/sandbox.sh` | host-side POSIX wrapper (`build`, `shell`, `versions`, `run`, `doctor`, `test`) |
| `sandbox/TOOLS.md` | test-runner contract: binaries, offline commands, live templates, config wiring, sources |
| `sandbox/.dockerignore` | excludes tests/fixtures/reports/logs from the build context |
| `sandbox/tests/`, `sandbox/fixtures/`, `sandbox/run-tests.sh`, `sandbox/reports/` | owned by the test-runner developer; not part of the image |

## Security notes

- **Secret handling:** the key lives in `nan.env` on the host and is never
  copied into the image, baked into a config template, or written to the repo.
  `sandbox.sh` passes it with Docker `--env-file` and mounts it read-only at
  `/run/secrets/nan.env` only when `[ -f "$KEY_FILE" ]`. `entrypoint.sh`
  exports it in-process and renders tool configs at container start into the
  container's **ephemeral** `$HOME` (never a bind mount). Configs that support
  env references use them instead (`{env:NAN_API_KEY}` in OpenCode,
  `env_key` in Codex/Grok, `apiKeyCommand: "printenv NAN_API_KEY"` in Copilot,
  env vars in Aider, `os.environ/NAN_API_KEY` in LiteLLM). Cline's
  `providers.json` and Claude's gateway/local auth are the only places a key
  (or local gateway token) is materialized, and only inside the throwaway
  container filesystem, mode `0600`.
- **Container isolation:** every interactive/command container (`shell`, `run`,
  `doctor`) is `--rm`, `--init`, runs as a non-root user (host UID/GID when
  non-root, otherwise the image's `sandbox` user uid 1001), has **no**
  `--privileged`, **no** Docker socket, and mounts the repo **READ-ONLY** at
  `/workspace` (plus the read-only key mount when present). No persistent
  volumes. Write attempts to `/workspace` fail (`EROFS`); the runner's safety
  check verifies this on every `test` run.
- **Test-runner isolation (`sandbox.sh test`):** the host launcher mounts the
  repo read-only at `/workspace`, a dedicated writable report directory at
  `/reports` (`sandbox/reports/<UTC timestamp>` on the host), and a fresh
  container-local work directory at `/work`. The orchestrator container has
  the Docker CLI + socket only to launch a **fresh child container per live
  check attempt and per negative control**; child containers contain only that
  check's converted project at `/project` (plus the read-only `mcp-stub` for
  live checks), an ephemeral rendered `$HOME`, and no `/workspace`, source
  fixture, other targets' trees, reports, or Docker socket. The runner copies
  the binary, fixtures and MCP stub into `/work` first; nothing is written into
  the repo. See `tests/README.md`.
- **Orchestrator Docker socket mount (`sandbox.sh test` only):** `run-tests.sh`
  bind-mounts the host Docker CLI and `/var/run/docker.sock` into the
  orchestrator container **only** so `runner.mjs` can start and stop the fresh
  child container for each live check attempt and negative control. **What
  runs there:** only the Node test runner, converter/static/offline
  introspection commands and the safety probe — **no model/agent ever runs in
  the orchestrator**. All live model invocations execute in the isolated child
  containers, which do **not** receive the Docker CLI or socket. **Risk:** the
  Docker socket is root-equivalent access to the host Docker daemon; whoever
  controls the orchestrator process (or a malicious edit to the runner scripts
  / a compromised CLI during offline introspection) can control Docker on the
  host, the same trust level as the host `docker` user. Mitigations: the repo
  is read-only, only `/reports` and the per-run `/work` temp dir are writable,
  the key is a read-only secret mount, no untrusted model output is executed in
  the orchestrator, and the interactive `shell` / `run` / `doctor` containers
  never receive the socket. Run only the repo's reviewed sandbox runner with
  the socket, and treat changes to `sandbox/tests/**` or `sandbox/*.sh` as
  security-sensitive.
- **Key in argv:** never passed on the command line. The doctor/entrypoint
  probes feed curl headers through stdin (`curl -K -`) rather than argv.
- **Logs/reports:** output of live prompts may contain model text; scrub any
  `sk-` strings before saving logs outside the container.
- **Non-root user:** uid/gid 1001 matches the typical host `docker` user, so
  files in the writable report/work mounts stay owned by that user; if launched
  with a different UID, `entrypoint.sh` falls back to an ephemeral
  `/tmp/hb-home-<uid>`.

## Tool coverage

Status legend: **live** = can be pointed at NaN's OpenAI-compatible endpoint
and run a live prompt with `qwen4-35b-a3b`; **offline** = installed and
introspectable but cannot talk to NaN (auth/protocol); **skipped** = not
installed.

| Harness | Binary | Coverage | Notes |
|---|---|---|---|
| Claude Code | `claude` | **live via local LiteLLM gateway** | NaN `/v1/messages` with `qwen4-35b-a3b` returns 400 (Claude models only); gateway auto-starts on first `claude` use and bridges via chat completions (avoids NaN `/v1/responses` streaming prefix drop); entrypoint re-probes direct path at start |
| OpenCode | `opencode` | **live** | 1.19.6 loads V1 `provider` config (`nan/qwen4-35b-a3b`); wrapper tolerates V2 `--standalone` |
| OpenAI Codex CLI | `codex` | **live** | `wire_api = "responses"` provider `nan`; `/v1/responses` answered 200 for `qwen4-35b-a3b` |
| GitHub Copilot CLI | `copilot` | **live via BYOK** | `providers.json` (`apiKeyCommand`) + `COPILOT_OFFLINE=true`, no GitHub auth |
| Cline CLI | `cline` | **live** | OpenAI-compatible provider; key rendered at container start into ephemeral `$HOME/.cline` (`updatedAt` required) |
| Grok Build (Cursor CLI) | `grok` | **live** | custom `[model.qwen4]` → NaN `chat_completions`; `grok inspect` for offline introspection |
| Aider | `aider` | **live** | `openai/qwen4-35b-a3b` via env + `~/.aider.conf.yml` |
| Gemini CLI | `gemini` | **offline only** | speaks Gemini API; no OpenAI-compatible endpoint support; needs Google auth |
| Kiro CLI | `kiro-cli` | **offline only (auth-gated)** | 3.12 requires Kiro login even for `mcp list`/`agent list`; only version/settings/diagnostic work unauthenticated |
| Devin CLI | `devin` | **offline only** | standard build needs Devin auth; `mcp/skills/rules/doctor` work unauthenticated; custom endpoint only in federal air-gapped build |
| Zed | — | skipped | editor-only, no headless CLI |
| Roo Code | — | skipped | archived VS Code extension |

See [`TOOLS.md`](./TOOLS.md) for exact commands, config wiring, and sources.

## Verification results

See the end of [`TOOLS.md`](./TOOLS.md) for pinned versions, install failures,
offline command results, the live matrix produced by the last build, and the
per-tool live isolation / transcript-parsing / tool-restriction contract
(T-1/T-3).
Summary of the verified build (`hb-sandbox:latest`, ~7.68 GB):
the image bakes the binary present at build time (`0.1.1` in that build), while `sandbox.sh test` always copies the current `dist/bin` binary into the run (v0.2.0 in the latest report); no installer failures; live smoke
(`Reply with exactly: HB-SANDBOX-OK` with `qwen4-35b-a3b`, reasoning effort
high) passed for Claude Code (via gateway), OpenCode, Codex CLI, Copilot CLI,
Cline CLI, Grok Build, and Aider. Gemini CLI, Kiro CLI and Devin CLI are
offline-only; Kiro CLI 3.12 additionally requires login for MCP/agent
introspection.
