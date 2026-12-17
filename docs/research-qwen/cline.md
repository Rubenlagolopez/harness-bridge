# Cline — customization artifacts research

> Researched 2026-12-17 by the qwen subagent. All claims cite official docs (docs.cline.bot) unless marked UNVERIFIED.

## ⚠️ Critical context: Cline is joining Replit

- Official announcement page: https://docs.cline.bot/joining-replit — "Cline is joining Replit."
- Timeline (same page): **Dec 16, 2026** new sign-ups close, credits/ClinePass purchases stop, Cloud tasks deprecated; **Jan 15, 2027** credits/ClinePass end, connectors stop; **by Feb 12, 2027** account data deleted.
- Cline itself stays **open source (Apache 2.0)**; VS Code extension, JetBrains plugin, CLI, and desktop app keep working with any model provider (BYOK, OpenRouter, local models). "Changing provider doesn't change your task history, rules, or MCP servers."
- Implication for harness-bridge: the artifact formats below are stable/open; the hosted service is winding down.

### Doc URLs consulted
- https://docs.cline.bot/getting-started/config (configuration directory layout, env vars)
- https://docs.cline.bot/customization/cline-rules (rules, locations, precedence, cross-tool detection)
- https://docs.cline.bot/features/cline-rules/conditional-rules (`paths` frontmatter)
- https://docs.cline.bot/features/cline-rules/overview (loading order, supported rule files)
- https://docs.cline.bot/customization/skills (SKILL.md, locations, precedence)
- https://docs.cline.bot/mcp/mcp-overview (MCP config file + schema)
- https://docs.cline.bot/cli/cli-reference (`cline config <target>`: workflows, rules, skills, agents, plugins, hooks, mcp, tools)
- https://docs.cline.bot/resources/deprecations.md (.clineignore deprecation)
- https://docs.cline.bot/joining-replit
- https://docs.cline.bot/sdk/guides/writing-plugins (SDK plugin lifecycle hooks)
- Older cached hook-reference content (PreToolUse/TaskStart events, 30s timeout, discovery order) via search index of https://docs.cline.bot/features/hooks/hook-reference (page is now a stub redirecting to SDK Plugins)

---

## 1. Instruction / memory files (rules)

