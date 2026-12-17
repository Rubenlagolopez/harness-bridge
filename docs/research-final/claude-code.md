# Claude Code (Anthropic) — Authoritative Harness Artifact Reference

> Merged and verified: **2026-12-17**. Sources are Anthropic's official Claude Code documentation under `https://code.claude.com/docs/en/` (fetched as Markdown `.md` page variants). Docs describe Claude Code **v2.1.x**; version gates are called out where relevant. Items not confirmed against a fetched page are marked **UNVERIFIED**.
> This file supersedes both `docs/research/claude-code.md` and `docs/research-qwen/claude-code.md`; discrepancies are resolved in `docs/comparison/claude-code.md`.

## 1. Overview & documentation URLs

Claude Code is Anthropic's terminal/IDE/desktop coding agent. Its customization surface is split between **plain Markdown context** (`CLAUDE.md`, `.claude/rules/`, skills, legacy commands, subagents, JS workflows) and **JSON configuration** (`settings*.json`, `.mcp.json`, hooks, permissions, plugin manifests/marketplaces).

| Topic | Official URL |
|---|---|
| Docs index | https://code.claude.com/docs/llms.txt |
| Extension overview / precedence | https://code.claude.com/docs/en/features-overview |
| Memory, `CLAUDE.md`, `AGENTS.md`, auto memory, `.claude/rules/` | https://code.claude.com/docs/en/memory |
| Skills (includes legacy custom commands) | https://code.claude.com/docs/en/skills |
| Subagents | https://code.claude.com/docs/en/sub-agents |
| Dynamic workflows | https://code.claude.com/docs/en/workflows |
| MCP | https://code.claude.com/docs/en/mcp |
| Hooks reference / guide | https://code.claude.com/docs/en/hooks , https://code.claude.com/docs/en/hooks-guide |
| Settings files / precedence | https://code.claude.com/docs/en/settings |
| All settings keys | https://code.claude.com/docs/en/settings-reference |
| Permissions | https://code.claude.com/docs/en/permissions |
| Tools reference | https://code.claude.com/docs/en/tools-reference |
| `.claude` directory reference | https://code.claude.com/docs/en/claude-directory |
| Model configuration | https://code.claude.com/docs/en/model-config |
| Plugins overview / components | https://code.claude.com/docs/en/plugins/overview , https://code.claude.com/docs/en/plugins/components |
| Plugin manifest / components | https://code.claude.com/docs/en/plugins/manifest-reference |
| Marketplace reference | https://code.claude.com/docs/en/plugins/marketplace-reference |
| Managed settings | https://code.claude.com/docs/en/managed-settings |

High-level precedence for name collisions:

- `CLAUDE.md` and hooks: **all apply**; conflicts are not resolved deterministically.
- Same-named skills: **enterprise > personal > project**; a skill beats a `.claude/commands/` file of the same name.
- Same-named subagents: **managed > `--agents` CLI > project `.claude/agents/` > user `~/.claude/agents/` > plugin**.
- Same-named MCP servers: **local > project > user > plugin > claude.ai connector**; managed `managedMcpServers` ranks above all; whole entry wins, fields are not merged.

Sources: https://code.claude.com/docs/en/features-overview , https://code.claude.com/docs/en/skills , https://code.claude.com/docs/en/sub-agents , https://code.claude.com/docs/en/mcp

---

## 2. Artifact kind 1 — Project/global instructions & memory (`CLAUDE.md`)

### 2.1 Locations

Load order is broadest scope → most specific; all discovered files are **concatenated into context, not overridden**.

| Scope | Path | Notes |
|---|---|---|
| Managed policy | macOS `/Library/Application Support/ClaudeCode/CLAUDE.md`; Linux/WSL `/etc/claude-code/CLAUDE.md`; Windows `C:\Program Files\ClaudeCode\CLAUDE.md` | Org-wide; cannot be excluded with `claudeMdExcludes`; managed setting `claudeMd` can hold inline content instead. |
| User | `~/.claude/CLAUDE.md` (or `CLAUDE.md` in `CLAUDE_CONFIG_DIR`) | Every project for this user. |
| Project | `./CLAUDE.md` or `./.claude/CLAUDE.md` | Team-shared, version-controlled. |
| Local (private project) | `./CLAUDE.local.md` | Loaded alongside `CLAUDE.md` at the same directory (after it); intended for `.gitignore`. |
| Parent directories | `CLAUDE.md` / `CLAUDE.local.md` in ancestors up to (not including) filesystem root | Loaded at launch, highest directory first. |
| Subdirectories | `CLAUDE.md` / `CLAUDE.local.md` below cwd | Loaded **on demand** when Claude reads/writes/edits a file there. |
| Auto memory | `~/.claude/projects/<project>/memory/MEMORY.md` + topic files | Written by Claude; not hand-authored instructions. |
| Additional dirs | `CLAUDE.md` / `.claude/CLAUDE.md` / `CLAUDE.local.md` / `.claude/rules/*.md` in `--add-dir` dirs | Loaded only when `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`; `paths`-scoped rules from added dirs are excluded. |

Sources: https://code.claude.com/docs/en/memory , https://code.claude.com/docs/en/claude-directory

### 2.2 Format, imports, ordering

- **Plain Markdown**, no required frontmatter/schema.
- **Imports**: `@path/to/file` anywhere in a memory file expands the imported file into context. Relative paths resolve relative to the importing file. Recursive imports allowed to **max depth 4 hops**. Paths with spaces need backslash-escaped spaces; quoted paths are not imported; imports in code spans/fences are skipped. On Windows use forward slashes.
- External imports (resolving outside the working directory, e.g. `@~/.claude/my-project-instructions.md`) trigger a one-time approval dialog; declining disables them.
- Load order: managed → user → ancestor project files (highest dir → cwd) → at each directory `CLAUDE.md` then `CLAUDE.local.md`. On-demand subdirectory files load later.
- Ordering is context order, **not hard precedence**: conflicting instructions may be followed arbitrarily.
- `claudeMdExcludes` (any settings scope; arrays merge) excludes files by absolute-path glob; cannot exclude managed `CLAUDE.md`.
- Block-level HTML comments (`<!-- ... -->`) are stripped before injection (preserved inside code blocks).
- **Argument placeholders**: none. `@` is import syntax, not a placeholder.

Source: https://code.claude.com/docs/en/memory

### 2.3 `AGENTS.md` interoperability

- Requires **v2.1.277+** (improved in v2.1.281+).
- Default mode `claude-md-or-agents-md`: if cwd or any ancestor has `CLAUDE.md`, `.claude/CLAUDE.md`, or `CLAUDE.local.md`, Claude reads those and **does not read `AGENTS.md`**. If none exist, it reads `AGENTS.md` and `.claude/AGENTS.md` from cwd and ancestors. `AGENTS.local.md`, `AGENTS.override.md`, and `.agents/` are **not read**.
- "Project instructions" (`/config`) values: `claude-md-or-agents-md` (default), `claude-md-and-agents-md`, `claude-md`, `managed-only`.
- Also settable via `pluginConfigs["cc-plugin-agents-md@builtin"].options.instructionFiles` in user/managed/`--settings` (ignored in project/local settings).
- `@path` imports inside `AGENTS.md` work; `claudeMdExcludes` applies.
- Common patterns: `CLAUDE.md` containing `@AGENTS.md` then Claude-specific notes, or symlink `CLAUDE.md -> AGENTS.md` (Edit/Write refuse to write through symlinks).

Source: https://code.claude.com/docs/en/memory#agents-md

### 2.4 Auto memory (Claude-authored)

- Enabled by default in local sessions; toggle via `/memory` (writes `autoMemoryEnabled` to `~/.claude/settings.json`). Disable with `"autoMemoryEnabled": false` or `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`.
- Per-project storage: `~/.claude/projects/<project>/memory/` with `MEMORY.md` index plus topic files.
- First **200 lines or 25 KB** of `MEMORY.md`, whichever comes first, load at session start; topic files load on demand.
- Memory notes may carry frontmatter `type` ∈ `user` | `feedback` | `project` | `reference`; if Claude writes frontmatter, Claude Code records a `modified` ISO-8601 timestamp.
- `autoMemoryDirectory` setting relocates storage (absolute or `~/...`); when supplied by project/local settings Claude loads/saves no memory from that directory.
- Subagent memory (`memory: user|project|local`): user `~/.claude/agent-memory/<agent>/`, project `.claude/agent-memory/<agent>/`, local `.claude/agent-memory-local/<agent>/`.

Source: https://code.claude.com/docs/en/memory#auto-memory , https://code.claude.com/docs/en/sub-agents

### 2.5 Example

```markdown
@AGENTS.md

## Claude Code

- Use 2-space indentation.
- Run `npm test` before committing.
- API handlers live in `src/api/handlers/`.
```

### 2.6 Size limits

- Recommended **under 200 lines** per `CLAUDE.md`; longer files reduce adherence (guideline only).
- Hard skip: a `CLAUDE.md` over **4 MiB** is skipped.
- Startup warning in `/status`: starts at **40,000 characters per file** with a 200K context window (also warns when combined startup files exceed a limit).
- Files loaded on demand (subdirectory `CLAUDE.md`, subdirectory `.claude/rules/*.md`, path-scoped rules in project/user `.claude/rules/`): truncated per file at **40,000 chars** (200K context), **200,000 chars** on 1M-context Opus 4.6/Sonnet 4.6, **150,000 chars** on later 1M models; remainder replaced by a note telling Claude to read the rest.

Source: https://code.claude.com/docs/en/memory

