# Sandbox end-to-end tests

These files verify that artifacts produced by `harness-bridge` are actually
loaded by the real harness CLIs installed in `hb-sandbox:latest`.

## Layout

| Path | Purpose |
|---|---|
| `../fixtures/source-claude-code/` | Canonical Claude Code source project with deterministic `HB-*` sentinels |
| `../fixtures/mcp-stub/server.mjs` | Dependency-free MCP stdio stub exposing `hb_sentinel` (returns `HB-MCP-3f7a1c52`) |
| `../fixtures/sentinels.json` | Single source of truth for sentinel tokens and artifact kind/item mapping |
| `harnesses.json` | Per-tool test contract (target adapter id, binary, offline introspection commands, live argv/prompts/output flags, per-check tool restrictions/env, extra convert args, known tool limitations) derived from `../TOOLS.md` |
| `runner.mjs` | Orchestrates conversion, static/offline/live checks, controls, isolation, transcript parsing, reverse round-trips, expectations, scrubbing and reports |
| `mcp-stub.test.sh` | Scripted JSON-RPC test of the MCP stub (initialize/tools/list/tools/call/errors) |
| `convert-matrix.test.mjs` | Host-runnable converter check: claude-code fixture -> all 14 adapters -> back to claude-code, `--json`/`--report` validation |
| `contract.test.mjs` | Host-runnable static consistency test for fixtures + `harnesses.json` + safety mount invariants |

## Running

From the host via the wrapper (recommended):

```sh
sh sandbox/sandbox.sh test                       # full offline + live + controls + reverse suite
sh sandbox/sandbox.sh test --offline-only        # no model calls / no controls
sh sandbox/sandbox.sh test --tool codex,opencode # filter tools
sh sandbox/sandbox.sh test --live-only --no-reverse --attempts 1
sh sandbox/sandbox.sh test --report-dir sandbox/reports/custom
sh sandbox/sandbox.sh test --opencode-config v2  # override opencode converter dialect (default v1)
```

`runner.mjs` options: `--tool <ids>`, `--offline-only`, `--live-only`,
`--keep`, `--report-dir <dir>`, `--timeout <sec>`, `--attempts <n>`,
`--no-reverse`, `--opencode-config <v1|v2>`.

The host launcher (`../run-tests.sh`) mounts the repo **read-only** at
`/workspace` and a dedicated writable host directory at `/reports`
(default `sandbox/reports/<UTC timestamp>/`; a host `--report-dir` is created
and mounted there too). The orchestrator container has the Docker CLI + socket
only to launch fresh isolated child containers for live checks; no agent runs
in the orchestrator. The current `dist/bin/harness-bridge-linux-x64` is used
when present (copied into container-local temp); otherwise the image binary is
used.

Live checks require `NAN_API_KEY` in the environment (the container entrypoint
loads it from `--env-file` / `/run/secrets/nan.env`); if it is unset every live
check is recorded as `skipped-no-key` and no key value is ever written to
reports or logs (outputs are additionally scrubbed for `sk-...` strings and
known secret env values).

## Check model

For each tool the runner:

1. converts `fixtures/source-claude-code` with
   `harness-bridge convert --from claude-code --to <id> --json --report` into a
   fresh temp project (fixtures/binary/stub copied into container-local temp;
   per-tool `extraConvertArgs` such as `--opencode-config v1` are applied only
   if the binary's `convert --help` lists the flag, otherwise omitted and
   noted);
2. runs **static** sentinel checks over the converted tree (no tool needed);
3. runs the tool's **offline** introspection commands from `harnesses.json`;
4. runs **negative control** checks (same live prompts in an EMPTY project)
   and **live** non-interactive prompts with `qwen4-35b-a3b` (reasoning high)
   for instructions, rules (always + glob after reading `src/app.py`), skill
   (+ supporting file), command with argument, custom agent, MCP tool call
   (must be logged by the MCP stub with `HB_MCP_LAUNCH_TOKEN=present` from the
   `.mcp.json` env), and PreToolUse hook log creation;
5. converts the pristine forward output back to `claude-code` and repeats a
   mini-suite (static all kinds + offline + live instructions/rules/skills/
   commands/MCP) verified with Claude Code.

### Isolation (T-1/T-3)

Every live attempt and every negative control runs in a **fresh child
container** launched from the orchestrator (no Docker socket, no repo):

- only that check's copy of the converted project is mounted at `/project`
  (writable, so hooks/Aider histories work), plus the read-only MCP stub at
  `/opt/hb-fixtures` for live checks (never for controls);
- no `/workspace`, no source fixture, no other targets' project trees, no
  reports, no persistent volumes; ephemeral rendered `$HOME`;
- the project is trusted inside the container via entrypoint
  `HB_TRUST_PROJECT=/project` (Claude/Codex/Copilot; Grok `--trust`; Cline env).

The runner also verifies on every run:
`safety.workspace-readonly` (a write to `/workspace` fails inside the
orchestrator) and `safety.child-isolation` (a fresh child cannot write
`/workspace`, cannot see `/workspace/sandbox|dist|.git`, can write `/project`,
and has no MCP stub). A safety failure fails the run. The repo is mounted
read-only in `sandbox.sh shell/run/doctor` too.

### Transcript parsing and tool restrictions (T-1)

