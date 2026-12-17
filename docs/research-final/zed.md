# Zed — Final Reference

*Merged and verified 2026-12-17 from `docs/research/zed.md` (DeepSeek) and `docs/research-qwen/zed.md` (Qwen), against live `zed.dev/docs`. Unresolved items marked **UNVERIFIED**.*

## Overview & URLs

Zed is a code editor whose Agent Panel hosts three agent paths: native **Zed Agent**, **External Agents** via Agent Client Protocol (ACP, `agent_servers`), and **Terminal Threads** running CLIs/TUIs. Zed's own docs state:

- On-demand **Rules / Rules Library were replaced by Skills**, always-on rules moved to **Instructions** (`AGENTS.md`); legacy project `.rules` remain supported only as compatibility project instruction files [Z1/Z2].
- Extension-provided **slash commands were removed**; use MCP Servers to extend Agent Panel [Z11].
- Zed supports the open **Agent Skills** format with a subset of frontmatter fields [Z3].
- Zed has **no user-facing agent lifecycle hooks**, no custom command-file format, and no agent-plugin bundle format; editor **Tasks** have a narrow `hooks` field (`create_worktree`) unrelated to agent lifecycle [Z12].

Citations:

- [Z1] Instructions (Rules migration): https://zed.dev/docs/ai/instructions
- [Z2] Skills: https://zed.dev/docs/ai/skills
- [Z3] MCP: https://zed.dev/docs/ai/mcp
- [Z4] Tool Permissions: https://zed.dev/docs/ai/tool-permissions
- [Z5] Tools: https://zed.dev/docs/ai/tools
- [Z6] Agent Profiles: https://zed.dev/docs/ai/agent-profiles
- [Z7] Agent Settings: https://zed.dev/docs/ai/agent-settings
- [Z8] All Settings: https://zed.dev/docs/reference/all-settings
- [Z9] Tasks (worktree `hooks` field): https://zed.dev/docs/tasks
- [Z10] Slash Commands extension doc (Removed): https://raw.githubusercontent.com/zed-industries/zed/main/docs/src/extensions/slash-commands.md
- [Z11] Worktree trust: https://zed.dev/docs/worktree-trust
- [Z12] Legacy Rules page (now 404): https://zed.dev/docs/ai/rules

---

## 1. Project / global instruction & memory files (Instructions)

| Scope | Path | Format | Notes |
|---|---|---|---|
| Personal (global) | `~/.config/zed/AGENTS.md` (Windows `%APPDATA%\Zed\AGENTS.md`) | Plain Markdown | Applies to every project opened with Zed Agent [Z1] |
| Project | **First matching file only**, in this order: `.rules`, `.cursorrules`, `.windsurfrules`, `.clinerules`, `.github/copilot-instructions.md`, `AGENT.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` | Plain Markdown | "Zed uses the first matching file in this list"; other names supported for compatibility; first match used [Z1] |

- **Precedence:** project instructions override personal `~/.config/zed/AGENTS.md` when conflict [Z1]. Only first matching project filename loads (`.rules`/`.cursorrules` shadows `AGENTS.md` if both exist).
- **Nested/subdirectory `AGENTS.md`:** not documented for Zed Agent → **UNVERIFIED/not supported** (only one project file + personal AGENTS.md).
- **Format:** plain Markdown/text; no frontmatter schema, no conditional activation, no `@import`, no argument placeholders, no documented size limit — **not supported/UNVERIFIED**.
- **Support boundaries:** External Agents and Terminal Threads may read their own native instruction files directly (Claude `CLAUDE.md` natively, etc.); do not assume Zed's loader controls them [Z1].
- **Rules migration:** Rules replaced by Skills + Instructions: reusable on-demand Rules → Skills; default always-on Rules → personal `AGENTS.md`; project `.rules` files remain compatibility project instruction files [Z1]. Granular legacy details (non-default rules become global `~/.agents/skills/` with `disable-model-invocation: true`; default rules/commit-prompt appended to `~/.config/zed/AGENTS.md`; old content not deleted) come from prior rules page (now 404) → **UNVERIFIED current**; deprecation version v1.4.0 also **UNVERIFIED**.
- **Memories:** none documented.