### 2.7 Not supported

- No frontmatter schema for `CLAUDE.md`/`MEMORY.md` instructions (frontmatter is content except Claude's own auto-memory metadata).
- `AGENTS.override.md`, `AGENTS.local.md`, `.agents/` discovery are not supported by Claude Code.
- No automatic monorepo exclusion beyond `claudeMdExcludes`; no override semantics beyond ordering.

---

## 3. Artifact kind 2 — Scoped/conditional rules (`.claude/rules/`)

### 3.1 Locations

| Scope | Path | Load behavior |
|---|---|---|
| Project rules | `.claude/rules/**/*.md` recursively | Rules without `paths` load at launch with the same priority as `.claude/CLAUDE.md`; rules with `paths` load when matching files are read/written/edited. |
| User rules | `~/.claude/rules/**/*.md` (or `$CLAUDE_CONFIG_DIR/rules/`) | Load before project rules; apply to every project. |
| Managed org rules | `.claude/rules/` under the managed settings directory | **UNVERIFIED** — not shown with an explicit example in the fetched rules section. |
| Additional dirs | `.claude/rules/*.md` in `--add-dir` dirs | Only with `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`; `paths`-scoped rules from added dirs excluded. |

Source: https://code.claude.com/docs/en/memory#organize-rules-with-claude/rules/

### 3.2 Format/schema

- Markdown with optional YAML frontmatter between `---` markers.
- **Only frontmatter field read: `paths`** (optional; YAML list or comma-separated string of glob patterns). Any other field is silently ignored; invalid YAML means the whole rule loads as unscoped; frontmatter stripped before context injection.
- No `description`, `globs`, `alwaysApply`, `priority` recognized.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `paths` | `string[]` or comma-separated `string` | No | Glob patterns scoping the rule to matching files. Absent/empty → always loaded at launch. |

### 3.3 Example (from docs)

```markdown
---
paths:
  - "src/api/**/*.ts"
---

# API Development Rules

- All API endpoints must include input validation
- Use the standard error response format
- Include OpenAPI documentation comments
```

### 3.4 Loading, matching, precedence, limits

- Path-scoped rules load when Claude uses **Read, Write, or Edit** on a matching file, or runs a Bash command that counts as a read (e.g. `cat`, `head` on a single file).
- Patterns relative to the rule's base directory: project rules → directory containing `.claude/`; user rules → session primary working directory.
- Glob semantics: `**/*.ts`, `src/**/*`, `*.md`, `/*.md` (direct children only), `src/components/*.tsx`. `[` begins a bracket expression; invalid bracket pattern matches nothing while other patterns still work (escape literal `[` as `'photos \[2024/**'`).
- Brace-expansion budget per rule's whole `paths` list: **1,000 expanded patterns and 4 MiB**; patterns without braces don't count.
- Project and user rules do not override each other; conflicts may resolve arbitrarily. Unscoped rules load with same priority as `.claude/CLAUDE.md`; user rules load before project rules.
- Symlinks inside `.claude/rules/` are followed; a symlink whose target is outside the working directory needs external-import approval and then only unscoped rules load. Network paths (UNC, `/net`, `/Network`) are not loaded.
- Rules reload on demand and after compaction; use hooks/permissions for enforcement.

Source: https://code.claude.com/docs/en/memory#path-specific-rules

### 3.5 Not supported

- No rule-specific `description`, `globs`, `alwaysApply`, `trigger`, or `priority`.
- No glob-scoped hooks or permissions in rule files.
- No official `AGENTS.md` nested path-rule equivalent.

---

## 4. Artifact kind 3 — Skills (`SKILL.md`)

### 4.1 Locations

| Scope | Path | Loads in |
|---|---|---|
| Enterprise | `.claude/skills/<skill-name>/SKILL.md` in managed settings directory (e.g. `/etc/claude-code/.claude/skills/...`) | All users on deployed machines. |
| Personal | `~/.claude/skills/<skill-name>/SKILL.md` | All your projects on the machine. |
| Project | `.claude/skills/<skill-name>/SKILL.md` | Repository sessions; discovered from cwd and parents up to repo root. |
| Nested | `<subdir>/.claude/skills/<skill-name>/SKILL.md` | Sessions started in/below `<subdir>`, or loaded on demand when Claude works on files there; invoked as `/subdir:name` on clash. |
| Additional dir | `<added>/.claude/skills/...` | Session; same-name clash gets `/dir:name` prefix (v2.1.309+). |
| Plugin | `<plugin>/skills/<skill-name>/SKILL.md` or a single root `SKILL.md` | Wherever plugin is enabled; namespaced `/plugin-name:skill-name`. |
| claude.ai sync | `~/.claude/skills/synced/` + account-enabled skills | Cloud/Cowork/terminal sessions signed in with claude.ai account. |
| Legacy commands | `.claude/commands/**/*.md`, `~/.claude/commands/**/*.md` | Still work as single-file skills; command name is relative path with `:` separators. |

Skill folders may be symlinked; reserved folder names `synced` and `anthropic-skills` (and `anthropic-skills:*`). Sources: https://code.claude.com/docs/en/skills#choose-where-skills-load , https://code.claude.com/docs/en/skills#how-a-skill-gets-its-command-name

### 4.2 Format & frontmatter schema

`SKILL.md` is Markdown with YAML frontmatter; frontmatter is parsed only if the opening `---` is the **first line**. Malformed YAML → skill still loads with no metadata; unknown fields ignored. **All fields optional**; only `description` is recommended. Boolean fields accept `true/false`, `yes/no`, `on/off`, `1/0` case-insensitively. Field names are lowercase hyphenated except `when_to_use`.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string | No | Command name shown in `/` menu; defaults to directory name. In plugin skills sets final segment after plugin prefix. |
| `description` | string | Recommended | What + when; used for auto-invocation. If omitted, first non-empty Markdown line is used. Combined with `when_to_use`, truncated at **1,536 chars** in listing (cap configurable via `skillListingMaxDescChars`). |
| `when_to_use` | string | No | Extra trigger phrases appended to `description`; counts toward 1,536-char cap. |
| `argument-hint` | string | No | Autocomplete hint, e.g. `[issue-number]`. |
| `arguments` | space-separated `string` or `string[]` | No | Declares named positional args for `$name` substitution, mapped in order. |
| `disable-model-invocation` | boolean | No | `true` = only user can invoke; removes description from context; blocks subagent preload and scheduled-task invocation. Default `false`. |
| `user-invocable` | boolean | No | `false` = only Claude can invoke; hidden from `/` menu. Default `true`. |
| `allowed-tools` | space/comma-separated `string` or `string[]` | No | Permission-rule strings pre-approved while skill invoked; grant clears after the turn in main conversation. E.g. `Read Grep`, `Bash(git add *) Bash(git commit *)`. |
| `disallowed-tools` | space/comma-separated `string` or `string[]` | No | Tools denied while skill active (rest of invoking turn, or forked subagent's lifetime). |
| `model` | string | No | Model for the turn when invoked with `/name`; accepts `/model` values (`opus`, `sonnet`, `haiku`, `fable`, full model ID) or `inherit`. With `context: fork`, sets forked subagent's model. |
| `effort` | `low\|medium\|high\|xhigh\|max` | No | Effort for rest of turn (or forked subagent). Overrides session effort but not `CLAUDE_CODE_EFFORT_LEVEL`. |
| `context` | `fork` | No | Runs skill in a forked subagent context (fresh context; not a conversation fork). |
| `agent` | string | No | Subagent type for `context: fork` (`Explore`, `Plan`, `general-purpose`, or custom agent); default `general-purpose`. |
| `background` | boolean | No | Only with `context: fork`; `false` waits for result in invoking turn. Default `true`. |
| `hooks` | YAML map (event → matcher groups) | No | Hook definitions in same shape as settings; active while skill invoked / in subagent. `once: true` honored only here. |
| `paths` | `string[]` or comma-separated `string` | No | Glob patterns activating skill only for matching files (same format as rules, relative to primary working dir). Not accepted in `.claude/commands/` files. |
| `shell` | `bash` or `powershell` | No | Shell for `` !`command` `` and ```` ```! ```` blocks. Default `bash` (or `powershell` on Windows without Git Bash). |
| `metadata` | YAML map | No | Free-form; Claude Code doesn't act on it; non-map dropped. |
| `license` | string | No | Agent Skills spec field; accepted, not acted on. |
| `compatibility` | string (≤500 chars) | No | Agent Skills spec field; accepted, not acted on. |

Portability note: claude.ai uploads / Skills API / `package_skill.py` accept only `name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools`; other fields cause a hard validation error. Source: https://code.claude.com/docs/en/skills#frontmatter-reference

### 4.3 String substitutions / placeholders

| Placeholder | Expands to |
|---|---|
| `$ARGUMENTS` | Full argument string as typed. If invoked with args and no placeholder receives them, Claude Code appends `ARGUMENTS: <value>` to skill content. |
| `$ARGUMENTS[N]` | 0-based positional argument (`$ARGUMENTS[0]` = first). Indexed placeholders use shell-style quoting; missing indexed placeholder stays literal text. |
| `$N` | Shorthand for `$ARGUMENTS[N]`: `$0` = first, `$1` = second. |
| `$name` | Named argument from `arguments` frontmatter, in order; missing named arg expands to empty string. |
| `${CLAUDE_SESSION_ID}` | Current session ID. |
| `${CLAUDE_EFFORT}` | Current effort level. |
| `${CLAUDE_SKILL_DIR}` | Directory containing skill's `SKILL.md` (substituted in body and Bash rules in `allowed-tools`). |
| `${CLAUDE_PROJECT_DIR}` | Directory session started in (body + Bash `allowed-tools`). |
| `${CLAUDE_PLUGIN_ROOT}` | Plugin install directory; plugin skills only (body + `allowed-tools`). |
| `${CLAUDE_PLUGIN_DATA}` | Plugin persistent data dir; plugin skills only. |

- Escape literal `$` before a digit/`ARGUMENTS`/declared name with a single backslash (`\$1.00`).
- Values inserted from arguments are not re-expanded. `${CLAUDE_*}` vars are substituted after argument insertion.

Sources: https://code.claude.com/docs/en/skills#available-string-substitutions , https://code.claude.com/docs/en/skills#pass-arguments-to-skills

### 4.4 Dynamic context & supporting files

- **Inline shell injection**: `` !`command` `` at line start or after whitespace runs the command **before** content is sent; output replaces the placeholder. Multi-line form: fenced block opened with ```` ```! ````. Runs via Bash tool (2-minute default timeout); failing command aborts invocation (exit 1 tolerated for search/compare commands). Permission checks apply (no interactive prompt during rendering); denied/unapproved commands abort unless pre-approved via `allowed-tools` or in auto mode. Disable with `"disableSkillShellExecution": true`.
- **Supporting files**: arbitrary files in skill directory; Claude reads them on demand. Keep `SKILL.md` under **500 lines** (recommendation, not enforced).
- **`context: fork`**: runs skill body as prompt of a new agent of type `agent`; full skill content loaded; parent conversation history not visible.
- **Hooks in skills**: run only after invocation; removed on `/clear`, `/resume`, or exit, or sooner with `once: true`; limits per source max **1,024 hooks** and **16,384 matcher chars** (v2.1.304+).
- **Content lifecycle**: rendered skill stays in conversation; auto-compaction retains most recent invocation per skill, first 5,000 tokens each, total 25,000-token budget.

### 4.5 Examples (from docs)

```markdown
---
description: Summarizes uncommitted changes and flags anything risky. Use when the user asks what changed, wants a commit message, or asks to review their diff.
---

## Current changes

!`git diff HEAD`

## Instructions

Summarize the changes above in two or three bullet points, then list any risks you notice.
```

```markdown
---
name: fix-issue
description: Fix a GitHub issue
disable-model-invocation: true
---

Fix GitHub issue $ARGUMENTS following our coding standards.
```

### 4.6 Precedence, discovery, limits

- Same name: **enterprise > personal > project**; skill beats `.claude/commands/` file; local skill replaces bundled skill of same name unless reserved; plugin skills namespaced and coexist.
- Nested skill with same directory name as root: both available; `/deploy` runs root, `/apps/web:deploy` runs nested.
- Additional-dir clash gets `<dir>:<skill>` prefix (v2.1.309+).
- Plugin skill command name `/plugin:name`; bare `/name` also invokes unless taken. `skills` manifest paths are additive to default `skills/`.
- Live reload for `~/.claude/skills/`, project `.claude/skills/`, `--add-dir` `.claude/skills/`.
- `skillOverrides`: map skill name → `"on" | "name-only" | "user-invocable-only" | "off"` (not plugin marketplace skills).
- `description` + `when_to_use` truncated at **1,536 chars** per skill. Skill listing character budget defaults to **1% of model context window** (`skillListingBudgetFraction`, e.g. `0.02` = 2%); overflow drops descriptions starting with least-used skills; `SLASH_COMMAND_TOOL_CHAR_BUDGET` sets fixed char count.
- No documented hard cap on skill body size (**UNVERIFIED**); compaction retention 5,000 tokens/skill, 25,000 total.

### 4.7 Not supported

- No `name` or `paths` frontmatter in legacy `.claude/commands/*.md`.
- MCP-server-provided skills (v2.1.331+) ignore `allowed-tools`, `disallowed-tools`, `hooks`, `model`, `effort`, `context`, `agent`, `background`, `shell`, `paths`, `metadata`, `!` commands, `@` file references, and `${CLAUDE_PROJECT_DIR}`/`${CLAUDE_SESSION_ID}` substitution.

---

## 5. Artifact kind 4 — Custom commands, workflows, MCP prompts

### 5.1 Custom slash commands (legacy, merged into skills)

- **Status**: merged into skills. Existing `.claude/commands/` files keep working; Claude can invoke them without the user typing the command unless `disable-model-invocation: true` is added.
- Locations: `.claude/commands/**/*.md` (project), `~/.claude/commands/**/*.md` (user), `commands/` inside plugins. Nested paths become colon-namespaced commands: `.claude/commands/frontend/component.md` → `/frontend:component`; plugin `commands/db/migrate.md` → `/my-plugin:db:migrate`.
- Format: Markdown + optional YAML frontmatter; **same fields as skills except `name` and `paths`** (do not put `name`/`paths`; command name comes from filename/path).
- Placeholders: same as skills (`$ARGUMENTS`, `$ARGUMENTS[N]`, `$N`, named `$name`, `${CLAUDE_*}`, shell injection `` !`cmd` ``, ```` ```! ```` blocks).
- Precedence: a skill beats a command file of the same name.
- Migration: move `.claude/commands/deploy.md` → `.claude/skills/deploy/SKILL.md` to add supporting files.
- Source: https://code.claude.com/docs/en/skills , https://code.claude.com/docs/en/plugins/components#commands

Example:

```markdown
---
description: Deploy to production
argument-hint: [environment]
disable-model-invocation: true
---
Deploy branch $ARGUMENTS to the target environment after running tests.
```

### 5.2 Dynamic workflows (JavaScript orchestration)

- JavaScript scripts orchestrating subagents in the background. Available on paid plans, Anthropic API, Bedrock, Google Cloud Agent Platform, Microsoft Foundry; Pro users enable via `/config`.
- Locations: `.claude/workflows/*.js` (project; loaded from every `.claude/workflows/` between cwd and repo root, **closest wins**), `~/.claude/workflows/*.js` (personal, or under `CLAUDE_CONFIG_DIR`), `<plugin>/workflows/*.js` (plugin; command `/plugin:meta.name`). Saved via `/workflows` or written by Claude.
- File format: ES module JS with `export const meta = { name, description }` as **first statement**, plain literal only (non-literal drops `/<name>` from autocomplete). Optional `meta.phases` titles must match `phase()` titles. Top-level `await`; runtime globals/functions: `agent(prompt, { schema, label })`, `pipeline(list, fn)`, `parallel(tasks)`, `phase(title)`, `log(msg)`, global `args` (undefined if omitted).
- `Date.now()`, `Math.random()`, and no-arg `new Date()` throw inside scripts (deterministic replay).
- `agent()` resolves to `null` if stopped/failed; `schema` returns validated JSON (max 5 validation attempts, env `MAX_STRUCTURED_OUTPUT_RETRIES`). Limit: up to **4,096 items** in a single `parallel()`/`pipeline()` call.
- Invocation: saved workflow runs as `/<name>`. Input passed via `args`.
- Precedence: project workflow beats personal; repo closest to cwd wins; plugin workflows namespaced.
- Limits: no explicit file-size limit documented (**UNVERIFIED**); tool calls obey permissions/sandbox.
- Example from docs:

```javascript
export const meta = {
  name: 'audit-routes',
  description: 'Audit every route handler for missing auth checks',
}

const found = await agent('List every .ts file under src/routes/.', {
  schema: { type: 'object', required: ['files'], properties: { files: { type: 'array', items: { type: 'string' } } } },
})

const audits = await pipeline(found.files, file =>
  agent(`Audit ${file} for missing authentication checks.`, { label: file }),
)

return audits.filter(Boolean)
```

- Source: https://code.claude.com/docs/en/workflows , https://code.claude.com/docs/en/plugins/components

### 5.3 MCP prompts as commands (not authored files)

- MCP servers can expose prompts that appear as `/servername:promptname (MCP)` or run as `/mcp__servername__promptname`; arguments are space-separated and parsed by declared parameters; result injected into conversation. Server name chars outside `[A-Za-z0-9_-]` become `_`. Server named `anthropic-skills` prompts are hidden.
- Source: https://code.claude.com/docs/en/mcp#use-mcp-prompts-as-commands

### 5.4 Not supported

- No project-scoped prompt files outside `.claude/commands/`/skills; no `{{args}}` template engine.
- No declarative workflow format (workflows are imperative JS).

---

## 6. Artifact kind 5 — Subagents

### 6.1 Locations & priority

| Location | Scope | Priority |
|---|---|---|
| Managed settings `.claude/agents/` | Org-wide | 1 (highest) |
| `--agents '<json>'` or JSON file in `-p` mode | Current session | 2 |
| `.claude/agents/**/*.md` | Project; ancestors walked to repo root; closest to cwd wins | 3 |
| `~/.claude/agents/**/*.md` | All your projects | 4 |
| Plugin `agents/**/*.md` | Where plugin enabled; scoped `<plugin>:<subpath>:<name>` | 5 (lowest) |

Directories scanned **recursively**; identity is frontmatter `name` only (subfolder doesn't change name in project/user scopes; **does** add colon segments in plugin scopes). `--add-dir` directories also contribute `.claude/agents/` (restart needed after edits). Source: https://code.claude.com/docs/en/sub-agents#choose-the-subagent-scope , https://code.claude.com/docs/en/plugins/components#agents

### 6.2 Format & frontmatter schema

Markdown + YAML frontmatter; body = system prompt (replaces Claude Code system prompt). `name` and `description` required for project/user/managed agents. Missing `name` → file treated as documentation; missing `description` or invalid `name`/YAML → skipped. Fields camelCase; unknown fields ignored.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string (≤256 chars, no `:`, not starting `-`) | Yes | Unique identifier; passed to `SubagentStart` hooks as `agent_type`; filename need not match. |
| `description` | string | Yes | When Claude should delegate. |
| `tools` | comma-separated string or `string[]` | No | Tool names allowed (e.g. `Read, Grep, Glob`). Omit = inherits all subagent tools. No valid tool → launch error. Does not preload skills (use `skills`). |
| `disallowedTools` | same as `tools` | No | Deny list removed from inherited/specified tools; `Bash(git push *)` removes the whole tool. |
| `model` | `sonnet`, `opus`, `haiku`, `fable`, full model ID (e.g. `claude-opus-5-5`), or `inherit` | No | Model; omitted → per-invocation > definition > `CLAUDE_CODE_SUBAGENT_MODEL` > parent. |
| `permissionMode` | `default`, `acceptEdits`, `auto`, `dontAsk`, `bypassPermissions`, `plan`, or `manual` (alias for `default`) | No | Permission mode; ignored for plugin subagents. |
| `maxTurns` | integer | No | Max agentic turns (output marked partial; resumable). |
| `autoCompactWindow` | integer ≥ 100000 | No | Lower auto-compact token window (v2.1.296+). |
| `skills` | `string[]` | No | Skills fully preloaded into subagent context at startup (up to first 32 names). |
| `mcpServers` | array of configured server names and/or inline server definitions keyed by name | No | Adds MCP servers to inherited ones; ignored for plugin subagents. |
| `hooks` | YAML hook config map | No | Lifecycle hooks scoped to subagent; ignored for plugin subagents. |
| `memory` | `user`, `project`, or `local` | No | Enables persistent memory scope. |
| `background` | boolean | No | `true` keeps subagent in background even when Claude asks to wait; custom subagents from main conversation default to background. |
| `omitClaudeMd` | boolean | No | `true` starts without user/project/local CLAUDE.md (managed policy still loads; ignored when agent runs as main session agent, v2.1.271+). |
| `effort` | `low`, `medium`, `high`, `xhigh`, `max` | No | Effort when subagent active (overrides session, not env var). |
| `isolation` | `worktree` | No | Runs in temporary git worktree copy. |
| `color` | `red`, `blue`, `green`, `yellow`, `purple`, `orange`, `pink`, `cyan` | No | Display color. |
| `initialPrompt` | string | No | Auto-submitted first user turn when agent runs as main session agent via `--agent`/`agent` setting; ignored for plugin subagents. |
| `experimental` | map; `cacheTtl: 5m\|1h` | No | Prompt cache TTL for this subagent (v2.1.248+); read only from subagent files. |

Plugin subagent supported fields: `name`, `description`, `model`, `effort`, `maxTurns`, `autoCompactWindow`, `tools`, `disallowedTools`, `skills`, `memory`, `background`, `omitClaudeMd`, `isolation`, `color`, `experimental.cacheTtl`. **Ignored**: `permissionMode`, `hooks`, `mcpServers`, `initialPrompt`. Source: https://code.claude.com/docs/en/plugins/components#agents

`--agents` JSON mode: top-level keys = agent names; value object accepts `prompt` (system prompt; may be empty) plus `description`, `tools`, `disallowedTools`, `model`, `permissionMode`, `mcpServers`, `hooks`, `maxTurns`, `autoCompactWindow`, `skills`, `initialPrompt`, `memory`, `effort`, `background`, `omitClaudeMd`, `isolation`. **`color` and `experimental` ignored** in JSON mode.

### 6.3 Examples (from docs)

```markdown
---
name: code-reviewer
description: Reviews code for quality and best practices
tools: Read, Glob, Grep
model: sonnet
---

You are a code reviewer. When invoked, analyze the code and provide
specific, actionable feedback on quality, security, and best practices.
```

```json
{
  "code-reviewer": {
    "description": "Expert code reviewer. Use proactively after code changes.",
    "prompt": "You are a senior code reviewer. Focus on code quality, security, and best practices.",
    "tools": ["Read", "Grep", "Glob", "Bash"],
    "model": "sonnet"
  }
}
```

### 6.4 Invocation, precedence, limits

- Auto-delegation via `description`; explicit via natural language or `@agent-<name>` / `@agent-<plugin>:<name>`.
- Built-ins: `Explore`, `Plan`, `general-purpose`, `claude` (default for background sessions), `statusline-setup`, `claude-code-guide`, `web-fetch`. Explore/Plan omit CLAUDE.md and git status; include Bash + MCP; exclude Edit/Write/NotebookEdit. Disable all with `permissions.deny: ["Agent"]`; specific with `Agent(Explore)`.
- Hook frontmatter in subagent runs only while subagent runs; `Stop` → `SubagentStop` on completion. Project subagent hooks require workspace trust acceptance.
- Precedence on same name: managed > `--agents` > project > user > plugin; in project tree closest `.claude/agents/` wins; two files same directory same name → only one loads (`/doctor` detects).
- Combined descriptions of non-built-in subagents over **15,000 tokens** triggers a warning.
- `name` max 256 chars; no `:` or leading `-`; `autoCompactWindow` min 100000.

---

## 7. Artifact kind 6 — MCP servers

### 7.1 Scopes & files

| Scope | Storage | Shared | Loads in |
|---|---|---|---|
| Local (default for `claude mcp add`) | `~/.claude.json` under `projects["/path/to/project"].mcpServers` | No | Current project only |
| Project | `.mcp.json` at project root | Yes | Current project; interactive sessions prompt for approval |
| User | `~/.claude.json` (user-scope key) | No | All your projects |
| Plugin | `<plugin>/.mcp.json` and/or inline `mcpServers` in `.claude-plugin/plugin.json` | With plugin | Where plugin enabled; server shown as `plugin:<plugin>:<server>`, tools `mcp__plugin_<plugin>_<server>__<tool>` |
| Managed | managed settings `managedMcpServers`, `allowedMcpServers`/`deniedMcpServers`, managed config files | Org | Per org policy |

### 7.2 Schema

Top-level wrapper: `{ "mcpServers": { "<name>": <entry> } }`. Plugin root `.mcp.json` may omit wrapper and put server names at top level.

| Field | Type | Applies to | Meaning |
|---|---|---|---|
| `type` | `"stdio"`, `"http"` (alias `"streamable-http"`), `"sse"`, `"ws"` | all | Transport. **Entry with `url` but no `type` is skipped as an error**; no `type` is read as stdio. `sdk` only valid for in-process SDK host servers, skipped in `.mcp.json`/`~/.claude.json`/settings. `sse` deprecated; HTTP recommended. |
| `command` | string | stdio | Executable to spawn. |
| `args` | `string[]` | stdio | Arguments. |
| `env` | `map<string,string>` | stdio | Environment variables. |
| `url` | string | http/sse/ws | Endpoint. |
| `headers` | `map<string,string>` | http/sse/ws | Static HTTP headers. |
| `headersHelper` | string (shell command) | http/sse/ws | Command run at connect time; prints JSON object of headers merged into outgoing headers. Project/local scope requires workspace trust. |
| `oauth` | object | http/sse (remote) | Optional OAuth config: `clientId`, `callbackPort`, `authServerMetadataUrl`, `scopes` (space-separated string). Omitted = automatic OAuth discovery/DCR. Client secret is passed via CLI `--client-secret`, not stored in the JSON object. |
| `timeout` | integer ms | any | Per-server tool-call timeout (overrides `MCP_TOOL_TIMEOUT`; min 1000; for remote also startup response timeout above default 60 s). |
| `alwaysLoad` | boolean | any | If `true`, all tools load upfront regardless of tool-search deferral. |

- Environment expansion in `.mcp.json` applies to `command`, `args`, `env`, `url`, `headers`: `${VAR}` and `${VAR:-default}`. Unset variable without default stays literal + warning. Credential env vars (e.g. `ANTHROPIC_API_KEY`, cloud creds, `HTTPS_PROXY`, `NPM_TOKEN`) read as empty in remote `url`/`headers`.
- Local scope example:

```json
{
  "projects": {
    "/path/to/your/project": {
      "mcpServers": {
        "stripe": { "type": "http", "url": "https://mcp.stripe.com" }
      }
    }
  }
}
```

- `.mcp.json` example from docs:

```json
{
  "mcpServers": {
    "api-server": {
      "type": "http",
      "url": "${API_BASE_URL:-https://api.example.com}/mcp",
      "headers": { "Authorization": "Bearer ${API_KEY}" }
    }
  }
}
```

- Stdio via `claude mcp add-json`: `{"type":"stdio","command":"/path/to/weather-cli","args":["--api-key","abc123"],"env":{"CACHE_DIR":"/tmp"}}`.

### 7.3 Precedence, merge, discovery

- Duplicate server name: **local > project > user > plugin > claude.ai connectors**; whole entry from highest-precedence source, **no field-level merge**. `managedMcpServers` ranks above all. Plugins/connectors deduplicated by endpoint (URL/command); URL normalization ignores scheme/host case, default port, trailing slash.
- Project `.mcp.json` servers require approval in interactive sessions; reset with `claude mcp reset-project-choices`. `enableAllProjectMcpServers`, `enabledMcpjsonServers`, `disabledMcpjsonServers` control approvals/rejections; `disabledMcpjsonServers` blocks in every mode.
- `claude -p`, Agent SDK, cloud sessions cannot prompt so load project servers without asking (unless `--strict-mcp-config`, etc.).
- Plugin servers connect/disconnect with plugin enable/disable; `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`, `${CLAUDE_PROJECT_DIR}` substituted in `command`, `args`, `env`, `url`, `headers`, `headersHelper`.
- MCP features: tools, resources via `@server:protocol://resource/path`, prompts as `/mcp__server__prompt`, MCP skills (v2.1.331+), tasks, elicitation, channels, tool search (deferred by default), server instructions at session start.
- Naming: tools `mcp__<server>__<tool>` (chars outside `A-Za-z0-9_-` become `_`); plugin servers `mcp__plugin_<plugin>_<server>__<tool>`. Hook matchers must use `.*` suffix to match all tools of a server (`mcp__memory__.*`).

### 7.4 Not supported / caveats

- SSE deprecated; WebSocket only via JSON config (`claude mcp add --transport` doesn't accept `ws`).
- No `sdk` server in `.mcp.json`/settings.
- Entry with `url` and missing `type` rejected.
- Permission rules on `mcp__` servers cannot have parentheses specifiers in settings (skipped as invalid rule).

---

## 8. Artifact kind 7 — Hooks

### 8.1 Locations

| Location | Scope | Shareable |
|---|---|---|
| `~/.claude/settings.json` | All your projects | No |
| `.claude/settings.json` | Single project | Yes |
| `.claude/settings.local.json` | Single project | No |
| Managed policy settings | Organization-wide | Admin-controlled |
| Plugin `hooks/hooks.json` (or `hooks` field in `plugin.json`) | While plugin enabled | Yes |
| Skill frontmatter `hooks` | Once skill invoked until exit/`/clear`/`/resume` (or `once: true`) | Yes |
| Subagent frontmatter `hooks` | While that subagent runs | Yes |

Hooks from settings/plugins still run inside subagents (tool events fire with `agent_id`, `agent_type`). Identical handler in multiple settings files runs once; plugin/skill copies remain separate.

### 8.2 Configuration schema

Three nested levels: `hooks.<Event>[ { matcher, hooks: [ <handler> ] } ]`.

- Matcher group:
  - `matcher` (string, optional): `"*"`, `""`, or omitted = all. Otherwise if only letters/digits/`_`/`-`/spaces/`,`/`|` it is exact string or `|`/`,`-separated exact list; otherwise an **unanchored JavaScript regex** (`RegExp.prototype.test`). `FileChanged`/`StopFailure` support only `_`, digits, letters, `|` for alternatives (hyphen/space/comma keeps regex path).
  - Handlers run in parallel for a matching event.
- Handler common fields:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `type` | `"command"`, `"http"`, `"mcp_tool"`, `"prompt"`, `"agent"` | Yes | Handler kind. |
| `if` | string (one permission rule e.g. `Bash(git *)`, `Edit(*.ts)`) | No | Extra filter; evaluated only on `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, `PermissionDenied`, `PreSkillShellCommand`; on other events a handler with `if` does not run. Exactly one rule; no boolean/list syntax. |
| `timeout` | number (seconds) | No | Cancel timeout; defaults vary by event; async hooks supported. |
| `statusMessage` | string | No | Spinner text while running. |
| `once` | boolean | No | Removes hook after first successful run; honored **only** in skill frontmatter. |

- Handler type-specific fields:

| Type | Fields |
|---|---|
| `command` | `command` (required; shell command, or executable when `args` present), `args` (`string[]`; exec form, no shell), `async` (bool; background), `asyncRewake` (bool; background + wake Claude on exit 2), `shell` (`bash`\|`powershell`; ignored with `args`), `onFailure` (`"continue"`\|`"block"`; v2.1.295+). |
| `http` | `url` (required; POST JSON input), `headers` (map, supports `$VAR`/`${VAR}` only for names in `allowedEnvVars`), `allowedEnvVars` (`string[]`), `onFailure`. |
| `mcp_tool` | `server` (required; configured MCP server name; plugin server as `plugin:<plugin>:<server>`), `tool` (required), `input` (object; string values support `${path}` substitution from hook JSON input), `onFailure`. |
| `prompt` | `prompt` (required; `$ARGUMENTS` = hook input JSON), `model` (optional; defaults to background model). Single-turn model evaluation returning JSON. |
| `agent` | Same `prompt`/`model`; experimental subagent verifier that can use Read/Grep/Glob before returning decision. |

### 8.3 Events (35; matcher target in parentheses)

`SessionStart` (startup/resume/clear/compact/fork), `Setup` (init/maintenance), `InstructionsLoaded` (load reason), `UserPromptSubmit`, `UserPromptExpansion` (command name), `PreSkillShellCommand` (Bash/PowerShell), `MessageDisplay`, `PreToolUse` (tool name), `PermissionRequest` (tool name), `PostToolUse` (tool name), `PostToolUseFailure` (tool name), `PostToolBatch`, `PermissionDenied` (tool name), `Notification` (type), `SubagentStart`/`SubagentStop` (agent type), `TaskCreated`, `TaskCompleted`, `Stop`, `StopFailure` (error type), `Interrupt` (source), `TeammateIdle`, `ConfigChange` (config source), `CwdChanged`, `DirectoryAdded`, `FileChanged` (literal filenames), `WorktreeCreate`, `WorktreeRemove`, `PreCompact`/`PostCompact` (`manual`|`auto`), `PreModelSwitch`/`PostModelSwitch` (canonical model name), `SessionEnd` (reason), `Elicitation`/`ElicitationResult` (MCP server name).

Source: https://code.claude.com/docs/en/hooks#matcher-patterns , https://code.claude.com/docs/en/hooks#hook-events

### 8.4 Input / output contract

- Command hooks receive event JSON on stdin; common fields: `session_id`, `prompt_id` (after first user input), `transcript_path`, `cwd`, `scratchpad_dir` (v2.1.257+), `permission_mode` (not all events; `"manual"` arrives as `"default"`), `effort.level` (some events), `hook_event_name`, plus `agent_id`/`agent_type` inside subagents/teammates; event-specific fields e.g. PreToolUse `tool_name`, `tool_input`, `tool_use_id`.
- Exit codes: `0` success (JSON output applied); `2` blocking error (stderr becomes reason); other = non-blocking error. Some events differ (e.g. `WorktreeCreate` any non-zero fails).
- JSON output (stdout, exit 0): universal fields `continue` (bool), `stopReason`, `suppressOutput` (parsed, no effect), `systemMessage`, `terminalSequence` (allowlisted OSC/BEL only); nested `hookSpecificOutput` requiring `hookEventName`.
  - `PreToolUse`: `permissionDecision` ∈ `allow`/`deny`/`ask`/`defer`, `permissionDecisionReason`, `updatedInput`, `additionalContext`.
  - `PermissionRequest`: `hookSpecificOutput.decision.behavior` (`allow`/`deny`), optional `updatedInput`/permission updates.
  - Top-level `decision: "block"` + `reason` for `UserPromptSubmit`, `UserPromptExpansion`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `Stop`, `SubagentStop`, `ConfigChange`, `PreCompact`; `PostToolUse` supports `updatedToolOutput`; `SessionStart`/`SubagentStart`/`PostModelSwitch` accept `hookSpecificOutput.additionalContext` (SessionStart also `initialUserMessage`, `watchPaths`, `sessionTitle`, `reloadSkills`); several events have no decision control (`Setup`, `Notification`, `SessionEnd`, `PostCompact`, `InstructionsLoaded`, `StopFailure`, `Interrupt`, `CwdChanged`, `DirectoryAdded`, `FileChanged`).
- Output string caps: `additionalContext`, `systemMessage`, `initialUserMessage`, and plain stdout capped at **10,000 chars each**; overflow saved to file with path + ≤2,000-char preview.
- PreToolUse can block with exit 2 or `permissionDecision: "deny"`; `"allow"` skips prompt but deny/ask permission rules still win. HTTP hooks POST JSON input; MCP tool hooks read a single text content item containing JSON output; `isError: true` non-blocking unless `onFailure: "block"`.
- Hooks disabled with `"disableAllHooks": true` (managed hooks only disableable from managed settings); `allowManagedHooksOnly` restricts non-managed hooks; `allowedHttpHookUrls`, `httpHookAllowedEnvVars` limit HTTP hooks.

### 8.5 Examples (from docs)

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [
          { "type": "command", "command": "/path/to/lint-check.sh" }
        ]
      }
    ]
  }
}
```

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "if": "Bash(rm *)",
            "command": "${CLAUDE_PROJECT_DIR}/.claude/hooks/block-rm.sh",
            "args": []
          }
        ]
      }
    ]
  }
}
```

### 8.6 Limits / notes

- Permission rules (`deny` > `ask` > `allow`) still apply around hooks (`PreToolUse` hook allow cannot bypass deny/ask rules; project/skill/subagent hook allow ignored in auto mode from v2.1.345).
- `async` / `asyncRewake` hooks run in background; `Interrupt` ignores async.
- `prompt`/`agent` hooks concurrency cap: 12 at once for >12 prompt/agent hooks on one event.
- Skill hook limits: 1,024 hooks + 16,384 matcher chars per skill source.
- Placeholders in hook commands: `${CLAUDE_PROJECT_DIR}`, `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`; plugin exec-form hooks also substitute `${user_config.*}` (rejected in shell-form commands).

---

## 9. Artifact kind 8 — Permissions & settings

### 9.1 Settings files & precedence

Strict JSON (no comments/trailing commas). Optional `$schema`: `https://json.schemastore.org/claude-code-settings.json` (schema may lag releases). Files: `~/.claude/settings.json` (user), `.claude/settings.json` (shared project), `.claude/settings.local.json` (local project; auto-gitignored when Claude writes it; in git repo kept at repo root), managed `managed-settings.json` + MDM/server-managed; `--settings <file-or-json>` per session; `~/.claude.json` holds global config/account/trust/MCP (not general settings).

