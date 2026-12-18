# Audit — harness-bridge

> A later independent audit of the compiled binary is in [`AUDIT-OPUS.md`](AUDIT-OPUS.md).

- **Date:** 2026-12-17
- **Audited revision:** `b825dd0` (pre-audit HEAD), fixes committed on top (see §7)
- **Auditor:** the lead model (`nan/deepseek-v4-flash`, DeepSeek V4 Flash), finishing the audit originally delegated to `claude-agent/opus`. The Opus subagent hit its 5-hour usage limit before producing any output (`docs/AUDIT.md` did not exist), so this audit was carried out directly by the lead model. **It is therefore not an independent-model review** — that limitation is called out wherever it matters (notably §1.3, where the reconciler and the auditor are the same model family).
- **Method:** read the architecture, adapter code and tests; ran the built CLI on real conversions in both directions; inspected outputs by hand; verified the highest-impact research claims against the live official documentation; ran the full test suite (754 → 761 tests).
- **Out of scope / not done:** exhaustive line-by-line review of all ~19.9k lines of adapter source; full live re-verification of every harness format; conversion of real-world (non-fixture) repositories.

---

## 1. Executive summary

**Verdict: solid, usable, and honest about loss — ship-ready for the well-covered harnesses, with one field-level correctness bug (skill `paths`) and several rough edges worth fixing.**

| Area | Assessment |
|---|---|
| Research accuracy | **Strong.** Every high-impact claim I re-checked against live docs matched `docs/research-final/` (Claude Code `$0`/`$ARGUMENTS[N]` 0-based indexing, skill `paths`, OpenCode V2 `mcp.servers` + `permissions[]`, Codex TOML agents + hooks, Cursor/"Grok Build" `.mdc` rules and two surfaces, Copilot hook matcher & prompt-hook semantics, Roo archive, Windsurf→Devin). |
| Conversion correctness | **Good.** Manual inspection of 15+ real conversions found correct paths, keys, placeholders and schemas. One real field-level bug: Claude Code skill `paths` is dropped when converting to Cursor/Grok, which *do* support it (F-01). |
| Silent data loss | **None found** in spot checks. Every loss I observed had a diagnostic; the 196-pair matrix test enforces "present in target IR or covered by a diagnostic". |
| Safety | **Good.** Out-dir confinement, symlink refusal, no-overwrite without `--force`, preflighted merges, secret masking in dry-run/JSON/report/inspect all verified. Minor gaps listed (F-08–F-11). |
| Code quality & tests | **Good.** Strict TS, no `any`/`@ts-ignore`, no dead stub code, clean adapter interface, 761 tests including adversarial, idempotence, merge-safety and secret tests. |
| Coverage vs goal | **Strong for v1.** 14 targets, 8 artifact kinds. Plugins/extensions, JS workflows and some harness-specific declarative workflows are out of scope and documented. |

**Counts:** 13 findings (1 high, 5 medium, 5 low, 2 info). **6 fixed during this audit** (F-02 – F-07) with 7 new regression tests; 7 remain open (F-01, F-08 – F-13).

### Findings summary