Example:

```markdown
# Project conventions

- Run `cargo test` before declaring work done
- Prefer small, focused commits
```

---

## 2. Scoped / conditional rules

**No file/glob-scoped conditional rules documented for Zed Agent** [Z1][Z2]. Scoping by artifact type:

| Intent | Zed mechanism |
|---|---|
| Always-on instructions | Personal `~/.config/zed/AGENTS.md` + one project instruction file (first match list) [Z1] |
| Model decides when relevant | **Skill** (catalog of `name` + `description`; agent calls `skill` tool on match) [Z2] |
| Manual-only invocation | Skill with `disable-model-invocation: true` (hidden from catalog; still invokable by `/skill-name` or `@skill`) [Z2] |
| Legacy on-demand Rules | Migrated to Skills (legacy details UNVERIFIED current) |

- Project-local skills load **only from trusted worktrees** (untrusted clones excluded from catalog/slash commands) [Z2].
- No `paths:`/`globs:`/`alwaysApply`, no rule modes, no `@rule-name` other than `@skill` — **not supported**.

---

## 3. Skills (Agent Skills)

### Locations & precedence [Z2]

| Scope | Path | Notes |
|---|---|---|
| Global | `~/.agents/skills/<name>/SKILL.md` | Every project; on remote projects (SSH/WSL/dev container), global skills come from the **remote** `~/.agents/skills/` (migrated Rules skills live locally and are unavailable remotely until copied) |
| Project-local | `<worktree>/.agents/skills/<name>/SKILL.md` | Only loaded from **trusted** worktrees; project-local overrides global same name |

- **Flat layout only:** each skill must be direct child of skills root; nested `~/.agents/skills/group/my-skill/` **not discovered** [Z2].
- No custom search paths/remote registry at runtime (can import one skill from GitHub URL or use symlink). No `.claude/skills`/`.zed/skills` roots documented.
- Live reload: add/remove/edit `SKILL.md` immediate; changing `name`/`description` invalidates prompt cache for session.
- Agent cannot edit `SKILL.md` or bundled resources without explicit authorization, even in trusted project.
- Agent Path Boundaries: Zed Skills apply to Zed Agent; External Agents/Terminal Threads configure their own.

### Frontmatter schema [Z2]

| Field | Required | Type / constraints | Meaning |
|---|---|---|---|
| `name` | yes | string: lowercase `a-z`, numbers, hyphens; 1–64 chars; no leading/trailing hyphen; no `--`; should match folder name | Skill identifier; invalid names **fail to load** and surface UI error |
| `description` | yes | string; keep ≤1024 chars; longer descriptions still load **with a warning** | What skill does/when to use; drives autonomous selection |
| `disable-model-invocation` | no | boolean (default `false`) | `true` hides skill from agent catalog; still invocable via slash command or `@skill` |

- Zed states: "We plan to include other fields promoted by the Agent Skills specification in the near future" → `license`, `compatibility`, `metadata`, `allowed-tools` **not documented as supported today (UNVERIFIED/ignored)**.
- Folder convention: `SKILL.md` required; optional `scripts/`, `references/`, `assets/`; keep body under 500 lines; bundled files loaded on demand via `read_file` and `list_directory`.

### Example [Z2]

```markdown
---
name: my-skill
description: What this skill does and when to use it.
---

## Instructions

Step-by-step instructions for the agent...
```

Manual-only:

```markdown
---
name: deploy
description: Deploy the current branch to production.
disable-model-invocation: true
---

## Instructions
...
```

### Invocation, permissions, limits, tooling [Z2][Z4]