The runner extracts the **final answer text** from each tool's JSON/JSONL
output (never from tool outputs or reasoning blocks) and parses tool calls per
tool format (Claude stream-json, OpenCode `--format json`, Codex `--json`,
Copilot `--output-format json`, Cline `--json`, Grok `stream-json`, Aider
`ANSWER` block). Where the CLI supports restricting tools, `harnesses.json`
sets per-check restrictions (Claude `--disallowedTools`, OpenCode V1
`permission` denies via `HB_OPENCODE_DENY_TOOLS`, Copilot `--excluded-tools`,
Grok `--disallowed-tools`); Codex/Cline/Aider have no usable per-check
restriction and rely on transcript inspection. Details and exact lists are in
`../TOOLS.md` ("Per-tool live contract").

If a passing answer for `instructions`, `rules`, `agents`, `skills` or
`commands` was preceded by a read/grep/shell/subagent tool call whose arguments
touch an artifact file (any converted file containing that sentinel) or
contain the sentinel/`HB-` prefix, the status is **`pass-via-file-read`** — a
warning, NOT a pass. Prompt-driven `/hb-echo` dispatch must not need the model
to read the converted command/skill/workflow file. `skills.notes` legitimately
reads the supporting `notes.md` (so it is commonly flagged
`pass-via-file-read`; the detail names the tool/path).

MCP proof: `fixtures/source-claude-code/.mcp.json` sets
`HB_MCP_LAUNCH_TOKEN=<fixed hex>` (`sentinels.json` `mcpStub.launchToken`); the
stub logs `HB_MCP_LAUNCH_TOKEN=present|absent|mismatch` on each request line.
A live.mcp check passes only if a `tools/call name=hb_sentinel` line was logged
with `HB_MCP_LAUNCH_TOKEN=present`; if the converter drops the MCP env the
check fails with an explicit env-not-propagated note (legitimate finding). A
shell/exec/read call that runs `server.mjs`, touches the stub path, sets the
launch token env, or pipes JSON-RPC to the stub is a manual workaround and is
classified **`pass-via-file-read`** (warning, not pass).

### Negative controls

For each live-capable tool and each live prompt, the runner runs the same
prompt/argv/env/restrictions in an empty project with no MCP stub and records
a `control` check (`id: control.<base>`, `kind/type: control`). Any known
sentinel token (or unique suffix) in the output is a control **fail**; all live
checks for that tool/base become `fail` with "invalid check" (a control
failure means the check is invalid). Controls run up to 3 concurrently per
tool (`HB_CONTROL_CONCURRENCY` override), are capped at 120s by default
(`HB_CONTROL_TIMEOUT_SEC` override; also bounded by `--timeout`; enforced
inside the child container via GNU `timeout -s KILL`), and a timeout with no
sentinel is a pass (with timeout noted in the detail). When only a subset of
tools is selected with `--tool`, the verifier controls for Claude Code (used by
the reverse live mini-suite) are run once and reported under Verifier controls.

## Expectations and statuses

Expectation derivation from converter diagnostics (`convert --json`):

- whole-item `dropped` → **expected-unsupported** (tool limitations / no NaN
  live wiring / Kiro auth are also expected-unsupported);
- whole-item `approximated` or `lossy` → **expected-approximated**; a pass
  counts as `pass` and is counted separately as **approximated-pass**; a fail
  is **soft-fail** (soft finding, not a hard failure, exit code unaffected);
- field-level diagnostics (`frontmatter.*`, command `argumentHint` /
  description, supporting files, hook matcher/timeout, `settings.$schema`) do
  not change the expectation;
- with this split, `unexpected-pass` only remains for whole-item
  dropped/expected-unsupported checks observed passing (true under-claim).

- `pass` — observed pass.
- `approximated-pass` — subset of `pass` whose expectation was
  expected-approximated (informational count, do not add to totals).
- `expected-unsupported` — did not pass; whole item was dropped by converter
  diagnostics (or tool limitation).
- `unexpected-pass` — expected-unsupported but observed pass; not a failure,
  flags true converter under-claim; listed in Warnings.
- `soft-fail` — expected-approximated check did not pass; soft finding listed
  separately, NOT a hard fail.
- `pass-via-file-read` — answer matched, but preceded by an artifact file read
  for instructions/rules/agents/skills/commands, or a manual MCP stub/JSON-RPC
  shell workaround. Warning, not pass, not failure.
- `fail` — hard failure: expected-pass/native check failed, negative control
  failed/invalidated the check, or safety check failed.
- `skipped-no-key`, `tool-missing` — environment skips.
- Control results are counted separately (`control-pass` / `control-fail`) and
  shown in the matrix Control column and per-tool tables.
- Suffix-only token matches (leading `HB-` missing due to the NaN/gateway
  prefix-loss quirk, T-5) still pass, but are listed under **Quality notes** in
  `summary.md` and on the check (`qualityNotes`, `suffixMatched`).

Every check maps to an artifact kind and item; `summary.md` includes check
counts per direction, safety checks, fail/soft-finding/warning/quality-note
sections.

## Host-runnable unit checks

```sh
node sandbox/tests/contract.test.mjs
bash sandbox/tests/mcp-stub.test.sh
HB_CLI_BIN=./dist/bin/harness-bridge-linux-x64 node sandbox/tests/convert-matrix.test.mjs
```