| ID | Severity | Area | Status | Finding |
|---|---|---|---|---|
| F-01 | **High** | Conversion / IR | Open | Skill `paths` frontmatter is not in the IR; dropped Claude Code→Cursor/Grok with a factually wrong diagnostic ("not representable in cursor") |
| F-02 | Medium | Copilot hooks | **Fixed** | Prompt hooks emitted for `userPromptSubmitted` etc.; Copilot only supports prompt hooks on `sessionStart` |
| F-03 | Medium | Copilot hooks | **Fixed** | Hook matchers used agent-tool aliases (`execute`, `edit`) instead of hook runtime tool names (`bash`, `view`, `edit`, `apply_patch`) |
| F-04 | Medium | Claude permissions | **Fixed** | Canonical permission rules with no Claude equivalent were written verbatim (`*(*)`, `external_directory(*)`) |
| F-05 | Medium | CLI | **Fixed** | Nonexistent `--src` silently produced an empty "successful" conversion with exit 0 |
| F-06 | Medium | Hooks | **Fixed (warn)** | Hook scripts referenced by relative path (`.claude/hooks/lint.sh`) are not copied and no diagnostic mentioned it |
| F-07 | Low | Matchers | **Fixed** | `fromCanonicalMatcher` did not dedupe (`edit\|write` → Cursor `Write\|Write`) |
| F-08 | Low | Hooks | Open | Non-tool-event matchers (e.g. Claude `SessionStart` matcher `startup`) are emitted verbatim into Cursor/Copilot without a diagnostic |
| F-09 | Low | Permissions | Open | OpenCode agent permissions contain duplicate `edit` deny rules; `*(*)`-style residual risk in other adapters not exhaustively checked |
| F-10 | Low | Merging | Open (documented) | Merging pre-existing JSONC config drops comments; TOML/YAML merges rewrite formatting |
| F-11 | Low | Writer | Open | Writes are sequential after preflight; an IO failure mid-loop leaves a partial output (no rollback) |
| F-12 | Info | Tests | Open | Matrix loss check uses substring matching on diagnostic messages; presence is checked by name/body, field fidelity is covered by unit tests only |
| F-13 | Info | Coverage | Open (documented) | Plugins/extensions bundles, Claude dynamic workflows, Kiro workflows, nested/scoped edge features outside v1 |

---

## 2. Research accuracy (§1)

### 2.1 Spot checks against live official docs (all performed 2026-12-17)

| Claim in `docs/research-final/` | Live source checked | Result |
|---|---|---|
| Claude Code positional args: `$ARGUMENTS[N]` 0-based, `$0` = first, `\$` escapes | `code.claude.com/docs/en/skills.md` (grep of fetched markdown) | **Confirmed verbatim** (lines 508-510, 532, 538). The build's choice to map Claude `$0`→canonical `{{ARG:1}}` and OpenCode `$1`→`{{ARG:1}}` is right, and the spec's illustrative `$1` wording was correctly overridden by research-final. |
| Claude Code skills accept `paths` (glob list/string) | same doc, line 436 | **Confirmed** (this is the basis of F-01) |
| Claude Code memory/rules use `.claude/rules/` with `paths` | `code.claude.com/docs/en/memory.md` | **Confirmed** |
| OpenCode V2 uses `mcp.servers.<name>` (not names directly under `mcp`) and top-level ordered `permissions[]` with `{action, resource, effect}`, last match wins | `opencode.ai/docs/mcp-servers/`, `/permissions/` | **Confirmed verbatim** ("V2 does not place server names directly under mcp"; "The last matching rule wins") |
| OpenCode commands: `.opencode/commands/**.md`, `$ARGUMENTS`, `$1..$N`, `` !`cmd` ``, `@path` **not** expanded in stored templates | `opencode.ai/docs/commands/`, `/agents/` | **Confirmed verbatim** ("Stored templates do not expand @path") — the tool's readable-text fallback for `@path` → OpenCode is correct |
| Codex custom agents: `.codex/agents/<name>.toml` (project) / `~/.codex/agents/`, required `name`, `description`, `developer_instructions` | `learn.chatgpt.com/docs/agent-configuration/subagents` | **Confirmed** |
| Codex hooks: `hooks.json` with event → matcher group → handlers; `command` and `mcp_tool` supported, `prompt`/`agent` parsed but skipped | `learn.chatgpt.com/docs/hooks` | **Confirmed** |
| Cursor is now branded "Grok Build"; docs redirect to `docs.grok.com`; project rules must be `.mdc`, `.md` ignored by the rules system; Terminal UI reads `.grok/rules/*.md`, `.cursor/rules/*.md`, `.claude/rules/*.md` | `cursor.com/docs/context/rules` (HTTP 200 → `docs.grok.com/build/agents-window/rules`) | **Confirmed** |
| Copilot hooks: entry-level `matcher` is a full-match regex (`^(?:PATTERN)$`) on `toolName`; runtime tool names include `bash`, `view`, `create`, `edit`, `apply_patch`, `grep`, `rg`, `glob`; prompt hooks **only on `sessionStart`** (CLI, new sessions) | `docs.github.com/en/copilot/reference/hooks-reference` | **Confirmed** (F-02/F-03 were deviations of the adapter from this research, not research errors) |
| Roo Code repository archived | GitHub API `RooCodeInc/Roo-Code` → `archived: true`, `pushed_at 2026-05-15` | **Confirmed** |
| Windsurf docs now Devin | `docs.windsurf.com/windsurf/cascade/memories` → `docs.devin.ai/desktop/devin-local/customizations` | **Confirmed** |

