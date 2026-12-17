# harness-bridge

Convert AI coding harness customization artifacts — instructions, rules,
skills, commands, agents, MCP servers, hooks and permissions — from one
harness's on-disk format to another's, with an explicit report of everything
that is lossy or dropped.

- Canonical intermediate representation (IR) in `src/ir/`; every conversion goes
  `source format -> IR -> target format`.
- Format details follow `docs/research-final/<slug>.md` (authoritative).
- The loss report is grouped by artifact kind and always names dropped/
  approximated items; nothing is dropped silently.
- MCP `env`/`headers` values are masked (`***`) in `inspect`, dry-run, JSON and
  report output, but copied as-is into target config files.
- Writes are confined to `--out`; existing files are not overwritten without
  `--force`; shared config files (`opencode.json`, `.mcp.json`,
  `.claude/settings.json`, TOML configs) are deep-merged key-by-key.

## Install (no Node required)

`harness-bridge` ships as a single self-contained executable for Linux, macOS
and Windows. Node.js, npm and Bun are **not** required to run it.

### Install script (Linux and macOS)

```sh
curl -fsSL https://raw.githubusercontent.com/harness-bridge/harness-bridge/main/scripts/install.sh | sh
```

> Replace `harness-bridge/harness-bridge` with the published repository slug if
> the project lives elsewhere. The script needs only a POSIX shell and `curl`
> (or `wget`): it downloads the matching release asset and `SHA256SUMS` from
> GitHub Releases, verifies the SHA-256 checksum, and installs `harness-bridge`
> into `~/.local/bin` (override with `--dir <dir>` or `HB_INSTALL_DIR`). It
> prints a note if that directory is not on your `PATH`.

Installer options (`scripts/install.sh`):

| Option | Meaning |
|---|---|
| `--version <vX.Y.Z>` | Install a specific release tag (default: latest) |
| `--dir <dir>` | Install directory (default: `$HB_INSTALL_DIR` or `$HOME/.local/bin`) |
| `--dry-run` | Print the resolved platform, asset, URL and install path without downloading |
| `-h`, `--help` | Show usage |

