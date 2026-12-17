# Cline — Final Reference

*Merged and verified 2026-12-17 from `docs/research/cline.md` (DeepSeek) and `docs/research-qwen/cline.md` (Qwen), cross-checked against live `docs.cline.bot` and the official `cline/cline` repo. Unresolved items marked **UNVERIFIED**.*

## Overview & URLs

Cline is an AI coding agent delivered as VS Code/JetBrains extensions, Desktop app, CLI, TUI, Kanban, and SDK. Configuration is unified under `~/.cline/` (global) and `.cline/` (project), while still reading legacy `.clinerules/`, `AGENTS.md`, `.agents/skills/`, `.cursorrules`, `.windsurfrules`, and Cline-compatible `.claude/skills/`. Customization systems: **Rules, Skills, Workflows (legacy docs), Hooks, Plugins (SDK/CLI/Kanban), .clineignore (deprecating), MCP, cron specs**.

**Service lifecycle (must know):** Cline is joining Replit [C0]. Dec 16, 2026: new signups closed, credits/ClinePass purchases stopped, Cloud tasks deprecated. Jan 15, 2027: credits/ClinePass end, connectors stop, sign-in/dashboard stop. By Feb 12, 2027 account data deleted. Cline itself remains open source (Apache 2.0) and local VS Code/JetBrains/CLI/Desktop apps keep working with BYOK/OpenRouter/local providers; changing provider does not change task history, rules, or MCP servers.

Citations:

- [C0] Joining Replit: https://docs.cline.bot/joining-replit
- [CL1] Config / directory layout: https://docs.cline.bot/getting-started/config
- [CL2] Rules: https://docs.cline.bot/customization/cline-rules (legacy URL https://docs.cline.bot/features/cline-rules/overview)
- [CL3] Customization overview/storage: https://docs.cline.bot/customization/overview (currently redirects to config in fetch)
- [CL4] Workflows: legacy https://docs.cline.bot/customization/workflows / https://docs.cline.bot/features/slash-commands/workflows (now redirect/404; no dedicated live page as of 2026-12-17)
- [CL5] Skills: https://docs.cline.bot/customization/skills
- [CL6] Hooks: stub https://docs.cline.bot/customization/hooks ; classic repo README https://raw.githubusercontent.com/cline/cline/main/.clinerules/hooks/README.md ; SDK examples https://raw.githubusercontent.com/cline/cline/main/sdk/examples/hooks/README.md ; SDK plugins https://docs.cline.bot/sdk/plugins
- [CL7] MCP: https://docs.cline.bot/mcp/mcp-overview ; https://docs.cline.bot/mcp/mcp-transport-mechanisms
- [CL8] Subagents: https://docs.cline.bot/features/subagents
- [CL9] Plugins: https://docs.cline.bot/customization/plugins ; https://docs.cline.bot/sdk/plugins ; https://docs.cline.bot/sdk/guides/writing-plugins
- [CL10] Using commands: https://docs.cline.bot/core-workflows/using-commands
- [CL11] Agent profile repo: https://github.com/cline/agents (returns 404 as of 2026-12-17)
- [CL12] CLI reference: https://docs.cline.bot/cli/cli-reference
- [CL13] .clineignore: https://docs.cline.bot/customization/clineignore ; deprecations https://docs.cline.bot/resources/deprecations

---

## 1. Project / global instruction & memory files (Rules)

### Locations & format [CL2][CL1]

| Scope | Path | Format | Notes |
|---|---|---|---|
| Project | `.clinerules/` directory (all `.md` files) **or** `.cline/rules/` | Markdown (`.md`; `.txt` only in older docs — **UNVERIFIED current**) | Both directories are searched when present and combined into one ruleset; no need to copy into both. Numeric prefixes (`01-coding.md`) organize/order files (optional). VS Code Rules panel still creates new rules in `.clinerules/`. Legacy `.clinerules/skills/`, `.clinerules/workflows/`, `.clinerules/hooks/` layouts remain read [CL1] |
| Project (legacy single file) | `.clinerules` at workspace root | Markdown | Still supported; legacy docs loading order: `.clinerules/` folder → single `.clinerules` file → `AGENTS.md` (UNVERIFIED current order) |
| Project (compat) | `.cursorrules`, `.windsurfrules` | Markdown | Auto-detected and toggleable in Rules panel. **No `.cursor/rules/` or `.windsurf/rules/` folder auto-detection is documented on current live docs** (UNVERIFIED/outdated) |
| Project (standard) | `AGENTS.md` at project root | Plain Markdown | Auto-detected; current docs say root (recursive discovery claim UNVERIFIED/outdated) |
| Global | `~/Documents/Cline/Rules/` (macOS/Linux), `Documents\Cline\Rules` (Windows); also `~/.cline/rules/`, `~/Cline/Rules`; Windows checks OneDrive variants (`OneDrive`, `OneDriveConsumer`, `OneDriveCommercial`) | Markdown | All searched |
| Global (standard) | `~/.agents/AGENTS.md` | Markdown | Cross-tool global AGENTS instructions |

