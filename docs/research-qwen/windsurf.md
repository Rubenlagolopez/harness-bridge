# Windsurf — customization artifacts research

> Researched 2026-12-17 by the qwen subagent. All claims cite official docs unless marked UNVERIFIED.
> Do not confuse with `docs/research/` (other team's folder).

## ⚠️ Critical context: the Windsurf → Devin rebrand

- Cognition acquired Windsurf; the editor is now **Devin Desktop** and its agent lineage split into **Cascade (legacy)** and **Devin Local** (the current agent, sharing its harness with Devin CLI).
- `docs.windsurf.com` now **redirects to `docs.devin.ai`** (verified 2026-12-17: fetching `/windsurf/cascade/memories` and `/windsurf/cascade/workflows` returns Devin Desktop pages).
- Cascade is explicitly legacy: "Devin Desktop no longer starts new Cascade conversations... New conversations start with Devin Local" (https://docs.devin.ai/desktop/cascade).
- Legacy `.windsurf/` paths are **still imported by default**, but `.devin/` is the preferred location and takes precedence for `global_rules.md` (https://docs.devin.ai/cli/extensibility/rules).
- A third-party source dates the rename to June 2, 2026 (https://usenaive.ai/blogs/add-mcp-server-to-windsurf); the exact rebrand date is UNVERIFIED against an official announcement.

### Doc URLs consulted
- https://docs.devin.ai/desktop/devin-local/customizations (rules, skills, plugins, MCP, hooks; also served at docs.windsurf.com/windsurf/cascade/* after redirect)
- https://docs.devin.ai/desktop/cascade (legacy Cascade: workflows, worktrees, `.windsurf/hooks.json`, `.devinignore`/`.codeiumignore`)
- https://docs.devin.ai/cli/extensibility/rules (full rule file list, trigger values, import settings, rules from other tools)
- https://docs.devin.ai/cli/extensibility/mcp/configuration (MCP config files, server fields, OAuth, permissions matchers)
- https://docs.devin.ai/windsurf/plugins/cascade/memories (memories, rules discovery, 12k char limit, system-level rules)
- https://docs.devin.ai/windsurf/plugins/cascade/mcp (Windsurf-plugin MCP: `~/.codeium/windsurf/mcp_config.json` discovery)
- https://windsurf.com/editor/directory (example rule templates, referenced by docs)

---

## 1. Instruction / memory files

### AGENTS.md (and variants)
- Plain Markdown, **no frontmatter**, always-on. Read at the workspace root and in every directory between the workspace root and the agent's working directory (directory-scoped guidance). (https://docs.devin.ai/desktop/devin-local/customizations)
- `AGENTS.md`, `AGENTS.local.md` (personal, gitignored), and `AGENT.md` (singular) are all read as always-on rules. (same)
- Also read: `.windsurfrules` (legacy Windsurf workspace rules) and `CLAUDE.md` (Claude Code compatibility). All treated identically as always-on. (https://docs.devin.ai/cli/extensibility/rules)
- Global/user-level: `~/.config/devin/AGENTS.md` (Windows `%APPDATA%\devin\AGENTS.md`); `AGENT.md` also supported there; `~/.claude/CLAUDE.md` is read as a global rule. (https://docs.devin.ai/cli/extensibility/rules)
- Imports: no `@import` mechanism documented for AGENTS.md itself. Import of *other tools'* rule files is controlled by `read_config_from` in `~/.config/devin/config.json` / `.devin/config.json`: `{"read_config_from": {"agents_standard": true, "cursor": true, "windsurf": true, "claude": true}}`. (https://docs.devin.ai/cli/extensibility/rules)

### Memories (Cascade auto-memories)
- Cascade can auto-generate memories during conversation, or you can prompt "create a memory of ...". Memories are **workspace-scoped** ("Memories generated in one workspace will not be available in another") and retrieved automatically when relevant. (https://docs.devin.ai/windsurf/plugins/cascade/memories)
- **Storage location/format: NOT documented.** UNVERIFIED (community sources mention `~/.codeium/windsurf/memories/`, but official docs do not publish the auto-memory store).
- Memories are not portable artifacts; conversion target should be rules/AGENTS.md content, lossy.

### Global rules file
- Legacy Windsurf global rules: `~/.codeium/windsurf/memories/global_rules.md` — single file, always on, across all workspaces (docs.windsurf.com memories page, as indexed before the redirect; the 6,000-character limit for this file is also from that page — mark UNVERIFIED against current live docs).
- Project-level legacy single file: `.windsurf/global_rules.md` (still imported). Current: `.devin/global_rules.md` (single always-on file). If both exist, **only `.devin/global_rules.md` loads**. (https://docs.devin.ai/desktop/devin-local/customizations)
- Home-dir equivalents: `~/.devin/rules/*.md`, `~/.devin/global_rules.md` apply to every project. (same)

## 2. Scoped / conditional rules

### Locations (`.windsurf/rules` legacy; `.devin/rules` current)
- `.windsurf/rules/*.md` — workspace level, one rule per file; discovered in the current workspace, sub-directories, and parent dirs up to the git root; deduplicated across multi-root workspaces. (https://docs.devin.ai/windsurf/plugins/cascade/memories)
- `.devin/rules/*.md` — preferred current location, same discovery + home-dir support. (https://docs.devin.ai/desktop/devin-local/customizations)
- Rule files in `.devin/rules/` and `.windsurf/rules/` are **both loaded** (duplicate-injection risk if you copy both). (https://docs.devin.ai/cli/extensibility/rules)
- System/enterprise rules (read-only, IT-deployed): macOS `/Library/Application Support/Windsurf/rules/*.md` (Devin dir preferred, Windsurf legacy fallback), Linux/WSL `/etc/windsurf/rules/*.md` (fallback `/etc/windsurf/...`), Windows `C:\ProgramData\Windsurf\rules\*.md`. System rules are merged, not overriding. (https://docs.devin.ai/windsurf/plugins/cascade/memories, https://docs.devin.ai/desktop/cascade)

### Format & frontmatter (Markdown + YAML frontmatter)
Official example (https://docs.devin.ai/desktop/devin-local/customizations):

```markdown
---
trigger: glob
globs: "**/*.test.ts"
---

All test files must use `describe`/`it` blocks and mock external API calls.
```

Frontmatter fields:
| Field | Type | Meaning |
|---|---|---|
| `trigger` | string (enum) | Activation mode: see below |
| `globs` | string (glob pattern(s)) | Used with `trigger: glob`; activates when agent reads/edits matching files (e.g. `*.js`, `src/**/*.ts`) |
| `description` | string | Shown in system prompt for `model_decision`; agent reads full file when it judges the description relevant |

`trigger` values (https://docs.devin.ai/desktop/devin-local/customizations):
| Value | Behavior |
|---|---|
| `always_on` | Full content in system prompt every message |
| `model_decision` | Only `description` in prompt; full file loaded on demand |
| `glob` | Applied when files matching `globs` are read/edited |
| `manual` | Not in prompt; user activates via `@rule-name` in the Cascade input box |

The Devin CLI rules page lists one additional value: **`agent`** ("These files use the same frontmatter as `.windsurf/rules/*.md`, so the `trigger` values `always_on`, `manual`, `model_decision`, `agent`, and `glob` all apply" — https://docs.devin.ai/cli/extensibility/rules). Meaning of `agent` is not further documented there → UNVERIFIED (likely agent-requested, akin to Cursor's description-only rules).

Another official example with description (https://docs.devin.ai/cli/extensibility/rules):
```markdown
---
description: "API design rules"
trigger: always_on
---

All API endpoints must return JSON with a consistent envelope format.
```

### Size limits
- Workspace rule files: **12,000 characters each** (https://docs.devin.ai/windsurf/plugins/cascade/memories).
- Global rules file: 6,000 characters (pre-redirect docs.windsurf.com memories page; UNVERIFIED on live docs).

### Precedence / discovery
- Subdirectory `.windsurf/rules/` are discovered lazily (loaded when agent accesses files there, plus parents up to workspace root) — avoids context pollution. (https://docs.devin.ai/cli/extensibility/rules)
- Root-level rules load at session start. (same)
- No `@import`/inheritance between rule files documented. Not supported.

## 3. Skills

- Windsurf/Devin supports Agent-Skills-style folders with `SKILL.md` (YAML frontmatter `name` + `description`, Markdown body). (https://docs.devin.ai/desktop/devin-local/customizations)
- Locations (https://docs.devin.ai/desktop/devin-local/customizations):
  | Scope | Location |
  |---|---|
  | Workspace | `.devin/skills/<name>/` (also reads `.agents/skills/` and legacy `.windsurf/skills/`) |
  | Global | `~/.config/devin/skills/<name>/` (also reads `~/.agents/skills/`) |
  | Plugin | Inside an installed plugin |
- Frontmatter: `name` (unique id; lowercase letters, numbers, hyphens; used to invoke), `description` (shown to model for invocation decision). Progressive disclosure: only name+description shown by default.
- Invocation: automatic on description match, or `/skill-name`.
- Supporting files live alongside SKILL.md (example: `deployment-checklist.md`, `rollback-procedure.md`, `config-template.yaml`).
- No documented `allowed-tools`, `license`, `compatibility`, or argument placeholders for Windsurf skills → those spec fields are not supported/documented here. UNVERIFIED whether `$ARGUMENTS` works.

## 4. Workflows (custom slash commands)

- Markdown files defining repeated multi-step procedures; invoked **manually only** via slash command `/[name-of-workflow]`. "Cascade will never invoke a workflow automatically." Workflows are **Cascade-only**; Devin Local does not support them (migration to skills recommended). (https://docs.devin.ai/desktop/cascade)
- Locations (https://docs.devin.ai/desktop/cascade):
  | Scope | Location |
  |---|---|
  | Workspace | `.devin/workflows/*.md` (preferred) or `.windsurf/workflows/*.md` (legacy fallback); workspace, sub-dirs, parents up to git root |
  | Global | `~/.codeium/windsurf/global_workflows/*.md` |
  | Built-in | Shipped with the app (e.g. `/plan`) |
  | System (Enterprise) | macOS `/Library/Application Support/{Devin,Windsurf}/workflows/*.md`, Linux `/etc/{devin,windsurf}/workflows/*.md`, Windows `C:\ProgramData\{Devin,Windsurf}\workflows\*.md` (Devin dir used if present; not merged with legacy) |
- Name precedence on collision: **System > Workspace > Global > Built-in**. (same)
- Size limit: **12,000 characters per workflow file**. (same)
- Format: title, description, series of steps; workflows can call other workflows ("Call /workflow-2"). No documented frontmatter schema, no argument placeholders (`$ARGUMENTS` etc.) → Not supported/documented.
- Example (official, /address-pr-comments): a numbered list of steps using `gh pr checkout [id]`, `gh api ... | jq ...`, per-comment processing instructions. (https://docs.devin.ai/desktop/cascade)

## 5. Subagents / custom agents / chat modes

- Cascade had two built-in modes: **Code** and **Chat** (not user-definable via files). (https://docs.devin.ai/desktop/cascade)
- Windsurf/Cascade: **no custom subagent/agent definition files documented** → Not supported.
- Devin Local/CLI: the Customize page has a **Subagents** tab, and Devin *plugins* can bundle subagents (https://docs.devin.ai/desktop/devin-local/customizations). Plugin/subagent file format is documented on the CLI plugins pages (not fetched in depth) → mark UNVERIFIED for harness-bridge purposes.

## 6. MCP server config

### Legacy Windsurf (Cascade editor)
- Single **global** file: `~/.codeium/windsurf/mcp_config.json` (Windows `%USERPROFILE%\.codeium\windsurf\mcp_config.json`; Windsurf Next channel: `~/.codeium/windsurf-next/mcp_config.json`). No project-scoped MCP file in classic Windsurf. (https://docs.devin.ai/windsurf/plugins/cascade/mcp; corroborated by third-party guides)
- Root key `mcpServers`. Local stdio server: `command`, `args`, `env`. **Remote servers use `serverUrl`** (Windsurf-specific; `url` alone is what trips people up — a `url`-only entry parses but doesn't connect) plus optional `headers`. (https://docs.devin.ai/windsurf/plugins/cascade/mcp + multiple third-party guides consistent with it)
- Transports: `stdio`, Streamable HTTP, SSE; OAuth supported per transport. Refresh button required after edits. (https://docs.devin.ai/windsurf/plugins/cascade/mcp)
- Editor MCP discovery of the `.codeium` file is opt-in via setting `chat.mcp.discovery.enabled` → enable "Devin configurations"/windsurf source. (https://docs.devin.ai/windsurf/plugins/cascade/mcp)
- Tool budget: ~100 tools across all servers per conversation (stated in third-party guides citing Windsurf settings; UNVERIFIED on official docs).

### Current Devin (Devin Local / CLI)
| Scope | Location |
|---|---|
| Project | `.devin/mcp_config.json` (committed) |
| Local override | `.devin/mcp_config.local.json` (gitignored) |
| User | `~/.config/devin/mcp_config.json` (`%APPDATA%\devin\mcp_config.json` Windows) |

(https://docs.devin.ai/desktop/devin-local/customizations, https://docs.devin.ai/cli/extensibility/mcp/configuration)

- Server fields — stdio: `command` (req), `args`, `env`, `disabled`; remote: `url` (req), `transport` (`"http"` default / `"sse"`), `headers`, `oauthClientId`, `oauthClientSecret`, `oauthResource`, `oauthScopes`, `disabled`, `disabledTools`. Env/secret expansion: `${env:VAR}`, `${file:/path}`. (https://docs.devin.ai/cli/extensibility/mcp/configuration)
- Migration note: before v3000.3 (Local 3.6) MCP servers lived in the `mcpServers` key of main config files; auto-migrated on startup. (same)
- MCP permissions (Devin CLI): `permissions` config with `allow`/`deny`/`ask` arrays; matchers `mcp__server__tool`, `mcp__server__*`, `mcp__*`. (same) — file location of the permissions config is not stated on that page → UNVERIFIED.
- MCP prompts become `/mcp__<server>__<prompt>` slash commands automatically. (same)

## 7. Hooks

### Cascade (legacy Windsurf)
- Only documented hook: **`post_setup_worktree`** in `.windsurf/hooks.json` (runs after a git worktree is created for a Cascade task; `$ROOT_WORKSPACE_PATH` env var points at the original workspace). (https://docs.devin.ai/desktop/cascade)

```json
{
  "hooks": {
    "post_setup_worktree": [
      { "command": "bash $ROOT_WORKSPACE_PATH/hooks/setup_worktree.sh", "show_output": true }
    ]
  }
}
```

- No general lifecycle hooks (PreToolUse etc.) in Cascade → mostly "Not supported" for Windsurf proper.

### Devin Local / CLI (current)
- Project hooks: `.devin/hooks.v1.json`. User hooks: `"hooks"` key in `~/.config/devin/config.json` (`%APPDATA%\devin\config.json` Windows). (https://docs.devin.ai/desktop/devin-local/customizations)
- Claude Code-style shape: event arrays with `matcher` + `hooks[{type:"command", command}]`; example event `PreToolUse` with `"matcher": "exec"` (blocks the shell command). Hooks don't load/run in Restricted Mode. Full event list on https://docs.devin.ai/cli/extensibility/hooks/overview (not fetched in depth → UNVERIFIED beyond PreToolUse).

## 8. Permissions / settings

- Ignore files: `.devinignore` (or legacy `.codeiumignore`) at workspace root, gitignore-style syntax; global `~/.codeium/.codeiumignore` for enterprises. Devin CLI does **not** support `.codeiumignore`. (https://docs.devin.ai/desktop/cascade, https://docs.devin.ai/cli/extensibility/rules)
- Settings: `settings.json` keys seen in docs: `devin.autoContinue` (Cascade invocation limit; deprecated `git.showWindsurfWorktrees` → `git.showDevinWorktrees`). (https://docs.devin.ai/desktop/cascade)
- Permissions config (allow/deny/ask with `mcp__*` matchers) exists for Devin CLI; file location UNVERIFIED. Legacy Windsurf had no permission-file artifact.

## 9. Plugins / extensions bundles

- **Devin agent plugins**: installable bundles contributing skills, rules, hooks, MCP servers, and subagents; installed from GitHub repo/git URL/subfolder/local folder; skills become `/<plugin>:<skill>` commands. Plugins can ship an always-on `AGENTS.md` at plugin root plus `rules/*.md` with `trigger` frontmatter. (https://docs.devin.ai/desktop/devin-local/customizations, https://docs.devin.ai/cli/extensibility/rules)
- Distinct from **"Windsurf Plugins"** (JetBrains/VS Code extensions bringing Devin/Cascade to those IDEs) — docs explicitly warn not to conflate. (https://docs.devin.ai/desktop/devin-local/customizations)
- Plugin manifest format: UNVERIFIED (CLI plugins pages not fetched).

## Tool / model names referenced in artifacts

- Cascade built-in tool families named in docs: "Search, Analyze, MCP, and the terminal". (https://docs.devin.ai/desktop/cascade)
- Hook matcher `"exec"` refers to the shell/exec tool (Devin CLI). (https://docs.devin.ai/desktop/devin-local/customizations)
- Permission/MCP tool naming: `mcp__<server>__<tool>`. (https://docs.devin.ai/cli/extensibility/mcp/configuration)
- Rules/workflows/skills artifacts contain no model pinning; model choice is a UI/session setting (https://docs.devin.ai/desktop/models — not fetched).

## Conversion notes (what's lossy)

1. **Two generations of paths**: convert `.windsurf/rules` ↔ `.devin/rules` carefully; copying both causes duplicate injection; two `global_rules.md` files → only `.devin/` one loads. For harness-bridge, treat `.windsurf/` as the "Windsurf" dialect and `.devin/` as the current dialect; both must be readable.
2. **Trigger semantics mapping**: Windsurf `always_on/glob/model_decision/manual(/agent)` maps cleanly to Cursor (`alwaysApply`/`globs`/`description`/manual) and Kiro (`always`/`fileMatch`/`auto`/`manual`). Note `globs` is a single string field here (comma-separated multi-glob support UNVERIFIED), vs Cline's `paths` array and Kiro's `fileMatchPattern` string-or-array.
3. **`model_decision`** is description-only until loaded — converting to an always-on target (e.g. AGENTS.md) bloats context; converting to manual loses automatic activation.
4. **Workflows** are manual-only markdown with no arguments/frontmatter; converting to Claude-Code-style commands loses the `/name` invocation contract unless you keep filename = command name. Workflows don't exist in Devin Local at all (skills are the successor) — target choice matters.
5. **MCP `serverUrl` vs `url`**: Windsurf legacy expects `serverUrl` for remote servers; most other tools (and current Devin) use `url`. Silent failure risk when converting.
6. **Character limits** (12k rules/workflows, 6k global rules) must be enforced or warned on export.
7. **Memories** are opaque/auto-generated and workspace-bound; no file export path — anything derived from them is lossy.
8. **Cascade-only features** (workflows, `post_setup_worktree` hook, Code/Chat modes) have no Devin Local equivalent; hooks in `.windsurf/hooks.json` won't convert to `.devin/hooks.v1.json` automatically (different event model).
9. **No `@imports`** in rules; each rule file is standalone. Splitting/merging rules across tools is a plain text concatenation decision.