The "Codex config/hooks" pages are hosted at `learn.chatgpt.com` (the `developers.openai.com/codex/agents` URL redirects there), matching the research citations.

### 2.2 Reconciliation bias

The DeepSeek-vs-Qwen reconciliation (`docs/comparison/`) was produced by DeepSeek subagents, and this audit was done by the same model family — a structural bias risk. Evidence available to judge it:

- On **every** claim I could check live, the DeepSeek research was right and, where Qwen disagreed, Qwen was wrong or silent (Claude `$0` indexing, OpenCode V2 schema, `@path`, Copilot hook tool names/prompt hooks).
- The reconciled comparison itself credits Qwen with a handful of correct additions and marks 6 items UNVERIFIED rather than forcing a winner, which is a positive sign.
- Residual risk: claims marked UNVERIFIED in `docs/research-final/` (e.g. Windsurf comma-separated globs, Kiro custom-agent inheritance, Cline agent profile schema) have not been independently confirmed; the tool handles most of them with explicit diagnostics or brace-pattern approximations.

**Conclusion:** no evidence of harmful bias; the research set is unusually well-cited and the surprising claims are real. An independent-model re-check of the UNVERIFIED list would be the only remaining step.

---

## 3. Conversion correctness (§2)

### 3.1 Manual conversion checks performed

For each pair, I converted `test/fixtures/<source>` through the built CLI and inspected the produced files by hand:

| Conversion | Result |
|---|---|
| claude-code → opencode | **Good.** `AGENTS.md`, nested `src/api/AGENTS.md` for glob-scoped rule, `.opencode/commands/review.md` with `$ARGUMENTS`/`$1`/`` !`git diff --stat` ``, skill `$0`→`$1`, MCP under `mcp.servers` with `timeout.execution`, ordered `permissions[]` (last-match-wins ordering preserved: broad allow first, deny last), agent tools→permission rules with leading deny-all. 50 diagnostics. |
| claude-code → cursor | **Good** after F-07. `.mdc` rules (alwaysApply/globs), commands→manual-only skills, research-agent `readonly` approximation, MCP without unsupported `type` field, hooks camelCase, permissions allowlists (`mcpAllowlist`, `terminalAllowlist`), all denials/asks reported dropped. |
| claude-code → copilot | **Good** after F-02/F-03. `.github/agents`, `.github/instructions/*.instructions.md` with `applyTo`, skills default (not prompts), `.mcp.json` with `mcpServers`, hooks camelCase with runtime-name matchers. |
| claude-code → gemini-cli | **Good.** TOML commands with `{{args}}`/`!{...}`/`@{...}`, agents with Gemini tool names, `mcpServers` with `httpUrl` vs `url` (SSE), hook arrays per event, policy TOML. |
| claude-code → codex | **Good.** `.codex/agents/*.toml`, `[mcp_servers.*]` with `http_headers`/`tool_timeout_sec`, `.codex/hooks.json`, `agents/openai.yaml` `policy.allow_implicit_invocation: false` for manual-only skill, `.rules` prefix rules. |
| claude-code → windsurf (Devin) / cline / kiro | **Good.** `.devin/` layout with `trigger`/`globs` (brace-combined with lossy diagnostic), `.devin/hooks.v1.json`, `.cline/hooks` executable scripts (mode 0755 verified), Cline MCP snippet + warning, Kiro steering/prompts/agents/hooks. |
| gemini-cli → opencode | **Good.** `@{docs/best-practices.md}` → readable "the contents of …" with lossy diagnostic (matches OpenCode's non-expansion of `@path`), TOML `prompt` → command body. |
| cursor → claude-code | **Good.** Four Cursor rule modes mapped: always→unscoped rule, globs→`paths`, manual/description-only→always-loaded with `lossy` diagnostics; `alwaysApply`/globs list handling correct. |
| opencode → claude-code | **Permissions now correct** after F-04 (`*(*)`/`external_directory(*)` dropped with diagnostics). Other artifacts good. |
| copilot / codex / windsurf / kiro → claude-code | **Good.** No errors; diagnostics enumerating every dropped field/transport. |

### 3.2 Findings

#### F-01 — High — Skill `paths` missing from the IR (open)

- **Where:** `src/ir/types.ts:132-143` (`Skill` has no `paths`); `src/adapters/claude-code.ts:333-345` (skill `paths` falls into `extra['claude-code']`), `:818-836` (plan never writes `paths`); `src/adapters/cursor.ts:11` and `src/adapters/grok.ts:10` (only preserved in `extra` for their own round-trip).
- **Evidence:** a Claude Code skill with `paths: ["src/**/*.ts"]` converted to Cursor produces:
  `warn/dropped [ts-only]: Field 'frontmatter.paths' from claude-code is not representable in cursor; dropped`
  and `.cursor/skills/ts-only/SKILL.md` has no `paths:` line. Both are wrong: Cursor Agents Window skills document `paths` (and Grok TUI too), and Claude Code skills document `paths` as well (live docs, line 436).
- **Impact:** the only path-scoped activation mechanism for skills is lost on the most natural conversions (Claude Code ↔ Cursor/Grok/Gemini-style path scoping), and the diagnostic misleads the user into thinking the target can't do it. Round-trips within one harness are unaffected.
- **Recommended fix:** add `paths?: string[]` to `Skill` (list-of-globs canonical form); read/write in `claude-code`, `cursor`, `grok`; every other adapter emits a `dropped` diagnostic when `skill.paths` is set; add a matrix assertion that a skill's `paths` survives Claude↔Cursor round trips. Also remove `frontmatter.paths` from the "not representable in cursor" generic path.

#### F-02 — Medium — Copilot prompt hooks on unsupported events (fixed)

- **Where:** `src/adapters/copilot.ts:1646-1656`.
- **Before:** a Claude `UserPromptSubmit` prompt hook was emitted as `"userPromptSubmitted": [{"type":"prompt", ...}]` in `.github/hooks/hooks.json` with no diagnostic. Live Copilot docs: "Prompt hooks … are only supported on `sessionStart`."
- **Fix:** drop prompt hooks for any event other than `sessionStart` with a `dropped` diagnostic. Regression test in `test/unit/audit-regressions.test.ts`.

#### F-03 — Medium — Copilot hook matcher vocabulary (fixed)

- **Where:** `src/ir/tools.ts` (new `registerMatcherMap` + dedupe), `src/adapters/copilot.ts:170-204`.
- **Before:** Claude `Bash` → matcher `execute`; Claude `Edit|Write` → `edit|Write` (mixed vocabulary, cannot match runtime names). Copilot hook docs: matcher is a full-match regex on `toolName` with runtime names `bash`, `powershell`, `view`, `create`, `edit`, `apply_patch`, `grep`, `rg`, `glob`, …; `execute`/`read` are custom-agent tool **aliases**, not hook tool names.
- **Fix:** a per-harness matcher map is consulted before the tool map (`bash`→`bash|powershell`, `read`→`view`, `edit`→`edit|apply_patch`, `write`→`create`, `grep`→`grep|rg`, …) and maps back to the same canonical tokens (round-trip verified). Unknown matcher strings (e.g. `permission_prompt`) still pass through untouched.

#### F-04 — Medium — Invalid Claude Code permission rules emitted (fixed)

- **Where:** `src/adapters/claude-code.ts:169-196`, `:1030-1040`.
- **Before:** OpenCode `{action:"*", resource:"*", effect:"allow"}` and `external_directory(*)` produced `"allow": ["*(*)"]`, `"ask": ["external_directory(*)"]` in `.claude/settings.json` (plus a `lossy` diagnostic). Those are not valid Claude Code permission rules (no such tools).
- **Fix:** canonical rules with no Claude Code tool mapping are now dropped with a `dropped` diagnostic naming the rule; only valid rules are written.
- **Residual risk (F-09):** I verified this only for the Claude Code target (the main destination in the matrix). Other adapters were not exhaustively checked for the same pass-through pattern.

#### F-05 — Medium — Nonexistent `--src` exited 0 (fixed)

- **Where:** `src/index.ts:63-69` (`convert`), `:190-196` (`readHarnessDetailed`).
- **Before:** `harness-bridge convert --from claude-code --to claude-code --src /nonexistent --out …` printed "0 diagnostic(s)" and exited 0.
- **Fix:** `convert`, `inspect` now throw `Source directory '<src>' does not exist or is not a directory` (CLI exit 1). `detect` still prints "(none)" by design.

#### F-06 — Medium — Hook scripts referenced by relative path (fixed with warning)

- **Where:** `src/index.ts:141-186`.
- **Problem:** Hook handlers keep their command string (e.g. `.claude/hooks/lint.sh`), but hook scripts are not part of the IR and are never copied. In the target harness the path usually does not exist, so the hook silently fails at runtime.
- **Fix (minimum viable):** `convert` now scans command hooks for tokens that resolve to existing files under the source tree and, for any target other than the source harness, adds a `lossy` diagnostic per referenced script: "hook scripts are not copied — copy it to the target (and adjust the path) so the hook keeps working". Same-harness conversions do not warn. The scripts themselves are still not copied (deliberate: they are harness-contract code — stdin/stdout formats differ — and copying them unchanged would be misleading). A future enhancement could copy them under `.harness-bridge/hooks/` and rewrite the command.

#### F-07 — Low — Matcher dedupe (fixed)

- **Where:** `src/ir/tools.ts:193-260`.
- **Before:** canonical `edit|write` → Cursor `Write|Write`. Now converted tokens are deduped preserving order (`Write`). Also applies to Copilot (`bash|bash` → `bash|powershell`… deduped per expansion).

#### F-08 — Low — Matcher leakage on non-tool events (open)

- **Where:** plan code of `copilot.ts` (`:1686`) and `cursor.ts` (`hooks.json` matcher emission); example: claude-code → copilot emits `"sessionStart": [{ "type": "http", "url": …, "matcher": "startup" }]`.
- **Problem:** `startup`/`resume`/`clear` are Claude `SessionStart` matcher values. Copilot/Cursor documents matcher semantics only for tool-event tool names or notification types; whether a matcher on `sessionStart` is ignored or drops the hook is unverified. Research marks matcher support on camelCase `preToolUse` as UNVERIFIED for Copilot; live docs now clearly document `matcher` on `preToolUse` as a `toolName` regex, and on `notification`, `permissionRequest`, `preCompact`, `subagentStart`.
- **Recommendation:** when the event has no documented matcher semantics in the target, drop the matcher (or the hook's matcher only) with a `lossy` diagnostic.

#### F-09 — Low — Residual permission issues (open)

- OpenCode agent permissions repeat the same `edit` deny rule twice (from `disallowedTools: Write, Edit` both collapsing onto `edit`). Harmless (idempotent deny) but noisy; dedupe canonical rules after mapping.
- Other adapters may pass unknown canonical permission rules through with only a `lossy` note, like Claude Code did (F-04). Worth a shared helper and a matrix check for "no emitted permission rule references an unmapped canonical tool".

#### F-10 — Low — Merge formatting loss (open, documented)

- Merging an existing `.jsonc` (`opencode.jsonc`, `.vscode/*.json`, Cursor JSONC files) parses JSONC but writes strict JSON without comments; TOML/YAML merges are re-serialized (formatting/key order may change). Unrelated keys survive (tested in `merge-safety.test.ts`). Documented in README; acceptable for v1, but users with commentary-heavy configs will notice.

#### F-11 — Low — No rollback on mid-write IO failure (open)

- `writePlannedFiles` preflights all conflicts/parse errors, then writes files one by one (`src/util/fs.ts:588-610`). A failure partway (disk full, permission) leaves a partially written output and returns the errors. No data corruption of unrelated files (only planned targets are touched, never outside `--out`, symlinks refused), but atomic/temp-file writes would be safer.

#### F-12 — Info — Test quality notes (open)

- `test/matrix.test.ts:28-30` `diagCovers` uses `d.message.includes(item)`, so a very short item name (e.g. `api`) could be "covered" by an unrelated diagnostic that happens to contain that substring. Low risk with current fixtures but stricter matching (item equality or word-boundary) would be better.
- The matrix proves each item is either present (by name, or body substring for instructions/rules) or diagnosed; it does not compare field-level fidelity (e.g. a skill losing `license` while still existing). Field-level behavior is covered by per-adapter unit tests and the round-trip tests.
- Positive notes: tests catch real bugs (the 5 stale phase-1 tests were replaced by meaningful registry tests; idempotence, merge-safety, malformed-input, path-adversarial, secret-leak and chained-conversion suites are substantive, not tautological). No `any`, `@ts-ignore`, or `eslint-disable` in `src/`.

#### F-13 — Info — Coverage gaps vs. the original goal (open, documented)

- **Not modelled:** plugin/extension bundles (Claude `.claude-plugin/plugin.json`, Copilot plugins, Devin plugins, Kiro Powers, Gemini extensions), Claude dynamic workflows (`.claude/workflows/*.js`), Kiro declarative workflows, MCP prompts, `extra` config such as OpenCode `policies`. README "Known limitations" and `docs/CHAINING.md` are honest about this; `policies` and other config extras are preserved only on same-harness round-trips.
- **Harness-specific:** Claude Code user-scope MCP (`~/.claude.json`) is not read; `.claude/workflows` is not read; Cursor Terminal UI `cli.json` legacy permissions are intentionally ignored.
- For "instructions, skills, prompts and other harness artifacts" (the user's goal) this is a good v1: 14 targets (12 active + archived Roo Code + generic AGENTS.md), 8 artifact kinds, explicit diagnostics for everything not supported.

---

## 4. Silent data loss (§3)

I looked specifically for artifacts, fields or hooks that disappear without any diagnostic while inspecting the conversions in §3.1 and the diagnostic logs of 9 forward + 7 reverse conversions.

- **No silent loss found.** Every dropped/approximated feature I observed had a matching diagnostic with the item name.
- Structural guarantee: the matrix test (`test/matrix.test.ts:42-129`) iterates all 196 source×target pairs and fails if any instruction, rule, skill, command, agent, MCP server, hook (with per-lost-hook counting) or permission rule is neither present in the target re-read nor covered by a diagnostic.
- Caveats: F-12 (substring matching in `diagCovers`, field-level fidelity not asserted by the matrix) and F-01 (the drop *is* diagnosed, but the diagnostic is wrong about Cursor/Grok support).

---

## 5. Safety (§4)

Verified by reading `src/util/fs.ts` and `src/util/diagnostics.ts`, by the test suite (`fs.test.ts`, `secrets.test.ts`, `adversarial-path.test.ts`, `idempotence.test.ts`, `merge-safety.test.ts`), and by CLI spot checks:

| Property | Result |
|---|---|
| Out-dir confinement | **Holds.** Path segments with `..`, absolute paths, drive prefixes and NUL are rejected (`resolveOutputPath`); symlink targets are refused and ancestor symlinks outside `--out` are detected via realpath before writing. |
| No overwrite without `--force` | **Holds.** Non-merge existing targets produce conflicts and nothing is written; shared config files (`merge: 'json'/'toml'/'yaml'/'append-md'`) merge instead of clobbering; malformed existing config → conflict unless `--force`. |
| Idempotence | **Holds.** Re-running with `--force` is byte-stable; `append-md` no-ops if the block is already at the end; `read:` lists and `.roomodes` `customModes` merge by identity. |
| Secrets | **Holds in all outputs I checked.** `inspect` and `convert --json` returned 0 occurrences of the fixture secret sentinels; `maskSecrets`/`maskPlannedContent` cover JSON, TOML, YAML, Markdown frontmatter in dry-run/JSON previews; report says secrets are excluded; `secrets.test.ts` runs 196 pair checks. Secrets are still copied verbatim into target config files (intended). |
| `--scope user` | Reads from `$HOME` (verified with a fake HOME: `.claude/CLAUDE.md`, rules, commands), writes strictly under `--out` (`.config/opencode/...`), global-only snippets under `harness-bridge-out/<target>/`. |
| File modes | Cline hook scripts written `0o755` (verified in tests). |
| CLI exit codes | `0` success (even with warnings), `1` errors (missing src now included, F-05), `2` bad usage. `--out` pointing at a file is reported per-file with exit 1 (stdout, not stderr — cosmetic). |
| Partial write on IO failure | F-11 (low). |

---

## 6. Code quality & architecture (§5)

- **Strengths:** strict TypeScript with zero `any`/`@ts-ignore`; clean `Adapter` contract with pure `plan()`; shared helpers (`common.ts`, `placeholders.ts`, `tools.ts`, `events.ts`) with a documented registration mechanism (`docs/ADAPTER_GUIDE.md`); all-or-nothing conflict preflight; structured diagnostics with stable codes; honest README with a generated-looking support matrix that matches `harness-bridge list`.
- **Complexity:** adapters are large (1.2k–1.7k lines each; ~19.9k lines total) with repeated frontmatter/read-write boilerplate. It is navigable and consistent, but a second generation of shared helpers (markdown-frontmatter document adapter, MCP-map helpers) would cut duplication and reduce drift between adapters (the `paths` gap in F-01 is an example of a field that each adapter handled ad hoc).
- **CLI UX:** clear help text, useful dry-run plan + grouped loss report, per-target reports. Minor: stream interleaving of "Report written" vs plan output; errors during writing surface as per-file ERROR lines.
- **Docs:** `docs/ARCHITECTURE.md` matches the implementation apart from documented deviations (Claude `$0`-based indexing vs the spec's illustrative `$1`; OpenCode `@path` not expanded; `extra` on Bundle; matcher maps added by this audit — not yet documented in ADAPTER_GUIDE, see §7).

---

## 7. Changes made during this audit

Committed on top of `b825dd0` (see `git log`):

1. `src/ir/tools.ts` — `registerMatcherMap`, matcher conversion consults matcher maps, dedupe in both directions.
2. `src/adapters/copilot.ts` — Copilot hook-matcher map (runtime tool names), drop prompt hooks outside `sessionStart` with diagnostic; updated 3 unit-test expectations that encoded the old (wrong) output.
3. `src/adapters/claude-code.ts` — drop canonical permission rules with no Claude Code tool mapping instead of emitting invalid rules.
4. `src/index.ts` — missing source directory check in `convert`/`readHarnessDetailed`; hook-script reference diagnostics for cross-harness conversions.
5. `test/unit/audit-regressions.test.ts` — 7 regression tests covering F-02 – F-07.
6. `docs/AUDIT.md` — this report.

Test suite after changes: **761 passed / 30 files**, typecheck clean, `npm run build` OK.

## 8. Prioritized remaining work

1. **F-01 (High):** add `Skill.paths` to the IR and wire `claude-code`, `cursor`, `grok`; diagnose it elsewhere; correct the Cursor diagnostic text.
2. **F-08 / F-09 (Low):** stop emitting matchers on events where the target does not document them (with diagnostic); dedupe mapped permission rules; audit other adapters for unknown-tool pass-through.
3. **F-12 (Info):** tighten matrix diagnostics matching and add field-level spot assertions for skills (license, paths, allowed-tools) and MCP (timeout, headers).
4. **Docs:** mention `registerMatcherMap` in `docs/ADAPTER_GUIDE.md`.
5. Optional: copy referenced hook scripts into an output side-folder and rewrite commands; atomic temp-file writes; JSONC-preserving merges.
6. If an independent-model review is still wanted, re-run the audit prompt with Opus after the usage limit resets, focusing on F-01's fix and the UNVERIFIED research list.