- Agent sees catalog (name+description) in system prompt; calls `skill` tool on match. Manual invocation via `/skill-name` slash command or `@skill` mention; both inject instructions as context; loaded skill appears as crease button.
- Permissions: user-created/installed skills prompt allow/deny like other tools; built-in skills don't prompt; `agent.tool_permissions.tools.skill` patterns match **absolute path to `SKILL.md`** (e.g. `/code-review/SKILL\.md$`); a user-invoked `/skill-name` doesn't prompt again [Z2][Z4].
- **Catalog budget: 50KB total** for all skill names + descriptions; overflow skills dropped from catalog with UI warning [Z2].
- **Limits:** name 64 chars, description 1024 chars (warning beyond), catalog 50KB, body guidance <500 lines.
- **Creation/import/share:** built-in `/create-skill` skill; Skills Manager (`cmd-alt-l`/`ctrl-alt-l`) / Settings AI > Skills (`agent.skills` settings page); `agent: open skill creator`; `agent: create skill from url` imports GitHub `.md` URL; skills.sh registry copy folder into skills root; share via self-contained `zed://skill?data=...` links (base64url SKILL.md; nothing written until recipient saves/sets scope).
- **Argument placeholders:** none documented (`$ARGUMENTS`, `$1`, etc.) — **not supported/UNVERIFIED**.

---

## 4. Custom slash commands / workflows

- **No separate custom prompt-template/command file format.** Slash commands in Agent Panel invoke skills by name; other commands built-in (`/compact`, `/create-skill`) [Z2][Z10].
- **Extension-provided slash commands removed** ("To extend the Agent Panel with custom tools and context, use MCP Servers instead") [Z10].
- Legacy Rules Library entries migrated to Skills (granular details UNVERIFIED current) [Z1].
- No `$ARGUMENTS`/`$1`/`{{args}}` placeholder system and no documented argument passing to skills — **not supported**.
- No workflow files (no multi-step command definitions) — **not supported**.
- External Agents and Terminal Threads keep own slash commands natively (e.g. Claude Code thread), not configured by Zed.

---

## 5. Subagents / custom agents / chat modes

### Agent Profiles (built-in Zed Agent "modes") [Z6]

- Profiles control how Zed Agent behaves in a thread: default model and which built-in tools and MCP tools are available. They do **not** decide whether a tool call is allowed automatically (that is Tool Permissions).
- Built-in profiles: `Write` (default; reading, editing, running commands), `Ask` (read-only codebase questions), `Minimal` (no project tools) [Z6].
- Stored under `agent.profiles` in settings; `agent.default_profile` default `"write"`. Picking a profile in Agent Panel saves it as `agent.default_profile`; current-thread-only switch with `cmd-enter`/`alt-enter`; cycling `shift-tab`/`shift-tab` changes current thread only.
- Profiles apply to Zed Agent only; External Agents/Terminal Threads don't use them unless integration explicitly supports similar behavior.

| Field | Type | Meaning |
|---|---|---|
| `name` | string | Display name of profile |
| `tools` | object (tool name → boolean) | Enable/disable built-in tools in profile (e.g. `read_file`, `grep`, `terminal`, `edit_file`) [Z6] |
| `enable_all_context_servers` | boolean | Enable all MCP servers for profile [Z3][Z6] |
| `context_servers` | object | Per-MCP-server tool config `{ "<server>": { "tools": { "<tool>": true|false } } }` [Z3][Z6] |
| `default_model` | object `{provider, model}` | Default model/provider for profile [Z6] |

Example [Z6]:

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

- UI: profile selector → Configure (or `agent: manage profiles`) → create/fork profile, configure default model, built-in tools, MCP tools, delete custom profiles.
- No persona/system-prompt field in profiles → persona-rich agent defs lose prompt when converted to profile.

### Subagents [Z5][Z7]

