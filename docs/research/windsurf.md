# Windsurf / Devin Desktop (Cascade + Devin Local) — Harness Research

*Researched 2026-12-17. All claims cite an official URL below; anything not confirmed in official docs is marked **UNVERIFIED**.*

## Overview & doc URLs consulted

**Major status change (must read before converting):** Windsurf was renamed **Devin Desktop** (June 2026) and `docs.windsurf.com` now serves/redirects to `docs.devin.ai`. The Cascade agent is now documented as **legacy** ("Devin Desktop no longer starts new Cascade conversations"); the current agent is **Devin Local**, which shares its harness, formats and discovery with the **Devin CLI** ([D1][D2]). Both generations are covered below because existing repos still carry `.windsurf/` artifacts.

Two generations of on-disk paths:

| Generation | Rules | Skills | MCP | Hooks | Workflows |
|---|---|---|---|---|---|
| **Devin Local / Devin CLI (current)** | `.devin/rules/*.md`, `.devin/global_rules.md`, `AGENTS.md` | `.devin/skills/`, `.agents/skills/` | `.devin/mcp_config.json` | `.devin/hooks.v1.json` | **Not supported** (migrate to skills) [D1][D3] |
| **Cascade / legacy Windsurf** | `.windsurf/rules/*.md`, `.windsurfrules`, `~/.codeium/windsurf/memories/global_rules.md` | `.windsurf/skills/`, `.codeium/skills/` | `~/.codeium/windsurf/mcp_config.json` (older builds) | `.windsurf/hooks.json` | `.devin/workflows/*.md` (preferred) / `.windsurf/workflows/*.md` (fallback) [C1][C3][C5] |

Reference keys used in citations:

- [D1] Devin Local Customizations (what the old memories/rules page redirects to): https://docs.devin.ai/desktop/devin-local/customizations (also https://docs.windsurf.com/windsurf/cascade/memories)
- [D2] Cascade (Legacy): https://docs.devin.ai/desktop/cascade (https://docs.windsurf.com/windsurf/cascade/workflows)
- [D3] Devin CLI Rules & AGENTS.md: https://docs.devin.ai/cli/extensibility/rules.md
- [D4] Devin CLI Creating Skills: https://docs.devin.ai/cli/extensibility/skills/creating-skills.md
- [D5] Devin CLI Hooks: https://docs.devin.ai/cli/extensibility/hooks/overview.md
- [D6] Devin CLI MCP Configuration: https://docs.devin.ai/cli/extensibility/mcp/configuration.md
- [D7] Devin CLI Subagents: https://docs.devin.ai/cli/subagents.md
- [D8] Devin CLI Plugins: https://docs.devin.ai/cli/extensibility/plugins/overview.md
- [D9] Devin CLI Config File: https://docs.devin.ai/cli/reference/configuration/config-file.md
- [D10] Devin CLI Configuration Import: https://docs.devin.ai/cli/reference/configuration/read-config-from.md
- [C1] Cascade Memories & Rules (legacy Windsurf): https://docs.windsurf.com/windsurf/cascade/memories
- [C2] Cascade AGENTS.md: https://docs.windsurf.com/windsurf/cascade/agents-md (https://docs.devin.ai/desktop/cascade/agents-md)
- [C3] Cascade Hooks: https://docs.windsurf.com/windsurf/cascade/hooks (https://docs.devin.ai/desktop/cascade/hooks)
- [C4] Cascade MCP Integration: https://docs.windsurf.com/windsurf/cascade/mcp (https://docs.devin.ai/windsurf/plugins/cascade/mcp)
- [C5] Cascade Workflows: https://docs.devin.ai/desktop/cascade#workflows / https://docs.windsurf.com/windsurf/cascade/workflows
- [C6] Workflows (Devin Desktop legacy Cascade doc): https://docs.devin.ai/desktop/cascade — sections "Workflows", "How to create a Workflow", "Workflow Storage Locations", "Workflow Precedence"
- [C7] Windsurf Wave 8 announcement (rules/workflows introduction): https://devin.ai/blog/windsurf-wave-8-cascade-customization-features
- [C8] Cascade (Devin Desktop) terminal / auto-execution: https://docs.devin.ai/desktop/terminal

---

## 1. Project / global instruction & memory files

### Locations & formats

