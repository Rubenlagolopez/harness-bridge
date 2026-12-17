# Kiro — Final Reference

*Merged and verified 2026-12-17 from `docs/research/kiro.md` (DeepSeek) and `docs/research-qwen/kiro.md` (Qwen), against live `kiro.dev/docs`. Unresolved items marked **UNVERIFIED**.*

## Overview & URLs

Kiro is AWS's spec-driven agentic development environment with surfaces **IDE 1.x**, **CLI (V3 current; V1/V2 legacy)**, **Web**, **Mobile**, and **Crew**. Configuration has three scopes: **Global** `~/.kiro/` (overridable with `KIRO_HOME`, absolute path; relative/root/home/ancestors ignored), **Project** `<project-root>/.kiro/`, and **Agent** `.kiro/agents/` or `~/.kiro/agents/`. Web/Mobile read project config only (no global `~/.kiro/`); cloud sessions read cloud/project config. Optional **Configuration Sync** uploads local `.kiro` folders for cloud sessions; "Apply your cloud configuration to local sessions" lets new local CLI sessions load cloud Steering/agents/Skills/Powers/Hooks without writing local files. `/config` (V3 only) inspects session config categories (agents, MCP servers, Powers, Steering, Skills, Hooks) and source labels (`local`, `cloud`, `local + cloud`).

Master file paths [K8]:

| Configuration | Global scope | Project scope |
|---|---|---|
| MCP servers | `~/.kiro/settings/mcp.json` | `.kiro/settings/mcp.json` |
| Permissions | `~/.kiro/settings/permissions.yaml` | `~/.kiro/workspace-roots/<hash>/permissions.yaml` (per-user, **outside repo**) |
| Local command sandbox | `~/.kiro/settings/sandbox.json` | `.kiro/settings/sandbox.json` |
| Custom agents | `~/.kiro/agents/` | `.kiro/agents/` |
| Steering | `~/.kiro/steering/` | `.kiro/steering/` |
| Skills | `~/.kiro/skills/` | `.kiro/skills/` |
| Hooks | `~/.kiro/hooks/` | `.kiro/hooks/` |
| Powers | `~/.kiro/powers/` | — (global only) |
| Specs | — | `.kiro/specs/` |
| Workflows | `~/.kiro/workflows/` | `.kiro/workflows/` |
| Settings (CLI) | `~/.kiro/settings/cli.json` | — |

Conflict resolution [K8]: MCP Agent > Project > Global; Permissions deny wins regardless of scope; Sandbox global is floor (project can enable/tighten, not weaken); Custom agents Project > Global (same-name project wins with warning); Steering/Skills/Hooks all scopes merged (note skills page says workspace wins same-name → conflict, see §3); Workflows Project > Global > synchronized account recipes > bundled recipes (invalid higher-priority recipe does not hide valid lower-priority one).

Citations:

- [K1] Steering: https://kiro.dev/docs/steering/
- [K2] Specs: https://kiro.dev/docs/specs/ ; Quick Spec https://kiro.dev/docs/specs/quick-spec/
- [K3] Hooks: https://kiro.dev/docs/hooks/ ; triggers https://kiro.dev/docs/hooks/types/ ; actions https://kiro.dev/docs/hooks/actions/
- [K4] MCP configuration: https://kiro.dev/docs/mcp/configuration/
- [K5] Agent configuration reference: https://kiro.dev/docs/custom-agents/configuration-reference/
- [K6] Agent Skills: https://kiro.dev/docs/skills/
- [K7] Workflows: https://kiro.dev/docs/workflows/ ; Author workflows https://kiro.dev/docs/workflows/authoring/
- [K8] Configuration scopes: https://kiro.dev/docs/configuration/
- [K9] Powers: https://kiro.dev/docs/powers/
- [K10] CLI Manage prompts: https://kiro.dev/docs/cli/chat/manage-prompts/
- [K11] Built-in tools: https://kiro.dev/docs/tools/
- [K12] Permissions: https://kiro.dev/docs/permissions/
- [K13] Kiroignore: https://kiro.dev/docs/kiroignore/
- [K14] Memory: https://kiro.dev/docs/memory/

---

## 1. Project / global instruction & memory files (Steering)

Steering is Kiro's always-on/conditional instruction artifact. No single CLAUDE.md-equivalent; `AGENTS.md` is supported as always-on steering. "Memory" is a separate product feature (no user-authored format documented → **UNVERIFIED**) [K1][K14].

| Scope | Path | Format | Notes |
|---|---|---|---|
| Workspace steering | `.kiro/steering/*.md` | Markdown + optional YAML frontmatter | Foundation files generated in IDE: `product.md`, `tech.md`, `structure.md` — included in every interaction by default [K1] |
| Global steering | `~/.kiro/steering/*.md` | Markdown + optional frontmatter | Applies all workspaces; on conflicting instructions **workspace steering is prioritized** [K1]; config table says all scopes merged for files [K8] |
| AGENTS.md | Workspace root, any subdirectories throughout workspace, or `~/.kiro/steering/` | Plain Markdown, **no inclusion modes/frontmatter** | Always included; subdirectory AGENTS.md discovered e.g. `services/api/AGENTS.md`, `packages/ui/AGENTS.md` [K1] |
| Specs | `.kiro/specs/<feature>/` | Markdown | `requirements.md` (or `bugfix.md`), `design.md`, `tasks.md`; project only [K2][K8] |

