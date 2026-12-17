# Cline — Harness Research

*Researched 2026-12-17. Claims cite an official URL; anything not confirmed in official docs is marked **UNVERIFIED**.*

## Overview & doc URLs consulted

Cline is an AI coding agent delivered as VS Code/JetBrains extensions, Desktop app, CLI, TUI, Kanban, and SDK. It unifies configuration under `~/.cline/` (global) and `.cline/` (project), while still reading the older `.clinerules/` layout, `AGENTS.md`, `.agents/skills/`, `.cursorrules`, `.windsurfrules`, and Cline-format Claude skills. Customization systems: **Rules, Skills, Workflows, Hooks, .clineignore** ([CL1][CL3]).

Reference keys:

- [CL1] Config / directory layout: https://docs.cline.bot/getting-started/config (same content as https://docs.cline.bot/cli/configuration)
- [CL2] Rules: https://docs.cline.bot/customization/cline-rules (legacy URL https://docs.cline.bot/features/cline-rules/overview)
- [CL3] Customization Overview & Storage Locations: https://docs.cline.bot/customization/overview
- [CL4] Workflows: https://docs.cline.bot/customization/workflows ; Best practices: https://docs.cline.bot/features/slash-commands/workflows/best-practices
- [CL5] Skills: https://docs.cline.bot/customization/skills
- [CL6] Hooks docs: https://docs.cline.bot/features/hooks/index , https://docs.cline.bot/features/hooks/hook-reference ; stub page https://docs.cline.bot/customization/hooks (points to SDK Plugins)
- [CL7] MCP: https://docs.cline.bot/mcp/mcp-overview ; https://docs.cline.bot/mcp/mcp-transport-mechanisms
- [CL8] Subagents: https://docs.cline.bot/features/subagents
- [CL9] Plugins: https://docs.cline.bot/customization/plugins ; SDK Plugins: https://docs.cline.bot/sdk/plugins
- [CL10] Using commands: https://docs.cline.bot/core-workflows/using-commands
- [CL11] Official Cline agents repo (profile format): https://github.com/cline/agents
- [CL12] CLI reference: https://docs.cline.bot/cli/cli-reference
- [CL13] .clineignore: https://docs.cline.bot/customization/clineignore
- [CL14] SDK agents-squad example (agent/skill preset dirs): https://github.com/cline/cline/blob/main/sdk/examples/plugins/agents-squad/README.md
- [CL15] Cline hooks README in repo (file locations / no-extension rule): https://github.com/cline/cline/blob/main/.clinerules/hooks/README.md and https://github.com/cline/cline/blob/main/sdk/examples/hooks/README.md

---

## 1. Project / global instruction & memory files

| Scope | Path | Format | Notes |
|---|---|---|---|
| Project | `.clinerules/` directory (all `.md` files), or `.cline/rules/` | Markdown (older docs also say `.md` **and `.txt`** [CL2 legacy]) | Both directories are searched when present; combined into one ruleset; numeric prefixes (`01-coding.md`) organize/order files (optional) [CL2] |
| Project (legacy) | single `.clinerules` file at project root | Markdown | Loading order documented as: `.clinerules/` folder → single `.clinerules` file → `AGENTS.md` [CL2 legacy] |
| Project (compat) | `.cursorrules`, `.windsurfrules` | Markdown | Auto-detected [CL2] |
| Project (standard) | `AGENTS.md` at project root | Plain Markdown | Auto-detected; also `.agents/skills/` read [CL1][CL2] |
| Global | `~/Documents/Cline/Rules/` (macOS/Linux), `Documents\Cline\Rules` (Windows); also `~/.cline/rules/`, `~/Cline/Rules`; Windows checks OneDrive dirs | Markdown | [CL1][CL2] |
| Global (standard) | `~/.agents/AGENTS.md` | Markdown | Cross-tool global AGENTS instructions [CL1][CL2] |

