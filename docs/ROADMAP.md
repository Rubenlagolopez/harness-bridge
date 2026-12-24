# harness-bridge — Development Roadmap

Status: post-v0.2.0 (2026-12-18).
Scope: everything still open after the v0.2.0 release and the two audits —
correctness follow-ups, fidelity, DX/safety, new artifact kinds and harnesses,
and release engineering. See [`AUDIT.md`](AUDIT.md) and
[`AUDIT-OPUS.md`](AUDIT-OPUS.md).

Effort scale: **S** ≈ ≤1 day, **M** ≈ 2–4 days, **L** ≈ 1–2 weeks.
Priority: **P0** = next release (v0.2), **P1** = v0.3, **P2** = v0.4 / later.
Every item lists acceptance criteria; the project rule "never lose data silently"
applies to all of them (a regression test in `test/unit/audit-regressions.test.ts`
or the relevant adapter test is part of "done").

> **Status update (2026-12-18, v0.2.0):** The v0.2.0 release lands the
> correctness and distribution work from the sandbox audit
> (`docs/AUDIT-OPUS.md` and the sandbox findings S-1/T-1…T-5):
> OpenCode now emits the stable V1 dialect by default (`--opencode-config v2`
> opts into V2), placeholders are declared per artifact kind, skill `paths`
> is in the IR, diagnostics and the matrix are stricter, adapters share their
> helpers, release archives (`.tar.gz`/`.tar.xz`/`.zip`) with `SHA256SUMS` are
> built once in CI, the release workflow is gated on native smoke, base images
> are digest-pinned, and `docker-compose.yml` is gone in favour of
> `scripts/docker.sh`. A real-harness Docker sandbox (real Claude Code,
> OpenCode, Codex, Gemini CLI, Copilot CLI, Cline, Kiro, Grok, Aider and Devin
> CLIs; live model `qwen4-35b-a3b` on NaN) verifies the converted artifacts
> against the real tools with read-only repo mounts and isolated per-check
> containers; see [`sandbox/README.md`](../sandbox/README.md).
>
> **Audit-OPUS findings (O-01…O-13):** O-01 fixed in 0.1.1; O-02, O-03, O-04
> (= F-01), O-05, O-06, O-07, O-08, O-09, O-10, O-12 (= F-12) and O-13 fixed in
> 0.2.0. O-11 closed: the PowerShell smoke script ran in the
> `mcr.microsoft.com/powershell` image (0.1.1) and passed in the first GitHub
> CI run on `windows-latest` (2026-12-18), alongside native macOS arm64/x64 and
> Linux arm64/x64 smoke jobs.
>
> **Still open:** F-13, S-4 (first CI run on Windows and macOS), X-1…X-5, R-1/R-2
> remaining items, R-3…R-5.

> **Status update (2026-12-17):** Standalone binary distribution landed on top
> of the first audit: six cross-compiled binaries built with Bun in Docker, a
> Docker-only development pipeline (with no-make `scripts/docker.sh`),
> `scripts/install.sh`, and GitHub Actions CI/release workflows (not yet run —
> the repository has no remote). See [`docs/BUILDING.md`](BUILDING.md) and the
> updated R-1/R-2 sections below for what is delivered and what remains (npm
> publish, code signing/notarization, GHCR image, Homebrew/Scoop manifests,
> first CI run after pushing to GitHub).

---

## Milestone overview

| Milestone | Theme | Items | Est. effort |
|---|---|---|---|
| **v0.2 — Correctness & fidelity** | Close the audit's high finding, promote multi-harness fields into the IR, tighten hook/permission output, harden tests | F-01, F-08, F-09, F-12, C-1…C-5 | ~1.5–2 weeks |
| **v0.3 — Workflow & safety** | Project config, CI-friendly `check`/`diff`, schema validation, safer merges and writes, secret handling | W-1…W-6, S-1…S-4, C-6, C-7 | ~2 weeks |
| **v0.4 — Coverage** | Plugins/extensions, workflows, live-refresh of research, additional harnesses | X-1…X-5 | ~3–4 weeks |
| **Ongoing** | Release engineering, maintenance | R-1…R-5 | continuous |