- Built-in tool `spawn_agent` spawns subagent with own context window; each subagent has access to same tools as parent agent.
- `agent.subagent_model` configures model, reasoning, speed for new Zed Agent subagents (does not configure External Agents). Shape: `{ provider, model, enable_thinking?, effort?, speed? ("fast"|"standard") }`. By default subagents inherit parent thread's model, thinking, reasoning effort, speed; when `agent.subagent_model` set, uses its `enable_thinking`/`effort`/`speed`; requested model matching configured provider/model also uses those; other requested model uses matching `agent.default_model` settings else enables thinking if supported + model default effort; unavailable configured model falls back to parent model/settings. Agent can request a model for subagent but not separate effort/speed; resuming keeps existing settings [Z7].
- **User-defined subagent persona files:** not documented — **not supported** (profiles for tool/model presets; no per-agent prompt file).

### External Agents (ACP) — `agent_servers` [Z8][Z3]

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

- Registry-installed agents use `"type": "registry"`; type-specific fields: custom supports command/args/env; registry supports env overrides; both accept `default_mode`, `default_config_options`, `favorite_config_option_values` (as documented in all-settings) [Z8].
- External Agents keep their own auth, models, tools, native instruction/skill/hook files; Zed can forward configured MCP servers over ACP; not all features available for every external agent [Z1][Z3].

---

## 6. MCP server config

- **Location:** `context_servers` key in Zed `settings.json` — user `~/.config/zed/settings.json` (Windows `%APPDATA%\Zed\settings.json`); project `.zed/settings.json` overrides user for worktree [Z3][Z8]. No separate `mcp.json` file documented.
- Also installable as Zed extensions (Settings → AI → MCP Servers → Add Server → Install from Extensions) [Z3].
- Extensions' options stored in entry's `settings` object [Z8].

Schema under `context_servers` [Z3][Z8]:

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

- Global default timeout `context_server_timeout` (seconds, default 60) [Z3][Z8].
- Supported MCP features: Tools and Prompts (MCP spec 2025-11-25); handles `notifications/tools/list_changed` and reloads tool list automatically; Discovery/Sampling/Elicitation not supported [Z3].
- External Agents: Zed-configured MCP servers forwarded over ACP; external agents may also read native MCP config [Z3].
- Per-tool permissions use key `mcp:<server>:<tool_name>` in `agent.tool_permissions.tools`; `default` key on per-tool entry is primary mechanism because pattern rules match against empty string for MCP tools [Z3][Z4].
- Example [Z3]:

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

---

## 7. Hooks

**Not supported as a user-facing agent-lifecycle hook system.** Official Zed agent docs contain no agent hooks page/settings schema for PreToolUse/PostToolUse/session hooks. Tool approvals handled by `agent.tool_permissions`; project trust gates skills [Z4][Z2]. External Agents may have native hooks independent of Zed.

- Unrelated: **Tasks** (`tasks.json`; global `~/.config/zed/tasks.json`, worktree `.zed/tasks.json`) have `hooks` field supporting event `create_worktree` (runs task after Zed creates linked git worktree; variables `$ZED_WORKTREE_ROOT`/`$ZED_MAIN_GIT_WORKTREE`) [Z9]:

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

- Tasks that define `hooks` remain available from task modal for manual runs.

---

## 8. Permissions / settings

- **Settings files:** user `~/.config/zed/settings.json` (`%APPDATA%\Zed\settings.json` Windows), project `.zed/settings.json` (overrides user for worktree) [Z3][Z8]. `zed: open settings file`; `agent: open settings`; JSON with comments style used in docs.
- **Tool permissions** (`agent.tool_permissions`, Zed v0.224.0+; earlier `agent.always_allow_tool_actions` boolean default false) [Z4]:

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

| Option | Type | Meaning |
|---|---|---|
| `default` | `"confirm"` (default) \| `"allow"` \| `"deny"` | Fallback when no patterns match |
| `tools.<tool>.default` | same enum | Per-tool fallback |
| `always_allow` | array of `{pattern: string (Rust regex), case_sensitive?: boolean}` | Auto-approve matches |
| `always_deny` | same | Block immediately (highest priority, cannot be overridden) |
| `always_confirm` | same | Always prompt even if default allow |