| Scope | Path | Format | Notes |
|---|---|---|---|
| Project (all dirs) | `AGENTS.md`, `AGENTS.local.md`, `AGENT.md` | Plain Markdown, **no frontmatter** | Always-on; read at workspace root and in each directory between workspace root and the directory being worked in [D1][D3] |
| Project (Cascade) | `AGENTS.md` / `agents.md` root; subdirectories | Plain Markdown | Root = **always-on**; subdirectory = **glob** rule with auto-generated pattern `<directory>/**` [C2] |
| Project (Devin CLI) | `.devin/global_rules.md` | Markdown, always-on, no frontmatter | Single always-on file [D1][D3] |
| User/global | `~/.config/devin/AGENTS.md` (Windows `%APPDATA%\devin\AGENTS.md`), also `AGENT.md`; `~/.devin/global_rules.md`; `~/.devin/rules/*.md` | Markdown | Global rules load alongside project rules [D1][D3] |
| Legacy Windsurf | `.windsurfrules` (workspace root) | Plain Markdown | Imported by default as always-on [D1][D3] |
| Legacy Cascade global | `~/.codeium/windsurf/memories/global_rules.md` | Plain Markdown, no frontmatter | Always on; **limited to 6,000 characters** [C1] |
| Imported compat | `CLAUDE.md` (workspace and `~/.claude/CLAUDE.md`) | Markdown | Read as always-on rule (global only from `~/.claude/CLAUDE.md`) [D3] |
| Cascade "Memories" | `~/.codeium/windsurf/memories/` (auto-generated, per workspace, local only, not committed) | internal | Auto-generated by Cascade during chats; retrieved when judged relevant; **not a file format you author** and not listed for Devin Local [C1] |

### Minimal real example (from docs)

```markdown
# Project Rules

- Use TypeScript for all new files
- Follow the existing patterns in src/components/
- Always run `npm run lint` before committing
- Use pnpm, not npm or yarn
```
(source: [D1])

`AGENTS.local.md` is loaded alongside `AGENTS.md` with the same always-on behavior; the docs recommend adding it to `.gitignore` [D3].

### Precedence / merge / import

- `.devin/` is preferred and takes precedence over `.windsurf/`. Rule files in `.devin/rules/` **and** `.windsurf/rules/` are both loaded; if both `global_rules.md` files exist, **only `.devin/global_rules.md` loads** [D1][D3].
- Global and project rules are "loaded and active at the same time" [D3].
- Root `AGENTS.md` = always-on; nested `AGENTS.md` are discovered lazily when files in that directory are accessed (Cascade: auto-glob `<dir>/**`) [C2][D3].
- **Imports (`@file` etc.):** none documented for Windsurf/Devin rules — **UNVERIFIED / not supported**. (Kiro-style `#[[file:...]]` is Kiro-only.)
- Config-file import switches (`read_config_from`, default all `true`): `agents_standard` (AGENTS.md, AGENTS.local.md, AGENT.md, `.windsurfrules`), `cursor`, `windsurf`, `claude`, `copilot`, `codex`, `kiro`, `opencode`, `zed`, `cloud` [D10].
- Devin CLI also imports Cursor `.cursor/rules/*.md`/`*.mdc` and Claude `.claude/` rules by default; Windsurf workflows are explicitly **not** imported as skills [D10].

### Size limits

- Cascade workspace rule files: **12,000 characters each** [C1]; legacy global rules: **6,000 characters** [C1]; workflow files: **12,000 characters** [C6]. No size limit documented for `AGENTS.md` or `.devin/rules` — **UNVERIFIED**.

---

## 2. Scoped / conditional rules (trigger types)

### Locations

- **Workspace (current):** `.devin/rules/*.md` (preferred) [D1][D3]
- **Workspace (legacy, still loaded):** `.windsurf/rules/*.md`, in workspace root, any subdirectory, or parent directories up to git root (Cascade discovery) [C1][D3]
- **Global (current):** `~/.devin/rules/*.md`, `~/.devin/global_rules.md`; **legacy:** `~/.codeium/windsurf/memories/global_rules.md`; Cascade also scans system/enterprise dirs such as `/etc/windsurf/rules/` [C1][D1]
- Files are read at workspace root and in each directory between root and CWD [D3].

### Frontmatter schema (YAML, one rule per file)

