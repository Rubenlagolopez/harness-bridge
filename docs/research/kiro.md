# Kiro — Harness Research

*Researched 2026-12-17. Claims cite an official URL; anything not confirmed in official docs is marked **UNVERIFIED**.*

## Overview & doc URLs consulted

Kiro is AWS's spec-driven agentic development environment with **IDE 1.x**, **CLI (V3 current; V1/V2 legacy)**, **Web**, **Mobile**, and **Crew** surfaces. Configuration is layered in three scopes: **Global** `~/.kiro/` (overridable with `KIRO_HOME`), **Project** `<project-root>/.kiro/`, and **Agent** `~/.kiro/agents/` or `.kiro/agents/` [K8]. Global config is not read by Web/Mobile [K8].

Reference keys:

- [K1] Steering: https://kiro.dev/docs/steering/ (raw md: https://kiro.dev/docs/steering.md)
- [K2] Specs: https://kiro.dev/docs/specs/ ; Feature Specs https://kiro.dev/docs/specs/feature-specs/ ; Quick Spec https://kiro.dev/docs/specs/quick-spec/
- [K3] Hooks: https://kiro.dev/docs/hooks/ ; Hook types: https://kiro.dev/docs/hooks/types/
- [K4] MCP configuration: https://kiro.dev/docs/mcp/configuration/
- [K5] Agent configuration reference: https://kiro.dev/docs/custom-agents/configuration-reference/ ; Custom agents: https://kiro.dev/docs/custom-agents/
- [K6] Agent Skills: https://kiro.dev/docs/skills/
- [K7] Workflows: https://kiro.dev/docs/workflows/ ; Author workflows: https://kiro.dev/docs/workflows/authoring/
- [K8] Configuration scopes: https://kiro.dev/docs/configuration/
- [K9] Powers: https://kiro.dev/docs/powers/
- [K10] CLI Manage prompts: https://kiro.dev/docs/cli/chat/manage-prompts/
- [K11] Built-in tools: https://kiro.dev/docs/tools/
- [K12] IDE Slash commands: https://kiro.dev/docs/ide/chat/slash-commands/
- [K13] CLI Context management: https://kiro.dev/docs/cli/chat/context/

---

## 1. Project / global instruction & memory files

There is no single "instructions file" like CLAUDE.md; the always-on instruction artifact is **Steering** (detailed in section 2). `AGENTS.md` is supported as always-on steering. "Memory" is a separate product feature (not a user-authored artifact format documented here).

| Scope | Path | Format | Notes |
|---|---|---|---|
| Workspace steering | `.kiro/steering/*.md` | Markdown + optional YAML frontmatter | Foundation files generated in IDE: `product.md`, `tech.md`, `structure.md` (always included by default) [K1] |
| Global steering | `~/.kiro/steering/*.md` | Markdown | Applies to all workspaces; **workspace steering is prioritized** when instructions conflict [K1] |
| AGENTS.md | Workspace root, any subdirectories, or `~/.kiro/steering/` | Plain Markdown, no inclusion modes | Automatically picked up; always included; discovered in subdirectories throughout the workspace [K1] |
| Specs (planning docs) | `.kiro/specs/<feature>/` | Markdown | `requirements.md` (or `bugfix.md`), `design.md`, `tasks.md`; commit to the repo [K2] |
| Memory | product feature — no documented file schema here | — | **UNVERIFIED** (separate "Memory" docs page exists; not researched) |

- **Steering frontmatter:** optional; if used must be at the very top, first content in file, no blank lines/content before `---` [K1].
- **File references inside steering/AGENTS.md:** `#[[file:<relative_file_name>]]` (whole-file; all surfaces); IDE and CLI V3 also support `#[[file:<path>:<line>]]`, `#[[file:<path>:<start>-<end>]]` (inclusive line range), and `#[[folder:<relative_folder_name>]]` (one-level listing). Relative paths resolve from workspace root for workspace steering, from `~/.kiro/steering/` for global steering, and from the containing folder for AGENTS.md; unresolved references leave a visible marker [K1].
- **Size limits / warnings:** in the IDE, a single always-included steering file (or AGENTS.md, including pulled-in `#[[file:...]]` content) over **40,000 characters**, or all always-included steering over **100,000 characters** total, triggers a "Large always-included steering" warning. Warns only — Kiro still sends the whole file. CLI V3 shows the same warnings. Only user-written steering counts (not Powers/MCP/org steering). Hide IDE warnings with `kiroAgent.steering.sizeWarnings` [K1][K13].
- **Custom agents:** steering page says custom agents do not automatically include steering and you must add `"resources": ["file://.kiro/steering/**/*.md"]`. The agent config reference says custom agents **do inherit default resources** (steering, skills, AGENTS.md) unless `chat.disableInheritingDefaultResources` is `true`. This is a docs inconsistency — **UNVERIFIED** which applies to a given version [K1][K5].

Minimal real example (steering with always-on default):

