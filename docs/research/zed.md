# Zed — Harness Research

*Researched 2026-12-17. Claims cite an official URL; anything not confirmed in official docs is marked **UNVERIFIED**.*

## Overview & doc URLs consulted

Zed is a code editor whose Agent Panel hosts three agent paths: the native **Zed Agent**, **External Agents** via the Agent Client Protocol (ACP, configured in `agent_servers`), and **Terminal Threads** running CLIs/TUIs [Z10]. Zed's own docs describe a major simplification:

- On-demand **Rules / Rules Library were replaced by Skills**, and always-on rules moved to **Instructions** (`AGENTS.md`); legacy project `.rules` files remain supported only as compatibility project instruction files (migration automatic) [Z1][Z2].
- Extension-provided **slash commands were removed**; MCP servers replaced them for extending the Agent Panel [Z11].
- Zed supports the open **Agent Skills** format with a small subset of frontmatter fields [Z3].

Reference keys:

- [Z1] Rules (replaced by Skills): https://zed.dev/docs/ai/rules
- [Z2] Instructions: https://zed.dev/docs/ai/instructions
- [Z3] Skills: https://zed.dev/docs/ai/skills
- [Z4] Model Context Protocol (MCP): https://zed.dev/docs/ai/mcp
- [Z5] Tool Permissions: https://zed.dev/docs/ai/tool-permissions ; Tools: https://zed.dev/docs/ai/tools
- [Z6] Agent Profiles: https://zed.dev/docs/ai/agent-profiles
- [Z7] Agent Settings: https://zed.dev/docs/ai/agent-settings
- [Z8] All Settings: https://zed.dev/docs/reference/all-settings
- [Z9] Agent Panel: https://zed.dev/docs/ai/agent-panel
- [Z10] Zed Agent: https://zed.dev/docs/ai/zed-agent
- [Z11] Slash Commands extension docs (Removed): https://github.com/zed-industries/zed/blob/main/docs/src/extensions/slash-commands.md
- [Z12] Tasks (worktree `hooks` field): https://zed.dev/docs/tasks
- [Z13] Docs index (no hooks page as of research date): https://zed.dev/docs/llms.txt

---

## 1. Project / global instruction & memory files

| Scope | Path | Format | Notes |
|---|---|---|---|
| Personal (global) | `~/.config/zed/AGENTS.md` (Windows `%APPDATA%\Zed\AGENTS.md`) | Plain Markdown | Applies to every project opened with the Zed Agent [Z2] |
| Project | **First matching file only**, in this order: `.rules`, `.cursorrules`, `.windsurfrules`, `.clinerules`, `.github/copilot-instructions.md`, `AGENT.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` | Plain Markdown | "Other names … supported for compatibility with other agents, but note that the first file which matches in this list will be used" [Z1][Z2] |

- **Precedence:** project instructions override personal `~/.config/zed/AGENTS.md` when they conflict [Z2]. Within the project list, only the first matching filename is loaded (so `.rules`/`.cursorrules` shadows `AGENTS.md` if both exist) [Z2].
- **Nested/subdirectory `AGENTS.md`:** not documented for the Zed Agent — **UNVERIFIED / not supported** (only one project instruction file + personal AGENTS.md are documented) [Z2].
- **Format:** plain Markdown; no frontmatter schema, no conditional activation, no `@import`, no argument placeholders, no documented size limit — **not supported / UNVERIFIED**.
- **External Agents / Terminal Threads:** do not generally use Zed's instruction loader; each agent/CLI reads its own native instruction files (Claude reads CLAUDE.md natively, etc.) [Z2].
- Legacy migration: non-default Rules Library entries become global Skills in `~/.agents/skills/` with `disable-model-invocation: true`; default rules are appended to global `~/.config/zed/AGENTS.md`; commit-prompt customizations also appended there; old Rules Library content isn't deleted [Z1].

Minimal real example:

```markdown
# Project conventions

- Run `cargo test` before declaring work done
- Prefer small, focused commits
```
(plain Markdown per [Z2])

---

## 2. Scoped / conditional rules

**No file/glob-scoped conditional rules are documented for the Zed Agent** — **not supported** [Z2][Z3]. Scoping is achieved by choosing the artifact type:

| Intent | Zed mechanism |
|---|---|
| Always-on instructions | Personal `~/.config/zed/AGENTS.md` + one project instruction file (first match list above) [Z2] |
| Model decides when relevant | **Skill** (catalog of `name` + `description`; agent invokes `skill` tool on match) [Z3] |
| Manual-only invocation | Skill with `disable-model-invocation: true` (hidden from catalog, still invokable by `/skill-name` or `@skill`) [Z3] |
| Legacy on-demand "rules" | Automatically migrated to global Skills with `disable-model-invocation: true` [Z1] |

- Project-local skills load **only from trusted worktrees** (untrusted clones are excluded from catalog/slash commands) [Z3].
- No `paths:`/`globs:`/`alwaysApply` frontmatter, no rule modes, no manual `@rule-name` (other than `@skill`) — **not supported** [Z3].

---

## 3. Skills (Agent Skills)

### Locations & precedence

| Scope | Path | Notes |
|---|---|---|
| Global | `~/.agents/skills/<name>/SKILL.md` | Every project; on remote projects (SSH/WSL/dev container) global skills come from the **remote** `~/.agents/skills/` [Z3] |
| Project-local | `<worktree>/.agents/skills/<name>/SKILL.md` | Only loaded from trusted worktrees; project-local overrides global with same name [Z3] |

- **Flat layout only:** each skill must be a direct child of the skills root; nested folders like `~/.agents/skills/group/my-skill/` are **not discovered** [Z3].
- No custom search paths / remote registry at runtime (can import one skill from a GitHub URL or use symlink) [Z3].
- Live reload: adding/removing/editing `SKILL.md` takes effect immediately; changing `name`/`description` invalidates prompt cache for the session [Z3].
- The agent cannot edit `SKILL.md` or bundled resources without explicit authorization [Z3].

### Frontmatter schema (Zed documentation)

| Field | Required | Type / constraints | Meaning |
|---|---|---|---|
| `name` | yes | string: lowercase letters (`a-z`), numbers, hyphens; 1–64 chars; no leading/trailing hyphen; no `--`; should match folder name | Skill identifier; invalid names fail to load and show UI error [Z3] |
| `description` | yes | string; keep ≤1024 chars; longer descriptions still load **with a warning** | What the skill does and when to use it; drives autonomous selection [Z3] |
| `disable-model-invocation` | no | boolean (default `false`) | `true` hides skill from agent catalog; still invocable via slash command or `@skill` [Z3] |

Zed explicitly states: "We plan to include other fields promoted by the Agent Skills specification in the near future" — so `license`, `compatibility`, `metadata`, `allowed-tools` are **not documented as supported today (UNVERIFIED/ignored)** [Z3].

### Directory layout & example

```text
my-skill/
├── SKILL.md          # Required: metadata and instructions
├── scripts/          # Optional: scripts the agent can run
├── references/       # Optional: additional documentation
└── assets/           # Optional: templates and static files
```
(source: [Z3])

```markdown
---
name: my-skill
description: What this skill does and when to use it.
---

## Instructions

Step-by-step instructions for the agent...
```
(source: [Z3])

Manual-only example:

```markdown
---
name: deploy
description: Deploy the current branch to production.
disable-model-invocation: true
---

## Instructions
...
```
(source: [Z3])

### Invocation, limits, tooling