Precedence (highest first): **managed settings > command line `--settings` > `.claude/settings.local.json` > `.claude/settings.json` > `~/.claude/settings.json`**. For most keys higher level replaces lower. **List keys merge** across files (e.g. `permissions.allow`); exceptions include `fallbackModel` (whole value), `modelPicker`, managed `availableModels`, per-model `modelSettings`; some security keys honor stricter values from lower scopes. Key-specific flags/env vars can override regardless of file level. Project allow rules and `additionalDirectories` wait for workspace trust; deny/ask apply immediately.

### 9.2 Permissions schema

| Field | Type | Meaning |
|---|---|---|
| `allow` | `string[]` rule strings | Auto-approve matching tool uses. |
| `ask` | `string[]` rule strings | Force prompt even in approving modes; in `dontAsk` matched calls denied. |
| `deny` | `string[]` rule strings | Block matching uses; bare tool/glob removes tool from context; also excludes matching files from discovery/search. |
| `additionalDirectories` | `string[]` paths | Extra working directories. |
| `defaultMode` | `"default"`/`"manual"`, `"acceptEdits"`, `"plan"`, `"auto"`, `"dontAsk"`, `"bypassPermissions"` | Starting permission mode. **`auto` and `bypassPermissions` ignored from project/local settings**; set in user/managed or CLI flag. |
| `disableBypassPermissionsMode` | `"disable"` | Blocks `bypassPermissions` and ignores agent `permissionMode: bypassPermissions`. |
| `denyInsteadOfPrompting` | boolean | Auto-deny anything that would prompt (user/managed/`--settings` only, v2.1.319+). |
| `blockReadsOutsideWorkingDirectories` | boolean | File tools refuse reads outside working dirs in every mode. |
| `blockWritesOutsideWorkingDirectories` | boolean | Write/Edit/NotebookEdit refuse writes outside working dirs in every mode. |