On Windows, download `harness-bridge-windows-x64.exe` from the
[GitHub Releases](https://github.com/harness-bridge/harness-bridge/releases)
page instead (the POSIX installer does not support Windows).

### Direct download

Download an asset from GitHub Releases and place it on your `PATH` (verify it
against `SHA256SUMS` from the same release):

| Asset | Platform / CPU | Notes |
|---|---|---|
| `harness-bridge-linux-x64` | Linux x86-64 | glibc 2.28+; use the baseline build on older CPUs |
| `harness-bridge-linux-x64-baseline` | Linux x86-64 | for x86-64 CPUs without AVX2 (same glibc requirement) |
| `harness-bridge-linux-arm64` | Linux arm64 / aarch64 | glibc 2.28+ |
| `harness-bridge-darwin-arm64` | macOS 11+ Apple Silicon | unsigned binary (see below) |
| `harness-bridge-darwin-x64` | macOS 11+ Intel | unsigned binary (see below) |
| `harness-bridge-windows-x64.exe` | Windows 10+ x64 | unsigned binary (see below) |

**Platform requirements:**

- **Linux:** glibc 2.28 or newer (Ubuntu 20.04+, Debian 10+, Fedora, ...), x64
  or arm64. **Alpine/musl is not supported** because the binary is linked
  against glibc; use a glibc-based distribution/container or build from source.
- **macOS:** macOS 11 or newer, Apple Silicon (`darwin-arm64`) or Intel
  (`darwin-x64`).
- **Windows:** Windows 10 or newer, x64.

Each binary is self-contained and about 90–116 MB (~86–111 MiB). The release
binaries are **not code-signed or notarized** yet:

- **macOS Gatekeeper:** if macOS quarantines the download, clear the
  quarantine attribute: `xattr -d com.apple.quarantine ./harness-bridge`.
- **Windows SmartScreen:** when running the `.exe`, choose **More info →
  Run anyway**.

### Quick start with the binary

```sh
harness-bridge --version
harness-bridge list
harness-bridge detect .
harness-bridge convert --from claude-code --to cursor --dry-run
harness-bridge convert --from claude-code --to cursor --src ./my-project --out ./converted
```

## CLI usage

```
harness-bridge list                         # harnesses + support matrix
harness-bridge detect [dir]                 # which harness configs exist in dir
harness-bridge inspect --from <id> [--src dir] [--scope project|user] [--json]   # dump IR
harness-bridge convert --from <id> --to <id[,id...]> [--src dir] [--out dir]
        [--kinds instructions,rules,skills,commands,agents,mcp,hooks,permissions]
        [--scope project|user] [--dry-run] [--force] [--legacy-prompts]
        [--report report.md] [--json]
```

- `--src` defaults to `.` (`$HOME` when `--scope user`); `--out` defaults to `.`.
- `--from auto` detects the source harness (errors if none or ambiguous).
- `--dry-run` prints the masked file plan + diagnostics and writes nothing.
- `--legacy-prompts` is a Copilot-only flag: write commands as legacy VS Code
  Local prompt files (`.github/prompts/*.prompt.md`) instead of the default
  manual-only skills (`.github/skills/<name>/SKILL.md`). Prompt files are still
  read as command input either way.
- Every conversion prints a loss report grouped by kind (counts + messages);
  `--report <file>` writes the same report (file plan + diagnostics, no secrets)
  as Markdown.
- Exit codes: `0` success even with warnings, `1` runtime/IO errors or
  error-level diagnostics (including write conflicts), `2` bad usage.
- `list --json`, `detect --json`, `inspect --json`, `convert --json` emit
  machine-readable output with secrets masked.

Examples:

```bash
# Inspect a Claude Code project as canonical IR (secrets masked)
npx tsx src/cli.ts inspect --from claude-code --src ./my-project --json

# Preview + write an OpenCode conversion, with a Markdown loss report
npx tsx src/cli.ts convert --from claude-code --to opencode \
  --src ./my-project --out ./converted --dry-run --report /tmp/report.md
npx tsx src/cli.ts convert --from claude-code --to opencode \
  --src ./my-project --out ./converted

# Convert one source to several targets at once, limited to some kinds
npx tsx src/cli.ts convert --from auto --to opencode,agents-md \
  --src test/fixtures/claude-code --out /tmp/out --kinds instructions,skills

# User-scope reads from $HOME, writes still confined to --out
npx tsx src/cli.ts convert --from claude-code --to opencode --scope user --out ./out
```

## Support matrix

All 14 harness adapters are implemented (`list` prints the same table).
`full` = all IR fields of the kind are read/written; `partial` = supported with
documented lossy fields/transports; `none` = not native (fallback or dropped
with diagnostics).

| Harness id | Display name | Status | instructions | rules | skills | commands | agents | mcp | hooks | permissions |
|---|---|---|---|---|---|---|---|---|---|---|
| `claude-code` | Claude Code | active | full | full | full | full | partial | partial | partial | full |
| `opencode` | OpenCode | active | full | none | partial | full | partial | partial | none | partial |
| `codex` | Codex | active | full | none | partial | partial | partial | partial | partial | partial |
| `gemini-cli` | Gemini CLI | active | full | none | partial | partial | partial | partial | partial | partial |
| `copilot` | GitHub Copilot | active | full | partial | partial | partial | partial | partial | partial | none |
| `cursor` | Cursor | active | full | full | partial | none | partial | partial | partial | partial |
| `grok` | Grok (Cursor Terminal UI) | active | full | partial | partial | none | partial | partial | partial | partial |
| `windsurf` | Windsurf / Devin Desktop | active | full | full | partial | partial | partial | partial | partial | full |
| `cline` | Cline | active | full | full | partial | partial | none | partial | partial | none |
| `kiro` | Kiro | active | full | full | partial | partial | partial | partial | partial | none |
| `roo-code` | Roo Code (archived) | archived | full | partial | partial | partial | partial | partial | none | none |
| `zed` | Zed | active | partial | none | partial | none | partial | partial | none | partial |
| `aider` | Aider | active | full | none | none | none | none | none | none | none |
| `agents-md` | AGENTS.md + Agent Skills (generic) | active | full | none | partial | none | none | none | none | none |

Every registered adapter implements at least one kind and has a fixture under
`test/fixtures/<slug>/`; the round-trip and matrix tests cover all 14
automatically. Unknown/unsupported kinds are handled per spec section 6
(fallback where documented, otherwise `dropped` diagnostics naming each item —
never `unsupported-kind` errors now that all adapters are implemented).

### Adapters

**`claude-code`** (`docs/research-final/claude-code.md`)
- Instructions: `CLAUDE.md`, `CLAUDE.local.md`, `.claude/CLAUDE.md`, nested
  `CLAUDE.md`/`CLAUDE.local.md`; `@imports` kept as text.
- Rules: `.claude/rules/**/*.md`, `paths` list or comma-separated string;
  unscoped rules are `always`; other frontmatter preserved in `extra`.
- Skills: `.claude/skills/<name>/SKILL.md` + supporting files; frontmatter
  fields mapped to IR, unmapped fields (`argument-hint`, `context`, `agent`,
  ...) preserved in `extra` and reported dropped when targeting other harnesses.
- Commands: `.claude/commands/**/*.md` with placeholders normalized (note:
  Claude `$ARGUMENTS[N]`/`$N` are 0-based, canonical `{{ARG:n}}` is 1-based).
- Agents: `.claude/agents/**/*.md` recursive; canonical tools/disallowedTools,
  model, extra frontmatter (permissionMode, maxTurns, color, memory, ...).
- MCP: `.mcp.json` `mcpServers` (stdio/http/sse; `ws` dropped with diagnostic;
  extra fields like `alwaysLoad`, `headersHelper`, `oauth` preserved).
- Hooks: `.claude/settings.json` `hooks` (command/http/prompt; `mcp_tool` and
  `agent` handler types are dropped with diagnostics; matchers canonicalized).
- Permissions: `.claude/settings.json` `permissions` allow/ask/deny; unmapped
  settings/permissions keys (`$schema`, `defaultMode`, `additionalDirectories`,
  ...) preserved in bundle `extra`.

**`opencode`** (`docs/research-final/opencode.md`, V2 format)
- Instructions: `AGENTS.md` root/nested, per-directory `CLAUDE.md` fallback,
  config `instructions` entries (local files read; globs/URLs preserved as
  config entries with `unverified` diagnostics and empty body).
- Rules: none native -> fallback appends sections with prose glob scope to
  `AGENTS.md`, preferring nested `AGENTS.md` directories for simple glob
  prefixes, with `approximated` diagnostics.
- Skills: `.opencode/skills/**/SKILL.md` (+ legacy `.opencode/skill`,
  compatible `.agents/skills`/`.claude/skills`), flat `*.md` at source root,
  path-derived IDs, `metadata.opencode/autoinvoke` / `disable-model-invocation`;
  `allowedTools` has no equivalent -> dropped diagnostic.
- Commands: `.opencode/commands/**/*.md` (legacy `command/`) and config
  `commands` (`template`); canonical placeholders (`$ARGUMENTS`, `$1..$N`,
  `` !`cmd` ``); `@path` is literal in OpenCode (canonical FILE -> readable
  fallback + lossy diagnostic).
- Agents: `.opencode/agents/**/*.md` (legacy `agent/`) and config `agents`;
  mode/model (string or `{providerID, model, variant}` preserved), extra
  frontmatter (`permissions`, `steps`, `hidden`, `color`, `request`, ...)
  preserved; Claude tools/disallowedTools approximated as agent `permissions`
  rules with diagnostics.
- MCP: config `mcp.servers` local/remote (`command` array, `environment`,
  `headers`, `disabled`, timeout object preserved; `timeoutMs` -> `timeout.execution`);
  global `mcp.timeout` preserved; SSE has no OpenCode transport -> dropped.
- Hooks: no declarative format -> dropped with diagnostics (never fabricates
  plugin code).
- Permissions: ordered `permissions` `{action, resource, effect}` rules grouped
  into canonical allow/ask/deny with lossy ordering diagnostic; when writing,
  emitted allow→ask→deny to approximate deny>ask>allow; `write` maps to `edit`
  with diagnostic; unmapped config keys (`$schema`, policies, model, ...)
  preserved in bundle `extra`.

**`agents-md`** (`docs/research-final/standards.md`)
- Instructions: root + nested `AGENTS.md`.
- Skills: `.agents/skills/<name>/SKILL.md` + supporting files using Agent
  Skills standard fields (`name`, `description`, `license`, `compatibility`,
  `metadata`, `allowed-tools` in Claude-style notation); standard has no
  `disable-model-invocation` -> dropped diagnostic when present.
- Rules: fallback to root/nested `AGENTS.md` sections with prose glob scope.
- Commands: fallback to Agent Skills (`approximated` + lossy placeholder
  fallbacks/dropped fields diagnostics).
- Agents, MCP, hooks, permissions: no equivalent in the standard -> dropped
  with diagnostics (no fabricated files).

**`codex`** (`docs/research-final/codex.md`)
- Instructions: `AGENTS.md` / `AGENTS.override.md` root + nested + configured
  fallback names; user `~/.codex/AGENTS.md`; empty files skipped with info
  diagnostic. Rules: none native -> `AGENTS.md` sections / nested files.
- Skills: `.agents/skills/<name>/SKILL.md`, supporting files and optional
  `agents/openai.yaml` metadata; commands: deprecated `.codex/prompts/*.md`
  read as input, written as skills (lossy diagnostics).
- Agents: `.codex/agents/<name>.toml`; MCP: `.codex/config.toml`
  `[mcp_servers.*]` (stdio + HTTP, TOML deep merge); hooks: `.codex/hooks.json`
  + inline config `[hooks]` (command / `mcp_tool` handlers); permissions:
  experimental Starlark `.rules` `prefix_rule` best effort + config extras.

**`gemini-cli`** (`docs/research-final/gemini-cli.md`)
- Instructions: `GEMINI.md` (+ nested, configured `context.fileName`, user
  `~/.gemini/GEMINI.md`); rules fallback to `GEMINI.md` sections. Skills:
  `.gemini/skills` (only name/description documented; other fields dropped with
  diagnostics). Commands: `.gemini/commands/**/*.toml` (prompt + description;
  `{{args}}`, `!{cmd}`, `@{file}` placeholders).
- Agents: `.gemini/agents/*.md` (local/remote, tools, inline MCP, model,
  temperature, max_turns, timeout). MCP: `.gemini/settings.json` `mcpServers`
  (command / url / httpUrl). Hooks: `settings.json` hooks (command handlers).
  Permissions: `.gemini/policies/*.toml` best effort + `tools.allowed` etc.

**`copilot`** (`docs/research-final/github-copilot.md`)
- Instructions: `.github/copilot-instructions.md`, `AGENTS.md` nested,
  root `CLAUDE.md`/`GEMINI.md`/`.claude/CLAUDE.md`; user
  `~/.copilot/copilot-instructions.md`. Rules: `.github/instructions/
  *.instructions.md` (`applyTo`, `description`, `excludeAgent`, `name`; always
  rules appended to instructions). Skills: `.github/skills/<name>/SKILL.md`
  (+ `.agents/skills`/`.claude/skills` reads), user `~/.copilot/skills`.
- Commands: prompt files `.github/prompts/*.prompt.md` are read as input;
  output defaults to manual-only skills (`disable-model-invocation: true`) per
  the official migration guidance, with `agent`/`model`/`tools` and placeholder
  substitution loss diagnostics. `--legacy-prompts` still emits the deprecated
  prompt files (with a deprecation warning).
- Agents: `.github/agents/*.agent.md` (legacy `.chatmode.md` read as input);
  MCP: portable `.mcp.json` (`mcpServers`; `.github/mcp.json` and
  `.vscode/mcp.json` `servers` read as input), user `~/.copilot/mcp-config.json`.
  Hooks: `.github/hooks/*.json` (`version: 1`), user `~/.copilot/hooks/`.
  Permissions: no portable file-based artifact -> dropped with diagnostics.

**`cursor`** (`docs/research-final/cursor.md`)
- Instructions: `AGENTS.md` root/nested (`CLAUDE.md` read as input; legacy
  `.cursorrules` read only). Rules: `.cursor/rules/**/*.mdc`
  (description/globs/alwaysApply -> activation modes; legacy `RULE.md` read
  only). Skills: `.cursor/skills` (+ compatible reads); commands migrated to
  skills with `disable-model-invocation: true`.
- Agents: `.cursor/agents/*.md`; MCP: `.cursor/mcp.json` (env/headers/auth/
  envFile); hooks: `.cursor/hooks.json`; permissions:
  `.cursor/permissions.json` (allowlist/autoRun; ask/deny have no equivalent).

**`grok`** (`docs/research-final/cursor.md`, "Terminal UI" sections)
- Cursor Terminal UI layout: instructions `AGENTS.md` root/nested; rules
  `.grok/rules/*.md`; skills `.grok/skills`; commands -> manual-only skills;
  agents `.grok/agents/*.md`; MCP `.grok/config.toml` (`mcp_servers`, TOML deep
  merge); hooks `.grok/hooks/*.json`; permissions `permission` table in
  `config.toml` (compact tokens + verbose rules; extras preserved).

**`windsurf`** (`docs/research-final/windsurf.md`)
- Windsurf is Devin Desktop: reads legacy `.windsurf/` and current `.devin/`
  plus `AGENTS.md`/instruction files; always writes the current `.devin/`
  layout (`.devin/rules/*.md`, `.devin/skills`, `.devin/agents`,
  `.devin/mcp_config.json` + `.local.json`, `.devin/hooks.v1.json`,
  `.devin/config.json` permissions allow/ask/deny).
- Legacy Cascade workflows are read as commands and written as manual-only
  skills; legacy `.windsurf/` paths are read-only.

**`cline`** (`docs/research-final/cline.md`)
- Current `.cline/` layout (+ legacy `.clinerules/` reads): instructions
  `AGENTS.md`; rules `.cline/rules/*.md` (`paths`); skills `.cline/skills`;
  workflows `.cline/workflows/*.md`; hooks executable files under `.cline/hooks/`
  (written mode 0o755).
- Agents have no documented schema -> dropped with diagnostics. MCP is
  global-only (`~/.cline/data/settings/cline_mcp_settings.json`): written to
  `harness-bridge-out/cline/cline_mcp_settings.snippet.json` under `--out` with
  an approximated diagnostic. Permissions: none -> dropped.

**`kiro`** (`docs/research-final/kiro.md`)
- Instructions `AGENTS.md` root/nested (user `.kiro/steering/AGENTS.md`); rules
  `.kiro/steering/*.md` (`inclusion`, `fileMatchPattern`); skills
  `.kiro/skills`; commands `.kiro/prompts/*.md` (`${1}`..`${10}`,
  `$ARGUMENTS`, `${@}`); agents `.kiro/agents/*.md|json`; MCP
  `.kiro/settings/mcp.json`; hooks `.kiro/hooks/*.json` (version `v1`,
  command/agent actions). Permissions: agent-scoped/user-only -> dropped.

**`roo-code`** (`docs/research-final/roo-code.md`)
- Archived harness (archived 2026-05-15): every plan emits a warning diagnostic.
  Instructions `AGENTS.md`; rules `.roo/rules/**` (+ legacy reads); skills
  `.roo/skills` (+ mode-specific); commands `.roo/commands/**/*.md`; agents
  `.roomodes` YAML/JSON customModes (groups/edit fileRegex; unknown fields
  preserved in extra with unverified diagnostic); MCP `.roo/mcp.json`. Hooks
  and permissions: none -> dropped.

**`zed`** (`docs/research-final/zed.md`)
- Instructions: first-match instruction file list (`.rules`, `AGENTS.md`, ...;
  user `~/.config/zed/AGENTS.md`), partial. Rules: none native -> `AGENTS.md`
  sections. Skills `.agents/skills`. Commands -> manual-only skills. Agents:
  `agent.profiles` in `.zed/settings.json` (best effort: tools/model/name; no
  prompt or persona field). MCP: `context_servers` -> snippet file under
  `harness-bridge-out/zed/`. Permissions: `agent.tool_permissions` partial.
  Hooks: none -> dropped.

**`aider`** (`docs/research-final/aider.md`)
- Instructions: `CONVENTIONS.md` + `.aider.conf.yml` `read:` list (plus any
  read-only context files); config keys preserved in bundle extra and merged
  back into `.aider.conf.yml` with YAML deep merge (`read:` is additive and
  deduplicated). Rules/skills/commands have no native format -> appended to
  `CONVENTIONS.md` sections with approximated/lossy diagnostics; supporting
  skill files dropped. Agents, MCP, hooks, permissions -> dropped.

### Fallback summary (spec section 6)

- rules -> appended to main instruction file as sections with glob scope in
  prose ("Applies to files matching `...`"), nested `AGENTS.md` for simple
  directory prefixes; `approximated`.
- commands -> skills (with `disable-model-invocation: true` where supported).
- agents -> skill or dropped with diagnostic per target.
- hooks/permissions -> dropped with `dropped` diagnostics; never fabricate code.
- global-only config -> `harness-bridge-out/<target>/<file>.snippet.json` under
  `--out` + report note (convention documented for future adapters).

## Project layout

```
src/
  cli.ts                  # commander entry
  index.ts                # public API: readHarness, writeHarness, convert
  version.ts              # version from __HB_VERSION__ define or package.json
  ir/types.ts             # canonical IR
  ir/placeholders.ts      # placeholder codecs + canonical token helpers
  ir/tools.ts             # canonical tools + registerToolMap + rule/matcher helpers
  ir/events.ts            # canonical events + registerEventMap
  util/frontmatter.ts     # round-trip-safe Markdown + YAML frontmatter
  util/fs.ts              # safe read/walk helpers + confined deep-merging writer
  util/diagnostics.ts     # diagnostics, loss report formatting, secret masking
  adapters/common.ts      # shared adapter helpers (extras, fallbacks, tool lists)
  adapters/registry.ts    # registers every adapter (importing registers maps)
  adapters/<slug>.ts      # one adapter per harness (14 implemented adapters)
test/
  fixtures/<slug>/...     # realistic sample trees
  unit/*.test.ts          # utils, CLI, registry, secrets, adapters, binary, installer, audit regressions
  roundtrip.test.ts       # A -> IR -> A for every implemented adapter
  matrix.test.ts          # every implemented source x target
  helpers.ts
docker/Dockerfile         # multi-stage test/typecheck/build/test-binary/smoke/export
docker-compose.yml        # Compose wrapper around the same stages
Makefile                  # Docker-only entry points (make help)
scripts/
  docker.sh               # no-make wrapper mirroring the Makefile targets
  build-binaries.sh       # bun build --compile for 6 targets + SHA256SUMS
  smoke-binary.sh         # POSIX smoke test for the Linux/macOS binary
  smoke-binary.ps1        # Windows PowerShell smoke test
  parity-check.sh         # tsx vs binary output/report comparison
  install.sh              # end-user installer (curl | sh)
.github/workflows/        # ci.yml + release.yml (GitHub Actions)
bun.lock                  # Bun lockfile for the binary build stage
package-lock.json         # npm lockfile for the Node test stage / local Node
CHANGELOG.md              # release notes (Keep a Changelog)
docs/ADAPTER_GUIDE.md     # how to implement/register/test a new adapter
docs/ARCHITECTURE.md      # IR, adapter contract, fallback rules
docs/AUDIT.md             # independent-style audit report and findings
docs/ROADMAP.md           # planned future work (P0/P1/P2) and release status
docs/BUILDING.md          # maintainer guide: Docker pipeline, binaries, releases
docs/CHAINING.md          # chained vs direct conversions
docs/research-final/      # reconciled, authoritative format references
```

## Development with Docker (no Node or Bun on host)

The supported maintainer workflow needs only **Docker Engine with buildx**
(and `git`); Node, npm and Bun all run inside containers. GNU `make` is
optional: use `sh scripts/docker.sh <command>` (it resolves the repository root
from its own location, so it works from any directory) or the equivalent
`make <target>`.

| Command | Make equivalent | What it does |
|---|---|---|
| `sh scripts/docker.sh test` | `make test` | typecheck + full vitest suite in a `node:24-bookworm-slim` container |
| `sh scripts/docker.sh typecheck` | `make typecheck` | `tsc --noEmit` only |
| `sh scripts/docker.sh bins` | `make bins` | cross-compile the 6 standalone binaries into `dist/bin/` with Bun and verify `dist/bin/SHA256SUMS` |
| `sh scripts/docker.sh test-binary` | `make test-binary` | full vitest suite against the compiled Linux binary (`HB_CLI_BIN`) |
| `sh scripts/docker.sh smoke` | `make smoke` | smoke-test the Linux binary in a Node/Bun-free `debian:bookworm-slim` container |
| `sh scripts/docker.sh ci` | `make ci` | `test` + `bins` (with checksum check) + `test-binary` + `smoke` |
| `sh scripts/docker.sh lock` | `make lock` | regenerate `bun.lock` in the Bun container (host-owned) |
| `sh scripts/docker.sh clean` | `make clean` | remove `dist/bin/` |

`sh scripts/docker.sh ci` is the full gate: typecheck and vitest on Node 24,
cross-compiled binaries (ELF, Mach-O and PE32+) with `SHA256SUMS`, the complete
test suite driving the Linux binary, and a smoke test in a Debian image with
neither Node nor Bun installed. Artifacts land in `dist/bin/`, owned by the
host user. `docker compose build test|typecheck|test-binary|smoke` runs the
same stages if you prefer Compose; `bins` is the supported way to emit files
because Compose has no `--output type=local` equivalent.

After changing dependencies, regenerate `bun.lock` with
`sh scripts/docker.sh lock` (or `make lock`) and commit it; `package-lock.json`
is the separate npm lockfile for the Node test stage. Both stay committed.
See [docs/BUILDING.md](docs/BUILDING.md) for pipeline internals, digest
pinning, adding targets, and the release checklist.

## Development with local Node (optional)

Local Node is only needed for this path (Node 24 + npm). Install and run:

```bash
npm ci
npm run typecheck
npm test
npm run build      # tsc -> dist/, also makes dist/cli.js executable
npm run start -- list  # or: npx tsx src/cli.ts list
```

With local Node, the built CLI entry is `dist/cli.js` (`bin` name
`harness-bridge`). After `sh scripts/docker.sh bins` has produced the Linux
binary, `npm run test:binary` (full suite with `HB_CLI_BIN`),
`npm run smoke:binary` and `npm run parity` can also be run locally.

Tests cover frontmatter, placeholders, tool/event maps, the safe writer
(confinement, force, JSON/JSONC/TOML/YAML merge, symlink escape), all 14
adapters' read/plan, registry invariants, adversarial path/malformed/idempotence
cases, secret masking across every adapter and CLI output path, CLI e2e
(dry-run, real write, `--force`, `--legacy-prompts`, exit codes, user scope),
round-trip for every adapter, and the full 14x14 conversion matrix.

## Known limitations

- **Shared config merging.** JSON/JSONC/TOML/YAML shared configs are
  deep-merged key-by-key in place; arrays/primitives replace existing values
  (`.aider.conf.yml` `read:` is additive and deduplicated). JSONC comments are
  not preserved when a JSONC file is merged (re-emitted as JSON). Markdown
  `append-md` merges are idempotent by content check only in the writer's
  merge mode; adapters writing single files are overwritten with `--force`.
- **Conflicts.** Without `--force`, existing non-merge files abort the whole
  write and are reported as conflicts (exit code 1); merge targets are merged
  even without `--force`. Malformed existing merge targets are conflicts unless
  `--force` overwrites them.
- **Copilot commands.** Prompt files (`.github/prompts/*.prompt.md`) are read as
  input, but are deprecated (VS Code Local harness removed by Feb 2027). Default
  output converts commands to manual-only skills
  (`.github/skills/<name>/SKILL.md`, `disable-model-invocation: true`);
  `agent`, `model`, `tools` selection and prompt placeholder substitution are
  dropped with diagnostics. A command whose skill path collides with an
  existing planned skill is skipped with a diagnostic instead of overwriting.
  `--legacy-prompts` emits deprecated prompt files instead. Copilot has no
  portable file-based permissions artifact; permission rules are dropped.
- **OpenCode.** Writes its shared config to `opencode.json` (merging into it if
  it exists); an existing `opencode.jsonc` is read but a conversion writes a new
  `opencode.json` rather than rewriting the `.jsonc` file. OpenCode
  `instructions` entries that are globs or URLs are not fetched or expanded
  (`unverified`, empty body) and are preserved as config entries for round-trip.
  Plugin/hook runtime code and config extras such as `policies` are preserved on
  same-harness round-trip and reported dropped otherwise; hooks are never
  translated to generated plugin code. SSE MCP transport and `allowedTools` for
  skills have no equivalent -> diagnostics.
- **Claude Code.** User-scope MCP servers (`~/.claude.json` project/user blocks)
  are not read; `.mcp.json` is the project MCP source. Plugins/marketplaces and
  dynamic workflows (`.claude/workflows/*.js`) are outside the v1 artifact
  kinds. `ws` MCP transport and `mcp_tool`/`agent` hook handler types are dropped
  with diagnostics.
- **Codex.** Deprecated prompts are read but written as skills; `mcp_tool` /
  `agent` hook handlers have no portable equivalent where documented; Starlark
  permissions are best-effort `prefix_rule` approximations and approval/sandbox
  keys are preserved as config extras.
- **Gemini CLI.** Skills expose only documented `name`/`description` fields
  (other skill fields are dropped with diagnostics); policies TOML is best
  effort; hooks support command handlers (other handler types are dropped).
- **Cursor / Grok.** Commands are migrated to manual-only skills; legacy
  `.cursorrules` / `.cursor/rules/**/RULE.md` are read-only inputs; Cursor
  permissions only express allowlist/autoRun (ask/deny are approximated or
  dropped); Grok config extras are preserved.
- **Windsurf / Devin.** Legacy `.windsurf/` layouts and workflows are read as
  input only; writes always use `.devin/`. Legacy Cascade workflows become
  manual-only skills.
- **Cline.** MCP is global-only, so conversions emit
  `harness-bridge-out/cline/cline_mcp_settings.snippet.json` under `--out`
  instead of touching files outside `--out`; agents have no file-based schema
  and are dropped; permissions are dropped. Hooks are executable files written
  with mode `0o755`.
- **Kiro.** Permissions are agent-scoped/user-only and are dropped; agent
  enabled/disabled hook extras may be approximated per research notes.
- **Roo Code.** Archived (2026-05-15) and emits a warning diagnostic on every
  plan; hooks and permissions have no format and are dropped; unknown
  `.roomodes` fields are preserved in extra with an `unverified` diagnostic.
- **Zed.** Instructions are a first-match list (partial); agent profiles lack a
  prompt/persona field so only tools/model/name round-trip; `context_servers`
  are emitted as a snippet under `harness-bridge-out/zed/`; hooks are dropped;
  permissions are a partial `tool_permissions` approximation.
- **Aider.** Only instruction files and `.aider.conf.yml` are native; rules,
  skills and commands are appended to `CONVENTIONS.md` as always-on sections
  (supporting skill files/field loss reported); agents, MCP, hooks and
  permissions are dropped with diagnostics.
- **agents-md.** Rules fall back to `AGENTS.md` sections with prose glob scope;
  commands fall back to Agent Skills (`approximated`, placeholder fallbacks and
  dropped fields diagnostics; no `disable-model-invocation` field); agents, MCP,
  hooks and permissions are dropped.
- **Rule fallback to nested `AGENTS.md`** uses a literal directory prefix;
  complex globs/brace expansions fall back to prose scope in the root file.
- **Secret masking in previews.** `maskPlannedContent` masks JSON/JSONC, TOML,
  YAML and Markdown YAML frontmatter previews (keys named env/environment/
  headers/http_headers and keys containing api-key/token/secret/password/
  authorization/credential); binary planned content is rendered as a byte
  placeholder/base64 without inspection. Real secret values are still copied
  verbatim into target config files, and diagnostic messages never include
  secret values.
- **Chained conversions.** Converting `A -> B -> C` in two steps loses anything
  `B` could not represent (e.g. `claude-code -> aider -> opencode` flattens
  skills/commands into `CONVENTIONS.md` and drops MCP/agents); direct `A -> C`
  preserves more. Keep each step's loss report; see `docs/CHAINING.md` for
  documented differences.
