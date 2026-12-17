# Windsurf / Devin Desktop (Cascade + Devin Local / Devin CLI) — Final Reference

*Merged and verified 2026-12-17 from `docs/research/windsurf.md` (DeepSeek) and `docs/research-qwen/windsurf.md` (Qwen), cross-checked against live official docs. Unresolved items marked **UNVERIFIED**.*

## Overview & URLs

Windsurf is now **Devin Desktop**; `docs.windsurf.com` redirects to `docs.devin.ai`. The Cascade agent is **legacy** ("Devin Desktop no longer starts new Cascade conversations nor opens old ones"); current conversations use **Devin Local**, which shares its harness, file formats, and discovery with **Devin CLI**. The exact rebrand date is **UNVERIFIED** in official docs (third-party sources say June 2, 2026). Both generations are documented below because repos still carry `.windsurf/` artifacts. Citations:

- [D1] Devin Local Customizations: https://docs.devin.ai/desktop/devin-local/customizations
- [D2] Cascade (Legacy): https://docs.devin.ai/desktop/cascade
- [D3] Devin CLI Rules & AGENTS.md: https://docs.devin.ai/cli/extensibility/rules.md
- [D4] Devin CLI Creating Skills: https://docs.devin.ai/cli/extensibility/skills/creating-skills.md
- [D5] Devin CLI Hooks: https://docs.devin.ai/cli/extensibility/hooks/overview.md
- [D6] Devin CLI MCP Configuration: https://docs.devin.ai/cli/extensibility/mcp/configuration.md
- [D7] Devin CLI Subagents: https://docs.devin.ai/cli/subagents.md
- [D8] Devin CLI Plugins: https://docs.devin.ai/cli/extensibility/plugins/overview.md
- [D9] Devin CLI Config File: https://docs.devin.ai/cli/reference/configuration/config-file.md
- [D10] Configuration Import (`read_config_from`): https://docs.devin.ai/cli/reference/configuration/read-config-from.md
- [D11] Devin CLI Permissions: https://docs.devin.ai/cli/reference/permissions.md
- [D12] Devin Local Permissions: https://docs.devin.ai/desktop/devin-local/permissions.md
- [C1] Cascade Memories & Rules (legacy Windsurf / Windsurf Plugins): https://docs.devin.ai/windsurf/plugins/cascade/memories (originally https://docs.windsurf.com/windsurf/cascade/memories)
- [C2] Cascade AGENTS.md (legacy, page no longer live): https://docs.windsurf.com/windsurf/cascade/agents-md
- [C3] Cascade Hooks (legacy, page no longer live; indexed at https://docs.windsurf.com/windsurf/cascade/hooks): legacy 12-event docs; live Cascade page only shows `post_setup_worktree`
- [C4] Cascade MCP Configuration: https://docs.devin.ai/windsurf/plugins/cascade/mcp
- [C5] Cascade Workflows: https://docs.devin.ai/windsurf/plugins/cascade/workflows and [D2]
- [C6] Cascade Workflows (Devin Desktop legacy page): https://docs.devin.ai/desktop/cascade
- [C7] Legacy global rules path/6k limit: https://docs.windsurf.com/windsurf/memories (legacy docs, now redirecting; search-indexed)

| Generation | Rules | Skills | MCP | Hooks | Workflows | Subagents |
|---|---|---|---|---|---|---|
| **Devin Local / Devin CLI (current)** | `.devin/rules/*.md`, `.devin/global_rules.md`, `AGENTS.md` (+ variants), legacy `.windsurf/rules/*.md`, `.windsurf/global_rules.md`, `.windsurfrules` imported by default | `.devin/skills/<name>/SKILL.md`, `.agents/skills/`, legacy `.windsurf/skills/` | `.devin/mcp_config.json`, `.devin/mcp_config.local.json`, `~/.config/devin/mcp_config.json` | `.devin/hooks.v1.json` (or `"hooks"` key in config files) | **Not supported** in Devin Local (migrate to skills) | `.devin/agents/`, `.agents/agents/`, `~/.config/devin/agents/` |
| **Cascade / legacy Windsurf** | `.windsurf/rules/*.md`, `.windsurf/global_rules.md`, `.windsurfrules`, `~/.codeium/windsurf/memories/global_rules.md`; system dirs | `.windsurf/skills/`, `.codeium/skills/` (imported) | Cascade opens `~/.config/devin/mcp_config.json`; discovery file `~/.codeium/windsurf/mcp_config.json` (or `-next`) | `.windsurf/hooks.json` | `.devin/workflows/*.md` preferred / `.windsurf/workflows/*.md` fallback; global `~/.codeium/windsurf/global_workflows/*.md` | None (only Code/Chat built-in modes) |

---

## 1. Project / global instruction & memory files

### Locations & format [D1][D3][C1]

| Scope | Path | Format | Notes |
|---|---|---|---|
| Project (all dirs) | `AGENTS.md`, `AGENTS.local.md`, `AGENT.md` | Plain Markdown, **no frontmatter** | Always-on; read at workspace root **and in each directory between workspace root and the directory being worked in**. All supported file names are treated identically as always-on rules: `AGENTS.md` (recommended), `AGENTS.local.md` (personal, add to `.gitignore`), `AGENT.md`, `.windsurfrules` (legacy Windsurf workspace rules), `CLAUDE.md` (Claude compatibility) [D3]. Root files load at session start; subdirectory files discovered lazily when the agent accesses files there |
| Project (Devin) | `.devin/global_rules.md` | Markdown, always-on, single file | Legacy `.windsurf/global_rules.md` also imported by default; if both exist only `.devin/global_rules.md` loads [D1] |
| Project (legacy Cascade) | `.windsurf/rules/*.md`, `.windsurf/global_rules.md`, `.windsurfrules` | Markdown | Imported by default [D1][D3] |
| User/global | `~/.config/devin/AGENTS.md` (Windows `%APPDATA%\devin\AGENTS.md`), `AGENT.md`; `~/.devin/rules/*.md`, `~/.devin/global_rules.md`; `~/.claude/CLAUDE.md` read as global rule | Markdown | Global rules load alongside project rules ("both loaded and active at the same time") [D3] |
| Legacy Cascade global | `~/.codeium/windsurf/memories/global_rules.md` | Plain Markdown, no frontmatter | Always-on across workspaces; **legacy 6,000-char limit** (pre-redirect docs, UNVERIFIED on current live docs) [C7] |
| Cascade "Memories" | Auto-generated during chats, workspace-scoped (not available in another workspace), retrieved when judged relevant; creating/using costs no credits | Internal | **Storage path/format NOT documented in official docs → UNVERIFIED** (DeepSeek's `~/.codeium/windsurf/memories/` path is not confirmed). Not a user-authored artifact [C1] |

### Example (AGENTS.md) [D1]

```markdown
# Project Rules

- Use TypeScript for all new files
- Follow the existing patterns in src/components/
- Always run `npm run lint` before committing
- Use pnpm, not npm or yarn
```

### Precedence / merge / import [D1][D3][D10]

- `.devin/` is preferred over `.windsurf/`. Rule files in `.devin/rules/` **and** `.windsurf/rules/` are both loaded; when both `global_rules.md` files exist only `.devin/global_rules.md` loads.
- Global and project rules are loaded and active at the same time.
- Cascade-specific legacy claim: subdirectory `AGENTS.md` becomes a glob rule with auto-generated `<directory>/**` pattern — **UNVERIFIED on current live docs** (legacy page C2 only).
- **Imports:** no `@import`/inheritance mechanism documented → **not supported**.
- Import switches (`read_config_from`, own/local/user config; defaults `true`; `null` treated `true`): `agents_standard` (AGENTS.md, AGENTS.local.md, AGENT.md, `.windsurfrules`), `cursor`, `windsurf`, `claude`, `copilot`, `codex`, `kiro`, `opencode`, `zed`, `cloud` (user config only). Devin imports Cursor rules + `.cursor/mcp.json`, Windsurf rules/skills/MCP, Claude rules/skills/MCP, Copilot/Codex/Kiro skills, OpenCode MCP, Zed MCP. **Windsurf workflows are NOT imported as skills**; Copilot custom instructions are NOT imported [D10].

### Size limits

- Cascade workspace rule files: **12,000 characters each** [C1]; workflow files: **12,000 characters each** [C5][C6].
- Legacy global rules file: 6,000 chars (legacy docs only → **UNVERIFIED current**) [C7].
- No documented limit for `AGENTS.md` or `.devin/rules` — **UNVERIFIED**.

---

## 2. Scoped / conditional rules

### Locations [D1][D3][C1]

- **Workspace current:** `.devin/rules/*.md` (preferred).
- **Workspace legacy (still loaded):** `.windsurf/rules/*.md` — current workspace, any subdirectory, or parent directories up to git root; deduplicated across multi-root workspaces.
- **Global:** `~/.devin/rules/*.md`, `~/.devin/global_rules.md`; legacy `~/.codeium/windsurf/memories/global_rules.md`; also `.devin/rules/` and `.windsurf/rules/` read at workspace root and in each directory between root and CWD.
- **System/enterprise rules (Cascade, read-only, merged not overriding):** macOS `/Library/Application Support/Windsurf/rules/*.md`, Linux/WSL `/etc/windsurf/rules/*.md`, Windows `C:\ProgramData\Windsurf\rules\*.md` [C1].

### Frontmatter schema (YAML, one rule per file) [D1][D3][C1]

| Field | Type | Values / meaning |
|---|---|---|
| `trigger` | string enum | `always_on` — full content in system prompt every session; `glob` — applied when agent reads/edits files matching `globs`; `model_decision` — only `description` shown in system prompt, agent reads full file when relevant; `manual` — not in system prompt, invoked with `@rule-name` (file name without `.md`). Devin CLI rules page additionally lists **`agent`** alongside `model_decision`; exact semantics **UNVERIFIED** (likely agent-decided). Default if omitted is not stated; Cascade examples typically declare it |
| `globs` | string | Glob pattern, required for `trigger: glob` (e.g. `**/*.test.ts`). Single string field; comma-separated multi-glob support **UNVERIFIED** |
| `description` | string | Shown in system prompt for `model_decision`; used for relevance decision |

### Example [D1][C1]

```markdown
---
trigger: glob
globs: "**/*.test.ts"
---

All test files must use `describe`/`it` blocks and mock external API calls.
```

`description` example [D3]:

```markdown
---
description: "API design rules"
trigger: always_on
---

All API endpoints must return JSON with a consistent envelope format.
```

### Invocation, precedence, activation vocabulary

- Manual rules: type `@rule-name` in chat input; any rule can also be `@`-mentioned [C1].
- `always_on`, `glob`, `model_decision`, `manual` are the live Customizations table; `agent` is listed in Devin CLI rules page (semantics UNVERIFIED) [D1][D3].
- Rules from `.devin/rules/` and `.windsurf/rules/` both load; `.devin/global_rules.md` suppresses `.windsurf/global_rules.md`.
- Cursor rule import mapping: `alwaysApply: true` → always active; `globs` → glob; `description` only → agent decides; none → manual [D3].
- Activation-type vocabulary: Always-on, Glob-activated, Agent-decided, User-invocable [D3].
- **Argument placeholders:** none documented → **not supported**.

---

## 3. Skills (Agent Skills)

### Locations [D1][D4][D10]

| Scope | Current (Devin Local/CLI) | Legacy/imported |
|---|---|---|
| Workspace | `.devin/skills/<name>/SKILL.md`; also `.agents/skills/<name>/SKILL.md`, legacy `.windsurf/skills/<name>/SKILL.md` | `.windsurf/skills/`, `.codeium/skills/` (project) imported via `read_config_from.windsurf`; `.claude/skills/**/SKILL.md`, `.github/skills/**/SKILL.md`, `.codex/skills/**/SKILL.md`, `.kiro/skills/**/SKILL.md` also read/imported |
| Global | `~/.config/devin/skills/<name>/` (Windows `%APPDATA%\devin\skills\`); `~/.agents/skills/` also read | `~/.codeium/<channel>/skills/` (channel = `windsurf`, `windsurf-next`, `windsurf-insiders`); `~/.copilot/skills/`, `~/.codex/skills/`, `~/.kiro/skills/` imported |
| Plugin | Inside installed plugin, invoked as `/<plugin>:<skill>` [D8] | — |

### `SKILL.md` frontmatter (Devin CLI reference) [D4]

| Field | Type | Default | Meaning |
|---|---|---|---|
| `name` | string | directory name | Display name; directory name is identifier used for `/my-skill`. Frontmatter name should be lowercase letters/numbers/hyphens |
| `description` | string | none | Shown in slash-command completions; used for automatic invocation |
| `argument-hint` | string | none | Hint shown after command name, e.g. `"[file] [options]"` |
| `model` | string | current model | Override model when skill runs (same values as `--model`: `opus`, `sonnet`, `swe`, `codex`) |
| `subagent` | boolean | `false` | Experimental: run skill as subagent using `subagent_general` |
| `agent` | string | none | Experimental: run as subagent using a specific custom profile; takes precedence over `subagent` |
| `allowed-tools` | list (YAML) | none | Tools **auto-approved** while skill runs (NOT a restriction): `read`, `edit`, `grep`, `glob`, `exec`, `mcp__<server>__<tool>`. Not applied when skill runs as subagent |
| `permissions` | object | inherit | `{allow: [...], deny: [...], ask: [...]}` with scopes like `Read(src/**)`, `Exec(npm run test)`, `Write(**)`, `exec`, `mcp__server__tool`; additive to session permissions (cannot override higher-level deny); inline skills only. Not applied when skill runs as subagent |
| `triggers` | list | `[user, model]` | How skill can be invoked (e.g. `[user]`, `[user, model]`) |

- Standard Agent Skills fields `license`, `compatibility`, `metadata` are **not documented** for Devin/Windsurf → **UNVERIFIED/ignored**.
- Skill `model` overrides subagent profile model when both set; if both `agent` and `subagent` set, `agent` wins; subagent skills do not spawn nested subagents (run inline) [D4].

### Example [D1]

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

Supporting files live alongside `SKILL.md` (e.g. `.devin/skills/deploy-to-production/deployment-checklist.md`); only name + description loaded at startup (progressive disclosure) [D1].

### Invocation & limits

- Auto-invoked when request matches description; explicit `/skill-name` [D1]; plugin skills `/<plugin>:<skill>` [D1][D8]. Cascade docs say model-invoked or `@mention` [C1].
- Argument placeholders in skill body: not documented for Devin/Windsurf → **UNVERIFIED**.
- Size limits: none documented in Devin/Windsurf docs; Agent Skills spec name ≤64 / description ≤1024 → client enforcement **UNVERIFIED**.
- Workspace/global/plugin same-name collision precedence not explicitly documented → **UNVERIFIED**.

---

## 4. Custom slash commands / workflows

Cascade-only; **Devin Local does not support workflows** (migrate to skills; importer does not convert workflows to skills) [C5][C6][D10].

| Scope | Location | Notes |
|---|---|---|
| Workspace | `.devin/workflows/*.md` (preferred) or `.windsurf/workflows/*.md` (fallback) | Current workspace, any subdirectory, or parents up to git root; committed [C5][C6] |
| Global | `~/.codeium/windsurf/global_workflows/*.md` | Every workspace; not committed [C5][C6] |
| Built-in | Shipped with app (e.g. `/plan`) | [C5][C6] |
| System (Enterprise) | macOS `/Library/Application Support/Devin/workflows/*.md` (fallback `/Library/Application Support/Windsurf/workflows/`); Linux `/etc/devin/workflows/*.md` (legacy `/etc/windsurf/workflows/*.md`); Windows `C:\ProgramData\Devin\workflows\*.md` (legacy `C:\ProgramData\Windsurf\workflows\*.md`) | IT-deployed read-only; Devin dir used if present and **not merged** with legacy Windsurf dir [C6] |

- **Format:** Markdown with title, description, series of steps. Official docs publish no frontmatter schema; community `description:` frontmatter is **UNVERIFIED** as official. Filename determines command (`deploy.md` → `/deploy`).
- **Invocation:** manual only `/[name-of-workflow]`; Cascade never auto-invokes. Workflows may call other workflows ("Call /workflow-2") [C5].
- **Precedence (same name):** System > Workspace > Global > Built-in [C6].
- **Size limit:** 12,000 characters per file [C5][C6].
- **Argument placeholders:** none documented → **not supported/UNVERIFIED**.
- **Example (official)** [C5]:

```markdown
1. Check out the PR branch: `gh pr checkout [id]`
2. Get comments on PR
...
```

- **MCP prompts** in Devin CLI: connected servers automatically contribute `/mcp__<server>__<prompt>` slash commands [D6].

---

## 5. Subagents / custom agents / chat modes

- **Cascade modes:** built-in **Code** and **Chat**, not file-defined [D2]; Cascade has no user-defined subagent/agent files.
- **Devin Local/CLI custom subagents (experimental)** [D7]:

| Scope | Location |
|---|---|
| Project | `.devin/agents/<name>.md` (flat) or `.devin/agents/<name>/AGENT.md` (directory); also `.agents/agents/...` |
| Global | `~/.config/devin/agents/` (`%APPDATA%\devin\agents\` on Windows) |
| Plugin | `agents/<name>.md` or `agents/<name>/AGENT.md` [D8] |

Directory layout also accepts `AGENTS.md`, `agent.md`, `agents.md`; if multiple present precedence is `AGENT.md` > `AGENTS.md` > `agent.md` > `agents.md`. Filename/directory name becomes identifier; frontmatter `name` overrides it [D7].

### Frontmatter fields (YAML, body = system prompt) [D7]

| Field | Type | Default | Meaning |
|---|---|---|---|
| `name` | string | file/dir name | Profile identifier; must not conflict with built-ins (conflicting custom profiles skipped with warning) |
| `description` | string | none | Shown to agent when choosing profile |
| `model` | string | default subagent model (router-selected unless admin pins) — **not** parent's model | Model override (e.g. `sonnet`) |
| `allowed-tools` | list | all tools | **Restricts** tools the subagent can use; alias `tools` accepted; cannot grant `ask_user_question` (always withheld) |
| `max-nesting` | integer | none | Override max subagent nesting depth (default: subagents cannot spawn subagents unless profile sets this) |

- Built-in profiles: `subagent_explore` (read-only codebase tools + web search; default subagent model; cannot edit/fetch arbitrary URLs) and `subagent_general` (full tools foreground / pre-approved only background; same model as parent) [D7].
- Skills can run as subagents via `subagent: true` / `agent: <profile>` [D4].
- `subagents_enabled` (default true) removes `run_subagent`/`read_subagent`; `agent.subagent_model` sets default subagent model; org policy can disable [D7][D9].

### Example [D7]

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

---

## 6. MCP server config

### Devin Local / Devin CLI (current) [D6][D9]

| Scope | File | Committed? |
|---|---|---|
| Project | `.devin/mcp_config.json` | yes |
| Local override | `.devin/mcp_config.local.json` (default scope of `devin mcp add`) | no (gitignored) |
| User | `~/.config/devin/mcp_config.json` (`%APPDATA%\devin\mcp_config.json` Windows) | no |

- MCP moved to dedicated files in **v3000.3 (Local 3.6)**; older versions stored `mcpServers` inside main config files and auto-migrate on startup.
- Top-level shape: `{ "mcpServers": { "<name>": { ... } } }`.
- Local stdio: `command` (required), `args` (string[]), `env` (object), `disabled` (boolean).
- Remote: `url` (required), `transport` (`"http"` default Streamable HTTP, falls back to SSE on non-auth 4xx such as 404/405; `"sse"` legacy), `headers`, `oauthClientId`, `oauthClientSecret`, `oauthResource` (default = server URL; `""` omits RFC 8707 resource), `oauthScopes` (string[]), `disabled`, `disabledTools` (string[] — **also accepted on stdio**).
- Interpolation in values: `${env:VAR}`, `${file:/path}`.
- CLI: `devin mcp add [-s project|user|local] <name> ...`, `list|get|remove|login|logout|enable|disable`; OAuth tokens stored locally; separate auth per MCP client.
- Prompts: `/mcp__<server>__<prompt>`.
- Permissions: `mcp__server__tool`, `mcp__server__*`, `mcp__*`; MCP tools prompt by default; admins can enforce MCP registry/allowlist.

Example [D6]:

```json
{
  "mcpServers": {
    "server-name": {
      "command": "npx",
      "args": ["-y", "@company/mcp-server"],
      "env": { "API_KEY": "your-key" }
    },
    "notion": {
      "url": "https://mcp.notion.com/mcp",
      "transport": "http"
    }
  }
}
```

### Cascade legacy / Windsurf MCP [C4]

- **Current Cascade "Open MCP config file"** opens the Cortex-managed `~/.config/devin/mcp_config.json` (`$XDG_CONFIG_HOME/devin/mcp_config.json` if set; Windows `%AppData%/devin/mcp_config.json`).
- **Editor MCP discovery** uses a separate build-specific file: `~/.codeium/windsurf/mcp_config.json` (stable) or `~/.codeium/windsurf-next/mcp_config.json` (Next). Discovered via setting `chat.mcp.discovery.enabled` → enable `windsurf` source labeled **Devin configurations**. This is NOT the same as the Cortex-managed file.
- Schema `mcpServers`: local `{command, args, env}`; remote requires **`serverUrl` or `url`** plus optional `headers`; OAuth supported for HTTP/SSE. Interpolation in `command`, `args`, `env`, `serverUrl`, `url`, `headers` using `${env:VAR}`. Supports tools, resources, prompts. No project-level MCP file documented for legacy Cascade.
- `disabledTools` handled separately from admin allowlist matching.

Legacy example [C4]:

```json
{
  "mcpServers": {
    "remote-http-mcp": {
      "serverUrl": "<your-server-url>/mcp",
      "headers": { "API_KEY": "Bearer ${env:AUTH_TOKEN}" }
    }
  }
}
```

---

## 7. Hooks

### Devin Local / Devin CLI (current) [D5]

| Scope | Locations |
|---|---|
| Project | `.devin/hooks.v1.json` (recommended; **entire file is the hook map, no wrapper key**); `"hooks"` key in `.devin/config.json`, `.devin/config.local.json`; also Claude Code format `.claude/settings.json`, `.claude/settings.local.json` |
| User | `"hooks"` key in `~/.config/devin/config.json` (`%APPDATA%\devin\config.json` Windows); `~/.claude.json`, `~/.claude/settings.json`, `~/.claude/settings.local.json` |

- Project hook files discovered in working directory and ancestors up to repo root.
- Claude hooks from `.claude/` paths load when `read_config_from.claude` is enabled (default true).
- **Events (10):** `PreToolUse`, `PostToolUse`, `PermissionRequest`, `UserPromptSubmit`, `Stop`, `PreCompact`, `PostCompaction`, `SessionStart`, `SessionTitle`, `SessionEnd`. `SessionTitle`/`SessionEnd` not fired in cloud sessions.
- Hook entry: `{ "matcher": "<regex on tool_name, omit/empty matches all>", "hooks": [ { "type": "command"|"prompt", "command"?, "prompt"?, "timeout"? (seconds) } ] }`. Matcher applies only to tool events.
- Stdin JSON: `hook_event_name`, `tool_name`, `tool_input`, `session_id`, `prompt_id` (absent before first prompt); env `DEVIN_PROJECT_DIR`.
- Stdout JSON: `decision` (`"approve"`/`"block"`), `reason`, `hookSpecificOutput.hookEventName`, `hookSpecificOutput.additionalContext` (UserPromptSubmit/SessionStart/PostToolUse), `hookSpecificOutput.updatedInput` (PreToolUse, merged into tool args), `hookSpecificOutput.sessionTitle` (SessionTitle).
- Exit codes: `0` success; `2` block; other = logged error, non-blocking (timeout/unreadable output counts as error).
- `/hooks` slash command lists loaded hooks and source files.
- Restricted Mode: hooks neither load nor run. Size limits: none documented — **UNVERIFIED**.

Example [D5]:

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

### Cascade legacy hooks [C3 legacy; C6/cascade live shows `post_setup_worktree`]

Live docs.devin.ai/desktop/cascade currently documents only `post_setup_worktree` in `.windsurf/hooks.json`. Legacy Windsurf Cascade hooks page (no longer live, indexed) documented:

| Scope | Location |
|---|---|
| Workspace | `.windsurf/hooks.json` (workspace root) |
| User | `~/.codeium/windsurf/hooks.json` (JetBrains plugin: `~/.codeium/hooks.json`) |
| System (Enterprise) | Linux `/etc/windsurf/hooks.json`; macOS `/Library/Application Support/Windsurf/hooks.json`; Windows `C:\ProgramData\Windsurf\hooks.json` — **UNVERIFIED current** |

Format: `{ "hooks": { "<event>": [ { "command": "...", "powershell"?: "...", "show_output"?: true, "working_directory"?: "..." } ] } }`. `command` runs via bash -c; `powershell` for Windows; `working_directory` does not expand `~`.

- **Events (12, legacy docs):** `pre_read_code`, `post_read_code`, `pre_write_code`, `post_write_code`, `pre_run_command`, `post_run_command`, `pre_mcp_tool_use`, `post_mcp_tool_use`, `pre_user_prompt`, `post_cascade_response`, `post_cascade_response_with_transcript`, `post_setup_worktree`.
- Pre-hooks (`pre_user_prompt`, `pre_read_code`, `pre_write_code`, `pre_run_command`, `pre_mcp_tool_use`) can block with exit code 2.
- Common stdin fields: `agent_action_name`, `trajectory_id`, `execution_id`, `timestamp`, `model_name`, `tool_info`.
- Merge order: system → user → workspace; all matching hooks execute in that order.
- `post_setup_worktree` runs inside new worktree after creation; `$ROOT_WORKSPACE_PATH` = original workspace path. Example (live) [C6]:

```json
{
  "hooks": {
    "post_setup_worktree": [
      {
        "command": "bash $ROOT_WORKSPACE_PATH/hooks/setup_worktree.sh",
        "show_output": true
      }
    ]
  }
}
```

Worktrees live under `~/.windsurf/worktrees/<repo_name>`; max 20 per workspace (oldest cleaned up).

---

## 8. Permissions / settings

- **Config files (JSON with comments)** [D9]: `~/.config/devin/config.json` (user; Windows `%APPDATA%\devin\config.json`), `.devin/config.json` (project, committed), `.devin/config.local.json` (local, gitignored). **Project config supports only `permissions`, `read_config_from`, `hooks`** (+ MCP via dedicated files); every other option user-only.
- **Permissions** [D9][D11][D12]: `{ "permissions": { "allow": [], "deny": [], "ask": [] } }`. Scope matchers: `Read(glob)`, `Write(glob)`, `Exec(prefix)` (complete-word prefix), `Fetch(pattern)` (URLPattern / `domain:`), tool names `read`, `edit`, `grep`, `glob`, `exec`, MCP `mcp__server__tool`, `mcp__server__*`, `mcp__*`. Precedence at same level: deny > ask > allow > default prompt; deny never overridden; specific `Exec()`/MCP allows can carve exceptions from broader ask; path globs cannot. Levels precedence: org > session grants > project local > project > user. `~` expands home; bare `Read(**)` is relative to CWD; use `Read(/**)` for system-wide.
- **`permission_mode` (user only):** `"normal"` (default), `"accept-edits"`, `"smart"`, `"dangerous"` (CLI docs also refer to Bypass/Autonomous modes; `--permission-mode`, `DEVIN_PERMISSION_MODE`). Org deny/ask still apply; Bypass auto-approves all; sandbox/autonomous separate.
- **Other user options:** `agent.model` (default `"swe-1-6-fast"`), `agent.subagent_model`, `agent.pinned_models`, `agent.show_history_on_continue`, `subagents_enabled`, `respect_gitignore`, `include_gitignored_files`, `read_config_from`, `sandbox {allowed_domains, denied_domains, network_mode}`, `proxy {mode, url, no_proxy}`, `attribution`, `keymap`, `notify`, `theme_mode`, `local_tools_bypass_permissions`, `auto_update`, `show_path`, `unicode_mode`, `show_hints` [D9].
- **Skill permissions** [D4]: `permissions.allow/deny/ask` additive to session; inline skills only; `allowed-tools` auto-approve list only.
- **Ignore:** `.devinignore` (legacy `.codeiumignore`) at workspace root gitignore-style prevents viewing/editing/creating files; global `~/.codeium/.codeiumignore` for enterprise. **Devin CLI does not support `.codeiumignore`** [D2][D3].
- **Cascade legacy settings** [C6]: `settings.json` `devin.autoContinue` (0 or negative = auto-continue indefinitely; positive default 40 = stop at invocation limit and prompt; prompt credit per continue). `git.showDevinWorktrees` (default true? docs say set to true to show worktree in SCM; older `git.showWindsurfWorktrees` is deprecated and honored only when new setting unset). Cascade auto-execution levels/allow-deny command lists are settings/UI, not repo files.

---

## 9. Plugins / extension bundles

**Devin agent plugins** bundle skills + optional rules, hooks, MCP servers, subagents [D8]:

```text
my-plugin/
├── .devin-plugin/plugin.json   # manifest
├── AGENTS.md                   # optional always-on rule
├── rules/                      # optional triggered rules (trigger frontmatter)
├── agents/reviewer.md          # optional subagent (reviewer/AGENT.md also works)
├── hooks.json                  # optional lifecycle hooks
├── .mcp.json                   # optional MCP servers
└── skills/review/SKILL.md
```

Manifest `.devin-plugin/plugin.json` [D8]: only `name` required (lowercase alphanumeric with single `-`/`.` separators; unique; namespace `/<name>:<skill>`). Metadata: `version`, `description`, `author` (`{name,email}`), `homepage`, `repository`, `license`, `keywords`, `logo` (URL or plugin-relative path). `platforms`: array of `"cloud"`, `"local"`, `"security"` (default all; load if any matches; unknown ignored). `skills`: string | string[] (overrides `skills/`; `[]` disables). `mcpServers`: string path | string[] | `{paths, exclusive}` | inline map (four shapes; first source wins on same server name; invalid disables MCP only; empty array/map does not suppress root `.mcp.json`/`mcp.json` convention). `requiredPlugins`, `optionalPlugins`, `forbiddenPlugins`: source strings/objects (`owner/repo`, git URL, `{source, repo/url, path?, sha?/ref?}`) / deny list by identity, globs (`*` matches `/`), or `"*"`; deny wins; self-override only for own direct entries; higher authority wins across enterprise > org > repo > user levels.

- Compatible layouts: Devin (`.devin-plugin/plugin.json`), Claude plugins (`.claude-plugin/plugin.json`), Agent Plugins 1.0.0 (`plugin.json` + `mcp.json`, `${PLUGIN_ROOT}`/`${PLUGIN_DATA}`/`cwd`/`type` transport, `command` with `./`), bare skills repos (`skills/<name>/SKILL.md`). Manifest precedence `.devin-plugin/plugin.json` > `.claude-plugin/plugin.json` > root `plugin.json`.
- Install: `devin plugins install <owner/repo | git-url | ./local> [--local]`, `#subfolder`, `-y`; manage `list|info|update|remove|prune`; requires sign-in except local behavior; plugin skills `/<plugin>:<skill>`; plugin subagents load in CLI/Desktop only (as `<plugin>:<name>`); plugin hooks best-effort and **fail open**; cloud sessions run command hooks only, skip prompt hooks, no `SessionEnd`; plugin MCP may set OAuth client ID/scopes but never client secret (use `${NAME}` placeholders).
- Windsurf "Plugins" (JetBrains/VS Code editor extensions, `docs.devin.ai/windsurf/plugins/...`) are unrelated to agent plugins [D1].

---

## Tool names / model names referenced inside artifacts

| Artifact | Names used | Mapping notes |
|---|---|---|
| Skill `allowed-tools` | `read`, `edit`, `grep`, `glob`, `exec`; MCP `mcp__<server>__<tool>` | Devin CLI built-in tool names; **auto-approve list**, not a restriction [D4] |
| Subagent `allowed-tools` / `tools` | same names | **Restrictive** allowlist; cannot grant `ask_user_question` [D7] |
| Hook `matcher` | regex against `tool_name`: `exec`, `edit`, MCP `mcp__github__create_issue` | Maps conceptually to Claude `Bash`/`Edit` hooks [D5] |
| Permissions | `Read(**)`, `Write(**)`, `Exec(...)`, `Fetch(...)`, `mcp__server__tool`, `exec`, `edit` | Capability scopes [D9][D11] |
| Skill/subagent `model`; config `agent.model` | `opus`, `sonnet`, `swe`, `codex`; default `swe-1-6-fast` | Logical aliases resolved by Devin CLI [D4][D9] |
| Cascade hooks `model_name` | Human-readable label (e.g. "Claude Sonnet 4") | Informational [C3] |
| Cascade rule activation | `always_on` / `glob` / `model_decision` / `manual` (/ `agent` listed CLI-only) | Always-on, glob-scoped, agent-decided, manual [C1][D3] |

---

## Conversion notes (what is lossy)

**From Windsurf/Devin → other harnesses**
- `model_decision` rules rely on description-based loading; harnesses without agent-decided rules (Cline, Kiro fileMatch, Aider, Zed) must inline always-on or convert to skills (cost/activation loss).
- `manual` rules (`@rule-name`) and Cascade workflows (`/name`, manual only) map to skills/commands in targets that have them. Workflows have no arguments/placeholders/frontmatter → command templates requiring `$ARGUMENTS` must be authored fresh.
- Cascade Memories are opaque/workspace-bound/auto-generated (storage UNVERIFIED) → not portable; export as rules manually.
- Devin non-standard skill fields (`permissions`, `triggers`, `subagent`, `agent`, `argument-hint`, `model`, YAML-list `allowed-tools` with auto-approve semantics) are dropped/reinterpreted for Cline/Roo/Kiro/Zed. Agent Skills spec's `allowed-tools` is a **space-separated string** and experimental; Devin's is YAML list and non-restrictive.
- Hook contracts differ: Devin 10 events, `.devin/hooks.v1.json` event-keyed arrays, stdin/stdout JSON, `decision: block`/exit 2; Cascade legacy `{"hooks":{...}}` wrapper, 12 events, `command`/`powershell`/`show_output`, pre-hooks block exit 2; Claude-style tool names must be remapped to `exec`/`edit`.
- Legacy `.windsurf/` files still imported by Devin; other tools mostly ignore them (Cline detects `.windsurfrules`; Zed lists `.windsurfrules` as compatibility instruction filename; Devin importer reads `.windsurf/rules`, `.windsurf/global_rules.md`, skills, MCP — **not workflows**).
- Custom subagents are experimental/Devin-only; plugin format is Devin/Claude/Agent Plugins specific.
- Copying rules into both `.devin/rules` and `.windsurf/rules` duplicates injection; only `.devin/global_rules.md` wins when duplicate global files exist.

**Into Windsurf/Devin from other harnesses**
- Cline `paths:` array → `trigger: glob` + `globs` (single string; arrays/multiple paths require multiple rule files or brace pattern; multi-glob comma support UNVERIFIED).
- Kiro `inclusion: fileMatch/manual/auto` → `glob`/`manual`/`model_decision` (auto's required `name` dropped; use `description`).
- Roo custom modes (persona + tool groups + fileRegex) → closest is Devin custom subagent (`allowed-tools` restriction but no `fileRegex`) plus rules.
- Claude/Cursor commands with `$ARGUMENTS` → skills with `argument-hint` (body placeholder substitution undocumented) or Cascade workflows (no placeholders). Devin Local has no workflows at all.
- Claude Code hooks under `.claude/settings*.json` are auto-imported when `read_config_from.claude` is true [D5][D10]; other hooks must be rewritten.
- Enforce character limits on export: 12k rules/workflows; legacy 6k global rules (warn, UNVERIFIED current).
- Devin Local drops Cascade workflows and does not support `.codeiumignore`.