```markdown
---
inclusion: always
---

# API Standards

- All endpoints return JSON envelopes: `{ "data": ..., "error": null }`
- Use kebab-case URL paths
```
(header shape from [K1])

---

## 2. Scoped / conditional rules (Steering inclusion modes)

Steering files are Kiro's rules. Inclusion is declared with YAML frontmatter at the top of a steering file [K1].

### Frontmatter schema

| Field | Type | Required | Meaning |
|---|---|---|---|
| `inclusion` | string enum | no (default `always`) | `always` — loaded into every Kiro interaction; `fileMatch` — loaded only when working with files matching `fileMatchPattern`; `manual` — loaded on demand by referencing `#steering-file-name` in chat (also appears as a slash command); `auto` — loaded when the request matches `description`; also appears as slash command [K1] |
| `fileMatchPattern` | string \| string[] | required when `inclusion: fileMatch` | Glob or array of globs, e.g. `"components/**/*.tsx"` or `["**/*.ts", "**/*.tsx", "**/tsconfig.*.json"]` [K1] |
| `name` | string | **required for `inclusion: auto`** | Identifier for the steering file; used for display and matching [K1] |
| `description` | string | **required for `inclusion: auto`** | When to include this file; Kiro matches this against requests (works similarly to skills); also used for matching in the IDE [K1] |

No other fields documented (no `globs`, `trigger`, `alwaysApply`, etc.). Only one conditional mechanism per file [K1].

### Minimal real examples (from docs)

```markdown
---
inclusion: fileMatch
fileMatchPattern: "components/**/*.tsx"
---
```

```markdown
---
inclusion: auto
name: api-design
description: REST API design patterns and conventions. Use when creating or modifying API endpoints.
---
```

`manual`:

```markdown
---
inclusion: manual
---
```
Usage: type `#troubleshooting-guide` or `#performance-optimization` in chat; manual steering files also appear as slash commands (`/filename`) [K1][K3].

### Surface differences & precedence