---

## P0 — v0.2: Correctness & fidelity

### F-01 — Skill `paths` and other shared skill fields in the IR  (S–M)
*Audit:* F-01 (High). **Status: done (v0.2.0)** — `Skill.paths` is in the IR,
read/written by `claude-code`, `cursor` and `grok`, and diagnosed as `dropped`
elsewhere; matrix field-level assertions cover `paths`, `license`,
`allowedTools` and `disableModelInvocation`. The broader shared-field audit
(`argument-hint`, `user-invocable`, `when_to_use`, …) is not required for the
core fix; remaining harness-specific fields continue to round-trip via `extra`.
*Files:* `src/ir/types.ts`, `src/adapters/{claude-code,cursor,grok}.ts`, every other adapter's skill plan, `test/matrix.test.ts`.

- Add `paths?: string[]` to `Skill` (canonical: list of globs). Read/write in
  `claude-code` (`.claude/skills/<name>/SKILL.md` frontmatter `paths`),
  `cursor` and `grok` (`.cursor/skills`, `.grok/skills`). Every other adapter
  emits `dropped` when `skill.paths` is set. Remove `paths` from the Cursor
  "not representable" generic extra path.
- Audit the remaining skill fields that more than one harness documents and
  promote the ones with shared semantics to the IR rather than `extra`:
  `argument-hint` (Claude, Copilot skills, Devin, Grok), `user-invocable`
  (Claude, Copilot, Grok), `when_to_use` (Claude), `allowed-tools` on harnesses
  that only accept it under specific surfaces (Copilot CLI/cloud, Devin/Kiro
  no-op semantics), `metadata`/`license`/`compatibility` where accepted.
  Fields that stay harness-specific keep round-tripping through `extra`.
- Acceptance: Claude Code skill with `paths` → Cursor/Grok keeps `paths` (no
  diagnostic); Cursor skill with `paths` → Claude Code keeps it; skills → any
  adapter without the field emit exactly one `dropped` diagnostic per field;
  matrix test gains field-level assertions for skills (`paths`, `license`,
  `allowedTools`, `disableModelInvocation`).

### F-08 — Matcher semantics per event  (S)
*Audit:* F-08 (Low). **Status: done (v0.3)** — `registerEventMap` accepts per-event matcher metadata (`MatcherSubject`); `resolveHookMatcher` in `common.ts` drops matchers on events with no documented target semantics or different tested subject, keeps the hook, emits one `lossy` `field: 'matcher'` diagnostic naming the value and warning about running more often, preserves tool-event matchers, and preserves all matchers on same-harness conversion. Regression tests in `test/unit/audit-regressions.test.ts`. *Files:* `src/adapters/{claude-code,cline,codex,copilot,cursor,gemini-cli,grok,kiro,windsurf}.ts`, `src/adapters/common.ts`, `src/ir/events.ts`, `docs/ADAPTER_GUIDE.md`.

- Extend the event map with metadata: which events accept a matcher in the
  target, and what the matcher is tested against (`toolName`, notification
  type, rebase variant, …).
- When the source has a matcher on an event where the target does not document
  matcher support, drop the matcher (keep the hook) and emit a `lossy`
  diagnostic naming the dropped matcher (e.g. Claude `SessionStart` matcher
  `startup` → Copilot `sessionStart`).
- Acceptance: claude-code → copilot/cursor output has no `matcher` on
  `sessionStart`/`UserPromptSubmit`-like events; diagnostic lists the dropped
  matcher value; tool-event matchers unchanged.

### F-09 — Permission mapping hygiene  (S)
*Audit:* F-09 (Low). **Status: done (v0.3)** — `planPermissionEffect` in `common.ts` maps canonical permission rules through one shared helper used by every permission-planning adapter: unknown canonical tools are dropped and diagnosed (`warn`, with the deny/ask protection warning), mapped duplicates are removed per effect (first wins, allow never swallows deny), and same-harness conversions round-trip duplicates. The matrix asserts emitted permission rules use target-mapped tools (or documented pseudo-tools) or are diagnosed; regression tests cover OpenCode agent dedupe and unknown tools. *Files:* `src/adapters/*.ts`, `src/adapters/common.ts`, `test/matrix.test.ts`.

