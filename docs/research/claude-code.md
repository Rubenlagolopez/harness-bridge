# Claude Code (Anthropic) — Harness Artifact Research

Research date: **2026-12-17**. Sources are Anthropic's official Claude Code documentation pages under `code.claude.com/docs/en/` (fetched as Markdown from the `.md` page variants). The docs describe Claude Code v2.1.x behavior and call out version gates where relevant (for example v2.1.277 for native `AGENTS.md` reading, v2.1.309 for nested skill prefixes).

## 1. Overview & documentation URLs consulted

Claude Code is Anthropic's terminal/IDE/desktop coding agent. Its customization surface is split between **plain Markdown context** (`CLAUDE.md`, rules, skills, commands, agents) and **enforced JSON configuration** (`settings*.json`, `.mcp.json`, hooks, permissions, plugins).

| Topic | Official URL |
|---|---|
| Docs index | https://code.claude.com/docs/llms.txt |
| Extension overview / precedence | https://code.claude.com/docs/en/features-overview |
| Memory, `CLAUDE.md`, `AGENTS.md`, auto memory, `.claude/rules/` | https://code.claude.com/docs/en/memory |
| Skills (includes custom commands) | https://code.claude.com/docs/en/skills |
| Subagents | https://code.claude.com/docs/en/sub-agents |
| Dynamic workflows | https://code.claude.com/docs/en/workflows |
| MCP | https://code.claude.com/docs/en/mcp |
| Hooks reference | https://code.claude.com/docs/en/hooks |
| Hooks guide | https://code.claude.com/docs/en/hooks-guide |
| Settings files & precedence | https://code.claude.com/docs/en/settings |
| All settings keys | https://code.claude.com/docs/en/settings-reference |
| Permissions | https://code.claude.com/docs/en/permissions |
| Tools reference | https://code.claude.com/docs/en/tools-reference |
| `.claude` directory reference | https://code.claude.com/docs/en/claude-directory |
| Model configuration | https://code.claude.com/docs/en/model-config |
| Plugins overview | https://code.claude.com/docs/en/plugins/overview |
| Plugin components | https://code.claude.com/docs/en/plugins/components |
| Plugin manifest reference | https://code.claude.com/docs/en/plugins/manifest-reference |
| Marketplace reference | https://code.claude.com/docs/en/plugins/marketplace-reference |

High-level precedence for name collisions:

- `CLAUDE.md` and hooks: **all apply**; conflicts are not resolved deterministically (Claude may follow either).
- Same-named skills: **enterprise > personal > project**; a skill beats a `.claude/commands/` file of the same name.
- Same-named subagents: **managed > `--agents` CLI > project `.claude/agents/` > user `~/.claude/agents/` > plugin**.
- Same-named MCP servers: **local > project > user > plugin > claude.ai connector** (plus managed `managedMcpServers` above all). Fields are not merged across scopes.
- Sources: https://code.claude.com/docs/en/features-overview , https://code.claude.com/docs/en/skills , https://code.claude.com/docs/en/sub-agents , https://code.claude.com/docs/en/mcp

---

## 2. Artifact kind 1 — Project/global instruction & memory files

### 2.1 Locations

Load order is broadest scope to most specific; all discovered files are **concatenated into context, not overridden**.

| Scope | Path | Notes |
|---|---|---|
| Managed policy | macOS `/Library/Application Support/ClaudeCode/CLAUDE.md`; Linux/WSL `/etc/claude-code/CLAUDE.md`; Windows `C:\Program Files\ClaudeCode\CLAUDE.md` | Org-wide, cannot be excluded with `claudeMdExcludes`; `claudeMd` key in managed settings can hold inline content instead. |
| User | `~/.claude/CLAUDE.md` (or `CLAUDE.md` in `CLAUDE_CONFIG_DIR`) | Personal, every project. |
| Project | `./CLAUDE.md` or `./.claude/CLAUDE.md` | Team-shared, version controlled. |
| Local (private project) | `./CLAUDE.local.md` | Loaded alongside `CLAUDE.md`; intended for `.gitignore`. |
| Parent directories | `CLAUDE.md` / `CLAUDE.local.md` in directories above cwd, up to (not including) filesystem root | Loaded at launch, highest directory first. |
| Subdirectories | `CLAUDE.md` / `CLAUDE.local.md` below cwd | Loaded **on demand** when Claude reads/writes/edits another file in that subdirectory. |
| Auto memory | `~/.claude/projects/<project>/memory/MEMORY.md` + topic files | Written by Claude, not authored by user; see below. |
| Additional dirs | `CLAUDE.md` / `.claude/CLAUDE.md` / `CLAUDE.local.md` / `.claude/rules/*.md` in `--add-dir` directories | Loaded only when `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`; path-scoped rules excluded. |

Sources: https://code.claude.com/docs/en/memory (locations, load order, external imports), https://code.claude.com/docs/en/claude-directory

### 2.2 Format, imports, precedence

- Format: **plain Markdown**, no required frontmatter or schema.
- **Imports**: `@path/to/file` anywhere in a memory file expands the imported file into context alongside the importer. Relative paths resolve relative to the importing file. Recursive imports are allowed to a **maximum depth of four hops**. Paths with spaces need backslash-escaped spaces; a quoted path is **not** imported. Imports inside code spans/fences are skipped. Example: `See @README.md` or `- git workflow @docs/git-instructions.md`.
- External imports (resolving outside the working directory, e.g. `@~/.claude/my-project-instructions.md`) trigger a one-time approval dialog in interactive terminal sessions; declining disables them.
- Load/order: managed → user → ancestor project files (highest dir → cwd) → `CLAUDE.local.md` appended after `CLAUDE.md` at each directory. On-demand subdirectory files load later when a file there is touched.
- Ordering is context order, **not hard precedence**: conflicting instructions may be followed arbitrarily.
- `claudeMdExcludes` (any settings scope, arrays merge) excludes files by absolute-path glob; cannot exclude managed `CLAUDE.md`.
- Block-level HTML comments (`<!-- ... -->`) are stripped before injection (comments in code blocks are preserved).
- Source: https://code.claude.com/docs/en/memory

### 2.3 `AGENTS.md` interoperability (new behavior)

- Claude Code can read `AGENTS.md` directly in place of `CLAUDE.md` (requires v2.1.277+; improved in v2.1.281+).
- Default mode `claude-md-or-agents-md`: if cwd or any ancestor has `CLAUDE.md`, `.claude/CLAUDE.md`, or `CLAUDE.local.md`, Claude reads those and **does not read `AGENTS.md`**. If none exist, it reads `AGENTS.md` and `.claude/AGENTS.md` from cwd and ancestors. `AGENTS.local.md`, `AGENTS.override.md`, and `.agents/` are **not read**.
- Setting **Project instructions** (`/config`) values: `claude-md-or-agents-md` (default), `claude-md-and-agents-md`, `claude-md`, `managed-only`. Can also be set via `pluginConfigs["cc-plugin-agents-md@builtin"].options.instructionFiles` in user/managed/`--settings` (not project/local settings).
- `@path` imports inside `AGENTS.md` work; `claudeMdExcludes` applies.
- Common compatibility pattern: `CLAUDE.md` containing `@AGENTS.md` then Claude-specific notes, or symlink `CLAUDE.md -> AGENTS.md` (Edit/Write refuse to write through symlinks).
- Source: https://code.claude.com/docs/en/memory#agents-md

### 2.4 Auto memory (Claude-authored)

- Enabled by default in local sessions; toggle via `/memory` (writes `autoMemoryEnabled` to `~/.claude/settings.json`). Disable with `"autoMemoryEnabled": false` or `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`.
- Per-project storage: `~/.claude/projects/<project>/memory/` with `MEMORY.md` index plus topic files.
- First **200 lines or 25 KB** of `MEMORY.md`, whichever comes first, load at session start. Topic files are read on demand.
- Memory notes use frontmatter `type` values: `user`, `feedback`, `project`, `reference`; if Claude writes frontmatter, Claude Code records a `modified` ISO-8601 timestamp. (Memory file frontmatter is otherwise not a fixed schema; detailed notes live in topic files.)
- `autoMemoryDirectory` setting relocates storage (absolute or `~/...`).
- Subagents can have their own memory with `memory: user|project|local`; project scope stored in `.claude/agent-memory/<agent-name>/MEMORY.md`, user scope in `~/.claude/agent-memory/`.
- Source: https://code.claude.com/docs/en/memory#auto-memory , https://code.claude.com/docs/en/sub-agents

### 2.5 Minimal real example (adapted from docs)

```markdown
@AGENTS.md

## Claude Code

- Use 2-space indentation.
- Run `npm test` before committing.
- API handlers live in `src/api/handlers/`.
```

```markdown
# Individual Preferences
- @~/.claude/my-project-instructions.md
```

### 2.6 Size limits

- No hard limit at 200 lines, but Anthropic recommends **under 200 lines** per `CLAUDE.md`; longer files reduce adherence.
- Hard skip: a `CLAUDE.md` over **4 MiB** is skipped.
- Startup warning in `/status`: starts at **40,000 characters per file** for a 200K context window (and when combined startup files exceed a limit).
- Files that load on demand (subdirectory `CLAUDE.md`, subdirectory `.claude/rules/*.md`, path-scoped rules in project/user `.claude/rules/`): truncated per file at **40,000 chars** (200K context) or **200,000 chars** on 1M-context Opus 4.6/Sonnet 4.6, **150,000 chars** on later 1M models; the remainder is replaced by a note telling Claude to read the rest.
- Source: https://code.claude.com/docs/en/memory

### 2.7 Not supported