- **CLI V3** supports all four modes (`always`, `fileMatch`, `manual`, `auto`). **CLI V1/V2**: `always` loads automatically; `fileMatch`/`manual` are excluded from automatic loading and do not provide V3 matching/activation behavior; `auto` not documented for V1/V2 [K1].
- IDE, Web, Mobile support inclusion modes (table in [K1]).
- Workspace steering priority over global steering on conflict [K1]; scopes table says steering from all scopes is **merged** [K8].
- AGENTS.md never supports inclusion modes (always included) [K1].
- FileMatch patterns from docs: `"*.tsx"`, `"app/api/**/*"`, `"**/*.test.*"`, `"src/components/**/*"`, `"*.md"`, arrays of ts/tsx etc. [K1].
- Argument placeholders: not applicable (steering isn't parameterized) — **not supported**.

---

## 3. Skills (Agent Skills)

Kiro implements the open **Agent Skills** standard [K6].

### Locations & precedence

| Scope | Path | Surfaces |
|---|---|---|
| Workspace | `.kiro/skills/` | IDE, CLI, Web, Mobile [K6] |
| Global | `~/.kiro/skills/` | IDE, CLI only (Web/Mobile don't read `~/.kiro/`) [K6][K8] |
| Cross-agent workspace | `.agents/skills/` (CLI 3.7.1+) | CLI [K6] |
| Cross-agent global | `~/.agents/skills/` (CLI 3.7.1+) | CLI [K6] |

- Within one scope, `.kiro/skills/` beats `.agents/skills/` for the same name; **workspace skills take priority over global skills** for the same name [K6].
- Custom agents do **not** load skills by default; add `resources: ["skill://.kiro/skills/*/SKILL.md", "skill://~/.kiro/skills/*/SKILL.md"]` (`skill://` supports paths, globs, `~` expansion) [K6][K5].

### `SKILL.md` frontmatter (Kiro documented fields)

| Field | Required | Meaning / constraints |
|---|---|---|
| `name` | yes | Must match folder name; lowercase letters, numbers, hyphens only; max 64 chars [K6] |
| `description` | yes | When to use the skill; Kiro matches against requests; max 1024 chars [K6] |
| `license` | no | License name or reference to bundled license file [K6] |
| `compatibility` | no | Environment requirements (tools, network, etc.) [K6] |
| `metadata` | no | Additional key-value data (author, version) [K6] |

`allowed-tools` (experimental in the Agent Skills spec) is **not listed** by Kiro docs — **UNVERIFIED** whether Kiro honors it. Full field constraints defer to https://agentskills.io/specification (see `standards.md`).

### Directory structure

```text
my-skill/
├── SKILL.md           # Required
├── scripts/           # Optional executable code
├── references/        # Optional documentation
└── assets/            # Optional templates
```
(source: [K6])

Minimal real example (from docs):

```markdown
---
name: pr-review
description: Review pull requests for code quality, security issues, and test coverage. Use when reviewing PRs or preparing code for review.
---

## Review checklist

When reviewing a pull request:

1. Check for vulnerabilities, injection risks, exposed secrets
2. Verify edge cases and failure modes are handled
3. Confirm new code has appropriate tests
4. Ensure variables and functions have clear names
```
(source: [K6])

- Progressive disclosure: at startup only `name` + `description` loaded; on match full instructions; `references/` files loaded only when instructions direct (e.g. `references/ecs-guide.md`) [K6].
- IDE 1.4.178+: a skill of **30,000 characters or more loads in full** when there is room instead of a shortened preview; already-loaded instructions not re-added [K6].
- Invocation: automatic on description match; slash command `/skill-name`. Trailing text (e.g. `/explain-file src/api/client.ts`) is passed as extra context on all surfaces. **`$ARGUMENTS` and `${N}` placeholder substitution into the skill body is CLI-only** (IDE passes text but doesn't substitute) [K6][K12].
- MCP-provided skills (CLI 3.7+): servers declaring the `io.modelcontextprotocol/skills` extension contribute skills loaded by namespaced handle — docs example `mcp/docs::pdf-forms` where `docs` is the server name (separator spelling taken verbatim from docs; treat as **slightly UNVERIFIED**). A bare local skill name does not load an MCP skill; add a `skill` permission rule matching `mcp/docs::*` to load without asking [K6].
- Import: IDE "Import a skill" from GitHub/GitLab subfolder URL or local folder; Web "Add skill" (manual or zip upload) [K6].
- No explicit `SKILL.md` size cap documented; the 30,000-char behavior above is a loading behavior, not a rejection limit [K6].

---

## 4. Custom slash commands / prompt files / workflows

Kiro has **three distinct command-like artifacts**:

### 4a. CLI file-based prompts (prompt files)

| Scope | Location | Priority |
|---|---|---|
| Local (workspace) | `project/.kiro/prompts/` | Highest (overrides global and MCP prompts with same name) [K10] |
| Global | `~/.kiro/prompts/` | Medium [K10] |
| MCP prompts | from configured MCP servers | Lowest [K10] |

- Create via `/prompts create --name <name> [--content <content>]` (name max 50 chars; saved in `.kiro/prompts/`); `/prompts list|edit|details`; slash invoke in CLI V3 as `/prompt-name [arguments]`; other CLI engines still use `@prompt-name` [K10].
- **Placeholders (V3 file prompts):** positional `${1}` through `${10}`, all arguments `$ARGUMENTS`, full argument string `${@}` [K10]. (This differs from skills, where docs name `$ARGUMENTS` and `${N}`.) Note: the fetched docs page rendered the tokens partially stripped; the exact list `${1}`–`${10}`, `$ARGUMENTS`, `${@}` comes from the same page's section text and echoes Kiro CLI slash-command docs — treat exact token spelling as **partially UNVERIFIED**; `${1}`–`${10}` and `$ARGUMENTS` are confirmed by the page text.
- File format: Markdown; frontmatter/argument-hint fields not documented — **UNVERIFIED**.
- IDE slash commands come from steering files, custom agents, and skills (not CLI prompts) [K12].

### 4b. Steering files as slash commands

- `inclusion: manual` steering files appear as slash commands (`/<filename>`) and can also be referenced `#steering-file-name`; `inclusion: auto` files also appear as slash commands; custom agents appear as `/slug` [K1][K3][K12].
- Skill names become `/skill-name` [K12].

### 4c. Kiro Workflows (declarative multi-agent recipes — new in late 2026)

- Opt-in in every client: IDE `kiroAgent.workflows.enabled`; CLI `/settings` → Features → Workflows (`chat.enableWorkflows`) then restart; Web Settings → Workflows [K7].
- Recipe files: `.kiro/workflows/` (project) and `~/.kiro/workflows/` (user); suffixes `*.workflow.json`, `*.workflow.yaml`, `*.workflow.yml`. Precedence: project > user > synchronized account recipes > bundled; an invalid higher-priority recipe does not hide a valid lower-priority one; JSON wins over YAML for same stem (other file reported as conflict) [K7].
- Root fields [K7]:

| Field | Required | Meaning |
|---|---|---|
| `name` | yes | Stable recipe name |
| `description` | no | Purpose shown by selectors |
| `inputs` | no | Map of input names to free-form type hints (`prompt`, `file`, `string`, …) |
| `modelId` | no | Default model for steps; `auto`/omitted inherits parent session |
| `effortLevel` | no | Default reasoning effort |
| `steps` | yes | Array of workflow nodes; top-level nodes run in order |

- Node types [K7]: `step` (required `id`, `agent`, `prompt`; optional `artifacts`, `captureOutput`, `completion`, `modelId`, `effortLevel`), `sequence` (`id`, `steps`), `repeat` (`id`, `steps`, `maxIterations`, `onMaxIterations`: `abort`|`continue`|`pause`, plus `stopCondition`/`stopWhen`), `parallel` (`id`, `branches`, `joinPolicy`: `all`|`allSettled`|`any`), `watch` (`id`, `handler`: `github-pr`|`command`, `config`, `idleTimeoutSec`), `include` (`id`, `path`).
- Limits: every node `id` unique; **at most 50 `step` nodes**; **max nesting depth 8** [K7].
- Templates: docs example uses `{{task}}` (declared input) and `{{previous.output}}`; other documented reference forms (by step id output, artifact, captured output) were mangled in the fetched HTML/Markdown — exact syntax for non-example forms is **UNVERIFIED**; captured outputs are wrapped in tamper-resistant delimiters when interpolated [K7].
- Example (from docs):

```json
{
  "name": "plan-and-implement",
  "description": "Plan a change, then implement it",
  "inputs": {
    "task": "prompt"
  },
  "steps": [
    {
      "type": "step",
      "id": "plan",
      "agent": "wf-planner",
      "prompt": "Create an implementation plan for: {{task}}. Do not edit files."
    },
    {
      "type": "step",
      "id": "implement",
      "agent": "wf-coder",
      "prompt": "Implement this plan, then run relevant tests:\n\n{{previous.output}}"
    }
  ]
}
```
(source: [K7])

- Step agents must be workflow-capable: bundled `wf-planner`, `wf-coder`, `wf-design`, `wf-design-reviewer`, `wf-review-aggregator`, `wf-pr-submitter`, `wf-pr-responder`, `wf-auto-researcher`, `wf-workflow-creator`, `semantic_reviewer`, or agents defined in `.kiro/agents/` (built-in sub-agents are not valid step agents) [K7].
- Validate with `validate_workflow` tool before launch; in untrusted workspaces `.kiro/workflows/` recipes are not loaded [K7].

---

## 5. Subagents / custom agents

- **Mechanism:** Kiro custom agents (profiles) in `.kiro/agents/` (project) and `~/.kiro/agents/` (global) [K5][K8]. Custom agents can be used as subagents via the `invoke_sub_agent` tool; `tools` can include `subagent/<agent>` selectors; permission capability `subagent` with `match: ["reviewer"]` [K5][K11]. Workflow steps launch agents in isolated sessions [K7].
- **File format:** JSON, **or Markdown with YAML frontmatter** whose body is the system prompt (`.kiro/agents/backend-dev.md` example) [K5].

### Field reference [K5]

| Field | Type | Meaning |
|---|---|---|
| `name` | string | Agent name (optional, derived from filename if omitted) |
| `description` | string | Human-readable description |
| `prompt` | string | System prompt; inline text or `file://` URI (`file://./prompts/aws-expert.md`; relative to agent config dir; absolute allowed) (not needed in Markdown format where body is the prompt) |
| `mcpServers` | object | MCP servers for this agent: `{ "<name>": { command, args, env, url, headers, timeout (ms, default 60000), requestTimeout (ms), oauth{clientId, redirectUri}, oauthScopes[] } }` (CLI also accepts `type: "http"`) |
| `tools` | string[] | Tool selectors: category tags `read`, `write`, `shell`, `web`, `subagent`, `spec`, `context`; direct IDs (`knowledge`); `@builtin`, `@mcp`, `@powers`, `@<server>`, `@<server>/<tool>`, `subagent/<agent>`, `*` (everything) |
| `excludedTools` | string[] | Exclude categories/tools even when `tools` allows them (e.g. `["web"]`, `["knowledge"]`) |
| `resources` | array | `file://` (loaded at startup), `skill://` (metadata at startup, body on demand), or knowledge-base object `{type:"knowledgeBase", source, name, description?, indexType?: "best"|"fast", autoUpdate?: boolean}` |
| `includeMcpJson` | boolean | Include servers from `~/.kiro/settings/mcp.json` and `<cwd>/.kiro/settings/mcp.json` in addition to agent `mcpServers` |
| `includePowers` | boolean | Auto-include IDE-installed powers (listed as new field in version comparison table; example shows `includePowers: false`) |
| `model` | string | Model ID, e.g. `claude-sonnet-4.6`; must match a model in Kiro's model service; fallback is not automatic if unavailable |
| `permissions` | object | `{ rules: [ { capability, match: string[], effect: "allow"|"ask"|"deny", exclude?: string[] } ] }`. Capabilities: `fs_read`, `fs_write`, `shell`, `web_fetch`, `web_search`, `mcp`, `subagent`, `skill`, `power`, `context`, `diagnostics`, `sandbox_network`, meta `all`, `builtin`, `filesystem`. Deny-overrides; when run as a subagent the stricter of agent and parent policy wins |
| `hooks` | array | Inline profile-scoped hooks (CLI V3): same fields as standalone hooks (`name`, `trigger`, `matcher`, `action`); legacy CLI 2.x object form `{agentSpawn, preToolUse, postToolUse}` still accepted; `/upgrade-agent` converts |
| `welcomeMessage` | string | Greeting shown on session start |
| `toolAliases` | object | **CLI 2.x legacy** (ignored by V3) |
| `allowedTools` | string[] | **CLI 2.x legacy** pre-approval entries; migrate to `permissions` |
| `toolsSettings` | object | **CLI 2.x legacy**; ignored by V3 |
| `keyboardShortcut` | string | **CLI 2.x legacy**; not in V3 schema |

### Resource size limits [K5]

- **CLI 3.10.3+:** agent loads at most **128 `file://` files**; together up to half the selected model's input context window (at 4 chars/token) or 100,000 chars when window unknown; at most 500,000 chars per file (truncated); skips files >1 MiB.
- **IDE 1.4.86+:** at most **32 `file://` files** and 100,000 chars total; each file limited to 1 MiB and 50,000 chars (truncated with marker).
- A subagent that declares its own `file://` resources replaces the parent's; one with none inherits the parent's.

### Minimal real examples

Markdown agent (from docs):

```markdown
---
name: backend-dev
description: Backend development agent
model: claude-sonnet-4.6
tools: ["read", "write", "shell", "web"]
excludedTools: ["knowledge"]
includeMcpJson: true
includePowers: false
mcpServers:
  postgres:
    command: npx
    args: ["-y", "@modelcontextprotocol/server-postgres"]
    env:
      DATABASE_URL: "${DATABASE_URL}"
resources:
  - file://./ARCHITECTURE.md
  - skill://backend-patterns
permissions:
  rules:
    - capability: shell
      match: ["npm *", "node *"]
      effect: allow
welcomeMessage: "Ready to work on backend code."
---

You are a backend developer focused on Node.js and TypeScript.
Always use async/await. All database queries must be parameterized.
```
(source: [K5])

`resources: ["file://.kiro/steering/**/*.md"]` is the documented way to give a custom agent steering files [K1].

### Precedence

- Custom agents: **project > global** (same name: project wins with warning) [K8].
- MCP servers: **Agent > Project > Global** [K4][K8].
- Permissions: deny wins regardless of scope [K5][K8].

---

## 6. MCP server config

| Scope | Path | Notes |
|---|---|---|
| Workspace | `.kiro/settings/mcp.json` | Shared with repo; Web also reads this file from the repo [K4][K8] |
| User/global | `~/.kiro/settings/mcp.json` | All workspaces [K4] |
| Agent config | `mcpServers` field in agent JSON/Markdown, or `includeMcpJson: true` | Highest priority [K4][K5] |

- Workspace + user files are **merged with workspace settings taking precedence**; per-server priority is **Agent Config > Workspace `mcp.json` > Global `mcp.json`**, where a higher-priority definition for the same server name is a **complete override** (additive for different names; `disabled: true` disables) [K4].
- JSON schema: `{ "mcpServers": { "<name>": { ... } } }` [K4]:

| Field | Type | Transport | Meaning |
|---|---|---|---|
| `command` | string | local (required) | Command to start server |
| `args` | string[] | local | Arguments |
| `env` | object | both | Environment variables; values support `${VAR}` expansion |
| `url` | string | remote (required) | HTTPS endpoint (or HTTP for localhost) |
| `headers` | object | remote | HTTP headers |
| `disabled` | boolean | both | Default `false` |
| `autoApprove` | string[] | both | Tool names auto-approved; `"*"` = all |
| `disabledTools` | string[] | both | Tools hidden from the agent |
| `requestTimeout` | number (ms) | both | Max duration of one tool call (default total 24h; idle 5 min remote / 30 min local without it; `0` = no limits) [K4] |
| `timeout` | number (ms) | both | Connection timeout (CLI; V3 also `timeoutMs` alias, `timeout` wins) [K4][K5] |
| `oauth` | object | remote | `{clientId, clientSecret (CLI V2 only), issuer, redirectUri, clientMetadataUrl, oauthScopes, mode: "browser"|"enterprise"|"auto"|"client-credentials"}` [K4] |
| `oauthScopes` | string[] | remote | Top-level scopes (takes priority over nested in IDE 1.4.215+/CLI V3 3.4+) [K4] |

- Top-level user-only `identityProvider` block `{issuer, clientId, name?, authorizationEndpoint?, tokenEndpoint?}` in `~/.kiro/settings/mcp.json` for organization sign-in [K4].
- Secrets: `${YOUR_API_KEY}` style env expansion; in the IDE only explicitly approved env vars expand ("Mcp Approved Env Vars" setting); CLI does not auto-load project `.env`; Kiro CLI stores entered OAuth client secrets in `~/.kiro/secrets.json`. Config hot-reloads on save [K4].
- CLI: `kiro-cli mcp add --name "server" --scope global --command "uvx" --args "pkg@latest" --env "K=ERROR"`, `kiro-cli mcp add --name git-server --agent rust-dev`, `kiro-cli mcp add --name docs --url https://... --transport?` (UI shows `/mcp`), `/mcp` lists loaded servers [K4].
- Example (docs):

```json
{
  "mcpServers": {
    "web-search": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-bravesearch"],
      "env": { "BRAVE_API_KEY": "${BRAVE_API_KEY}" }
    },
    "api-server": {
      "url": "https://api.example.com/mcp",
      "headers": { "Authorization": "Bearer ${API_TOKEN}" }
    }
  }
}
```
(source: [K4])

---

## 7. Hooks

### File locations & format

- Project: `.kiro/hooks/<id>.json` — any `.json` filename, kebab-case recommended, multiple hooks allowed per file; activates automatically when a session starts [K3].
- Global (CLI V3): `~/.kiro/hooks/` [K3][K8].
- Inline agent hooks: `hooks` array in agent config (CLI V3) [K5].

### Schema (v1) [K3]

```json
{
  "version": "v1",
  "hooks": [
    {
      "name": "example-hook",
      "trigger": "PostFileSave",
      "matcher": "\\.(ts|tsx)$",
      "action": { "type": "command", "command": "npx eslint --fix" }
    }
  ]
}
```

| Field | Required | Meaning |
|---|---|---|
| `version` | yes | `"v1"` |
| `hooks` | yes | Array of hook definitions |
| `hooks[].name` | yes | Human-readable identifier |
| `hooks[].description` | no | Documentation only |
| `hooks[].trigger` | yes | PascalCase event name (see triggers below) |
| `hooks[].matcher` | no | For `PreToolUse`/`PostToolUse`/`PermissionRequest`: tool selector (tool ID, category tag, `@mcp`, `@powers`, `@builtin`, `@<server>`, `@<server>/<tool>`, wildcard `*`/`?`) or regex against tool ID. For file events: regex against file path. Defaults to always-match |
| `hooks[].action.type` | yes | `"command"` or `"agent"` |
| `hooks[].action.command` | conditional | Shell command (required for `command`); runs in project root; receives session JSON on stdin |
| `hooks[].action.prompt` | conditional | Prompt injected into conversation (required for `agent`) |
| `hooks[].timeout` | no | Seconds for command actions; default 60; `0` disables; ignored for agent actions |
| `hooks[].enabled` | no | `false` skips hook without deleting (default `true`) |
| `hooks[].confirm` | no | For `Stop` command hooks: `{question, options:[{id,label,run}], confirmCommand?}` to ask before running |

### Trigger types [K3]

`PromptSubmit` (IDE/CLI/Web; JSON `hookName` in newer docs is `UserPromptSubmit` in examples), `AgentStop`, `SubagentStop` (CLI V3), `SessionStart` (IDE/CLI V3/Web; aliases `AgentSpawn`/`agentSpawn`), `SessionEnd` (CLI V3), `PreCompaction`/`PostCompaction` (IDE; CLI V3 trigger names `PreCompact`/`PostCompact`), `PreToolUse`, `PermissionRequest` (IDE 1.4.236+/CLI V3 3.4+), `PostToolUse`, `FileCreate`/`FileSave`/`FileDelete` (IDE + CLI V3; hooks.md quick example uses trigger `"PostFileSave"` — naming of file-save trigger is **inconsistent across Kiro docs pages, UNVERIFIED**), `PreTaskExecution`/`PostTaskExecution` (spec tasks), `Manual` (Web creatable; CLI V3 lists but `/hooks` has no invoke action), legacy IDE 0.x manual hooks (labeled legacy).

### I/O contract highlights [K3]

- Command hooks receive event JSON on stdin (`hook_event_name`, `cwd`, `session_id`, plus tool fields or file path depending on trigger; MCP tools use sanitized internal ID `mcp_<server>_<tool>` in hook events, while matchers accept `@server/tool` or regex).
- `PreToolUse`: exit `0` allow; exit `2` block (stderr returned to LLM); other = warning + allow. CLI V3 3.4+: exit 0 can print JSON decision `permissionDecision: allow|ask|deny`, `permissionDecisionReason`, and `updatedInput` (replaces whole tool_input) [K3].
- `PermissionRequest`: stdout JSON `{"hookSpecificOutput":{"decision":{"behavior":"allow"|"deny","message"?}}}`, or exit 2 deny; only command actions [K3].
- `PromptSubmit`: exit 0 without block ⇒ stdout added to context; block via JSON decision or exit 2 (CLI 3.7+) [K3].
- `AgentStop`/`Stop`: exit 0 + `decision: "block"` or exit 1 continues the agent with reason [K3].
- File/task triggers respond only to agent-made changes (not manual editor edits) [K3].

---

## 8. Permissions / settings

- **Permission files:** global `~/.kiro/settings/permissions.yaml`; project-scope permissions are **per-user and stored outside the repo** at `~/.kiro/workspace-roots/<hash>/permissions.yaml`; agent-scoped rules inline in agent `permissions.rules` [K8][K5].

```yaml
rules:
  - capability: shell
    match: ["git *", "npm *", "cargo *"]
    effect: allow
  - capability: shell
    match: ["rm -rf *", "sudo *"]
    effect: deny
```
(source: [K11])

- Rule fields: `capability` (`fs_read`, `fs_write`, `shell`, `web_fetch`, `web_search`, `mcp`, `subagent`, `skill`, `power`, `context`, `diagnostics`, `sandbox_network`, meta `all`/`builtin`/`filesystem`), `match` (globs: file paths for fs, command prefixes for shell, server/tool names for MCP), `effect` (`allow`/`ask`/`deny`), `exclude` (optional globs that must not match). Deny-overrides algorithm; stricter wins for subagents [K5][K11].
- **Sandbox:** `.kiro/settings/sandbox.json` (project) / `~/.kiro/settings/sandbox.json` (global); an active global policy is a floor, project can tighten not weaken [K8].
- **CLI settings:** `~/.kiro/settings/cli.json` [K8]; known keys referenced: `chat.enableWorkflows`, `chat.disableInheritingDefaultResources`, `kiroAgent.workflows.enabled`, `kiroAgent.steering.sizeWarnings` [K1][K5][K7].
- **Ignore:** `.kiroignore` exists (file-tool respects it; surface support varies; CLI V3 blocks matching direct reads and filters `file_search`/`grep_search`) [K11]. Global ignore file location not re-verified (**UNVERIFIED**).
- **Workspace trust:** in an untrusted workspace, workflow files under `.kiro/workflows/` do not load; hooks/session behavior under trust not researched [K7].

---

## 9. Plugins / extension bundles (Powers)

- **Powers** are Kiro's plugin bundles; they follow the **Agent Plugins specification** (open, vendor-neutral; agent-plugins.org) and activate dynamically by keywords in the conversation [K9]:

```text
my-power/
├── plugin.json          # Required manifest (identifies power, declares activation keywords)
├── skills/              # Agent Skills
│   └── setup/
│       ├── SKILL.md
│       └── references/
└── mcp.json             # MCP server configuration (optional)
```
(source: [K9])

- Legacy `POWER.md`-based powers continue to work; new powers should use Agent Plugins format [K9].
- Location: `~/.kiro/powers/` (global only; no project-scope powers per config table) [K8]. Install from kiro.dev/powers marketplace or GitHub URL; created via Power Builder [K9].
- Activation: Kiro reads the task, evaluates installed powers, loads only relevant ones (dynamically loads MCP tools on demand); `kiro_powers` tool available in IDE and Web (not CLI V3 per tools table) [K9][K11]. Agents can set `includePowers` [K5].
- `plugin.json` field-by-field schema is not republished on the Kiro powers page — **UNVERIFIED here**; follows the Agent Plugins spec at https://agent-plugins.org/ and https://kiro.dev/docs/powers/create/.
- Cloud-synced powers: uploaded via Configuration Sync / managed under Agent Config > Powers & MCP in Kiro Web; appear in IDE 1.0.437+ installed Powers list; bundled MCP stays attached to the power, not merged into project `.kiro/settings/mcp.json` [K9].
- Kiro "extensions" (VS Code extensions) are editor extensions, not agent bundles [K8].

---

## Tool names / model names referenced inside artifacts

**Built-in tool IDs** [K11]: `read_file`, `list_directory`, `file_search`, `grep_search`, `code` (CLI), `fs_write`, `fs_append`, `str_replace`, `delete_file`, `execute_bash` / `execute_pwsh`, `control_bash_process`/`control_pwsh_process` (IDE), `get_process_output`, `list_processes`, `job_list`/`job_cancel` (CLI V3), `remote_web_search` (shown as `web_search`), `web_fetch`, `invoke_sub_agent`, `disclose_context`, `introspect`, `knowledge` (CLI, experimental), `createHook`, `kiro_powers`, `read_code` (IDE), `send_message` (workflow steps), `validate_workflow`. CLI 2.x legacy names: `session`, `tool_search`, `thinking`, `use_aws`/`aws`, `delegate`, `task`/`todo`/`todo_list`, `goal`; CLI 2.x names mapped in migrations: `fs_read`→`read`, `glob`→`file_search`, `grep`→`grep_search`, `write`→`fs_write`, `shell`/`execute_cmd`→`execute_bash`.

**Category tags** [K11]: `read` (read_file, list_directory, file_search, grep_search, code, tool_search (V2), introspect), `write` (fs_write, fs_append, str_replace, delete_file, code), `shell`, `web` (web_fetch, remote_web_search), `subagent`, `spec`, `context`; special selectors `@builtin`, `@mcp`, `@powers`, `@<server>`, `@<server>/<tool>`, `subagent/<agent>`, `*`.

**Permissions capabilities** [K5][K11]: `fs_read`, `fs_write`, `shell`, `web_fetch`, `web_search`, `mcp`, `subagent`, `skill`, `power`, `context`, `diagnostics`, `sandbox_network`, meta `all`, `builtin`, `filesystem`.

**Hook matchers** [K3]: built-in IDs (`read_file`, `execute_bash`, `execute_pwsh`, `fs_write`, `fs_append`, `str_replace`, `delete_file`), tags (`read`, `write`, `shell`, `web`, `subagent`, `spec`, `context`), `@mcp`, `@powers`, `@builtin`, `@<server>`, `@<server>/<tool>`, wildcards `*`/`?`, regex; event tool IDs for MCP use `mcp_<server>_<tool>`.

**Model names:** agent `model` and workflow `modelId` (e.g. `claude-sonnet-4.6`, `auto` to inherit) must come from Kiro's model service; `/model` lists available models [K5][K7]. Workflow agents `wf-*` and `semantic_reviewer` are agent identifiers, not models [K7].

---

## Conversion notes (what is lossy)

**From Kiro → other harnesses**
- Steering `inclusion`: `always` → always-on rule; `fileMatch` (+ `fileMatchPattern` string or array) → Cline `paths:` array (good fit), Windsurf/Devin `trigger: glob` + single `globs` (arrays must be split or brace-expanded), Roo (no path-conditional rules → mode rules or inline), Aider/Zed (inline). `manual` → Windsurf `manual` or slash command/skill; Cline/Roo/Aider have no manual-rule concept. `auto` (`name` + `description`) → Windsurf/Devin `model_decision` + `description`; Claude-style agent-decided rules; `name` is lost outside Kiro.
- `#[[file:...]]` / `#[[file:...:start-end]]` / `#[[folder:...]]` references are Kiro-only; must be inlined or rewritten as markdown links for other harnesses.
- AGENTS.md is native to most other harnesses (Cline, Devin, Roo root-only, Zed, Aider via config, Cursor) — good portable target; note Kiro also loads nested AGENTS.md and `~/.kiro/steering/AGENTS.md`.
- Custom agents: `tools` selectors/tags, `excludedTools`, `permissions.rules` (capability/match/effect/exclude), `resources` (`file://`, `skill://`, `knowledgeBase`), `includeMcpJson`, inline `hooks`, `model` map partially to Devin subagent (`allowed-tools` restrict list, `model`), Cline agent profile (`tools`, `skills`, `providerId`/`modelId`, `maxIterations`), Windsurf/Devin (no fileRegex, no permissions block), Roo custom modes (`groups` only; no per-capability allow/ask/deny). `knowledgeBase` and `includeMcpJson`/`includePowers` are Kiro-only → lossy.
- Specs (`.kiro/specs/<feature>/requirements.md|bugfix.md, design.md, tasks.md` with EARS notation and `_Requirements: N_` task traceability) are a Kiro-specific workflow artifact with no target equivalent (map to planning docs or commands/skills).
- CLI prompts (`.kiro/prompts/`) use `${1}`–`${10}`, `$ARGUMENTS`, `${@}` → Cline workflows have no placeholders; Roo commands only `argument-hint` (no substitution); Devin skills `argument-hint` (substitution undocumented); Zed skills no arguments.
- Kiro Workflows (`.workflow.json|yaml`, steps/parallel/repeat/watch/include, 50-step/8-depth limits, `{{...}}` templates) have no analog elsewhere; convert to skills/commands or target-native orchestration.
- Hooks: `.kiro/hooks/*.json` (`version: "v1"`, PascalCase triggers, `action.type` command|agent, exit 2/JSON decisions, `confirm`) must be re-authored for Devin/Cline/Claude; event names and matcher syntax differ (`mcp_<server>_<tool>` vs `mcp__server__tool`).
- Powers (plugin.json + skills + mcp.json, keyword activation) are close to Devin plugins but manifest/activation semantics differ; Agent Plugins spec common ground is partial.
- Skills: Kiro follows Agent Skills; Kiro-specific extras: MCP-served skills (`mcp/server::skill`), 30,000-char full-load behavior, `skill://` resource URIs. Cross-agent `.agents/skills/` is shared with Zed/Cline/Roo/Devin.

**Into Kiro from other harnesses**
- Cline `paths:` arrays / Kiro arrays ↔ `fileMatchPattern`; Windsurf `globs` single string; `model_decision` ↔ `auto` (Kiro needs both `name` and `description`); Windsurf `manual` ↔ `inclusion: manual`.
- Devin skill fields (`allowed-tools` list with auto-approve semantics, `permissions`, `triggers`, `subagent`, `agent`, `model`, `argument-hint`) are not part of Kiro's documented skill schema → dropped (use a Kiro custom agent for tool restrictions/model).
- Roo custom modes/Cline agent profiles/Devin subagents → Kiro custom agents (`.kiro/agents/*.md`): prompt → body, description → `description`, tool group lists need expansion into Kiro tags/tool IDs, `fileRegex` edit restriction → `permissions.rules` with `fs_write` match globs (regex semantics differ: Kiro uses globs), model → `model` (IDs must be valid Kiro models).
- Devin/Cline hooks → rewrite into Kiro hook JSON; Claude Code hooks are not auto-imported by Kiro (no documented importer).
- MCP configs: Kiro merges workspace+user and supports per-agent `mcpServers`; field differences: `autoApprove` (Kiro/Cline) vs `alwaysAllow` (Roo); remote servers use `url` directly (no `type`/`transport` required); OAuth block is Kiro-specific; `requestTimeout` in ms; env expansion `${VAR}` only approved vars in IDE.
- Steering size warnings (>40k single / >100k total always-on) should drive splitting converted rules into `auto`/`auto`-like or skills.
