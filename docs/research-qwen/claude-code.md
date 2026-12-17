# Claude Code — Artifact Research

> Researched: 2026-12-17. RESEARCH ONLY — no app code.
> Every claim cites an official docs URL. Items that could not be confirmed against a fetched page are marked **UNVERIFIED**.
> Docs base: `https://code.claude.com/docs/en/<page>` (index: `https://code.claude.com/docs/llms.txt`).

## Overview & docs consulted

Claude Code is Anthropic's CLI coding agent. Its customization surface: `CLAUDE.md` instruction files, path-scoped rules, Agent-Skills-format skills (custom slash commands were merged into skills), Markdown subagents, JSON hooks in settings, `permissions` rules in settings, MCP servers, and plugins distributed via marketplaces.

Pages consulted (all fetched 2026-12-17 unless noted):

| Topic | URL |
| --- | --- |
| Memory / CLAUDE.md / rules / auto memory | https://code.claude.com/docs/en/memory.md |
| Skills (frontmatter, substitutions, locations; `/slash-commands` redirects here) | https://code.claude.com/docs/en/skills.md |
| Subagents | https://code.claude.com/docs/en/sub-agents.md |
| Hooks reference | https://code.claude.com/docs/en/hooks.md |
| Settings | https://code.claude.com/docs/en/settings.md |
| Settings reference (key list) | https://code.claude.com/docs/en/settings-reference.md |
| Permissions | https://code.claude.com/docs/en/permissions.md |
| MCP | https://code.claude.com/docs/en/mcp.md |
| Plugins overview | https://code.claude.com/docs/en/plugins/overview.md |
| Plugin manifest reference | https://code.claude.com/docs/en/plugins/manifest-reference.md |
| Marketplace reference | https://code.claude.com/docs/en/plugins/marketplace-reference.md |
| Managed settings | https://code.claude.com/docs/en/managed-settings.md |

Notable recent changes:

- **Custom commands merged into skills**: `/docs/en/slash-commands` redirects to the skills page; `.claude/commands/*.md` still works as the older format (same frontmatter except `name` and `paths`). (https://code.claude.com/docs/en/skills.md)
- **AGENTS.md support** requires v2.1.277+ and is controlled by a "Project instructions" setting. (https://code.claude.com/docs/en/memory.md)
- Skills follow the open **Agent Skills** standard (agentskills.io) with Claude Code extensions. (https://code.claude.com/docs/en/skills.md)

---

## 1. Instructions / Memory (`CLAUDE.md`)

### File locations (project + global)

| Scope | Path | Notes |
| --- | --- | --- |
| Managed (enterprise) | `/etc/claude-code/CLAUDE.md` (Linux); `/Library/Application Support/ClaudeCode/` (macOS); `C:\Program Files\ClaudeCode\` (Windows) | Deployed by orgs |
| User (global) | `~/.claude/CLAUDE.md` (or under `CLAUDE_CONFIG_DIR`) | All projects for this user |
| Project | `./CLAUDE.md` or `./.claude/CLAUDE.md` | Checked into the repo |
| Project local | `./CLAUDE.local.md` | Gitignored, machine-specific |

Source: https://code.claude.com/docs/en/memory.md

### Filename conventions

- Fixed names: `CLAUDE.md`, `CLAUDE.local.md`. No frontmatter — plain Markdown.
- `@path/to/file` imports inside a CLAUDE.md pull in other files; max **4 hops**; escape spaces with a backslash; HTML comments are stripped before loading. (https://code.claude.com/docs/en/memory.md)

### Format / schema

No structured schema. Recommendations from the docs: target **under 200 lines** per file; move part-specific instructions into path-scoped rules; imports don't reduce context cost. (https://code.claude.com/docs/en/memory.md)

### Minimal example

```markdown
# Project: acme-api

- Run `npm test` after any change to `src/`.
- Prefer `pnpm` for installing dependencies.
@docs/style-guide.md
```

### Precedence / merge / import rules

- All scopes are **concatenated**, not overriding; loaded broad→specific. Parent-directory CLAUDE.md files load before the project one; within a directory `CLAUDE.local.md` loads after `CLAUDE.md`. Subdirectory CLAUDE.md files load **on demand** when Claude works in those directories. (https://code.claude.com/docs/en/memory.md)
- `claudeMdExcludes` setting excludes files from loading. (https://code.claude.com/docs/en/memory.md)
- Project-root CLAUDE.md survives compaction (re-read from disk after `/compact`); nested ones and `paths:` rules reload on demand. (https://code.claude.com/docs/en/memory.md)

### Argument placeholders

None documented for CLAUDE.md (substitution syntax belongs to skills/hooks — see §3, §7). **Not supported** here.

### Size limits

- Files **> 4 MiB are skipped**. (https://code.claude.com/docs/en/memory.md)
- Soft guidance: < 200 lines per file. (https://code.claude.com/docs/en/memory.md)

### Auto memory (separate mechanism)

- Location: `~/.claude/projects/<project>/memory/MEMORY.md` plus topic files. First **200 lines or 25 KB** (whichever comes first) load at session start. (https://code.claude.com/docs/en/memory.md)
- Memory files may carry frontmatter: `type` ∈ `user` | `feedback` | `project` | `reference`; Claude Code records `modified` as an ISO 8601 timestamp when it writes a frontmatter'd memory file. (https://code.claude.com/docs/en/memory.md)

### AGENTS.md interop

- Claude Code reads `AGENTS.md` directly only in **v2.1.277+**, gated by the "Project instructions" setting (managed via pluginConfigs `cc-plugin-agents-md@builtin`): `claude-md-or-agents-md` (default), `claude-md-and-agents-md`, `claude-md`, `managed-only`. (https://code.claude.com/docs/en/memory.md)

### Tool/model names in artifacts

None — CLAUDE.md is free-form text. Conceptual mapping: closest analogues are Codex `AGENTS.md` and OpenCode `AGENTS.md`.

---

## 2. Rules (path-scoped instructions)

### File locations

| Scope | Path |
| --- | --- |
| Project | `.claude/rules/**/*.md` |
| User (global) | `~/.claude/rules/` |

Source: https://code.claude.com/docs/en/memory.md (Path-specific rules section)

### Filename conventions

Any `.md` filename under `rules/`; subdirectories allowed (`**`). The only frontmatter field read is `paths`; **any other field is ignored without an error**, and the frontmatter is removed before the rule loads. (https://code.claude.com/docs/en/memory.md)

### Format / schema

```yaml
---
paths:
  - "src/**/*.ts"
  - "*.md"
---
Rule body (Markdown instructions)…
```

- `paths`: YAML list **or** comma-separated string of glob patterns. Brace groups multiply patterns (`src/*.{ts,tsx}` → 2). (https://code.claude.com/docs/en/memory.md)
- Rules **without** `paths` load at launch with the same priority as `.claude/CLAUDE.md`. (https://code.claude.com/docs/en/memory.md)
- Unparseable YAML → frontmatter ignored, rule loads as if it had no `paths`; `claude --debug` shows the parse error. (https://code.claude.com/docs/en/memory.md)

### Minimal example

```markdown
---
paths: "src/api/**"
---
- API handlers must validate input with `zod`.
```

### Precedence / merge rules

User rules load **before** project rules. All matching rules concatenate into context. (https://code.claude.com/docs/en/memory.md)

### Argument placeholders

None. **Not supported.**

### Size limits

Per-rule glob budget: **1,000 expanded patterns and 4 MiB** across the whole `paths` list (brace-expanded counts; patterns without braces don't count against it). (https://code.claude.com/docs/en/memory.md)

### Tool/model names

None. Mapping: no direct Codex/OpenCode equivalent (OpenCode has no path-scoped rules; Codex `.rules` are command-permission rules, not instructions).

---

## 3. Skills

### File locations

| Scope | Location |
| --- | --- |
| Enterprise | `.claude/skills/<skill-name>/SKILL.md` in the managed settings directory |
| Personal (global) | `~/.claude/skills/<skill-name>/SKILL.md` |
| Project | `.claude/skills/<skill-name>/SKILL.md` |
| Nested | `<subdir>/.claude/skills/<skill-name>/SKILL.md` (loads for sessions started in/below `<subdir>`) |
| Additional dir | `.claude/skills/...` in any `--add-dir` directory |
| Plugin | `<plugin>/skills/<skill-name>/SKILL.md` (invoked as `/plugin-name:skill-name`) |
| claude.ai-synced | `~/.claude/skills/synced/` (reserved names: `synced`, `anthropic-skills`) |

Source: https://code.claude.com/docs/en/skills.md

Symlinked skill folders are followed; a skill loads once even if several locations point at the same target. (https://code.claude.com/docs/en/skills.md)

### Filename conventions

- Directory per skill; the file **must** be named `SKILL.md`. The directory name (or frontmatter `name`) becomes the `/command`. (https://code.claude.com/docs/en/skills.md)
- Supporting files (scripts, references) live beside `SKILL.md` in the skill directory. (https://code.claude.com/docs/en/skills.md)
- Name resolution on collision: **enterprise > personal > project**. (https://code.claude.com/docs/en/skills.md)

### Format / frontmatter fields

YAML frontmatter between `---` markers + Markdown body. Standard (Agent Skills / agentskills.io) fields: (https://code.claude.com/docs/en/skills.md)

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string | Skill name (display/invocation) |
| `description` | string | When to use the skill; drives automatic invocation |
| `license` | string | Standard field |
| `compatibility` | string | Standard field |
| `metadata` | object | Standard field |
| `allowed-tools` | list | Tools permitted while the skill runs |

Claude Code extensions: (https://code.claude.com/docs/en/skills.md)

| Field | Type | Meaning |
| --- | --- | --- |
| `when_to_use` | string | Extra trigger guidance (truncated with `description`) |
| `argument-hint` | string | Hint shown for arguments |
| `arguments` | — | Argument definitions (see substitutions) |
| `disable-model-invocation` | bool | Stop Claude from auto-invoking; user must type `/name` |
| `user-invocable` | bool | Whether users can invoke it |
| `disallowed-tools` | list | Tools blocked while the skill runs |
| `model` | string | Model override for the skill run |
| `effort` | string | Reasoning-effort override |
| `context` | `fork` | Run in a forked context |
| `agent` | — | Run the skill in a subagent |
| `background` | bool | Background execution |
| `hooks` | object | Hooks scoped to this skill (same format as settings hooks; `once: true` supported only here) |
| `paths` | list/string | Path scoping like rules |
| `shell` | — | Shell-related option |

(Exact types/semantics for every extension field: https://code.claude.com/docs/en/skills.md#frontmatter-reference — field list above verified against that page; treat per-field type granularity beyond this table as UNVERIFIED.)

### Minimal example

```markdown
---
name: summarize-changes
description: Summarize uncommitted changes as a changelog entry.
---
Summarize the current diff:
1. Run `git diff`.
2. Group changes by area.
3. Output a changelog entry.
```

### Precedence / merge rules

Name resolution enterprise > personal > project (§3 locations). Plugin skills are namespaced `/plugin-name:skill-name`. (https://code.claude.com/docs/en/skills.md)

### Argument placeholders

| Placeholder | Meaning |
| --- | --- |
| `$ARGUMENTS` | All arguments |
| `$ARGUMENTS[N]`, `$N` | Nth argument |
| `${CLAUDE_SESSION_ID}` | Session id |
| `${CLAUDE_EFFORT}` | Effort level |
| `${CLAUDE_SKILL_DIR}` | Skill directory |
| `${CLAUDE_PROJECT_DIR}` | Project dir |
| `${CLAUDE_PLUGIN_ROOT}` / `${CLAUDE_PLUGIN_DATA}` | Plugin paths |

Escape a literal `$1` as `\$1`. Dynamic context injection: `!` followed by a shell command in backticks runs the command and injects its output. (https://code.claude.com/docs/en/skills.md)

### Size limits

`description` + `when_to_use` are truncated at **1,536 characters**. (https://code.claude.com/docs/en/skills.md)

### Tool/model names in artifacts

`model` frontmatter accepts Claude model names (e.g. `sonnet`, `opus`, `haiku`, full model IDs — same vocabulary as subagents §5). `allowed-tools`/`disallowed-tools` use Claude tool names (`Bash`, `Read`, `Edit`, …) and MCP tools as `mcp__<server>__<tool>`. (https://code.claude.com/docs/en/skills.md, https://code.claude.com/docs/en/sub-agents.md)

---

## 4. Commands (custom slash commands — legacy)

### Status

**Merged into skills.** `/docs/en/slash-commands` redirects to the skills page. New work should use skills. (https://code.claude.com/docs/en/skills.md)

### File locations

- Project: `.claude/commands/<name>.md`
- Personal: `~/.claude/commands/<name>.md` (same conventions as skills; UNVERIFIED exact personal path — skills page documents the skill dirs; commands follow the same pattern)

### Format

Markdown file; supports the **same frontmatter as skills except `name` and `paths`**. The filename becomes the command (`deploy.md` → `/deploy`). (https://code.claude.com/docs/en/skills.md)

### Minimal example

```markdown
---
description: Deploy to production
argument-hint: [environment]
disable-model-invocation: true
---
Deploy branch $ARGUMENTS to the target environment after running tests.
```

### Precedence / placeholders / limits

Same substitution rules as skills (`$ARGUMENTS`, `$N`, …). No additional size limits documented. (https://code.claude.com/docs/en/skills.md)

### Mapping

- Codex: deprecated custom prompts (`~/.codex/prompts/*.md`) → skills.
- OpenCode: first-class `commands/*.md` artifacts.

---

## 5. Agents (subagents)

### File locations

| Scope | Path |
| --- | --- |
| Project | `.claude/agents/*.md` |
| User (global) | `~/.claude/agents/*.md` |
| Plugin | `<plugin>/agents/*.md` |
| Managed / `--agents` JSON | Enterprise-managed; CLI flag |

Source: https://code.claude.com/docs/en/sub-agents.md

### Filename conventions

Any `.md` filename; the frontmatter `name` is the agent's identity (filename is convention only — UNVERIFIED whether docs state filename is irrelevant; `name` is what matchers use). (https://code.claude.com/docs/en/sub-agents.md, https://code.claude.com/docs/en/hooks.md SubagentStart section)

### Priority

**managed > `--agents` JSON > project > user > plugin.** (https://code.claude.com/docs/en/sub-agents.md)

### Frontmatter fields

Required: (https://code.claude.com/docs/en/sub-agents.md)

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string | Agent name; ≤256 chars; no `:` |
| `description` | string | When the model should delegate to this agent |

Optional (verified field list from https://code.claude.com/docs/en/sub-agents.md):

| Field | Type | Meaning |
| --- | --- | --- |
| `tools` | list | Allowed tool names (e.g. `Read`, `Grep`, `Bash`, `mcp__server__tool`) |
| `disallowedTools` | list | Blocked tool names |
| `model` | string | `sonnet` \| `opus` \| `haiku` \| `fable` \| full model ID \| `inherit` |
| `permissionMode` | string | Permission mode for the agent's session |
| `maxTurns` | number | Turn cap |
| `autoCompactWindow` | number | Compaction window |
| `skills` | list | Skills made available to the agent |
| `mcpServers` | list/object | Inline MCP server defs, or names of configured servers |
| `hooks` | object | Hooks scoped to this agent (settings-hook format) |
| `memory` | `user`\|`project`\|`local` | Persistent memory scope |
| `background` | bool | Run in background |
| `omitClaudeMd` | bool | Don't load CLAUDE.md context |
| `effort` | string | Reasoning effort |
| `isolation` | `worktree` | Run in an isolated git worktree |
| `color` | string | UI color |
| `initialPrompt` | string | First message |
| `experimental.cacheTtl` | — | Cache TTL (experimental) |

Body = the agent's system prompt. (https://code.claude.com/docs/en/sub-agents.md)

### Minimal example

```markdown
---
name: code-reviewer
description: Reviews code for correctness and style. Use after any significant change.
tools: Read, Grep, Glob, Bash
model: sonnet
---
You are a senior code reviewer. Focus on correctness, then style.
```

### Precedence / scoping notes

- MCP tools are named `mcp__<server>__<tool>` inside `tools`. (https://code.claude.com/docs/en/sub-agents.md)
- Plugin subagents **ignore** `hooks`, `mcpServers`, and `permissionMode`. (https://code.claude.com/docs/en/sub-agents.md)
- Frontmatter hooks in a *project* subagent run only after the workspace-trust dialog is accepted for that folder. (https://code.claude.com/docs/en/hooks.md)

### Argument placeholders

None documented (agents are invoked by the model, not by typed arguments). **Not supported.**

### Size limits

`name` ≤ 256 chars, no `:`. No body size limit documented. (https://code.claude.com/docs/en/sub-agents.md)

---

## 6. MCP servers

### File locations / scopes

| Scope | Location | Notes |
| --- | --- | --- |
| Project | `.mcp.json` (repo root) | Shared via VCS; requires user approval |
| Local | `~/.claude.json` (per-project entries) | Default scope for `claude mcp add`; not shared |
| User (global) | `~/.claude.json` (user-scope key) | Available in all projects |
| Plugin | plugin `.mcp.json` / manifest `mcpServers` | Merges |
| claude.ai connectors | Account-level | |
| Managed | `managedMcpServers` | Ranks **above all** |

Source: https://code.claude.com/docs/en/mcp.md

### Precedence

**local > project > user > plugin > claude.ai connectors**; `managedMcpServers` outranks everything. (https://code.claude.com/docs/en/mcp.md)

### Schema (entry fields)

| Field | Type | Meaning |
| --- | --- | --- |
| `type` | `stdio` (implicit) \| `http` (alias `streamable-http`) \| `sse` (**deprecated**) \| `ws` | Transport; `sdk` type only inside SDK hosts |
| `command` | string | stdio: executable |
| `args` | list | stdio: arguments |
| `env` | object | stdio: environment |
| `url` | string | http/sse/ws: endpoint (a URL without `type` is an error) |
| `headers` | object | Static headers |
| `headersHelper` | string | Command printing JSON headers |
| `timeout` | number | Request timeout (ms) |
| `alwaysLoad` | bool | Load eagerly |

Env expansion `${VAR}` and `${VAR:-default}` works in these fields. (https://code.claude.com/docs/en/mcp.md)

### Minimal example (`.mcp.json`)

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp/data"]
    },
    "internal-api": {
      "type": "http",
      "url": "https://internal.example.com/mcp",
      "headers": { "Authorization": "Bearer ${API_TOKEN}" }
    }
  }
}
```

### Argument placeholders

`${VAR}` / `${VAR:-default}` env expansion only; no positional arguments. (https://code.claude.com/docs/en/mcp.md)

### Size limits

None documented. **Not applicable / not documented.**

### Tool naming

MCP tools appear to the model as `mcp__<server>__<tool>` (used in permissions, agent `tools`, hook matchers). (https://code.claude.com/docs/en/sub-agents.md, https://code.claude.com/docs/en/permissions.md)

---

## 7. Hooks

### File locations

| Source | Location |
| --- | --- |
| User settings | `~/.claude/settings.json` |
| Project settings | `.claude/settings.json` |
| Project local settings | `.claude/settings.local.json` |
| Managed settings | `managed-settings.json` (managed settings dir) |
| Plugin | `<plugin>/hooks/hooks.json` or `hooks` field in `plugin.json` |
| Skill frontmatter | `hooks` key in `SKILL.md` |
| Agent frontmatter | `hooks` key in agent `.md` |

Source: https://code.claude.com/docs/en/hooks.md

### Config shape

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "~/.claude/hooks/block-rm.sh",
            "timeout": 10,
            "if": "Bash(rm *)"
          }
        ]
      }
    ]
  }
}
```

- Handler `type`s: `command`, `http`, `mcp_tool`, `prompt`, `agent`. (https://code.claude.com/docs/en/hooks.md)
- Command handler fields include `command`, `args`, `timeout`, `if` (conditional), and `once` (only honored in skill-frontmatter hooks — removed after first successful run). (https://code.claude.com/docs/en/hooks.md)

### Events (verified section list from the hooks reference)

`SessionStart`, `InstructionsLoaded`, `UserPromptSubmit`, `UserPromptExpansion`, `PreSkillShellCommand`, `MessageDisplay`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `PermissionDenied`, `Notification`, `SubagentStart`, `SubagentStop`, `TaskCreated`, `TaskCompleted`, `Stop`, `StopFailure`, `Interrupt`, `TeammateIdle`, `ConfigChange`, `CwdChanged`, `DirectoryAdded`, `FileChanged`, `WorktreeCreate`, `WorktreeRemove`, `PreCompact`, `PostCompact`, `PreModelSwitch`, `PostModelSwitch`, `SessionEnd`, `Elicitation`, `ElicitationResult`. (https://code.claude.com/docs/en/hooks.md)

### Input / output contract

- Commands receive JSON on stdin (common fields include `session_id`, `tool_name`, `tool_input`, `cwd` — per-event tables in the reference). Exit code **2 blocks** the action (stderr shown to Claude/model). (https://code.claude.com/docs/en/hooks.md)
- JSON output can carry `hookSpecificOutput.permissionDecision` (`allow`/`deny`/`ask`) for `PreToolUse`/`PermissionRequest`; `"ask"` shows a source label (`[settings]`, `[plugin:<name>]`, `[skill]`). (https://code.claude.com/docs/en/hooks.md)

### Merge rules

Hook entries **merge across settings levels** (user/project/local/managed all contribute). Matcher semantics per event documented in "Matcher patterns". (https://code.claude.com/docs/en/hooks.md)

### Placeholders

`${CLAUDE_PROJECT_DIR}`, `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}` are available in hook commands. (https://code.claude.com/docs/en/hooks.md)

### Size limits

None documented for hook config. **Not documented.**

---

## 8. Permissions / Settings

### File locations & precedence

| File | Scope |
| --- | --- |
| `~/.claude/settings.json` | User |
| `.claude/settings.json` | Project (shared) |
| `.claude/settings.local.json` | Project local (gitignored) |
| `managed-settings.json` | Managed/enterprise |
| `--settings` CLI flag | Session |

**Precedence (highest first): managed > `--settings` > local > project > user.** List-valued keys (e.g. `permissions.allow`) **merge** across levels. (https://code.claude.com/docs/en/settings.md)

`~/.claude.json` is separate global *state* (onboarding, per-project trust, user-scope MCP) — not the settings file. (https://code.claude.com/docs/en/mcp.md, https://code.claude.com/docs/en/settings.md)

### Schema

- Strict JSON (no comments). `$schema`: `https://json.schemastore.org/claude-code-settings.json`. (https://code.claude.com/docs/en/settings.md)
- Permission rules live in `permissions.allow` / `permissions.ask` / `permissions.deny` arrays using `Tool(specifier)` syntax: (https://code.claude.com/docs/en/permissions.md)

```json
{
  "permissions": {
    "allow": ["Bash(npm run lint)", "Read(./.env)", "Edit(src/**)"],
    "deny": ["Bash(rm -rf *)"]
  }
}
```

- Project allow rules interact with the **workspace trust** dialog (project settings/hooks from an untrusted folder don't run). (https://code.claude.com/docs/en/permissions.md)
- Full key list: https://code.claude.com/docs/en/settings-reference.md (e.g. `claudeMdExcludes`, `enabledPlugins`, `extraKnownMarketplaces`, `strictKnownMarketplaces`, `strictPluginOnlyCustomization`, `disableCommandPluginSources` — see those pages for semantics).

### Argument placeholders

Permission specifiers support `*` wildcards inside the tool spec (e.g. `Edit(src/**)`). Hook commands support `${CLAUDE_PROJECT_DIR}` etc. (https://code.claude.com/docs/en/permissions.md, https://code.claude.com/docs/en/hooks.md)

### Size limits

None documented. **Not documented.**

### Mapping

- OpenCode: `permissions: [{action, resource, effect}]` ordered rules (different model — see opencode.md).
- Codex: `approval_policy` + `sandbox_mode` + Starlark `prefix_rule` files + permission profiles (different model — see codex.md).

---

## 9. Plugins

### Manifest

- File: `.claude-plugin/plugin.json` at the plugin root (optional in some flows; when present `name` is required, kebab-case). (https://code.claude.com/docs/en/plugins/manifest-reference.md)
- Verified manifest fields: `displayName`, `version`, `description`, `author` (`name` required; `email`, `url`), `homepage`, `repository`, `license`, `keywords`, `metadata`, `defaultEnabled`, `engines.claude-code` (semver range), `dependencies`, `network.hosts`, `userConfig`, `channels`, `skills`, `commands`, `agents`, `hooks`, `mcpServers`, `lspServers`, `outputStyles`, `workflows`, `experimental` (`themes`, `monitors`, `evals`). (https://code.claude.com/docs/en/plugins/manifest-reference.md)
- Component behavior in the manifest: `skills` **adds** to defaults; `commands`/`agents` **replace** directory defaults; `hooks` **merges** with `hooks/hooks.json`; `mcpServers` **merges**. (https://code.claude.com/docs/en/plugins/manifest-reference.md)
- `userConfig` entries: `type` ∈ `string`|`number`|`boolean`|`directory`|`file` plus `title`, `description`, `required`, `default`, `options`, `multiple`, `sensitive`, `min`, `max`. Referenced as `${user_config.KEY}`; also exposed as env `CLAUDE_PLUGIN_OPTION_<KEY>`. (https://code.claude.com/docs/en/plugins/manifest-reference.md)

### Standard layout

`skills/`, `commands/`, `agents/`, `hooks/hooks.json`, `.mcp.json`, `.lsp.json`, `output-styles/`, `themes/`, `workflows/`, `bin/` (added to PATH). Components are namespaced `plugin-name:component` (e.g. `/my-plugin:skill`, agent type `my-plugin:reviewer`). (https://code.claude.com/docs/en/plugins/overview.md, https://code.claude.com/docs/en/hooks.md)

### Minimal example (`plugin.json`)

```json
{
  "name": "my-plugin",
  "description": "Team workflows",
  "version": "1.0.0",
  "author": { "name": "Platform Team" }
}
```

### Marketplace

- File: `.claude-plugin/marketplace.json` at the marketplace root; relative plugin sources resolve from the root, not from `.claude-plugin/`. (https://code.claude.com/docs/en/plugins/marketplace-reference.md)
- Top-level fields: **required** `name`, `owner` (`name` required; `email`, `url`), `plugins` (array); optional `$schema`, `description`, `version`, `metadata` (`description`, `version`, `pluginRoot`), `forceRemoveDeletedPlugins`, `allowCrossMarketplaceDependenciesOn`, `renames`. Unknown keys are ignored at load (warned by `claude plugin validate`). (https://code.claude.com/docs/en/plugins/marketplace-reference.md)
- Plugin entry fields: **required** `name`, `source`; optional `description`, `version` (plugin.json wins if both), `category`, `tags`, `strict` (default `true`), `relevance`, `dependencies`, `engines.claude-code`, `defaultEnabled` (default `true`), `displayName`, `metadata`, `headers`, `headersHelper` (archive sources; requires `strict: false`). (https://code.claude.com/docs/en/plugins/marketplace-reference.md)
- Plugin `source` types: relative path (`"./plugins/x"`), `github` (`repo`, `ref`, `sha`), `url` (git URL + `ref`/`sha`), `git-subdir` (`url`, `path`, `ref`, `sha`), `npm` (`package`, `version`, `registry`; install scripts never run), `archive` (`url` https, `sha256`), `command` (`command`, `timeout` 1–600s default 60, `mode` `copy`|`link`). (https://code.claude.com/docs/en/plugins/marketplace-reference.md)
- Marketplace *sources* in settings (`extraKnownMarketplaces`, `strictKnownMarketplaces`, `blockedMarketplaces`): `url`, `github`, `git`, `file`, `directory`, `settings`; policy-list-only values `hostPattern`, `pathPattern`, `skills-dir`, `owner/*` repo wildcard. Many marketplace names are reserved (`claude-code-plugins`, `anthropic-*`, `claudeai-*` prefix, `inline`, `builtin`, `synced`, etc.). (https://code.claude.com/docs/en/plugins/marketplace-reference.md)

### Size limits

`command` source: command ≤ 500 printable ASCII chars; copy mode refuses directories > 256 MiB or > 20,000 entries. Archive download limits documented under hosting limits. (https://code.claude.com/docs/en/plugins/marketplace-reference.md)

### Mapping

- Codex plugins use a different manifest (`plugin.json` with `extensions.com.openai`, Agent Plugins schema) — not compatible field-for-field; OpenAI docs say OpenAI "also accepts legacy and Claude-compatible manifests" (see codex.md).
- OpenCode plugins are npm-package code plugins, not declarative manifests.

---

## Conversion notes (what's lossy)

1. **Skills frontmatter**: Claude's extensions (`context: fork`, `agent`, `background`, `model`, `effort`, `hooks`, `paths`, `shell`, `when_to_use`, `argument-hint`, `arguments`, `user-invocable`) have no OpenCode or Codex equivalent. Converting Claude→others keeps only `name`/`description`/standard fields; invocation control maps loosely (`disable-model-invocation` ≈ Codex `policy.allow_implicit_invocation: false` via `agents/openai.yaml` ≈ OpenCode `metadata.opencode/autoinvoke: false`).
2. **Rules**: Claude `.claude/rules` path-scoping has no equivalent in OpenCode or Codex — content must be folded into AGENTS.md/CLAUDE.md (lossy: loses on-demand loading).
3. **Hooks**: Claude and Codex both use declarative JSON hooks with overlapping but non-identical event sets and output contracts (Claude: exit-2 + `hookSpecificOutput.permissionDecision`; Codex: `hookSpecificOutput.permissionDecision` + legacy `decision: block`, plus trust review). OpenCode has **no declarative hooks** — only plugin code (`ctx.session.hook`, etc.), so declarative→OpenCode conversion is not possible without writing a plugin.
4. **Permissions**: three different models (Claude `Tool(specifier)` strings; OpenCode ordered `{action, resource, effect}` rules; Codex sandbox modes + Starlark prefix rules + permission profiles). No lossless translation; semantic review required.
5. **Agents**: Claude agent frontmatter (`tools`, `permissionMode`, `mcpServers`, `isolation: worktree`, `memory`) vs Codex TOML agents (`developer_instructions`, cannot override parent permissions/MCP) vs OpenCode markdown agents (`mode`, `permissions`, `model#variant`). Codex agents are the most constrained (inherit-only).
6. **MCP**: all three support stdio + streamable HTTP. Claude adds `sse` (deprecated) and `ws`; Codex adds `env_vars` forwarding, per-tool approval modes, `required`/`startup_readiness`; OpenCode adds `codemode`, `pool`, `protocol` pinning. Server names/entries mostly translatable; transport-specific fields are lossy.
7. **Plugins**: Claude marketplace/plugin manifests and Codex Agent-Plugins manifests differ in schema location (`.claude-plugin/` vs root `plugin.json` + `extensions.com.openai`) and component model; OpenCode plugins are code, not manifests.
8. **Commands**: Claude legacy `.claude/commands/*.md` ≈ OpenCode `commands/*.md` (both support `$ARGUMENTS`/`$N` and shell injection — Claude uses `!`cmd`` dynamic context in skills); Codex custom prompts are deprecated (named `KEY=value` args are Codex-only; `$$` escapes a literal `$`).