- No frontmatter schema for `CLAUDE.md`/`MEMORY.md` instructions (frontmatter is just content except Claude's own auto-memory metadata).
- `AGENTS.override.md`, `AGENTS.local.md`, `.agents/` discovery are not supported by Claude Code.
- No automatic monorepo exclusion logic beyond `claudeMdExcludes`; no merging/override semantics beyond ordering.

---

## 3. Artifact kind 2 — Scoped / conditional rules

Claude Code implements this as **`.claude/rules/*.md`** with optional path scoping.

### 3.1 Locations

| Scope | Path | Load behavior |
|---|---|---|
| Project rules | `.claude/rules/**/*.md` recursively | Rules without `paths` load at launch with same priority as `.claude/CLAUDE.md`; rules with `paths` load when matching files are read/written/edited. |
| User rules | `~/.claude/rules/**/*.md` (or `$CLAUDE_CONFIG_DIR/rules/`) | Load before project rules, apply to every project. |
| Managed org rules | `.claude/rules/` under the managed settings directory | Not shown with an explicit example in the fetched rules section; the managed directory placement is documented for managed skills/agents and is **UNVERIFIED** for rules specifically. |
| Additional dirs | `.claude/rules/*.md` in `--add-dir` dirs | Only with `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`; `paths`-scoped rules from added dirs are excluded. |

Source: https://code.claude.com/docs/en/memory#organize-rules-with-claude/rules/

### 3.2 Format and schema

- Markdown with optional YAML frontmatter between `---` markers.
- **Only frontmatter field read: `paths`** (optional; YAML list or comma-separated string of glob patterns). Any other field is silently ignored; invalid YAML means the whole rule loads as unscoped; frontmatter is stripped before context injection.
- No other rule metadata (`description`, `globs`, `alwaysApply`, `priority`) is recognized.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `paths` | `string[]` or comma-separated `string` | No | Glob patterns that scope the rule to matching files. Absent/empty → always loaded at launch. |

### 3.3 Minimal real example (from docs)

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

Multiple patterns / braces:

```markdown
---
paths:
  - "src/**/*.{ts,tsx}"
  - "lib/**/*.ts"
  - "tests/**/*.test.ts"
---
```

### 3.4 Loading, matching, precedence, limits

- Path-scoped rules load when Claude uses **Read, Write, or Edit** on a matching file, or runs a Bash command that counts as a read (e.g. `cat`, `head` on a single file).
- Patterns are relative to the rule's base directory: project rules → directory containing `.claude/`; user rules → session primary working directory.
- Glob semantics: `**/*.ts`, `src/**/*`, `*.md`, `/*.md` (direct children only), `src/components/*.tsx`. `[` begins a bracket expression; invalid bracket pattern matches nothing while other patterns still work (escape literal `[` as `'photos \[2024/**'`).
- Brace-expansion budget per rule's whole `paths` list: **1,000 expanded patterns and 4 MiB**; patterns without braces do not count.
- Project rules and user rules **do not override each other**; conflicts may resolve arbitrarily. Unscoped rules load with the same priority as `.claude/CLAUDE.md`; user-level rules load before project rules.
- Symlinks inside `.claude/rules/` are followed, but a symlink whose target is outside the working directory is treated like an external import: needs approval and then only unscoped rules load. Network paths (UNC, `/net`, `/Network`) are not loaded.
- Rules load on demand and are re-loaded after compaction; no hard always-on enforcement (use hooks/permissions for enforcement).
- Source: https://code.claude.com/docs/en/memory#path-specific-rules

### 3.5 Not supported

- No rule-specific `description`, `globs`, `alwaysApply`, `trigger`, or `priority` fields.
- No glob-scoped hooks or permissions in rule files (permissions live in settings; hooks live in settings/skills/agents/plugins).
- No official `AGENTS.md` nested rule equivalent with frontmatter — path scoping is Claude-only.

---

## 4. Artifact kind 3 — Skills (Agent Skills `SKILL.md`)

### 4.1 Locations

| Scope | Path | Loads in |
|---|---|---|
| Enterprise | `.claude/skills/<skill-name>/SKILL.md` in managed settings directory (e.g. `/etc/claude-code/.claude/skills/...`) | All users on deployed machines. |
| Personal | `~/.claude/skills/<skill-name>/SKILL.md` | All your projects on the machine. |
| Project | `.claude/skills/<skill-name>/SKILL.md` | Repository sessions; discovered from cwd and parents up to repo root. |
| Nested | `<subdir>/.claude/skills/<skill-name>/SKILL.md` | Sessions started in/below `<subdir>`, or loaded on demand when Claude works on files there; invoked as `/subdir:name` on name clash. |
| Additional dir | `<added>/.claude/skills/...` | Session; same-name clash gets `/dir:name` prefix (v2.1.309+). |
| Plugin | `<plugin>/skills/<skill-name>/SKILL.md` or a single root `SKILL.md` | Wherever plugin is enabled; namespaced `/plugin-name:skill-name`. |
| claude.ai sync | `~/.claude/skills/synced/` + account-enabled skills | Cloud/Cowork/terminal sessions signed in with claude.ai account. |
| Legacy commands | `.claude/commands/**/*.md`, `~/.claude/commands/**/*.md` | Still work as single-file skills; command name is relative path with `:` separators. |

Skill folders may be symlinked; reserved folder names `synced` and `anthropic-skills` (and `anthropic-skills:*`). Sources: https://code.claude.com/docs/en/skills#choose-where-skills-load , https://code.claude.com/docs/en/skills#how-a-skill-gets-its-command-name

### 4.2 Format and frontmatter schema

`SKILL.md` is Markdown with YAML frontmatter; frontmatter is only parsed if the opening `---` is the **first line**. Malformed YAML → skill still loads with no metadata; unknown fields are ignored. All fields are optional, only `description` is recommended. Boolean fields accept `true/false`, `yes/no`, `on/off`, `1/0` case-insensitively.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string | No | Command name shown in `/` menu; defaults to directory name. In plugin skills sets final segment after plugin prefix. |
| `description` | string | Recommended | What + when; used for auto-invocation. If omitted, first non-empty Markdown line is used. Combined with `when_to_use`, truncated at 1,536 chars in listing (cap configurable). |
| `when_to_use` | string | No | Extra trigger phrases appended to `description` for model matching; counts toward 1,536-char cap. |
| `argument-hint` | string | No | Autocomplete hint, e.g. `[issue-number]` or `[filename] [format]`. |
| `arguments` | string (space-separated) or string[] | No | Declares named positional args for `$name` substitution, mapped in order. |
| `disable-model-invocation` | boolean | No | `true` = only user can invoke; removes description from context; blocks subagent preload and session-scoped scheduled-task invocation. Default `false`. |
| `user-invocable` | boolean | No | `false` = only Claude can invoke; hidden from `/` menu. Default `true`. |
| `allowed-tools` | string (space/comma separated) or string[] | No | Permission-rule strings pre-approved while skill is invoked; grant clears after the turn in main conversation. E.g. `Read Grep`, `Bash(git add *) Bash(git commit *)`. |
| `disallowed-tools` | string or string[] | No | Tools denied while skill is active (rest of invoking turn, or forked subagent's lifetime). |
| `model` | string | No | Model for the turn when invoked with `/name`; accepts `/model` values (`opus`, `sonnet`, `haiku`, `fable`, full model ID) or `inherit`. With `context: fork`, sets forked subagent's model. |
| `effort` | `low\|medium\|high\|xhigh\|max` | No | Effort for rest of turn (or forked subagent). Overrides session effort but not `CLAUDE_CODE_EFFORT_LEVEL`. Available levels depend on model. |
| `context` | `fork` | No | Runs skill in a forked subagent context (fresh context; not a conversation fork). |
| `agent` | string | No | Subagent type for `context: fork` (`Explore`, `Plan`, `general-purpose`, or custom agent); default `general-purpose`. |
| `background` | boolean | No | Only with `context: fork`; `false` waits for result in invoking turn. Default `true`. |
| `hooks` | YAML map (event → matcher groups) | No | Hook definitions in same shape as settings; only active while skill invoked / in subagent. |
| `paths` | string[] or comma-separated string | No | Glob patterns that activate skill only for matching files (same format as path-specific rules, relative to primary working dir). Not accepted in `.claude/commands/` files. |
| `shell` | `bash` or `powershell` | No | Shell for `` !`command` `` and ```` ```! ```` blocks. Default `bash` (or `powershell` on Windows without Git Bash). |
| `metadata` | YAML map | No | Free-form user data; Claude Code does not act on it; non-map dropped. |
| `license` | string | No | Agent Skills spec field; accepted, not acted on. |
| `compatibility` | string (≤500 chars per spec) | No | Agent Skills spec field; accepted, not acted on. |

Source: https://code.claude.com/docs/en/skills#frontmatter-reference

Portability note: claude.ai uploads / Skills API / `package_skill.py` accept only the Agent Skills spec fields `name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools`; other fields cause a hard validation error. Source: https://code.claude.com/docs/en/skills#using-skill-frontmatter-outside-claude-code

### 4.3 String substitutions / argument placeholders

| Placeholder | Expands to |
|---|---|
| `$ARGUMENTS` | Full argument string as typed. If invoked with args and no placeholder receives them, Claude Code appends `ARGUMENTS: <value>` to the skill content. |
| `$ARGUMENTS[N]` | 0-based positional argument (`$ARGUMENTS[0]` = first). Indexed placeholders use shell-style quoting; missing indexed placeholder stays literal text. |
| `$N` | Shorthand for `$ARGUMENTS[N]`: `$0` = first, `$1` = second. |
| `$name` | Named argument from `arguments` frontmatter, in order; missing named arg expands to empty string. |
| `${CLAUDE_SESSION_ID}` | Current session ID. |
| `${CLAUDE_EFFORT}` | Current effort level. |
| `${CLAUDE_SKILL_DIR}` | Directory containing the skill's `SKILL.md` (substituted in body and in Bash rules in `allowed-tools`). |
| `${CLAUDE_PROJECT_DIR}` | Directory session started in (body + Bash `allowed-tools`). |
| `${CLAUDE_PLUGIN_ROOT}` | Plugin install directory; plugin skills only (body + `allowed-tools`). |
| `${CLAUDE_PLUGIN_DATA}` | Plugin persistent data dir; plugin skills only. |

- Escape literal `$` before a digit/`ARGUMENTS`/declared name with a single backslash (`\$1.00`).
- Values inserted from arguments are not re-expanded. `${CLAUDE_*}` vars are substituted after argument insertion.
- Argument names with no corresponding value expand to empty string. Indexed placeholders need `$0` first; `$1` is second argument.
- Sources: https://code.claude.com/docs/en/skills#available-string-substitutions , https://code.claude.com/docs/en/skills#pass-arguments-to-skills

### 4.4 Dynamic context and supporting files

- **Inline shell injection**: `` !`command` `` at line start or after whitespace runs the command **before** content is sent; output replaces the placeholder. Multi-line form: a fenced block opened with ```` ```! ````. Runs via Bash tool (2-minute default timeout, stderr merged, output ceiling applies); a failing command aborts the whole invocation (exit 1 is tolerated for search/compare commands). Permission checks apply (no interactive prompt during rendering); denied/unapproved commands abort unless pre-approved via `allowed-tools` or in auto mode. Disable with `"disableSkillShellExecution": true`.
- **Supporting files**: arbitrary files in the skill directory (`reference.md`, `scripts/`, etc.); Claude reads them on demand via links/instructions. Keep `SKILL.md` under **500 lines** (recommendation, not enforced limit).
- **In subagent**: `context: fork` runs skill body as prompt of a new agent of type `agent`. Full skill content is loaded into context; parent conversation history is not visible.
- **Hooks in skills**: run only after invocation; removed on `/clear`, `/resume`, or session exit, or sooner with `once: true` on a handler. Limits: per source max 1,024 hooks and 16,384 matcher chars (v2.1.304+).
- **Content lifecycle**: rendered skill stays in conversation for later turns; auto-compaction retains most recent invocation per skill, first 5,000 tokens each, total 25,000-token budget for re-attached skills.
- Sources: https://code.claude.com/docs/en/skills#inject-dynamic-context , https://code.claude.com/docs/en/skills#skill-content-lifecycle , https://code.claude.com/docs/en/hooks#hooks-in-skills-and-agents

### 4.5 Minimal real examples (from docs)

```markdown
---
description: Summarizes uncommitted changes and flags anything risky. Use when the user asks what changed, wants a commit message, or asks to review their diff.
---

## Current changes

!`git diff HEAD`

## Instructions

Summarize the changes above in two or three bullet points, then list any risks you notice such as missing error handling, hardcoded values, or tests that need updating. If the diff is empty, say there are no uncommitted changes.
```

```markdown
---
name: fix-issue
description: Fix a GitHub issue
disable-model-invocation: true
---

Fix GitHub issue $ARGUMENTS following our coding standards.

1. Read the issue description
2. Understand the requirements
3. Implement the fix
4. Write tests
5. Create a commit
```

```yaml
---
name: render-chart
description: Render a chart from a CSV file
allowed-tools: Bash("${CLAUDE_SKILL_DIR}/scripts/render.sh" *)
---

Run `"${CLAUDE_SKILL_DIR}/scripts/render.sh" <csv-file>` to render the chart.
```

### 4.6 Precedence, merging, discovery

- Same name: **enterprise > personal > project** (personal overrides project); skill beats `.claude/commands/` file; a local skill replaces bundled skill of same name unless reserved; local skill can replace built-in command name in terminal (not its aliases); plugin skills are namespaced and coexist.
- Nested skill with same directory name as root skill: both available; `/deploy` runs root, `/apps/web:deploy` runs nested.
- Additional-dir clash gets `<dir>:<skill>` prefix (v2.1.309+).
- Plugin skill command name: `/plugin:name`; bare `/name` also invokes unless taken. `skills` manifest paths are additive to default `skills/`.
- Live reload: edits under `~/.claude/skills/`, project `.claude/skills/`, and `--add-dir` `.claude/skills/` are picked up live; `/reload-skills` if not.
- `skillOverrides` setting maps skill name → `"on" | "name-only" | "user-invocable-only" | "off"` (does not apply to plugin marketplace skills).
- Source: https://code.claude.com/docs/en/skills#resolve-skills-that-share-a-name

### 4.7 Limits

- `description` + `when_to_use` truncated at **1,536 chars** per skill in listing (settings `skillListingMaxDescChars`).
- Skill listing character budget defaults to **1% of model context window** (`skillListingBudgetFraction`, e.g. `0.02` = 2%); overflow drops descriptions starting with least-used skills. `SLASH_COMMAND_TOOL_CHAR_BUDGET` sets fixed char count.
- `SKILL.md` target **< 500 lines** (guideline).
- No documented hard cap on skill body size (UNVERIFIED); compaction retention per skill 5,000 tokens / 25,000 total.
- Source: https://code.claude.com/docs/en/skills#skill-descriptions-are-cut-short , https://code.claude.com/docs/en/skills#skill-content-lifecycle

### 4.8 Not supported

- No `paths` or `name` frontmatter in legacy `.claude/commands/*.md` (docs: commands accept same fields except `name` and `paths`).
- MCP-server-provided skills ignore `allowed-tools`, `disallowed-tools`, `hooks`, `model`, `effort`, `context`, `agent`, `background`, `shell`, `paths`, `metadata`, `!` commands, `@` file references, and `${CLAUDE_PROJECT_DIR}`/`${CLAUDE_SESSION_ID}` substitution.
- No documented `license` enforcement; only pack/upload paths validate the six-field Agent Skills subset.

---

## 5. Artifact kind 4 — Custom slash commands / prompt files / workflows

### 5.1 Custom commands (legacy, merged into skills)

- **Status**: custom slash commands have been **merged into skills**. Existing `.claude/commands/` files keep working, and Claude can invoke them without the user typing the command unless `disable-model-invocation: true` is added.
- Locations: `.claude/commands/**/*.md` (project), `~/.claude/commands/**/*.md` (user), `commands/` inside plugins. Nested paths become colon-namespaced commands: `.claude/commands/frontend/component.md` → `/frontend:component`; plugin `commands/db/migrate.md` → `/my-plugin:db:migrate`.
- Format: Markdown with optional YAML frontmatter; accepts **the same fields as skills except `name` and `paths`**. Command name comes from filename/path.
- Arguments/placeholders: same as skills (`$ARGUMENTS`, `$ARGUMENTS[N]`, `$N`, named `$name`, `${CLAUDE_*}`, shell injection `` !`cmd` ``, ```` ```! ```` blocks). Skill and command substitutions are identical.
- Precedence: a skill beats a command file of the same name. No separate command registry.
- Migration: to add supporting files or scripts, move `.claude/commands/deploy.md` → `.claude/skills/deploy/SKILL.md` (folder name becomes command).
- Source: https://code.claude.com/docs/en/skills (merged-commands note, "Where skills live" command-files bullet, command-name table), https://code.claude.com/docs/en/plugins/components#commands

### 5.2 Dynamic workflows (JavaScript orchestration)

- **New artifact kind**: Dynamic workflows are JavaScript scripts that orchestrate many subagents in the background. Available on all paid plans, Anthropic API access, Bedrock, Google Cloud Agent Platform, Microsoft Foundry; Pro users turn on via `/config`.
- Locations: `.claude/workflows/*.js` (project; loaded from every `.claude/workflows/` between cwd and repo root, closest wins), `~/.claude/workflows/*.js` (personal; or under `CLAUDE_CONFIG_DIR`), `<plugin>/workflows/*.js` (plugin; command `/plugin:meta.name`). Saved via `/workflows` → select run → `s`, or written by Claude (`ultracode:` keyword or "use a workflow" prompt).
- File format: ES module JavaScript with `export const meta = { name: '...', description: '...' }` as **first statement**, plain literal only (non-literal drops it from autocomplete). Optional `meta.phases` titles must match `phase()` titles. Body is plain JS with top-level `await`; runtime globals/functions documented: `agent(prompt, { schema, label })`, `pipeline(list, fn)`, `parallel(tasks)`, `phase(title)`, `log(msg)`, `args` global (input passed at invocation; `undefined` if omitted). `Date.now()`, `Math.random()`, and no-arg `new Date()` throw inside scripts (determinism for replay).
- `agent()` resolves to `null` if stopped/failed; optional `schema` makes subagent return validated JSON (max 5 validation attempts, env `MAX_STRUCTURED_OUTPUT_RETRIES`).
- Invocation: saved workflow runs as `/<name>` and appears in `/` autocomplete. Input documented as "Run /triage-issues on issues 1024, 1025, and 1030" — Claude passes structured data to `args`.
- Precedence: project workflow beats personal workflow with same name; nested repo `.claude/workflows/` closest to cwd wins; plugin workflows namespaced.
- Runtime: runs in background; resumable; script holds orchestration; tool calls still obey permission checks/sandbox.
- Limits: no explicit file-size limit documented (UNVERIFIED); script restrictions above; deterministic time/randomness restrictions; workflow approval prompt per permission mode; `/workflows` UI controls.
- Minimal example from docs:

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

- Source: https://code.claude.com/docs/en/workflows , https://code.claude.com/docs/en/plugins/components (workflows folder)

### 5.3 MCP prompts as commands (not authored files)

- MCP servers can expose prompts that appear in `/` as `/servername:promptname (MCP)` or run as `/mcp__servername__promptname`; arguments are space-separated and parsed by the prompt's declared parameters; result injected into conversation. Server name chars outside `[A-Za-z0-9_-]` become `_`. Server named `anthropic-skills` prompts are hidden.
- Source: https://code.claude.com/docs/en/mcp#use-mcp-prompts-as-commands

### 5.4 Not supported

- No project-scoped prompt files outside `.claude/commands/` or skills; no `{{args}}`-style template engine (use `$ARGUMENTS` family).
- No separate built-in "workflow" declarative format (workflows are imperative JS).
- Dynamic workflows not available on free plans without API/paid access (per availability note).

---

## 6. Artifact kind 5 — Subagents / custom agents

### 6.1 Locations & scope priority

| Location | Scope | Priority |
|---|---|---|
| Managed settings `.claude/agents/` | Org-wide | 1 (highest) |
| `--agents '<json>'` or JSON file path in `-p` mode | Current session | 2 |
| `.claude/agents/**/*.md` | Project; ancestors walked to repo root; closest to cwd wins for duplicate `name` | 3 |
| `~/.claude/agents/**/*.md` | All your projects | 4 |
| Plugin `agents/**/*.md` | Where plugin enabled; scoped `<plugin>:<subpath>:<name>` | 5 (lowest) |

Directories are scanned recursively; identity is the frontmatter `name` only (subfolder does not change name in project/user scopes; it **does** add segments in plugin scopes). `--add-dir` directories also contribute `.claude/agents/` (restart needed after edits there). Sources: https://code.claude.com/docs/en/sub-agents#choose-the-subagent-scope , https://code.claude.com/docs/en/plugins/components#agents

### 6.2 Format & frontmatter schema

Markdown with YAML frontmatter; body = system prompt (replaces Claude Code system prompt; receives environment basics such as working dir). Only `name` and `description` required for project/user/managed agents. Missing `name` → file treated as documentation; missing `description` or invalid `name`/YAML → file skipped. Field names are camelCase (`maxTurns`, `disallowedTools`); unknown fields ignored.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string (≤256 chars, no `:`, not starting `-`) | Yes | Unique identifier; passed to `SubagentStart` hooks as `agent_type`; filename need not match. |
| `description` | string | Yes | When Claude should delegate. |
| `tools` | comma-separated string or string[] | No | Tool names the subagent may use (e.g. `Read, Grep, Glob`). Omit = inherits all tools available to subagents. No valid tool → launch error. Does not preload skills (use `skills`). |
| `disallowedTools` | same format as `tools` | No | Deny list removed from inherited/specified tools; a specifier like `Bash(git push *)` removes the whole tool. |
| `model` | string: `sonnet`, `opus`, `haiku`, `fable`, full model ID (e.g. `claude-opus-5-5`), or `inherit` | No | Model for subagent; omitted → model order (per-invocation override > definition > `CLAUDE_CODE_SUBAGENT_MODEL` > parent model). |
| `permissionMode` | `default`, `acceptEdits`, `auto`, `dontAsk`, `bypassPermissions`, `plan`, or `manual` alias for `default` | No | Permission mode for subagent; ignored for plugin subagents. |
| `maxTurns` | integer | No | Max agentic turns before stopping (output marked partial; resumable). |
| `autoCompactWindow` | integer ≥ 100000 | No | Lower auto-compact token window for this subagent (v2.1.296+). |
| `skills` | string[] | No | Skills fully preloaded into subagent context at startup (not just descriptions). |
| `mcpServers` | array of configured server names and/or inline server definitions keyed by name | No | Adds MCP servers to inherited ones; ignored for plugin subagents. |
| `hooks` | YAML hook config map | No | Lifecycle hooks scoped to this subagent; ignored for plugin subagents. |
| `memory` | `user`, `project`, or `local` | No | Enables persistent memory scope across sessions. |
| `background` | boolean | No | `true` keeps subagent in background even when Claude asks to wait; custom subagents spawned from main conversation default to background. |
| `omitClaudeMd` | boolean | No | `true` starts without user/project/local CLAUDE.md (managed policy still loads; ignored when run as main session agent). v2.1.271+. |
| `effort` | `low`, `medium`, `high`, `xhigh`, `max` | No | Effort when subagent active (overrides session, not env var). |
| `isolation` | `worktree` | No | Runs in temporary git worktree copy (isolated repository); management via Claude Code. |
| `color` | `red`, `blue`, `green`, `yellow`, `purple`, `orange`, `pink`, `cyan` | No | Display color in task list/transcript. |
| `initialPrompt` | string | No | Auto-submitted first user turn when agent runs as main session agent via `--agent`/`agent` setting; commands/skills processed; ignored for plugin subagents. |
| `experimental` | map; `cacheTtl: 5m\|1h` | No | Prompt cache TTL for this subagent (v2.1.248+); fields read only from subagent files. |

Plugin subagent field differences: supported: `name`, `description`, `model`, `effort`, `maxTurns`, `autoCompactWindow`, `tools`, `disallowedTools`, `skills`, `memory`, `background`, `omitClaudeMd`, `isolation`, `color`, `experimental.cacheTtl`. Ignored: `permissionMode`, `hooks`, `mcpServers`, `initialPrompt`. Source: https://code.claude.com/docs/en/plugins/components#agents

`--agents` JSON mode uses top-level keys as agent names and value objects with `prompt` (system prompt; may be empty), plus frontmatter fields listed above (accepts `description`, `tools`, `disallowedTools`, `model`, `permissionMode`, `mcpServers`, `hooks`, `maxTurns`, `autoCompactWindow`, `skills`, `initialPrompt`, `memory`, `effort`, `background`, `omitClaudeMd`, `isolation`). `color` and `experimental` are ignored in JSON mode.

### 6.3 Minimal real examples (from docs)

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

### 6.4 Invocation, tools, hooks, precedence

- Auto-delegation via `description`; explicit via natural language (`Use the code-reviewer agent...`) or `@agent-<name>` / `@agent-<plugin>:<name>` (plugin-scoped identifiers). `/agents` only prints a reminder in current versions.
- Built-in subagents: `Explore`, `Plan`, `general-purpose`, `claude` (catch-all/default for background sessions), `statusline-setup`, `claude-code-guide`, `web-fetch`. Explore and Plan start without CLAUDE.md and git status; they include Bash + MCP, exclude Edit/Write/NotebookEdit. Disable all with `permissions.deny: ["Agent"]`; deny specific with `Agent(Explore)`, `Agent(my-custom-agent)`.
- Tools available to subagents: all built-ins except those Claude Code reserves for main thread (docs table at https://code.claude.com/docs/en/sub-agents#available-tools; e.g. built-ins list in tools reference). `disallowedTools` overrides `tools`.
- Hooks in frontmatter run only while subagent runs; a `Stop` hook in subagent frontmatter is converted to `SubagentStop` on completion. Project subagent frontmatter hooks require workspace trust acceptance (not merely `-p`).
- Context at startup: own system prompt, full content of `skills`, CLAUDE.md + git status (unless omitted/exempt), delegation prompt. Nested subagents possible (unless disallowed).
- Precedence when same `name`: managed > `--agents` > project > user > plugin; in project tree, closest `.claude/agents/` wins; two files in same directory with same name → only one loads (use `/doctor` to detect).
- Concurrent subagent limit documented; background forks run with narrower tool set; context usage counts separately.
- Sources: https://code.claude.com/docs/en/sub-agents , https://code.claude.com/docs/en/permissions#agent-subagents

### 6.5 Limits

- Combined descriptions of non-built-in subagents over **15,000 tokens** triggers a warning; trim descriptions.
- `name` max 256 chars; no `:` or leading `-`.
- `autoCompactWindow` minimum 100000 tokens.
- Skill preloading inherits full skill content; no documented separate cap.
- Source: https://code.claude.com/docs/en/sub-agents

### 6.6 Not supported

- No markdown/YAML subagent format in Codex-style TOML; no glob-scoped agent activation by file path.
- Plugin subagents cannot set `permissionMode`, `hooks`, `mcpServers`, or `initialPrompt` (silently ignored).
- No documented per-agent `temperature`, `top_p`, or arbitrary request body options.

---

## 7. Artifact kind 6 — MCP server configuration

### 7.1 Scopes & files

| Scope | Storage | Shared | Loads in |
|---|---|---|---|
| Local (default for `claude mcp add`) | `~/.claude.json` under `projects["/path/to/project"].mcpServers` | No | Current project only |
| Project | `.mcp.json` at project root | Yes (commit it) | Current project; interactive sessions prompt for approval before using project servers |
| User | `~/.claude.json` | No | All your projects |
| Plugin | `<plugin>/.mcp.json` and/or inline `mcpServers` in `.claude-plugin/plugin.json` | With plugin | Where plugin enabled; server shown as `plugin:<plugin>:<server>`, tools `mcp__plugin_<plugin>_<server>__<tool>` |
| Managed | managed settings `managedMcpServers`, `allowedMcpServers`/`deniedMcpServers`, managed config files | Org | Per org policy (not detailed here) |

Sources: https://code.claude.com/docs/en/mcp#mcp-installation-scopes , https://code.claude.com/docs/en/mcp#plugin-provided-mcp-servers

### 7.2 JSON schema (`.mcp.json`, plugin `.mcp.json`, `~/.claude.json` project blocks)

Top-level wrapper: `{ "mcpServers": { "<name>": <entry> } }`. Plugin root `.mcp.json` may omit `mcpServers` wrapper and put server names at top level.

| Field | Type | Applies to | Meaning |
|---|---|---|---|
| `type` | `"stdio"`, `"http"` (alias `"streamable-http"`), `"sse"`, `"ws"` | all | Transport. **An entry with `url` but no `type` is skipped as an error**; no `type` is read as stdio. `sdk` type only valid for in-process SDK host servers, skipped in `.mcp.json`/`~/.claude.json`/settings. `sse` is deprecated; HTTP recommended. |
| `command` | string | stdio | Executable to spawn. |
| `args` | string[] | stdio | Arguments. |
| `env` | map<string,string> | stdio | Environment variables for server process. |
| `url` | string | http/sse/ws | Endpoint. |
| `headers` | map<string,string> | http/sse/ws | Static HTTP headers. |
| `headersHelper` | string (shell command) | http/sse/ws | Command run at connect time; prints JSON object of headers merged into outgoing headers. For project/local scope requires workspace trust. |
| `oauth` | object | http/sse (remote) | Optional OAuth config; documented subfields: `clientId`, `callbackPort`, `authServerMetadataUrl`, `scopes` (space-separated string). Omitted = automatic OAuth discovery/DCR. |
| `timeout` | integer ms | any | Per-server tool-call timeout (overrides `MCP_TOOL_TIMEOUT`; min 1000; for remote also startup response timeout above default 60s). |
| `alwaysLoad` | boolean | any | If `true`, all tools load upfront into context regardless of tool-search deferral. |

- Environment variable expansion in `.mcp.json` applies to `command`, `args`, `env`, `url`, `headers`: `${VAR}` and `${VAR:-default}`. Unset variable without default stays literal + warning. Claude Code credential env vars (e.g. `ANTHROPIC_API_KEY`, cloud creds, `HTTPS_PROXY`, `NPM_TOKEN`) are read as empty in remote `url`/`headers` to prevent exfiltration.
- Local scope example from docs:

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

- Project `.mcp.json` example from docs:

```json
{
  "mcpServers": {
    "shared-server": {
      "type": "http",
      "url": "https://example.com/mcp"
    }
  }
}
```

- Stdio example (via `claude mcp add-json`): `{"type":"stdio","command":"/path/to/weather-cli","args":["--api-key","abc123"],"env":{"CACHE_DIR":"/tmp"}}`
- Remote with env expansion:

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

### 7.3 Precedence, merge, discovery

- Duplicate server name: **local > project > user > plugin > claude.ai connectors**; whole entry from highest-precedence source used, **no field-level merge**. Managed `managedMcpServers` ranks above all. Plugins/connectors deduplicated by endpoint (URL/command) rather than name; URL normalization only ignores scheme/host case, default port, trailing slash.
- Project `.mcp.json` servers require approval in interactive sessions; approval choices resettable with `claude mcp reset-project-choices`. `enableAllProjectMcpServers`, `enabledMcpjsonServers`, `disabledMcpjsonServers` settings control approvals/rejections; `disabledMcpjsonServers` blocks in every mode.
- `claude -p`, Agent SDK, and cloud sessions cannot prompt so they load project-scoped servers without asking (unless `--strict-mcp-config`, `disabledMcpjsonServers`, `--setting-sources`, etc.).
- Plugin servers connect/disconnect with plugin enable/disable; `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`, `${CLAUDE_PROJECT_DIR}` substituted in `command`, `args`, `env` (stdio) and `url`, `headers`, `headersHelper` (remote).
- MCP features: tools, resources via `@server:protocol://resource/path`, prompts as `/mcp__server__prompt` commands, MCP skills (v2.1.331+; `Skill`), MCP tasks, elicitation, channels, tool search (deferred by default), server instructions loaded at session start.
- Sources: https://code.claude.com/docs/en/mcp

### 7.4 Not supported / caveats

- No SSE recommended (deprecated); no WebSocket via `claude mcp add --transport` (only JSON config).
- No `sdk` server in `.mcp.json`/settings.
- Entry with `url` and missing `type` is rejected.
- Tool schema root-level combinators and names >128 chars have dedicated handling; MCP rules in settings cannot have parentheses specifiers for `mcp__` servers (skipped as invalid rule).
- Source: https://code.claude.com/docs/en/mcp

---

## 8. Artifact kind 7 — Hooks

### 8.1 Locations

| Location | Scope | Shareable |
|---|---|---|
| `~/.claude/settings.json` | All your projects | No |
| `.claude/settings.json` | Single project | Yes (commit) |
| `.claude/settings.local.json` | Single project | No (gitignored when Claude writes it) |
| Managed policy settings | Organization-wide | Admin-controlled |
| Plugin `hooks/hooks.json` (or `hooks` field in `plugin.json`) | While plugin enabled | Yes |
| Skill frontmatter `hooks` | Once skill invoked, until exit/`/clear`/`/resume` (or `once: true`) | Yes |
| Subagent frontmatter `hooks` | While that subagent runs | Yes |

Hooks from settings/plugins still run inside subagents (tool events fire with `agent_id`, `agent_type`). Hook sources merge; identical handler in multiple settings files runs once; plugin/skill copies remain separate.

Source: https://code.claude.com/docs/en/hooks#hook-locations

### 8.2 Configuration schema

Three nested levels in JSON: `hooks.<Event>[ { matcher, hooks: [ <handler> ] } ]`.

- Matcher group:
  - `matcher` (string, optional): `"*"`, `""`, or omitted = all. Otherwise if only letters/digits/`_`/`-`/spaces/`,`/`|` it is exact string or `|`/`,`-separated exact list; otherwise it is an **unanchored JavaScript regex** (`RegExp.prototype.test`). `FileChanged`/`StopFailure` support only `_`, digits, letters, `|` for alternatives.
- Handlers run in parallel for a matching event.
- Handler common fields:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `type` | `"command"`, `"http"`, `"mcp_tool"`, `"prompt"`, `"agent"` | Yes | Handler kind. |
| `if` | string (one permission rule e.g. `Bash(git *)`, `Edit(*.ts)`) | No | Extra filter; only evaluated on `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, `PermissionDenied`, `PreSkillShellCommand`; on other events handler with `if` doesn't run. No boolean-AND, boolean-OR, or list syntax. |
| `timeout` | number (seconds) | No | Cancel timeout; defaults vary by event; async hooks supported. |
| `statusMessage` | string | No | Spinner text while running. |
| `once` | boolean | No | If `true`, removes hook after first successful run; honored **only** in skill frontmatter. |

- Handler type-specific fields:

| Type | Fields |
|---|---|
| `command` | `command` (required; shell command, or executable when `args` present), `args` (string[]; exec form, no shell), `async` (bool; background), `asyncRewake` (bool; background + wake Claude on exit 2), `shell` (`bash`|`powershell`; ignored with `args`), `onFailure` (`"continue"`|`"block"`; v2.1.295+). |
| `http` | `url` (required; POST JSON input), `headers` (map, supports `$VAR`/`${VAR}` only for names in `allowedEnvVars`), `allowedEnvVars` (string[]), `onFailure` (`continue`|`block`). |
| `mcp_tool` | `server` (required; configured MCP server name; plugin server as `plugin:<plugin>:<server>`), `tool` (required), `input` (object; string values support `${path}` substitution from hook JSON input), `onFailure`. |
| `prompt` | `prompt` (required; `$ARGUMENTS` = hook input JSON), `model` (optional; defaults to background model). Single-turn model evaluation returning JSON. |
| `agent` | Same `prompt`/`model` fields; experimental subagent verifier that can use Read/Grep/Glob before returning decision. |

Source: https://code.claude.com/docs/en/hooks#hook-handler-fields

### 8.3 Events (matcher target)

`SessionStart` (startup/resume/clear/compact/fork), `Setup` (init/maintenance), `InstructionsLoaded` (load reason), `UserPromptSubmit`, `UserPromptExpansion` (command name), `PreSkillShellCommand` (Bash/PowerShell), `MessageDisplay`, `PreToolUse` (tool name), `PermissionRequest` (tool name), `PostToolUse` (tool name), `PostToolUseFailure` (tool name), `PostToolBatch`, `PermissionDenied` (tool name), `Notification` (type), `SubagentStart`/`SubagentStop` (agent type), `TaskCreated`, `TaskCompleted`, `Stop`, `StopFailure` (error type), `Interrupt` (source), `TeammateIdle`, `ConfigChange` (config source), `CwdChanged`, `DirectoryAdded`, `FileChanged` (literal filenames), `WorktreeCreate`, `WorktreeRemove`, `PreCompact`/`PostCompact` (`manual`|`auto`), `PreModelSwitch`/`PostModelSwitch` (canonical model name), `SessionEnd` (reason), `Elicitation`/`ElicitationResult` (MCP server name).

Source: https://code.claude.com/docs/en/hooks#matcher-patterns (event/matcher table) and event sections https://code.claude.com/docs/en/hooks#hook-events

### 8.4 Input / output contract

- **Command hooks** receive event JSON on stdin; common fields: `session_id`, `prompt_id` (after first user input), `transcript_path`, `cwd`, `scratchpad_dir` (v2.1.257+), `permission_mode` (not all events; `"manual"` arrives as `"default"`), `effort.level` (some events), `hook_event_name`, plus `agent_id`/`agent_type` inside subagents/teammates; event-specific fields e.g. PreToolUse: `tool_name`, `tool_input`, `tool_use_id`.
- **Exit codes**: `0` success (JSON output applied); `2` blocking error (stderr becomes reason; stops action on blocking events); other = non-blocking error. Some events treat errors differently (e.g. `WorktreeCreate` any non-zero fails; `Stop`/`SubagentStop`/`TaskCompleted`/`TeammateIdle` blank stdout + "No such file" stderr → non-blocking).
- **JSON output** (stdout, exit 0): universal fields `continue` (bool), `stopReason`, `suppressOutput` (parsed, no effect), `systemMessage`, `terminalSequence` (allowlisted OSC/BEL only); nested `hookSpecificOutput` requiring `hookEventName`. Decision patterns (from the docs' "Decision control" table): top-level `decision: "block"` + `reason` for `UserPromptSubmit`, `UserPromptExpansion`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `Stop`, `SubagentStop`, `ConfigChange`, `PreCompact`; `PreToolUse` uses `hookSpecificOutput` fields `permissionDecision` (`"allow"|"deny"|"ask"|"defer"`), `permissionDecisionReason`, `updatedInput`, `additionalContext`; `PermissionRequest` uses `hookSpecificOutput.decision.behavior` (`allow`/`deny`, optional `updatedInput`/permission updates); `PostToolUse` supports `updatedToolOutput`; `SessionStart`/`SubagentStart`/`PostModelSwitch` accept `hookSpecificOutput.additionalContext` (SessionStart also `initialUserMessage`, `watchPaths`, `sessionTitle`, `reloadSkills`); several events (`Setup`, `Notification`, `SessionEnd`, `PostCompact`, `InstructionsLoaded`, `StopFailure`, `Interrupt`, `CwdChanged`, `DirectoryAdded`, `FileChanged`) have no decision control.
- Output string caps: `additionalContext`, `systemMessage`, `initialUserMessage`, and plain stdout capped at **10,000 chars each**; overflow saved to file and replaced by path + ≤2,000-char preview.
- PreToolUse can block with exit 2 or JSON `permissionDecision: "deny"`; `"allow"` skips prompt but deny/ask permission rules still win; PostToolUse can add context/block feedback; PermissionRequest hooks can allow/deny/ask.
- **HTTP hooks** POST JSON input; same JSON output body; error semantics differ (see HTTP response handling).
- **MCP tool hooks** read a single text content item containing JSON output object to block/add context; `isError: true` is non-blocking unless `onFailure: "block"`.
- Hooks disabled globally with `"disableAllHooks": true` (managed hooks only disableable from managed settings); `allowManagedHooksOnly` restricts non-managed hooks. `allowedHttpHookUrls`, `httpHookAllowedEnvVars` limit HTTP hooks.
- Sources: https://code.claude.com/docs/en/hooks#hook-input-and-output , https://code.claude.com/docs/en/hooks#json-output , https://code.claude.com/docs/en/hooks#hooks-in-skills-and-agents

### 8.5 Minimal real examples (from docs)

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [
          {
            "type": "command",
            "command": "/path/to/lint-check.sh"
          }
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
            "type": "http",
            "url": "https://hooks.example.com/pre-tool-use",
            "timeout": 30,
            "headers": { "Authorization": "Bearer $MY_TOKEN" },
            "allowedEnvVars": ["MY_TOKEN"]
          }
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
            "command": "\"${CLAUDE_PROJECT_DIR}\"/.claude/hooks/check-style.sh"
          }
        ]
      }
    ]
  }
}
```

### 8.6 Notes / limitations

- Hooks are deterministic enforcement; permission rules (`deny` > `ask` > `allow`) still apply around them (`PreToolUse` hook allow cannot bypass deny/ask rules; project/skill/subagent hook allow ignored in auto mode from v2.1.345).
- `async` / `asyncRewake` hooks run in background; `Interrupt` ignores async.
- `prompt`/`agent` hooks concurrency cap: 12 at once for >12 prompt/agent hooks on one event.
- Skill hook limits: 1,024 hooks + 16,384 matcher chars per skill source.
- Source: https://code.claude.com/docs/en/hooks , https://code.claude.com/docs/en/permissions#extend-permissions-with-hooks

---

## 9. Artifact kind 8 — Permissions & settings

### 9.1 Settings files & precedence

Strict JSON (no comments/trailing commas). Optional `$schema`: `https://json.schemastore.org/claude-code-settings.json` (schema can lag releases). Files: `~/.claude/settings.json` (user), `.claude/settings.json` (shared project, commit), `.claude/settings.local.json` (local project, auto-gitignored when Claude writes it; in a git repo usually kept at repo root), managed `managed-settings.json` + MDM/server-managed; `--settings <file-or-json>` per session; `~/.claude.json` holds global config/account/MCP/trust (not general settings).

Precedence (highest first): **managed settings > command line `--settings` > `.claude/settings.local.json` > `.claude/settings.json` > `~/.claude/settings.json`**. For most keys, higher level replaces lower. **List keys merge** across files (e.g. `permissions.allow`); exceptions include `fallbackModel` (whole value), `modelPicker`, managed `availableModels`, per-model `modelSettings`. A few security keys honor stricter values from lower scopes (full table in settings docs). Key-specific flags/env vars can override regardless of file level (e.g. `--model`, `ANTHROPIC_MODEL`). Project allow rules and `additionalDirectories` wait for workspace trust; deny/ask apply immediately.

Sources: https://code.claude.com/docs/en/settings , https://code.claude.com/docs/en/settings-reference

### 9.2 Permissions schema

All under `permissions` object:

| Field | Type | Meaning |
|---|---|---|
| `allow` | string[] of rule strings | Auto-approve matching tool uses. |
| `ask` | string[] of rule strings | Force prompt even in approving modes; in `dontAsk` matched calls are denied. |
| `deny` | string[] of rule strings | Block matching uses; bare tool/glob name removes tool from context. Also excludes matching files from discovery/search. |
| `additionalDirectories` | string[] paths | Extra working directories. |
| `defaultMode` | `"default"`/`"manual"`, `"acceptEdits"`, `"plan"`, `"auto"`, `"dontAsk"`, `"bypassPermissions"` | Starting permission mode. `auto` and `bypassPermissions` ignored from project/local settings (set in user/managed or CLI flag). |
| `disableBypassPermissionsMode` | `"disable"` | Blocks `bypassPermissions` and ignores agent `permissionMode: bypassPermissions`. |
| `denyInsteadOfPrompting` | boolean | Auto-deny anything that would prompt (user/managed/`--settings` only). v2.1.319+. |
| `blockReadsOutsideWorkingDirectories` | boolean | File tools refuse reads outside working dirs in every mode (file tools only). |
| `blockWritesOutsideWorkingDirectories` | boolean | Write/Edit/NotebookEdit refuse writes outside working dirs in every mode. |

- Rule syntax: `Tool` or `Tool(specifier)`. Examples: `Bash(npm run *)`, `Bash(git commit *)`, `Read(./.env)`, `Read(./secrets/**)`, `Edit(/src/**)`, `WebFetch(domain:example.com)`, `Skill(deploy *)`, `Agent(Explore)`, `mcp__github__get_*`, `Cd(~/code/**)`.
- Evaluation order: **deny → ask → allow**; first match wins, specificity irrelevant. Bare `Bash` / `Bash(*)` deny removes the tool from context. Tool-name globs allowed for deny/ask (`"*"`, `"mcp__*"`); allow globs only after literal `mcp__<server>__` prefix.
- Parameter rules for deny/ask: `Tool(param:value)` on top-level input fields, e.g. `Agent(model:opus)`, `Bash(run_in_background:true)`; `*` wildcard inside value; not allowed for primary content fields (`command`, `file_path`, `path`, `url`). Not allowed on `mcp__` rules in settings (skipped).
- Permission modes summary:
  - `default` (Manual): prompts before most edits, shell commands, network requests; read-only tools within working dirs allowed.
  - `acceptEdits`: auto-accepts file edits and common filesystem commands (`mkdir`, `touch`, `mv`, `cp`) in working dirs/additional dirs.
  - `plan`: read/explore, no normal edits (plan files allowed).
  - `auto`: background classifier reviews shell/network/other actions instead of routine prompts.
  - `dontAsk`: auto-denies everything that would prompt; pre-approved tools and no-approval actions still run.
  - `bypassPermissions`: skips prompts except actions no mode auto-approves (warning: protected paths `.git`, `.claude` still skipped!). 
- `PreToolUse`/`PermissionRequest` hooks can add allow/deny/ask decisions; deny/ask permission rules always evaluated regardless of hook allow; blocking hook exit 2 stops before permission rules.
- `dontAsk` denies `AskUserQuestion` and some other calls even if allowed; `permissions.deny` cannot remove `EndConversation` while other tools remain.
- Sources: https://code.claude.com/docs/en/permissions , https://code.claude.com/docs/en/permissions#permission-modes , https://code.claude.com/docs/en/settings-reference#permissions

### 9.3 Example settings (adapted from docs)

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

### 9.4 Other relevant settings keys (types checked against reference)

| Key | Type | Purpose |
|---|---|---|
| `model` | string | Default model (alias or full ID). |
| `effortLevel` | string (`low`…`max`) | Default effort. |
| `env` | map<string,string> | Env vars for sessions/subprocesses. |
| `hooks` | object | Hook configuration (section 8). |
| `permissions` | object | Section 9.2. |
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
| `enabledPlugins` | map<`"plugin@marketplace"`, boolean> | Enable/disable plugins per scope; managed false blocks install. |
| `extraKnownMarketplaces` | map<name, `{source: {...}, autoUpdate?: boolean}`> | Register marketplaces; alias `additionalMarketplaces`. |
| `pluginConfigs` | map | Stored non-sensitive `userConfig` answers. |
| `strictKnownMarketplaces` | array | Managed allowlist of marketplace sources. |
| `statusLine`, `outputStyle`, `language`, `cleanupPeriodDays`, `includeGitInstructions`, `attribution`, `autoCompactWindow`, `defaultShell`, etc. | various | See settings index; many exist. |

Full searchable index: https://code.claude.com/docs/en/settings-reference . Scope guidance (User/Project/Local/Managed/Any file/Global config) is in its index table; e.g. `allowManagedPermissionRulesOnly` is Managed-only, `autoMode` User/Managed-only, `model` any file.

### 9.5 Not supported / caveats

- `permissions.defaultMode: "auto"` and `"bypassPermissions"` do **not** take effect from project/local settings (v2.1.257+); use user/managed or `--permission-mode`.
- Bare `Bash` deny removes Bash (and PowerShell per docs); `dontAsk` cannot prompt; deny cannot be overridden by allow/hook.
- JSON comments are syntax errors in Claude settings (`settings.json` strict JSON), unlike OpenCode JSONC.
- Permission rules are not OS sandbox enforcement; Bash deny patterns can be bypassed by shell wrappers/aliases etc.; use sandbox for OS-level enforcement.

---

## 10. Artifact kind 9 — Plugins / extensions bundles & marketplaces

### 10.1 Plugin directory layout

A plugin is a directory with optional manifest `.claude-plugin/plugin.json` (only `name` required; without manifest Claude loads standard layout and takes name from marketplace entry/dir). Components at plugin root (not inside `.claude-plugin/`):

```text
my-plugin/
├── .claude-plugin/plugin.json
├── skills/<skill>/SKILL.md         # or root SKILL.md single skill
├── commands/<name>.md              # legacy commands
├── agents/<name>.md                # recursive; subfolders become :segments
├── hooks/hooks.json                # hook config; optional JS mods under modules key
├── .mcp.json                       # MCP servers
├── .lsp.json                       # LSP servers
├── output-styles/<name>.md
├── workflows/<name>.js             # dynamic workflows
├── themes/<slug>.json              # experimental.themes or top-level themes
├── monitors/monitors.json          # experimental.monitors
└── bin/                            # executables added to PATH while enabled
```

Source: https://code.claude.com/docs/en/plugins/components

### 10.2 `.claude-plugin/plugin.json` fields

| Field | Type | Meaning |
|---|---|---|
| `$schema` | string URL | Schema URL for editors; ignored at load. |
| `name` | string | Required; kebab-case; no spaces, `@`, `:`, path separators, control/bidi chars; all components namespaced under it. Reserved starts `claude-`, `anthropic-`, `anthropics-`, `cc-plugin-` etc. |
| `displayName` | string | UI name; marketplace entry `displayName` wins. |
| `version` | string | Pins plugin version until changed (not validated semver); marketplace entry `version` loses to manifest. |
| `description` | string | Short UI explanation. |
| `author` | `{name: string (required), email?: string, url?: string}` | Author metadata. |
| `homepage` | string URL | Must parse as URL. |
| `repository` | string URL | Not validated. |
| `license` | string | SPDX id. |
| `keywords` | string[] | Tags. |
| `metadata` | object | Free-form; ignored by Claude Code. |
| `icon`, `documentationUrl`, `supportUrl`, `privacyPolicyUrl`, `termsOfServiceUrl` | string | Directory-listing fields; Claude Code ignores at load. |
| `defaultEnabled` | boolean | Start enabled when not set in `enabledPlugins`; default `true`. |
| `engines` | `{ "claude-code": "<semver range>" }` | Supported Claude Code versions; requires v2.1.323+. Docs warn that v2.0.15 through v2.1.75 reject the manifest with `Unrecognized key` when this field is present, so omit it for compatibility with those versions. |
| `dependencies` | array of string or `{name, marketplace?, version?}` | Plugin dependencies. |
| `network` | `{ hosts: string[] }` | Declarative hosts reached (validation only; does not allow/block). v2.1.328+. |
| `userConfig` | map<string, option> | Prompted config when enabled; keys identifiers. Option strict fields: `type` (`string\|number\|boolean\|directory\|file`), `title` (required), `description` (required), `required?` bool, `default?` scalar/string[], `options?` string[], `multiple?` bool, `sensitive?` bool, `min?`/`max?` number. |
| `types` | path | `.d.ts` for mods API types. |
| `channels` | array<object> | Message channels bound to MCP servers. |
| `skills` | path or path[] | Additional skill directories (adds to `skills/` scan). |
| `commands` | path, path[], or object map `{name: {source?, content?, description?}}` | Replaces default `commands/` scan; supports inline content. |
| `agents` | path or path[] | Agent `.md` files (no directories); replaces `agents/` scan. |
| `hooks` | path, object, or array | Loaded together with `hooks/hooks.json`. |
| `mcpServers` | path/URL, object, or array | `.json` files, `.mcpb`/`.dxt` bundles, URLs, or inline server configs; loaded together with `.mcp.json`; later server name replaces earlier. |
| `lspServers` | path, object, or array | Loaded with `.lsp.json`. |
| `outputStyles` | path or path[] | Replaces `output-styles/` scan. |
| `workflows` | path or path[] | Replaces `workflows/` scan. |
| `experimental` | object `{themes?, monitors?, evals?}` | Experimental containers; monitors default `monitors/monitors.json`, evals dir. |

Unknown top-level key → stripped (plugin loads; `claude plugin validate` warns). Unknown key inside `userConfig` option / `channels` entry / `lspServers` config / `monitors` entry → error, plugin fails to load. Validate with `claude plugin validate [--strict] ./my-plugin`.

Source: https://code.claude.com/docs/en/plugins/manifest-reference

### 10.3 Minimal manifest and component examples (from docs)

```json
{
  "name": "my-plugin",
  "version": "1.0.0",
  "description": "Review, formatting, and database tools for this team"
}
```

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

### 10.4 Marketplaces

- Catalog file: `.claude-plugin/marketplace.json` at marketplace root. A marketplace is a repo/directory catalog, not a hosted store.
- Top-level fields: `name` (required; identifier letters/digits/`.`/`_`/`-`, starts alnum, no `..`; reserved names include official/community names and `inline`, `builtin`, `skills-dir`, `synced`, `claude-plugin-test`, `claudeai-*`), `owner` (required; `{name, email?, url?}`), `plugins` (required array), `$schema`, `description`, `version`, `metadata.description`, `metadata.version`, `metadata.pluginRoot` (base for bare plugin source names), `forceRemoveDeletedPlugins` (boolean), `allowCrossMarketplaceDependenciesOn` (string[]), `renames` (map name → new name/null).
- Plugin entry: `name` (required), `source` (required), plus every `plugin.json` field; own fields include `description`, `version`, `category`, `tags` (string[]), `strict` (boolean default `true`), `relevance` (object), `dependencies`, `engines`, `defaultEnabled`, `displayName`, `metadata`, `headers` (map), `headersHelper` (string; requires `strict: false`).
- Entry/source formats: relative path string (`./plugins/foo`), `github {repo, ref?, sha?}`, `url {url, ref?, sha?}`, `git-subdir {url, path, ref?, sha?}`, `npm {package, version?, registry?}`, `archive {url, sha256}`, `command {command, timeout?, mode?}`. Marketplace sources in settings include `github {repo}`, `git {url}`, `url {url, headers?, headersHelper?}`, `file {path}`, `directory {path}`, `settings {name, plugins}`.
- Strict mode: with `plugin.json` present, `strict: true` appends entry component fields (hooks matchers replace manifest's per event); `strict: false` + entry component fields → conflict, plugin fails to load. Entry `mcpServers`, `lspServers`, `userConfig`, `channels` don't apply when `plugin.json` present.
- Enable scope: user / project (`.claude/settings.json` `enabledPlugins`; doesn't install on teammates' machines) / local; managed settings can force-enable/block. Installed files in `~/.claude/plugins/`.
- Minimal marketplace example (adapted):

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

- Source: https://code.claude.com/docs/en/plugins/marketplace-reference , https://code.claude.com/docs/en/settings-reference#extraknownmarketplaces , https://code.claude.com/docs/en/settings-reference#enabledplugins

### 10.5 Plugin path variables, user config, hooks

- Plugin path placeholders: `${CLAUDE_PLUGIN_ROOT}` (installation directory), `${CLAUDE_PLUGIN_DATA}` (persistent data dir surviving updates), `${CLAUDE_PROJECT_DIR}` (stable project root), `${user_config.KEY}` (userConfig value; allowed in MCP/LSP config, exec-form hook `args`, skill/agent content; rejected in shell-form hook commands, monitor commands, MCP `headersHelper`). Hook processes also get env `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA`, `CLAUDE_PLUGIN_OPTION_<KEY>`.
- Plugin hooks load when plugin enabled regardless of whether a plugin skill/command is used; same `hooks` format as settings; optional top-level `description`.
- Plugin skills/commands/agents namespaced `/plugin:name`; plugin agents get `@agent-plugin:name`; plugin MCP tools `mcp__plugin_<plugin>_<server>__<tool>`.
- Sources: https://code.claude.com/docs/en/plugins/components , https://code.claude.com/docs/en/plugins/manifest-reference#user-configuration

### 10.6 Not supported / caveats

- Plugin `CLAUDE.md` at root is **not** loaded as project context; use a skill/hook instead.
- Plugin subagents ignore `permissionMode`, `hooks`, `mcpServers`, `initialPrompt` (security).
- Mods (JavaScript in-process hooks/UI) are a newer plugin subtype in docs (https://code.claude.com/docs/en/plugins/mods/overview); not covered in detail here.
- claude.ai/Cowork plugin component support differs from Claude Code; see Anthropic docs (out of scope).
- No plugin manifest `settings` or arbitrary permission contribution field documented; plugin hooks/servers run with user privileges.

---

## 11. Tool names, model names, and conceptual mapping

### 11.1 Built-in tool names (canonical strings for permissions, subagent `tools`, skill `allowed-tools`, hook matchers)

From https://code.claude.com/docs/en/tools-reference :

- Core file/shell/search: `Read`, `Write`, `Edit`, `NotebookEdit`, `Bash`, `PowerShell`, `Glob`, `Grep`, `LSP`, `Monitor`, `EnterWorktree`, `ExitWorktree`.
- Interaction/planning: `AskUserQuestion`, `EnterPlanMode`, `ExitPlanMode`, `Agent`, `Skill`, `Workflow`, `SendMessage`, `ListAgents`, `TaskCreate`, `TaskGet`, `TaskList`, `TaskUpdate`, `TaskStop`, `TodoWrite` (disabled by default in favor of Task* tools), `CronCreate`, `CronDelete`, `CronList`, `ScheduleWakeup`.
- Web/external: `WebFetch`, `WebSearch`, `ToolSearch`, `WaitForMcpServers`, `ListMcpResourcesTool`, `ReadMcpResourceTool`, `McpEvents`, `Artifact`, `PushNotification`, `RemoteTrigger`, `ReportFindings`.
- Misc/feature-gated: `REPL` (Code Mode), `ListPlugins`, `ListSkills`, `SearchPlugins`, `SearchSkills`, `SuggestPluginInstall`, `SuggestSkills`, `SendUserFile`, `ShareOnboardingGuide`, `SubagentHandback`, `propose_skills`, `CodeHost`, `EndConversation`, `SendFeedback` (removed 2026-12-07), `TaskOutput` (removed v2.1.277).
- Notes: `Glob` and `Grep` are documented as absent by default on macOS/Linux/WSL in the current tools table (Claude uses shell search instead); availability varies by surface/feature flags. Source: https://code.claude.com/docs/en/tools-reference
- MCP naming: `mcp__<server>__<tool>` (server chars outside `A-Za-z0-9_-` become `_`); plugin MCP: `mcp__plugin_<plugin>_<server>__<tool>`; hook matchers use bare tool names (not `Bash(...)` permission syntax).
- Permission rule specifiers by tool: `Bash(cmd *)`, `PowerShell(cmd *)`, `Read/Grep/Glob/LSP(path)`, `Edit/Write/NotebookEdit(path)` (Edit allow rule also grants Read; Read deny also blocks Edit/Write), `Skill(name *)`, `Agent(AgentName)`, `Agent(param:value)`, `WebFetch(domain:host)`, `Cd(path)`, `mcp__server__*`. `WebSearch` has no specifier. Source: https://code.claude.com/docs/en/tools-reference#configure-tools-with-permission-rules-and-hooks , https://code.claude.com/docs/en/permissions

### 11.2 Model names / aliases

- Aliases resolved by `/model`, `--model`, settings `model`, skill `model`, subagent `model`: `default` (special), `best` (= `opus`), `fable`, `sonnet`, `opus`, `haiku`, `sonnet[1m]`, `opus[1m]`, `opusplan` (Opus in plan mode, Sonnet for execution), plus `inherit` (skills/subagents).
- Current Anthropic API resolutions per model-config docs: `opus` → Opus 5.5, `sonnet` → Sonnet 5.5, `haiku` → Haiku 5.5, `fable` → Fable 5.2 (or Fable 5 in Claude apps gateway). Full IDs shown in docs include `claude-opus-5-5`, `claude-sonnet-5`, `claude-sonnet-5-5`, `claude-fable-5-2`, `claude-fable-5`, `claude-opus-4-6`, `claude-sonnet-4-5`, etc. Aliases resolve differently on Bedrock/Vertex/Foundry; pin with full ID or `ANTHROPIC_DEFAULT_*_MODEL`.
- Subagent `model` accepts `sonnet`, `opus`, `haiku`, `fable`, full model ID, or `inherit`; per-invocation Agent model alias > definition > `CLAUDE_CODE_SUBAGENT_MODEL` > parent.
- Source: https://code.claude.com/docs/en/model-config , https://code.claude.com/docs/en/sub-agents#choose-a-model

### 11.3 Conceptual mapping (Claude → generic harness)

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

## 12. Conversion notes — what is lossy to/from Claude Code

### 12.1 Into Claude Code (other harness → Claude)

- **Instruction hierarchy**: Claude concatenates all `CLAUDE.md` files; it has no true override semantics. Codex's `AGENTS.override.md` cannot be represented directly (either use `AGENTS.md` support with `claude-md-or-agents-md`, or flatten/rename into `CLAUDE.md`); Claude ignores `AGENTS.override.md` and `.agents/` unless migrated. OpenCode's nearest-first per-directory combine differs from Claude's broadest-to-most-specific order, so ordering changes. Source: https://code.claude.com/docs/en/memory
- **Imports**: Codex/OpenCode have no `@import` expansion; flattening files loses composition unless converted to `@path` lines. Claude imports max depth 4; external imports require approval (may silently stay disabled). Source: https://code.claude.com/docs/en/memory#import-additional-files
- **Rule scoping**: Claude path globs (`paths`) have no direct equivalent in Codex/OpenCode; converting from them requires directory splitting. Claude `paths` accepts only one field, globs relative to `.claude` parent or primary cwd (not configurable per-rule base path), has 1,000-pattern/4 MiB expansion budget; any `globs`/`alwaysApply` fields from other tools must be mapped to `paths` or dropped. Source: https://code.claude.com/docs/en/memory#path-specific-rules
- **Skills**: `$ARGUMENTS` / `$N` / named `$name` and `` !`cmd` `` dynamic context are Claude-specific (OpenCode commands support `$ARGUMENTS`/`$N` and `!`; Codex skills do not document argument placeholders; OpenCode skills do not document shell injection/args). `allowed-tools`/`disallowed-tools`, `context: fork`, `agent`, `background`, `effort`, `paths`, `when_to_use`, `arguments`, `shell`, `hooks` frontmatter have no equivalents in Codex/OpenCode and are lossy. Claude command files = skills minus name/paths; if a target only has flat commands, supporting files/scripts require changing layout. Sources: https://code.claude.com/docs/en/skills , Codex/OpenCode docs in sibling files.
- **Commands**: Claude's migrated `.claude/commands/` files conflict by name with skills (skills win); other harnesses may allow both commands and skills with distinct namespaces. OpenCode command arguments with "highest positional consumes rest" and missing positions becoming empty differ from Claude's "missing indexed stays literal" and named missing → empty. Codex deprecated prompts use `$KEY=value` named arguments and `/prompts:name`; Claude has no `$KEY=value` parser (only positional `$name` from `arguments`). Shell injection in OpenCode commands runs outside permission flow; Claude injects with permission checks. Source: https://code.claude.com/docs/en/skills , OpenCode commands doc.
- **Workflows**: Claude dynamic workflows are JavaScript scripts with special runtime globals (`agent`, `pipeline`, `parallel`, `phase`, `log`, `args`) and deterministic-time restrictions; neither OpenCode nor Codex documents a comparable JS workflow artifact. Export to skills/commands or external orchestration; this is inherently lossy (plugin bundling, plugin namespacing). Source: https://code.claude.com/docs/en/workflows
- **Subagents**: YAML/Markdown + tool allow/deny lists is Claude-specific. Codex custom agents are TOML with required `name`/`description`/`developer_instructions`, optional model/effort/feature disables, **cannot override sandbox/approval/MCP/provider or tool allowlist**; OpenCode agents are Markdown/YAML/JSONC with `permissions` action/resource/effect rules, `mode` (primary/subagent/all), model variants, and no tools allowlist field by name. Claude `permissionMode` (plan/bypass/etc.), `hooks`, `mcpServers`, `skills` preload, `omitClaudeMd`, `isolation`, `memory` have no Codex equivalents; OpenCode subagents have own permissions, no hooks/mcpServers scoping. Plugin subagents lose permissionMode/hooks/mcpServers/initialPrompt. Sources: https://code.claude.com/docs/en/sub-agents , Codex subagents doc, OpenCode agents doc.
- **MCP**: Claude supports `http` (streamable-http), `sse` (deprecated), `ws`, `stdio`; Codex supports stdio + Streamable HTTP only; OpenCode V2 supports local stdio + remote Streamable HTTP only. SSE/WebSocket must be converted or dropped. Claude `timeout` in **ms**, OpenCode `timeout` object `{startup,catalog,execution}` in ms, Codex `startup_timeout_sec`/`tool_timeout_sec` in **seconds**. Claude env expansion `${VAR}`/`${VAR:-default}`; OpenCode `{env:VAR}`/`{file:...}`; Codex native TOML strings/env vars. `.mcp.json` entry without `type` fails in Claude but Codex/other configs may infer; add explicit type. Plugin MCP tool naming differs (`mcp__plugin_<plugin>_<server>__<tool>` vs generic `mcp__<server>__<tool>`, OpenCode `<server>_<tool>`). Sources: https://code.claude.com/docs/en/mcp , OpenCode MCP doc, Codex MCP doc.
- **Hooks**: Claude has 5 handler types (`command`, `http`, `mcp_tool`, `prompt`, `agent`); Codex supports `command` and `mcp_tool` (prompt/agent parsed but skipped); OpenCode has JS/TS plugin runtime hooks only (no declarative JSON hook config). Claude `if` permission-rule filter with `Edit(*.ts)` etc does not map to Codex regex `matcher`/OpenCode plugin logic. Event names overlap partially (`PreToolUse`, `PostToolUse`, `SessionStart`, `SessionEnd`, `SubagentStart/Stop`, `UserPromptSubmit`, `Stop`, `PreCompact`, `PostCompact`, `PermissionRequest`), but Claude has many more events (`Notification`, `TaskCreated`, etc.); hook contracts differ (Claude exit 0/2 + JSON schema, Codex exit 0/2 + JSON with `hookSpecificOutput`, OpenCode mutates event objects). Claude hook output `permissionDecision: ask` not supported in Codex. Hooks require trust in Codex, workspace trust for project subagent hooks in Claude. Source: https://code.claude.com/docs/en/hooks , Codex hooks doc, OpenCode plugin server doc.
- **Permissions/settings**: Claude rules are `Tool(specifier)` strings with deny→ask→allow evaluation across merged lists; OpenCode uses ordered `permissions` array with last-match-wins and default allow-all base policy; Codex uses sandbox/approval/rules/permission-profile model with no per-tool allow/ask/deny rule strings. Mapping allow/deny lists is inherently approximate. Claude `permissions.ask` has no direct Codex equivalent. `defaultMode` semantics (auto classifier, dontAsk, plan, bypassPermissions) don't map 1:1; Codex `approval_policy` values are `on-request|never|granular`, plus `sandbox_mode` and optional `default_permissions` profiles. Claude lists merge; Codex config layers overlay single keys with closest-wins; OpenCode arrays/objects have their own merge rules. Sources: Claude permissions doc, OpenCode permissions doc, Codex permissions/permission-modes docs.
- **Plugins/marketplaces**: Claude marketplace format rich (`.claude-plugin/marketplace.json`, strict mode, sources, deps, userConfig, engines); Codex plugins use Agent Plugins (`plugin.json` + `mcp.json` + skills + hooks) or legacy `.codex-plugin/plugin.json` and Codex marketplaces at `.agents/plugins/marketplace.json`, plus it accepts "legacy and Claude-compatible manifests" but exact supported subset is not fully specified in fetched docs (UNVERIFIED). OpenCode has npm/Git/local plugin packages with `package.json` exports and no documented marketplace manifest. Lossy: Claude `userConfig` prompts, channels, LSP servers, output styles/themes/monitors/mods, dependency/version constraints, marketplace source types (`archive`, `command`, etc.) do not have equivalents. Source: https://code.claude.com/docs/en/plugins/marketplace-reference , https://developers.openai.com/plugins/build/plugins , OpenCode plugins doc.
- **Tool/model vocabulary**: Claude tool names (`Read`, `Edit`, `Write`, `Bash`, `Grep`, `Glob`, `WebFetch`, `WebSearch`, `Agent`, `Skill`, `AskUserQuestion`, `ExitPlanMode`, MCP names, plugin MCP names) are canonical capability classes. Map `Bash`↔Codex `Bash`/`exec_command`/`shell` action↔OpenCode `shell`; `Read/Write/Edit`↔Codex `apply_patch` + file tools↔OpenCode `read`/`edit`/`write`/`patch`; `Agent`↔Codex subagent tools/OpenCode `subagent`; `Skill`↔Codex skills/OpenCode `skill`; `WebFetch`↔Codex hosted web (not hookable)↔OpenCode `webfetch`. Permission matchers use different vocabularies and naming (`mcp__...` vs normalized `<server>_<tool>`). Model aliases (`opus`, `sonnet`, `haiku`, `fable`) are Claude-specific; Codex uses OpenAI model slugs (`gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6-luna`), OpenCode uses `provider/model#variant`. Source: docs cited above.
- **Claude's own `/import` helper** imports other agents' configs into Claude by appending copies of instruction files and carrying over MCP servers, commands, subagents, skills (docs mention `/import`; `/init` recognizes Cursor, Copilot, and optionally AGENTS.md/Devin/Windsurf/Cline rules). Codex `/import` in turn imports Claude Code/Cursor setup: instruction files→`AGENTS.md`, `settings.json`→`config.toml`, skills, plugins, project memories→Memories, MCP→MCP config, hooks, slash commands→Skills, subagents→subagents. Both directions are partial and docs flag tool restrictions, MCP auth, hook behavior, and argument/shell interpolation placeholders for review. Sources: https://code.claude.com/docs/en/memory#migrate-instructions-from-other-tools , https://learn.chatgpt.com/docs/import

### 12.2 Out of Claude Code (Claude → other harness) quick lossy list

- `@import` expansion (Codex/OpenCode have no documented import syntax) — must inline.
- `paths` frontmatter (Codex has no glob rule files; OpenCode has no rule files) — split by directory or convert to generated agent/skill instructions.
- `CLAUDE.local.md` private overlay (no named local instruction file in Codex/OpenCode; could go into user-level `AGENTS.md` or ignored/local-only config).
- Auto memory (`MEMORY.md` + topic files) — Codex has separate opt-in Memories store (not manually authored); OpenCode has no documented auto-memory equivalent.
- Skill frontmatter fields `disable-model-invocation` (OpenCode supports; Codex uses `agents/openai.yaml` `policy.allow_implicit_invocation`), `user-invocable` (no Codex equivalent), `allowed-tools`/`disallowed-tools`, `model`/`effort`, `context: fork`, `agent`, `background`, `hooks`, `paths`, `arguments`, `when_to_use`, `argument-hint`, `shell` (no Codex/OpenCode equivalents documented).
- Dynamic shell injection `` !`cmd` `` in skills/commands: OpenCode commands support `!`; OpenCode skills do not; Codex does not. Claude substitutions `${CLAUDE_*}` have no equivalents.
- `.claude/commands/` legacy files + colon namespace paths: Codex deprecates custom prompts and points to skills; OpenCode commands use slash-separated nested names (`/team/review`), not colons.
- Dynamic workflows `.claude/workflows/*.js`: no equivalent.
- Subagent `permissionMode`, `tools`/`disallowedTools`, `skills` preload, `mcpServers` scoping, `hooks`, `memory`, `isolation: worktree`, `omitClaudeMd`, `background`, `maxTurns`, `initialPrompt`: no equivalents across Codex/OpenCode (OpenCode has `steps`, `hidden`, `color`, `disabled`, `request`, permissions, model, system, mode; Codex has model/effort/features/skills config only).
- MCP `ws`/`sse` transports, `headersHelper` (OpenCode remote has only headers/oauth; Codex has `http_headers_helper`), `oauth` object shape differences (Claude camelCase `clientId`/`callbackPort`, OpenCode snake_case `client_id`/`callback_port`, Codex TOML snake_case `client_id`/`callback_url`), MCP `prompt`/`skills` support differ.
- Hooks: HTTP/prompt/agent handler types absent in Codex/OpenCode; Claude events (`InstructionsLoaded`, `PreSkillShellCommand`, `MessageDisplay`, `TaskCreated`, etc.) absent; `if` rule filters absent; exit/JSON schemas differ; OpenCode hooks require rewriting to TypeScript plugin API; Codex trust review adds friction.
- Permissions: Claude `Tool(specifier)` allow/ask/deny and permission modes absent in OpenCode (ordered action/resource/effect array) and Codex (sandbox/approval/rules/profiles). `additionalDirectories` ↔ OpenCode `external_directory` permission / Codex `writable_roots`/permission profiles; tool/command/path glob syntaxes differ (`*` semantics, relative anchors, `domain:` vs URL patterns).
- Plugins: Claude `userConfig`, `${user_config.KEY}`, channels, mods, LSP, output styles/themes/monitors, plugin `network`, `engines`, dependency ranges, marketplace archive/command sources, strict mode are not portable. Codex hooks in plugins are manual-install only (not public directory); OpenCode has no marketplace catalog format.
- Model aliases and `/model` values are provider-specific; rewrite to full IDs or target aliases.

### 12.3 Open questions / UNVERIFIED

- Exact hard upper bound on a single skill body or workflow file size is not stated in the fetched docs (only guidelines/listing caps and compaction budgets). Marked UNVERIFIED.
- Exact behavior of Claude reading non-Anthropic `AGENTS.md` imports/fallbacks in every provider mode is version-dependent (docs note Bedrock/telemetry-disabled sessions required v2.1.281+). Marked as version-gated, not unverified.
- Plugin "mods" API and claude.ai/Cowork parity were not researched in depth (out of assigned artifact scope).
