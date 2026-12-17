# OpenCode (sst) — Artifact Research

> Researched: 2026-12-17. RESEARCH ONLY — no app code.
> Every claim cites an official docs URL. Items that could not be confirmed against a fetched page are marked **UNVERIFIED**.
> Docs base: `https://opencode.ai/docs/<page>`. The current docs generation is "V2"; V1 frontmatter/field names are deprecated (V1 docs live under `opencode.ai/v1/docs/...`).

## Overview & docs consulted

OpenCode is an open-source AI coding agent (TUI/server/GUI). Its customization surface: `AGENTS.md` instruction files, JSON/JSONC config (`opencode.json(c)`), Markdown agents, Markdown commands, Agent-Skills-style skills (with `.claude/skills` and `.agents/skills` compatibility), MCP servers in config, code-based plugins (the only hook mechanism), and ordered permission rules in config.

Pages consulted (all fetched 2026-12-17 unless noted):

| Topic | URL |
| --- | --- |
| Instructions (AGENTS.md; `/docs/rules` redirects here) | https://opencode.ai/docs/instructions |
| Config | https://opencode.ai/docs/config |
| Agents | https://opencode.ai/docs/agents |
| Commands | https://opencode.ai/docs/commands |
| Skills | https://opencode.ai/docs/skills |
| MCP servers | https://opencode.ai/docs/mcp-servers |
| Permissions | https://opencode.ai/docs/permissions |
| Plugins (overview) | https://opencode.ai/docs/plugins |
| Plugins — packaging/loading | https://opencode.ai/docs/build/plugins |
| Plugins — server part (lifecycle hooks) | https://opencode.ai/docs/build/plugins/server |

Notable recent changes:

- **V2 is current**: V1 agent frontmatter fields (`temperature`, `top_p`, `prompt`, `permission`, `tools`, `disable`, `maxSteps`) are deprecated; V1 permission names (`permission`/`bash`/`task`) replaced by `permissions`/`shell`/`subagent`. (https://opencode.ai/docs/agents, https://opencode.ai/docs/permissions)
- Command frontmatter `subtask` is a deprecated alias for `subagent`. (https://opencode.ai/docs/commands)
- Agent `request` frontmatter (headers/body) is preserved but **not sent** by the V2 runner (warning emitted). (https://opencode.ai/docs/agents)

---

## 1. Instructions (`AGENTS.md`)

### File locations (project + global)

| Scope | Path |
| --- | --- |
| Global | `~/.config/opencode/AGENTS.md` |
| Project | `AGENTS.md` files in the workspace and ancestor directories; nested ones discovered on demand |
| CLAUDE.md fallback | Per-directory `CLAUDE.md` is used when no `AGENTS.md` exists in that directory; global fallback `~/.claude/CLAUDE.md` only if there is no global `AGENTS.md` |

Source: https://opencode.ai/docs/instructions

### Filename conventions

- Fixed name `AGENTS.md` (plus the `CLAUDE.md` fallback). Plain Markdown, **no frontmatter**.
- Config `instructions` array adds extra instruction files: relative paths/globs (searched from the workspace up to the project root), `~/…`, absolute paths, or `http(s)` URLs (5s timeout). They load **after** AGENTS.md content, in listed order. (https://opencode.ai/docs/instructions)

### Format / schema

None (free-form Markdown). (https://opencode.ai/docs/instructions)

### Minimal example

```markdown
# AGENTS.md

- Run `bun test` after changes.
- Keep diffs minimal; never reformat unrelated code.
```

### Precedence / merge rules

- Files load global → farthest ancestor → workspace root, **combined** (no conflict resolution); later (closer) content appears after earlier content. Nested AGENTS.md files are discovered on demand when working in those directories. (https://opencode.ai/docs/instructions)
- Env flags: `OPENCODE_DISABLE_PROJECT_CONFIG=1`, `OPENCODE_DISABLE_CLAUDE_CODE_PROMPT=1`, `OPENCODE_DISABLE_CLAUDE_CODE=1`. (https://opencode.ai/docs/instructions)

### Argument placeholders

None documented. **Not supported.**

### Size limits

None documented. **Not documented.**

### Tool/model names

None — free text. Mapping: Claude Code `CLAUDE.md`, Codex `AGENTS.md`.

---

## 2. Rules

**Not supported as a distinct artifact.** OpenCode has no path-scoped "rules" files. Nearest equivalents:

- Path-conditional context: no documented mechanism (UNVERIFIED absence beyond the instructions page — the instructions page documents no path-gating).
- Behavioral constraints: `permissions` rules (§8) and `policies`. (https://opencode.ai/docs/permissions)

Mapping: Claude Code `.claude/rules` → fold into AGENTS.md (lossy); Codex `.rules` are command-permission rules, closer to §8.

---

## 3. Skills

### File locations

| Scope | Location |
| --- | --- |
| Global (native) | `~/.config/opencode/skills` |
| Project (native) | `.opencode/skills` |
| Global compatibility | `~/.claude/skills`, `~/.agents/skills` |
| Project compatibility | `.claude/skills`, `.agents/skills` |
| Extra sources | `skills` array in any `opencode.json(c)`: local dirs, `~/…`, absolute, or HTTP catalog URLs |

For project sources OpenCode searches from the current directory to the filesystem root and includes matching directories at every level. (https://opencode.ai/docs/skills)

### Filename conventions

- Each source contains either root-level `*.md` files (`skills/review.md` → ID `review`) or `<dir>/SKILL.md` directories. `SKILL.md` files may nest in grouping dirs up to **six directories** below the source root; hidden files and `node_modules` are skipped. A directory containing `SKILL.md` is one skill (no further scanning inside). (https://opencode.ai/docs/skills)
- **ID comes from the path**, exact and case-sensitive; frontmatter `name` is only a display label. Portable recommendation (not enforced in V2): lowercase kebab-case, 1–64 chars, `^[a-z0-9]+(-[a-z0-9]+)*$`. (https://opencode.ai/docs/skills)

### Format / frontmatter fields

All frontmatter is **optional** at runtime. Verified fields: (https://opencode.ai/docs/skills)

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string | Display name; defaults to the path-derived ID |
| `description` | string | Summary shown to the model; skills without one are **not advertised** |
| `metadata.opencode/autoinvoke` | bool | `false` omits the skill from the model's available list (still loadable explicitly by ID) |
| `disable-model-invocation` | bool | `true` = same effect as `opencode/autoinvoke: false`; when both set, **`opencode/autoinvoke` wins** |
| `license`, `compatibility` | — | Portability fields accepted by V2 but **not interpreted** |

HTTP catalog entries (`index.json`): `skills[]` with `name`, `version`, `files[]`; files downloaded from `<base-url>/<name>/<file>`; paths must be safe, relative, same-origin; bump `version` to refresh cache. (https://opencode.ai/docs/skills)

### Minimal example

```markdown
---
name: Git Release
description: Prepare release notes, version bumps, and GitHub releases
---

## Workflow
1. Read `references/release-policy.md`.
2. Propose the version bump before changing files.
```

### Precedence / merge rules

Sources registered **lower → higher** precedence (later wins on ID collision): (https://opencode.ai/docs/skills)

1. Built-in skills
2. `.claude/skills` (global first, then farthest ancestor → CWD)
3. `.agents/skills` (same order)
4. `~/.config/opencode/skills`
5. Project `.opencode/skills` (farthest ancestor → CWD)
6. Explicit `skills` config entries (config priority + array order)

`skills` arrays are **combined, not replaced**, across all discovered config files. (https://opencode.ai/docs/skills)

### Argument placeholders

None documented for skill bodies. **Not supported** (commands have `$ARGUMENTS` — §4).

### Size limits

No documented max description length in V2 (explicitly stated as not enforced). Search depth capped at six directories. (https://opencode.ai/docs/skills)

### Loading / tool names

At each model step OpenCode lists permitted skills (ID, name, description only). The model loads a skill via the `skill` tool with its exact ID; loading adds the body, the skill's base dir, and up to 10 sample file paths. `@skill-id` loads manually. Permission action `skill` with resource = skill ID. MCP-provided skills appear as `<server>:<skill>` via the `io.modelcontextprotocol/skills` extension. (https://opencode.ai/docs/skills)

---

## 4. Commands

### File locations

| Scope | Path |
| --- | --- |
| Global | `~/.config/opencode/commands/*.md` |
| Project | `.opencode/commands/*.md` |
| Legacy | `command/` (singular) directories are also discovered |

Nested paths become nested commands (`.opencode/commands/team/review.md` → `/team/review`). Project overrides global; changes live-reload. (https://opencode.ai/docs/commands)

### Filename conventions

Any `.md` filename; the path relative to `commands/` becomes the `/command` name. (https://opencode.ai/docs/commands)

### Format / frontmatter fields

| Field | Type | Meaning |
| --- | --- | --- |
| `description` | string | Shown in the command menu |
| `agent` | string | Agent that runs the command |
| `model` | string | Model override (`provider/model`) |
| `subagent` | bool | Run as a subagent task; `subtask` is a **deprecated alias**; if both present, `subagent` wins |

Body = prompt template. JSON bodies require a `template` key (per commands page note — verified earlier in session; treat exact JSON-detail as UNVERIFIED). (https://opencode.ai/docs/commands)

### Minimal example

```markdown
---
description: Review staged changes
agent: plan
---
Review the staged diff for $ARGUMENTS and list risks.
```

### Argument placeholders

| Placeholder | Meaning |
| --- | --- |
| `$ARGUMENTS` | All arguments |
| `$1`…`$N` | Positional; quotes group arguments; highest index consumes the rest; missing = empty string |

If no placeholders appear, arguments are appended after a blank line (fallback). `` !`shell command` `` blocks run **before** submission (placeholders expand first; they run outside the permission flow). `@path` references are **not** expanded in commands. (https://opencode.ai/docs/commands)

### Precedence / merge

Project commands override global commands of the same name. (https://opencode.ai/docs/commands)

### Size limits

None documented. **Not documented.**

### Mapping

Closest analogue: Claude Code legacy `.claude/commands/*.md` (also `$ARGUMENTS`/`$N`); Codex deprecated `~/.codex/prompts/*.md` (adds named `KEY=value` args + `$$` escape — OpenCode has neither).

---

## 5. Agents

### File locations

| Scope | Path |
| --- | --- |
| Global | `~/.config/opencode/agents/<name>.md` |
| Project | `.opencode/agents/<name>.md` |
| System | `agents/` in the system config dir |

A nested path contributes to the ID (`agents/team/reviewer.md` → agent ID `team/reviewer`). Optional frontmatter `name` overrides the ID-derived name. (https://opencode.ai/docs/agents)

### Format / frontmatter fields (= config entry fields)

| Field | Type | Meaning |
| --- | --- | --- |
| `description` | string | When to use the agent |
| `mode` | `primary` \| `subagent` \| `all` | Default `primary` |
| `model` | string or object | `provider/model#variant` or `{providerID, model, variant}` |
| `permissions` | rule array | Agent-scoped permission rules (§8) |
| `steps` | number | Step cap (UNVERIFIED exact semantics) |
| `hidden` | bool | Hide from picker |
| `color` | string | `#hex` UI color |
| `disabled` | bool | Disable the agent |
| `request` | object | `{headers, body}` — preserved but **NOT sent** in the V2 runner (warning) |

Body = system prompt. Built-ins: `build`, `plan`, `general`, `explore` (+ hidden `compaction`, `title`, `summary`). (https://opencode.ai/docs/agents)

Deprecated V1 fields (do not use): `temperature`, `top_p`, `prompt`, `permission`, `tools`, `disable`, `maxSteps`. (https://opencode.ai/docs/agents)

### Minimal example

```markdown
---
description: Reviews code without changing it
mode: subagent
model: anthropic/claude-sonnet-4-5
permissions:
  - { action: "edit", resource: "*", effect: "deny" }
---
You are a strict reviewer. Report findings; never edit files.
```

### Precedence / merge rules

Config merge for agents: scalars replace, maps merge by key, `permissions` **append** (global permissions come before agent rules). (https://opencode.ai/docs/agents, https://opencode.ai/docs/permissions)

### Argument placeholders

None. **Not supported.**

### Size limits

None documented. **Not documented.**

---

## 6. MCP servers

### Location

`mcp.servers.<name>` inside `opencode.json(c)` (any config layer; higher-precedence config **replaces the whole server object** — no field-level merge). (https://opencode.ai/docs/mcp-servers)

### Schema

Local servers: (https://opencode.ai/docs/mcp-servers)

| Field | Type | Meaning |
| --- | --- | --- |
| `type` | `"local"` | Required discriminator |
| `command` | string[] | Executable + args |
| `cwd` | string | Working directory |
| `environment` | object | Env vars |
| `disabled` | bool | Disable without removing |
| `codemode` | bool | Default `true` |
| `timeout` | number | Execution timeout |
| `protocol` | `auto` \| `legacy` \| `2026-07-28` | MCP protocol pin |
| `pool` | bool | Default `false` |

Remote servers: `type: "remote"`, `url`, `headers`, `oauth` (`false` or `{client_id, client_secret, scope, callback_port, redirect_uri, auth_server_metadata_url}`), `disabled`, `codemode`, `timeout`, `protocol`, `pool` (default `true`). (https://opencode.ai/docs/mcp-servers)

Top-level `mcp.timeout`: `{startup: 30s, catalog: 30s, execution: 12h}` defaults. (https://opencode.ai/docs/mcp-servers)

### Minimal example

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "context7": {
        "type": "local",
        "command": ["npx", "-y", "@upstash/context7-mcp"]
      }
    }
  }
}
```

### Naming / CLI

Tool names are `<server>_<tool>` (normalized; non-`[A-Za-z0-9_-]` → `_`). MCP prompts become `/server:prompt` commands. CLI: `opencode mcp add`, `list`, `auth`, `logout`. (https://opencode.ai/docs/mcp-servers)

### Argument placeholders

None documented (permissions actions for MCP tools use `<server>_<tool>` with resource `*`). **Not supported.**

### Size limits

Timeouts only (above). **No size limits documented.**

---

## 7. Hooks

**No declarative hooks file exists.** Lifecycle interception is done exclusively in plugin code (TypeScript/JS). (https://opencode.ai/docs/build/plugins/server)

### Mechanism

`Plugin.define({ id, setup(ctx) })` from `@opencode/plugin`; `ctx` exposes domains with `.hook(name, handler)`; multiple plugins can register the same hook and run in plugin order; registrations are disposable. (https://opencode.ai/docs/build/plugins/server)

### Verified hook names (from the server plugin docs)

| Domain | Hooks |
| --- | --- |
| `ctx.session.hook` | `prompt` (admission; mutable draft: text/files/agents/skills/metadata/delivery), `context` (agent-loop model requests), `compaction`, `generate`, `title`, `fork`, `http.request`, `http.response`, `retry`, `experimental.ws.receive`, `experimental.model.resolve` |
| `ctx.permission.hook` | `evaluate` |
| `ctx.tool.hook` | `execute.before`, `execute.after` |
| `ctx.shell.hook` | `create.before` |
| `ctx.experimental.push.hook` | `send` |

Additionally `ctx.event.subscribe({types})` streams the public event bus (typed; unknown types ignored with a warning). (https://opencode.ai/docs/build/plugins/server)

### Minimal example

```ts
import { Plugin } from "@opencode/plugin"

export default Plugin.define({
  id: "policy",
  async setup(ctx) {
    const reg = await ctx.tool.hook("execute.before", async (event) => {
      // inspect/modify tool execution
    })
    return () => reg.dispose()
  },
})
```

### Mapping

- Claude Code / Codex declarative JSON hooks (settings `hooks` map) have **no OpenCode file equivalent** — conversion requires writing a plugin that maps events to `ctx.*.hook` calls (lossy: event names and I/O contracts differ; OpenCode hooks are in-process functions, not subprocesses with stdin/stdout JSON).
- Closest semantic pairs: `PreToolUse` ≈ `tool.execute.before`; `UserPromptSubmit` ≈ `session.hook("prompt")`; `PostToolUse` ≈ `tool.execute.after`; `SessionStart`/`SessionEnd` ≈ plugin `setup`/cleanup + event stream. (conceptual mapping, UNVERIFIED as exact equivalents)

---

## 8. Permissions / Settings

### Config files

- Filenames: `opencode.json` or `opencode.jsonc` (JSON/JSONC), `$schema`: `https://opencode.ai/config.json`. (https://opencode.ai/docs/config)
- Locations: system (`/etc/opencode`, `/Library/Application Support/opencode`, `%ProgramData%\opencode`, MDM/registry), global `~/.config/opencode/`, project `opencode.json(c)` or `.opencode/opencode.json(c)`.
- Precedence (low → high): global < project direct (farthest → closest) < `.opencode` dirs < system; managed highest. (https://opencode.ai/docs/config)
- Substitutions anywhere in config: `{env:NAME}`, `{file:path}` (missing file → empty string). (https://opencode.ai/docs/config)

### Permissions schema (V2)

Ordered rule array; **last match wins**; no match → `ask`. (https://opencode.ai/docs/permissions)

| Field | Type | Meaning |
| --- | --- | --- |
| `action` | string | `read`, `edit`, `glob`, `grep`, `shell`, `subagent`, `skill`, `question`, `webfetch`, `websearch`, `generate_image`, `external_directory`, `<server>_<tool>` (MCP), `opencode_list_mcp_resources`, `opencode_read_mcp_resource`, `execute` |
| `resource` | string | Path/command/URL/query/skill ID/agent ID; wildcards `*` (any chars incl. `/`) and `?` (one char); shell patterns ending ` *` also match the bare command |
| `effect` | `allow` \| `deny` \| `ask` | Result |

Multi-resource operations: any `deny` denies; else any `ask` asks; else allow. Default base policy for every agent: allow `*/*`, ask for `*.env`/`*.env.*` reads, allow `*.env.example`. Shipped agents append policies (`plan` denies edits outside `~/.opencode/plan`; `explore` denies most tools; etc.). Agent rules (`agents.<id>.permissions` or agent frontmatter) are **appended after** global rules, never replacing them. (https://opencode.ai/docs/permissions)

`policies` array can hard-deny after rules/saved approvals run (org-level; never grants). Saved approvals (`once`/`always`/`reject` client replies) become durable project-scoped allow rules and never override a configured `deny`. (https://opencode.ai/docs/permissions)

### Minimal example

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "permissions": [
    { "action": "shell", "resource": "*", "effect": "ask" },
    { "action": "shell", "resource": "git status *", "effect": "allow" },
    { "action": "shell", "resource": "git push *", "effect": "deny" },
    { "action": "read", "resource": "*.env", "effect": "deny" }
  ]
}
```

### Other notable config keys

`model`, `default_agent`, `update`, `username`, `policies`, `agents{}`, `snapshots`, `watcher.ignore`, `formatter`, `media`, `tool_output{max_lines,max_bytes}`, `websearch`, `mcp.servers`, `compaction`, `warming`, `skills[]`, `commands{}`, `instructions[]`, `references{}`, `worktree.directory`, `plugins[]`, `providers{}`, `experimental{todo,subagent_depth,image_generate,…}`. (https://opencode.ai/docs/config)

### Argument placeholders

`{env:NAME}`, `{file:path}` in config values. Permission resources support `*`/`?` wildcards; `~`, `$HOME` expanded for `external_directory`/`read`/`edit` resources (not for `shell`). (https://opencode.ai/docs/config, https://opencode.ai/docs/permissions)

### Size limits

`tool_output.max_lines` / `max_bytes` cap tool output (not config size). No config size limits documented. (https://opencode.ai/docs/config)

---

## 9. Plugins

### Definition & locations

- `plugins` array in config: npm specifiers (`name[@version]`, scoped packages allowed), local paths, `file://` URLs, or `{package, options}` objects. `-id` entries disable; `*`/`.*` wildcards match groups. Arrays **merge** across configs (low → high precedence). (https://opencode.ai/docs/plugins, https://opencode.ai/docs/build/plugins)
- Auto-discovery: `.opencode/plugins/` (project) and `~/.config/opencode/plugins/` (global) — `.ts`/`.js` files plus package directories. (https://opencode.ai/docs/build/plugins)

### Package layout / parts

A plugin package can contain up to four parts (verified in docs): server (`.` — default export `Plugin.define({id, setup(ctx)})` from `@opencode/plugin`), `./tui`, `./gui-experimental` (via `plugin.toml`), `./rpc`. TUI-only plugins can be declared in `cli.json`. (https://opencode.ai/docs/build/plugins, https://opencode.ai/docs/build/plugins/server)

### CLI

`opencode plugin add | list | check | update | remove`. (https://opencode.ai/docs/plugins)

### Minimal example

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-gemini-auth@latest", "./plugins/my-policy"]
}
```

```ts
// .opencode/plugins/my-policy.ts
import { Plugin } from "@opencode/plugin"
export default Plugin.define({
  id: "my-policy",
  setup(ctx) { /* register hooks, tools, commands */ },
})
```

### What plugins can add

Tools, hooks, integrations, commands, agents; storage (`ctx.storage`); custom providers/models; permissions transforms; skills; websearch; VCS/worktree operations. (https://opencode.ai/docs/build/plugins/server)

### Size limits

None documented. **Not documented.**

### Mapping

No Claude/Codex declarative-plugin equivalent. Claude `plugin.json` components (skills/commands/agents/hooks/mcp) map onto OpenCode as: skills → `skills/` dirs or `skills` config; commands → `commands/` dirs; agents → `agents/` dirs; MCP → config `mcp.servers`; hooks → plugin code only (lossy).

---

## Conversion notes (what's lossy)

1. **Instructions**: AGENTS.md is portable across all three harnesses (Claude reads AGENTS.md only v2.1.277+ behind a setting; Codex reads AGENTS.md natively). OpenCode's `instructions[]` (URLs/globs) and CLAUDE.md fallback have no Codex equivalent; Codex's `AGENTS.override.md` + `project_doc_fallback_filenames` have no OpenCode equivalent.
2. **Rules**: no OpenCode artifact — path-scoped Claude rules must be inlined (lossy: loses lazy loading); Codex `.rules` are exec-permission policies, not instructions.
3. **Skills**: OpenCode and Claude share the SKILL.md shape, but invocation control differs (`metadata.opencode/autoinvoke` vs `disable-model-invocation` — OpenCode gives autoinvoke precedence when both set; Claude keeps them separate fields) and Codex moves invocation policy to a separate `agents/openai.yaml`. Supporting-file conventions differ (Claude: anything beside SKILL.md; OpenCode: same, but ≤6-level nesting for discovery and ID-from-path semantics).
4. **Commands**: OpenCode `$1..$N` + `!`shell`` vs Claude `$ARGUMENTS`/`$N`/`${CLAUDE_*}` env placeholders vs Codex `$1..$9` + named `KEY=value` + `$$`. Named arguments and `$$` are Codex-only; `${CLAUDE_SKILL_DIR}`-style placeholders are Claude-only. OpenCode `agent`/`model`/`subagent` frontmatter has no Claude/Codex command equivalent.
5. **Agents**: OpenCode agents are Markdown-with-frontmatter config entries (mode/permissions/model); Codex agents are TOML files that **cannot** override parent permissions/MCP/sandbox; Claude agents are Markdown with the richest frontmatter (tools, hooks, isolation, memory). Converting Claude→Codex loses `tools`/`hooks`/`mcpServers`/`permissionMode`/`isolation`; converting to OpenCode loses nothing structural but `model` syntax differs (`provider/model#variant`).
6. **MCP**: server objects are **replaced wholesale** across OpenCode config layers (no field merge) — beware partial overrides. Codex has per-tool approval modes and `env_vars` forwarding; Claude has `sse` (deprecated) + `ws` + `alwaysLoad`; OpenCode has `codemode`/`pool`/`protocol`. Tool naming differs: OpenCode `<server>_<tool>`, Claude/Codex `mcp__<server>__<tool>`.
7. **Hooks**: declarative (Claude/Codex) → OpenCode requires writing a plugin; in-process hooks can't reproduce subprocess isolation, stdin/stdout JSON contracts, exit-code blocking, or trust review. Event vocabularies don't align 1:1.
8. **Permissions**: OpenCode's ordered `action/resource/effect` model with wildcards is structurally different from Claude's `Tool(specifier)` lists and Codex's sandbox+Starlark+profiles; translations are approximate (e.g. OpenCode `shell deny` ≈ Codex `forbidden` prefix_rule ≈ Claude `permissions.deny Bash(...)`), and OpenCode's multi-resource deny/ask aggregation has no exact counterpart elsewhere.
9. **Plugins**: OpenCode plugins are code (npm packages) — nothing declarative to convert from Claude/Codex manifests; component content must be relocated into OpenCode's directory-based artifacts.