- Rule syntax: `Tool` or `Tool(specifier)`: `Bash(npm run *)`, `Bash(git commit *)`, `Read(./.env)`, `Read(./secrets/**)`, `Edit(/src/**)`, `WebFetch(domain:example.com)`, `Skill(deploy *)`, `Agent(Explore)`, `mcp__github__get_*`, `Cd(~/code/**)`.
- Evaluation order: **deny → ask → allow**; first match wins, specificity irrelevant. Bare `Bash`/`Bash(*)` deny removes tool. Tool-name globs allowed for deny/ask (`"*"`, `"mcp__*"`); allow globs only after literal `mcp__<server>__` prefix.
- Parameter rules for deny/ask: `Tool(param:value)` on top-level input fields (`Agent(model:opus)`, `Bash(run_in_background:true)`); not allowed for primary content fields (`command`, `file_path`, `path`, `url`); not allowed on `mcp__` rules in settings (skipped).
- Modes: `default` (Manual) prompts before edits/shell/network; `acceptEdits` auto-accepts edits and common filesystem commands in working dirs; `plan` read/explore, no normal edits; `auto` background classifier reviews shell/network/other; `dontAsk` auto-denies anything that would prompt; `bypassPermissions` skips prompts except actions no mode auto-approves (protected paths `.git`, `.claude` still skipped in bypass prompts).
- `PreToolUse`/`PermissionRequest` hooks can add allow/deny/ask; deny/ask rules always evaluated; blocking hook exit 2 stops before rules.