| Field | Type | Values / meaning |
|---|---|---|
| `trigger` | string | `always_on` — full content in system prompt every session; `glob` — applied when agent reads/edits files matching `globs`; `model_decision` — only `description` shown in system prompt, agent reads full file when relevant; `manual` — not in system prompt, activated with `@rule-name`. Devin CLI rules page additionally lists `agent` (semantics **UNVERIFIED**; appears alongside model_decision) [C1][D3] |
| `globs` | string | Glob pattern, required for `trigger: glob` (e.g. `**/*.test.ts`) [C1][D1] |
| `description` | string | Shown in system prompt for `model_decision` rules [C1][D3] |

### Minimal real example (from docs)

```markdown
---
trigger: glob
globs: "**/*.test.ts"
---

All test files must use `describe`/`it` blocks and mock external API calls.
```
(source: [D1]; identical example at [C1] with `trigger: glob` / `globs`)

Always-on and model-decision shapes from docs: `trigger: always_on` and `description: "API design rules"` + `trigger: always_on` example in [D3].

### Invocation & precedence

- Manual rules: type `@rule-name` (filename without `.md`) in Cascade input; any rule can also be `@`-mentioned [C1][C7].
- Rules from `.devin/rules/` and `.windsurf/rules/` both load; `.devin/global_rules.md` suppresses `.windsurf/global_rules.md` [D3].
- Rule files from Cursor (`.cursor/rules/*.md|*.mdc`) imported with mapping: `alwaysApply: true` → always active; `globs` → active on matching files; `description` only → agent decides; none → manual [D3].
- Activation type vocabulary used by Devin CLI: **Always-on, Glob-activated, Agent-decided, User-invocable** [D3].

### Argument placeholders

Not supported in rules (no documented placeholders) [D3][C1].

---

## 3. Skills (Agent Skills)

### Locations