- All detected rule sources (`.cursorrules`, `.windsurfrules`, `AGENTS.md`, rules dirs) appear in the Rules panel with individual enable/disable toggles [CL2].
- Workspace + global rules are combined; **workspace rules take precedence** on conflict [CL2].
- No `@import` mechanism, no argument placeholders, and no size limit documented for rules — **UNVERIFIED / not supported**.
- Old "custom instructions" text blob was replaced by rule files; `.clinerules` single-file is the legacy fallback [CL2 legacy].

### Minimal real example (no frontmatter = always active)

```markdown
# Project Guidelines

## Code Style
- Use TypeScript for all new files
- Prefer composition over inheritance
- Use repository pattern for data access
- Follow error handling pattern in /src/utils/errors.ts

## Documentation
- Update relevant docs when modifying features
- Keep README.md in sync with new capabilities

## Testing
- Unit tests required for business logic
- Integration tests required for API endpoints
- E2E tests required for critical user flows
```
(source: [CL2])

`/newrule` slash command interactively creates a rule file in `.clinerules` [CL10].

---

## 2. Scoped / conditional rules

- **Mechanism:** YAML frontmatter on any rule file in `.clinerules/` / `.cline/rules/` [CL2].
- **Only documented field:** `paths` — array of glob strings [CL2].

| Field | Type | Meaning |
|---|---|---|
| `paths` | string[] | Rule activates if **any** pattern matches any file in the current context (open tabs, visible files, paths mentioned in prompt, files edited/pending edits). No frontmatter = always active. `paths: []` = never activates. Invalid YAML = fail open (rule activates with raw content) [CL2] |

Glob syntax: `*` (not `/`), `**` (recursive), `?`, `[abc]`, `{a,b}` [CL2].

### Minimal real example

```markdown
---
paths:
  - "src/components/**"
  - "src/hooks/**"
---

# React Component Guidelines

When creating or modifying React components:
- Use functional components with React hooks
- Extract reusable logic into custom React hooks
- Keep components focused on a single responsibility
```
(source: [CL2])

- Conditional rules coexist with manual toggles: toggling off disables entirely [CL2].
- Activation notification: "Conditional rules applied: workspace:frontend-rules.md" [CL2].
- No other conditional types (agent-decided, manual-only, alwaysApply) documented — only `paths` [CL2].

---

## 3. Skills (Agent Skills)

### Locations