- Pattern matching case-insensitive by default; supported tool keys: `terminal`, `edit_file`, `write_file`, `delete_path`, `move_path`, `copy_path`, `create_directory`, `fetch`, `search_web`, `skill`, MCP `mcp:<server>:<tool_name>` [Z4].
- **Precedence (high → low):** built-in hardcoded security rules → `always_deny` → `always_confirm` → `always_allow` → tool-specific `default` → global `default` [Z4].
- **Built-in hardcoded terminal rules** (cannot be overridden): block recursive deletes of `/`, `~`, `$HOME`/`${HOME}`, `.`, `..` incl flag permutations/chained subcommands/case-insensitive; no other built-in rules [Z4].
- `edit_file`/`write_file` special: `"confirm"` default does not prompt for files inside project; still prompts for files inside `.zed/` and global config folder, `.agents/skills/`, and symlink targets outside project. `always_confirm` can force prompts; prompt shows path not proposed change [Z4].
- **Other agent settings:** `agent.enabled`, `agent.profiles`, `agent.default_profile`, `agent.subagent_model`, `agent.single_file_review`, `agent.tool_permissions.*`, `agent.model_parameters`, `agent.auto_compact{enabled,threshold}`, `agent.compaction_model`, `agent.commit_message_model`, `agent.thread_summary_model`, `agent.inline_assistant_model`, `agent.commit_message_instructions`, `agent.inline_alternatives`, `agent.skills` (settings UI page `zed://settings/agent.skills`; JSON key **UNVERIFIED**); top-level `context_servers`, `context_server_timeout`, `agent_servers` [Z6][Z7][Z8].
- **Trust:** project-local skills load only from trusted worktrees; agent cannot edit `SKILL.md`/bundled resources without explicit authorization [Z2][Z11].
- No repo-level permission/ignore file analogous to `.clineignore`/`.rooignore` documented in consulted pages — **UNVERIFIED/not supported**.

---

## 9. Plugins / extension bundles

- **Zed extensions** (installed via `zed: extensions` / Zed website) can package **MCP servers** ("context servers"); extension-provided server config stored in `context_servers` entry `settings` object [Z3][Z8]. Extension-provided slash commands were removed [Z10]. Extension manifest/schema (`extension.toml`) not researched — **UNVERIFIED**.
- **Agent Plugins / Skills bundles:** no documented agent-plugin bundle format; closest portable packaging: (a) Agent Skills folders in `.agents/skills/` (shareable as `zed://skill` links), (b) exported settings profiles, (c) External Agents via `agent_servers`, including registry-installed ACP agents [Z2][Z8].
- **Skills distribution:** import GitHub `.md` URL, skills.sh registry (copy folder), or `zed://skill?data=...` links [Z2].
- Legacy Rules Library migrated, not deleted (downgrade preserves old rules per old docs; current UNVERIFIED).

---

## Tool names / model names referenced inside artifacts

- **Built-in tool names** used in `agent.profiles[].tools`, `enable_all_context_servers`/`context_servers`, permission keys: `read_file`, `grep`, `terminal`, `edit_file`, `write_file`, `delete_path`, `move_path`, `copy_path`, `create_directory`, `list_directory`, `find_path`, `diagnostics`, `fetch`, `search_web`, `skill`, `spawn_agent` [Z3][Z4][Z6].
- **Permission tool keys:** `terminal`, `edit_file`, `write_file`, `delete_path`, `move_path`, `copy_path`, `create_directory`, `fetch`, `search_web`, `skill`, `mcp:<server>:<tool_name>` [Z4].
- **Model identifiers:** profile `default_model: { "provider": "zed.dev", "model": "claude-sonnet-4-5" }` (exact IDs depend on configured LLM providers) [Z6]; `agent.subagent_model` `{provider, model, enable_thinking?, effort?, speed?}` [Z7]; per-feature `agent.commit_message_model`, `agent.thread_summary_model`, `agent.compaction_model`, `agent.inline_assistant_model`, `agent.default_model` (model/thinking/effort) [Z7][Z8].
- **External agents:** `agent_servers.<id>.type` = `"custom"` | `"registry"`, custom uses `command`, `args`, `env`; registry accepts `env`; both accept `default_mode`, `default_config_options`, `favorite_config_option_values` [Z8].
- No model/tool names parsed inside `SKILL.md`/`AGENTS.md`; Zed ignores unsupported skill fields today [Z2].

