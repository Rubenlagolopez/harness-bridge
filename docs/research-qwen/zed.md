# Zed — customization artifacts research

> Researched 2026-12-17 by the qwen subagent. All claims cite official docs (zed.dev/docs) unless marked UNVERIFIED. Zed has three agent paths: the native **Zed Agent**, **External Agents** (driven over ACP), and **Terminal Threads** — artifact support differs per path (see §1 support table).

## Overview & doc URLs

- Docs consulted:
  - https://zed.dev/docs/ai/instructions (personal/project instruction files, Rules migration)
  - https://zed.dev/docs/ai/skills (Skills format, locations, limits)
  - https://zed.dev/docs/ai/mcp (MCP config, tool permissions, profiles)
  - https://zed.dev/docs/ai/rules (legacy Rules Library — deprecated; consulted in earlier research pass)
  - https://zed.dev/docs/llms.txt (docs index for discovery)
- **Major recent change**: the Rules Library has been **replaced by Skills + Instructions** (migration section on https://zed.dev/docs/ai/instructions: "reusable, on-demand Rules become Skills; default, always-on Rules become personal `AGENTS.md`; project `.rules` files remain supported as compatibility project instruction files"). Earlier research dates the Rules Library deprecation to Zed v1.4.0 (rules page) — version number UNVERIFIED against a changelog.
- Zed docs expose an `llms.txt` index and support `.md`-style markdown fetches.

---

## 1. Instruction / memory files

### Personal instructions
- File: `~/.config/zed/AGENTS.md` (Windows: `%APPDATA%\Zed\AGENTS.md`) (https://zed.dev/docs/ai/instructions).
- Applies to every project opened with the Zed Agent.

### Project instructions — **first match only**
Zed uses the **first matching file** in this order (https://zed.dev/docs/ai/instructions):
1. `.rules`
2. `.cursorrules`
3. `.windsurfrules`
4. `.clinerules`
5. `.github/copilot-instructions.md`
6. `AGENT.md`
7. `AGENTS.md`
8. `CLAUDE.md`
9. `GEMINI.md`

- ⚠️ Only ONE project instruction file loads (first match wins) — a repo containing both `.cursorrules` and `AGENTS.md` gets `.cursorrules` only.
- **Project instructions override personal `AGENTS.md`** when they conflict (same page).
- Format: plain Markdown/text, **no frontmatter** (these are legacy-format compatibility files; the native format is `AGENTS.md` per https://agents.md/).

### Support matrix (official table, https://zed.dev/docs/ai/instructions)

| File | Zed Agent | External Agents | Terminal Threads |
|---|---|---|---|
| `~/.config/zed/AGENTS.md` | Loaded as personal instructions | Not generally used | Not used unless the CLI reads it |
| Project `AGENTS.md` | Loaded as project instructions | Depends on the agent | Depends on the CLI |
| `CLAUDE.md` | Loaded as compatible project instructions | Claude reads natively | Claude Code CLI reads natively |
| `.github/copilot-instructions.md` | Loaded as compatible project instructions | Depends on the agent | Depends on the CLI |

"External Agents and Terminal Threads may read their own native instruction files directly. Do not assume Zed's instruction loader controls those agents." (same)

### Memories
- No auto-memory artifact documented → Not supported.

## 2. Scoped / conditional rules

- **Not supported.** No glob/path/frontmatter conditionals anywhere in the instruction system (single first-match project file + one personal file). The only "scoping" mechanism is skill-level `disable-model-invocation` (§3).

## 3. Skills

Zed implements the Agent Skills standard subset, with one Zed-specific extension field (https://zed.dev/docs/ai/skills).

### Locations
| Scope | Path | Applies |
|---|---|---|
| Global | `~/.agents/skills/` | Every project |
| Project-local | `<worktree>/.agents/skills/` | Only the current project |

- **Flat layout only**: skills must be direct children of the skills root; nested folders (`~/.agents/skills/group/my-skill/`) are **not** discovered (same page, Limitations).
- No other skill roots (no `.claude/skills`, no `.zed/skills`); custom search paths unsupported; symlink if you need another location (same).
- Remote projects (SSH/WSL/dev container): global skills come from the **remote machine's** `~/.agents/skills/`; skills migrated from Rules live on the local machine only → unavailable in remote projects until copied (same).

### Format
Skill = named folder containing `SKILL.md` (YAML frontmatter + Markdown body). Folder name should match `name` by convention. Optional dirs per the standard: `scripts/`, `references/`, `assets/`.

Frontmatter fields (official table):
| Field | Required | Description |
|---|---|---|
| `name` | Yes | Lowercase letters, numbers, hyphens; max 64 chars; must not start/end with hyphen; no consecutive hyphens; should match folder name. **Invalid names fail to load** with a UI error. |
| `description` | Yes | What + when; keep ≤1024 chars — longer descriptions **still load, with a warning**. |
| `disable-model-invocation` | No | **Zed-specific extension.** `true` hides the skill from the agent's catalog; invocable only via slash command or @-mention. |

- Other Agent Skills spec fields (`license`, `compatibility`, `metadata`, `allowed-tools`): **not yet supported** — "We plan to include other fields promoted by the Agent Skills specification in the near future." (same page). Including them today: behavior UNVERIFIED (likely ignored).

Official minimal example (same page):
```markdown
---
name: my-skill
description: What this skill does and when to use it.
---

## Instructions

Step-by-step instructions for the agent...
```

`disable-model-invocation` example (same page):
```yaml
---
name: deploy
description: Deploy the current branch to production.
disable-model-invocation: true
---
```

### Loading & invocation
- Catalog: agent sees name+description of every installed skill in its system prompt; calls the `skill` tool on description match.
- Permission flow: invoking a **user-created/installed** skill prompts allow/deny (like other tools); **built-in Zed skills don't prompt**; per-skill defaults configurable in Tool Permissions (https://zed.dev/docs/ai/tool-permissions).
- Manual invocation: **slash command** `/` + skill name, or **@-mention** `@skill`; loaded skill appears as a crease button in the thread (same page).
- Bundled resources loaded on demand by the agent via `read_file` and `list_directory` tools; global skills under `~/.agents/skills/` are accessible even outside the project (same).
- Progressive disclosure per the standard spec; keep `SKILL.md` body <500 lines, move detail to `references/` (same).

### Precedence
- **Project-local beats global** on same name (official "Override Behavior" section) — unlike Cline, which inverts this.

### Limits & trust (official Limitations section)
- **50KB catalog budget**: total size of all skill names+descriptions capped at 50KB; overflow skills dropped from catalog with a UI warning.
- Live reload: add/remove/edit `SKILL.md` takes effect immediately; changing `name`/`description` invalidates the session's prompt cache.
- **Project-local skills only load from trusted worktrees** (https://zed.dev/docs/worktree-trust) — untrusted projects' skills excluded from catalog and slash commands.
- The agent **cannot edit `SKILL.md` files or bundled resources** without explicit authorization, even in trusted projects.

### Creation / sharing / registry
- Built-in `create-skill` skill (`/create-skill`); Skills Manager (`cmd-alt-l`/`ctrl-alt-l`); Settings → AI > Skills (`agent.skills`); `agent: create skill from url` imports a GitHub `.md` URL (clipboard auto-fill); User tab = global, Project tab = project-local; the form shows the exact write path (same page).
- **skills.sh** community registry: install by copying the skill folder into `~/.agents/skills/` or `.agents/skills/` (examples listed: `find-skills`, `frontend-design`, `pdf`) (same).
- **Sharing**: `zed://skill?data=…` links embed the full `SKILL.md` (base64url); recipient reviews and explicitly saves — nothing written to disk silently (same).

## 4. Slash commands / workflows

- Skills are Zed's slash-command artifact (§3: `/skill-name`).
- **No custom workflow/command files** (no `.zed/commands/` etc.) documented → custom slash-command artifacts: **Not supported**.
- Built-in agent actions exist (`agent: open settings`, etc.) but are not user-artifacts.
- No argument placeholders documented anywhere → Not documented.

## 5. Subagents / modes → custom agent profiles

- Zed's closest analog to custom modes/subagents is **custom profiles** in settings.json (https://zed.dev/docs/ai/mcp example; full reference: https://zed.dev/docs/ai/agent-profiles — not fetched in depth).
- Official example shape (MCP page):
```json
"agent": {
  "profiles": {
    "container-use": {
      "name": "Container Use",
      "tools": {
        "fetch": true, "copy_path": false, "find_path": false, "delete_path": false,
        "create_directory": false, "list_directory": false, "diagnostics": false,
        "read_file": false, "move_path": false, "grep": false, "edit_file": false,
        "terminal": false
      },
      "enable_all_context_servers": false,
      "context_servers": {
        "container-use": { "tools": { "environment_create": true, "...": true } }
      }
    }
  }
}
```
- A profile = name + per-built-in-tool booleans + per-MCP-server tool toggles. Whether profiles can carry a custom system prompt/persona text: **UNVERIFIED** (agent-profiles page not fetched).
- Built-in tool names evidenced by the official example: `fetch`, `copy_path`, `find_path`, `delete_path`, `create_directory`, `list_directory`, `diagnostics`, `read_file`, `move_path`, `grep`, `edit_file`, `terminal` (plus `skill` tool per skills page).
- Profiles live in Zed settings.json. User settings: `~/.config/zed/settings.json`. Project settings `.zed/settings.json` are standard Zed behavior, but the MCP/profiles pages don't state which scope `Add Server`/profile UI writes to → **UNVERIFIED** for project-scope profiles/MCP.

## 6. MCP server config

- Root key: **`context_servers`** in the Zed settings file (opened via `zed: open settings`; UI: Settings → AI → MCP Servers) (https://zed.dev/docs/ai/mcp).
- Official example:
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
- Local: `command`, `args`, `env`. Remote: `url`, `headers`. **OAuth**: when a remote server has no configured `Authorization` header, Zed prompts the standard MCP OAuth flow (no explicit `oauthClientId`-style fields documented) (same).
- Supported MCP features: **Tools** and **Prompts** only (per MCP spec 2025-11-25); handles `notifications/tools/list_changed` (auto tool-list reload without restart). Discovery/Sampling/Elicitation not supported (same). How MCP *prompts* surface to users (slash commands?) is not stated → UNVERIFIED.
- **Extensions as MCP servers**: many servers ship as Zed extensions (zed.dev/extensions?filter=context-servers; `zed: extensions`; Settings → AI → MCP Servers → Install from Extensions). Extension-installed servers need post-install configuration (e.g. GitHub PAT modal) (same).
- Status indicator: green dot + "Server is active" in Settings → AI → MCP Servers (same).
- **External Agents**: Zed-configured MCP servers are forwarded over the Agent Client Protocol (https://agentclientprotocol.com/); external agents may also read their own native MCP config (same).
- Reliability tip: mention the server name in prompts, or build a profile that disables conflicting built-ins and enables only the server's tools (same).

### Tool permissions (MCP-relevant)
- v0.224.0+: `agent.tool_permissions.default` ∈ `"confirm"` (default) | `"allow"` | `"deny"`; earlier versions used `agent.always_allow_tool_actions` boolean (default `false`) (https://zed.dev/docs/ai/mcp).
- Per-tool permission rules; **MCP tools use the key format `mcp:<server>:<tool_name>`** (colon-separated, e.g. `mcp:github:create_issue`); the `default` key on a per-tool entry is the primary mechanism for MCP tools since pattern rules match against an empty string for MCP tools (same; details: https://zed.dev/docs/ai/tool-permissions).

## 7. Hooks

- **Not supported.** No hook/lifecycle-hook system appears in the Zed agent docs (verified against docs nav + agent pages 2026-12-17).

## 8. Permissions / settings

- Settings file: Zed `settings.json` (JSON with comments) — keys observed: `agent.tool_permissions.default`, `agent.always_allow_tool_actions` (legacy), `agent.profiles`, `agent.skills` (settings page anchor), `context_servers` (top-level).
- Worktree trust gates project-local skills (§3); trust docs: https://zed.dev/docs/worktree-trust.
- Ignore files: no agent-specific ignore artifact documented on the pages consulted → Not documented (UNVERIFIED whether a general `.gitignore`-style agent ignore exists).

## 9. Plugins / extensions

- **Zed extensions** (the editor extension system) are the plugin mechanism; **MCP Server Extensions** are extensions that expose MCP servers (https://zed.dev/docs/extensions/mcp-extensions). This is editor-level packaging, distinct from agent artifacts — an extension can contribute an MCP server + settings UI.
- Built-in skills (e.g. `create-skill`) ship with Zed and skip permission prompts (https://zed.dev/docs/ai/skills).

## Tool / model names referenced in artifacts

- Built-in tool names (from the official profile example): `fetch`, `copy_path`, `find_path`, `delete_path`, `create_directory`, `list_directory`, `diagnostics`, `read_file`, `move_path`, `grep`, `edit_file`, `terminal`; plus `skill` (skills page).
- MCP tool permission keys: `mcp:<server>:<tool_name>` (colon format — differs from Devin `mcp__server__tool` and Kiro `mcp_<server>_<tool>`).
- Skills reference files via relative paths (`references/REFERENCE.md`, `scripts/extract.py`); agent reads them with `read_file`/`list_directory`.
- No model pinning in any Zed artifact (model choice is per-profile/session settings, not documented in fetched pages → UNVERIFIED).

## Conversion notes (what's lossy)

1. **First-match-only project instructions** is the biggest gotcha: when converting a repo that has several instruction files (e.g. AGENTS.md + .cursorrules), Zed loads only the earliest in its fixed list (`.rules` > `.cursorrules` > `.windsurfrules` > `.clinerules` > copilot-instructions > AGENT.md > AGENTS.md > CLAUDE.md > GEMINI.md). Bridge should merge candidates into one `AGENTS.md` (or emit the highest-priority filename deliberately) rather than copying all.
2. **No conditional rules**: glob/manual/model-decision artifacts flatten into always-on project or personal AGENTS.md; per-path scoping is impossible.
3. **Skills mapping**: Zed supports only `name` + `description` + `disable-model-invocation`. Spec fields `license`/`compatibility`/`metadata`/`allowed-tools` are dropped (planned, not present). `disable-model-invocation: true` ≈ Windsurf `trigger: manual` / Kiro `inclusion: manual` for skills; there is no `model_decision`-vs-always distinction beyond that flag.
4. **Flat layout + 50KB catalog budget**: nested skill groups must be flattened; long description sets get truncated/dropped — enforce concision on export. Name validation is strict (invalid = skill fails to load).
5. **Locations**: only `~/.agents/skills/` and `<worktree>/.agents/skills/` — convert from `.cline/skills`, `.roo/skills`, `.kiro/skills`, `.devin/skills`, `.claude/skills` into `.agents/skills/`. Project beats global (opposite of Cline).
6. **MCP root key** `context_servers` (not `mcpServers`); remote field `url` (not `serverUrl`); OAuth is interactive (no client-id fields) — pre-registered OAuth clients can't be expressed. Per-tool approval uses `mcp:<server>:<tool>` keys vs `alwaysAllow`/`autoApprove` arrays elsewhere.
7. **Profiles ≈ custom modes** but only toggle booleans; no roleDefinition/prompt field verified → converting persona-rich subagents (Roo modes, Kiro agents) to Zed profiles is lossy (persona text has no documented home; could go into a skill or instructions instead).
8. **No hooks, no custom slash-command files, no memories** — those artifact kinds have no Zed target; skills + AGENTS.md are the only ports.
9. **Trust boundary**: project skills/MCP from untrusted worktrees don't load — document for users converting fresh clones.
10. **Remote development**: global skills are per-machine (remote's `~/.agents/skills/`); migrated Rules skills are local-only — warn when converting for SSH/WSL workflows.