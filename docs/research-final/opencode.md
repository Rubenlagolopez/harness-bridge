# OpenCode — Authoritative Harness Artifact Reference

> Merged and verified: **2026-12-17**. Sources are the official OpenCode **V2** docs at `https://opencode.ai/docs/<page>` (fetched as Markdown via `.md` variants). OpenCode 2 is current; V1 config syntax is accepted and normalized in memory, but the V1 plugin API does **not** run in V2. Docs mention fixes in OpenCode 2.2.3 and 2.2.6 on the policies page. JSON schema: `https://opencode.ai/config.json` (CLI client schema `https://opencode.ai/v2/cli.json`).
> This file supersedes both `docs/research/opencode.md` and `docs/research-qwen/opencode.md`; discrepancies resolved in `docs/comparison/opencode.md`. Items unconfirmed against fetched docs are marked **UNVERIFIED**.

## 1. Overview & documentation URLs

| Topic | Official URL |
|---|---|
| Docs index / intro | https://opencode.ai/docs/ |
| Config | https://opencode.ai/docs/config/ |
| Migrate from V1 | https://opencode.ai/docs/migrate-v1/ |
| Instructions (`AGENTS.md`) | https://opencode.ai/docs/instructions/ |
| Agents | https://opencode.ai/docs/agents/ |
| Skills | https://opencode.ai/docs/skills/ |
| Commands | https://opencode.ai/docs/commands/ |
| Plugins (config/use) | https://opencode.ai/docs/plugins/ |
| Building plugins | https://opencode.ai/docs/build/plugins/ |
| Plugin server API & hooks | https://opencode.ai/docs/build/plugins/server/ |
| MCP servers | https://opencode.ai/docs/mcp-servers/ |
| Permissions | https://opencode.ai/docs/permissions/ |
| Policies | https://opencode.ai/docs/policies/ |
| Tools | https://opencode.ai/docs/tools/ |
| References | https://opencode.ai/docs/references/ |
| CLI settings (`cli.json`) | https://opencode.ai/docs/cli/config/ |
| Config JSON Schema | https://opencode.ai/config.json |

Key V2 shape changes (V1 still accepted/normalized):

- `permission` (object keyed by tool) → `permissions` (ordered array of `{action, resource, effect}`); `bash`→`shell`, `task`→`subagent`, `write`/`patch`→`edit`.
- singular `agent` → `agents` (and deprecated `mode` map → primary agents); `prompt`→`system`, `disable`→`disabled`, `maxSteps`→`steps`; separate `variant` joined into model as `#variant`.
- `command` → `commands`; `subtask`→`subagent` (deprecated alias still accepted).
- `plugin` → `plugins`; config local plugin paths must be directories; V1 plugin API incompatible with V2.
- `mcp` servers under `mcp.servers`; `enabled` → `disabled`; OAuth fields snake_case; `timeout` object `{startup, catalog, execution}` (plus global `mcp.timeout`).
- `skills` config one array of paths/URLs (was `{paths, urls}`).
- `references` (was `reference`); `providers` (was `provider`); `snapshots` (was `snapshot`); `media` (was `attachment`).
- Terminal client config moves from layered `tui.json(c)` to one global `~/.config/opencode/cli.json` (auto-migrated); once `cli.json` exists, `tui.json` is ignored.

Source: https://opencode.ai/docs/migrate-v1/

---

## 2. Artifact kind 1 — Instructions (`AGENTS.md`)

### 2.1 Locations

| Scope | Path | Notes |
|---|---|---|
| Global | `~/.config/opencode/AGENTS.md` | Loaded first in every session. |
| Global compatibility fallback | `~/.claude/CLAUDE.md` | Used when no global `~/.config/opencode/AGENTS.md`. |
| Project/ancestor | `AGENTS.md` in workspace and ancestors up to home, or up to project root when workspace is outside home | Loaded **nearest-first** after the global file. |
| Per-directory fallback | `CLAUDE.md` in any directory without `AGENTS.md` | V2 per-directory fallback (a root `AGENTS.md` does not hide a nested `CLAUDE.md`); per-directory `AGENTS.md` wins over `CLAUDE.md`. |
| Descendants | `AGENTS.md` below workspace | Loaded on demand when a file is read or directory listed; nearest-first, deduplicated. |
| Configured extras | `instructions` array in `opencode.json(c)` | Files, globs, `~/`, absolute paths, HTTP(S) URLs. |
| System dir | `/etc/opencode/` (Linux), `/Library/Application Support/opencode` (macOS), `%ProgramData%\opencode` (Windows) | System directory loads `opencode.json(c)`, `agents/`, `commands/`, `skills/`, `plugins/`. |
| Auto memory | — | **Not documented** in OpenCode V2 docs. |

Sources: https://opencode.ai/docs/instructions/ , https://opencode.ai/docs/config/ , https://opencode.ai/docs/migrate-v1/

### 2.2 Format, ordering, updates

- Plain Markdown, no frontmatter schema, no required headings.
- **No import syntax** (`@path` etc.) documented for `AGENTS.md`; compose via `instructions` config.
- **Load order (verified)**: global file first, then every `AGENTS.md` from the **current workspace directory toward the home directory (nearest first, then parents)**; if workspace is outside home, stops at project root. Example:

```text
~/.config/opencode/AGENTS.md
~/code/my-project/AGENTS.md
~/code/my-project/packages/AGENTS.md
~/code/my-project/packages/web/AGENTS.md  ← current workspace
```

Combined order:

```text
~/.config/opencode/AGENTS.md
packages/web/AGENTS.md
packages/AGENTS.md
AGENTS.md
```

All are **combined**; OpenCode does not resolve conflicts. If workspace is outside project root, only global file loads.

- Initial prompt assembly order: (1) agent/provider system prompt → (2) Code Mode tool guidance when enabled → (3) MCP server, reference, and skill guidance → (4) global + project `AGENTS.md`, then configured instructions → (5) built-in date/environment context → (6) session-specific instructions supplied through API.
- Nested files discovered as agent explores: reading a file or listing a directory loads any `AGENTS.md` between target and workspace, nearest-first, deduplicated while instruction entry remains in model-visible history. Edits to nested loaded files are not auto-detected; start a new session.
- Live updates: edits to global or upward-discovered `AGENTS.md` detected before next model request and sent as instruction update; removing all ambient files signals previous instructions no longer apply.
- Env switches: `OPENCODE_DISABLE_PROJECT_CONFIG=1` skips project `AGENTS.md` discovery (global still loads); `OPENCODE_DISABLE_CLAUDE_CODE_PROMPT=1` skips every `CLAUDE.md`; `OPENCODE_DISABLE_CLAUDE_CODE=1` also skips `.claude` skills. Server reads env at start; background service uses `opencode service set env` + `opencode service restart`.

### 2.3 `instructions` config array

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "instructions": [
    "CONTRIBUTING.md",
    "docs/guidelines/*.md",
    "~/rules/opencode.md",
    "https://example.com/instructions.md",
  ],
}
```

| Entry | Resolution |
|---|---|
| Relative path or glob | Searched in each directory from workspace up to project root |
| `~/` path | Home directory |
| Absolute path | As written; filename may be a glob |
| `http://` / `https://` | Fetched when config loads, **5-second timeout** |

Configured instructions load **after** `AGENTS.md`, in listed order; entries from every config document are combined. Local files update like `AGENTS.md`; new glob matches load next config change; missing files/failed URLs skipped (or keep last fetched content). With `OPENCODE_DISABLE_PROJECT_CONFIG=1` or workspace outside project, relative entries resolve against global config dir.

### 2.4 Example

```markdown
# Project instructions

- Run `bun typecheck` after changing TypeScript.
- Keep database queries in `src/database`.
- Do not edit generated files directly.
```

### 2.5 Size limits

- No documented maximum for instruction files/config/skills (**UNVERIFIED** whether hidden cap).
- HTTP fetch timeout 5 seconds.

### 2.6 Not supported

- No auto-memory store / `MEMORY.md`.
- No `@file` import syntax in `AGENTS.md`.
- No `AGENTS.override.md` or `.agents/` project-instruction convention (skills live under `.agents/skills`).

---

## 3. Artifact kind 2 — Scoped/conditional rules

**Not supported as a dedicated artifact kind in OpenCode V2.** No `.opencode/rules/` directory, no path-scoped rule files, no rule frontmatter (`paths`, `globs`, `alwaysApply`). Closest mechanisms:

1. **Directory-scoped instructions**: nested `AGENTS.md` files apply by directory tree; descendant files load on demand; parent files still loaded; no override.
2. **Agent-specific system prompts**: each custom agent's `system`/Markdown body replaces provider base prompt; project instructions/skills/references still added.
3. **Tool/resource restrictions**: `permissions` array rules (`action`, `resource`, `effect`) and `policies` hard allow/deny.
4. **Skills**: on-demand, optional `skill` permission rules by skill ID.
5. **References**: named local/Git directories advertised to agent when given a `description` (requires client attachment; does not grant permissions).

No conditional-rule field schema exists; convert glob-scoped rules by splitting into nested `AGENTS.md` (directory-level only) or skills/plugins (conditional loading via model or plugin code). Sources: https://opencode.ai/docs/instructions/ , https://opencode.ai/docs/permissions/ , https://opencode.ai/docs/policies/ , https://opencode.ai/docs/references/

---

## 4. Artifact kind 3 — Skills (`SKILL.md`)

### 4.1 Locations & discovery