| Scope | Paths | Notes |
|---|---|---|
| Project | `.cline/skills/<name>/SKILL.md` (recommended), `.clinerules/skills/`, `.claude/skills/`, `.agents/skills/` | `.clinerules/skills/` legacy layout still read [CL1][CL5] |
| Global | `~/.cline/skills/<name>/SKILL.md` (Windows `C:\Users\USERNAME\.cline\skills\`), `~/.agents/skills/` | `~/Documents/Cline/` does not list skills [CL1][CL5] |

- **Precedence quirk:** docs state "When a global skill and project skill have the same name, **the global skill takes precedence**" and explain it as keeping general-purpose skills global; this is the opposite of rules/workflows precedence [CL5]. (Treat as documented behavior; verify against target version.)
- Skills are enable/disable toggled in the Skills panel; enabled by default [CL5].

### `SKILL.md` format

| Field | Required | Constraints / meaning |
|---|---|---|
| `name` | yes | Must exactly match the directory name; lowercase-hyphen (kebab-case) recommended [CL5] |
| `description` | yes | Tells Cline when to use the skill; **max 1024 characters** [CL5] |

No other frontmatter fields documented by Cline (Agent Skills `license`, `compatibility`, `metadata`, `allowed-tools` not mentioned — **UNVERIFIED/ignored**).

### Minimal real example

```markdown
---
name: my-skill
description: Brief description of what this skill does and when to use it.
---

# My Skill

Detailed instructions for Cline to follow when this skill is activated.

## Steps
1. First, do this
2. Then do that
3. For advanced usage, see [advanced.md](docs/advanced.md)
```
(source: [CL5])

- Progressive loading: metadata (`name`, `description`) always loaded (~100 tokens/skill); full `SKILL.md` body (<5k tokens recommended) on activation via the `skills` tool; bundled files loaded on demand via `read_files` or executed scripts [CL5].
- Bundled files: `docs/`, `templates/`, `scripts/` subdirectories are recommended; referenced with relative markdown links or paths (e.g. `python scripts/validate.py`) [CL5].
- Invocation: automatic when request matches description, or explicit slash command `/skill-name` [CL5][CL10]. CLI: `cline skill` wraps the open `npx skills` CLI [CL12].
- `/newrule` and other built-in commands (`/newtask`, `/smol`/`/compact`, `/deep-planning`, `/reportbug`) are not skill files [CL10].

---

## 4. Custom slash commands / workflows

| Scope | Path | Notes |
|---|---|---|
| Project | `.clinerules/workflows/*.md`; also `.cline/workflows/*.md` per config layout | Markdown file per workflow [CL3][CL4] |
| Global | `~/Documents/Cline/Workflows/` (Windows `Documents\Cline\Workflows`); also `~/.cline/workflows/` (CLI config page also notes global workflows resolve from `~/.cline/data/workflows/`) | [CL1][CL3][CL4] |

- **Invocation:** type `/` and the workflow's **filename including `.md`** — docs show `/deploy.md`, `/release.md`, `/workflow.md`, `/create-new-workflow.md` [CL3][CL4]. (`feature/slash-commands/workflows` older text once wrote `/demo-workflow.md`; the `.md` suffix is the consistent convention.)
- **Format:** Markdown with a title and numbered steps; filename becomes the command. Natural-language steps or XML tool calls when precise control is needed, e.g. `use_mcp_tool` [CL4]:

```xml
<use_mcp_tool>
  <server_name>github-server</server_name>
  <tool_name>create_release</tool_name>
  <arguments>{"tag": "v1.2.0", "name": "Release v1.2.0", "body": "Changelog content here"}</arguments>
</use_mcp_tool>
```
(source: [CL4])

- **Frontmatter:** none documented for workflows — **not documented / UNVERIFIED**.
- **Argument placeholders:** none documented (no `$ARGUMENTS`, `$1`, etc.) — **not supported/UNVERIFIED**.
- **Precedence:** workspace workflows take precedence over global workflows with the same name [CL4].
- Workflows execute with your permissions; review before running [CL4]. No size limit documented.
- Cline also supports MCP prompts? Not documented for Cline; only `use_mcp_tool` inside workflows and MCP servers are documented [CL7].

---

## 5. Subagents / custom agents / chat modes

### Built-in subagents (CLI & Desktop only)
- Available in Cline CLI and Cline Desktop; **not** used by VS Code/JetBrains extensions [CL8].
- Main agent uses `spawn_agent` tool; each subagent gets its own prompt/context, built-in tools for current mode (Act: read/edit/run; Plan: no file-edit tools and refuses file-changing shell commands), no MCP tools, can spawn its own subagents [CL8].
- Approving `spawn_agent` approves all its tool calls; approval settings don't apply inside subagents [CL8].
- Turn off by disabling `spawn_agent` tool (`/settings` → Tools; Desktop Customize → Tools) [CL8].
- No file-based format for subagents themselves — **not supported**.

### File-based agent profiles (CLI / SDK)
Official Cline agents repo ([CL11]):

| Scope | Location |
|---|---|
| Project | `.cline/agents/<slug>.yml` (config layout lists `.cline/agents/` as project agent definitions) [CL1][CL11] |
| Global | `~/.cline/agents/` (config layout) [CL1][CL11] |

- Each profile is a YAML file `agents/<slug>.yml` where filename is the install keyword (`cline agent install reviewer`) [CL11].
- Format = YAML frontmatter delimited by `---` followed by a Markdown/YAML body that replaces the default coding-agent persona (harness/prompting loop preserved) [CL11].

Frontmatter fields [CL11]:

| Field | Required | Purpose |
|---|---|---|
| `name` | yes | Profile name shown in CLI; must match the file's slug |
| `description` | yes | One-line description shown in `/agents` selector |
| `plugins` | no | Plugin names (bare string) or mappings `{name, install}` enabled while profile is active; other installed plugins disabled except user's always-on ones |
| `tools`, `skills`, `providerId`, `modelId`, `maxIterations` | no | Apply when the profile is spawned as a subagent |

Example from repo:

```yaml
---
name: reviewer
description: Reviews code for correctness and clarity
plugins:
  - branch-protector
  - name: my-tool
    install: https://github.com/someone/repo/blob/main/plugin.ts
---
You are Reviewer, a meticulous code review agent. Focus on correctness,
clarity, and the smallest diff that solves the problem.
```
(source: [CL11])

- Selected in CLI with `/agents` or `--agent <name>` [CL11].
- SDK subagent preset dirs (`agents/` bundled, `~/.cline/data/settings/agents/` global, `<cwd>/.cline/agents/` project) use Markdown frontmatter: `name`, `description`, `providerId`, `modelId`, `cwd`, `maxIterations` [CL14]. The `.md` vs `.yml` extension and `~/.cline/agents` vs `~/.cline/data/settings/agents` differences are **UNVERIFIED** across Cline versions.
- Plan/Act modes are built-in operational modes, not customizable persona files [CL8].

---

## 6. MCP server config

| Scope | Location | Source |
|---|---|---|
| CLI (global) | `~/.cline/data/settings/cline_mcp_settings.json` (override with env `CLINE_MCP_SETTINGS_PATH`) | [CL7][CL12] |
| IDE extensions | JSON opened by **MCP Servers → Configure → Configure MCP Servers** (path not published on current page; historically the extension's globalStorage `settings/cline_mcp_settings.json` — **UNVERIFIED exact OS path**) | [CL7] |
| Project | No project-level MCP file documented — **UNVERIFIED / not documented** | [CL7] |

Schema (top-level `"mcpServers"` object) [CL7]:

| Field | Type | Transport | Meaning |
|---|---|---|---|
| `command` | string | local STDIO | Executable |
| `args` | string[] | local | Arguments |
| `env` | object | local | Environment variables |
| `type` | string | remote | `"streamableHttp"` (recommended) or `"sse"`; **omitting `type` defaults to legacy `sse`** for backward compatibility |
| `url` | string | remote | MCP endpoint |
| `headers` | object | remote | HTTP headers |
| `disabled` | boolean | both | Enable/disable |
| `autoApprove` | string[] | both | Tools auto-approved |

Minimal real example:

```json
{
  "mcpServers": {
    "local-server": {
      "command": "node",
      "args": ["/path/to/server.js"],
      "env": {
        "API_KEY": "your_api_key"
      },
      "disabled": false,
      "autoApprove": []
    }
  }
}
```
Remote:

```json
{
  "mcpServers": {
    "remote-server": {
      "type": "streamableHttp",
      "url": "https://example.com/mcp",
      "headers": {
        "Authorization": "Bearer your-token"
      },
      "disabled": false,
      "autoApprove": []
    }
  }
}
```
(source: [CL7])

- CLI helpers: `cline mcp` wizard; `cline mcp add files --yes -- npx -y @modelcontextprotocol/server-filesystem .`; `cline mcp add docs https://example.com/mcp --transport http --header "Authorization: Bearer TOKEN" --yes`; `cline mcp remove docs` [CL7][CL12].
- MCP tools are invoked in workflows with XML `use_mcp_tool` (server_name / tool_name / arguments) [CL4].
- In subagents, MCP tools are not available [CL8].
- Old docs mention `mcpRules` grouping JSON that can be placed in `.clinerules`/custom instructions for keyword-based server selection — from an older docs cache; not present in current fetched rules page — **UNVERIFIED/deprecated**.

---

## 7. Hooks

File-based hooks (Cline's hook system, v3.36+ blog and docs) [CL3][CL6][CL15]:

| Scope | Location |
|---|---|
| Project | `.cline/hooks/` (new layout), `.clinerules/hooks/` (older documented layout; overview storage table lists `.clinerules/hooks/`) [CL1][CL3][CL15] |
| Global | `~/Documents/Cline/Hooks/` and `~/.cline/hooks/` (env `CLINE_HOOKS_DIR` adds hooks dir) [CL1][CL3] |

- **File naming:** hook file is named exactly after the event — `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, etc. — **no file extension**; must start with a shebang; must be executable on Unix (`chmod +x`); Windows **not currently supported** (per repo README) [CL15].
- **Event names (`hookName`):** `TaskStart`, `TaskResume`, `TaskCancel`, `TaskComplete`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PreCompact`, `Notification` (proto lists all; hook README marks `PreCompact` "coming soon"; hook-reference covers PreToolUse/PostToolUse/UserPromptSubmit/Task*/system events) [CL6][CL15].
- **Project-specific hooks override global hooks with the same name** [CL6].
- **JSON protocol:** stdin JSON, stdout JSON [CL6]:

Base input:
```json
{
  "clineVersion": "string",
  "hookName": "PreToolUse",
  "timestamp": "string",
  "taskId": "string",
  "workspaceRoots": ["string"],
  "userId": "string",
  "preToolUse": { "toolName": "string", "parameters": {} }
}
```
Hook-specific payload keys: `preToolUse{toolName, parameters}`, `postToolUse{toolName, parameters, result, success, executionTimeMs}`, `userPromptSubmit{prompt, attachments}`, `taskStart{taskMetadata{taskId,ulid,initialTask}}`, `taskResume{taskMetadata, previousState{...}}`, `taskCancel{taskMetadata{...}}`, `taskComplete{taskMetadata}`, `preCompact{contextSize, messagesToCompact, compactionStrategy}`, `notification{...}` [CL6][CL15].

Output JSON:
```json
{ "cancel": false, "contextModification": "WORKSPACE_RULES: Use TypeScript", "errorMessage": "Error details if blocking" }
```
| Field | Type | Effect |
|---|---|---|
| `cancel` | boolean | Cancels/blocks the pending tool call (PreToolUse) |
| `contextModification` | string | Injects context into next turn (docs hook-reference/blog; SDK examples call a similar field `context` — **UNVERIFIED naming drift**) |
| `errorMessage` | string | Error shown to agent when blocking |
| `review` | boolean | Pause and prompt user for review (PreToolUse, per SDK hooks README) |
| `overrideInput` | object | Replace tool input before execution (PreToolUse, per SDK hooks README) |