- Deduplicate mapped permission rules (OpenCode agent `edit` deny emitted twice).
- Audit every adapter's permission plan for "unknown canonical tool passed
  through" (the bug fixed for Claude Code in F-04). Move the drop-and-diagnose
  behaviour into a shared helper in `common.ts`.
- Acceptance: no adapter emits a permission rule containing a canonical tool
  with no mapping; matrix test asserts emitted permission rules are subset of
  the target's mapped rule vocabulary or explicitly diagnosed as approximated.

### F-12 — Stronger loss accounting in tests  (S)
*Audit:* F-12 (Info) / O-12 (Low). **Status: done (v0.2.0)** — `diagCovers`
matches the exact diagnostic `item`, the duplicated hook-matcher predicate is
de-duplicated (`hookMatchesFor`), and the matrix asserts field-level fidelity
for skills, MCP and hooks. Golden manifests pin all 196 default source×target
plans plus the OpenCode V2 and Copilot legacy-prompt variants.
*Files:* `test/matrix.test.ts`, `test/helpers.ts`.

- Replace substring matching in `diagCovers` with exact `item` match (with
  normalised fallbacks) so short names cannot accidentally match.
- Add field-level assertions for the highest-value cross-harness fields:
  skills (`paths`, `license`, `compatibility`, `metadata`, `allowedTools`,
  `disableModelInvocation`), MCP (transport, url/command, env/headers keys,
  timeout, enabled), hooks (event, type, matcher, timeout).
- Acceptance: matrix + field tests fail if an adapter silently drops any of
  these fields for a target that supports them.

### C-1 — Named arguments and more placeholders  (M)
**Status: done (v0.3)** — `{{ARGNAME:name}}` plus `Skill.arguments` /
`Command.arguments`; `renderPlaceholders` in `common.ts` resolves names for every
adapter, `harness-variables.ts` reports harness variables for every adapter.
Tests in `test/unit/named-arguments.test.ts`.
*Files:* `src/ir/placeholders.ts`, Claude/Gemini/Kiro/Copilot/OpenCode codecs.

- Add canonical `{{ARGNAME:name}}` and read Claude skill `arguments`
  frontmatter (`$issue` → `{{ARGNAME:issue}}`), map to positional where the
  target supports only positional args (`$1`, `${1}`, `{{args}}`).
- Handle remaining harness vars (`${CLAUDE_SKILL_DIR}`, `${CLAUDE_PROJECT_DIR}`,
  Cursor `${workspaceFolder}`) consistently: keep literal + `lossy` (already
  done for Cursor; make it uniform and documented).
- Acceptance: Claude skill with `arguments: [issue, branch]` converts to a
  target with positional placeholders in the right order, with diagnostics for
  anything that cannot be preserved.

### C-2 — Instruction imports  (M)
**Status: done (v0.3)** — `--expand-imports` / `ConvertOptions.expandImports`,
implemented in `src/util/imports.ts` (`expandInstructionImports`). It runs between
`read` and `plan` instead of being a `PlanOptions` field, because `plan` must not
read files. Sources: Claude Code, Gemini CLI, Copilot; Claude Code and Gemini CLI
targets keep imports. Tests in `test/unit/imports.test.ts`.
*Files:* `src/adapters/claude-code.ts` (read `@imports`), `common.ts`, agents-md/codex/opencode targets.

- Today Claude `@AGENTS.md` / `@docs/architecture.md` imports are kept as text.
  Add an opt-in `--expand-imports` (and `PlanOptions`) that inlines imported
  files (relative to the instruction file, with cycle detection and limits)
  for targets without an import syntax, emitting an `approximated` diagnostic.
  Default stays lossless-by-text; document the trade-off.