### Locations
| Scope | Location | Notes |
|---|---|---|
| Workspace (preferred) | `.clinerules/` **or** `.cline/rules/` at repo root | Both searched when present; VS Code Rules panel creates new rules in `.clinerules/` |
| Workspace (legacy single file) | `.clinerules` (single file) | Still supported |
| Global | `~/Documents/Cline/Rules` (default; macOS/Linux/Windows) | Also searches `~/.cline/rules` and `~/Cline/Rules`; Windows checks OneDrive `Documents\Cline\Rules` variants (`OneDrive`, `OneDriveConsumer`, `OneDriveCommercial`) |
| Cross-tool global | `~/.agents/AGENTS.md` | Read as global AGENTS instructions |
| Project standard | `AGENTS.md` at project root | [agents.md](https://agents.md/) format, "searched recursively" per rules-overview page |

(https://docs.cline.bot/customization/cline-rules, https://docs.cline.bot/getting-started/config)

### Auto-detected foreign rule files
| Rule type | Location |
|---|---|
| Cursor | `.cursorrules` (auto-detected); `.cursor/rules/` folder with `.mdc` files |
| Windsurf | `.windsurfrules` (auto-detected); `.windsurf/rules` folder |
| AGENTS.md | `AGENTS.md`, `~/.agents/AGENTS.md` |

All detected types appear in the Rules panel and can be toggled individually. (https://docs.cline.bot/customization/cline-rules, https://docs.cline.bot/features/cline-rules/overview)

### Format
- Plain Markdown (`.md`). **No frontmatter required.** Numeric filename prefixes (`01-coding.md`, `02-…`) optionally control ordering; all files in the folder are combined into one ruleset. (https://docs.cline.bot/customization/cline-rules)
- Loading order (rules-overview): 1) `.clinerules/` folder (all `.md` inside), 2) single `.clinerules` file, 3) `AGENTS.md`. (https://docs.cline.bot/features/cline-rules/overview)
- Precedence: workspace rules **override** global rules on conflict; both are combined otherwise. (https://docs.cline.bot/customization/cline-rules)
- No `@import` mechanism documented → Not supported.

### Minimal real example (official)
```markdown
# Project Guidelines

## Code Style
- Use TypeScript for all new files
- Prefer composition over inheritance
- Follow error handling pattern in /src/utils/errors.ts
```
(https://docs.cline.bot/customization/cline-rules)

### Memories
- No auto-memory artifact. Cline's persistent context mechanism is the "Memory Bank" pattern (structured markdown docs the agent maintains — https://docs.cline.bot/best-practices/memory-bank, not a config artifact). Checkpoints store task state, not instructions.

## 2. Scoped / conditional rules

- YAML frontmatter with a single supported conditional: **`paths`** — array of glob patterns. (https://docs.cline.bot/features/cline-rules/conditional-rules)

Official example:
```yaml
---
paths:
  - "src/components/**"
  - "src/hooks/**"
---

# React Component Guidelines
...
```

Semantics (same page):
- No frontmatter → always active.
- `paths: []` → never activates (used to temporarily disable).
- Invalid YAML → fails open (rule activates, raw content visible).
- Activates if **any** pattern matches **any** file in "current context": paths mentioned in the user message, open tabs, visible editor panes, files edited during the task, pending edit operations.
- Glob syntax: `*` (not `/`), `**` (recursive), `?`, `[abc]`, `{a,b}`.
- Activation notification: "Conditional rules applied: workspace:frontend-rules.md".
- Works together with the Rules-panel toggle (toggled-off conditional rules never activate).

Mapping note: Cline has **no** always_on/model_decision/manual trigger enum — only `paths` (glob) vs no-frontmatter (always). "Agent-requested" ≈ nothing (skills fill that role); "manual" ≈ nothing.

## 3. Skills

- Format: directory with `SKILL.md` (YAML frontmatter + Markdown body) — matches the Agent Skills standard subset. (https://docs.cline.bot/customization/skills)
- Frontmatter fields (official):
  | Field | Required | Constraints |
  |---|---|---|
  | `name` | Yes | Must **exactly match the directory name**; kebab-case recommended |
  | `description` | Yes | Max **1024 characters**; tells Cline when to use the skill |
  - No `license`/`compatibility`/`metadata`/`allowed-tools` documented for Cline → not supported/documented.
- Locations:
  | Scope | Location |
  |---|---|
  | Project | `.cline/skills/` (recommended), `.clinerules/skills/`, `.claude/skills/`, and `.agents/skills/` (per config page) |
  | Global | `~/.cline/skills/` (macOS/Linux; `C:\Users\USERNAME\.cline\skills\` Windows), and `~/.agents/skills/` (per config page) |
- ⚠️ **Precedence is inverted vs most tools**: "When a global skill and project skill have the same name, the **global skill takes precedence**." (https://docs.cline.bot/customization/skills)
- Loading: metadata (name+description, ~100 tokens/skill) always; full SKILL.md (<5k tokens recommended) on activation via the `skills` tool; bundled resources as needed.
- Invocation: automatic on description match, or slash command `/skill-name` (e.g. `/aws-deploy`).
- Bundled-file conventions in Cline docs: `docs/`, `templates/`, `scripts/` subdirs (note: Agent Skills standard suggests `references/` + `assets/`; Cline docs use `docs/` and `templates/` — both work since any files are allowed, but naming differs).
- Toggling: every skill has an enable/disable toggle; enabled by default when discovered.

Official minimal example:
```markdown
---
name: my-skill
description: Brief description of what this skill does and when to use it.
---

# My Skill
...
```

## 4. Workflows (custom slash commands)

- Purpose: "Step-by-step task automation… Invoked with `/workflow.md`" — explicit on-demand task scripts. Older customization-overview text: "Type `/release.md` and Cline executes your release sequence: bump version, run tests, update changelog, commit, tag, push." (cached docs.cline.bot/customization/overview; the current docs index has **no dedicated workflows page** → detailed schema UNVERIFIED).
- Locations (verified from config page https://docs.cline.bot/getting-started/config):
  | Scope | Location |
  |---|---|
  | Project | `.cline/workflows/` and legacy `.clinerules/workflows/` |
  | Global | `~/.cline/workflows/` and compat `~/Documents/Cline/Workflows/` |
- `cline config workflows` prints the configured workflows (CLI reference: targets `workflows`, `rules`, `skills`, `agents`, `plugins`, `hooks`, `mcp`, `tools`).
- Format: Markdown step lists (per overview example). No documented frontmatter, argument placeholders, or size limits → UNVERIFIED.
- Built-in slash commands exist separately (`/newrule`, `/newtask`, etc. — https://docs.cline.bot/core-workflows/using-commands).

## 5. Subagents / custom agents

- Agent-definition directories exist: `.cline/agents/` (project) and `~/.cline/agents/` (global) — "Project agent definitions" / "Global agent definitions" (https://docs.cline.bot/getting-started/config). `cline config agents` prints them.
- **File format/schema for agent definitions: not documented on the pages consulted** → UNVERIFIED. (SDK docs describe programmatic agents/teams, not file-based ones.)
- Built-in "Subagents" feature: parallel research agents that explore the codebase (https://docs.cline.bot/features/subagents) — not a file artifact.
- Agent Teams (CLI): coordinate multiple agents (https://docs.cline.bot/cli/agent-teams) — runtime feature.

## 6. MCP server config

- **CLI/global file**: `~/.cline/data/settings/cline_mcp_settings.json`; override path with `CLINE_MCP_SETTINGS_PATH` env var. (https://docs.cline.bot/mcp/mcp-overview, https://docs.cline.bot/getting-started/config)
- **IDE extension**: MCP settings JSON opened from the Cline panel → MCP Servers → Configure tab → "Configure MCP Servers". Exact on-disk path not stated in current docs → UNVERIFIED.
- **No project-scoped MCP file documented** (no `.cline/mcp.json` equivalent) → project MCP appears unsupported; flag for conversion (project servers must be merged into the global file or handled per-machine).
- Schema (https://docs.cline.bot/mcp/mcp-overview):
```json
{
  "mcpServers": {
    "local-server": {
      "command": "node",
      "args": ["/path/to/server.js"],
      "env": { "API_KEY": "your_api_key" },
      "disabled": false,
      "autoApprove": []
    },
    "remote-server": {
      "type": "streamableHttp",
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer your-token" },
      "disabled": false,
      "autoApprove": []
    }
  }
}
```
  - `type`: `"streamableHttp"` (recommended) or `"sse"` (legacy); **omitting `type` defaults to legacy `sse`** for backward compat.
  - Local: `command` + `args` + `env`; remote: `url` (+ `headers`).
  - `autoApprove`: array of tool names to skip approval (limit to safe tools).
- Management: `cline mcp` wizard; `cline mcp add files --yes -- npx -y @modelcontextprotocol/server-filesystem .`; `cline mcp add docs <url> --transport http --header "Authorization: Bearer TOKEN"`. (https://docs.cline.bot/cli/cli-reference)
- MCP tools load alongside built-ins in one task. (https://docs.cline.bot/tools-reference/all-cline-tools)

## 7. Hooks

Two distinct hook systems:

### a) Shell hooks (VS Code extension / classic Cline)
- Locations: `.clinerules/hooks/` (workspace) or `~/Documents/Cline/Hooks/` (global); also `~/.cline/hooks/` per config layout; extra dir via `CLINE_HOOKS_DIR` env var. (https://docs.cline.bot/getting-started/config; install snippet on https://docs.cline.bot/customization/clineignore)
- **File naming: exactly the event name, NO file extension**; file must have a shebang and the executable bit. Example: `.clinerules/hooks/PreToolUse` (a `.sh` script saved without extension). (https://docs.cline.bot/customization/clineignore#install-in-the-vs-code-extension)
- Requires **"Enable Hooks"** in Cline's feature settings. (same)
- Discovery order (older hook-reference docs, cached): 1) project `.clinerules/hooks/`, … global dirs; **project hooks override global hooks with the same name**. Hooks have a **30-second timeout** and run with VS Code's permissions. (cached https://docs.cline.bot/features/hooks/hook-reference)
- Events confirmed in docs: `PreToolUse` (before any tool; can block/validate), `TaskStart` (once at the beginning of a new task; can inject initial context). Full event list: the current hook-reference page is a stub ("See details under SDK Plugins page") → remaining events UNVERIFIED.
- Input: hooks receive event data (input fields per event documented on the old reference page; e.g. PreToolUse input fields — UNVERIFIED details now).

### b) SDK plugin lifecycle hooks (current architecture)
- Plugins are TypeScript/JavaScript files (`.js`, `.ts`) in `.cline/plugins/` (project) / `~/.cline/plugins/` (global; `_installed/` managed by `cline plugin install`). (https://docs.cline.bot/getting-started/config)
- Plugin lifecycle hooks include `beforeRun`, `beforeModel`, `beforeTool` (e.g. gitignore-guard returns `{ skip: true }` from `beforeTool` to block reads/edits). (https://docs.cline.bot/sdk/guides/writing-plugins, https://docs.cline.bot/sdk/plugin-examples)
- CLI `--json` output emits `hook_event` lines (`hookEventName`, `agentId`, `taskId`). (https://docs.cline.bot/cli/cli-reference)
- `https://docs.cline.bot/customization/hooks` is a stub pointing to SDK Plugins.

## 8. Permissions / settings

- Global settings: `~/.cline/data/settings/global-settings.json`; provider/API keys: `providers.json` (same dir). (https://docs.cline.bot/getting-started/config)
- Auto-approve / YOLO mode is a settings feature (https://docs.cline.bot/features/auto-approve) — not a per-artifact permission file.
- `.clineignore`: **deprecated soon**; replacement is the "Block Ignored File Access" plugin (`cline plugin install https://github.com/cline/cline/blob/main/sdk/examples/plugins/gitignore-read-files-guard.ts`). (https://docs.cline.bot/resources/deprecations.md)
- Env vars: `CLINE_DIR`, `CLINE_DATA_DIR`, `CLINE_HOOKS_DIR`, `CLINE_MCP_SETTINGS_PATH`, `CLINE_LOG_PATH`, etc. (https://docs.cline.bot/getting-started/config)

## 9. Plugins / extensions bundles

- Cline plugins (SDK): installable TS/JS packages adding tools, hooks, capabilities; installed via `cline plugin install <url|npm|git|local>`; global store `~/.cline/plugins/` with `_installed/`. Docs: https://docs.cline.bot/customization/plugins, https://docs.cline.bot/sdk/plugins, https://docs.cline.bot/sdk/plugin-install.
- Cron specs: `.cline/cron/` (project), `~/.cline/cron/` (global) for scheduled agents (`cline schedule`). (https://docs.cline.bot/getting-started/config, https://docs.cline.bot/cli/scheduling)

## Tool / model names referenced inside artifacts

- Cline built-in tool names appearing in docs: `read_files`, `editor`, `apply_patch`, `run_commands` (SDK toolPolicies example), `read_file` (skills doc), `skills` (skill activation tool), `new_task`, `attempt_completion`, `ask_followup_question`, `browser_action`, `list_files`, `search_files`, `list_code_definition_names` (full list: https://docs.cline.bot/tools-reference/all-cline-tools — page not fetched in depth).
- Hook events reference "Cline Tools Reference Guide" tools; `PreToolUse` intercepts "any tool".
- MCP tools: discovered from servers, named alongside built-ins; no `mcp__server__tool` prefix convention documented for Cline (UNVERIFIED).
- Model IDs seen in CLI examples: `claude-opus-5-5`, `anthropic/claude-sonnet-5.5`, `openrouter/free` (https://docs.cline.bot/cli/samples/*). Artifacts (rules/skills) don't pin models.

## Conversion notes (what's lossy)

1. **Rules dialects**: Cline combines all `.md` in `.clinerules/` (or `.cline/rules/`) into one ruleset with alphabetical/numeric-prefix ordering — no per-rule triggers except `paths`. Converting glob-triggered rules from other tools → `paths` frontmatter is clean; converting Cline `paths` rules → Windsurf `glob`/Kiro `fileMatch` is clean; converting to AGENTS.md loses scoping (always-on).
2. **Single `.clinerules` file vs folder**: when exporting, prefer the folder; the single file has no frontmatter support documented for conditionals.
3. **Skills precedence inversion**: global-over-project is opposite to Roo/Kiro/Windsurf/Cursor conventions — when syncing skills across tools, name collisions resolve differently per tool; warn users.
4. **Skill dir conventions**: Cline docs use `docs/`+`templates/`+`scripts/`; the Agent Skills standard uses `references/`+`assets/`+`scripts/`. Both load, but cross-tool portability should normalize to the standard dirs.
5. **Hooks are executable files named after events** (no extension, shebang, +x) — converting from JSON-style hook configs (Devin/Claude/Kiro) requires generating shell scripts and choosing event names; only `PreToolUse`/`TaskStart` confirmed. The SDK-plugin hook model (TS code) is not file-portable at all.
6. **MCP**: global-only config file; `autoApprove` (vs Roo's `alwaysAllow`, Devin's permissions allow/deny/ask); `type: streamableHttp|sse` (vs Devin's `transport: http|sse`, default differs — Cline defaults to SSE when omitted!). Project-level MCP servers have no home → lossy for team-shared setups.
7. **Workflows**: no current official schema page; invocation `/name` (older docs show `/release.md`). Treat as best-effort; verify against installed CLI behavior.
8. **Agent definitions** (`.cline/agents/`): format UNVERIFIED — do not auto-generate without confirming against the CLI (`cline config agents`).
9. **`.clineignore`** is deprecated — don't emit it for new conversions; suggest the guard plugin instead.
10. **Replit transition**: hosted Cline services end Jan 2027; artifact formats remain (open source), but future doc stability is uncertain — pin research to the GitHub repo (github.com/cline/cline) for ground truth.