- Example hook (docs sample) blocks writes of `.js` files in TS projects: reads `.preToolUse.toolName` / `.preToolUse.parameters.path` and prints `{"cancel": true, "errorMessage": "..."}` [CL6].
- **Plugin/SDK hooks** (distinct from file hooks): JavaScript functions in a plugin's `hooks` object — `beforeRun`, `afterRun`, `beforeModel`, `afterModel`, `beforeTool`, `afterTool`, `onEvent` — running in worker threads; 3s per-hook timeout; `hookErrorMode` `"ignore"` (default) or `"throw"` [CL6][CL9].
- No documented size limits; hook timeout 120s for blocking tool-call commands in SDK hook-file runner (`toolCallTimeoutMs ?? 120000`) [CL6 snippet].

---

## 8. Permissions / settings

- **Config files:** `~/.cline/data/settings/providers.json` (API keys/providers), `global-settings.json` (global settings), `cline_mcp_settings.json` (MCP); project `.cline/` holds rules, workflows, skills, hooks, agents, plugins [CL1].
- **Env vars:** `CLINE_DIR` (replaces `~/.cline/`), `CLINE_DATA_DIR`, `CLINE_HUB_PORT`, `CLINE_HUB_ADDRESS`, `CLINE_SESSION_BACKEND_MODE`, `CLINE_SANDBOX`, `CLINE_SANDBOX_DATA_DIR`, `CLINE_HOOKS_DIR`, `CLINE_LOG_PATH`, `CLINE_MCP_SETTINGS_PATH` [CL1][CL7].
- **.clineignore:** project `.clineignore` (gitignore-style) controls files Cline can access; docs mark it **"deprecate soon"** / ".clineignore (deprecated)" [CL1][CL3][CL13].
- **Auto-approve / YOLO mode:** UI/CLI (`--auto-approve true` in CLI examples) — not stored in repo rule files [CL4][CL12].
- **Plugin/session policies (SDK):** `toolPolicies` and `plugins` policy maps in SDK config (`"*": {enabled:false}`, named overrides) [CL9].
- **Enterprise:** org rules/workflows are written to `.cline/enterprise/` (CLI) or `.cline/remote-config/` (VS Code/JetBrains); gitignore `**/.cline/enterprise/`, `**/.cline/remote-config/` [CL1].
- No file-based permission frontmatter documented inside rules/skills — permissions are settings/tool-policy level — **Not supported in artifacts**.