### 9.3 Example settings

```json
{
  "$schema": "https://json.schemastore.org/claude-code-settings.json",
  "permissions": {
    "allow": ["Bash(npm run *)", "Bash(git commit *)"],
    "ask": ["Bash(git push *)"],
    "deny": ["Read(./.env)", "Read(./.env.*)", "Read(./secrets/**)", "Bash(curl *)"],
    "defaultMode": "acceptEdits",
    "additionalDirectories": ["../docs/"]
  }
}
```

### 9.4 Other relevant settings keys

| Key | Type | Purpose |
|---|---|---|
| `model` | string | Default model (alias or full ID). |
| `effortLevel` | string (`low`…`max`) | Default effort. |
| `env` | map<string,string> | Env vars for sessions/subprocesses. |
| `hooks` | object | Hook configuration (§8). |
| `permissions` | object | §9.2. |
| `sandbox` | object | Bash sandbox: `enabled`, `failIfUnavailable`, `autoAllowBashIfSandboxed`, `excludedCommands`, `allowUnsandboxedCommands`, `filesystem.*`, `network.*`, `credentials.*`, etc. |
| `autoMemoryEnabled` | boolean | Auto memory toggle. |
| `autoMemoryDirectory` | string path | Override memory dir (absolute or `~/...`). |
| `claudeMd` | string | Managed-settings-only inline managed CLAUDE.md content. |
| `claudeMdExcludes` | string[] globs | Exclude memory/rules files. |
| `disableAllHooks` | boolean | Disable non-managed hooks. |
| `allowManagedHooksOnly` | boolean | Managed-only setting restricting hooks. |
| `allowedHttpHookUrls` | string[] | HTTP hook URL allowlist. |
| `httpHookAllowedEnvVars` | string[] | Env vars allowed in HTTP hook headers. |
| `disableBundledSkills` | boolean | Turn off bundled skills/workflows. |
| `skillOverrides` | map<string, `"on"\|"name-only"\|"user-invocable-only"\|"off"`> | Per-skill visibility. |
| `disableSkillShellExecution` | boolean | Block `` !`cmd` `` in skills/commands. |
| `enabledPlugins` | map<`"plugin@marketplace"`, boolean> | Enable/disable plugins per scope. |
| `extraKnownMarketplaces` | map<name, `{source: {...}, autoUpdate?: boolean}`> | Register marketplaces; alias `additionalMarketplaces`. |
| `pluginConfigs` | map | Stored non-sensitive `userConfig` answers. |
| `strictKnownMarketplaces` | array | Managed allowlist of marketplace sources. |
| `statusLine`, `outputStyle`, `language`, `cleanupPeriodDays`, `includeGitInstructions`, `attribution`, `autoCompactWindow`, `defaultShell` | various | See settings index. |