- **Steering frontmatter:** optional; must be first content in file (no blank lines/content before `---`) [K1].
- **File references inside steering/AGENTS.md:** `#[[file:<relative_file_name>]]` whole file (all surfaces); IDE + CLI V3 also support `#[[file:<path>:<line>]]`, `#[[file:<path>:<start>-<end>]]` (inclusive range), `#[[folder:<relative_folder_name>]]` (one-level listing). Relative paths resolve from workspace root for workspace steering, `~/.kiro/steering/` for global steering, containing folder for `AGENTS.md`. Follows session file-read permissions/ignore rules; unresolved reference leaves visible marker [K1].
- **Size warnings:** IDE warns when one always-included steering file you wrote exceeds **40,000 chars** or all always-included steering you wrote exceeds **100,000 chars**; CLI V3 warns same limits above prompt and in `/context show`. Warn-only (still sends full file). Only user-written steering counts (not Powers/MCP/org). Hide IDE warnings with `kiroAgent.steering.sizeWarnings` [K1].
- **Steering during session:** chat direction steers in real time; Web autonomous-mode tasks too; Web PR comment feedback from task creator teaches patterns across repos [K1].
- **Custom agents:** steering page says custom agents do not automatically include steering — add `"resources": ["file://.kiro/steering/**/*.md"]`. Agent config reference says custom agents inherit default resources (steering, skills, AGENTS.md) unless CLI setting `chat.disableInheritingDefaultResources` is `true`. **Docs conflict → UNVERIFIED which applies per version**; emitting explicit `resources` is safest [K1][K5][K6].
- **Memories:** Memory feature exists (`/docs/memory/`) plus Compaction; auto-memory artifact format/storage not documented → **UNVERIFIED**; no documented user-editable memory file [K14].
- **Surface caveat:** CLI V1/V2 auto-load only `inclusion: always` steering; V3 supports full modes [K1].

### Example (steering with default always) [K1]

```markdown
---
inclusion: always
---

# API Standards

- All endpoints return JSON envelopes: `{ "data": ..., "error": null }`
- Use kebab-case URL paths
```

---

## 2. Scoped / conditional rules (Steering inclusion modes)

Frontmatter at top of steering file [K1]:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `inclusion` | string enum | no (default `always`) | `always` — loaded into every Kiro interaction; `fileMatch` — loaded only when working with files matching `fileMatchPattern`; `manual` — on demand via `#steering-file-name` in chat and also appears as `/<filename>` slash command; `auto` — loaded when request matches `description`; also appears as slash command |
| `fileMatchPattern` | string \| string[] | required when `inclusion: fileMatch` | Glob or array of globs, e.g. `"components/**/*.tsx"` or `["**/*.ts", "**/*.tsx", "**/tsconfig.*.json"]` |
| `name` | string | **required for `inclusion: auto`** | Identifier used for display/matching |
| `description` | string | **required for `inclusion: auto`** | When to include file; matched against requests (similar to skills) |

No other fields documented (no `globs`, `trigger`, `alwaysApply`). Only one conditional mechanism per file.

Examples [K1]:

```markdown
---
inclusion: fileMatch
fileMatchPattern: "components/**/*.tsx"
---
```

```markdown
---
inclusion: fileMatch
fileMatchPattern: ["src/**/*.ts", "tests/**/*.ts"]
---

# TypeScript conventions
...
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

Usage: type `#troubleshooting-guide` in chat; manual steering files also appear as slash commands (`/filename`) [K1].

- **Surface differences:** CLI V3 supports all four modes; CLI V1/V2 auto-load `always`, exclude `fileMatch`/`manual` from automatic loading without V3 matching/activation; `auto` not documented for V1/V2. IDE/Web/Mobile support inclusion modes [K1].
- **AGENTS.md:** never supports inclusion modes (always included) [K1].
- Common `fileMatchPattern` examples: `"*.tsx"`, `"app/api/**/*"`, `"**/*.test.*"`, `"src/components/**/*"`, `"*.md"`, arrays of ts/tsx/js/jsx [K1].
- **Argument placeholders:** not applicable for steering — **not supported**.

---

## 3. Skills (Agent Skills)

Kiro implements open **Agent Skills** standard [K6].

### Locations & precedence [K6][K8]