---

## 9. Plugins / extension bundles

- **Scope:** SDK, CLI, and Kanban only; **not** VS Code/JetBrains extensions [CL9].
- **Install:** `cline plugin install <https file URL | git repo[@ref] | npm:pkg | local path>`; `--force`, `--json`, `--cwd <path>`; check with `cline config` [CL9].

```text
~/.cline/plugins/            # global plugins
  _installed/{npm,git,remote,local}/
.cline/plugins/              # project plugins
```
[CL9]

- **Manifest:** `package.json` with `cline.plugins` array whose items are `{ "paths": ["./index.ts"], "capabilities": ["tools", "hooks"] }` or a plain string path; each path points to a `.ts`/`.js` module exporting `AgentPlugin` (default or named). Without it, installer auto-discovers entry points [CL9].
- **Plugin module:** `AgentPlugin` object with `name`, `manifest{capabilities}`, `setup(api, ctx)` (register tools/commands/providers via `api.registerTool()`), `hooks{beforeRun, afterRun, beforeModel, afterModel, beforeTool, afterTool, onEvent}` [CL6][CL9].
- Host provides `@cline/sdk`, `@cline/core`, `@cline/agents`, `@cline/llms`, `@cline/shared`; declare as optional peer deps [CL9].
- Plugins run in per-session worker threads; `beforeTool` can return `{skip:true, reason}` to block or `{policy:{autoApprove:false}}`; hooks timeout 3s; five consecutive failures → plugin degraded/failed [CL6][CL9].
- File-based plugin example from docs [CL9]:

```typescript
import { type AgentPlugin } from "@cline/sdk"

const myPlugin: AgentPlugin = {
  name: "my-plugin",
  manifest: {
    capabilities: ["tools", "hooks"],
  },
  setup(api, ctx) {
    // Register tools, commands, providers via api.registerTool(), etc.
  },
  hooks: {
    beforeTool(context) {
      // Observe or audit tool calls before they execute
    },
    afterRun(context) {
      // Log metrics, cleanup, notify after a run completes
    },
  },
}
```
[CL9]

- Cline "extensions" in the IDE marketplace sense are separate from agent plugins.

---

## Tool names / model names referenced inside artifacts