| Scope | Sources |
|---|---|
| Global | `~/.config/opencode/skills` |
| Global compatibility | `~/.claude/skills`, `~/.agents/skills` |
| Project | `.opencode/skills` (plus every `.opencode/skills` from current dir to filesystem root) |
| Project compatibility | `.claude/skills`, `.agents/skills` |
| System dir | `skills/` under system config dir (e.g. `/etc/opencode/skills`) |
| Config extra | `skills` array in `opencode.json(c)`: local dirs, `~/`, absolute, `http(s)` catalogs |
| MCP | Connected servers exposing `io.modelcontextprotocol/skills` extension → ID `<server>:<skill>` |
| V1 legacy | `.opencode/skill/` also discovered in V2; prefer `.opencode/skills/` |

Within each source:

```text
skills/
├── review.md
└── git-release/
    └── SKILL.md
```

- Markdown files must be at source root (`skills/review.md`); `SKILL.md` can nest under grouping dirs (`skills/teams/release/SKILL.md`).
- A directory containing `SKILL.md` is one skill; not searched inside for more skills.
- Hidden files/dirs and `node_modules` skipped; search stops **6 directories** below source root.
- Source: https://opencode.ai/docs/skills/ , https://opencode.ai/docs/migrate-v1/

### 4.2 Frontmatter schema

All frontmatter optional at runtime; unknown/portability fields accepted/ignored (**behavior of arbitrary fields beyond portability note UNVERIFIED**). `SKILL.md` body is Markdown loaded when used.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string | No | Display name label; defaults to path-derived ID. **Does not set ID.** |
| `description` | string | Recommended | Summary shown to model. Skills **without a description are not advertised** (still loadable explicitly by ID). |
| `metadata` | map; key `opencode/autoinvoke` | No | `metadata.opencode/autoinvoke: false` hides skill from model's available list while keeping it registered/loadable by ID. |
| `disable-model-invocation` | boolean | No | `true` = same effect as `opencode/autoinvoke: false`. If both set, **`opencode/autoinvoke` wins**. |
| `license`, `compatibility` | strings | No | Portable Agent Skills fields; accepted but not interpreted by V2. |

No other frontmatter fields (`allowed-tools`, `paths`, `model`, `agent`, `context`, `hooks`, etc.) are documented.

### 4.3 IDs & loading

- Skill **ID is path-derived and case-sensitive**: `<source>/git-release.md` → `git-release`; `<source>/git-release/SKILL.md` → `git-release`; `<source>/teams/release/SKILL.md` → `release`.
- Recommended portable ID pattern `^[a-z0-9]+(-[a-z0-9]+)*$`, 1–64 chars, aligned with directory name; V2 does not enforce pattern, length, name/dir match, or description max length.
- At each model step OpenCode lists permitted skills with a `description` that haven't opted out, showing only ID, name, description. Model calls `skill` tool with `{"id": "git-release"}`; user can mention `@skill-id` in prompt.
- Loading adds body (without frontmatter), base directory, and a sample of **up to 10** supporting file paths for directory-based skills. Supporting file contents not loaded automatically; flat Markdown skills get no neighbor file list. Paths inside skill relative to dir containing `SKILL.md`.
- Permission action `skill` with resource = skill ID (MCP skills `<server>:<skill>` or `<id>@sha256:<hash>`); allow advertises/loads, ask asks, deny hides/rejects.

### 4.4 Example (from docs)

```markdown
---
name: Git Release
description: Prepare release notes, version bumps, and GitHub releases
---

## Workflow

1. Read `references/release-policy.md`.
2. Summarize merged changes since the previous tag.
3. Propose the version bump before changing files.
4. Run `scripts/changelog.ts` only after the user approves the version.
```

### 4.5 Precedence & merging

Skills selected by ID; later-registered source supplies skill loaded. Sources registered lower → higher precedence:

1. Built-in skills
2. `.claude/skills` (global first, then farthest ancestor → current dir)
3. `.agents/skills` (global first, then farthest ancestor → current dir)
4. `~/.config/opencode/skills`
5. Project `.opencode/skills` (farthest ancestor → current dir)
6. Explicit `skills` config entries (config priority + array order)

`skills` arrays from every config combine rather than replace. Source: https://opencode.ai/docs/skills/#precedence

### 4.6 HTTP catalogs

`skills: ["https://example.com/opencode/skills/"]` loads `<base-url>/index.json`:

```json
{
  "skills": [
    {
      "name": "git-release",
      "version": "3",
      "files": ["git-release.md", "references/release-policy.md"]
    }
  ]
}
```

Files downloaded from `<base-url>/<name>/<file>`; paths must be safe, relative, same-origin; **entry file must include `SKILL.md` or `<name>.md`**; increment `version` to refresh cache. Source: https://opencode.ai/docs/skills/#catalogs

### 4.7 Placeholders / dynamic context / limits

- **Not documented / not supported** in skills: `$ARGUMENTS`, `$1`, `{{args}}`, named placeholders, `` !`cmd` `` shell injection, `@path` import, `allowed-tools`/`model` frontmatter. Use **commands** for `$ARGUMENTS`/`$1` and shell blocks.
- Search depth 6 dirs below source root; no max description length enforced in V2; no skill body size cap documented (**UNVERIFIED**).
- Agent-level permission rules append after global including managed ones; use managed `policies` `skill.use` for hard block. MCP skill fresh version can be gated with `*@sha256:*` ask rule; "Allow always" saves exact version.
- Sources: https://opencode.ai/docs/skills/ , https://opencode.ai/docs/permissions/

---

## 5. Artifact kind 4 — Commands, workflows, MCP prompts

### 5.1 Commands (Markdown files or JSON config)

Locations:

- Global: `~/.config/opencode/commands/<name>.md`
- Project: `.opencode/commands/<name>.md` (discovered from current dir to filesystem root; nearest/current wins)
- System: `commands/` under system config dir
- Legacy V1 dir: `command/` still discovered; use `commands/` for new files
- JSON/JSONC: `commands` object in any `opencode.json(c)`
- Nested paths: `.opencode/commands/team/review.md` → `/team/review` (slash separators, not colons). Only `.md` files discovered.

Format: Markdown body is always prompt template (trimmed); optional YAML frontmatter for metadata. JSON entries require `template`.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `template` | string | JSON only (Markdown body supplies it) | Prompt template. **Do not put `template` in Markdown frontmatter.** |
| `description` | string | No | Shown in command lists/discovery. |
| `agent` | string agent ID | No | Agent selected when command runs (e.g. `plan`, `general`). Running `/plan migration` switches current session to `plan` before submitting prompt. |
| `model` | string `provider/model` or `provider/model#variant` | No | Model override. Precedence: command model > selected command agent's configured model > current session model. |
| `subagent` | boolean | No | `true` always runs in background child session; `false` forces current session; omitted = child only if selected agent `mode: subagent`. |
| `subtask` | boolean | No | Deprecated alias for `subagent`; if both present, `subagent` wins. |

Source: https://opencode.ai/docs/commands/

#### Placeholders & expansion

| Syntax | Behavior |
|---|---|
| `$ARGUMENTS` | Full argument string exactly as entered. |
| `$1`, `$2`, … | Parsed positional args; single/double quotes group words and are removed. **Highest-numbered placeholder consumes its argument and everything after it** (e.g. `/compare api stable branch` with `Compare $1 with $2.` → `Compare api with stable branch.`). Missing positions become empty strings. |
| no placeholder | If template has no `$ARGUMENTS` or positional placeholder, non-empty arguments are appended after a blank line. |
| `` !`command` `` | Shell block: OpenCode runs command with configured shell in active project location and inserts combined output before prompt submission. Placeholders expand first. Runs **outside the agent's tool permission flow** — only use trusted commands. |
| `@path` | **Not expanded** in stored templates; remains ordinary prompt text. Attachments via composer are preserved. |

Sources: https://opencode.ai/docs/commands/ (#arguments, #positions, #fallback, #shell, #attachments)

#### Examples (from docs)

```markdown
---
description: Review code for correctness
agent: plan
model: anthropic/claude-sonnet-5-5#high
---

Review $ARGUMENTS. Report bugs first.
```

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "commands": {
    "audit": {
      "template": "Audit $ARGUMENTS.",
      "description": "Audit a package",
      "agent": "general",
      "model": "anthropic/claude-sonnet-5-5#high",
      "subagent": true,
    },
  },
}
```

```markdown
Review this diff:

!`git diff --stat && git diff`
```

#### Precedence, reload, limits

- Markdown and JSON commands share one registry; later sources replace earlier commands with same name. Project > global; nearer project > ancestor; custom can replace earlier built-in command. OpenCode reloads command files/config changes automatically.
- No size limit documented for command templates (**UNVERIFIED**).

### 5.2 Workflows

- **Not supported as a distinct artifact kind.** No `.opencode/workflows/` or JS workflow runtime. Multi-step orchestration via commands with `subagent: true` (background child session), custom agents (`mode: subagent`/`all`) via `subagent` tool (always background in V2), plugins (transforms/SDK), or external orchestration.
- Source: https://opencode.ai/docs/commands/#background , https://opencode.ai/docs/agents/#modes

### 5.3 MCP prompts as commands

- MCP prompts become commands named `<server>:<prompt>` with normalization (server/tool chars outside `[A-Za-z0-9_-]` become `_`); e.g. `/context_7:find_docs react "server components"`. Prompt text fills parameters in order; space-separated, quote values with spaces.
- Source: https://opencode.ai/docs/mcp-servers/#names

### 5.4 Skills as explicit invocation

- User can mention `@skill-id` in a prompt to load a skill explicitly; not a slash command. Source: https://opencode.ai/docs/skills/#loading

---

## 6. Artifact kind 5 — Agents/subagents

### 6.1 Locations & IDs

| Scope | Location |
|---|---|
| Global | `~/.config/opencode/agents/<name>.md` |
| Project | `.opencode/agents/<name>.md` |
| System | `agents/` under system config dir (e.g. `/etc/opencode/agents/`) |
| V1 legacy dirs still discovered | `agent/`, `agents/`, `mode/`, `modes/` (files under `mode/`/`modes/` are primary agents; when moved to `agents/` add `mode: primary`) |
| JSON/JSONC | `agents.<id>` object in any `opencode.json(c)` |
| Plugin | `ctx.agent.transform(...)` registers/updates/removes agents at runtime |

Nested path becomes part of ID: `.opencode/agents/team/reviewer.md` → `team/reviewer`. Explicit frontmatter string `name` overrides path-derived ID; `agents.<id>` in JSON must use same ID to merge with the file. Source: https://opencode.ai/docs/agents/#locations , https://opencode.ai/docs/migrate-v1/#agent-files

### 6.2 Frontmatter / JSON schema

Markdown frontmatter accepts same fields as an `agents` JSON entry plus optional `name` string; Markdown body becomes the agent's `system` prompt. V2 native fields:

| Field | Type | Default / Required | Meaning |
|---|---|---|---|
| `name` | string | No (Markdown only) | Overrides path-derived agent ID. JSON config's old V1 `name` field is ignored with warning. |
| `description` | string | Recommended for subagents | Purpose shown to model choosing which agent to launch. |
| `mode` | `"primary"`, `"subagent"`, `"all"` | New custom agent default `primary` | Where agent can run. `primary` = main session agent; `subagent` = only via `subagent` tool child session; `all` = either. |
| `model` | string `provider/model` or `provider/model#variant`; or JSON object `{providerID: string, model: string, variant?: string}` | No | Model preference. Subagent inherits parent session's model when unset. Selecting a primary agent by ID doesn't change model. |
| `system` | string | No (Markdown body instead) | System prompt; non-empty value **replaces provider's base prompt** for this agent. Project instructions, skills, references still added. In Markdown put text in body, not a `system` frontmatter field. |
| `permissions` | array of `{action: string, resource: string, effect: "allow"\|"ask"\|"deny"}` | No | Ordered permission rules, last match wins; appended after global rules. Wildcards `*`/`?`. |
| `steps` | positive integer | No | Max model steps; on final step tools removed and model asked to summarize in text; new user input resets allowance. |
| `hidden` | boolean | No | Removes agent from normal listings, interactive discovery, subagent catalog. Visibility only, not security. |
| `color` | string 6-digit hex (e.g. `"#ff6b6b"`) | No | UI color. |
| `disabled` | boolean | No | Removes built-in/custom agent at that point in config loading. |
| `request` | object `{headers?: map, body?: map}` | No | Per-agent header/JSON body overlays. **V2 preserves but does not yet send these with model requests**; configure request settings on provider/model/variant instead. |

Legacy V1 agent fields (`prompt`, `temperature`, `top_p`, `permission`, `tools`, `disable`, `maxSteps`, separate `variant`) are deprecated. A file using any V2 marker (`permissions`, `request`, `system`, `disabled`) is read as V2 and V1 fields in it are ignored with warning; don't mix formats. Source: https://opencode.ai/docs/agents/#options , https://opencode.ai/docs/migrate-v1/

### 6.3 Examples (from docs)

```markdown
---
description: Reviews changes for correctness and regressions
mode: subagent
model: anthropic/claude-sonnet-5-5#high
permissions:
  - action: edit
    resource: "*"
    effect: deny
  - action: shell
    resource: "*"
    effect: deny
---

Review the current changes. List findings in severity order with file and line references.
```

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "agents": {
    "reviewer": {
      "description": "Reviews current changes",
      "mode": "subagent",
      "system": "Report findings in severity order.",
      "permissions": [
        { "action": "edit", "resource": "*", "effect": "deny" },
      ],
    },
  },
}
```

### 6.4 Built-in agents

| Agent | Mode | Notes |
|---|---|---|
| `build` | primary | Default coding agent; tools/access outside workspace allowed by default; sensitive `.env` reads ask; allows questions; target of `default_agent` fallback. |
| `plan` | primary | Explores/plans without editing normal project files; may write OpenCode plan files under `~/.opencode/plan` when asked; shell still permission-controlled; allows questions. |
| `general` | subagent | Research/multi-step, broad access, cannot launch more subagents (denies questions + subagent); used as `agent` in docs' background command example. |
| `explore` | subagent | Searches/reads code or web without editing; denies everything except shell/reads/globs/grep/web/external dirs; asks `.env` reads. |
| hidden `compaction`, `title`, `summary` | hidden | Maintenance agents; not directly selectable. V2 has no built-in `scout`. |

Sources: https://opencode.ai/docs/agents/#built-ins , https://opencode.ai/docs/permissions/#defaults

### 6.5 Merging & precedence

- Agent definitions merge in configuration order: later scalars replace earlier, `request` maps merge by key, permission rules append. Global permissions apply before agent-specific rules.
- Override built-in using same ID in `agents` config. `default_agent` selects default primary (must exist, visible, primary-capable; otherwise `build`, then first visible primary-capable agent). Changing `default_agent` does not replace agent stored on existing session.
- Markdown file + `agents.<id>` JSON with same ID merge; explicit Markdown `name` sets ID that JSON key must match.
- Subagents run with fresh context in own child sessions, always background. Parent's `subagent` permissions control which agents it may launch; child uses its own configured permissions (not a subset of parent's). `experimental.subagent_depth` default **2** (subagent can start subagents; those cannot start more); `explore` cannot start any.
- Sources: https://opencode.ai/docs/agents/#merging , https://opencode.ai/docs/config/

### 6.6 Limits

- `steps` positive integer only; no documented maximum. `experimental.subagent_depth` default 2. No agent file size limit documented (**UNVERIFIED**). `request` overlays not applied in V2 (documented limitation).

### 6.7 Not supported

- No tool-name allowlist/denylist field (use `permissions`). No `temperature`/`top_p`/`options` on agents (use model variants). No agent-scoped MCP servers, hooks, or skills preload list. No `permissionMode` string enum. No foreground subagents (always background). No built-in `scout`.

---

## 7. Artifact kind 6 — MCP servers

### 7.1 Location & shape

In `opencode.json(c)` under `mcp.servers.<name>`. V1 put servers directly under `mcp.<name>`; V2 still accepts V1 map and normalizes (`enabled`→`disabled`, snake_case OAuth), but native V2 uses `mcp.servers`. `mcp.timeout` sets global defaults. Same server name in higher-precedence config **replaces entire server object** (no deep merge); repeat required fields in overrides.

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "playwright": {
        "type": "local",
        "command": ["bunx", "@playwright/mcp"],
      },
    },
  },
}
```

### 7.2 Local server (`type: "local"`, stdio)

| Field | Type | Required | Meaning |
|---|---|---|---|
| `type` | `"local"` | Yes | Must be `local`. |
| `command` | `string[]` | Yes | Executable followed by arguments. |
| `cwd` | string | No | Process working directory; relative resolves from workspace (default workspace). |
| `environment` | `map<string,string>` | No | Added to inherited process env. Supports `{env:NAME}` substitution; `$NAME` shell expressions not expanded. |
| `disabled` | boolean | No | Prevents connection when true; default false. |
| `codemode` | boolean | No | `true` (default) exposes tools through Code Mode; `false` exposes directly on provider tool list. |
| `timeout` | `{startup?: int ms, catalog?: int ms, execution?: int ms}` | No | Per-server timeout overrides. |
| `protocol` | `"auto"` (default), `"legacy"`, `"2026-07-28"` | No | MCP protocol revision probing. |
| `pool` | boolean | No | Local default `false`: share one connection across directories if `true`; requires fixed `cwd` for cross-project sharing. |

### 7.3 Remote server (`type: "remote"`, Streamable HTTP)

| Field | Type | Required | Meaning |
|---|---|---|---|
| `type` | `"remote"` | Yes | Must be `remote`. |
| `url` | string absolute URL | Yes | Streamable HTTP endpoint. |
| `headers` | `map<string,string>` | No | HTTP headers sent to endpoint. `{env:NAME}` substitution allowed. |
| `oauth` | `false` or object | No | OAuth enabled by default. Object fields: `client_id`, `client_secret`, `scope` (space-delimited), `callback_port` (1–65535), `redirect_uri` (loopback; disables CIMD), `auth_server_metadata_url`. |
| `disabled` | boolean | No | Prevents connection; default false. |
| `codemode` | boolean | No | Default true. |
| `timeout` | `{startup?, catalog?, execution?}` (positive integer ms) | No | Per-server timeout overrides. |
| `protocol` | same as local | No | Default auto. |
| `pool` | boolean | No | Remote default `true`: share connection across directories with same URL/headers/oauth/protocol/timeouts; set `false` per directory. |

Always set `type`: a V1 "enabled-only" MCP entry without `type` is accepted but unsupported and ignored with warning.

### 7.4 Timeouts

Timeouts are **positive integer milliseconds**. Global `mcp.timeout` defaults; per-server `timeout` **object** overrides matching defaults:

| Timeout | Default | Applies to |
|---|---|---|
| `startup` | 30 s (30000 ms) | Transport connection and server initialization. |
| `catalog` | 30 s (30000 ms) | Listing tools, prompts, resources, resource templates. |
| `execution` | 12 h (43200000 ms) | Tool calls, prompt retrieval, resource reads. |