| Scope | Path | Surfaces |
|---|---|---|
| Workspace | `.kiro/skills/` | IDE, CLI, Web, Mobile |
| Global | `~/.kiro/skills/` | IDE, CLI only (Web/Mobile don't read `~/.kiro/`) |
| Cross-agent workspace | `.agents/skills/` (CLI 3.7.1+) | CLI |
| Cross-agent global | `~/.agents/skills/` (CLI 3.7.1+) | CLI |

- Within one scope, `.kiro/skills/` beats `.agents/skills/` same name; skills page states **workspace skills take priority over global skills** same name. Configuration-scope conflict table says "Skills: All scopes merged" → **doc contradiction, same-name behavior UNVERIFIED**; avoid same names across scopes [K6][K8].
- **Custom agents and skills conflict:** skills page says "Custom agents don't load skills by default — explicitly add them to `resources` using `skill://` URI scheme" (example `skill://.kiro/skills/*/SKILL.md`, `skill://~/.kiro/skills/*/SKILL.md`, supports specific paths, glob patterns, `~` expansion). Agent config reference says by default custom agents inherit default resources (steering, skills, AGENTS.md) unless `chat.disableInheritingDefaultResources` is `true`. **Conflict UNVERIFIED**; explicitly declare `resources` for deterministic behavior [K6][K5].

### `SKILL.md` frontmatter [K6]

| Field | Required | Meaning / constraints |
|---|---|---|
| `name` | yes | Must match folder name; lowercase letters, numbers, hyphens only; max 64 chars |
| `description` | yes | When to use skill; matched against requests; max 1024 chars |
| `license` | no | License name or reference to bundled license file |
| `compatibility` | no | Environment requirements (tools, network, etc.) |
| `metadata` | no | Additional key-value data (author, version) |

`allowed-tools` (experimental in Agent Skills spec) is **not listed** by Kiro docs → **UNVERIFIED whether Kiro honors it**.

### Directory structure & example [K6]

```text
my-skill/
├── SKILL.md           # Required
├── scripts/           # Optional executable code
├── references/        # Optional documentation
└── assets/            # Optional templates
```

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

- **Progressive disclosure:** startup loads only `name`+`description`; on match full instructions; `references/` files loaded only when instructions direct (e.g. `references/ecs-guide.md`). In IDE 1.4.178+, skill ≥30,000 chars loads in full when room instead of shortened preview; already-loaded instructions not re-added [K6].
- **Invocation:** automatic on description match; slash command `/skill-name`. Trailing text (e.g. `/explain-file src/api/client.ts`) passed as extra context on all surfaces; **`$ARGUMENTS` and `${N}` placeholder substitution into skill body is currently CLI-only** (IDE passes text but doesn't substitute) [K6].
- **MCP-served skills:** servers declaring MCP skills extension contribute skills loaded by namespaced handle (docs example `mcp/docs::pdf-forms`, separator spelling **slightly UNVERIFIED**); shown in Agent Steering & Skills naming server/Power; selecting shows server instead of opening file, no Delete; bare local skill name does not load MCP skill; add `skill` permission rule matching `mcp/docs::*` to load without asking [K6].
- **Import:** IDE "Import a skill" from GitHub/GitLab subfolder URL (must point subdirectory not repo root; default branch main unless URL names branch; GitLab URL needs IDE 1.4.236+; self-hosted GitLab needs `kiroAgent.powers.trustedGitLabHosts`) or local folder; Web "Add skill" manual/zip upload; CLI 3.7+ `.agents/skills/` support [K6].
- No explicit `SKILL.md` size cap documented; 30k behavior is loading behavior not rejection limit [K6].

---

## 4. Custom slash commands / prompts / workflows

Kiro has three command-like artifacts: **CLI file prompts**, **steering/skills/agents as slash commands**, and **Kiro Workflows** (declarative agent recipes).

### 4a. CLI file-based prompts [K10]

| Scope | Location | Priority |
|---|---|---|
| Local (workspace) | `project/.kiro/prompts/` | Highest (overrides global and MCP prompts same name) |
| Global | `~/.kiro/prompts/` | Medium |
| MCP prompts | from configured MCP servers | Lowest |

- Create via `/prompts create --name <name> [--content <content>]` (name max 50 chars; saves to `.kiro/prompts/`); `/prompts list|edit|details`; invoking in V3: `/prompt-name [arguments]`; other CLI engines still use `@prompt-name`. Completion shows argument hints; prompt content expanded before sending to model [K10].
- **Placeholders (V3 file prompts):** positional `${1}` through `${10}`, all arguments `$ARGUMENTS`, full argument string `${@}` [K10].
- File format: Markdown; frontmatter/argument-hint fields not documented → **UNVERIFIED**.
- `@` file/dir references: files 250KB max (truncated), directories 3 levels deep/10 items per level, binary unsupported, no globs/line ranges/home expansion; known prompts take precedence over files [K10].
- IDE slash commands come from steering files, custom agents, and skills (not CLI prompts) [K1][K3].

### 4b. Steering/skills/agents as slash commands [K1][K6]

- `inclusion: manual` steering → `/<filename>` plus `#filename`; `inclusion: auto` steering also appears as slash command; skill names → `/skill-name`; custom agents → `/slug`.

### 4c. Kiro Workflows (declarative multi-agent recipes) [K7][K8]

- Opt-in in every client: IDE Workspace Configuration → Workflows (`kiroAgent.workflows.enabled`; per-chat "Use workflows" control Only when asked default / Only for large tasks / As much as possible); CLI main Chat Setting "Workflow use" / Features → Workflows then restart (Qwen mentions setting `chat.enableWorkflows` — key spelling **UNVERIFIED** against fetched pages); Web Settings → Workflows. `run_workflow` tool added for reusable recipes and single-agent background delegation `run_workflow(agent://<name>)`.
- **Recipe files:** project `.kiro/workflows/` and user `~/.kiro/workflows/`; suffixes `*.workflow.json`, `*.workflow.yaml`, `*.workflow.yml`. Precedence project > user > synchronized account recipes > bundled; invalid higher-priority recipe does not hide valid lower-priority one; JSON wins over YAML for same stem (other reported conflict). Project `.kiro/workflows/` not loaded in untrusted workspace [K7].
- **Root fields:**

| Field | Required | Meaning |
|---|---|---|
| `name` | yes | Stable recipe name |
| `description` | no | Purpose shown by selectors |
| `inputs` | no | Map input names to free-form type hints (`prompt`, `file`, `string`, …); defaults to `{}`; hints not enforced at runtime |
| `modelId` | no | Default model for steps; `auto`/omitted inherits parent session |
| `effortLevel` | no | Default reasoning effort for steps |
| `steps` | yes | Array of workflow nodes; top-level nodes run in order |

- **Node types:** `step` (required `id`, `agent`, `prompt`; optional `artifacts`, `captureOutput` default true, `completion`, `modelId`, `effortLevel`); `sequence` (`id`, `steps`); `repeat` (`id`, `steps`, `maxIterations`, `onMaxIterations`: `abort`|`continue`|`pause`, plus `stopCondition` or `stopWhen`; always runs body at least once; may omit both conditions and run to cap); `parallel` (`id`, `branches`, `joinPolicy`: `all`|`allSettled`|`any`; interactive `completion` steps cannot be nested in parallel); `watch` (`id`, `handler`: `github-pr`|`command`, `config`, optional `idleTimeoutSec` on node not config); `include` (`id`, `path` relative `.workflow.json/.yaml/.yml`, absolute recipe path, or `bundled://<name>`; CLI 3.12.0+; bare name invalid) [K7].
- **Limits:** every node `id` unique across static recipe; **at most 50 `step` nodes**; **max nesting depth 8**; repeat iterations don't consume static step slots. Validate with `validate_workflow` tool before launch [K7].
- **Templates:** exact forms: `{{previous.output}}` (most recent completed sibling in same container; invalid in first node of container or inside parallel branch), `{{step-id.output}}` (prior step/watch by ID), `{{steps.step-id.output}}` (legacy alias), `{{artifacts.name}}` (path registered by prior step's `artifacts`), `{{input-name}}` (declared in `inputs`; undeclared bare input stays literal + validation warning). Structured refs must point to prior producers else fail consuming step. Captured outputs wrapped in tamper-resistant delimiters when interpolated into prompts; artifact paths/watch config/stop-condition templates resolve bare values. `send_message` tool (`severity`: success/warning/error/info) signals step outcomes; `{{watch-id.output}}` JSON payload for watch results [K7].
- **Stop conditions:** `stopCondition` object supports `containsText`, `completionSignal` (`success`|`need_input`|`error`), `fileCheck{path,jsonPath,value}` (JSON dotted path, leading `$.` accepted; array value any-of; missing/mismatch doesn't match); repeat may use `stopWhen` (e.g. `"wait-for-pr.terminal"`, `"{{aggregate.output}} contains VERDICT: APPROVED"`) instead; don't set both. `fileCheck` path outside workspace roots fails node [K7].
- **Example (from docs) [K7]:**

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

- **Step agents:** bundled workflow agents `wf-planner`, `wf-coder`, `wf-design`, `wf-design-reviewer`, `wf-review-aggregator`, `wf-pr-submitter`, `wf-pr-responder`, `wf-auto-researcher`, `wf-workflow-creator` (orchestrator-only), `semantic_reviewer` (also general subagent), or agents defined in `.kiro/agents/`; built-in subagents are not valid workflow step agents. Exact available list is shown by `run_workflow` description; availability can vary by client/account [K7].
- **Bundled recipes:** `investigate`, `feature-pipeline`, `publish-pr` (available inventory varies) [K7].
- **CLI/IDE/Web:** CLI `/workflow run plan-and-implement --task "..."` (missing declared input opens form); IDE `/workflow-run` picker or ask parent chat; Web upload single recipe under Settings → Workflows or import `.kiro/workflows/` via Configuration Sync. Bundled `wf-workflow-creator` can draft recipes; approval plan preview before run; `github-pr` watch config `prRef`/`url` required + `pollIntervalSec` default 60 min 30, `includeOwnActivity`, `ignoreAuthors`, `commandTimeoutSec`; terminal state on merged/closed; `command` watch stdout JSON `{outcome: idle|new-activity|terminal-state, cursor (required any JSON incl null), payload?, targetId?}` with exit codes (0 valid; 0 invalid/outcome missing cursor fails; 2 invalid input fails; 126/127 fail; other non-zero idle) [K7].

---

## 5. Subagents / custom agents

- **Locations:** project `.kiro/agents/` (flat `<name>.json` or `<name>.md`, nested subdirectories OK) and global `~/.kiro/agents/`; precedence Project > Global (same name project wins with warning); agents can be used as subagents via `invoke_sub_agent`; `tools` includes `subagent/<agent>` selectors; permission capability `subagent` with `match: ["reviewer"]` [K5][K8].
- **Format:** JSON, or Markdown with YAML frontmatter whose body is system prompt (`.kiro/agents/backend-dev.md`; in JSON prompt in `prompt` field) [K5].

### Field reference [K5]

| Field | Type | Meaning |
|---|---|---|
| `name` | string | Agent name (optional, derived from filename if omitted) |
| `description` | string | Human-readable description; used for selection/delegation |
| `prompt` | string | System prompt; inline text or `file://` URI (`file://./prompts/aws-expert.md` relative to agent config dir; absolute allowed); not needed in Markdown format where body is prompt |
| `mcpServers` | object | MCP servers for agent: `{ "<name>": { command, args, env, url, headers, timeout (ms, default 60000), requestTimeout (ms), oauth{clientId, redirectUri}, oauthScopes[] } }` (CLI also accepts `type: "http"`) |
| `tools` | string[] | Selectors: tags `read`, `write`, `shell`, `web`, `subagent`, `spec`, `context`; direct IDs (`knowledge`); `@builtin`, `@mcp`, `@powers`, `@<server>`, `@<server>/<tool>`, `subagent/<agent>`, `*` |
| `excludedTools` | string[] | Exclude categories/tools even when `tools` allows (e.g. `["web"]`, `["knowledge"]`) |
| `resources` | array | `file://` (loaded at startup), `skill://` (metadata startup, body on demand), or knowledge-base object `{type:"knowledgeBase", source, name, description?, indexType?: "best"|"fast", autoUpdate?: boolean}` |
| `includeMcpJson` | boolean | Include servers from `~/.kiro/settings/mcp.json` and `<cwd>/.kiro/settings/mcp.json` in addition to agent `mcpServers` |
| `includePowers` | boolean | Auto-include IDE-installed powers |
| `model` | string | Model ID (e.g. `claude-sonnet-4.6`); must match Kiro model service; fallback not automatic (first prompt can fail, restores prior active model) |
| `permissions` | object | `{ rules: [ { capability, match: string[], effect: "allow"|"ask"|"deny", exclude?: string[] } ] }`. Capabilities: `fs_read`, `fs_write`, `shell`, `web_fetch`, `web_search`, `mcp`, `subagent`, `skill`, `power`, `context`, `diagnostics`, `sandbox_network`, meta `all`, `builtin`, `filesystem`. Deny-overrides; subagent stricter of agent + parent policy wins |
| `hooks` | array | Inline profile-scoped hooks (CLI V3 only): same fields as standalone hooks (`name`, `trigger`, `matcher`, `action`, `timeout`, etc.); legacy CLI 2.x object form `{agentSpawn, preToolUse, postToolUse}` still accepted as compatibility; `/upgrade-agent` converts |
| `welcomeMessage` | string | Greeting shown on session start |
| `toolAliases` | object | **CLI 2.x legacy** (ignored by V3) |
| `allowedTools` | string[] | **CLI 2.x legacy** pre-approval entries; migrate to `permissions`; V3 profile with `allowedTools` and no `permissions` skipped until `/upgrade-agent` |
| `toolsSettings` | object | **CLI 2.x legacy**; ignored by V3 (`toolsSettings` without `permissions` skipped until upgrade) |
| `keyboardShortcut` | string | **CLI 2.x legacy**; not in V3 schema |

### Resource size limits [K5]

- **CLI 3.10.3+:** agent loads at most **128 `file://` files**; together up to half selected model input context window (4 chars/token) or 100,000 chars when window unknown; at most 500,000 chars per file (truncated); skips files >1 MiB.
- **IDE 1.4.86+:** at most **32 `file://` files** and 100,000 chars total; each file ≤1 MiB and ≤50,000 chars (truncated with marker); stops at first file that doesn't fit and marks remaining.
- Subagent declaring own `file://` resources replaces parent's; one with none inherits parent's.

### Example (Markdown agent from docs) [K5]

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

- `resources: ["file://.kiro/steering/**/*.md"]` is documented way to give custom agent steering files [K1].
- Web/Mobile use project custom agents for sub-agent delegation; agent-scope hooks CLI only; specs/CLI settings not agent-embeddable [K8].

---

## 6. MCP server config

| Scope | Path | Notes |
|---|---|---|
| Workspace | `.kiro/settings/mcp.json` | Shared with repo; Web reads this from repo [K4][K8] |
| User/global | `~/.kiro/settings/mcp.json` | All workspaces |
| Agent config | `mcpServers` field in agent JSON/Markdown, or `includeMcpJson: true` | Highest priority [K4][K5] |

- Files merged with workspace taking precedence; per-server priority **Agent Config > Workspace `mcp.json` > Global `mcp.json`**; higher-priority definition for same server name is complete override; different names additive; `disabled: true` disables [K4].
- Shape `{ "mcpServers": { "<name>": { ... } } }` [K4]:

| Field | Type | Transport | Meaning |
|---|---|---|---|
| `command` | string | local (required) | Command to start server |
| `args` | string[] | local | Arguments |
| `env` | object | both | Environment variables; values support `${VAR}` expansion (IDE requires variable approved in "Mcp Approved Env Vars"; CLI V3 does not auto-load project `.env`) |
| `url` | string | remote (required) | HTTPS endpoint (HTTP allowed for localhost) |
| `headers` | object | remote | HTTP headers |
| `disabled` | boolean | both | Default `false` |
| `autoApprove` | string[] | both | Tool names auto-approved; `"*"` = all |
| `disabledTools` | string[] | both | Tools hidden from agent |
| `requestTimeout` | number (ms) | both | Max total time one tool call may run; default 24h total, idle 5 min remote / 30 min local without it; `requestTimeout` sets both total & idle, clamped ≤24h; `0` = no limits [K4] |
| `timeout` | number (ms) | both | Connection timeout in Kiro CLI; V3 also accepts `timeoutMs` alias; when both set `timeout` wins [K4][K5] |
| `oauth` | object | remote | `{clientId, clientSecret (CLI V2 only), issuer, redirectUri, clientMetadataUrl, oauthScopes, mode: "browser"|"enterprise"|"auto"|"client-credentials"}` (IDE/V3 confidential secret entered interactively via "Set OAuth Client Secret..." or `/mcp` Ctrl+T stored in `~/.kiro/secrets.json`; CLI V2 reads `clientSecret` from config) |
| `oauthScopes` | string[] | remote | Top-level scopes; priority differs: CLI V2 prefers `oauth.oauthScopes`; IDE 1.4.215+/CLI V3 3.4+ prefer top-level `oauthScopes` |

- Top-level user-only `identityProvider` block in `~/.kiro/settings/mcp.json`: `{issuer, clientId, name?, authorizationEndpoint?, tokenEndpoint?}` for organization sign-in; workspace copies ignored [K4].
- Secrets: `${YOUR_API_KEY}` style expansion; Kiro CLI stores entered OAuth client secrets in `~/.kiro/secrets.json`; config hot-reloads on save (file watcher watches `.kiro/agents` and `mcp.json`; only changed servers restart; changes apply at next idle boundary) [K4].
- CLI: `kiro-cli mcp add --name "server" --scope global --command "uvx" --args "pkg@latest" --env "K=ERROR"`, `kiro-cli mcp add --name git-server --agent rust-dev`, `--url`, `--transport?` (UI `/mcp` shows); `/mcp` lists loaded servers; `/mcp auth|cancel-auth|logout` shortcuts [K4].
- Example [K4]:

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

---

## 7. Hooks

### Locations & format [K3][K8]

- Project: `.kiro/hooks/<id>.json` — any `.json` filename (kebab-case recommended), multiple hooks per file; activates automatically when session starts.
- Global (CLI V3): `~/.kiro/hooks/`.
- Inline agent hooks: `hooks` array in agent config (CLI V3 only); legacy CLI 2.x object form accepted.

### Schema (v1) [K3]

```json
{
  "version": "v1",
  "hooks": [
    {
      "name": "example-hook",
      "trigger": "FileSave",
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
| `hooks[].trigger` | yes | PascalCase event name (see triggers) |
| `hooks[].matcher` | no | For `PreToolUse`/`PostToolUse`/`PermissionRequest`: tool selector (tool ID, category tag, `@mcp`, `@powers`, `@builtin`, `@<server>`, `@<server>/<tool>`, wildcards `*`/`?`) or regex against tool ID; file events regex against file path; defaults always-match |
| `hooks[].action.type` | yes | `"command"` or `"agent"` |
| `hooks[].action.command` | conditional | Shell command (required for `command`); runs in project root; receives event JSON on stdin; exit 0 stdout added to context; non-zero stderr sent to agent with error (PreToolUse blocks tool invocation; PromptSubmit blocks prompt submission) |
| `hooks[].action.prompt` | conditional | Prompt injected into conversation (required for `agent`); appended to user prompt on PromptSubmit; consumes credits |
| `hooks[].timeout` | no | Seconds for command actions; default 60; `0` disables; ignored for agent actions |
| `hooks[].enabled` | no | `false` skips hook without deleting (default `true`) |
| `hooks[].confirm` | no | For `Stop` command hooks: `{question, options:[{id,label,run}], confirmCommand?}` to ask before running |

### Trigger types [K3]

- `PromptSubmit` (IDE/CLI/Web; event JSON `hook_event_name` values in examples e.g. `UserPromptSubmit` may appear)
- `AgentStop`, `SubagentStop` (CLI V3), `SessionStart` (IDE/CLI V3/Web; aliases `AgentSpawn`/`agentSpawn`), `SessionEnd` (CLI V3)
- `PreCompaction`/`PostCompaction` (IDE labels; CLI V3 trigger names `PreCompact`/`PostCompact`; CLI V3 3.9+ matcher regex on reason `manual|auto|overflow|model_handoff`)
- `PreToolUse`, `PermissionRequest` (IDE 1.4.236+/CLI V3 3.4+), `PostToolUse`
- `FileCreate`/`FileSave`/`FileDelete` (IDE + CLI V3; canonical `FileSave`; `PostFileSave` appears in one example → naming inconsistency **UNVERIFIED**, prefer `FileSave`)
- `PreTaskExecution`/`PostTaskExecution` (spec tasks)
- `Manual` (Web creatable; CLI V3 lists but `/hooks` has no invoke action), legacy IDE 0.x manual hooks `userTriggered` (labeled legacy; use manual steering instead)

### I/O contract [K3]

- Command hooks receive event JSON on stdin (`hook_event_name`, `cwd`, `session_id`, plus tool fields or file path depending on trigger; MCP tools use sanitized internal ID `mcp_<server>_<tool>` in hook events while matchers accept `@server/tool` or regex; `SubagentStop` includes `agent_id`, `agent_name`, `last_assistant_message`; `SessionStart`/`SessionEnd` can use object matcher `{"session_type":["main","subagent","workflow_step"]}` in CLI 3.12+).
- `PreToolUse`: exit `0` allow; exit `2` block (stderr returned to LLM); other = warning + allow. CLI V3 3.4+: exit 0 can print JSON decision `permissionDecision: allow|ask|deny`, `permissionDecisionReason`, and `updatedInput` (replaces whole `tool_input`; validated, normal permission checks apply).
- `PermissionRequest`: stdout JSON `{"hookSpecificOutput":{"decision":{"behavior":"allow"|"deny","message"?}}}`, or exit 2 deny; only command actions; deny/exit 2 from any hook wins; cannot override policy deny/protected prompts.
- `PromptSubmit`: exit 0 without block ⇒ stdout added to context; block via JSON decision or exit 2 (CLI 3.7+).
- `AgentStop`/`Stop`: exit 0 + `decision: "block"` or exit 1 continues agent with reason; `SubagentStop` similar, exit 2 informational.
- `PostToolUse` (IDE 1.7.25+): can print `{"decision":"block","reason":"...","systemMessage":"..."}` or `hookSpecificOutput.additionalContext`.
- File/task triggers respond only to agent-made changes (not manual editor edits). Long CLI V3 hook output >3,000 chars saved to file, agent gets first part + path (SessionEnd output not read/saved).

---

## 8. Permissions / settings

- **Permission files:** global `~/.kiro/settings/permissions.yaml`; project-scope permissions **per-user stored outside repo** at `~/.kiro/workspace-roots/<hash>/permissions.yaml`; agent-scoped rules inline in agent `permissions.rules` [K8][K5].

```yaml
rules:
  - capability: shell
    match: ["git *", "npm *", "cargo *"]
    effect: allow
  - capability: shell
    match: ["rm -rf *", "sudo *"]
    effect: deny
```

- Rule fields: `capability` (`fs_read`, `fs_write`, `shell`, `web_fetch`, `web_search`, `mcp`, `subagent`, `skill`, `power`, `context`, `diagnostics`, `sandbox_network`; meta `all`, `builtin`, `filesystem`), `match` (globs: file paths for fs, command prefixes for shell, server/tool names for MCP), `effect` (`allow`/`ask`/`deny`), optional `exclude` globs that must not match. Deny-overrides algorithm; subagent stricter of parent/agent wins; agent allow rules cannot grant beyond parent session [K5][K12][K8].
- **Sandbox:** `.kiro/settings/sandbox.json` (project) / `~/.kiro/settings/sandbox.json` (global); active global policy is floor; project can enable/tighten, never weaken [K8].
- **CLI settings:** `~/.kiro/settings/cli.json` (global only); keys referenced: `chat.disableInheritingDefaultResources`, `kiroAgent.workflows.enabled` (IDE), `kiroAgent.steering.sizeWarnings`, `chat.enableWorkflows` (UNVERIFIED spelling) [K1][K5][K7][K8].
- **Ignore files (`.kiroignore`):** workspace `.kiroignore` at root **or any subdirectory** (subdir patterns override/extend parent), gitignore syntax incl. `!` negation (cannot re-include under excluded parent); global `~/.kiro/settings/kiroignore` + Git global ignore (`core.excludesfile`) in git repos. IDE setting `kiroAgent.agentIgnoreFiles` accepts filename array (e.g. `[".gitignore",".kiroignore"]`, `[]` disables workspace ignore files; table marks IDE workspace `.kiroignore` supported). CLI V3 blocks direct reads and filters content/filename search; Web not supported yet. Available on file/text search and direct reads per surface [K13].
- **Workspace trust:** untrusted workspace does not load `.kiro/workflows/` recipes; hooks/session trust details per permissions workspace-trust docs [K7][K12].
- **Memory/Compaction:** `/docs/memory/` and `/docs/compaction/` exist; memory file format/storage not documented → **UNVERIFIED** [K14].

---

## 9. Plugins / extension bundles (Powers)

- **Powers** are Kiro's plugin bundles; follow **Agent Plugins specification** (agent-plugins.org) and activate dynamically by keywords in conversation [K9]:

```text
my-power/
├── plugin.json          # Required manifest (identifies power, declares activation keywords)
├── skills/              # Agent Skills
│   └── setup/
│       ├── SKILL.md
│       └── references/
└── mcp.json             # MCP server configuration (optional)
```

- Legacy `POWER.md`-based powers continue to work; new powers should use Agent Plugins format [K9].
- Location `~/.kiro/powers/` (global only; no project-scope powers) [K8]. Install from kiro.dev/powers marketplace or GitHub URL; created via Power Builder [K9].
- Activation: Kiro evaluates installed powers, loads only relevant ones (dynamically loads MCP tools on demand); `kiro_powers` tool in IDE and Web (not CLI V3 per tools table); agents set `includePowers` [K9][K11][K5].
- `plugin.json` field-by-field schema not republished on Kiro powers page → **UNVERIFIED here**; follows Agent Plugins spec https://agent-plugins.org/ and https://kiro.dev/docs/powers/create/.
- Cloud-synced powers: upload via Configuration Sync / manage under Agent Config > Powers & MCP in Kiro Web; bundled MCP stays attached to power, not merged into project `.kiro/settings/mcp.json` [K9].
- Kiro "extensions" (VS Code extensions) are editor extensions, not agent bundles [K8].

---

## Tool names / model names referenced inside artifacts

**Built-in tool IDs** [K11]: `read_file`, `list_directory`, `file_search`, `grep_search`, `code` (CLI), `fs_write`, `fs_append`, `str_replace`, `delete_file`, `execute_bash` / `execute_pwsh`, `control_bash_process`/`control_pwsh_process` (IDE), `get_process_output`, `list_processes`, `job_list`/`job_cancel` (CLI V3), `remote_web_search` (shown as `web_search`), `web_fetch`, `invoke_sub_agent`, `disclose_context`, `introspect`, `knowledge` (CLI, experimental), `createHook`, `kiro_powers`, `read_code` (IDE), `send_message` (workflow steps), `validate_workflow`. CLI 2.x legacy names: `session`, `tool_search`, `thinking`, `use_aws`/`aws`, `delegate`, `task`/`todo`/`todo_list`, `goal`; migrations map `fs_read`→`read`, `glob`→`file_search`, `grep`→`grep_search`, `write`→`fs_write`, `shell`/`execute_cmd`→`execute_bash`.

**Category tags** [K11]: `read` (read_file, list_directory, file_search, grep_search, code, tool_search (V2), introspect), `write` (fs_write, fs_append, str_replace, delete_file, code), `shell`, `web` (web_fetch, remote_web_search), `subagent`, `spec`, `context`; special selectors `@builtin`, `@mcp`, `@powers`, `@<server>`, `@<server>/<tool>`, `subagent/<agent>`, `*`.

**Permissions capabilities** [K5][K12]: `fs_read`, `fs_write`, `shell`, `web_fetch`, `web_search`, `mcp`, `subagent`, `skill`, `power`, `context`, `diagnostics`, `sandbox_network`, meta `all`, `builtin`, `filesystem`.

**Hook matchers** [K3]: built-in IDs (`read_file`, `execute_bash`, `execute_pwsh`, `fs_write`, `fs_append`, `str_replace`, `delete_file`), tags (`read`, `write`, `shell`, `web`, `spec`, `context`), `@mcp`, `@powers`, `@builtin`, `@<server>`, `@<server>/<tool>`, wildcards `*`/`?`, regex; MCP event tool IDs sanitized `mcp_<server>_<tool>`.

**Model names:** agent `model` and workflow `modelId` (e.g. `claude-sonnet-4.6`, `auto` to inherit) must come from Kiro model service; `/model` lists; workflow `modelId`/`effortLevel` resolution order step override > workflow default > parent session > step agent default; unsupported effort reconciled to model default; unknown model passes validation with warning then fails first model call with no fallback [K5][K7]. Workflow agents `wf-*` and `semantic_reviewer` are agent identifiers, not models. Specs: `.kiro/specs/<feature>/requirements.md|bugfix.md`, `design.md`, `tasks.md`; EARS notation and `_Requirements: N_` traceability; three-phase workflow with review gates; Quick Spec generates all three in one pass; task dependency graph executes in parallel waves, optional `*` subtasks don't block parent; surface matrix supports specs/parallel execution on IDE/CLI/Web/Mobile, Analyze Requirements IDE+CLI, Correctness IDE-only [K2].

---

## Conversion notes (what is lossy)

**From Kiro → other harnesses**
- Steering `inclusion`: `always` → always-on rule; `fileMatch` (+ `fileMatchPattern` string or array) → Cline `paths:` array (good fit), Windsurf/Devin `trigger: glob` + single `globs` (split arrays or brace-expand), Roo (no path-conditional rules → mode rules or inline), Aider/Zed (inline). `manual` → Windsurf `manual` or slash command/skill; Cline/Roo/Aider have no manual-rule concept. `auto` (`name` + `description`) → Windsurf/Devin `model_decision` + `description`; Claude-style agent-decided rules; `name` lost outside Kiro.
- `#[[file:...]]` / `#[[file:...:line]]` / `#[[file:...:start-end]]` / `#[[folder:...]]` references Kiro-only; inline or rewrite as markdown links.
- AGENTS.md native to most other harnesses (Cline, Devin, Roo root-only, Zed, Aider via config, Cursor); Kiro also loads nested AGENTS.md and `~/.kiro/steering/AGENTS.md`.
- Custom agents: `tools` selectors/tags, `excludedTools`, `permissions.rules` (capability/match/effect/exclude), `resources` (`file://`, `skill://`, `knowledgeBase`), `includeMcpJson`, inline `hooks`, `model` map partially to Devin subagent (`allowed-tools` restrict list, `model`), Cline agent profile (`tools`, `skills`, `providerId`/`modelId`, `maxIterations` [format UNVERIFIED]), Windsurf/Devin (no fileRegex, no permissions block), Roo custom modes (`groups` only; no per-capability allow/ask/deny). `knowledgeBase`, `includeMcpJson`/`includePowers` Kiro-only → lossy.
- Specs (`.kiro/specs/<feature>/requirements.md|bugfix.md, design.md, tasks.md` with EARS + traceability, parallel waves, Quick Spec) have no target equivalent; map to planning docs/commands/skills with loss of task status/parallel waves/review gates.
- CLI prompts (`.kiro/prompts/`) use `${1}`–`${10}`, `$ARGUMENTS`, `${@}` → Cline workflows have no placeholders; Roo commands only `argument-hint` (no substitution); Devin skills `argument-hint` (substitution undocumented); Zed skills no arguments.
- Kiro Workflows (`.workflow.json|yaml`, steps/parallel/repeat/watch/include, 50-step/8-depth limits, `{{...}}` templates, stop conditions, watch handlers) have no analog elsewhere; convert to skills/commands or target-native orchestration, losing graph semantics.
- Hooks `.kiro/hooks/*.json` (`version:"v1"`, PascalCase triggers, `action.type` command|agent, exit 2/JSON decisions, `confirm`) must be re-authored for Devin/Cline/Claude; event names/matcher syntax differ (`mcp_<server>_<tool>` vs `mcp__server__tool`). Hooks from other harnesses are not auto-imported by Kiro.
- Powers (plugin.json + skills + mcp.json, keyword activation) close to Devin plugins but manifest/activation semantics differ; Agent Plugins spec common ground partial.
- Skills: Kiro follows Agent Skills; extras: MCP-served skills (`mcp/server::skill`), 30,000-char full-load behavior, `skill://` resources. Cross-agent `.agents/skills/` shared with Zed/Cline/Roo/Devin.
- Project permissions live outside repo (`~/.kiro/workspace-roots/<hash>/permissions.yaml`) → cannot export as repo file; preserve deny-overrides (no allow-wins merging).
- Steering size warnings (>40k single / >100k total) should drive splitting converted rules into `auto`/skills.

**Into Kiro from other harnesses**
- Cline `paths:` arrays ↔ Kiro `fileMatchPattern`; Windsurf `globs` single string; `model_decision` ↔ `auto` (requires `name` + `description`); Windsurf `manual` ↔ `inclusion: manual`; manual steering is both context file and slash command.
- Devin skill fields (`allowed-tools` list auto-approve, `permissions`, `triggers`, `subagent`, `agent`, `model`, `argument-hint`) not in Kiro documented skill schema → dropped (use Kiro custom agent for tool restrictions/model).
- Roo custom modes / Cline agent profiles / Devin subagents → Kiro custom agents (`.kiro/agents/*.md`): prompt → body, description → `description`, tool groups expand to Kiro tags/tool IDs, `fileRegex` → `permissions.rules` `fs_write` match globs (regex→glob semantics differ), model → `model` (must be valid Kiro model).
- Devin/Cline hooks → rewrite into Kiro hook JSON.
- MCP: Kiro merges workspace+user and supports per-agent `mcpServers`; field differences `autoApprove` (Kiro/Cline) vs `alwaysAllow` (Roo); remote uses `url` directly (no `type`/`transport` required in Kiro files; agent `mcpServers` accepts CLI `type:"http"` only); OAuth block/issuer/mode Kiro-specific; `requestTimeout` in ms; env expansion `${VAR}` requires approved vars in IDE.
- Scope availability: Web/Mobile see project scope only; global `~/.kiro/` artifacts silently don't apply in cloud unless Configuration Sync; warn when converting global artifacts for cloud.
- Skills precedence ambiguity / custom-agent inheritance conflict: avoid same-name collisions and explicitly declare agent `resources` when portability matters.
- CLI version sensitivity: V1/V2 auto-load only `always` steering; 2.x agent hooks legacy camelCase (`/upgrade-agent`); V3 adds `/config`, `.kiro/hooks/` files, full inclusion modes.