- All detected rule sources appear in Rules panel with individual enable/disable toggles [CL2].
- Workspace + global rules are combined; **workspace rules take precedence on conflict** [CL2].
- No `@import` mechanism, no argument placeholders, no documented size limit — **UNVERIFIED/not supported**.
- `/newrule` slash command interactively creates a rule file in `.clinerules` [CL10].
- **Memories:** no auto-memory artifact. Memory Bank (https://docs.cline.bot/best-practices/memory-bank) is a best-practice pattern of structured markdown docs the agent maintains, not a configuration artifact.

### Example (no frontmatter = always active) [CL2]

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

---

## 2. Scoped / conditional rules

- **Mechanism:** YAML frontmatter on any rule file in `.clinerules/` / `.cline/rules/` [CL2].
- **Only documented field:** `paths` — array of glob strings.

| Field | Type | Meaning |
|---|---|---|
| `paths` | string[] | Rule activates if **any** pattern matches any file in current context (prompt-mentioned paths, open tabs, visible files, files created/modified/deleted during task, pending edits). No frontmatter = always active. `paths: []` = never activates. Invalid YAML = fail open (rule activates with raw content visible). Works with Rules panel toggle (off = never activates) |

- Glob syntax: `*` (not `/`), `**` (recursive), `?`, `[abc]`, `{a,b}` [CL2].
- Activation toast: "Conditional rules applied: workspace:frontend-rules.md".
- No other conditional types (agent-decided, manual-only, alwaysApply) documented — only `paths`.

### Example [CL2]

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

---

## 3. Skills (Agent Skills)

### Locations [CL1][CL5]

| Scope | Paths | Notes |
|---|---|---|
| Project | `.cline/skills/<name>/SKILL.md` (recommended), `.clinerules/skills/`, `.claude/skills/`, `.agents/skills/` | `.clinerules/skills/` legacy layout still read; `.agents/skills/` read per config layout (skills page lists `.cline`, `.clinerules`, `.claude`) |
| Global | `~/.cline/skills/<name>/SKILL.md` (Windows `C:\Users\USERNAME\.cline\skills\`), `~/.agents/skills/` | `~/Documents/Cline/` does not list skills |

- **Precedence quirk:** "When a global skill and project skill have the same name, **the global skill takes precedence**" [CL5] (opposite of rules/workflows). Treat as documented behavior.
- Skills have enable/disable toggle in Skills panel; enabled by default when discovered.

### `SKILL.md` format [CL5]

| Field | Required | Constraints / meaning |
|---|---|---|
| `name` | yes | Must exactly match directory name; lowercase-hyphen (kebab-case) recommended |
| `description` | yes | Tells Cline when to use the skill; **max 1024 characters** |

No other frontmatter fields documented by Cline (Agent Skills `license`, `compatibility`, `metadata`, `allowed-tools` not mentioned → **UNVERIFIED/ignored**).

### Example [CL5]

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
3. For advanced usage, see [docs/advanced.md](docs/advanced.md)
```

- Progressive loading: metadata (`name`, `description`) ~100 tokens/skill always; full `SKILL.md` body (<5k tokens recommended; keep <500 lines) loaded via `skills` tool on activation; bundled files loaded on demand via `read_file`/`read_files` or executed scripts [CL5].
- Recommended bundled dirs in Cline docs: `docs/`, `templates/`, `scripts/` (Agent Skills spec recommends `scripts/`, `references/`, `assets/`; all extra files allowed).
- Invocation: automatic when request matches description, or slash command `/skill-name` [CL5][CL10]. CLI: `cline skill` wraps `npx skills` (`add`/`list`/`remove`) [CL12].
- Built-in commands (`/newtask`, `/smol`/`/compact`, `/newrule`, `/deep-planning`, `/reportbug`) are not skill files [CL10].

---

## 4. Custom slash commands / workflows

**Live-doc status:** the dedicated workflows pages are no longer live (`customization/workflows` redirects to Rules; `features/slash-commands/workflows` 404; `llms.txt` has no workflow page). Locations and `cline config workflows` are verified from config/CLI; detailed schema/invocation suffix from older docs is **UNVERIFIED current**.

| Scope | Path | Notes |
|---|---|---|
| Project | `.cline/workflows/*.md`, legacy `.clinerules/workflows/*.md` | Markdown file per workflow [CL1] |
| Global | `~/.cline/workflows/*.md`, compat `~/Documents/Cline/Workflows/*.md` | CLI config page also notes global workflows; `cline config workflows` prints configured workflows [CL1][CL12] |

- **Invocation (legacy docs):** `/` + filename; older docs show `/release.md`, `/deploy.md` (with `.md` suffix) while other summaries show `/deploy`; exact suffix requirement **UNVERIFIED current**.
- **Format (legacy docs):** Markdown with title and steps; XML tool calls possible when precise control needed, e.g. `use_mcp_tool` [CL4]:

```xml
<use_mcp_tool>
  <server_name>github-server</server_name>
  <tool_name>create_release</tool_name>
  <arguments>{"tag": "v1.2.0", "name": "Release v1.2.0", "body": "Changelog content here"}</arguments>
</use_mcp_tool>
```

- **Frontmatter:** none documented (UNVERIFIED).
- **Argument placeholders:** none documented (no `$ARGUMENTS`, `$1`, etc.) — **not supported/UNVERIFIED**.
- **Precedence (legacy docs):** workspace workflows over global with same name — UNVERIFIED current.
- Workflows execute with your permissions; no size limit documented. MCP prompts are not documented as Cline slash commands.

---

## 5. Subagents / custom agents / chat modes

### Built-in subagents (CLI & Desktop only) [CL8]

- Not used by VS Code/JetBrains extensions.
- Main agent uses `spawn_agent` tool; each subagent gets its own instructions/task, separate context window, built-in tools for current mode (Act: read/edit/run commands; Plan: no file-edit tools, refuses file-changing shell commands like `rm`/`git commit`), **no MCP tools**, can spawn its own subagents. Returns final reply to main agent; parent waits and summarizes.
- Approving `spawn_agent` approves all its tool calls; approval settings don't apply inside subagents.
- Turn off by disabling `spawn_agent` tool (`/settings` → Tools in CLI; Desktop Customize → Tools). Applies to new sessions.

### File-based agent profiles (CLI/SDK) — format UNVERIFIED [CL1][CL11]

| Scope | Location |
|---|---|
| Project | `.cline/agents/` ("Project agent definitions"; `cline config agents` prints them) |
| Global | `~/.cline/agents/` ("Global agent definitions") |

- Directory existence is official; **the per-file schema is not documented on current pages** and `github.com/cline/agents` returns **404** (verified 2026-12-17).
- DeepSeek reported YAML profiles `.cline/agents/<slug>.yml` with `name` (required, must match slug), `description` (required), optional `plugins` (strings or `{name, install}`), `tools`, `skills`, `providerId`, `modelId`, `maxIterations`, and a Markdown/YAML body persona, plus SDK agent preset dirs (`agents/`, `~/.cline/data/settings/agents/`, `<cwd>/.cline/agents/`) with fields `name`, `description`, `providerId`, `modelId`, `cwd`, `maxIterations` — **all UNVERIFIED** now (source repo 404). Do not auto-generate without confirming against installed CLI (`cline config agents`).
- Plan/Act modes are built-in operational modes, not customizable persona files.

---

## 6. MCP server config

| Scope | Location | Source |
|---|---|---|
| CLI (global) | `~/.cline/data/settings/cline_mcp_settings.json` (override env `CLINE_MCP_SETTINGS_PATH`) | [CL7][CL1][CL12] |
| IDE extensions | JSON opened by **MCP Servers → Configure → Configure MCP Servers** (path not published; historically extension globalStorage `settings/cline_mcp_settings.json` — **UNVERIFIED exact OS path**) | [CL7] |
| Project | **No project-level MCP file documented** — project MCP unsupported/UNVERIFIED | [CL7][CL1] |

Schema top-level `"mcpServers"` [CL7]:

| Field | Type | Transport | Meaning |
|---|---|---|---|
| `command` | string | local STDIO | Executable |
| `args` | string[] | local | Arguments |
| `env` | object | local | Environment variables |
| `type` | string | remote | `"streamableHttp"` (recommended) or `"sse"`; **omitting `type` defaults to legacy `sse`** |
| `url` | string | remote | MCP endpoint |
| `headers` | object | remote | HTTP headers |
| `disabled` | boolean | both | Enable/disable |
| `autoApprove` | string[] | both | Tool names auto-approved (limit to safe tools) |

Example [CL7]:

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

- CLI helpers: `cline mcp` wizard (list/add/edit/enable/disable/OAuth/delete); `cline mcp add files --yes -- npx -y @modelcontextprotocol/server-filesystem .`; `cline mcp add docs https://example.com/mcp --transport http --header "Authorization: Bearer TOKEN" --yes`; `cline mcp remove docs`; `cline config mcp [--json]` [CL7][CL12].
- In workflows, MCP tools invoked via XML `use_mcp_tool` (server_name/tool_name/arguments) [CL4].
- In subagents, MCP tools are not available [CL8].
- Old `mcpRules` JSON grouping from older docs cache is **UNVERIFIED/deprecated**.

---

## 7. Hooks

Two distinct systems: **file hooks** (executable scripts) and **SDK plugin runtime hooks** (TypeScript functions). Current docs `customization/hooks` and `features/hooks/hook-reference` are stubs pointing to SDK Plugins; official repo READMEs remain the ground truth for file hooks [CL6].

### a) File hooks

| Scope | Location |
|---|---|
| Project | `.cline/hooks/` (current CLI/SDK layout), legacy `.clinerules/hooks/` (VS Code extension documented layout) [CL1] |
| Global | `~/Documents/Cline/Hooks/` (compat) and `~/.cline/hooks/` (`CLINE_HOOKS_DIR` adds hooks dir; CLI `--hooks-dir` default `~/.cline/hooks`) [CL1][CL12] |
| Extra | `CLINE_HOOKS_DIR` env dir; CLI `--hooks-dir <path>` [CL1][CL12] |

- **Classic VS Code naming:** file named exactly after event — `PreToolUse`, `PostToolUse`, `TaskStart`, etc. — **no file extension**; must start with shebang; executable on Unix (`chmod +x`); **Windows not currently supported**; requires **"Enable Hooks"** in feature settings. Multiple global/workspace hooks run concurrently; ANY `cancel: true` blocks; `contextModification` concatenated with `\n\n`; `errorMessage` concatenated with `\n` [CL6 classic README].
- **Current CLI/SDK examples:** files may be `.cline/hooks/PreToolUse.sh`/`.py`/`.ts` (executed directly or via bun); hooks disabled in `--yolo` mode (use `--act`/`--plan`); stderr for logging, stdout reserved for JSON [CL6 SDK examples README].
- **Classic file-hook events:** `TaskStart`, `TaskResume`, `TaskCancel`, `TaskComplete` (coming soon), `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PreCompact` (coming soon). Newer SDK README maps: `TaskStart`→`agent_start` (`beforeRun`), `TaskResume`→`agent_resume`, `UserPromptSubmit`→`prompt_submit`, `PreToolUse`→`tool_call` (`beforeTool`), `PostToolUse`→`tool_result` (`afterTool`), `TaskComplete`→`agent_end` (`afterRun` completed), `TaskError`→`agent_error`, `TaskCancel`→`agent_abort`, `SessionShutdown`→`session_shutdown`, `PreCompact` not wired for file hooks. `Notification` event appears only in proto/DeepSeek — **UNVERIFIED** [CL6 classic README].
- **Classic input JSON** (stdin): `clineVersion`, `hookName`, `timestamp`, `taskId`, `workspaceRoots` (string[]), `userId`, plus event-specific block: `taskStart{taskMetadata{taskId,ulid,initialTask}}`, `taskResume{taskMetadata{taskId,ulid}, previousState{lastMessageTs,messageCount,conversationHistoryDeleted}}`, `taskCancel{taskMetadata{taskId,ulid,completionStatus}}`, `taskComplete{taskMetadata{taskId,ulid}}`, `userPromptSubmit{prompt,attachments}`, `preToolUse{toolName,parameters}`, `postToolUse{toolName,parameters,result,success,executionTimeMs}`, `preCompact{contextSize,messagesToCompact,compactionStrategy}` [CL6 classic README].
- **Newer SDK/CLI input JSON** uses normalized event names (`tool_call`, `tool_result`, `agent_start`, `prompt_submit`) and payloads like `tool_call{id,name,input}`, `tool_result{id,name,input,output,error,durationMs}` [CL6 SDK examples README].
- **Classic output JSON** (stdout): `{ "cancel": boolean, "contextModification": "string", "errorMessage": "string" }` [CL6 classic README].
- **Newer SDK/CLI output JSON fields:** `cancel` (PreToolUse), `review` (PreToolUse pause for user review), `context` (PreToolUse/PostToolUse inject next turn — note classic name `contextModification`), `errorMessage` (PreToolUse), `overrideInput` (PreToolUse replace tool input) [CL6 SDK examples README].
- **Timeouts/limits:** VS Code extension 30s (`HOOK_EXECUTION_TIMEOUT_MS`); CLI/SDK hook layers up to 120s per hook command; context modification limit 50KB (`MAX_CONTEXT_MODIFICATION_SIZE`); Blocking tool hooks read output and honor cancel/contextModification; run-start hooks blocking in VS Code extension, fire-and-forget in CLI/SDK unless host opts in; hooks should be fast (<100ms best practice) [CL6 classic README].
- **Tool names in examples:** `write_to_file` (parameters `path`, `content`), `read_files`/`read_file`, `editor`, `apply_patch`, `run_commands`, `ask_followup_question`; classic README uses `preToolUse.toolName` / `.parameters.path`; newer SDK uses `tool_call.name` / `.input` [CL6].

### b) SDK plugin runtime hooks (current architecture) [CL6][CL9]

- Plugins are TS/JS modules (`AgentPlugin`) in `.cline/plugins/` (project) / `~/.cline/plugins/` (global; `_installed/{npm,git,remote,local}/` managed by `cline plugin install`).
- Lifecycle hooks object: `beforeRun`, `afterRun`, `beforeModel`, `afterModel`, `beforeTool`, `afterTool`, `onEvent`. Hooks receive context with runtime snapshot; `beforeTool` can return `{skip: true, reason}` to block, `{input}` to replace input, `{policy: {autoApprove: false}}` to require approval, `appendContext`, `stop`; `beforeModel` can return `messages`/`tools`/`options`/`stop`; `beforeRun` can return `stop`/`appendContext`; `afterTool` can return `result`/`appendContext`/`stop` [CL9].
- Timeouts/status: import 4s, setup 4s, hook 3s, tool 60s (or `timeoutMs`), command/rule/message builder 60s; hook failures honor `hookErrorMode` `"ignore"` (default) / `"throw"`; five consecutive failures turn `degraded` → `failed`; statuses loading/ready/degraded/failed/disabled. Plugin worker mode per-session worker thread; opt-in `CLINE_PLUGIN_MODE=sandbox` subprocess. `plugins` session policy map (`"*": {enabled:false}`, named overrides). CLI `--json` emits `hook_event` lines (`hookEventName`, `agentId`, `taskId`) [CL9][CL12].

Example file hook (classic) [CL6]:

```bash
#!/usr/bin/env bash
input=$(cat)
tool_name=$(echo "$input" | jq -r '.preToolUse.toolName')
path=$(echo "$input" | jq -r '.preToolUse.parameters.path // ""')

if [[ "$tool_name" == "write_to_file" && "$path" == *.js ]]; then
  echo '{"cancel": true, "errorMessage": "Cannot create .js files in TypeScript project"}'
else
  echo '{"cancel": false}'
fi
```

---

## 8. Permissions / settings

- **Config files** [CL1][CL12]: `~/.cline/data/settings/providers.json` (API keys/providers), `global-settings.json`, `cline_mcp_settings.json`; project `.cline/` holds `rules/`, `workflows/`, `skills/`, `hooks/`, `agents/`, `plugins/`; global `~/.cline/` holds `rules/`, `workflows/`, `hooks/`, `skills/`, `agents/`, `plugins/`, `cron/`; compatibility `~/Documents/Cline/{Rules,Hooks,Plugins,Workflows}/`.
- **Env vars** [CL1][CL12]: `CLINE_DIR` (replaces `~/.cline/`, like `--config`), `CLINE_DATA_DIR` (replaces `~/.cline/data/`), `CLINE_HUB_PORT` (default 25463), `CLINE_HUB_ADDRESS`, `CLINE_SESSION_BACKEND_MODE` (local/hub/remote/auto), `CLINE_SANDBOX`, `CLINE_SANDBOX_DATA_DIR`, `CLINE_HOOKS_DIR`, `CLINE_LOG_PATH` (default `~/.cline/data/logs/cline.log`), `CLINE_MCP_SETTINGS_PATH`, `CLINE_TRUST_WORKSPACE`, `CLINE_BUILD_ENV`, `CLINE_DEBUG_PORT_BASE`.
- **`.clineignore`:** project `.clineignore` gitignore-style; docs mark **"deprecate soon" / deprecated**. Replacement: "Block Ignored File Access" plugin (`cline plugin install https://github.com/cline/cline/blob/main/sdk/examples/plugins/gitignore-read-files-guard.ts`). Not intended as security boundary (doesn't block shell commands) [CL13][CL1].
- **Auto-approve / YOLO mode:** UI/CLI (`--auto-approve`, default true for prompt runs; `--act`/`--plan` opt out; hooks disabled in `--yolo`); not stored in repo rule files [CL12][CL6].
- **Plugin/session policies (SDK):** `toolPolicies` and `plugins` policy maps (`"*": {enabled:false}`, named overrides) [CL9].
- **Cron specs:** `.cline/cron/` (project), `~/.cline/cron/` (global), `.cline/data/db/cron.db`; `cline schedule` [CL1][CL12].
- **Enterprise paths:** DeepSeek's `.cline/enterprise/` / `.cline/remote-config/` are **UNVERIFIED** on current fetched docs.
- No file-based permission frontmatter inside rules/skills — permissions are settings/tool-policy level.

---

## 9. Plugins / extension bundles

- **Scope:** SDK, CLI, and Kanban only; **not** VS Code/JetBrains extensions [CL9].
- **Install:** `cline plugin install <https file URL | git repo[@ref] | npm:pkg | local path>` (aliases `plugin i`); flags `--npm`, `--git`, `--force`, `--json`, `--cwd <path>`; confirm with `cline config` [CL9][CL12].

```text
~/.cline/plugins/            # global plugins
  _installed/{npm,git,remote,local}/
.cline/plugins/              # project plugins
```

- **Manifest:** `package.json` with `cline.plugins` array items `{ "paths": ["./index.ts"], "capabilities": ["tools", "hooks"] }` or plain string path; each path points to `.ts`/`.js` module exporting `AgentPlugin` (default or named). Without it, installer auto-discovers standard entry points then recursively scans `.ts`/`.js` (skipping `node_modules`, `.git`). Host provides `@cline/sdk`, `@cline/core`, `@cline/agents`, `@cline/llms`, `@cline/shared`; declare as optional peer deps [CL9].
- **Plugin module:** `AgentPlugin` object with `name`, `manifest{capabilities}`, `setup(api, ctx)` (register tools/commands/providers via `api.registerTool()` etc.), `hooks{beforeRun, afterRun, beforeModel, afterModel, beforeTool, afterTool, onEvent}` [CL9]. Packages can bundle skills via top-level `skills/<name>/SKILL.md` directory next to `package.json` [CL9 guide].
- Example [CL9]:

```typescript
import { type AgentPlugin } from "@cline/sdk"

const myPlugin: AgentPlugin = {
  name: "my-plugin",
  manifest: { capabilities: ["tools", "hooks"] },
  setup(api, ctx) {
    // api.registerTool(...)
  },
  hooks: {
    beforeTool(context) {},
    afterRun(context) {},
  },
}
```

- Cline IDE/editor "extensions" in marketplace sense are separate from agent plugins.

---

## Tool names / model names referenced inside artifacts

- **MCP tool invocation (legacy workflows):** XML `<use_mcp_tool><server_name>…</server_name><tool_name>…</tool_name><arguments>{...}</arguments></use_mcp_tool>` [CL4].
- **Hook `toolName` / parameters:** classic docs use `write_to_file` (parameters `path`, `content`), `read_file`/`read_files`; newer SDK examples use `read_files`, `run_commands`, `editor`, `write_file`; hook input key differs (`preToolUse.toolName/parameters` classic vs `tool_call.name/input` newer).
- **Built-in docs tool names** (Cline tools reference): `read_files`, `read_file`, `editor`, `apply_patch`, `run_commands`, `new_task`, `attempt_completion`, `ask_followup_question`, `browser_action`, `list_files`, `search_files`, `list_code_definition_names`; full list at https://docs.cline.bot/tools-reference/all-cline-tools.
- **Subagent tool:** `spawn_agent`; **skills tool:** `skills`.
- **Agent profile fields (UNVERIFIED):** `providerId`, `modelId`, `maxIterations`, `tools`, `skills`, `plugins`.
- **Built-in commands:** `/newtask`, `/smol` (`/compact`), `/newrule`, `/deep-planning`, `/reportbug`; custom workflows (legacy) `/name.md` or `/name`; skills `/skill-name`.
- **Model IDs in CLI examples:** `claude-opus-5-5`, `anthropic/claude-sonnet-5.5`, `openrouter/free`; artifacts don't pin models.

---

## Conversion notes (what is lossy)

**From Cline → other harnesses**
- Conditional rules use only `paths:` → map to Kiro `inclusion: fileMatch` + `fileMatchPattern` (array), Windsurf/Devin `trigger: glob` + `globs` (single pattern/file), Roo (no native conditional frontmatter → split per mode or inline), Aider (no scoping → read-only files), Zed (no scoping → inline or skills).
- `.clinerules` loading hierarchy (`.clinerules/` or `.cline/rules/`, legacy single `.clinerules`, global `~/Documents/Cline/Rules`, `.cursorrules`/`.windsurfrules`/`AGENTS.md` compat) has no universal equivalent.
- Workflows: `/name.md` slash syntax (legacy), XML `use_mcp_tool` blocks, no placeholders; Roo commands (`argument-hint`, `mode`), Claude `$ARGUMENTS`, Kiro prompts (`${1}`/`$ARGUMENTS`) require manual templating. Current docs no longer publish workflow schema — verify target CLI.
- Skills Agent Skills compatible, but **global skill wins** over project in Cline docs (opposite of Kiro/Roo/Zed); Cline ignores non-standard fields and optional spec fields; extra Devin fields (`allowed-tools` list, `permissions`, `triggers`, `model`, `subagent`) dropped. Cline docs use `docs/`+`templates/` dirs vs spec `references/`+`assets/`.
- Hooks: file-named executables with JSON stdin/stdout (`cancel`, `contextModification` classic / `context` newer, `errorMessage`, `review`, `overrideInput`), task-level events, Windows unsupported. Map to Claude/Devin/Kiro hooks only with re-authoring. Tool names differ.
- Agent profiles (UNVERIFIED format) vs Roo modes vs Kiro custom agents: only prompt body/name/description map cleanly; Cline-specific fields lost.
- Plugins are TypeScript `AgentPlugin` modules, not declarative bundles; cannot convert to Devin `plugin.json`/Kiro power manifest without rewriting.
- `.clineignore` deprecated; don't emit for new conversions.

**Into Cline from other harnesses**
- Cline auto-detects `.cursorrules`, `.windsurfrules`, `AGENTS.md`, `.claude/skills/`, `.agents/skills/`; Kiro/Roo/Windsurf-native rules must be copied into `.clinerules/` or `.cline/rules/` (conditional rules translated to `paths:`).
- Roo custom modes → Cline agent profiles (`.cline/agents/`, format UNVERIFIED) or rules; `fileRegex` tool-group restriction lost (profile `tools` UNVERIFIED).
- Kiro steering/prompts/specs/hooks → rules, workflows/legacy, hooks; Kiro `$ARGUMENTS`/`${N}` must be rewritten since Cline documents no workflow arguments.
- Kiro/Devin/Claude hooks require translation into Cline file-hook naming and JSON contract; note classic vs CLI/SDK payload drift.
- Devin/Windsurf workflows map to Cline workflow markdown (manual slash invocation), losing frontmatter; invocation `.md` suffix legacy-unverified.
- Project-scoped MCP has no home; merge into global `cline_mcp_settings.json` per-machine or warn.