- Acceptance: fixture with `@AGENTS.md` + `@docs/architecture.md` converts with
  and without the flag; cycles produce a diagnostic, not a hang.

### C-3 — Model mapping  (S–M)
**Status: done (v0.3)** — `--model-map` / `PlanOptions.modelMap`, with per-target
entries; `resolveModel` in `common.ts` is the one place models are written. No
built-in alias table: the research documents no cross-vendor aliases. Tests in
`test/unit/model-map.test.ts`.
*Files:* `src/ir/types.ts` (`model`), `src/index.ts` (options), every adapter that writes `model`.

- Models are passed through verbatim with a `model` diagnostic. Add
  `--model-map "sonnet=claude-sonnet-5-5,opus=..."` (repeatable or from config
  `W-1`) and an optional built-in table of cross-vendor aliases where the
  research documents them. Unknown models keep the current pass-through + warn.
- Acceptance: mapped model appears in target frontmatter/TOML; unmapped models
  still warn; no secret/shell interpolation of the values.

### C-4 — Hook script porting (improve F-06)  (M–L)
**Status: done (unreleased)** — `src/hook-scripts.ts`, `--copy-hook-scripts` and
the config key `copyHookScripts`. Not covered on purpose: scripts that load
sibling files, paths inside `bash -c '...'`, user-scope hooks, and adapting the
scripts themselves.
*Files:* `src/index.ts` (`hookScriptDiagnostics`), `src/util/fs.ts`, adapters' hook plans.

- Extend the current warning into an opt-in `--copy-hook-scripts`: copy files
  referenced by relative paths from the source tree into the target's own
  harness hook directory (e.g. `.github/hooks/scripts/` / `.cursor/hooks/`),
  rewrite the command path, keep executable bits, and re-emit diagnostics that
  payload/exit-code contracts differ between harnesses (point at the research
  notes for rewriting). Default remains warn-only.
- Acceptance: claude-code fixture → cursor/copilot with the flag copies
  `lint.sh`/`block-rm.sh` (0o755), hook commands point to the new location,
  without the flag only the warning is emitted.

### C-5 — MCP fidelity pass  (M)
**Status: done (unreleased)** — shared fields live in `src/adapters/mcp.ts` and
in the IR (`oauth`, `startupTimeoutMs`, `autoApproveTools`, `headersHelper`); the
matrix checks transport, endpoint, `enabled` and these fields. `alwaysLoad` has
no counterpart in another harness and stays in `extra`. Disabled servers are left
out where the entry has no switch. OpenCode `mcp.use` policies are reported as
lost settings, not read as "disabled".
*Files:* adapters' MCP plans, `src/ir/types.ts` (`McpServer`), `src/ir/tools.ts`.

- Promote fields that are supported by multiple targets out of `extra` where
  semantics align: OAuth (`oauth.*`, Copilot `oauthClientId`), header helpers
  (`headersHelper` vs Codex `http_headers_helper`), `alwaysLoad`/`enabled`/
  `disabled` naming, tool filters (`includeTools`/`excludeTools` vs `disabledTools`
  vs `tools` vs `alwaysAllow`), timeouts (ms vs seconds vs nested objects).
- Keep dropping genuinely unmappable fields with per-field diagnostics (already
  good); add a matrix assertion that every source MCP server's transport and
  endpoint (command/url) survive or are diagnosed.

---

## P1 — v0.3: Workflow & safety

### W-1 — Project configuration file  (M)
**Status: done (unreleased)** — `.harness-bridge.json` or
`.harness-bridge.jsonc`, `--config`/`--no-config` and `harness-bridge init`.
There is no executable `.ts` config: running code from a repository is a risk.
`modelMap` (C-3) is a reserved key, rejected until that item exists.
*New:* `src/config.ts`, docs in README.

- `.harness-bridge.json[c]` (or `harness-bridge.config.ts`) with: source
  harness, targets, kinds, per-target options (legacy prompts, model map,
  copy hook scripts), ignore globs, rename overrides (file/item names),
  default `--out`. CLI flags override config.