---

## Conversion notes (what is lossy)

**From Zed → other harnesses**
- Instructions: only **one** project instruction file loaded (first match in 9-name list). Converting to tools reading multiple files must remove stale `.rules`/`.cursorrules`/`.windsurfrules`/`.clinerules` shadowing `AGENTS.md`; personal `~/.config/zed/AGENTS.md` maps to global rules (Devin/Kiro global steering/Cline global rules) or compile both into `AGENTS.md`.
- Skills are Agent Skills but Zed supports only `name`, `description`, `disable-model-invocation`; drop `license`, `compatibility`, `metadata`, `allowed-tools`. `disable-model-invocation: true` maps to manual-only rules/workflows (Windsurf `trigger: manual`, Kiro `inclusion: manual`, Claude-style command) or lost where no manual activation (Cline/Roo rules, Aider). Zed requires **flat** `.agents/skills/<name>/`; catalog 50KB can silently drop skills; project-local requires trusted worktree.
- No glob/manual/agent-decided rule modes, no workflows, no agent hooks, no custom slash-command files, no user-defined subagent personas: those artifacts have no Zed target except: workflows/prompts → manual-invocation Skills; subagent personas → Agent Profiles (tool/model presets, prompt lost) or External Agents; hooks not reproducible (except unrelated Tasks `hooks`).
- MCP live in `settings.json` `context_servers` (not `mcpServers` file); remote uses `url`+optional `headers`; no `type`/`transport`/`disabledTools`/`autoApprove`; enable/disable via `enabled`; approvals via `tool_permissions` `mcp:<server>:<tool>`; extension-sourced servers carry `settings` options not portable.
- Agent Profiles are tool-availability/model presets, not full personas (no prompt/instructions/roleDefinition field) → Roo/Cline/Devin/Kiro agent definitions lose prompt when converted to profile.
- `zed://skill?data=...` links Zed-specific.

**Into Zed from other harnesses**
- Always-on rules → `AGENTS.md` (and/or `~/.config/zed/AGENTS.md`); ensure it's earliest matching filename (don't emit `.rules`/`.cursorrules`/etc.) or know only one file loads.
- Conditional/glob/manual/auto rules → Skills with `disable-model-invocation: true` for manual; glob-scoped rules lose automatic file activation (become model-selected/manual skills or inline into AGENTS.md).
- Any Agent Skills folder can copy to `.agents/skills/<name>/SKILL.md` if `name` matches folder naming rules and only `name`/`description` (+ optional `disable-model-invocation`) matter; `allowed-tools`/permissions metadata ignored.
- Claude-style slash commands/workflows → Skills (no placeholder substitution; convert `$ARGUMENTS` to natural-language instructions); Kiro prompts/Cline workflows likewise.
- Subagents → Agent Profiles (tool toggles + model + optional `name`; no prompt) or External Agents via `agent_servers` (ACP process; each external agent keeps own config); otherwise dropped.
- MCP: convert `mcpServers` → `context_servers` (`command`/`args`/`env` unchanged for stdio; `url`/`headers` for remote); drop `autoApprove`/`alwaysAllow`/`disabledTools`; translate timeout ms→seconds (capped 600; global default `context_server_timeout` 60s); map `disabled: true` → `enabled: false`; translate approvals into `agent.tool_permissions.tools["mcp:<server>:<tool>"]` `default`.
- Hooks and plugins (Cline AgentPlugin, Devin plugin, Kiro powers, Roo marketplace) have no Zed agent bundle equivalent; only MCP servers can be packaged in Zed extensions.
- `agent.subagent_model` can pin subagent model/reasoning/speed; feature-specific models exist for commit messages, thread summaries, compaction, inline assistant.