Full key index: https://code.claude.com/docs/en/settings-reference

### 9.5 Caveats

- `permissions.defaultMode: "auto"` and `"bypassPermissions"` do not take effect from project/local settings (v2.1.257+).
- JSON comments are syntax errors in Claude settings (strict JSON).
- Permission rules are not OS sandbox enforcement; Bash deny patterns can be bypassed by shell wrappers; use sandbox for OS-level enforcement.

---

## 10. Artifact kind 9 — Plugins & marketplaces

### 10.1 Plugin directory layout

A plugin is a directory with optional manifest `.claude-plugin/plugin.json` (only `name` required; without manifest Claude loads standard layout and takes name from marketplace entry/dir). Components at plugin root (not inside `.claude-plugin/`):

```text
my-plugin/
├── .claude-plugin/plugin.json
├── skills/<skill>/SKILL.md         # or root SKILL.md single skill
├── commands/<name>.md              # legacy commands
├── agents/<name>.md                # recursive; subfolders become :segments
├── hooks/hooks.json                # hook config
├── .mcp.json                       # MCP servers
├── .lsp.json                       # LSP servers
├── output-styles/<name>.md
├── workflows/<name>.js
├── themes/<slug>.json
├── monitors/monitors.json
├── evals/...
└── bin/                            # executables added to PATH while enabled
```

Source: https://code.claude.com/docs/en/plugins/components

### 10.2 `.claude-plugin/plugin.json` fields

| Field | Type | Meaning |
|---|---|---|
| `$schema` | string URL | Schema URL; ignored at load. |
| `name` | string | Required; kebab-case; no spaces, `@`, `:`, path separators, control/bidi chars. Reserved prefixes include `claude-`, `anthropic-`, `anthropics-`, `cc-plugin-`. |
| `displayName` | string | UI name; marketplace entry `displayName` wins. |
| `version` | string | Pins plugin version until changed (not validated semver); marketplace entry `version` loses to manifest. |
| `description` | string | Short UI explanation. |
| `author` | `{name (required), email?, url?}` | Author metadata. |
| `homepage` | string URL | Must parse as URL. |
| `repository` | string URL | Not validated. |
| `license` | string | SPDX id. |
| `keywords` | string[] | Tags. |
| `metadata` | object | Free-form; ignored by Claude Code. |
| `icon`, `documentationUrl`, `supportUrl`, `privacyPolicyUrl`, `termsOfServiceUrl` | string | Directory-listing fields; **Claude Code ignores them at load time**. |
| `defaultEnabled` | boolean | Start enabled when not set in `enabledPlugins`; default `true`. |
| `engines` | `{ "claude-code": "<semver range>" }` | Supported Claude Code versions; requires v2.1.323+. Versions v2.0.15–v2.1.75 reject the manifest with `Unrecognized key` if present — omit for compatibility with those versions. |
| `dependencies` | array of string or `{name, marketplace?, version?}` | Plugin dependencies. |
| `network` | `{ hosts: string[] }` | Declarative hosts reached (validation only; does not allow/block). v2.1.328+. |
| `userConfig` | map<string, option> | Prompted config when enabled. Option strict fields: `type` (`string\|number\|boolean\|directory\|file`), `title` (required), `description` (required), `required?`, `default?`, `options?`, `multiple?`, `sensitive?`, `min?`, `max?`. |
| `types` | path | `.d.ts` for mods API types. |
| `channels` | array<object> | Message channels bound to MCP servers. |
| `skills` | path or path[] | Additional skill directories (**adds** to default `skills/`). |
| `commands` | path, path[], or object map `{name: {source?, content?, description?}}` | **Replaces** default `commands/` scan; supports inline content. |
| `agents` | path or path[] | Agent `.md` files (no directories); **replaces** default `agents/` scan. |
| `hooks` | path, object, or array | **Merges** with `hooks/hooks.json`. |
| `mcpServers` | path/URL, object, or array | `.json` files, `.mcpb`/`.dxt` bundles, URLs, or inline configs; **merges** with `.mcp.json`; later server name replaces earlier. |
| `lspServers` | path, object, or array | **Merges** with `.lsp.json`. |
| `outputStyles` | path or path[] | **Replaces** `output-styles/` scan. |
| `workflows` | path or path[] | **Replaces** `workflows/` scan. |
| `experimental` | `{themes?, monitors?, evals?}` | Experimental containers; `themes` replaces `themes/`, `monitors` defaults `monitors/monitors.json`, `evals` dir. |