- Agent sees catalog (name + description) in system prompt and calls the `skill` tool when a task matches; manual invocation via `/skill-name` slash command or `@skill` mention — both inject skill instructions as context [Z3].
- Permissions: user-created skills prompt for allow/deny like other tools (built-in skills don't prompt); `agent.tool_permissions.tools.skill` patterns match the **absolute path to `SKILL.md`** (e.g. `/code-review/SKILL\\.md$`); a user-invoked `/skill-name` doesn't prompt again [Z3][Z5].
- **Catalog budget: 50KB total** for all skill names + descriptions; skills that don't fit are dropped from the catalog with a UI warning [Z3].
- Keep `SKILL.md` body under 500 lines; bundled files loaded on demand via `read_file` and `list_directory` tools [Z3].
- Import/create: built-in `/create-skill`; Skills Manager / `agent: create skill creator`; `agent: create skill from url` for GitHub `.md`; registry skills from skills.sh copied into `.agents/skills/`; share via self-contained `zed://skill?data=…` links (nothing written until recipient saves) [Z3].
- **Argument placeholders:** none documented ($ARGUMENTS, $1, etc.) — **not supported / UNVERIFIED**.
- Limits: name 64 chars, description 1024 chars (warning beyond), catalog 50KB, body guidance <500 lines [Z3].

---

## 4. Custom slash commands / workflows

- **No separate custom prompt-template / command file format.** Slash commands in the Agent Panel invoke **skills by name**; other commands are built-in (e.g. `/compact`, `/create-skill`) [Z3][Z11].
- Extension-provided slash commands **have been removed** ("To extend the Agent Panel with custom tools and context, use MCP Servers instead") [Z11].
- Legacy Rules Library entries that were non-default migrate to global Skills with `disable-model-invocation: true`, making them slash-command-invocable manual workflows [Z1].
- No `$ARGUMENTS`/`$1`/`{{args}}` placeholder system and no documented argument passing to skills — **not supported**.
- No workflow files (no multi-step command definitions) — **not supported**.
- External Agents and Terminal Threads keep their own slash commands natively (e.g. a Claude Code thread's commands), not configured by Zed [Z10].

---

## 5. Subagents / custom agents / chat modes

### Agent Profiles (built-in Zed Agent "modes")

- Profiles control how the Zed Agent behaves in a thread: default model and which built-in tools and MCP tools are available. They do **not** decide whether a tool call is allowed automatically (that is Tool Permissions) [Z6].
- Built-in profiles: `write` (default; reading, editing, running commands), `ask` (read-only codebase questions), `minimal` (no project tools) [Z6][Z8].
- Stored under `agent.profiles` in `settings.json`; `agent.default_profile` default `"write"` [Z6][Z8].

Example (from docs) [Z6]:

```json
{
  "agent": {
    "profiles": {
      "ask": {
        "name": "Ask",
        "tools": {
          "read_file": true,
          "grep": true,
          "terminal": false,
          "edit_file": false
        },
        "enable_all_context_servers": false,
        "context_servers": {},
        "default_model": {
          "provider": "zed.dev",
          "model": "claude-sonnet-4-5"
        }
      }
    }
  }
}
```

| Field | Type | Meaning |
|---|---|---|
| `name` | string | Display name of profile |
| `tools` | object (tool name → boolean) | Enable/disable built-in tools in this profile (e.g. `read_file`, `grep`, `terminal`, `edit_file`) [Z6] |
| `enable_all_context_servers` | boolean | Enable all MCP servers for the profile [Z6] |
| `context_servers` | object | Per-MCP-server config, e.g. `{ "<server>": { "tools": { "<tool>": true|false } } }` [Z4][Z6] |
| `default_model` | object `{provider, model}` | Default model/provider for the profile [Z6] |

- UI: profile selector → Configure → create/fork profile, configure default model, built-in tools, MCP tools, delete [Z6].

### Subagents

- Built-in tool `spawn_agent` spawns a subagent with its own context window; each subagent has access to the same tools as the parent agent [Z5].
- Setting `agent.subagent_model` configures model, reasoning, and speed settings for new Zed Agent subagents (does not configure external agents) [Z8].
- **User-defined subagent persona files:** not documented — **not supported** (use profiles for tool/model presets; no per-agent prompt file) [Z5][Z6].

### External Agents (ACP) — `agent_servers`

- `agent_servers` in `settings.json` configures ACP agents shown in Agent Panel (Claude Code, Codex, custom ACP binaries, etc.) [Z8]:

```json
{
  "agent_servers": {
    "my-agent": {
      "type": "custom",
      "command": "node",
      "args": ["~/projects/agent/index.js", "--acp"],
      "env": {}
    }
  }
}
```
(source: [Z8])

- Registry-installed agents use `"type": "registry"` and accept only `env` overrides; both types accept `default_mode`, `default_config_options`, `favorite_config_option_values` [Z8].
- External Agents keep their own auth, models, tools, native instruction/skill/hook files; Zed can forward its configured MCP servers over ACP; not all features available for every external agent [Z2][Z4][Z9].

---

## 6. MCP server config

- **Location:** `context_servers` key in Zed `settings.json` — user `~/.config/zed/settings.json` (Windows `%APPDATA%/Zed/settings.json`); project `.zed/settings.json` overrides user for the worktree (source of project path: [Z4] references settings file; exact per-OS paths are documented in Zed settings docs [Z8]) [Z4].
- Also installable as Zed extensions (Settings → AI → MCP Servers → Add Server → Install from Extensions) [Z4].

Schema under `context_servers` [Z4]:

| Field | Type | Transport | Meaning |
|---|---|---|---|
| `command` | string | local (stdio) | Executable |
| `args` | string[] | local | Arguments |
| `env` | object | local | Environment variables |
| `url` | string | remote | MCP endpoint; if no `Authorization` header, Zed triggers standard MCP OAuth flow |
| `headers` | object | remote | HTTP headers |
| `settings` | object | extension servers | Extension-supplied server options |
| `enabled` | boolean | both | Any server can be turned off with `"enabled": false` |
| `timeout` | number (seconds) | both | Per-server override; capped at 600 |

- Global default timeout: `context_server_timeout` (seconds, default `60`) [Z4][Z8].
- Supported MCP features: Tools and Prompts; handles `notifications/tools/list_changed` and reloads the tool list automatically [Z4].
- External Agents: Zed-configured MCP servers can be forwarded over ACP; external agents may also read native MCP config [Z4].
- Example (from docs) [Z4]:

```json
{
  "context_servers": {
    "local-mcp-server": {
      "command": "some-command",
      "args": ["arg-1", "arg-2"],
      "env": {}
    },
    "remote-mcp-server": {
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    },
    "remote-mcp-server-with-oauth": {
      "url": "https://mcp.example.com/mcp"
    }
  }
}
```

- Per-tool permissions use key `mcp:<server>:<tool_name>` in `agent.tool_permissions.tools`; the `default` key on the per-tool entry is the primary mechanism for MCP tools because pattern rules match against an empty string [Z4][Z5].
- No separate MCP config file (no `mcp.json`) — MCP lives in `settings.json`; **UNVERIFIED** whether `.zed/mcp.json` exists (not documented in [Z4]).

---

## 7. Hooks

**Not supported as a user-facing agent-lifecycle hook system.** The official Zed docs index (fetched 2026-12-17) contains no agent hooks page or settings schema for lifecycle hooks (PreToolUse/PostToolUse/session events) [Z13]. Tool approvals are handled by `agent.tool_permissions`; project trust gates skills [Z3][Z5].

- Unrelated: **Tasks** (`tasks.json`, `~/.config/zed/tasks.json` and `.zed/tasks.json`) have a `hooks` field supporting the event `create_worktree` (runs a task after Zed creates a linked git worktree, e.g. copy `.env`); this is a worktree task automation, **not** an agent lifecycle hook [Z12]:

```json
[
  {
    "label": "copy .env into new worktree",
    "command": "cp",
    "args": ["$ZED_MAIN_GIT_WORKTREE/.env", "$ZED_WORKTREE_ROOT/.env"],
    "hooks": ["create_worktree"],
    "reveal": "no_focus",
    "hide": "on_success"
  }
]
```
(source: [Z12])

- External Agents run in their own CLIs and may have native hooks (e.g. Claude Code hooks) independent of Zed [Z2][Z10]. A GitHub feature request for built-in agent tool-use hooks exists (issue #52688 / discussion #57943) but no official configuration format is documented as of research — **UNVERIFIED status**.

---

## 8. Permissions / settings

- **Settings files:** user `~/.config/zed/settings.json` (`%APPDATA%/Zed/settings.json` on Windows), project `.zed/settings.json` (overrides user settings for that worktree) [Z4][Z8]. `zed: open settings file`; `agent: open settings` opens AI settings UI [Z7].
- **Tool permissions** (`agent.tool_permissions`, Zed v0.224.0+; earlier `agent.always_allow_tool_actions` boolean, default false) [Z5]:

```json
{
  "agent": {
    "tool_permissions": {
      "default": "confirm",
      "tools": {
        "terminal": {
          "default": "confirm",
          "always_allow": [
            { "pattern": "^cargo\\s+(build|test|check)" },
            { "pattern": "^npm\\s+(install|test|run)" }
          ],
          "always_confirm": [{ "pattern": "sudo\\s+/" }]
        }
      }
    }
  }
}
```
(source: [Z5])

| Option | Type | Meaning |
|---|---|---|
| `default` | `"confirm"` (default) \| `"allow"` \| `"deny"` | Fallback when no patterns match |
| `tools.<tool>.default` | same enum | Per-tool fallback |
| `always_allow` | array of `{pattern: string (regex), case_sensitive?: boolean}` | Auto-approve matches |
| `always_deny` | same | Block immediately (highest priority, cannot be overridden) |
| `always_confirm` | same | Always prompt, even if default is allow |

  **Precedence (high → low):** built-in hardcoded security rules → `always_deny` → `always_confirm` → `always_allow` → tool-specific `default` → global `default` [Z5].
- **Tools matched by patterns:** `terminal` (shell command string), `edit_file` (path), `write_file` (path), `delete_path`, `move_path`, `copy_path`, `create_directory`, `fetch` (URL), `search_web` (query), `skill` (absolute path to `SKILL.md`), MCP tools as `mcp:<server>:<tool_name>` [Z5].
- **Built-in hardcoded terminal rules** (cannot be overridden): block recursive deletes of `/`, `~`, `$HOME`, `.`, `..` (including chained sub-commands, flag permutations, case-insensitive) [Z5].
- **Other agent settings** documented: `agent.enabled`, `agent.profiles`, `agent.default_profile`, `agent.subagent_model`, `agent.single_file_review`, `agent.tool_permissions.*`, `agent.model_parameters`; top-level `context_servers`, `context_server_timeout`, `agent_servers` [Z6][Z8].
- **Trust:** project-local skills only load from trusted worktrees; agent cannot edit `SKILL.md` without explicit authorization [Z3]. Sandboxing for the Zed Agent exists per tools doc (details not researched) [Z5].
- No repo-level permission/ignore file analogous to `.clineignore`/`.rooignore` is documented in the pages consulted — **UNVERIFIED / not supported**.

---

## 9. Plugins / extension bundles

- **Zed extensions** (installed via `zed: extensions` / Zed website) can package **MCP servers** ("context servers"); configuration for extension-provided servers is stored in the `context_servers` entry's `settings` object [Z4]. Extension-provided slash commands were removed [Z11]. Extension manifest/schema (`extension.toml`) was not researched — **UNVERIFIED**.
- **Agent Plugins / Skills bundles:** Zed has no documented agent-plugin bundle format; the closest portable packaging is (a) Agent Skills folders in `.agents/skills/` (shareable as `zed://skill` links) [Z3], (b) Exported settings profiles, and (c) External Agents configured via `agent_servers`, including registry-installed ACP agents [Z8].
- **Skills distribution:** import from GitHub `.md` URL, skills.sh registry, or zed:// links [Z3].
- Legacy Rules Library was migrated, not deleted (downgrade preserves old rules) [Z1].

---

## Tool names / model names referenced inside artifacts

- **Built-in tool names** used in `agent.profiles[].tools`, `enabled_all_context_servers`/`context_servers`, and permission rule keys: `read_file`, `grep`, `terminal`, `edit_file`, `write_file`, `delete_path`, `move_path`, `copy_path`, `create_directory`, `list_directory`, `find_path`, `diagnostics`, `fetch`, `search_web`, `skill`, `spawn_agent` [Z4][Z5][Z6] (the MCP profile example also uses `find_path`, `diagnostics`, `list_directory`).
- **Permission tool keys:** `terminal`, `edit_file`, `write_file`, `delete_path`, `move_path`, `copy_path`, `create_directory`, `fetch`, `search_web`, `skill`, and `mcp:<server>:<tool_name>` [Z5].
- **Model identifiers:** profile `default_model: { "provider": "zed.dev", "model": "claude-sonnet-4-5" }` (exact IDs depend on configured LLM providers) [Z6]; `agent.subagent_model` (model/reasoning/speed settings) [Z8]; per-task model settings like `agent.commit_message_model`, `agent.thread_summary_model`, `agent.compaction_model`, `agent.inline_assistant_model` [Z7].
- **External agents:** `agent_servers.<id>.type` = `"custom"` | `"registry"`, with `command`, `args`, `env`, `default_mode`, `default_config_options`, `favorite_config_option_values`, `package`? (not documented here) [Z8].
- No model or tool names appear inside SKILL.md / AGENTS.md (Zed ignores such fields today) [Z3].

---

## Conversion notes (what is lossy)

**From Zed → other harnesses**
- Instructions: only **one** project instruction file is loaded (first match in the 9-name list). Converting to tools that read multiple files must ensure stale `.rules`/`.cursorrules`/`.windsurfrules`/`.clinerules` aren't shadowing `AGENTS.md`; personal `~/.config/zed/AGENTS.md` maps to global rules (Devin/Kiro global steering/Cline global rules) or compile both into `AGENTS.md`.
- Skills are Agent Skills but Zed supports only `name`, `description`, `disable-model-invocation`; other spec fields (`license`, `compatibility`, `metadata`, `allowed-tools`) are dropped when targeting Zed. `disable-model-invocation: true` maps to manual-only rules/workflows in other harnesses (Windsurf `trigger: manual`, Kiro `inclusion: manual`, Claude-style command) or is lost in harnesses without manual activation (Cline/Roo rules, Aider). Zed skills require **flat** `.agents/skills/<name>/` layout; other tools' nested/namespaced skills must be flattened. Project-local skills require trusted worktrees; catalog budget 50KB can silently drop skills.
- No glob/manual/agent-decided rule modes, no workflows, no hooks, no custom slash-command files, no user-defined subagents: those artifacts from other harnesses have **no Zed target**, except: workflows/prompts → manual-invocation Skills; subagent personas → Agent Profiles (tool/model only, prompt text lost) or External Agents; hooks → not reproducible.
- MCP servers live in `settings.json` under `context_servers` (not an `mcpServers` file); remote entries use `url` + optional `headers`; no `type`/`transport`/`disabledTools`/`autoApprove` fields (enable/disable via `enabled`; approvals via `tool_permissions` with `mcp:<server>:<tool>`). Extension-sourced servers carry options in `settings` (not understood elsewhere).
- Agent Profiles are tool-availability/model presets, not full personas (no prompt/instructions/roleDefinition field) — Roo/Cline/Devin/Kiro agent definitions lose their prompt when converted to a profile.

**Into Zed from other harnesses**
- Always-on rules → `AGENTS.md` (and/or `~/.config/zed/AGENTS.md`); ensure it is the first matching filename in the project by not emitting `.rules`/`.cursorrules`/etc., or write project rules there knowing only one file loads.
- Conditional/glob/manual/auto rules → Skills with `disable-model-invocation: true` for manual behavior; glob-scoped rules lose automatic file-based activation (become model-selected or manual skills, or get inlined into AGENTS.md).
- Any Agent Skills folder can be copied to `.agents/skills/<name>/SKILL.md` if `name` matches folder naming rules and only `name`/`description` (+ optional `disable-model-invocation`) matter; `allowed-tools`/permissions metadata are ignored.
- Claude-style slash commands/workflows → Skills (no placeholder substitution; convert `$ARGUMENTS` to natural-language instructions); Kiro prompts / Cline workflows likewise.
- Subagents → either Agent Profiles (tool toggles + model only) or External Agents via `agent_servers` (runs an ACP server process; each external agent keeps its own config files); otherwise dropped.
- MCP: convert `mcpServers` → `context_servers` (`command`/`args`/`env` unchanged for stdio; `url`/`headers` for remote); drop `autoApprove`/`alwaysAllow`/`disabledTools`/`timeout` ms vs seconds nuance (Zed `timeout` seconds, capped 600; global `context_server_timeout` default 60); translate approvals into `agent.tool_permissions.tools["mcp:<server>:<tool>"]`.
- Hooks and plugins (Cline plugins, Devin plugins, Kiro powers, Roo marketplace) have no Zed agent bundle equivalent; only MCP servers can be packaged in Zed extensions.
- Skills shared as `zed://skill?data=…` links are Zed-specific and not portable.