- `harness-bridge init` writes a starter config (detects harnesses).
- Acceptance: `harness-bridge convert` with no args uses the config; flag
  precedence tested; invalid config is a usage error (exit 2).

### W-2 — `check` and `diff` modes for CI  (M)
**Status: done (unreleased)** — `check` and `convert` share the preflight in
`src/util/fs.ts`; `src/util/diff.ts` prints the diff and `src/util/mask.ts`
masks both sides. Not covered: files left over from artifacts that were deleted
in the source, which would need a manifest of earlier conversions.
*New:* `src/cli.ts` commands, `src/index.ts`.

- `harness-bridge check --from A --to B [targets]`: exit non-zero when the
  generated target files differ from what is on disk (drift detection, useful
  when both harnesses' files are committed). `--diff` prints a unified diff
  with secrets masked. Reports loss summary.
- Acceptance: temp project with in-sync files exits 0; drifted file exits 1
  with diff; no writes performed.

### W-3 — Output validation against published schemas  (M)
**Status: done (v0.3)** — `src/validate/` with one description per harness and
file kind, each rule citing its line in `docs/research-final/` (a test checks the
citations). `harness-bridge validate --for <id> [dir]`; `convert`, `--dry-run` and
`check` validate the final content of every file in the writer's preflight. No
published schema is downloaded or bundled. Not covered: Starlark `.rules`, hook
scripts, size limits. Tests in `test/unit/validate.test.ts` and the matrix.
*New:* `src/validate/`, `test/unit/validate.test.ts`.

- Validate planned JSON files against known schemas where published/possible
  (Claude settings JSON schema as in fixtures, OpenCode `config.json` schema,
  MCP `mcpServers`, Copilot agent frontmatter rules) and structural validators
  for TOML/YAML/frontmatter (required keys, enum values) derived from
  `docs/research-final/`. `harness-bridge validate --for <harness> [dir]`
  reports schema violations; `convert` runs validators before writing and turns
  failures into errors (no partial write).
- Acceptance: deliberately corrupted planned output is caught before write;
  all current fixtures validate clean.

### W-4 — `doctor` / loss preview  (S–M)
**Status: done (v0.3)** — `harness-bridge explain`, in `src/explain.ts`. It runs a
made-up project with every IR field (`src/explain-sample.ts`) through the real
adapters instead of keeping capability tables. Tests in
`test/unit/explain.test.ts` fail for an IR field the project lacks, and for a
field that changes without a diagnostic.
- `harness-bridge explain --from A --to B` produces a conversion preview: what
  maps, what is approximated, what is dropped, without needing a source tree
  (derived from `supports` + adapter capability tables); helpful for choosing
  a target harness. Optional: per-kind capability tables exported from adapters.

### S-1 — Format-preserving config edits  (M–L)
*Audit:* F-10 (Low). **Status: done (unreleased)** — merges live in
`src/util/merge.ts`. JSON/JSONC and YAML are edited in place and an existing
`opencode.jsonc` is reused; TOML is still re-serialized when it changes, with a
note in the write result, CLI output and report. No `--no-format` flag was
needed: a merge that changes nothing leaves the file byte-identical.
*Files:* `src/util/merge.ts`, `src/util/fs.ts`, `src/cli.ts`.

- JSONC: edit-by-AST (`jsonc-parser` `modify`/`applyEdits`) to preserve
  comments and formatting when merging existing `.jsonc` files and to honor the
  existing filename (`opencode.jsonc` stays `.jsonc`).
- YAML: parse with `yaml` Document API and update only touched keys where
  feasible (preserve comments/anchors); TOML: best-effort or documented
  reformat with `--no-format` fallback.
- Acceptance: merging into a commented `opencode.jsonc` keeps comments and
  filename; existing merge-safety tests still pass.

### S-2 — Atomic writes & rollback  (S)
*Audit:* F-11 (Low). **Status: done (unreleased)** — temporary sibling +
rename; the first failure rolls the target back and `WriteResult.rollback`
reports the outcome. Rollback is per target: earlier targets of the same
command stay written. *Files:* `src/util/fs.ts`, `src/cli.ts`.

- Write each file to a temp sibling then `rename` into place; on failure in
  the loop, stop and report already-written files (or roll back via saved
  originals). Keep out-dir confinement and symlink checks.
- Acceptance: simulated IO failure mid-write leaves no half-written file and a
  clear error; idempotence tests still pass.

### S-3 — Secret handling options  (M)
**Status: done (unreleased)** — `src/secrets.ts` rewrites the bundle before
`plan`, so adapters are not involved; `src/util/secret-values.ts` decides what
counts as a literal secret. Where a target documents no variable syntax, `env`
leaves the value out. Existing literals in a merged file are reported, never
deleted.
*Files:* `src/util/diagnostics.ts`, adapters' MCP/env plans, CLI.

- `--secrets=copy|env|strip` (default `copy`): `env` rewrites literal
  MCP env/header secrets to `${VAR}`/`${env:VAR}`/`{env:VAR}` per target
  syntax and prints a `.env`-style list of required variable names to stdout
  (masked in JSON); `strip` omits values with a diagnostic. `--report` never
  contains values (already true).
- Acceptance: each mode covered by sentinel-secret tests across all adapters
  and outputs (`--json`, `--report`, dry-run, written files).

### S-4 — Windows & cross-platform  (S–M)
**Status: implemented, not yet run on the real systems (unreleased)** — reserved
names and names that differ only in case (`src/util/portable-names.ts`,
`src/util/fs.ts`), CRLF as no drift, `--out` at a drive root, a warning for user
files in `%APPDATA%`. Simulated in `test/unit/cross-platform.test.ts`; the CI job
`test-native` runs the suite on `windows-latest` and `macos-latest`. Open: a
green first run, reading `%APPDATA%`, and PowerShell variants of hook commands.

- CI job on Windows: path separators, `.cmd` shims, chmod semantics for Cline
  hook scripts (skip/translate), CRLF preservation policy, `HOME` vs
  `USERPROFILE` for `--scope user`, shebang handling. Document behaviour.
- Acceptance: full test suite green on ubuntu + macos + windows in CI.

### C-6 — Chained conversion helper  (S)
**Status: done (v0.3)** — `--via` / `ConversionOptions.via` for `convert` and
`check`, in `src/chain.ts`; `Diagnostic.stage` names the step. Not a config file
key. Tests in `test/unit/via.test.ts`.
*Files:* `src/index.ts`, docs/CHAINING.md.

- `--via <harness>` explicitly runs A→B→C, merging both loss reports and
  labelling stage; warns about expected flattening (e.g. `via aider`).
- Acceptance: report clearly attributes each diagnostic to a stage.

### C-7 — Per-adapter generated conversion notes  (S)
**Status: done (unreleased), smaller than planned** — `npm run docs:notes`
(`scripts/docs-notes.ts`) writes the support matrix and one table of losses per
target from `explain` into both READMEs; `test/unit/docs-notes.test.ts` checks
them. File locations and history stay hand-written: `explain` cannot know them,
and all 182 pairs would be much longer than the notes they replace.

- Generate the "X → Y" conversion notes section in README from adapter
  capability metadata/diagnostics (single source of truth), so docs cannot
  drift from behaviour.

---

## P2 — v0.4: Coverage

### X-1 — Plugins / extension bundles as an artifact kind  (L)
- Define `Bundle`/`Plugin` IR (manifest, skills, commands, agents, hooks, MCP,
  marketplaces). Read at least Claude Code plugins (`.claude-plugin/plugin.json`,
  `commands/`, `agents/`, `skills/`, `hooks/`, `.mcp.json`), Copilot plugins /
  Agent Plugins 1.0 / legacy `plugin.json` + `marketplace.json`, Devin
  `.devin-plugin/plugin.json`, Gemini extensions (`gemini-extension.json`),
  Kiro Powers. Convert to targets that have plugin bundles; otherwise flatten to
  the target's standalone artifacts with diagnostics.
- Start with read + inspect + flatten-to-standalone for the three or four
  best-documented formats before attempting plugin-to-plugin emission.

### X-2 — Workflows  (M–L)
- Claude dynamic workflows (`.claude/workflows/*.js`): read metadata
  (`export const meta`), convert to skills/commands elsewhere with a clear
  "orchestration JS is not portable" diagnostic; optionally preserve as a
  skill with a script when `--copy-hook-scripts`-style copy is enabled.
- Kiro declarative workflows and legacy Windsurf/Cline workflows: finish
  read/write where format is stable, otherwise fall back to manual-only skills
  (already done for Windsurf/Cline).

### X-3 — Remaining harness-specific gaps  (M)
- Claude Code user-scope MCP (`~/.claude.json` `projects[...]` / user servers)
  read for `--scope user`.
- Cline agent profiles once an official schema is confirmed (currently
  UNVERIFIED and dropped).
- Zed profiles: evaluate whether persona/prompt can be represented; otherwise
  keep documented partial support.
- Gemini CLI policy TOML: add `commandRegex`/`argsPattern`/`priority` support
  as far as documented; Antigravity CLI follow-up research (Gemini CLI's
  consumer migration banner).

### X-4 — More harnesses  (M each)
Candidates, in rough order of value/effort (research first, then adapter +
fixture + unit tests — the matrix picks them up automatically):
1. **Devin CLI** vs Devin Desktop split (if formats diverge beyond `.devin/`).
2. **Qwen Code / Crush / Goose / Continue / Amp / Augment / Replit Agent** —
   pick based on user demand; many reuse AGENTS.md + skills + commands.
3. **Cursor legacy CLI `cli.json` permissions** if still relevant.
4. **Aider alternatives / aider workflows** (`load:` command files) optional.

### X-5 — Research refresh & independent verification  (S, recurring)
- Re-run the two-model research + reconciliation when a harness changes format
  (changelog watch). Track the UNVERIFIED items list (≈156 occurrences across
  `docs/research-final/` — 159 mentions, notably Windsurf 21, Cline 22, Codex 21,
  Kiro 15) and
  resolve the ones that affect converter behaviour; add a `docs/research-final/INDEX.md`
  with per-harness "last verified" dates.
- Re-run the audit prompt with an independent model (Opus) after the v0.2
  milestone, focusing on F-01 and the UNVERIFIED list.

---

## P3 — Ongoing: release engineering

### R-1 — Publishable package  (S)
**Delivered (2026-12-17 / 2026-12-18):** standalone binaries via
`bun build --compile` inside Docker for 6 targets (`linux-x64`,
`linux-x64-baseline`, `linux-arm64`, `darwin-arm64`, `darwin-x64`,
`windows-x64.exe`) with `SHA256SUMS`; compile-time version injection
(`src/version.ts`); **v0.2.0:** release archives (`harness-bridge-<target>.tar.gz`
and `.tar.xz` for Unix, `.zip` for Windows) with `SHA256SUMS` over the 11
archives, `scripts/install.sh` downloading/verifying/extracting the `.tar.gz`,
base-image digest pins in the Dockerfile (`sh scripts/docker.sh pins`),
MIT `LICENSE`, `README.es.md`; `CHANGELOG.md`; Docker-only dev pipeline;
tag-driven release workflow gated on reusable CI. See
[`docs/BUILDING.md`](BUILDING.md).

*Remaining:*
- `npm publish` workflow (tag-driven), `files` check, `npm pack --dry-run`
  test, provenance, semver policy (adapter output changes may need minor
  bumps) — the package is not published to npm yet.
- Code signing / notarization (macOS Gatekeeper, Windows SmartScreen) — needs
  a paid Apple Developer ID and a Windows signing identity (e.g. Azure Artifact
  Signing). SBOM. (~~SLSA provenance~~ — done in 0.2.1 via GitHub build
  provenance attestations.)
- Optional multi-arch GHCR Docker image; Homebrew tap / Scoop manifest.
- First real GitHub Release after pushing the repository to GitHub (no remote
  configured today).

### R-2 — CI  (S)
**Delivered (2026-12-17 / 2026-12-18):** GitHub Actions workflows under
`.github/workflows/`: `ci.yml` (Docker-based `test`, `bins` building all 6
targets once and uploading the single `harness-bridge-binaries` artifact,
`test-binary`, `smoke-linux`, and native `smoke-native` matrix on
Ubuntu/macOS/Windows; reusable via `workflow_call`) and `release.yml`
(tag `v*` → verify tag matches `package.json` → calls the full reusable CI
including native smoke → GitHub Release with the 11 archives, `SHA256SUMS`
and `install.sh`). BuildKit cache mounts for npm and Bun; digest-pinned base
images. See [`docs/BUILDING.md`](BUILDING.md).

*Remaining:*
- ~~First real CI run after pushing the repository to GitHub~~ — done
  2026-12-18: CI green on all jobs; `v0.2.0` released through the gated
  release workflow.
- CLI smoke on Node 24 for Ubuntu/macOS/Windows (tests currently run in the
  Linux Node 24 container; native jobs smoke the compiled binaries).
- Coverage report threshold (e.g. lines ≥ 80% on `src/ir`, `src/util`,
  adapters).

### R-3 — Lint/format  (S)
- Add Biome or ESLint + Prettier config (project currently has none), run in CI
  and pre-commit; enforce no `any`, no floating promises, import ordering.

### R-4 — Docs site / recipes  (S–M)
- `docs/recipes/` for common migrations (Claude Code → OpenCode, Claude Code →
  Cursor + Grok, Gemini CLI → Codex, Copilot → Claude Code), each with a worked
  before/after and the actual loss report; README quick-start links.

### R-5 — Performance & large repos  (S)
- Walk pruning (`node_modules`, `.git`, build dirs) and a benchmark on a large
  fixture tree; ensure conversions stay linear. Low priority today.

---

## Explicit non-goals (for now)

- **Live bidirectional sync / watch mode** with conflict resolution — only
  revisit after `W-2` (`check`) proves useful; syncing harness-native files is
  lossy in both directions.
- **Runtime hook translation** (auto-generating adapter shims that translate
  hook stdin/stdout JSON between harnesses) — high complexity, harness
  contracts change often; diagnostics + optional script copy (`C-4`) is the
  pragmatic stopping point.
- **Semantic rewriting of prompts** (LLM-assisted content adaptation) — the
  goal is syntax/format transformation; content quality stays the user's.
- **Deprecated harnesses**: Roo Code stays archived/read-write-with-warning;
  no new features for it.

---

## Open questions / decisions needed

1. Which harnesses matter most for `X-4` (e.g. Qwen Code, Continue, Amp,
   Devin CLI)? This drives research effort.
2. ~~Is a project config file (`W-1`) wanted, or are CLI flags enough?~~ Done:
   `.harness-bridge.json[c]`, data only.
3. Should `--expand-imports` (`C-2`) be opt-in only, or default for targets
   without imports?
4. Do we want npm publishing (`R-1`) and under what package name/scope?
5. ~~Is an independent-model audit pass (Opus after reset) required before v0.2
   is tagged?~~ Done: [`docs/AUDIT-OPUS.md`](AUDIT-OPUS.md) (2026-12-17);
   findings tracked in the status note above and in v0.2.0.

---

## Suggested order of work

1. `F-01` (skill fields) → `F-08`, `F-09` → `F-12` (tests) → tag v0.2.
2. `S-2` atomic writes, `S-1` JSONC preservation, `S-3` secrets modes → `W-1`
   config, `W-2` check/diff, `W-3` validation → `C-1`–`C-5` as capacity allows
   → tag v0.3.
3. `X-1` plugins IR (research spike first), `X-2` workflows, `X-5` research
   refresh + Opus audit, then `X-4` new harnesses one at a time → v0.4.
4. `R-1`–`R-3` can land in parallel with v0.2.