Unknown top-level key → stripped (plugin loads; `claude plugin validate` warns). Unknown key inside `userConfig` option / `channels` entry / `lspServers` config / `monitors` entry → error, plugin fails to load. Validate with `claude plugin validate [--strict] ./my-plugin`.

Example (`plugin.json`):

```json
{
  "name": "deploy-tools",
  "version": "1.2.0",
  "description": "Deployment commands, a review agent, and a status monitor",
  "commands": {
    "about": {
      "content": "Explain what the deploy-tools plugin provides.",
      "description": "Describe this plugin"
    }
  },
  "mcpServers": {
    "deploy-api": { "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/server.js"] }
  },
  "userConfig": {
    "api_token": { "type": "string", "title": "API token", "description": "Token for the deployment API", "sensitive": true }
  }
}
```

### 10.3 Marketplaces

- Catalog: `.claude-plugin/marketplace.json` at marketplace root. A marketplace is a repo/directory catalog, not a hosted store.
- Top-level fields: **required** `name` (identifier letters/digits/`.`/`_`/`-`, starts alnum, no `..`; reserved names include `inline`, `builtin`, `skills-dir`, `synced`, `claude-plugin-test`, `claudeai-*`, official names), `owner` (`{name, email?, url?}`), `plugins` (array); optional `$schema`, `description`, `version`, `metadata.description`, `metadata.version`, `metadata.pluginRoot`, `forceRemoveDeletedPlugins`, `allowCrossMarketplaceDependenciesOn`, `renames`. Unknown keys ignored at load (warned by `claude plugin validate`).
- Plugin entry fields: **required** `name`, `source`; optional `description`, `version` (plugin.json wins if both), `category`, `tags`, `strict` (default `true`), `relevance`, `dependencies`, `engines.claude-code`, `defaultEnabled` (default `true`), `displayName`, `metadata`, `headers`, `headersHelper` (archive sources; requires `strict: false`).
- Plugin `source` types: relative path (`"./plugins/x"`), `github {repo, ref?, sha?}`, `url {url, ref?, sha?}`, `git-subdir {url, path, ref?, sha?}`, `npm {package, version?, registry?}` (install scripts never run), `archive {url, sha256}` (HTTPS zip), `command {command, timeout?, mode?}` (`timeout` 1–600 s default 60; `mode` `copy` default or `link`; command ≤500 printable ASCII chars, no run of 4+ spaces; copy mode refuses dirs >256 MiB or >20,000 entries; link mode unsupported on Windows).
- Strict mode: with `plugin.json` present, `strict: true` appends entry component fields (`hooks` matchers replace manifest's per event); `strict: false` + entry component fields → conflict, plugin fails to load. Entry `mcpServers`, `lspServers`, `userConfig`, `channels` don't apply when `plugin.json` present.
- Marketplace sources in settings (`extraKnownMarketplaces`, `strictKnownMarketplaces`, `blockedMarketplaces`): `url {url, headers?, headersHelper?}`, `github {repo, ref?, path?, sparsePaths?}`, `git {url, ref?, path?, sparsePaths?}`, `file {path}`, `directory {path}`, `settings {name, plugins, owner?}`, and `npm {package}` (parsed but fails to load in `extraKnownMarketplaces`: "NPM marketplace sources not yet implemented"). Policy-list-only: `hostPattern`, `pathPattern`, `skills-dir`, `owner/*` repo form.
- Enable scope: user / project (`.claude/settings.json` `enabledPlugins`) / local; managed can force-enable/block. Installed files in `~/.claude/plugins/`.
- Example marketplace:

```json
{
  "name": "team-tools",
  "owner": { "name": "Example Team" },
  "plugins": [
    {
      "name": "deploy-tools",
      "source": "./plugins/deploy-tools",
      "description": "Deployment commands and review agent",
      "version": "1.2.0"
    }
  ]
}
```

```json
{
  "extraKnownMarketplaces": {
    "team-tools": { "source": { "source": "github", "repo": "acme-corp/claude-plugins" } }
  },
  "enabledPlugins": { "deploy-tools@team-tools": true }
}
```

### 10.4 Plugin path variables, user config, hooks

- Placeholders: `${CLAUDE_PLUGIN_ROOT}` (install dir), `${CLAUDE_PLUGIN_DATA}` (persistent data dir), `${CLAUDE_PROJECT_DIR}` (stable project root), `${user_config.KEY}` (allowed in MCP/LSP config, exec-form hook `args`, skill/agent content; rejected in shell-form hook commands, monitor commands, MCP `headersHelper`). Hook processes also get env `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA`, `CLAUDE_PLUGIN_OPTION_<KEY>`.
- Plugin hooks load when plugin enabled regardless of whether a plugin skill/command is used; same `hooks` format as settings; optional top-level `description`.
- Plugin skills/commands/agents namespaced `/plugin:name`; plugin agents get `@agent-plugin:name`; plugin MCP tools `mcp__plugin_<plugin>_<server>__<tool>`.
- Plugin subagents ignore `permissionMode`, `hooks`, `mcpServers`, `initialPrompt`.
- Plugin `CLAUDE.md` at root is **not** loaded as project context.
- Mods (JavaScript in-process hooks/UI) are a newer plugin subtype: https://code.claude.com/docs/en/plugins/mods/overview

---

## 11. Tool names, model names & mapping

### 11.1 Built-in tool names (permissions, subagent `tools`, skill `allowed-tools`, hook matchers)

From https://code.claude.com/docs/en/tools-reference :

- Core file/shell/search: `Read`, `Write`, `Edit`, `NotebookEdit`, `Bash`, `PowerShell`, `Glob`, `Grep`, `LSP`, `Monitor`, `EnterWorktree`, `ExitWorktree`.
- Interaction/planning: `AskUserQuestion`, `EnterPlanMode`, `ExitPlanMode`, `Agent`, `Skill`, `Workflow`, `SendMessage`, `ListAgents`, `TaskCreate`, `TaskGet`, `TaskList`, `TaskUpdate`, `TaskStop`, `TodoWrite` (disabled by default in favor of Task* tools), `CronCreate`, `CronDelete`, `CronList`, `ScheduleWakeup`.
- Web/external: `WebFetch`, `WebSearch`, `ToolSearch`, `WaitForMcpServers`, `ListMcpResourcesTool`, `ReadMcpResourceTool`, `McpEvents`, `Artifact`, `PushNotification`, `RemoteTrigger`, `ReportFindings`.
- Misc/feature-gated: `REPL` (Code Mode), `ListPlugins`, `ListSkills`, `SearchPlugins`, `SearchSkills`, `SuggestPluginInstall`, `SuggestSkills`, `SendUserFile`, `ShareOnboardingGuide`, `SubagentHandback`, `propose_skills`, `CodeHost`, `EndConversation`, `SendFeedback` (removed 2026-12-07), `TaskOutput` (removed v2.1.277).
- MCP tool naming: `mcp__<server>__<tool>` (server chars outside `A-Za-z0-9_-` → `_`); plugin `mcp__plugin_<plugin>_<server>__<tool>`.
- Permission specifiers by tool: `Bash(cmd *)`, `PowerShell(cmd *)`, `Read/Grep/Glob/LSP(path)`, `Edit/Write/NotebookEdit(path)` (Edit allow also grants Read; Read deny also blocks Edit/Write), `Skill(name *)`, `Agent(AgentName)`, `Agent(param:value)`, `WebFetch(domain:host)`, `Cd(path)`, `mcp__server__*`. `WebSearch` has no specifier.

### 11.2 Model names/aliases

- Aliases resolved by `/model`, `--model`, settings `model`, skill/subagent `model`: `default` (special), `best` (= `opus`), `fable`, `sonnet`, `opus`, `haiku`, `sonnet[1m]`, `opus[1m]`, `opusplan` (Opus in plan, Sonnet for execution), plus `inherit` (skills/subagents).
- Example full IDs in docs: `claude-opus-5-5`, `claude-sonnet-5`, `claude-sonnet-5-5`, `claude-fable-5-2`, `claude-fable-5`, `claude-opus-4-6`, `claude-sonnet-4-5`. Alias resolution differs on Bedrock/Vertex/Foundry; pin full ID or `ANTHROPIC_DEFAULT_*_MODEL`.
- Subagent model order: per-invocation Agent model alias > definition > `CLAUDE_CODE_SUBAGENT_MODEL` > parent.

Source: https://code.claude.com/docs/en/model-config , https://code.claude.com/docs/en/sub-agents#choose-a-model

### 11.3 Conceptual mapping

| Claude concept | Generic concept |
|---|---|
| `CLAUDE.md` / `.claude/rules` | Always-on / path-scoped instructions |
| `SKILL.md` (`/name`) | On-demand skill and user-invocable command |
| `.claude/commands/*.md` | Legacy single-file slash command (normalize to skill) |
| `.claude/workflows/*.js` | Multi-agent JS workflow script |
| `.claude/agents/*.md` | Subagent definition (system prompt + tool allowlist + model + permission mode) |
| `.mcp.json` / `~/.claude.json` MCP blocks | MCP server definitions (stdio/http/ws/sse) |
| `hooks` in settings/plugins/frontmatter | Lifecycle hooks (command/http/mcp_tool/prompt/agent) |
| `permissions.*` | Tool allow/ask/deny + mode + dirs |
| Plugin + marketplace | Extension bundle + catalog |

---

## 12. Conversion notes — what is lossy

### 12.1 Into Claude Code (other harness → Claude)

- **Instruction hierarchy**: Claude concatenates all `CLAUDE.md` files; no true override. Codex `AGENTS.override.md` cannot be represented (use `AGENTS.md` support with `claude-md-or-agents-md`, or flatten/rename into `CLAUDE.md`); Claude ignores `AGENTS.override.md` and `.agents/`. OpenCode nearest-first combining differs from Claude broad→specific order. Codex's 32 KiB cap has no Claude equivalent (Claude uses 4 MiB skip + char limits). OpenCode `instructions` globs/URLs must be materialized.
- **Imports**: Codex/OpenCode have no `@import`; flatten or convert to `@path` lines. Claude imports max depth 4; external imports need approval.
- **Rule scoping**: Claude `paths` accepts only `paths`, globs relative to `.claude` parent or primary cwd, budget 1,000 patterns/4 MiB; map `globs`/`alwaysApply` to `paths` or drop. Codex `.rules` are exec-permission policies, not instructions.
- **Skills**: `$ARGUMENTS`/`$N`/named `$name` and `` !`cmd` `` dynamic context are Claude-specific (OpenCode commands support `$ARGUMENTS`/`$N`/`!`; OpenCode skills do not; Codex skills do not). `allowed-tools`/`disallowed-tools`, `context: fork`, `agent`, `background`, `effort`, `paths`, `when_to_use`, `arguments`, `shell`, `hooks` have no Codex/OpenCode equivalents. Codex `agents/openai.yaml` `policy.allow_implicit_invocation: false` → Claude `disable-model-invocation: true`; OpenCode `metadata.opencode/autoinvoke: false` → same. Claude command files = skills minus `name`/`paths`.
- **Commands**: Claude legacy `.claude/commands/` conflict by name with skills (skills win). Missing indexed placeholder stays literal in Claude; missing named arg → empty; OpenCode highest-positional consumes rest and missing → empty. Codex deprecated prompts use `$KEY=value` named args + `$$` escaping (no Claude equivalent). OpenCode `!` shell blocks run outside permission flow; Claude injects with permission checks.
- **Workflows**: Claude dynamic workflows (JS with `agent`, `pipeline`, `parallel`, `phase`, `log`, `args`, deterministic-time restrictions) have no OpenCode/Codex equivalent; export to skills/commands or external orchestration is inherently lossy.
- **Subagents**: YAML/Markdown + tool lists is Claude-specific. Codex TOML agents inherit-only (no tools/sandbox/approval/MCP overrides); OpenCode Markdown/JSONC uses `permissions` action/resource/effect and `mode`. Claude `permissionMode`, `hooks`, `mcpServers`, `skills` preload, `omitClaudeMd`, `isolation`, `memory` have no Codex equivalents; OpenCode subagents have own permissions but no hooks/MCP scoping.
- **MCP**: Claude supports `http` (streamable-http), `sse` (deprecated), `ws`, `stdio`; Codex and OpenCode V2 support stdio + Streamable HTTP only. Claude `timeout` ms; OpenCode timeout object ms; Codex seconds. Claude env expansion `${VAR}`/`${VAR:-default}`; OpenCode `{env:VAR}`/`{file:...}`; Codex native TOML/env fields. `.mcp.json` url entry without `type` fails in Claude. Tool naming: Claude/Codex `mcp__<server>__<tool>` vs OpenCode `<server>_<tool>`.
- **Hooks**: Claude 5 handler types (`command`, `http`, `mcp_tool`, `prompt`, `agent`); Codex only `command`/`mcp_tool` (prompt/agent parsed but skipped); OpenCode only JS/TS plugin hooks. Claude `if` permission-rule filter has no Codex equivalent. Claude exit-2 + JSON schema; Codex exit-2 + JSON with `hookSpecificOutput`, supports `mcp_tool`, adds hash trust; OpenCode mutates event objects in-process. Claude `permissionDecision: ask` not supported in Codex.
- **Permissions/settings**: Claude `Tool(specifier)` deny→ask→allow across merged lists; OpenCode ordered `permissions` last-match-wins + `policies`; Codex sandbox/approval/rules/permission profiles. Claude `permissions.ask` has no direct Codex equivalent. `defaultMode` semantics don't map 1:1. Claude lists merge; Codex config layers overlay single keys; OpenCode arrays/objects have own merge rules.
- **Plugins/marketplaces**: Claude marketplace/plugin format rich (`.claude-plugin/`, strict mode, sources, deps, userConfig, engines, command source, listing fields). Codex plugins use Agent Plugins (`plugin.json` + `mcp.json` + skills + hooks) or `.codex-plugin/plugin.json` and `.agents/plugins/marketplace.json`, and accepts legacy/Claude-compatible manifests (exact subset **UNVERIFIED**). OpenCode plugins are npm/Git/local code packages, no marketplace catalog.
- **Tool/model vocabulary**: map `Bash` ↔ Codex shell/`exec_command` ↔ OpenCode `shell`; `Read/Write/Edit` ↔ Codex `apply_patch` + file tools ↔ OpenCode `read`/`edit`/`write`/`patch`; `Agent` ↔ Codex subagent tools / OpenCode `subagent`; `Skill` ↔ Codex skills / OpenCode `skill`; `WebFetch` ↔ Codex hosted web (not hookable) / OpenCode `webfetch`. Model aliases are Claude-specific; Codex uses OpenAI slugs, OpenCode `provider/model#variant`.
- **Claude's `/import` helper** imports other agents' configs into Claude (instructions appended, MCP servers, commands, subagents, skills; docs mention `/import`; `/init` recognizes Cursor, Copilot, AGENTS.md/Devin/Windsurf/Cline rules). Codex `/import` imports Claude Code/Cursor setup (instructions→AGENTS.md, settings→config.toml, skills, plugins, project memories→Memories, MCP, hooks, slash commands→Skills, subagents→subagents). Both directions partial.

### 12.2 Out of Claude Code (Claude → other harness) quick lossy list

- `@import` expansion (Codex/OpenCode have no import syntax) — inline.
- `paths` frontmatter (Codex has no glob rule files; OpenCode has no rule files) — directory split or generated skills.
- `CLAUDE.local.md` private overlay, auto memory (`MEMORY.md` + topics; Codex has generated opt-in Memories, OpenCode none).
- Skill fields `disable-model-invocation`, `user-invocable`, `allowed-tools`/`disallowed-tools`, `model`/`effort`, `context: fork`, `agent`, `background`, `hooks`, `paths`, `arguments`, `when_to_use`, `argument-hint`, `shell`; `${CLAUDE_*}` placeholders; `` !`cmd` `` dynamic injection (OpenCode commands only).
- `.claude/commands/` colon namespaces (OpenCode uses `/team/review` slash names; Codex deprecated prompts).
- `.claude/workflows/*.js`: no equivalent.
- Subagent `permissionMode`, `tools`/`disallowedTools`, `skills` preload, `mcpServers`, `hooks`, `memory`, `isolation: worktree`, `omitClaudeMd`, `background`, `maxTurns`, `initialPrompt`: no equivalents across Codex/OpenCode.
- MCP `ws`/`sse`, `headersHelper`, `oauth` camelCase fields vs OpenCode snake_case/Codex TOML.
- Hooks: HTTP/prompt/agent handlers absent in Codex/OpenCode; many Claude events absent; `if` filters absent; OpenCode requires TS plugin rewrite; Codex adds trust review.
- Permissions: Claude `Tool(specifier)` allow/ask/deny and modes absent in OpenCode/Codex; `additionalDirectories` ↔ OpenCode `external_directory` / Codex `writable_roots`/profiles.
- Plugins: `userConfig`, `${user_config.KEY}`, channels, mods, LSP, output styles/themes/monitors, `network`, `engines`, dependency ranges, marketplace `archive`/`command` sources, listing fields not portable. Codex hooks in plugins desktop-manual-install only; OpenCode has no marketplace catalog.
- Model aliases are provider-specific; rewrite to full IDs/target aliases.

### 12.3 Open questions / UNVERIFIED

- Exact hard upper bound on a single skill body or workflow file size not stated (only guidelines/listing caps/compaction budgets). **UNVERIFIED**.
- Managed-org `.claude/rules/` directory placement not explicitly documented in fetched memory page. **UNVERIFIED**.
- Exact supported subset of Claude-compatible plugin manifests accepted by Codex not enumerated. **UNVERIFIED**.
- Plugin "mods" API and claude.ai/Cowork parity not researched in depth (out of artifact scope).
