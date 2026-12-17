# Sandbox end-to-end tests

These files verify that artifacts produced by `harness-bridge` are actually
loaded by the real harness CLIs installed in `hb-sandbox:latest`.

## Layout

| Path | Purpose |
|---|---|
| `../fixtures/source-claude-code/` | Canonical Claude Code source project with deterministic `HB-*` sentinels |
| `../fixtures/mcp-stub/server.mjs` | Dependency-free MCP stdio stub exposing `hb_sentinel` (returns `HB-MCP-3f7a1c52`) |
| `../fixtures/sentinels.json` | Single source of truth for sentinel tokens and artifact kind/item mapping |
| `harnesses.json` | Per-tool test contract (target adapter id, binary, offline introspection commands, live argv/prompts, known tool limitations) derived from `../TOOLS.md` |
| `runner.mjs` | Orchestrates conversions, static/offline/live checks, reverse round-trips, expectations, scrubbing and reports |
| `mcp-stub.test.sh` | Scripted JSON-RPC test of the MCP stub (initialize/tools/list/tools/call/errors) |
| `convert-matrix.test.mjs` | Host-runnable converter check: claude-code fixture -> all 14 adapters -> back to claude-code, `--json`/`--report` validation |
| `contract.test.mjs` | Host-runnable static consistency test for fixtures + `harnesses.json` |

## Running

Inside `hb-sandbox:latest` (or from the host via the wrapper):

```sh
sh sandbox/sandbox.sh test                       # full offline + live + reverse suite
sh sandbox/sandbox.sh test --offline-only        # no model calls
sh sandbox/sandbox.sh test --tool codex,opencode # filter tools
sh sandbox/sandbox.sh test --live-only --no-reverse --attempts 1
sh sandbox/sandbox.sh test --report-dir sandbox/reports/custom # custom report dir (keep it under /workspace to see it on the host)
```

`runner.mjs` options: `--tool <ids>`, `--offline-only`, `--live-only`,
`--keep`, `--report-dir <dir>`, `--timeout <sec>`, `--attempts <n>`,
`--no-reverse`.

Live checks require `NAN_API_KEY` in the environment (the container entrypoint
loads it from `--env-file` / `/run/secrets/nan.env`); if it is unset every live
check is recorded as `skipped-no-key` and no key value is ever written to
reports or logs (outputs are additionally scrubbed for `sk-...` strings and
known secret env values).

## Check model

For each tool the runner:

1. converts `fixtures/source-claude-code` with
   `harness-bridge convert --from claude-code --to <id> --json --report` into a
   fresh temp project;
2. runs **static** sentinel checks over the converted tree (no tool needed);
3. runs the tool's **offline** introspection commands from `harnesses.json`;
4. runs **live** non-interactive prompts with `qwen4-35b-a3b` (reasoning high)
   for instructions, rules (always + glob after reading `src/app.py`), skill
   (+ supporting file), command with argument, custom agent, MCP tool call
   (must also be logged by the MCP stub), and PreToolUse hook log creation;
5. converts the pristine forward output back to `claude-code` and repeats a
   mini-suite (static all kinds + offline + live instructions/rules/skills/
   commands/MCP) verified with Claude Code.

Every check maps to an artifact kind and item. A failing check is
`expected-unsupported` when the converter's own `convert --json` diagnostics
(for the forward target or the reverse-to-claude conversion) reported that
item as dropped, approximated or lossy (field-only diagnostics such as
`frontmatter.description` dropped do not count). Otherwise it is a `fail`.
Tool-level limitations (offline-only tools without NaN wiring, Kiro CLI
requiring login for introspection) are also reported as
`expected-unsupported` with an explicit note, not as converter failures.

Some CLIs need project trust before they read project-local artifacts; the
runner trusts only the fresh temp project inside the container's ephemeral
`$HOME` (Codex `[projects."<dir>"] trust_level = "trusted"`, Copilot
`trustedFolders`) or passes the CLI's per-invocation trust flag (Grok
`--trust`). Those steps are listed in each report under "Runner trust setup".

## Host-runnable unit checks

```sh
node sandbox/tests/contract.test.mjs
bash sandbox/tests/mcp-stub.test.sh
HB_CLI_BIN=./dist/bin/harness-bridge-linux-x64 node sandbox/tests/convert-matrix.test.mjs
```
