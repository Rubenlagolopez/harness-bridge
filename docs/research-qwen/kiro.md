# Kiro — customization artifacts research

> Researched 2026-12-17 by the qwen subagent. All claims cite official docs (kiro.dev/docs) unless marked UNVERIFIED. Kiro is AWS's agentic IDE with multiple surfaces: IDE 1.x, CLI (V3 current, 2.x/1.x legacy), Web, Mobile, and Crew.

## Overview & doc URLs

- Docs root: https://kiro.dev/docs/ . Key pages consulted:
  - https://kiro.dev/docs/configuration/ (Configuration scopes — **master file-path table**; page updated 2026-11-12)
  - https://kiro.dev/docs/steering/ (steering files, inclusion modes)
  - https://kiro.dev/docs/specs/ (Specs; page updated 2026-12-15), /docs/specs/feature-specs/, /docs/specs/quick-spec/
  - https://kiro.dev/docs/custom-agents/, https://kiro.dev/docs/mcp/configuration/, https://kiro.dev/docs/hooks/, /docs/hooks/types
  - https://kiro.dev/docs/workflows/, https://kiro.dev/docs/skills/, https://kiro.dev/docs/powers/
- Three configuration scopes (https://kiro.dev/docs/configuration/):
  1. **Global** — `~/.kiro/` (all projects; IDE + CLI only)
  2. **Project** — `<project-root>/.kiro/` (IDE + CLI + Web + Mobile)
  3. **Agent** — `.kiro/agents/` or `~/.kiro/agents/` (per-agent embedded config)
- `KIRO_HOME` env var overrides the global dir (absolute path only; relative paths, filesystem root, home dir, or ancestors are ignored → falls back to `~/.kiro`). V3 stores global config, sign-ins, sessions, agent state there; existing MCP sign-ins copied once. (same)
- Cloud configuration (opt-in): Kiro Web **Configuration Sync** uploads supported `.kiro` folders for cloud sessions; optional "Apply your cloud configuration to local sessions" makes new local CLI sessions load cloud Steering/agents/Skills/Powers/Hooks (never writes to local `.kiro`). (same)
- `/config` slash command (V3 only) inspects a session's configuration: categories = agents, MCP servers, Powers, Steering, Skills, Hooks; Source labels `local` / `cloud` / `local + cloud`. (same)
- Web and Mobile read **project config only** from cloned repos (steering, skills, mcp.json, agents for sub-agent delegation, hooks); no global `~/.kiro/` (no local filesystem). (same)

### Master file-path table (official, https://kiro.dev/docs/configuration/)

| Configuration | Global scope | Project scope |
|---|---|---|
| MCP servers | `~/.kiro/settings/mcp.json` | `.kiro/settings/mcp.json` |
| Permissions | `~/.kiro/settings/permissions.yaml` | `~/.kiro/workspace-roots/<hash>/permissions.yaml` (per-user, **outside the repo**) |
| Local command sandbox | `~/.kiro/settings/sandbox.json` | `.kiro/settings/sandbox.json` |
| Custom agents | `~/.kiro/agents/` | `.kiro/agents/` |
| Steering | `~/.kiro/steering/` | `.kiro/steering/` |
| Skills | `~/.kiro/skills/` | `.kiro/skills/` |
| Hooks | `~/.kiro/hooks/` | `.kiro/hooks/` |
| Powers | `~/.kiro/powers/` | — (global only) |
| Specs | — | `.kiro/specs/` |
| Workflows | `~/.kiro/workflows/` | `.kiro/workflows/` |
| Settings (CLI) | `~/.kiro/settings/cli.json` | — |

Conflict resolution (same page): MCP = Agent > Project > Global; Permissions = **deny wins regardless of scope** (deny-overrides); Sandbox = global policy is a floor (project can enable/tighten, never weaken); Custom agents = Project > Global (same-name: project wins **with warning**); Steering/Skills/Hooks = **all scopes merged** (not overridden); Workflows = Project > Global > synchronized account recipes > bundled recipes (an invalid higher-priority recipe does not hide a valid lower-priority one).

Agent-scope embedding (same page): MCP via `mcpServers` field or `includeMcpJson`; Permissions via `permissions` field; Steering & Skills via `resources` field; Hooks via `hooks` field (**CLI only**); Powers via `includePowers` field. Specs and CLI settings are not agent-embeddable.

---

## 1. Instruction / memory files (Steering)

### Locations
- Project: `.kiro/steering/*.md` — Workspace scope.
- Global: `~/.kiro/steering/*.md`.
- Both scopes are **merged, not overridden** (https://kiro.dev/docs/configuration/).
- (https://kiro.dev/docs/steering/)

### Format
Markdown with **optional YAML frontmatter that must be the first content in the file** (https://kiro.dev/docs/steering/).

Frontmatter fields:

| Field | Values | Meaning |
|---|---|---|
| `inclusion` | `always` (default), `fileMatch`, `manual`, `auto` | Activation mode |
| `fileMatchPattern` | string **or array** of glob patterns | Used with `inclusion: fileMatch` |
| `name` | string | Required with `inclusion: auto` |
| `description` | string | Required with `inclusion: auto`; shown to the agent for on-demand loading |

Activation semantics (https://kiro.dev/docs/steering/):
- `always` — full content in context every session.
- `fileMatch` — content included when working with files matching `fileMatchPattern`.
- `manual` — excluded from automatic context; user invokes it with `#file-name`; **manual files also run as `/<filename>` slash commands** (same page).
- `auto` — agent decides based on `name` + `description` (equivalent of Windsurf `model_decision` / Cursor agent-requested).

Example (official steering docs):
```markdown
---
inclusion: fileMatch
fileMatchPattern: ["src/**/*.ts", "tests/**/*.ts"]
---

# TypeScript conventions
...
```

### AGENTS.md support
- `AGENTS.md` is supported at the **workspace root** or in `~/.kiro/steering/`; it is **always included** and does not use inclusion modes (no frontmatter). (https://kiro.dev/docs/steering/)

### Legacy foundation files
- The steering docs describe the historical Q Developer "foundation" files `product.md`, `tech.md`, `structure.md` as steering content (same page). Current status as default scaffolding: UNVERIFIED (page presents them in the context of steering generally).

### Memories
- A Memory feature exists (https://kiro.dev/docs/memory/ in the docs nav) plus Compaction (/docs/compaction/). **Auto-memory artifact format/storage: not fetched → UNVERIFIED.** No documented user-editable memory file.

### Surface caveats
- CLI V1/V2 auto-load **only `inclusion: always`** steering files; V3 behavior is the full inclusion-mode set (https://kiro.dev/docs/steering/). Bridge must know the target CLI version.

## 2. Scoped / conditional rules

- Covered entirely by steering `inclusion: fileMatch` + `fileMatchPattern` (§1). There is no separate scoped-rules artifact.
- Glob patterns: string or array accepted (https://kiro.dev/docs/steering/).

## 3. Skills (Agent Skills standard)

- Kiro implements the **Agent Skills** standard (agentskills.io): skill = directory with `SKILL.md` (https://kiro.dev/docs/skills/).
- Locations: `.kiro/skills/` (**all surfaces** incl. Web/Mobile) and `~/.kiro/skills/` (IDE + CLI) (https://kiro.dev/docs/configuration/).
- Precedence: the Skills page states workspace skills win on same-name conflicts; the Configuration-scopes table says "Skills: all scopes merged". Reconciliation of same-name behavior: **UNVERIFIED** (cite both: https://kiro.dev/docs/skills/, https://kiro.dev/docs/configuration/).
- Invocation: `/skill-name` slash command; agent also auto-invokes on description match (https://kiro.dev/docs/skills/).
- Frontmatter fields beyond `name`/`description` (license, compatibility, metadata, allowed-tools): not documented for Kiro → not supported/documented.
- Agents can embed skills via the `resources` field using `skill://` URIs (https://kiro.dev/docs/custom-agents/, https://kiro.dev/docs/configuration/).
- Skills can also be bundled inside **Powers** (§9).

## 4. Slash commands / Workflows (recipes)

### Custom workflows
- Locations: `.kiro/workflows/` (project) + `~/.kiro/workflows/` (global) (https://kiro.dev/docs/configuration/).
- Format: **JSON or YAML** "recipe" files describing an agent-step graph: steps, handoffs between agents, branch/join, loop, wait nodes (https://kiro.dev/docs/workflows/).
- Input declarations exist for recipes (parameterized runs), but the exact schema for inputs was not captured → **UNVERIFIED** (https://kiro.dev/docs/workflows/).
- Precedence: Project > Global > synchronized account recipes > bundled recipes; invalid higher-priority recipe doesn't shadow a valid lower one (https://kiro.dev/docs/configuration/).
- Bundled recipes: `investigate`, `feature-pipeline`, `publish-pr` (https://kiro.dev/docs/workflows/).
- CLI invocation: `/workflow run` (same page). IDE setting `kiroAgent.workflows.enabled` gates the feature (same page).
- Web: upload single recipe via **Agent Config > Workflows**; or import a whole `.kiro/workflows/` folder via Configuration Sync (https://kiro.dev/docs/configuration/).

### Slash-command-like artifacts
- Manual steering files double as `/<filename>` slash commands (§1) — Kiro's simplest "custom command" mechanism.
- Built-in slash commands: https://kiro.dev/docs/reference/slash-commands/ (not fetched in depth).
- No argument-placeholder convention (`$ARGUMENTS` etc.) documented for steering/manual commands → Not documented.

## 5. Subagents / custom agents

- Locations: `.kiro/agents/<name>.json` **or** `<name>.md` (workspace; nested subdirectories OK) and `~/.kiro/agents/` (global) (https://kiro.dev/docs/custom-agents/, https://kiro.dev/docs/configuration/).
- Precedence: Project > Global; same-name → project wins with a warning (https://kiro.dev/docs/configuration/).
- Fields (https://kiro.dev/docs/custom-agents/):

| Field | Meaning |
|---|---|
| `name`, `description` | Identity; description used for delegation/selection |
| `tools`, `excludedTools` | Built-in tool allow/deny lists |
| `includeMcpJson` | Pull in workspace/global MCP config |
| `includePowers` | Include bundled Powers (skills + MCP) |
| `resources` | Attached context files (`file://`) and skills (`skill://`) |
| `permissions` | `rules: [{capability, match, effect}]` agent-scoped permissions |
| `prompt` | System-prompt/persona body (Markdown files use the body; JSON uses this field) |
| `model` | Model choice for the agent |
| `welcomeMessage` | Greeting shown on activation |
| `hooks` | Inline hooks array (name/trigger/matcher/action) — **CLI only** |

- Legacy CLI 2.x agents used camelCase-object hooks; migration via `/upgrade-agent` (https://kiro.dev/docs/custom-agents/, https://kiro.dev/docs/cli/v3/).
- Web/Mobile use project custom agents for sub-agent delegation (https://kiro.dev/docs/configuration/).

## 6. MCP server config

- Files: `.kiro/settings/mcp.json` (workspace) + `~/.kiro/settings/mcp.json` (user). **Merged**; workspace wins on same server name (https://kiro.dev/docs/mcp/configuration/).
- Loading priority: **agent config > workspace > global** (agents embed via `mcpServers` field or `includeMcpJson`) (https://kiro.dev/docs/configuration/, https://kiro.dev/docs/mcp/configuration/).
- Root key: `mcpServers` (https://kiro.dev/docs/mcp/configuration/).
- Local (stdio) fields: `command`, `args`, `env`, `disabled`, `autoApprove` (`"*"` = all tools), `disabledTools`, `requestTimeout`.
- Remote fields: `url`, `headers`, `env`, `oauth`, `oauthScopes`, `disabled`, `autoApprove`, `disabledTools`, `requestTimeout` (same page).
- `${VAR}` expansion in values requires the variable to be approved via "Mcp Approved Env Vars" (same page).
- `identityProvider` block: **user-level config only** (enterprise IdC integration) (same page).
- Hot reload: Kiro watches `.kiro/agents` and mcp.json for changes (same page).

## 7. Hooks

- Files: `.kiro/hooks/<id>.json` (project) + `~/.kiro/hooks/` (global); merged across scopes; agents may define inline hooks (CLI only) (https://kiro.dev/docs/hooks/, https://kiro.dev/docs/configuration/).
- Schema (https://kiro.dev/docs/hooks/):
```json
{
  "version": "v1",
  "hooks": [
    {
      "name": "my-hook",
      "description": "optional",
      "trigger": "PromptSubmit",
      "matcher": "@mcp/github/*",
      "action": { "type": "command", "...": "..." }
    }
  ]
}
```
  - `trigger` is PascalCase; `action.type` is `command` or `agent` among others (https://kiro.dev/docs/hooks/types).
- Triggers documented (https://kiro.dev/docs/hooks/types): PromptSubmit, AgentStop, SubagentStop, SessionStart, AgentSpawn, SessionEnd, PreCompaction, PostCompaction, PreToolUse, PermissionRequest, PostToolUse, FileCreate, FileSave, FileDelete, PreTaskExecution, PostTaskExecution, Manual; legacy `userTriggered` (CLI 2.x).
- Matcher selectors: `@mcp`, `@powers`, `@builtin`, `@<server>`, `@<server>/<tool>`, with `*`/`?` wildcards; MCP tool IDs are sanitized to `mcp_<server>_<tool>` (same page).
- Hooks V3 files live under `.kiro/hooks/` / `~/.kiro/hooks/` (CLI V3) (https://kiro.dev/docs/configuration/).

## 8. Permissions / settings / sandbox / ignore

- **Permissions**: `~/.kiro/settings/permissions.yaml` (global) and `~/.kiro/workspace-roots/<hash>/permissions.yaml` for project scope — note project permissions are stored **per-user outside the repo**, so they are NOT version-controllable (https://kiro.dev/docs/configuration/). Algorithm: **deny-overrides** — a `deny` rule in any scope blocks regardless of `allow` elsewhere (same + https://kiro.dev/docs/permissions/). Agents can add `permissions.rules[{capability, match, effect}]` (https://kiro.dev/docs/custom-agents/).
- **Sandbox**: `~/.kiro/settings/sandbox.json` / `.kiro/settings/sandbox.json`; global policy acts as a floor; project can enable/tighten but never weaken (https://kiro.dev/docs/configuration/, https://kiro.dev/docs/sandbox/).
- **CLI settings**: `~/.kiro/settings/cli.json` (global only) (https://kiro.dev/docs/configuration/); settings reference: https://kiro.dev/docs/reference/settings/.
- **Kiroignore**: a Kiroignore feature exists (gitignore-style) (https://kiro.dev/docs/kiroignore/ in nav); exact filename/path not fetched → **UNVERIFIED** (expected `.kiroignore` at workspace root, by analogy).

## 9. Specs (Kiro-only artifact — no cross-harness equivalent)

- Location: `.kiro/specs/` — **project scope only** (confirmed in the official path table, https://kiro.dev/docs/configuration/). Per-spec subdirectory naming convention (e.g. `.kiro/specs/<feature-name>/`) beyond that root: **UNVERIFIED**.
- Every spec generates three files (https://kiro.dev/docs/specs/):
  - `requirements.md` (Feature Specs: user stories + acceptance criteria) or `bugfix.md` (Bugfix Specs: current/expected/unchanged behavior analysis)
  - `design.md` (architecture, sequence diagrams, implementation considerations)
  - `tasks.md` (discrete trackable tasks with checkboxes/status)
- Three-phase workflow: Requirements/Bug Analysis → Design → Tasks, with review gates (Markdown Review in IDE); **Quick Spec** generates all three in one pass without approval gates (https://kiro.dev/docs/specs/, https://kiro.dev/docs/specs/quick-spec/).
- Task execution: dependency graph → **parallel waves** (Wave 1 = no deps, runs concurrently; Wave N = deps satisfied by earlier waves); sub-tasks marked `*` are optional and don't block parent completion (https://kiro.dev/docs/specs/).
- Surface matrix: Feature/Bugfix/Quick Specs + parallel execution on IDE/CLI/Web/Mobile; Analyze Requirements on IDE+CLI; Correctness (property-based testing) IDE-only; Mobile shows the three files, `bugfix.md` via Web or by asking the agent (https://kiro.dev/docs/specs/).

## 10. Powers (plugin bundles)

- `~/.kiro/powers/` — **global scope only** (https://kiro.dev/docs/configuration/).
- A Power bundles Skills + an optional `mcp.json` under a `plugin.json` manifest; agents include them via `includePowers` (https://kiro.dev/docs/powers/, https://kiro.dev/docs/custom-agents/). Powers are the closest Kiro analog to a plugin bundle.

## Tool / model names referenced in artifacts

- Custom agents: `model` field pins a model; `tools`/`excludedTools` reference built-in tool names (built-in tools list: https://kiro.dev/docs/tools/, https://kiro.dev/docs/reference/built-in-tools/ — not fetched in depth → exact tool-name vocabulary UNVERIFIED).
- Hook matchers reference `@builtin`, `@mcp`, `@powers`, `@<server>` selectors; MCP tool IDs sanitized `mcp_<server>_<tool>` (https://kiro.dev/docs/hooks/types).
- Workflow recipes reference agent names (handoffs) — must match custom agent names (https://kiro.dev/docs/workflows/).

## Conversion notes (what's lossy)

1. **Steering inclusion mapping**: `always`→always-on targets; `fileMatch`→Cline `paths`, Windsurf `trigger: glob`, Roo/Zed/Aider have no equivalent (flatten or encode as mode/profile); `auto`→Windsurf `model_decision`, Cursor description rules; `manual`→`#file`/`/filename` (Zed: skill with `disable-model-invocation`; Roo: nothing; Cline: nothing).
2. **Manual steering = dual artifact**: it is both a context file and a slash command — when converting to a command-only target you lose the ability to `#`-reference it as context.
3. **Project permissions live outside the repo** (`~/.kiro/workspace-roots/<hash>/permissions.yaml`) — exporting repo-committed permission files to Kiro cannot put them in the repo; deny-overrides semantics must be preserved (no "allow wins" merging).
4. **Specs have no equivalent elsewhere**: requirements/design/tasks can degrade to plain Markdown docs, but you lose task status tracking, parallel waves, review gates, and Quick Spec flow.
5. **Workflow recipes are graphs** (steps/handoffs/branch/loop/wait): converting to flat slash-command markdown loses orchestration semantics; converting *from* Claude-Code-style commands to Kiro recipes requires authoring the graph by hand. Input-declaration schema UNVERIFIED — don't auto-generate parameters.
6. **Hooks dialect**: Kiro uses JSON files with `version:"v1"`, PascalCase triggers, and `@`-selector matchers — vs Devin/Claude-style `matcher` strings + command arrays, vs Cline executable files named after events. Tool-ID formats differ (`mcp_<server>_<tool>` here; `mcp__server__tool` in Devin; `mcp:server:tool` in Zed).
7. **MCP field renames**: `autoApprove: ["*"]` (Kiro) vs `alwaysAllow` (Roo) vs `autoApprove` arrays (Cline) vs `permissions.allow/deny/ask` (Devin CLI); Kiro remote uses `url` + `oauth`/`oauthScopes` (no `serverUrl` like legacy Windsurf); `${VAR}` needs env-var approval or it won't expand.
8. **Custom agents ↔ subagents**: `prompt`→system prompt, `tools`/`excludedTools`→allow/deny lists (conceptual mapping to Claude-Code-style `tools:` frontmatter), `model`→model pin, `permissions.rules`→per-agent permissions. Kiro has no `groups`-style fileRegex scoping and no mode-specific rules dirs — mode-flavored content must move into steering or agent prompts.
9. **Scope availability**: Web/Mobile only see project scope; global `~/.kiro/` artifacts silently don't apply in cloud sessions unless Configuration Sync is used. Bridge should warn when converting global artifacts intended for cloud use.
10. **Skills precedence ambiguity** (merge vs workspace-wins) — when syncing skill name collisions into Kiro, avoid same names across scopes rather than relying on either behavior.
11. **CLI version sensitivity**: V1/V2 auto-load only `always` steering; 2.x agent hooks are the legacy camelCase format (`/upgrade-agent`); V3 adds `/config` inspection and `.kiro/hooks/` files.