At model request time OpenCode waits at most **2 seconds** for each server's setup; if slower, request proceeds without its tools (later requests can use them).

### 7.5 Examples (from docs)

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "context7": {
        "type": "remote",
        "url": "https://mcp.context7.com/mcp",
        "oauth": false,
        "headers": { "CONTEXT7_API_KEY": "{env:CONTEXT7_API_KEY}" },
      },
    },
  },
}
```

```jsonc
{
  "mcp": {
    "servers": {
      "company-tools": {
        "type": "remote",
        "url": "https://mcp.example.com/mcp",
        "oauth": {
          "client_id": "{env:MCP_CLIENT_ID}",
          "client_secret": "{env:MCP_CLIENT_SECRET}",
          "scope": "tools:read tools:execute",
          "callback_port": 19876,
          "redirect_uri": "http://127.0.0.1:19876/callback"
        },
      },
    },
  },
}
```

### 7.6 Naming, permissions, CLI

- Tool naming: `<server>_<tool>` with chars outside letters/numbers/`_`/`-` replaced by `_` (hyphens kept). Prompts = commands `<server>:<prompt>` same normalization. Under Code Mode, tools exposed as `tools.<normalizedServer>.<tool>(...)`.
- MCP resources: built-in actions `opencode_list_mcp_resources` (resource = server name) and `opencode_read_mcp_resource` (resource = `<server>:<uri>`).
- Permissions: action normalized `<server>_<tool>`, resource `*`; e.g. `{ "action": "context7_*", "resource": "*", "effect": "deny" }` hides tools without disconnecting server. `mcp.use` policy hard-denies whole server by configured name.
- Server `instructions` from initialization added to system prompt inside `<mcp_instructions>`; omitted if agent permissions deny every tool.
- MCP skills: servers exposing `io.modelcontextprotocol/skills` add skills `<server>:<skill>`; files checked against listed size/digest on use.
- CLI: `opencode mcp add <name> --url <url>` / `opencode mcp add <name> -- <cmd...>`, `--global`, `--env`, `--header`; `opencode mcp list`, `opencode mcp auth [name]`, `opencode mcp logout <name>`; TUI `/mcps`.
- Source: https://opencode.ai/docs/mcp-servers/

### 7.7 Not supported / caveats

- Only local stdio and remote Streamable HTTP documented. No SSE/WebSocket documented (**UNVERIFIED** if hidden).
- OAuth creds stored outside project config; `opencode mcp logout <name>` removes stored creds.
- Deleting/renaming servers requires editing config (no CLI remove documented).

---

## 8. Artifact kind 7 — Hooks

**OpenCode has no declarative hook file or `hooks` JSON/TOML key.** Hooks are TypeScript/JavaScript runtime hooks registered inside V2 plugins via `ctx.<domain>.hook(name, callback[, options])`. V1 plugins/events do not run in V2 and must be ported (V2 plugin can export both `server()` V1 and `setup()` V2 from same entrypoint). Source: https://opencode.ai/docs/build/plugins/server/

### 8.1 Where hook code lives

- Project plugins: `.opencode/plugins/*.ts`, `.opencode/plugins/*.js`, immediate plugin package directories (with `package.json`/exports or default file names `server`/`index`, `tui`, `rpc`, `plugin.toml` for GUI). V2 also discovers legacy `.opencode/plugin/`.
- Global plugins: `~/.config/opencode/plugins/` (same layout).
- Configured packages/local dirs: `plugins` array in `opencode.json(c)` — npm package spec, local directory path, `file://` URL, or `{package, options}` object.
- System/admin dir: `plugins/` under system config dir.
- Sources: https://opencode.ai/docs/plugins/ , https://opencode.ai/docs/build/plugins/ , https://opencode.ai/docs/migrate-v1/

### 8.2 Plugin skeleton (from docs)

```ts
// .opencode/plugins/example/index.ts
import { Plugin } from "@opencode/plugin"

export default Plugin.define({
  id: "example",
  async setup(ctx) {
    await ctx.storage.set("loaded", true)
  },
})
```

`setup(ctx)` may return a cleanup function run when plugin unloads. `ctx.options` holds object-form config options. Plugin package `package.json` exports can map `.` or `./server`, `./tui`, `./gui-experimental` (GUI `plugin.toml` + CommonJS), `./rpc`; dependency `@opencode/plugin`.

### 8.3 Hook points (API)

Register with `const registration = await ctx.<domain>.hook("<name>", callback, options?); await registration.dispose()`. Multiple plugins run hooks in plugin registration order; later hooks see earlier changes.

| Domain | Hook names | Callback capability / notes |
|---|---|---|
| `ctx.session` | `fork` | Runs after history copied before fork returns; receives `{sessionID}` of new session. |
| `ctx.session` | `prompt` | Intercepts incoming user prompts before attachment/skill resolution and durable inbox admission; mutable draft `event.prompt.{text,files,agents,skills}`, `event.metadata`, `event.delivery` (`"steer"` default or `"queue"`). Runs for `session.prompt` including command submissions; not for synthetic/shell/compaction/move messages; no typed rejection API; not exactly-once side-effect boundary. |
| `ctx.session` | `context` | Before model dispatch for agent loop: modify `event.system`, `messages`, `tools`, `options` (e.g. `options.temperature`, `maxTokens`, provider options); can scope `{providerID}`. |
| `ctx.session` | `compaction` | For checkpoint summaries; can set `event.result = {summary, ...}` to skip model call. |
| `ctx.session` | `generate` | Transient `ctx.session.generate` calls. |
| `ctx.session` | `title` | Title generation; no agent/tools; set `event.result` to supply title. |
| `ctx.session` | `model.request` | Modify model request settings/headers; e.g. `event.headers["x-plugin"] = "review"`; scope `{providerID}`. |
| `ctx.session` | `http.request`, `http.response` | Native provider HTTP requests/responses; bodies are one-shot streams; `event.kind` = `primary\|compaction\|title\|generate`. |
| `ctx.session` | `experimental.model.resolve`, `experimental.ws.handshake`, `experimental.ws.send`, `experimental.ws.receive` | Experimental; model resolve can swap model within same provider for one request; WS hooks modify handshake headers/url and frames. Names/shapes may change. |
| `ctx.session` | `retry` | Override provider failure retry decision/delay (`event.decision = {retry, delay}`); built-in max attempt count remains hard limit; invalid delay falls back. |
| `ctx.permission` | `evaluate` | Runs after configured permission rules and before action/prompt; not for explicit `deny` (deny is final); may change `event.effect` to `allow\|ask\|deny` and set `event.message`. Event fields: `sessionID`, `agent?`, `action`, `resources[]`, `metadata?`, `source?`, `effect`, `message?`. |
| `ctx.shell` | `create.before` | Modify shell command, `cwd`, `timeout`, `shell`, `env` before execution. |
| `ctx.tool` | `execute.before`, `execute.after` | Inspect/replace tool input before execution; inspect successful result (`status: "completed"`) or failure (`status: "error"`), replace `event.result`. |
| `ctx.experimental.push` | `send` | Edit/drop/send phone notifications; fields `title`, `body`, `attention`, `data`, `skip`; experimental. |

**Public event stream**: `ctx.event.subscribe({ types?, signal? })` returns an async iterable of typed public events (e.g. `ctx.event.subscribe({ types: ["config.updated"] })`); unknown type names ignored with a warning in server log; plugins never receive `server.connected`. Abort stream during cleanup (`AbortController`).

Other plugin domains expose **transforms** rather than hooks: `ctx.agent.transform(editor)`, `ctx.command.transform(editor)`, `ctx.skill.transform(editor)`, `ctx.tool.transform(editor)`, `ctx.provider.transform`, `ctx.model.transform`, `ctx.mcp`, `ctx.references`, `ctx.websearch`, etc. Source: https://opencode.ai/docs/build/plugins/server/

### 8.4 Example hook (from docs)

```ts
export default Plugin.define({
  id: "guard",
  async setup(ctx) {
    await ctx.session.hook("prompt", (event) => {
      event.prompt.text = event.prompt.text.replaceAll("company-secret", "[redacted]")
      event.prompt.files ??= []
      event.prompt.files.push({ uri: "file:///project/policy.md" })
      event.metadata = { ...event.metadata, source: "company-policy" }
      event.delivery = "queue"
    })

    await ctx.tool.hook("execute.before", (event) => {
      if (event.tool === "read") console.log(event.input)
    })

    await ctx.shell.hook("create.before", (event) => {
      event.timeout = Math.min(event.timeout, 60_000)
      event.env.COMPANY_ENV = "development"
    })
  },
})
```

### 8.5 Precedence & disabling

- Multiple plugins: registration/plugin order; later sees earlier mutations.
- Permission evaluation: configured `deny` is final and skips evaluate hook; hook can change allow/ask to allow/ask/deny; policies evaluate after rules/approvals and hard-deny (never prompt).
- Plugins disabled via `-id`/wildcard entries in `plugins` array; built-in plugins `opencode.config.policy` and `opencode.provider.opencode` ignore removal so repos cannot disable policy enforcement.
- Source: https://opencode.ai/docs/plugins/#control , https://opencode.ai/docs/permissions/

### 8.6 Not supported / caveats

- No JSON `hooks` object, shell command hook declared from config, HTTP webhook hook type, or prompt/agent handler types.
- V1 plugin API hooks/events do not run in V2; must be ported.
- No documented per-hook timeout for JS hooks (**UNVERIFIED**).

---

## 9. Artifact kind 8 — Permissions, policies & settings

### 9.1 Config files & format

- Format: **JSON or JSONC** (comments/trailing commas allowed). `$schema: "https://opencode.ai/config.json"` optional.
- Locations:
  - Global: `~/.config/opencode/opencode.json(c)`
  - Project: `<project>/opencode.json(c)` or `<project>/.opencode/opencode.json(c)` (search from current dir to filesystem root)
  - System: macOS `/Library/Application Support/opencode`, Linux `/etc/opencode`, Windows `%ProgramData%\opencode` (also loads `agents/`, `commands/`, `skills/`, `plugins/`)
  - macOS MDM managed preferences: `/Library/Managed Preferences/<user>/ai.opencode.managed.plist` (user-specific replaces machine-wide) and `/Library/Managed Preferences/ai.opencode.managed.plist`
  - Windows registry: `HKLM\SOFTWARE\Policies\opencode` value `Config` (REG_SZ JSON), admin/Intune/GP settable
- Settings precedence (low → high): global `~/.config/opencode` → project direct `opencode.json(c)` farthest → closest → `.opencode/opencode.json(c)` farthest → closest → system dir → managed preferences/registry (override system dir). "Every discovered `.opencode` config overrides every direct config." Non-conflicting settings preserved.
- Variable substitution in JSON strings: `{env:VARIABLE_NAME}` (unset → empty string) and `{file:path/to/file}` (relative to config file dir, absolute, or `~/...`; missing file → empty string).
- Top-level keys include: `$schema`, `model`, `default_agent`, `shell`, `permissions`, `policies`, `agents`, `commands`, `skills`, `instructions`, `mcp`, `plugins`, `references`, `providers`, `formatter`, `snapshots`, `media`, `compaction`, `watcher`, `worktree`, `update`, `username`, `warming`, `tool_output`, `websearch`, `experimental`, etc.
- Source: https://opencode.ai/docs/config/

### 9.2 Permissions (V2 ordered rules)

Top-level `permissions` array; each rule requires three string fields:

| Field | Type | Meaning |
|---|---|---|
| `action` | string | Tool or permission action; wildcards supported; plugins may define more. |
| `resource` | string | Path, command, URL, query, skill ID, agent ID, etc.; wildcards supported. |
| `effect` | `"allow"`, `"deny"`, `"ask"` | Decision. |

- Built-in actions/resources: `read` (path), `edit` (target path for edit/write/patch), `glob` (pattern), `grep` (regex, not search path), `shell` (scanner-produced command string; compound commands may produce several), `subagent` (agent ID), `skill` (skill ID), `question` (`*`), `webfetch` (URL), `websearch` (query), `generate_image` (model `providerID/modelID#variant`), `external_directory` (canonical external directory boundary), `<server>_<tool>` (MCP tool; resource `*`), `opencode_list_mcp_resources` (server), `opencode_read_mcp_resource` (`<server>:<uri>`), `execute` (`*`; deny removes Code Mode and lists tools directly; nested tools still enforce own rules).
- Evaluation: rules combined in order, **last matching rule wins**; lower-priority config loaded first, global rules appended next, agent rules appended last. No match → `ask`. Every agent starts with base policy:

```jsonc
[
  { "action": "*", "resource": "*", "effect": "allow" },
  { "action": "read", "resource": "*.env", "effect": "ask" },
  { "action": "read", "resource": "*.env.*", "effect": "ask" },
  { "action": "read", "resource": "*.env.example", "effect": "allow" }
]
```

- Multi-resource operations: any `deny` denies; else any `ask` asks; else allow.
- Wildcards: `*` = zero or more chars including `/`; `?` = exactly one; whole normalized value matched; backslashes normalized to `/`; case-insensitive on Windows. Shell pattern ending ` *` also matches command without arguments (`git status *` matches `git status`). MCP actions keep hyphens (`mcp-atlassian_*`).
- Directories: paths outside active Location/worktree checked against `external_directory` **before** `read`/`edit`; default allows `external_directory` (V2 changed from V1 prompt); add `{action:"external_directory", resource:"*", effect:"ask"}` to restore prompt. `~`, `~/`, `$HOME`, `$HOME/` expanded for `external_directory`/`read`/`edit`; shell resources raw text.
- Shell scanner across Bash/Zsh/POSIX sh/PowerShell; malformed/dynamic commands fail if any shell deny rule applies; else require approval for whole command and `external_directory:*`.
- Approvals: `ask` → client replies `once`, `always` (durable project-scoped allow rules; never overrides configured deny), or `reject`.
- Shipped agents append policies: `build` allows questions; `plan` allows questions and denies edits except `~/.opencode/plan`; `general` denies questions & launching subagents; `explore` denies everything except shell/reads/globs/grep/webfetch/websearch/external dirs, asks `.env`; `title`/`summary` deny all; `compaction` base policy.
- `shell` runs with host user's filesystem/process/network authority; no OS-level sandbox documented.

### 9.3 Policies (hard allow/deny)

- `policies` top-level array of `{action, resource, effect}`; `effect` only `allow` or `deny` (binary, never prompts). Policies only tighten what permissions/providers would otherwise allow (a policy `allow` only lifts an earlier broader policy `deny`). `experimental.policies` deprecated alias merges into top-level `policies`.
- Actions: `provider.use`, `tool.use` (resource `<action>:<value>`, e.g. `shell:git push *`, `edit:*.env`, `read:*/.ssh/*`, `subagent:general`, `<mcp_tool>:*`), `integration.connect`, `integration.use` (`<integration>#<account>`), `mcp.use` (server name), `skill.use` (skill ID, MCP skill `<server>:<skill>`), `plugin.use` (unversioned package name or absolute path; Git/URL normalize to npm spec; only bare `*` wildcard for URLs), `websearch.use` (provider ID), `experimental.server.pair`.
- Matching: same whole-value wildcards `*`/`?`; pattern ending ` *` also matches no-arg value; within one file last match wins; no match → allowed. Higher-authority policies evaluated later and override narrower ones (reverse of ordinary settings).
- Policy authority (highest first): MDM/Group Policy → system `opencode.json(c)` → connected Console workspace → global `~/.config/opencode/opencode.json(c)` → direct `opencode.json(c)` (outer beats inner) → `.opencode/opencode.json(c)` (outer beats inner).
- Tool policy deny applies after agent rules and saved approvals, overriding `ask` and "Allow always". `tool.use` allow never grants access, only lifts earlier broader deny. `integration.use` before 2.2.3 covered MCP/skills/plugins; now split into `mcp.use`/`skill.use`/`plugin.use`.
- Source: https://opencode.ai/docs/policies/

### 9.4 Minimal settings example (from docs)

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "permissions": [
    { "action": "shell", "resource": "*", "effect": "ask" },
    { "action": "shell", "resource": "git status *", "effect": "allow" },
    { "action": "shell", "resource": "git diff *", "effect": "allow" },
    { "action": "shell", "resource": "git push *", "effect": "deny" },
    { "action": "external_directory", "resource": "*", "effect": "ask" }
  ],
  "policies": [
    { "action": "provider.use", "resource": "openai", "effect": "deny" }
  ]
}
```

### 9.5 Other relevant config keys

| Key | Type | Purpose |
|---|---|---|
| `model` | string `provider/model` | Global default model. Root default currently does **not** retain `#variant`; agent/command model references can select one. |
| `default_agent` | string | Primary agent used when session has none selected. |
| `instructions` | string[] | Extra instruction files/globs/URLs. |
| `skills` | string[] | Extra skill dirs/URLs. |
| `agents` | map<string, AgentConfig> | Agent definitions/overrides. |
| `commands` | map<string, CommandConfig> | Commands (each requires `template`). |
| `mcp` | object | `mcp.servers` and `mcp.timeout`. |
| `plugins` | array<string \| {package, options}> | Plugins and options. |
| `references` | map<string, string \| {path?, repository?, branch?, description?, hidden?}> | Named external dirs/Git repos. |
| `providers` | map | Provider/model settings (V2; V1 `provider` normalized). |
| `formatter` | boolean or map | Formatters run after write/edit/patch. |
| `snapshots` | boolean | Undo/revert filesystem snapshots. |
| `compaction` | object `{auto?, keep?:{tokens?}, buffer?}` | Auto compaction; buffer = share of context window kept free. |
| `watcher.ignore` | string[] | Ignore patterns. |
| `tool_output.max_lines`, `max_bytes` | integers | Tool result truncation limits. |
| `experimental.todo` | boolean | Adds `todowrite` tool (off in V2 by default). |
| `experimental.subagent_depth` | integer | Subagent nesting depth (default 2). |
| `update` | `"disable"\|"notify"\|"auto"` | Global-only update behavior (project ignored; default notify). |

### 9.6 Limits / not supported

- Config JSON/JSONC only (not TOML/YAML). No config size limits documented.
- No OS sandbox documented; shell has host authority; approvals and policies are guardrails.
- `lsp` accepted/preserved in V2 but V2 **does not run language servers, expose LSP tools, or produce diagnostics**.
- V1 accepted-but-unsupported fields ignored with warning: `logLevel`, `server`, top-level `subagent_depth`, `compaction.tail_turns`, `compaction.prune`, agent `name` in V1 JSON, enabled-only V1 MCP entry without `type`, V1 experimental `batch_tool`/`openTelemetry`/`primary_tools`/`continue_loop_on_deny`, V1 provider `id`/`whitelist`/`blacklist`, V1 provider-model `release_date`/`attachment`/`reasoning`/`temperature`/`experimental`/non-deprecated `status`/boolean `interleaved`.
- Source: https://opencode.ai/docs/migrate-v1/ , https://opencode.ai/docs/config/

---

## 10. Artifact kind 9 — Plugins

No separate `plugin.json` marketplace manifest documented; a plugin is npm package or local directory loaded by config/discovery.

### 10.1 Configuration & discovery

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "opencode-acme-plugin",
    "opencode-acme-plugin@1.2.0",
    "@acme/opencode-plugin",
    "./plugins/local",
    "../shared/plugin",
    "/absolute/path/plugin",
    "file:///home/me/plugins/local",
    { "package": "@acme/opencode-plugin", "options": { "agent": "reviewer", "strict": true } }
  ]
}
```

- Supported forms: npm names with versions/tags/ranges, npm-compatible Git specs (`github:acme/plugin#main`, `git+ssh://...`, `github:acme/plugins#main::path:packages/opencode-plugin`), local directories, `file://` paths (configured local paths must be directories; single files skipped).
- Relative paths resolve from config file containing entry. Plugin arrays from applicable config files applied low → high precedence (combined).
- Auto-discovery: direct `.ts`/`.js` files and immediate plugin package dirs in every `.opencode/plugins/` (project, scanning config dirs) and `~/.config/opencode/plugins/` (global). A `plugins/` dir beside project-root `opencode.json(c)` is **not** auto-discovered; configure explicitly. V2 also discovers legacy `.opencode/plugin/`.
- Control: prefix ID/wildcard with `-` to disable, `*` for every plugin, `.*` matches ID prefix; later ID re-enables. Built-in policy plugins `opencode.config.policy` and `opencode.provider.opencode` ignore removals.
- Sources: https://opencode.ai/docs/plugins/ , https://opencode.ai/docs/build/plugins/

### 10.2 Package structure

```json
{
  "name": "opencode-acme-plugin",
  "version": "1.0.0",
  "type": "module",
  "exports": {
    ".": "./src/index.ts",
    "./tui": "./src/tui.tsx",
    "./gui-experimental": "./gui/plugin.toml",
    "./rpc": "./src/rpc.ts"
  },
  "files": ["src", "gui"],
  "dependencies": { "@opencode/plugin": "latest" }
}
```

- **Server part** (`.` or `./server`): runs in OpenCode server with `@opencode/plugin`; adds tools, hooks, integrations, commands, agents, transforms. Entrypoint `export default Plugin.define({ id, setup(ctx) { ... } })`; id comes from server part.
- **TUI part** (`./tui`): terminal UI with `@opencode/plugin/tui`; TUI-only packages go in `~/.config/opencode/cli.json` `plugins`, not `opencode.json(c)`.
- **GUI part** (`./gui-experimental`): `plugin.toml` + CommonJS loaded by OpenCode Desktop; only from global `opencode.json(c)` plugins; declares own id.
- **RPC part** (`./rpc`): typed contract other parts/clients call.
- Local directory with `package.json` `name`+`exports` loads via exports; without them uses root files `server` (else `index`), `tui`, `rpc` (`.ts`/`.tsx`/`.js`) and `plugin.toml`.
- OpenCode docs do not document loading Claude Code's `.claude-plugin/plugin.json`; do not assume it works.
- Source: https://opencode.ai/docs/build/plugins/ , https://opencode.ai/docs/plugins/

### 10.3 What plugins can add/transform

- Tools: `ctx.tool.transform(editor)` with namespaces, name, description, JSON Schema/Schema input, `options: {namespace, codemode}`, `freeform: {type:"text"|"regex"|"lark"}`, `execute(input, context)` returning `{content, ...}`; `context.signal`, `context.progress`.
- Commands: `ctx.command.transform(editor)` `editor.add({name, description?, execute({sessionID, prompt, delivery})})`.
- Agents: `ctx.agent.transform(editor)` add/update/remove/default.
- Skills: `ctx.skill.transform(editor)` add/update/remove skills with `id`, `name`, `description`, `path`, `content`, `autoinvoke`; call `reload()` after external changes.
- Providers/models: `ctx.provider.transform`, `ctx.model.transform` add/remove/modify models/providers/settings/variants.
- MCP, references, websearch, sessions, storage (`ctx.storage`), etc. have plugin APIs.
- Hooks as in §8.
- Install/manage CLI: `opencode plugin add <pkg[@version]>`, `opencode plugin list [--builtin]`, `opencode plugin check`, `opencode plugin update [pkg]`, `opencode plugin remove <pkg>`; global package plugins only. Packages with `@latest`, version ranges, Git branches, `semver:` ranges auto-update on startup + every 24 h; bare names/Git repos/other tags stay pinned. `plugin add` does not accept tarballs or npm alias targets.
- Reload: watched config dir changes reload automatically; exact npm versions/commit hashes pinned; unwatched local dependency changes may need `opencode service restart`.
- Source: https://opencode.ai/docs/plugins/ , https://opencode.ai/docs/build/plugins/server/

### 10.4 Not supported / caveats

- No marketplace catalog format documented (no Claude `.claude-plugin/marketplace.json` / Codex `.agents/plugins/marketplace.json`). Distribution is npm/Git/local dirs/Console workspace. No `plugin.json` manifest.
- V1 plugin implementations do not run in V2; dual support via package exporting V1 `server()` and V2 `setup()`.
- Plugins execute in-process with host privileges; policies can `plugin.use` deny.
- No documented marketplace signing/trust review workflow.

---

## 11. Tool names, model names & mapping

### 11.1 Built-in tools / actions

OpenCode V2 **tool names are lowercase**; permission actions are lowercase strings extensible by plugins. Built-in tools documented: `read`, `glob`, `grep`, `edit`, `write`, `patch` (exposed for supported GPT models; others get edit/write), `shell`, `webfetch`, `websearch`, `generate_image`, `question`, `skill`, `subagent`, `execute` (Code Mode). Resource lookup tools: `list_mcp_resources` / `read_mcp_resource` (permission actions `opencode_list_mcp_resources`, `opencode_read_mcp_resource`). Code Mode exposes session utilities (`opencode_session_rename`, `opencode_session_move`), worktrees (`worktree_create`, `worktree_list`, `worktree_remove`), `browser` namespace.

Mapping to permission actions: `read`→`read`; `edit`/`write`/`patch`→`edit`; `shell`→`shell`; `skill`→`skill`; `subagent`→`subagent`; `question`→`question`; `webfetch`→`webfetch`; `websearch`→`websearch`; MCP tool `<server>_<tool>`; Code Mode `execute`; paths outside Location/worktree additionally `external_directory`.

Sources: https://opencode.ai/docs/tools/ , https://opencode.ai/docs/permissions/#actions

### 11.2 Model identifiers

- Format `provider/model` with optional `#variant`, e.g. `anthropic/claude-sonnet-5-5`, `anthropic/claude-sonnet-5-5#high`, `openai/gpt-6.1-sol#high`, `opencode/deepseek-v4.1-flash#review`.
- Root config `model` uses `provider/model` but root default currently does **not** retain `#variant`; agent/command model refs can select variant.
- Variants are array entries under provider model config `variants: [{ id, settings?, body? }]` in V2; JSON agents may use object `{providerID, model, variant}`.
- `generate_image` default model `experimental.image_generate.model` `providerID/modelID#variant`; `video_generate` similarly.
- Custom provider shape V2: `{ package: "aisdk:@ai-sdk/openai-compatible", settings: { baseURL, apiKey } }` (V1 `npm`, `api`, `options` normalized). `settings` for provider package options, `body` for provider JSON fields, `variants[].settings`/`body`.
- Sources: https://opencode.ai/docs/config/ , https://opencode.ai/docs/migrate-v1/

### 11.3 Conceptual mapping

| OpenCode concept | Generic concept |
|---|---|
| `AGENTS.md` (+ `CLAUDE.md` fallback) + `instructions` | Always-on instructions (nested files = directory scoping) |
| `.opencode/skills/**/SKILL.md` | Agent Skill; body loaded via `skill` tool / `@skill-id` |
| `.opencode/commands/*.md` or `commands` JSON | Slash command/prompt template with `$ARGUMENTS`, `$N`, `!` shell, optional subagent |
| `.opencode/agents/*.md` / `agents` JSON | Agent/subagent definition (mode, model, system, permissions) |
| `mcp.servers` | MCP server (local stdio / remote Streamable HTTP) |
| Plugins (`.opencode/plugins`, `plugins` array) | Extension bundle + runtime hooks + transforms |
| `permissions` array | Ordered allow/ask/deny rules |
| `policies` | Hard binary allow/deny, managed/global overrides |

---

## 12. Conversion notes — what is lossy

### 12.1 Into OpenCode (other harness → OpenCode)

- **Instructions**: OpenCode reads `AGENTS.md` and falls back per-directory to `CLAUDE.md`; Claude `CLAUDE.md` + `CLAUDE.local.md` → `AGENTS.md` (local file folded into global/nested). Claude `@import` lines not expanded; inline or use `instructions`. Codex `AGENTS.override.md` has no special override; merge/rename. Ordering: OpenCode loads workspace→ancestors **nearest-first** after global; Codex loads root→cwd; Claude broad→specific. OpenCode `instructions[]` and CLAUDE.md fallback have no Codex equivalent; Codex `project_doc_fallback_filenames`/`AGENTS.override.md` have no OpenCode equivalent.
- **Auto memory**: Claude auto memory and Codex Memories have no OpenCode equivalent; export as static instructions loses auto-update/recall.
- **Rules**: Claude `.claude/rules/*.md` with `paths` and Codex `.rules` have no OpenCode conditional-rule format. Split Claude path rules into nested `AGENTS.md` (directory-level) or skills; glob semantics lost. Codex Starlark `.rules` map only approximately to `permissions`/`policies` `shell` patterns (argv-prefix union + most-restrictive vs whole-string wildcards + last-match-wins).
- **Skills**: OpenCode auto-discovers `.claude/skills` and `.agents/skills` directory form (`SKILL.md`); flat `.claude/commands/*.md` are not auto-loaded. `description` works; `name` is display label; ID from path. `disable-model-invocation: true` → `metadata.opencode/autoinvoke: false` (or same field). `license`/`compatibility` accepted but ignored; `allowed-tools`, `disallowed-tools`, `model`, `effort`, `context: fork`, `agent`, `arguments`, `when_to_use`, `argument-hint`, `paths`, `hooks`, `shell` have no OpenCode skill equivalents. Claude `` !`cmd` ``/`$ARGUMENTS` inside skills don't exist — move prompt templates into OpenCode commands. Codex `agents/openai.yaml` `policy.allow_implicit_invocation: false` → `opencode/autoinvoke: false`; `dependencies.tools` has no skill-level equivalent. Normalize names with colons/uppercase/spaces to lowercase kebab path IDs.
- **Commands**: Claude legacy `.claude/commands/` → `.opencode/commands/` (body prompt; same fields minus `name`/`paths`), namespace separator differs (`:` vs `/`). Rewrite `$ARGUMENTS[N]`/named `$name` to `$1..$N`/`$ARGUMENTS` (OpenCode highest positional consumes rest, missing → empty; Claude missing indexed literal, named missing empty). OpenCode `agent`/`model`/`subagent` fields have no per-command Claude equivalent except skill fields (`agent` only with `context: fork`). OpenCode commands are user slash commands; skills handle model auto-invocation. Codex deprecated prompts `/prompts:name` with `$KEY=value` → positionalize. OpenCode shell blocks run **outside** tool permission flow; Claude skill `` !`cmd` `` runs with permission checks.
- **Workflows**: Claude `.claude/workflows/*.js` and Codex multi-agent prompts have no OpenCode workflow format; re-express as commands with `subagent: true`, agents, or a plugin — losing `agent/pipeline/parallel/phase/log`, schema validation, resumable runs, `/workflows` UI.
- **Agents/subagents**: Claude Markdown+YAML agents → OpenCode Markdown/JSONC agents: `name`→path/ID or explicit name; `description`→`description`; body→`system`; model alias → `provider/model[#variant]`; `tools` allowlist approximated by `permissions` actions/resources; `permissionMode` rewritten as permissions; `skills` preload, `mcpServers`, `hooks`, `maxTurns` (OpenCode `steps` limits model steps, not identical), `memory`, `background` (OpenCode subagents always background), `isolation`, `omitClaudeMd`, `initialPrompt` lossy; `color` maps to hex color. Codex TOML agents map to `mode: subagent`, `system`, model; feature disables → permissions; Codex inherits parent sandbox/approval/MCP while OpenCode subagent uses its own permissions.
- **MCP**: Claude `.mcp.json` `mcpServers.<name>` → `mcp.servers.<name>`; Claude `stdio` → `type:"local"` with `command` array (`command` + `args` concatenated), `env`→`environment`; url + no type must add `type:"remote"`; Claude `http`/`streamable-http` → `remote`; Claude `sse`/`ws` have no OpenCode transport. Claude `${VAR}`/`${VAR:-default}` → OpenCode `{env:VAR}` (no default syntax; missing → empty); also `{file:...}`. OAuth: Claude `clientId`/`callbackPort`/`scopes` → OpenCode `client_id`/`callback_port`/`scope`; OpenCode adds `redirect_uri`, `auth_server_metadata_url`. Timeouts: Claude per-server ms vs OpenCode object ms (`startup`/`catalog`/`execution`); no `alwaysLoad`/`headersHelper` equivalents. Tool naming: Claude `mcp__server__tool` → OpenCode `<normalized-server>_<tool>` (hyphens preserved in OpenCode, converted to `_` in Claude). Codex `[mcp_servers.*]` → `command`/`args` split into array; `env`→`environment`; `env_vars` no direct equivalent; `oauth`/`bearer_token_env_var`/`http_headers`/`http_headers_helper` → `oauth`/`headers`/env substitution (helper unsupported); `enabled=false`→`disabled=true`; `startup_timeout_sec`/`tool_timeout_sec` → `timeout.startup`/`timeout.execution` ms; `enabled_tools`/`disabled_tools`/approval modes → permission rules on `<server>_<tool>` / policies. SSE/WS lossy both ways. Plugin MCP servers only via plugin transforms.
- **Hooks**: Claude settings `hooks` JSON and Codex `hooks.json`/inline `[hooks]` cannot be converted declaratively; write a TS/JS V2 plugin using `ctx.session.hook`, `ctx.tool.hook`, `ctx.shell.hook`, `ctx.permission.hook`. Approximate mapping: `PreToolUse`→`tool.execute.before`; `PostToolUse`→`execute.after`; `UserPromptSubmit`→`session.hook("prompt")`; `SessionStart`→plugin `setup`/context hook (no exact session-start hook); `SessionEnd`→cleanup function (unload, not session end); `Stop`/`SubagentStop`/`PreCompact`/`PostCompact`/`PermissionRequest`/`Notification` have no 1:1 hook (`permission.evaluate` closest to gates; `compaction` hook is before summary generation); `PreModelRequest`→`session.hook("context")`/`model.request`. Claude handler types `http`/`mcp_tool`/`prompt`/`agent` have no OpenCode hook types (plugin can call HTTP/tools manually). Codex trust review has no equivalent.
- **Permissions/settings**: Claude `permissions.allow/ask/deny` → OpenCode ordered rules; precedence differs (Claude deny>ask>allow globally vs OpenCode last-match + agent rules appended last; only managed policies hard-block). Claude modes approximated via per-agent permissions (`plan`≈plan agent denials; `dontAsk`≈default deny; `bypassPermissions`≈allow `*`, but policies still apply). `additionalDirectories` ↔ `external_directory` allow rules + `references`. `denyInsteadOfPrompting`/`disableBypassPermissionsMode`/`sandbox`/`statusLine`/`outputStyle`/`enabledPlugins`/`extraKnownMarketplaces`/`skillOverrides`/`disableBundledSkills`/`disableAllHooks` have no direct OpenCode equivalents. Codex `approval_policy`/`sandbox_mode`/`sandbox_workspace_write`/`[permissions.*]` have no direct OpenCode equivalents; Starlark `.rules` cannot be mechanically mapped to OpenCode wildcard shell rules.
- **Plugins**: Claude plugin dirs (`.claude-plugin/plugin.json`, skills/commands/agents/hooks/.mcp.json/workflows/output-styles/themes/LSP) and Codex plugin dirs (`plugin.json`/`.codex-plugin/plugin.json`, `skills/`, `mcp.json`/`.mcp.json`, `hooks/`, `assets/`) don't translate directly. OpenCode plugin must be TS/JS package/`.opencode/plugins/` module; skills can be copied; commands/agents re-created; hooks/MCP re-implemented. Claude `${CLAUDE_PLUGIN_ROOT}`/`${CLAUDE_PLUGIN_DATA}`/`${user_config.KEY}` and Codex `${PLUGIN_ROOT}`/`${PLUGIN_DATA}` have no manifest equivalent; OpenCode plugins use `ctx.location`, `ctx.options`, `ctx.storage`. Marketplaces have no OpenCode equivalent; npm/Git/local dirs in `plugins` array are distribution.
- **V1 → V2**: V1 `permission`/`agent`/`command`/`plugin`/`mcp` maps accepted/normalized, but nested mixing is bounded (`mcp`, `compaction`, `experimental` only; keep each agent/provider/command/model entry entirely one format). V1 plugin code requires port. V1 `mode`/legacy dirs still discovered.
- **Claude Code side-by-side**: OpenCode reads `~/.claude/CLAUDE.md` only as global fallback when no global `AGENTS.md`; per-directory `CLAUDE.md` fallback. Auto-discovers `.claude/skills` and `.agents/skills`, but **not** `.claude/rules`, `.claude/agents`, `.claude/commands`, `.mcp.json`, hooks, or plugins.

### 12.2 Out of OpenCode (OpenCode → other harness) quick lossy list

- Nested `AGENTS.md` nearest-first order/combine; per-directory `CLAUDE.md` fallback; `instructions` globs/HTTP URLs; hot instruction-update behavior.
- `references` named local/Git directories (closest: Claude `--add-dir`/permissions dirs, Codex trusted projects/roots).
- Commands `agent`, `subagent` background child, `subtask` alias; `!` shell outside permission flow; composer attachments; `/team/review` slash nested names.
- Agents `mode: all`, `steps`, `hidden`, hex `color`, `disabled`, `request` overlays, Markdown+JSON merge, built-ins, per-agent permissions append, `question`/`external_directory` actions.
- Permissions last-match + base allow-all/.env asks; policies hard allow/deny, authority ordering, Console policy delivery, `plugin.use`/`mcp.use`/`skill.use`.
- Plugins/runtime hooks/transforms/tools/freeform tools/RPC/GUI/TUI parts; npm/Git/local distribution; `ctx.storage`/`ctx.options`; V2 hook API (`ctx.event.subscribe`).
- MCP `codemode`, `protocol` (`2026-07-28`/legacy), `pool`, timeout object, `{file:}`/`{env:}` substitution, OAuth CIMD/DCR, MCP skills extension, session ID metadata, `<server>:<prompt>` commands.
- Model `provider/model#variant` notation; providers/settings/variants shape.
- V1→V2 normalization is one-way convenience; exporting V2 native config into V1 loses V2 fields.

### 12.3 Open questions / UNVERIFIED

- No documented maximum lengths for instruction files, skill body, command templates, or agent files. **UNVERIFIED**.
- Exact handling of unknown skill frontmatter fields beyond `license`/`compatibility` not spelled out. **UNVERIFIED**.
- Whether OpenCode supports transports beyond local stdio and remote Streamable HTTP (e.g. hidden SSE) not documented. **UNVERIFIED**.
- OpenCode Console harness pages (`/docs/console/harnesses/*`) not fetched; concern Console running other harnesses, not OpenCode customization format.

---

## 13. Addendum — OpenCode V1 schema and dialect support (2026-12-18)

The main body above documents OpenCode **V2**, whose docs are served at
`https://opencode.ai/docs/`. The current **stable** npm release
`opencode-ai@1.19.6` is a V1 CLI: it rejects the V2 top-level `permissions`
array with `V2 permissions are not supported by OpenCode V1. Use V1
"permission" rules or run opencode2.` Because one invalid top-level key
invalidates the whole project config, harness-bridge writes **V1 by default**
(`opencode.configVersion: 1`; CLI `--opencode-config v1`), while
`--opencode-config v2` keeps the native V2 output.

Sources for this addendum:

- `https://opencode.ai/docs/migrate-v1/` (breaking changes, V1→V2 key mapping)
- V1 docs: `https://opencode.ai/v1/docs/config`,
  `/permissions`, `/agents`, `/commands`, `/mcp-servers`, `/skills`
- The embedded V1 schema summary in the `opencode-ai@1.19.6` binary
  (`opencode debug skill`, built-in `customize-opencode` skill).
- Empirical probes against `opencode-ai@1.19.6` in the sandbox image
  (`hb-sandbox:latest`) using `opencode.real debug config`,
  `opencode.real agent list`, `opencode.real mcp list`,
  `opencode.real debug agent <name>`, `opencode.real debug skill`.

### 13.1 V1 top-level config

- `$schema` is still `https://opencode.ai/config.json`.
- `agent` (singular map) and deprecated `mode` map (entries become primary
  agents), not `agents`.
- `command` (singular map), not `commands`.
- `permission` object keyed by tool, not `permissions` array.
- `mcp.<name>` directly (not `mcp.servers`); `mcp.timeout` (object) is V2 —
  V1 uses `experimental.mcp_timeout` (number, ms).
- `skills` is `{paths?: string[], urls?: string[]}` in V1, not an array.
- `plugin`, `provider`, `reference`, `snapshot`, `attachment`,
  `autoupdate`, `compaction.{preserve_recent_tokens,reserved}` are the V1
  spellings (V2: `plugins`, `providers`, `references`, `snapshots`, `media`,
  `update`, `compaction.{keep,buffer}`).
- Unknown top-level keys are rejected by the V1 schema, so V1 emission keeps
  only V1-known keys; V2-only keys are dropped with `dropped`/`lossy`
  diagnostics.
- V1 CLI probes in `opencode-ai@1.19.6`: a `permissions` array → exit 1
  (`Configuration is invalid`); `mcp.servers` is normalized to direct
  `mcp.<name>` (with `disabled:false` → `enabled:true`), `agents` to `agent`,
  `commands` to `command`, `skills` array to `{paths, urls}`, `snapshots`/
  `media` to `snapshot`/`attachment`, and `compaction.{keep,buffer}` to
  `{preserve_recent_tokens,reserved}`. `plugins` and `providers` were
  accepted by the probe but did not appear in the resolved config (not
  implemented as V2 shapes in 1.19.6). Because these V2 shapes are not native
  V1 and older 1.x releases reject them, harness-bridge emits the documented
  V1 forms.

### 13.2 V1 `permission` object

- Top-level value may be a shorthand string (`"permission":"allow"`) or an
  object keyed by permission key.
- Keys documented in V1: `read`, `edit` (covers write/edit/apply_patch),
  `glob`, `grep`, `list`, `bash`, `task`, `todowrite`, `external_directory`,
  `webfetch`, `websearch`, `lsp`, `skill`, `question`, `doom_loop`, plus
  wildcard keys such as `*` and MCP tool patterns (`<server>_*`).
- Pattern objects (`{ "*": "ask", "git status *": "allow" }`) are accepted
  only for `read`, `edit`, `glob`, `grep`, `list`, `bash`, `task`,
  `external_directory`, `lsp`, `skill`; the others accept only a flat
  `allow|ask|deny` string. Probe:
  `{"permission":{"webfetch":{"https://a.com":"allow"}}}` → exit 1
  (`Expected PermissionActionConfig`). Pattern evaluation is last-match-wins
  within a tool; harness-bridge emits allow→ask→deny and reports a `lossy`
  diagnostic when distinct effects are collapsed.
- V2 action names map to V1 keys: `shell`→`bash`, `subagent`→`task`,
  `write`/`patch`→`edit`, `todowrite`→`todowrite`. V2-only actions
  (`execute`, `generate_image`, `opencode_list_mcp_resources`,
  `opencode_read_mcp_resource`) have no V1 permission key and are dropped
  with a diagnostic.

### 13.3 V1 MCP (`mcp.<name>`)

- Local: `{ type: "local", command: string[], cwd?, environment?,
  enabled?: boolean, timeout?: number }`. `command` is an array (never a
  string); `enabled` replaces V2 `disabled`; `timeout` is a single number in
  milliseconds (not a `{startup,catalog,execution}` object).
- Remote: `{ type: "remote", url, headers?, enabled?, timeout?,
  oauth?: false | { clientId?, clientSecret?, callbackPort?, redirectUri?,
  scope? } }`. V1 OAuth fields are camelCase (V2 uses snake_case).
- `type` is required in both dialects. SSE is not documented in V1 or V2.

### 13.4 V1 agent frontmatter / JSON `agent` entries

- Markdown file `.opencode/agents/<name>.md` (also legacy `agent/`):
  frontmatter fields `name`, `model`, `variant`, `description`, `mode`
  (`primary|subagent|all`), `hidden`, `color`, `steps`, `options`,
  `permission` (V1 object), `tools` (deprecated boolean map), `disable`,
  `temperature`, `top_p`; body is the prompt.
- V2 markers `permissions`, `request`, `system`, `disabled` make a file be
  read as V2; mixing them with V1 fields loses the V1 fields. Harness-bridge
  V1 emission therefore translates `permissions` array → V1 `permission`
  object, V2 `disabled` → V1 `disable`, and drops `request`/`system` with
  diagnostics. `tools`/`disallowedTools` are approximated as
  `permission: {"*":"deny", ...}`.
- Model variants: V1 uses separate `model: provider/model` + `variant: high`.
  Probe: `model: nan/qwen4-35b-a3b#high` parses `modelID` as
  `qwen4-35b-a3b#high` (variant not separated), whereas `model` + `variant`
  yields `modelID: qwen4-35b-a3b` and `variant: high`. V1 emission splits
  `provider/model#variant`; V2 JSON `{providerID, model, variant}` objects are
  flattened to V1 model + variant.
- JSON config uses the `agent` map (and deprecated `mode` map); fields
  `prompt`, `permission`, `tools`, `disable`, `maxSteps` are V1 spellings
  (`system`, `permissions`, `disabled`, `steps` are V2).

### 13.5 V1 commands

- Markdown `.opencode/commands/**/*.md` (also legacy `command/`) and JSON
  `command` map. Frontmatter: `description`, `agent`, `model`, `variant`,
  `subtask` (V2 renamed it to `subagent`; `subtask` remains accepted by V2 as
  a deprecated alias). Probe: V1 ignores `subagent: true` in command
  frontmatter but keeps `subtask: true`. Template is the Markdown body (no
  `template` frontmatter key).
- Placeholders: `$ARGUMENTS`, `$1`.. positional (1-based), `` !`cmd` `` shell
  blocks. V2 docs say `@path` is not expanded in stored templates; the V1
  commands page documents `@file` inclusion — harness-bridge keeps its
  conservative V2-compatible behavior and treats `{{FILE:path}}` as lossy
  with a readable fallback for commands.

### 13.6 V1 skills

- `.opencode/skills/<id>/SKILL.md` (also `.opencode/skill/`). Frontmatter:
  `name` **required** and must match the directory name (`^[a-z0-9]+(-[a-z0-9]+)*$`,
  1–64 chars), `description` required (1–1024 chars), optional `license`,
  `compatibility`, `metadata` (string→string map). Probe: a skill without
  `name` was not discovered by `opencode debug skill`.
- V1 docs state OpenCode 1 does not use `metadata` to control slash commands
  or automatic skill selection, and `disable-model-invocation` is not a V1
  field. V1 emission therefore writes `name: <folder>`, omits
  `disable-model-invocation` and `metadata.opencode/autoinvoke`, and emits
  `lossy` diagnostics for those V2-only auto-invocation controls.
- Placeholder substitution: **none** in skills in either V1 or V2 (only
  commands expand `$ARGUMENTS`/`$n`/shell blocks). Skills with canonical
  placeholders get readable fallbacks + `lossy` diagnostics.

### 13.7 Read path

`opencode` read accepts V1 and V2 simultaneously: `mcp.servers` and direct
`mcp.<name>` (plus V1 `enabled` and numeric `timeout`), `permissions` array
and `permission` object, `agents` and `agent`/`mode` maps, `commands` and
`command` maps, and file-based V1 agents/commands/skills. V1 `subtask` is
normalized to `subagent`; `model` + `variant` is combined into
`provider/model#variant`. When both V1 and V2 spell a permission block, the
native V2 `permissions` array wins (matching V2 normalization precedence).