- **MCP tool invocation (workflows):** `<use_mcp_tool><server_name>…</server_name><tool_name>…</tool_name><arguments>{...}</arguments></use_mcp_tool>` [CL4].
- **Hook `toolName` / `parameters`:** docs examples use `write_to_file` (parameters `path`, `content`), tool names list includes `read_file`/`read_files`; proto references `ask_followup_question` etc. Conceptual mapping: `write_to_file` ≈ Write/Edit, `read_files` ≈ Read/Glob, shell execution tools exist in Cline's tool reference [CL6][CL15].
- **Subagent tool:** `spawn_agent` [CL8]; **skills tool:** `skills` (loads SKILL.md) [CL5].
- **Agent profile fields:** `providerId` (e.g. `cline`), `modelId` (e.g. `anthropic/claude-sonnet-4.6`), `maxIterations` (integer), `tools`, `skills`, `plugins` [CL11][CL14].
- **Built-in commands vs custom:** `/newtask`, `/smol` (`/compact`), `/newrule`, `/deep-planning`, `/reportbug`; custom workflows `/name.md`; skills `/skill-name` [CL10].

---

## Conversion notes (what is lossy)

**From Cline → other harnesses**
- Conditional rules use only `paths:` → map to Kiro `inclusion: fileMatch` + `fileMatchPattern` (supports array), Windsurf/Devin `trigger: glob` + `globs` (single pattern per file), Roo rules (no native conditional frontmatter → split per mode or inline), Aider (no scoping → concatenate into read-only files), Zed (no scoping → inline into instructions or convert to skills).
- `.clinerules` loading hierarchy (project dir, global `~/Documents/Cline/Rules`, legacy single file, `.cursorrules`/`.windsurfrules` auto-detection) has no universal equivalent; `.cursorrules`/`.windsurfrules`/`AGENTS.md` are compat inputs only.
- Workflows with `/name.md` slash syntax and XML `use_mcp_tool` blocks are Cline-specific; placeholders don't exist, so Roo commands (`argument-hint`, `mode`), Claude-style `$ARGUMENTS`, Kiro prompts (`${1}`/`$ARGUMENTS`) require manual templating.
- Skills are Agent Skills compatible, but **global skill wins** over project in Cline docs (opposite of Kiro/Roo/Zed). Cline ignores non-standard fields and Agent Skills optional fields; extra Devin fields (`allowed-tools` list, `permissions`, `triggers`, `model`, `subagent`) are dropped.
- Hooks: file-named executables with JSON stdin/stdout (`cancel`, `contextModification`, `errorMessage`) and task-level events (TaskStart/TaskResume/TaskCancel/TaskComplete, PreCompact, Notification); map to Claude/Devin/Kiro hooks only with re-authoring. Windows hooks unsupported. Tool names in `parameters`/`toolName` differ from other harnesses.
- Agent profiles (persona + plugin enable list) vs Roo custom modes (roleDefinition + groups + fileRegex) vs Kiro custom agents (tools/permissions/resources) — only the prompt body/name/description map cleanly; `plugins`, `tools`, `skills`, `providerId`, `modelId`, `maxIterations` are Cline-specific.
- Plugins are TypeScript `AgentPlugin` modules, not declarative bundles; cannot be converted to Devin plugin.json or Kiro power manifests without rewriting code.
- `.clinerules` folder also historically accepted `.txt`; many other tools only read `.md`.

**Into Cline from other harnesses**
- Cline auto-detects `.cursorrules`, `.windsurfrules`, `AGENTS.md`, `.claude/skills/`, `.agents/skills/`; Kiro/Roo/Windsurf-native rule dirs must be copied into `.clinerules/` or `.cline/rules/` (conditional rules translated to `paths:`).
- Roo custom modes → Cline agent profiles (`.cline/agents/`) or rules; tool-group `fileRegex` restrictions are lost (Cline profiles only restrict `tools` for subagents).
- Kiro steering / prompts / specs / hooks → rules, workflows, and hooks; Kiro `$ARGUMENTS`/`${N}` substitutions must be rewritten since Cline documents no workflow arguments.
- Kiro hooks/Devin hooks/Claude hooks require translation into Cline's executable-per-event file naming and JSON output contract.
- Devin/Windsurf workflows map cleanly to Cline workflow markdown (manual slash invocation), but lose any frontmatter and are invoked with `.md` suffix.