| Scope | Current (Devin Local/CLI) | Legacy (Cascade/import) |
|---|---|---|
| Workspace | `.devin/skills/<name>/SKILL.md`; `.agents/skills/` also read [D1] | `.windsurf/skills/`, `.codeium/skills/` (project) [D10]; legacy `.windsurf/skills/` also read by Devin Local [D1] |
| Global | `~/.config/devin/skills/<name>/` (`%APPDATA%\devin\skills\` on Windows); `~/.agents/skills/` also read [D1][D4] | `~/.codeium/<channel>/skills/` (channel = `windsurf`, `windsurf-next`, `windsurf-insiders`) [D10] |
| Plugins | inside installed plugin, invoked as `/<plugin>:<skill>` [D1][D8] | — |
| Imported in place | `.claude/skills/**/SKILL.md`, `.github/skills/**/SKILL.md` + `~/.copilot/skills/`, `.codex/skills/**/SKILL.md` + `~/.codex/skills/`, `.kiro/skills/**/SKILL.md` + `~/.kiro/skills/` [D10] | — |

### `SKILL.md` frontmatter (Devin CLI reference)

| Field | Type | Default | Meaning |
|---|---|---|---|
| `name` | string | directory name | Display name; directory name is the identifier used for `/my-skill` [D4] |
| `description` | string | none | Shown in slash-command completions / used for automatic invocation [D4] |
| `argument-hint` | string | none | Hint after command name, e.g. `"[file] [options]"` [D4] |
| `model` | string | current model | Override model when skill runs (same values as `--model`, e.g. `opus`, `sonnet`, `swe`, `codex`) [D4] |
| `subagent` | boolean | `false` | Experimental: run skill as subagent using `subagent_general` [D4] |
| `agent` | string | none | Experimental: run as subagent using a specific profile; takes precedence over `subagent` [D4] |
| `allowed-tools` | list (YAML) | none | Tools **auto-approved** while skill runs (NOT a restriction): `read`, `edit`, `grep`, `glob`, `exec`, `mcp__<server>__<tool>` [D4] |
| `permissions` | object | inherit | `{allow: [...], deny: [...], ask: [...]}` with scopes like `Read(src/**)`, `Exec(npm run test)`, `Write(**)`, `exec`, `mcp__server__tool`; additive to session permissions; inline skills only [D4] |
| `triggers` | list | `[user, model]` | How skill can be invoked [D4] |

Standard Agent Skills fields `license`, `compatibility`, `metadata` are **not documented** for Devin/Windsurf — **UNVERIFIED** (see `standards.md`).

### Minimal real example

```markdown
---
name: deploy-to-production
description: Guides the deployment process to production with safety checks
---

## Pre-deployment Checklist
1. Run all tests
2. Check for uncommitted changes
3. Verify environment variables
```
(source: [D1])

Supporting files live alongside `SKILL.md` in the skill folder (e.g. `.devin/skills/deploy-to-production/deployment-checklist.md`) and become available on invocation [D1]. Only `name` + `description` are shown by default (progressive disclosure) [D1].

### Invocation, precedence, limits

- Auto-invoked when request matches description; explicit `/skill-name` [D1]; Cascade docs say "dynamically invoked by the model, or `@mention`" [C1].
- Plugin skills: `/<plugin>:<skill>` [D1][D8].
- If both `agent` and `subagent` are set, `agent` wins; subagent skills do not apply `allowed-tools`/`permissions` from the skill and do not nest [D4].
- Size limits: none documented in Devin/Windsurf docs (Agent Skills spec says name ≤64 chars, description ≤1024 chars) — **UNVERIFIED for Windsurf**.
- Workspace/global/plugin collision precedence: not explicitly documented — **UNVERIFIED**.

---

## 4. Custom slash commands / workflows

### Cascade & Devin Desktop (legacy Cascade workflows)

| Scope | Location | Notes |
|---|---|---|
| Workspace | `.devin/workflows/*.md` (preferred) or `.windsurf/workflows/*.md` (fallback) | In current workspace, any subdirectory, or parent dirs up to git root; committed [C5][C6] |
| Global | `~/.codeium/windsurf/global_workflows/*.md` | Every workspace; not committed [C5][C6] |
| Built-in | managed by Devin Desktop (e.g. `/plan`) | [C5] |
| System (Enterprise) | Linux `/etc/devin/workflows/*.md` (legacy `/etc/windsurf/workflows/*.md`); macOS `/Library/Application Support/Devin/workflows/`; Windows `C:\ProgramData\Devin\workflows\` | IT-deployed, read-only [C6] |

- **Format:** Markdown files "contain a title, description, and a series of steps" [C5][C6]. Example from docs:

```markdown
1. Check out the PR branch: `gh pr checkout [id]`
2. Get comments on PR
...
```
(source: [C5])

- **Frontmatter:** the official docs do not publish an exact frontmatter schema. Community examples use `---\ndescription: ...\n---`; **UNVERIFIED** as an official field. (A `name` field is not required — the filename is the command, e.g. `deploy.md` → `/deploy`.)
- **Invocation:** manual only — `/[name-of-workflow]`; Cascade "will never invoke a workflow automatically". Workflows may call other workflows by writing "Call /workflow-2" [C5]. Devin Local **does not support workflows**; docs instruct migrating them to Skills, and the importer does not convert workflows to skills [C5][D10].
- **Argument placeholders:** none documented — **UNVERIFIED / not supported**.
- **Size limit:** 12,000 characters per workflow file [C6].
- **Precedence (same name):** System > Workspace > Global > Built-in [C6]. Multiple open folders are deduplicated, shortest relative path shown [C6].
- **MCP prompts:** in Devin CLI, connected MCP servers contribute `/mcp__<server>__<prompt>` slash commands [D6]. No other user-defined slash-command file format exists in Devin Local (skills are the replacement) [D1].

---

## 5. Subagents / custom agents / chat modes

- **Cascade chat modes:** Cascade has **Code** and **Chat** modes (built-in, not file-defined) [D2].
- **Devin Local/CLI custom subagents (experimental):**

| Scope | Location |
|---|---|
| Project | `.devin/agents/<name>.md` (flat file) or `.devin/agents/<name>/AGENT.md` (directory); also `.agents/agents/` [D7] |
| Global | `~/.config/devin/agents/` (`%APPDATA%\devin\agents\` on Windows) [D7] |
| Plugin | `agents/<name>.md` or `agents/<name>/AGENT.md` [D8] |

Frontmatter fields (YAML, then system-prompt body) [D7]:

| Field | Type | Default | Meaning |
|---|---|---|---|
| `name` | string | file/dir name | Profile identifier; overrides path-derived identifier; must not conflict with built-ins |
| `description` | string | none | Shown to the agent when choosing a profile |
| `model` | string | default subagent model | Model override (e.g. `sonnet`) |
| `allowed-tools` | list | all tools | **Restricts** tools the subagent can use; alias `tools` accepted; cannot grant `ask_user_question` |
| `max-nesting` | integer | none | Max subagent nesting depth this profile may spawn |

Built-in profiles: `subagent_explore` (read-only research; default subagent model) and `subagent_general` (full tools foreground / pre-approved only background; same model as parent) [D7].

Minimal real example (from docs):

```markdown
---
name: reviewer
description: Reviews code changes for correctness and style
model: sonnet
allowed-tools:
  - read
  - grep
  - glob
  - exec
---

You are a code review subagent. Your job is to review code changes
thoroughly and report findings back to the parent agent.
```
(source: [D7])

- Skills can run as subagents via `subagent: true` / `agent: <profile>` frontmatter [D4].
- `subagents_enabled` config flag (user config) disables `run_subagent`/`read_subagent`; `agent.subagent_model` sets default model [D7][D9].
- Cascade has no user-defined subagents/custom-agent files — **not supported** in legacy Cascade.

---

## 6. MCP server config

### Devin Local / Devin CLI (current)

| Scope | File | Committed? |
|---|---|---|
| Project | `.devin/mcp_config.json` | yes [D1][D6] |
| Local override | `.devin/mcp_config.local.json` | no (gitignored) [D1][D6] |
| User | `~/.config/devin/mcp_config.json` (`%APPDATA%\devin\mcp_config.json` on Windows) | no [D6][D9] |

MCP servers moved to these dedicated files in **v3000.3 (Local 3.6 release)**; older versions stored `mcpServers` inside `~/.config/devin/config.json`, `.devin/config.json`, `.devin/config.local.json` and are auto-migrated [D6][D9].

Schema: top-level `"mcpServers": { "<name>": {...} }` [D6]

| Field | Type | Applies to | Meaning |
|---|---|---|---|
| `command` | string | stdio (required) | Executable |
| `args` | string[] | stdio | Arguments |
| `env` | object | stdio | Environment variables |
| `url` | string | remote (required) | MCP endpoint |
| `transport` | string | remote | `"http"` (Streamable HTTP, default; falls back to SSE on non-auth 4xx) or `"sse"` |
| `headers` | object | remote | HTTP headers |
| `oauthClientId` / `oauthClientSecret` / `oauthResource` / `oauthScopes` | string / string / string / string[] | remote | OAuth options |
| `disabled` | boolean | both | Skip server |
| `disabledTools` | string[] | both | Hide tools |

Env/file interpolation in values: `${env:VAR}`, `${file:/path}` (e.g. `"oauthClientSecret": "${env:MY_MCP_CLIENT_SECRET}"`) [D6].

Minimal real example:

```json
{
  "mcpServers": {
    "server-name": {
      "command": "npx",
      "args": ["-y", "@company/mcp-server"],
      "env": {
        "API_KEY": "your-key"
      }
    }
  }
}
```
(source: [D6])

Remote example: `{"mcpServers": {"notion": {"url": "https://mcp.notion.com/mcp", "transport": "http"}}}` [D6].

### Cascade legacy (Windsurf MCP)

- User-level `mcp_config.json`; older builds: `~/.codeium/windsurf/mcp_config.json` (Next channel `~/.codeium/windsurf-next/mcp_config.json`); current Cascade "Open MCP config file" opens `~/.config/devin/mcp_config.json` (`%AppData%\devin\mcp_config.json` on Windows) [C4].
- Schema `"mcpServers"`: local `{command, args, env}`; remote `{serverUrl | url, headers}`; env interpolation supported in `command`, `args`, `env`, `serverUrl`, `url`, `headers`. OAuth supported for HTTP/SSE. No project-level MCP file documented for legacy Cascade [C4].
- Example (docs):

```json
{
  "mcpServers": {
    "remote-http-mcp": {
      "serverUrl": "<your-server-url>/mcp",
      "headers": { "API_KEY": "value" }
    }
  }
}
```
(source: [C4])

### Precedence / imports

- Imported when `read_config_from.windsurf` (default true): `~/.codeium/<channel>/mcp_config.json`; also Cursor `.cursor/mcp.json`, Claude files, `opencode.json`, Zed settings (`context_servers`) [D10].
- Per-tool permissions: `mcp__github__list_issues`, `mcp__server__*`, `mcp__*` in `permissions.allow/deny/ask`; MCP tools prompt by default [D6].

---

## 7. Hooks

### Devin Local / Devin CLI (current)

| Scope | Location |
|---|---|
| Project | `.devin/hooks.v1.json` (recommended; **the file itself is the event map, no wrapper key**); also `"hooks"` key in `.devin/config.json`, `.devin/config.local.json`; also `.claude/settings.json`, `.claude/settings.local.json` (Claude Code format) [D5] |
| User | `"hooks"` key in `~/.config/devin/config.json` (`%APPDATA%\devin\config.json` on Windows); `~/.claude.json`, `~/.claude/settings.json`, `~/.claude/settings.local.json` [D5] |

**Events** [D5]: `PreToolUse`, `PostToolUse`, `PermissionRequest`, `UserPromptSubmit`, `Stop`, `PreCompact`, `PostCompaction`, `SessionStart`, `SessionTitle`, `SessionEnd`.

**Schema** [D5]:

```json
{
  "PreToolUse": [
    {
      "matcher": "exec",
      "hooks": [
        {
          "type": "command",
          "command": "./scripts/check-command.sh",
          "timeout": 10
        }
      ]
    }
  ]
}
```

| Field | Type | Meaning |
|---|---|---|
| `matcher` | string (regex, optional) | Regex matched against event `tool_name`; empty/omitted matches all; only for tool events |
| `hooks[].type` | `"command"` \| `"prompt"` | Shell command or LLM prompt evaluation |
| `hooks[].command` | string | Command for `command` type |
| `hooks[].prompt` | string | Prompt for `prompt` type |
| `hooks[].timeout` | number | Seconds (optional) |

- Stdin JSON fields include `hook_event_name`, `tool_name`, `tool_input`, `session_id`, `prompt_id`; env `DEVIN_PROJECT_DIR` is set [D5].
- Stdout JSON controls outcome: `decision` (`"approve"` | `"block"`), `reason`, `hookSpecificOutput.hookEventName`, `hookSpecificOutput.additionalContext`, `hookSpecificOutput.updatedInput`, `hookSpecificOutput.sessionTitle`; exit `0` success, `2` block, other = logged error non-blocking [D5].
- Hooks neither load nor run in Restricted Mode [D1].
- No size limits documented — **UNVERIFIED**.

### Cascade legacy hooks

| Scope | Location |
|---|---|
| Workspace | `.windsurf/hooks.json` (workspace root) [C3] |
| User | `~/.codeium/windsurf/hooks.json` (JetBrains plugin: `~/.codeium/hooks.json`) [C3] |
| System (Enterprise) | `/etc/windsurf/hooks.json`, macOS `/Library/Application Support/Windsurf/hooks.json`, Windows `C:\ProgramData\Windsurf\hooks.json` (per docs/cascade hooks; **not re-verified on docs.devin.ai directly** — see note) |

Format [C3][C5]:

```json
{
  "hooks": {
    "pre_read_code": [
      { "command": "python3 /path/to/your/script.py", "powershell": "python3 C:\\path\\to\\your\\script.py", "show_output": true }
    ],
    "post_write_code": [
      { "command": "python3 /path/to/another/script.py", "show_output": true }
    ]
  }
}
```

- Hook handler fields: `command` (POSIX, run via bash -c), `powershell` (Windows), `show_output` (boolean), `working_directory` (string; `~` not expanded) [C3].
- Events (12): `pre_read_code`, `post_read_code`, `pre_write_code`, `post_write_code`, `pre_run_command`, `post_run_command`, `pre_mcp_tool_use`, `post_mcp_tool_use`, `pre_user_prompt`, `post_cascade_response`, `post_cascade_response_with_transcript`, `post_setup_worktree` [C3][C5]. Pre-hooks (`pre_user_prompt`, `pre_read_code`, `pre_write_code`, `pre_run_command`, `pre_mcp_tool_use`) can block with exit code 2 [C3].
- Common stdin fields: `agent_action_name`, `trajectory_id`, `execution_id`, `timestamp`, `model_name`, `tool_info` [C3].
- Merge: system → user → workspace, all hooks execute in that order [C3].
- `post_setup_worktree` example in `.windsurf/hooks.json` uses `"hooks": {"post_setup_worktree": [{"command": "bash $ROOT_WORKSPACE_PATH/hooks/setup_worktree.sh", "show_output": true}]}` [C5].

> Note: docs.windsurf.com/windsurf/cascade/hooks currently redirects to the Devin Local Customizations page when fetched; the Cascade hook event/field detail above comes from the indexed Cascade Hooks page and docs.devin.ai/desktop/cascade/hooks. A third-party note claims newer builds prefer `.devin/hooks.json` over `.windsurf/hooks.json` — **UNVERIFIED** (official docs name `.devin/hooks.v1.json` for Devin Local).

---

## 8. Permissions / settings

- **Config files** (JSON with comments): `~/.config/devin/config.json` (user), `.devin/config.json` (project, committed), `.devin/config.local.json` (local, gitignored) [D9].
- **Project config supports only** `permissions`, `read_config_from`, `hooks` (plus MCP via dedicated files); everything else is user-only [D9].
- `permissions`: object with `allow`, `deny`, `ask` string arrays; patterns like `"Read(**)"`, `"Exec(git)"`, `"Exec(sudo)"`, `"Write(**/.env*)"`, `"mcp__github__list_issues"`, `"mcp__linear__*"`, `"mcp__*"`; tool-name entries (`exec`, `edit`) block/allow whole tools [D6][D9][D4].
- `permission_mode` (user only): `"normal"` (default), `"accept-edits"`, `"smart"`, `"dangerous"` [D9].
- Other user options: `agent.model` (default `"swe-1-6-fast"`), `agent.subagent_model`, `agent.pinned_models`, `subagents_enabled`, `respect_gitignore`, `read_config_from`, `sandbox`, `proxy` [D9].
- `.devinignore` (legacy `.codeiumignore`) is gitignore-style and prevents Cascade from viewing/editing matching paths; global `~/.codeium/.codeiumignore` for enterprise; **Devin CLI does not support `.codeiumignore`** [D2][D3].
- Cascade legacy: auto-execution levels (Disabled / Allowlist Only / Auto / Turbo) and allow/deny command lists via settings (`windsurf.cascadeCommandsDenyList`), not a repo file [C8].

---

## 9. Plugins / extension bundles

**Devin plugins** bundle skills + optional rules, hooks, MCP servers, subagents [D8]:

```text
my-plugin/
├── .devin-plugin/
│   └── plugin.json     # manifest
├── AGENTS.md           # optional always-on rule
├── rules/              # optional triggered rules (trigger frontmatter)
├── agents/reviewer.md  # optional custom subagent (reviewer/AGENT.md works)
├── hooks.json          # optional lifecycle hooks
├── .mcp.json           # optional MCP servers
└── skills/review/SKILL.md
```

Manifest `.devin-plugin/plugin.json` fields [D8]:

| Field | Type | Meaning |
|---|---|---|
| `name` | string (required) | Unique plugin id; namespace for `/<name>:<skill>`; lowercase alphanumeric with single `-`/`.` separators |
| `version`, `description`, `author` (`{name,email}`), `homepage`, `repository`, `license`, `keywords` | metadata | Descriptive only |
| `logo` | string | URL or plugin-relative path |
| `platforms` | string[] | Any of `"cloud"`, `"local"`, `"security"` (default all) |
| `skills` | string \| string[] | Override skills directory (default `skills/`); `[]` disables |
| `mcpServers` | string \| string[] \| `{paths, exclusive}` \| inline map | MCP declarations |
| `requiredPlugins`, `optionalPlugins` | array of source strings/objects | Dependency/allow list |
| `forbiddenPlugins` | string[] | Deny list (exact identity, globs, `"*"`) |

- Compatible layouts loaded too: Claude plugins (`.claude-plugin/plugin.json`) and Agent Plugins 1.0.0 (`plugin.json`, `mcp.json`), bare skills repos; precedence `.devin-plugin/plugin.json` > `.claude-plugin/plugin.json` > root `plugin.json` [D8].
- Install: `devin plugins install <owner/repo | git url | ./local> [--local]`; skills become `/<plugin>:<skill>`; plugin hooks are "best effort and fail open"; plugin subagents load in CLI/Desktop only [D8].
- Windsurf "Plugins" (JetBrains/VS Code editor plugins) are unrelated to agent plugins [D1].

---

## Tool names / model names referenced inside artifacts

| Artifact | Names used | Conceptual mapping |
|---|---|---|
| Skill `allowed-tools` | `read`, `edit`, `grep`, `glob`, `exec`; MCP `mcp__<server>__<tool>` [D4] | Devin CLI built-in tool names (auto-approve list). Not a restriction on a skill |
| Subagent `allowed-tools` / `tools` | same names; **restrictive** [D7] | Direct analog of Claude Code `tools:` allowlist |
| Hook `matcher` | `exec`, `edit`, MCP `mcp__github__create_issue`; lifecycle matchers regex on `tool_name` [D5] | Maps to `Bash`/`Edit` hooks in Claude-style harnesses conceptually |
| Permissions | `Read(**)`, `Write(**)`, `Exec(...)`, `mcp__server__tool`, `exec`, `edit` [D9][D4] | Capability scopes: read files, write files, shell commands, MCP tools |
| Skill `model` / config `agent.model` | `opus`, `sonnet`, `swe`, `codex`; default model `"swe-1-6-fast"` [D4][D9] | Logical model aliases resolved by Devin CLI |
| Cascade hooks `model_name` | human-readable model label (e.g. "Claude Sonnet 4") [C3] | Informational only |
| Cascade rule activation | always_on / glob / model_decision / manual [C1] | Maps to always-on, glob-scoped, agent-decided, manual rules |

---

## Conversion notes (what is lossy)

**From Windsurf/Devin → other harnesses**
- `trigger: model_decision` rules rely on a description-based loader; harnesses without agent-decided rules (Cline, Kiro fileMatch, Aider, Zed instructions) must inline them always-on or turn them into skills (lossy: token cost or manual invocation).
- `manual` rules (`@rule-name`) and Cascade workflows (`/name`, manual only) have no direct equivalent in many harnesses; map to skills/commands if the target has them. Workflows have no arguments/placeholders, so command templates needing `$ARGUMENTS` must be authored fresh.
- Cascade `Memories` (auto-generated, per-workspace, local) are not portable; export as rules manually.
- Devin skill fields `permissions`, `triggers`, `subagent`, `agent`, `argument-hint`, `model` are non-standard (Agent Skills spec only defines name/description/license/compatibility/metadata/allowed-tools, and `allowed-tools` there is a space-separated string, whereas Devin uses a YAML list with auto-approve semantics) → dropped or reinterpreted when converting to Cline/Roo/Kiro/Zed.
- Hook events (10 Devin / 12 Cascade) and stdin/stdout contracts differ from Claude (e.g. Cascade uses `{"hooks": {...}}` wrapper + `command`/`powershell`, exit 2 blocks; Devin `.devin/hooks.v1.json` uses event-keyed arrays + `decision: "block"`/exit 2). Tool matcher names (`exec`, `edit`) must be remapped.
- Legacy `.windsurf/` files are still imported by Devin but other harnesses generally do not read them; Cline only auto-detects `.windsurfrules`; Zed lists `.windsurfrules` as a fallback project instruction filename; Devin importer reads `.windsurf/rules`, `.windsurf/global_rules.md`, skills and MCP but **not** workflows [D10].
- Custom subagents are experimental and have no Cascade equivalent; plugin format is Devin/Claude/Agent-Plugins specific.

**Into Windsurf/Devin from other harnesses**
- Cline `paths:` conditional rules → `trigger: glob` + `globs` (only one glob field; arrays/multiple paths require multiple rule files or a brace pattern).
- Kiro `inclusion: fileMatch` / `manual` / `auto` → `glob` / `manual` / `model_decision` (auto's required `name` is dropped; use `description`).
- Roo custom modes (persona + tool groups + fileRegex) have no Cascade equivalent; closest is a Devin custom subagent (`allowed-tools` restriction, but no `fileRegex`) plus rules.
- Claude/Cursor slash commands with `$ARGUMENTS` → workflows (no documented placeholder support) or Devin skills with `argument-hint` (body placeholders for skills are not documented in Devin docs — UNVERIFIED).
- Hooks from Claude Code are auto-imported from `.claude/settings*.json` when `read_config_from.claude` is true [D5][D10]; hooks from other harnesses must be rewritten.
- Devin Local drops Cascade workflows and `.codeiumignore` [D3][C5].
