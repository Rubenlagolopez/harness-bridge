# OpenCode (anomalyco / sst) — Harness Artifact Research

Research date: **2026-12-17**. Sources are the official OpenCode **V2** docs at `opencode.ai/docs/` (fetched as Markdown). OpenCode 2 is the current version; V1 config syntax is still accepted and normalized in memory, but the V1 plugin API does **not** run in V2. Docs mention fixes/behavior in OpenCode 2.2.3 and 2.2.6 in the policies page. V1 is documented as migrating to V2 via `/docs/migrate-v1`.

Official source of truth statement: "opencode.ai is the source of truth for OpenCode... The current version is OpenCode v2." The JSON schema is `https://opencode.ai/config.json` (CLI client schema `https://opencode.ai/v2/cli.json`).

## 1. Overview & documentation URLs consulted

| Topic | Official URL |
|---|---|
| Docs index / intro | https://opencode.ai/docs/ |
| Quickstart / install | https://opencode.ai/docs/ (Intro) |
| Config | https://opencode.ai/docs/config/ |
| Instructions (`AGENTS.md`) | https://opencode.ai/docs/instructions/ |
| Agents | https://opencode.ai/docs/agents/ |
| Skills | https://opencode.ai/docs/skills/ |
| Commands | https://opencode.ai/docs/commands/ |
| Plugins (config/use) | https://opencode.ai/docs/plugins/ |
| Building plugins (overview) | https://opencode.ai/docs/build/plugins/ |
| Plugin server API & hooks | https://opencode.ai/docs/build/plugins/server/ |
| MCP servers | https://opencode.ai/docs/mcp-servers/ |
| Permissions | https://opencode.ai/docs/permissions/ |
| Policies | https://opencode.ai/docs/policies/ |
| Tools | https://opencode.ai/docs/tools/ |
| References | https://opencode.ai/docs/references/ |
| Migrate from V1 | https://opencode.ai/docs/migrate-v1/ |
| CLI settings (`cli.json`) | https://opencode.ai/docs/cli/config/ |
| Plugins (CLI usage) | https://opencode.ai/docs/cli/plugins/ |
| Config JSON Schema | https://opencode.ai/config.json |

Key V2 shape changes (V1 still accepted/normalized):

- `permission` (object keyed by tool) → `permissions` (ordered array of `{action, resource, effect}`); `bash`→`shell`, `task`→`subagent`, `write`/`patch`→`edit`.
- singular `agent` → `agents` (and deprecated `mode` map → primary agents); `prompt`→`system`, `disable`→`disabled`, `maxSteps`→`steps`; separate `variant` joined into model as `#variant`.
- `command` → `commands`; `subtask`→`subagent` (deprecated alias still accepted).
- `plugin` → `plugins`; config local plugin paths must be directories; V1 plugin API incompatible with V2.
- `mcp` servers moved under `mcp.servers`; `enabled` → `disabled`; OAuth fields snake_case; `timeout` split into `{catalog, execution}` (plus global `mcp.timeout`).
- `skills` config becomes one array of paths/URLs (was `{paths, urls}`).
- `references` (was deprecated singular `reference`); `providers` (was `provider`); `snapshots` (was `snapshot`); `media` (was `attachment`).
- Terminal client config moves from layered `tui.json(c)` to one global `~/.config/opencode/cli.json` (auto-migrated).
- Source: https://opencode.ai/docs/migrate-v1/

---

## 2. Artifact kind 1 — Project/global instruction & memory files

### 2.1 Locations

| Scope | Path | Notes |
|---|---|---|
| Global | `~/.config/opencode/AGENTS.md` | Loaded first in every session. |
| Global compatibility fallback | `~/.claude/CLAUDE.md` | Used when no global `~/.config/opencode/AGENTS.md`. |
| Project/ancestor | `AGENTS.md` in the workspace and ancestors up to home, or up to project root when workspace is outside home | Loaded nearest-first after the global file. |
| Per-directory fallback | `CLAUDE.md` in any directory without `AGENTS.md` | Per-directory fallback in V2 (a root `AGENTS.md` no longer hides a nested `CLAUDE.md`). |
| Descendants | `AGENTS.md` below workspace | Loaded on demand when a file is read or directory listed; nearest-first, deduplicated. |
| Configured extras | `instructions` array in `opencode.json(c)` | Additional files, globs, `~/` paths, absolute paths, HTTP(S) URLs. |
| System dir | `/etc/opencode/` (Linux), `/Library/Application Support/opencode` (macOS), `%ProgramData%\opencode` (Windows) | System directory can load `opencode.json(c)`, `agents/`, `commands/`, `skills/`, `plugins/`; see Config. |
| Auto memory | — | **Not documented as a feature** in OpenCode v2 docs. No auto-generated memory directory/index file is described. |

Sources: https://opencode.ai/docs/instructions/ , https://opencode.ai/docs/config/ , https://opencode.ai/docs/migrate-v1/

### 2.2 Format, imports, ordering

- Format: plain **Markdown**, no frontmatter schema, no required headings.
- **No import syntax** (`@path` etc.) is documented for `AGENTS.md`; use `instructions` config array for composition.
- Discovery & order: global file first, then every `AGENTS.md` from current workspace **toward** home/project root (nearest first, then parents), as in:

```text
~/.config/opencode/AGENTS.md
packages/web/AGENTS.md
packages/AGENTS.md
AGENTS.md
```

All are **combined**; OpenCode does not resolve conflicts between them.

- Initial prompt assembly order (docs): (1) selected agent/provider system prompt → (2) Code Mode tool guidance when enabled → (3) MCP server, reference, and skill guidance → (4) global + project `AGENTS.md`, then configured instructions → (5) built-in date/environment context → (6) session-specific instructions supplied through the API.
- Nested files discovered below workspace load into history nearest-first, deduplicated while their entry remains in model-visible history; reading same area again normally does not re-inject; if compaction/revert removes the entry, a later read can reload.
- Live updates: edits to global or upward-discovered `AGENTS.md` while a session is running are detected before the next model request and sent as an instruction update. Edits to an already-loaded nested file are **not** auto-detected; start a new session.
- Env switches: `OPENCODE_DISABLE_PROJECT_CONFIG=1` skips project `AGENTS.md` discovery (global still loads); `OPENCODE_DISABLE_CLAUDE_CODE_PROMPT=1` skips every `CLAUDE.md`; `OPENCODE_DISABLE_CLAUDE_CODE=1` also skips `.claude` skills. Server reads env at start; background service uses `opencode service set env` + `opencode service restart`.
- Source: https://opencode.ai/docs/instructions/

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
| `http://` / `https://` | Fetched when config loads, 5-second timeout |

Configured instructions load **after** `AGENTS.md` files, in listed order; entries from every config document are combined. Local files update like `AGENTS.md`; new glob matches load on next config change; missing files / failed URLs are skipped (or keep last fetched content). With `OPENCODE_DISABLE_PROJECT_CONFIG=1` or workspace outside project, relative entries resolve against global config dir.

Source: https://opencode.ai/docs/instructions/#configuration

### 2.4 Minimal real example (from docs)

```md
# Project instructions

- Run `bun typecheck` after changing TypeScript.
- Keep database queries in `src/database`.
- Do not edit generated files directly.
```

### 2.5 Size limits

- **No size limit documented** in the instructions/config/skills docs (UNVERIFIED whether a hidden cap exists). HTTP fetch timeout is 5 seconds.

### 2.6 Not supported

- No auto-memory store / `MEMORY.md` generated by OpenCode (not documented).
- No `@file` import syntax in `AGENTS.md`.
- No `AGENTS.override.md` or `.agents/` project-instruction file convention (skills live under `.agents/skills`, but project instructions are `AGENTS.md` / `CLAUDE.md` only).
- No conflict resolution; all files combine.

---

## 3. Artifact kind 2 — Scoped / conditional rules

**Not supported as a dedicated artifact kind in OpenCode V2.**

OpenCode documents no `.opencode/rules/` directory, no glob/path-scoped rule files, and no rule frontmatter (`paths`, `globs`, `alwaysApply`, etc.). The closest mechanisms are:

1. **Directory-scoped instructions**: nested `AGENTS.md` files apply by directory tree; descendant files load on demand when the agent reads/lists a target below them. Ordering: nested loaded nearest-first; parent files still loaded; no override conflict resolution. Sources: https://opencode.ai/docs/instructions/
2. **Agent-specific system prompts**: each custom agent's `system`/Markdown body is its system prompt; project instructions, skills, references, and other instruction sources are still added. Source: https://opencode.ai/docs/agents/#system
3. **Tool/resource restrictions**: `permissions` array rules (`action`, `resource`, `effect`) scoped per action/resource/path/agent, and `policies` for hard allow/deny. Source: https://opencode.ai/docs/permissions/ , https://opencode.ai/docs/policies/
4. **Skills**: on-demand, optional `skill` permission rules by skill ID. Source: https://opencode.ai/docs/skills/
5. **References**: named local/Git directories advertised to the agent when given a `description` (requires client attachment; does not grant permissions). Source: https://opencode.ai/docs/references/

No conditional-rule field schema exists; anything expecting glob-scoped instructions must be converted by splitting into nested `AGENTS.md` files (directory-level only) or into skills/plugins (conditional loading via model or plugin code).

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
| V1 legacy | `.opencode/skill/` also discovered in V2; use `.opencode/skills/` |

Within each source, either form works:

```text
skills/
├── review.md
└── git-release/
    └── SKILL.md
```

- Markdown files must be at source root (e.g. `skills/review.md`); `SKILL.md` can be nested under grouping dirs (`skills/teams/release/SKILL.md`).
- A directory containing `SKILL.md` is one skill; OpenCode does not search inside it for more skills.
- Hidden files/dirs and `node_modules` skipped; search stops **6 directories** below source root.
- Source: https://opencode.ai/docs/skills/#discovery

### 4.2 Frontmatter schema

All frontmatter is optional at runtime; unknown/portability fields are accepted/ignored. `SKILL.md` body is Markdown loaded when the skill is used.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string | No | Display name label; defaults to path-derived ID. **Does not set ID.** |
| `description` | string | Recommended | Summary showing skill to the model. Skills **without a description are not advertised** to the model (still loadable if invoked explicitly by ID). |
| `metadata` | map; key `opencode/autoinvoke` | No | `metadata.opencode/autoinvoke: false` hides skill from model's available list while keeping it registered/loadable by ID. |
| `disable-model-invocation` | boolean | No | `true` = same effect as `opencode/autoinvoke: false`. If both set, `opencode/autoinvoke` wins. |
| `license`, `compatibility` | strings | No | Portable Agent Skills fields; **accepted but not interpreted** by V2. |

No other frontmatter fields (`allowed-tools`, `paths`, `model`, `agent`, `context`, etc.) are documented; they would be unknown/accepted but not interpreted (UNVERIFIED beyond the portability note).

Source: https://opencode.ai/docs/skills/#frontmatter

### 4.3 IDs & loading

- Skill **ID is path-derived and case-sensitive**: `<source>/git-release.md` → `git-release`; `<source>/git-release/SKILL.md` → `git-release`; `<source>/teams/release/SKILL.md` → `release`.
- Recommended portable ID pattern: `^[a-z0-9]+(-[a-z0-9]+)*$`, 1–64 chars, aligned with directory name; **V2 does not enforce** the pattern, length, name/dir match, or description max length.
- Loading: at each model step, OpenCode advertises permitted skills that have a `description` and don't opt out of auto-invoke, listing only ID, name, description (not body). Model calls `skill` tool with `{"id": "git-release"}`; user can mention `@skill-id` in prompt to load.
- OpenCode adds body (without frontmatter) to conversation, provides skill's base directory and a sample of **up to ten** supporting file paths for directory-based skills. Supporting file contents are not loaded automatically; flat Markdown skills get no neighbor file list.
- Paths inside skill are relative to the directory containing `SKILL.md`.
- Source: https://opencode.ai/docs/skills/#ids , https://opencode.ai/docs/skills/#loading

### 4.4 Minimal real example (from docs)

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

Skills are selected by ID; later-registered source supplies the skill loaded. Sources registered lower → higher precedence:

1. Built-in skills
2. `.claude/skills` (global first, then farthest ancestor → current dir)
3. `.agents/skills` (global first, then farthest ancestor → current dir)
4. `~/.config/opencode/skills`
5. Project `.opencode/skills` (farthest ancestor → current dir)
6. Explicit `skills` config entries, in config priority and array order

`skills` arrays from every config combine rather than replace. Source: https://opencode.ai/docs/skills/#precedence , https://opencode.ai/docs/skills/#sources

### 4.6 Extra sources: HTTP catalogs

`skills: ["https://example.com/opencode/skills/"]` loads a catalog from `<base-url>/index.json`:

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

Files downloaded from `<base-url>/<name>/<file>`; paths must be safe, relative, same-origin; entry file must include `SKILL.md` or `<name>.md`; increment `version` to refresh cache. Source: https://opencode.ai/docs/skills/#catalogs

### 4.7 Argument placeholders / dynamic context

- OpenCode **does not document** argument placeholders (`$ARGUMENTS`, `$1`, `{{args}}`, etc.), shell command injection (`` !`cmd` ``), or dynamic file interpolation inside skills. Skills are loaded instructions; supporting scripts are read/run by the agent through normal tools (subject to permissions). Marked **Not supported / not documented**.
- Source: https://opencode.ai/docs/skills/ (no such section), contrast with https://opencode.ai/docs/commands/#arguments

### 4.8 Permissions & limits

- `skill` permission action with resource = skill ID (or `<id>@sha256:<hash>` for MCP skills); rules in order, last match wins; `allow` advertises/loads, `ask` asks, `deny` hides and rejects. Put under `agents.<id>.permissions` for one agent. Note: agent-level rules run after every top-level rule including managed ones, so a user config can relax managed `ask`; use managed `policies` with `skill.use` to hard-block (e.g. `{action:"skill.use", resource:"*:*", effect:"deny"}`). Sources: https://opencode.ai/docs/skills/#permissions , https://opencode.ai/docs/permissions/#agents
- Search stops **6 directories** below each source root. **No maximum description length** enforced in V2. No skill body size cap documented (UNVERIFIED).
- MCP skill version freshness: permission resource `*@sha256:*` ask rule triggers on new version; "Allow always" saves exact version.

### 4.9 Not supported

- No skill command arguments or `!` shell injection in skills (use **commands** for `$ARGUMENTS`/`$1` and shell blocks; see kind 4).
- No skill frontmatter for tools, model, agent, hooks, or paths; use `agents.<id>.permissions`, agent config, or plugin transforms.

---

## 5. Artifact kind 4 — Custom slash commands / prompt files / workflows

### 5.1 Commands (Markdown files or JSON config)

Locations:

- Global: `~/.config/opencode/commands/<name>.md`
- Project: `.opencode/commands/<name>.md` (discovered from current dir to filesystem root; nearest/current wins)
- System: `commands/` under system config dir
- Legacy V1 dir: `command/` still discovered; use `commands/` for new files
- JSON/JSONC: `commands` object in any `opencode.json(c)`
- Nested paths: `.opencode/commands/team/review.md` → `/team/review` (slash separators, not colons). Only `.md` files discovered.

Format: Markdown body is always the prompt template (trimmed); optional YAML frontmatter for metadata. JSON entries require `template`.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `template` | string | JSON only (Markdown body supplies it) | Prompt template. Do NOT put `template` in Markdown frontmatter. |
| `description` | string | No | Shown in command lists/discovery. |
| `agent` | string agent ID | No | Agent selected when command runs (e.g. `plan`, `general`). Running `/plan migration` switches current session to `plan` before submitting prompt. |
| `model` | string `provider/model` or `provider/model#variant` | No | Model override. Precedence: command model > selected command agent's configured model > current session model. |
| `subagent` | boolean | No | `true` always runs in background child session; `false` forces current session; omitted = child only if selected agent `mode: subagent`. |
| `subtask` | boolean | No | Deprecated alias for `subagent`; if both present, `subagent` wins. |

Source: https://opencode.ai/docs/commands/#fields

#### Placeholders & expansion

| Syntax | Behavior |
|---|---|
| `$ARGUMENTS` | Full argument string exactly as entered. |
| `$1`, `$2`, … | Parsed positional args; single/double quotes group words and are removed. **Highest-numbered placeholder consumes its argument and everything after it** (e.g. `/compare api stable branch` with `Compare $1 with $2.` → `Compare api with stable branch.`). Missing positions become empty strings. |
| no placeholder | If template has no `$ARGUMENTS` or positional placeholder, non-empty arguments are appended after a blank line. |
| `` !`command` `` | Shell block: OpenCode runs the command with configured shell in active project location and inserts combined output before prompt submission. Placeholders expand first (e.g. `` !`git log --oneline -$1` ``). Runs when OpenCode evaluates the command, **outside the agent's tool permission flow** — only use trusted commands. |
| `@path` | **Not expanded** in stored templates; remains ordinary prompt text. Attach files via composer when invoking; attachments are preserved. |

Source: https://opencode.ai/docs/commands/#arguments , #positions , #fallback , #shell , #attachments

#### Examples (from docs)

```md
Review $ARGUMENTS for bugs and missing tests.
```

```md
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

```md
Review this diff:

!`git diff --stat && git diff`
```

#### Precedence, reload, limits

- Markdown and JSON commands share one registry; later sources replace earlier commands with same name. Project sources > global; nearer project sources > ancestor sources. Custom definition can replace an earlier built-in command. OpenCode reloads command files and config changes automatically.
- No size limit documented for command templates (UNVERIFIED). `tui.presets` does not exist in OpenCode; no equivalent.
- Sources: https://opencode.ai/docs/commands/#execution , #background , #loading

### 5.2 Workflows

- **Not supported as a distinct artifact kind.** OpenCode documents no multi-agent workflow script format, no `.opencode/workflows/`, and no JS workflow runtime. Multi-step orchestration is done via:
  - commands with `subagent: true` (a background child session via an agent; result/failure sent back to parent when finished),
  - custom agents (`mode: subagent` or `all`) invoked through the `subagent` tool (always background in V2, parent gets report when child idles and after each later round),
  - plugins (`ctx.command.transform`, agent transforms, skills transforms, tool transforms) and the SDK/server API.
- Source: https://opencode.ai/docs/commands/#background , https://opencode.ai/docs/agents/#modes , https://opencode.ai/docs/build/plugins/server/

### 5.3 MCP prompts as commands

- MCP prompts become commands named `<server>:<prompt>` with normalization (server/tool chars outside `[A-Za-z0-9_-]` become `_`); e.g. `/context_7:find_docs react "server components"`. Prompt text fills parameters in order; space-separated, quote values with spaces. Source: https://opencode.ai/docs/mcp-servers/#names

### 5.4 Skills as explicit invocation (related)

- User can mention `@skill-id` in a prompt to load a skill explicitly; it is not a slash command. Source: https://opencode.ai/docs/skills/#loading

---

## 6. Artifact kind 5 — Agents / subagents

### 6.1 Locations & IDs

| Scope | Location |
|---|---|
| Global | `~/.config/opencode/agents/<name>.md` |
| Project | `.opencode/agents/<name>.md` |
| System | `agents/` under system config dir (e.g. `/etc/opencode/agents/`) |
| V1 legacy dirs still discovered | `agent/`, `agents/`, `mode/`, `modes/` (files under `mode/`/`modes/` are primary agents; when moved to `agents/` add `mode: primary`) |
| JSON/JSONC | `agents.<id>` object in any `opencode.json(c)` |
| Plugin | `ctx.agent.transform(...)` registers/updates/removes agents at runtime |

Nested path becomes part of ID: `.opencode/agents/team/reviewer.md` → `team/reviewer`. Explicit frontmatter string `name` overrides the path-derived ID; `agents.<id>` in JSON must use that same ID to merge with the file. Source: https://opencode.ai/docs/agents/#locations , https://opencode.ai/docs/migrate-v1/#agent-files

### 6.2 Frontmatter / JSON schema

Markdown frontmatter accepts same fields as an `agents` JSON entry plus optional `name` string; Markdown body becomes the agent's `system` prompt. V2 native agent fields:

| Field | Type | Default / Required | Meaning |
|---|---|---|---|
| `name` | string | No (Markdown only) | Overrides path-derived agent ID. JSON config's old V1 `name` field is ignored with warning. |
| `description` | string | Recommended for subagents | Purpose shown to model choosing which agent to launch. |
| `mode` | `"primary"`, `"subagent"`, `"all"` | New custom agent default `primary` | Where agent can run. `primary` = main session agent; `subagent` = only via `subagent` tool child session; `all` = either. |
| `model` | string `provider/model` or `provider/model#variant`; or JSON object `{providerID: string, model: string, variant?: string}` | No | Model preference. Subagent inherits parent session's model when unset. Session stores selected model separately; selecting a primary agent by ID doesn't change model. |
| `system` | string | No (Markdown body instead) | System prompt; non-empty value **replaces provider's base prompt** for this agent. Project instructions, skills, references still added. |
| `permissions` | array of `{action: string, resource: string, effect: "allow"\|"ask"\|"deny"}` | No | Ordered permission rules, last match wins; appended after global rules. Wildcards `*`/`?`. |
| `steps` | positive integer | No | Max model steps; on final step tools removed and model asked to summarize in text; new user input resets allowance. |
| `hidden` | boolean | No | Removes agent from normal listings, interactive discovery, subagent catalog. Visibility only, not security. |
| `color` | string 6-digit hex (e.g. `"#ff6b6b"`) | No | UI color. |
| `disabled` | boolean | No | Removes built-in/custom agent at that point in config loading. |
| `request` | object `{headers?: map, body?: map}` | No | Per-agent header/JSON body overlays. **V2 preserves but does not yet send these with model requests**; configure request settings on provider/model/variant instead. |

Legacy V1 agent fields (`prompt`, `temperature`, `top_p`, `permission`, `tools`, `disable`, `maxSteps`, separate `variant`) are deprecated. A file using any V2 marker (`permissions`, `request`, `system`, `disabled`) is read as V2 and V1 fields in it are ignored with warning; don't mix formats. Source: https://opencode.ai/docs/agents/#options , https://opencode.ai/docs/migrate-v1/#agents-and-modes , #agent-files

### 6.3 Minimal real examples (from docs)

```md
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
| `general` | subagent | Research/multi-step, broad access, cannot launch more subagents (denies questions + subagent); used as the `agent` in docs' background command example. |
| `explore` | subagent | Searches/reads code or web without editing; denies everything except shell/reads/globs/grep/web/external dirs; asks for `.env` reads. |
| hidden `compaction`, `title`, `summary` | hidden | Maintenance agents; not directly selectable. V2 has no built-in `scout`. |

Sources: https://opencode.ai/docs/agents/#built-ins , https://opencode.ai/docs/permissions/#defaults

### 6.5 Merging & precedence

- Agent definitions merge in configuration order: later scalar values replace earlier, `request` maps merge by key, permission rules append. Global permissions apply before agent-specific rules.
- Override a built-in by using same ID in `agents` config. `default_agent` selects default primary (must exist, be visible, support primary; otherwise `build`, then first visible primary-capable agent). Changing `default_agent` does not replace agent stored on existing session.
- Markdown file + `agents.<id>` JSON config with same ID merge; if Markdown has explicit `name`, JSON key must match that ID to merge.
- Subagents run with fresh context in their own child sessions, always in background. Parent's `subagent` permissions control which agents it may launch; child uses its own configured permissions (not a subset of parent's). `subagent_depth` experimental default 2 (subagent can start subagents, those cannot start more; `explore` cannot start any).
- Sources: https://opencode.ai/docs/agents/#merging , #selection , #modes , https://opencode.ai/docs/config/#experimental

### 6.6 Limits

- `steps` positive integer only; no documented maximum. Subagent nesting depth default 2 via `experimental.subagent_depth`. No agent file size limit documented (UNVERIFIED). `request` overlays are not applied in V2 (documented limitation). Source: https://opencode.ai/docs/agents/ , https://opencode.ai/docs/config/#subagent-depth

### 6.7 Not supported

- No tool-name allowlist/denylist field (use `permissions` action/resource/effect rules). No `temperature`/`top_p`/`options` on agents (use model variants). No agent-scoped MCP servers, hooks, or skills preload list. No `permissionMode` string enum (use permission rules, including `question`, `edit`, `shell`, etc.). No foreground subagents (always background). No built-in `scout` agent in V2.

---

## 7. Artifact kind 6 — MCP server configuration

### 7.1 Configuration location & shape

In `opencode.json(c)` under `mcp.servers.<name>`. V1 put servers directly under `mcp.<name>`; V2 still accepts V1 map and normalizes (including `enabled`→`disabled`, snake_case OAuth fields), but native V2 uses `mcp.servers`. `mcp.timeout` sets global defaults.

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

Source: https://opencode.ai/docs/mcp-servers/#config , https://opencode.ai/docs/migrate-v1/#mcp-servers

### 7.2 Local server (`type: "local"`, stdio transport)

| Field | Type | Required | Meaning |
|---|---|---|---|
| `type` | `"local"` | Yes | Must be `local`. |
| `command` | string[] | Yes | Executable followed by its arguments. |
| `cwd` | string | No | Process working directory; relative resolves from workspace (default workspace). |
| `environment` | map<string,string> | No | Added to OpenCode's inherited process env. Supports `{env:NAME}` substitution; `$NAME` shell expressions are not expanded. |
| `disabled` | boolean | No | Prevents connection when true; default false. |
| `codemode` | boolean | No | `true` (default) exposes tools through Code Mode; `false` exposes tools directly on provider tool list. |
| `timeout` | `{startup?: int ms, catalog?: int ms, execution?: int ms}` | No | Per-server timeout overrides. |
| `protocol` | `"auto"` (default), `"legacy"`, `"2026-07-28"` | No | MCP protocol revision probing. `auto` probes `server/discover` for 2026-07-28 then falls back to legacy `initialize`. |
| `pool` | boolean | No | Local default `false`: share one connection across directories if `true`; requires fixed `cwd` for cross-project sharing. |

### 7.3 Remote server (`type: "remote"`, Streamable HTTP)

| Field | Type | Required | Meaning |
|---|---|---|---|
| `type` | `"remote"` | Yes | Must be `remote`. |
| `url` | string absolute URL | Yes | Streamable HTTP endpoint. |
| `headers` | map<string,string> | No | HTTP headers sent to endpoint. `{env:NAME}` substitution allowed. |
| `oauth` | `false` or object | No | OAuth enabled by default. Object fields: `client_id`, `client_secret`, `scope` (space-delimited), `callback_port` (1–65535), `redirect_uri` (loopback; disables CIMD), `auth_server_metadata_url`. |
| `disabled` | boolean | No | Prevents connection; default false. |
| `codemode` | boolean | No | Default true. |
| `timeout` | object | No | Per-server timeout overrides. |
| `protocol` | same as local | No | Default auto. |
| `pool` | boolean | No | Remote default `true`: share connection across directories with same URL/headers/oauth/protocol/timeouts; set `false` per directory. |

Always set `type`: docs say a V1 "enabled-only V1 MCP entry without a `type`" is accepted but unsupported and ignored with a warning.

Source: https://opencode.ai/docs/mcp-servers/#local , #remote , #oauth , #protocol-version , #shared-connections

### 7.4 Timeouts

Global `mcp.timeout` object and per-server `timeout` overrides, positive integer milliseconds:

| Timeout | Default | Applies to |
|---|---|---|
| `startup` | 30 s | Transport connection and server initialization. |
| `catalog` | 30 s | Listing tools, prompts, resources, resource templates. |
| `execution` | 12 h | Tool calls, prompt retrieval, resource reads. |

At model request time OpenCode waits at most **2 seconds** for each server's setup; if slower, request proceeds without its tools (later requests can use them). Source: https://opencode.ai/docs/mcp-servers/#timeouts

### 7.5 Minimal examples (from docs)

Local:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "everything": {
        "type": "local",
        "command": ["npx", "-y", "@modelcontextprotocol/server-everything"],
        "cwd": ".",
        "environment": {
          "LOG_LEVEL": "info",
          "MCP_API_KEY": "{env:MCP_API_KEY}"
        },
      },
    },
  },
}
```

Remote with API-key header and OAuth disabled:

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

Remote with pre-registered OAuth client:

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

### 7.6 Precedence/merge, naming, permissions

- Same server name in higher-precedence config **replaces entire server object**; repeat every required field in override (no deep merge).
- Server/tool naming: tool = `<server>_<tool>` with characters outside letters, numbers, `_`, `-` replaced by `_` (hyphens kept). Prompts = commands `<server>:<prompt>` with same normalization. Under Code Mode, tools exposed as `tools.<normalizedServer>.<tool>(...)`.
- MCP resources: built-in tools/permission actions `opencode_list_mcp_resources` (resource = server name) and `opencode_read_mcp_resource` (resource = `<server>:<uri>`).
- Permissions: action is normalized `<server>_<tool>`, resource `*`; e.g. `{ "action": "context7_*", "resource": "*", "effect": "deny" }` hides tools without disconnecting server. `mcp.use` policy can hard-deny whole server by configured name.
- Server `instructions` returned at initialization are added to system prompt inside `<mcp_instructions>`; omitted if agent permissions deny every tool.
- MCP session metadata: OpenCode sends `_meta["ai.opencode/sessionID"]` on calls made for a session; not model-visible.
- MCP elicitation: OpenCode shows a form or URL link; dismissing cancels request.
- MCP skills: servers exposing `io.modelcontextprotocol/skills` extension add skills `<server>:<skill>`; files checked against listed size/digest on use.
- CLI: `opencode mcp add <name> --url <url>` / `opencode mcp add <name> -- <cmd...>`, `--global`, `--env`, `--header`; `opencode mcp list`, `opencode mcp auth [name]`, `opencode mcp logout <name>`; TUI `/mcps`.
- Source: https://opencode.ai/docs/mcp-servers/

### 7.7 Not supported / caveats

- Only local stdio and remote Streamable HTTP transports are documented. No SSE or WebSocket transport documented (UNVERIFIED if hidden support exists).
- OAuth credentials are stored outside project configuration; `opencode mcp logout <name>` removes stored creds.
- Deleting/renaming servers requires editing config (no CLI remove documented; TUI disconnect doesn't change config).
- No CLI `remove` command shown in current docs; edit config `mcp.servers`.

---

## 8. Artifact kind 7 — Hooks

**OpenCode has no declarative hook file or `hooks` JSON/TOML key like Claude Code/Codex.** Hooks are **TypeScript/JavaScript runtime hooks registered inside V2 plugins** via `ctx.<domain>.hook(name, callback[, options])`. V1 plugins/events do not run in V2 and must be ported (V2 plugin can export both `server()` V1 and `setup()` V2 from same entrypoint).

### 8.1 Where hook code lives

- Project plugins: `.opencode/plugins/*.ts`, `.opencode/plugins/*.js`, immediate plugin package directories (with `package.json`/exports or default file names `server`/`index`, `tui`, `rpc`, `plugin.toml` for GUI).
- Global plugins: `~/.config/opencode/plugins/` (same layout).
- Configured packages/local dirs: `plugins` array in `opencode.json(c)` — npm package spec, local directory path, `file://` URL, or `{package, options}` object.
- System/config dir: `plugins/` under system config dir.
- V2 discovers both `.opencode/plugin/` (legacy) and `.opencode/plugins/`; use `.opencode/plugins/` for V2.
- Sources: https://opencode.ai/docs/plugins/ , https://opencode.ai/docs/build/plugins/ , https://opencode.ai/docs/migrate-v1/#plugins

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

`setup(ctx)` may return a cleanup function run when plugin unloads. `ctx.options` holds object-form config options. Plugin package `package.json` exports can map `.` or `./server`, `./tui`, `./gui-experimental` (GUI `plugin.toml` + CommonJS), `./rpc`; dependency `@opencode/plugin`. Source: https://opencode.ai/docs/build/plugins/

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
| `ctx.shell` | `create.before` | Modify shell command, `cwd`, `timeout`, `shell`, `env` before execution (`ShellCreateBefore`). |
| `ctx.tool` | `execute.before`, `execute.after` | Inspect/replace tool input before execution; inspect successful result (`status: "completed"`) or failure (`status: "error"`), replace `event.result`. |
| `ctx.experimental.push` | `send` | Edit/drop/send phone notifications; fields `title`, `body`, `attention`, `data`, `skip`; experimental. |

Other plugin domains expose **transforms** rather than hooks: `ctx.agent.transform(editor)` (add/update/remove/default), `ctx.command.transform(editor)` (add custom executable command), `ctx.skill.transform(editor)` (add/update/remove skills, `autoinvoke`), `ctx.tool.transform(editor)` (namespaces, add/update/remove tools with JSON Schema/Schema input, `options.codemode`, `freeform`), `ctx.provider.transform`, `ctx.model.transform`, `ctx.mcp`, `ctx.references`, `ctx.websearch`, etc. Source: https://opencode.ai/docs/build/plugins/server/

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

(Composite adapted from separate doc snippets; each snippet is from https://opencode.ai/docs/build/plugins/server/ .)

### 8.5 Precedence & disabling

- Hooks multiple plugins: registration/plugin order; later sees earlier mutations.
- Permission evaluation: configured `deny` is final and skips evaluate hook; hook can change allow/ask to allow/ask/deny; policies evaluate after rules/approvals and hard-deny (never prompt).
- Plugins disabled via `-id`/wildcard entries in `plugins` array; two built-in plugins `opencode.config.policy` and `opencode.provider.opencode` ignore removal so repos cannot disable policy enforcement.
- `features.hooks` does not exist in OpenCode; disabling a plugin/removing config entry removes its hooks.
- Source: https://opencode.ai/docs/plugins/#control , https://opencode.ai/docs/build/plugins/server/#hooks , https://opencode.ai/docs/permissions/

### 8.6 Not supported / caveats

- No JSON `hooks` settings object, no shell command hook declared from config, no HTTP webhook hook type, no prompt/agent hook handler types (unlike Claude/Codex); implement in TypeScript plugin.
- V1 plugin API hooks/events do not run in V2; must be ported (entrypoint, hooks, tools, events, package exports).
- Hook changes affecting external state require calling `reload()` on registries/transforms; transforms are replayed on reads; keep them cheap and repeatable.
- No documented per-hook timeout for JS hooks (tool/shell commands have their own timeouts; UNVERIFIED for general hook timeout).

---

## 9. Artifact kind 8 — Permissions & settings

### 9.1 Config files & format

- Format: **JSON or JSONC** (comments and trailing commas allowed). `$schema: "https://opencode.ai/config.json"` optional; docs call the schema the source of truth for fields/types.
- Locations:
  - Global: `~/.config/opencode/opencode.json(c)`
  - Project: `<project>/opencode.json(c)` or `<project>/.opencode/opencode.json(c)` (search from current dir to filesystem root)
  - System: macOS `/Library/Application Support/opencode`, Linux `/etc/opencode`, Windows `%ProgramData%\opencode`
  - macOS MDM managed preferences: `/Library/Managed Preferences/<user>/ai.opencode.managed.plist` (user-specific overrides machine-wide) and `/Library/Managed Preferences/ai.opencode.managed.plist`
  - Windows registry: `HKLM\SOFTWARE\Policies\opencode` value `Config` (REG_SZ JSON), admin/Intune/GP settable
- Ordinary settings precedence (low → high): global `~/.config/opencode` → project direct `opencode.json(c)` farthest → closest → `.opencode/opencode.json(c)` farthest → closest → system dir → managed preferences/registry (override system dir). "Every discovered `.opencode` config overrides every direct config." Non-conflicting settings preserved.
- Top-level `$schema`, `model`, `default_agent`, `shell`, `permissions`, `policies`, `agents`, `commands`, `skills`, `instructions`, `mcp`, `plugins`, `references`, `providers`, `formatter`, `snapshots`, `media`, `compaction`, `watcher`, `worktree`, `update`, `username`, `warming`, `tool_output`, `websearch`, `experimental` etc. Use `https://opencode.ai/config.json` for full schema; do not rely on this list as exhaustive.
- Variable substitution inside JSON strings: `{env:VARIABLE_NAME}` (unset → empty string) and `{file:path/to/file}` (relative to config file dir, absolute, or `~/...`; missing file → empty string).
- Source: https://opencode.ai/docs/config/

### 9.2 Permissions (per-agent tool rules)

Top-level `permissions` array; each rule requires three string fields:

| Field | Type | Meaning |
|---|---|---|
| `action` | string | Tool or permission action; wildcards supported; plugins may define more actions. |
| `resource` | string | Path, command, URL, query, skill ID, agent ID, etc.; wildcards supported. |
| `effect` | `"allow"`, `"deny"`, `"ask"` | Decision. |

- Wildcards: `*` = zero or more chars including `/`; `?` = exactly one; whole normalized value matched; backslashes normalized to `/`; case-insensitive on Windows. A shell pattern ending in ` *` also matches command without arguments (`git status *` matches `git status`).
- Evaluation: rules combined in order, **last matching rule wins**; lower-priority config loaded first, global rules appended next, agent rules appended last. If no rule matches → `ask`. However every agent starts with base policy:

```jsonc
[
  { "action": "*", "resource": "*", "effect": "allow" },
  { "action": "read", "resource": "*.env", "effect": "ask" },
  { "action": "read", "resource": "*.env.*", "effect": "ask" },
  { "action": "read", "resource": "*.env.example", "effect": "allow" }
]
```

- Operations checking several resources: any `deny` denies; else any `ask` asks; else allow.
- Built-in actions/resources: `read` (path), `edit` (target path for edit/write/patch), `glob` (pattern), `grep` (regex, not search path), `shell` (scanner-produced command string; compound commands may produce several), `subagent` (agent ID), `skill` (skill ID), `question` (`*`), `webfetch` (URL), `websearch` (query), `generate_image` (model `providerID/modelID#variant`), `external_directory` (canonical external directory boundary), `<server>_<tool>` (`*` for MCP tool), `opencode_list_mcp_resources` (server), `opencode_read_mcp_resource` (`<server>:<uri>`), `execute` (`*`; deny removes Code Mode and lists tools directly, nested tools still enforce own rules).
- Directories: paths outside active Location/worktree are checked against `external_directory` **before** `read`/`edit`. Default allows `external_directory` (V2 changed from V1 prompt). Add `{action:"external_directory", resource:"*", effect:"ask"}` to restore prompt. `~`, `~/`, `$HOME`, `$HOME/` expanded for `external_directory`/`read`/`edit`; shell resources are raw text (no home expansion).
- Scanner: shell checks use built-in scanner across Bash/Zsh/POSIX sh/PowerShell; malformed/dynamic commands fail if any shell deny rule applies, else require approval for whole command and `external_directory:*`.
- Approvals: `ask` → client replies `once`, `always` (saves durable project-scoped allow rules; never overrides configured deny), or `reject` (rejects pending requests in session).
- Shipped agents append policies: `build` allows questions; `plan` denies edits except `~/.opencode/plan`; `general` denies questions & launching subagents; `explore` denies everything except shell/reads/globs/grep/webfetch/websearch/external dirs, asks `.env`; `title`/`summary` deny all; `compaction` base policy.
- `shell` runs with host user's filesystem/process/network authority; no OS-level sandbox is documented here.
- Source: https://opencode.ai/docs/permissions/

### 9.3 Policies (hard allow/deny; separate from permissions)

- `policies` top-level array of `{action, resource, effect}`; typed statements. `effect` only `allow` or `deny` (binary, never prompts). Policies only tighten what permissions/providers would otherwise allow (a policy `allow` only lifts an earlier broader policy `deny`; permissions then decide). `experimental.policies` deprecated alias still merges into top-level `policies`.
- Actions: `provider.use`, `tool.use` (resource `<action>:<value>`, e.g. `shell:git push *`, `edit:*.env`, `read:*/.ssh/*`, `subagent:general`, `<mcp_tool>:*`), `integration.connect`, `integration.use` (`<integration>#<account>`), `mcp.use` (server name), `skill.use` (skill ID, MCP skill `<server>:<skill>`), `plugin.use` (unversioned package name or absolute path; Git/URL normalize to npm spec; only bare `*` wildcard for URLs), `websearch.use` (provider ID), `experimental.server.pair`.
- Matching: same whole-value wildcards `*`/`?`; pattern ending ` *` also matches no-arg value; within one file last match wins; if nothing matches → allowed. Higher-authority policies are evaluated later and override narrower ones (reverse of ordinary settings).
- Policy authority (highest first): MDM/Group Policy → system `opencode.json(c)` → connected Console workspace → global `~/.config/opencode/opencode.json(c)` → direct `opencode.json(c)` (outer beats inner) → `.opencode/opencode.json(c)` (outer beats inner).
- Tool policy deny applies after agent rules and saved approvals, overriding `ask` and "Allow always". `tool.use` allow never grants access, only lifts earlier broader deny. `integration.use` before OpenCode 2.2.3 covered MCP/skills/plugins with `mcp:`/`skill:`/`plugin:` prefixes; now split into `mcp.use`/`skill.use`/`plugin.use` and unprefixed `integration.use` is only for integrations.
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

### 9.5 Settings used by other artifact kinds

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
| `compaction` | object `{auto?, keep?:{tokens?}, buffer?}` | Auto compaction; buffer share or token count; V2 ignores V1 `tail_turns`/`prune` with warning. |
| `watcher.ignore` | string[] | Ignore patterns for watcher. |
| `media.image.*` | object | Image resize/limit settings. |
| `tool_output.max_lines`, `max_bytes` | integers | Tool result truncation limits. |
| `experimental.todo` | boolean | Adds `todowrite` tool (off in V2 by default). |
| `experimental.subagent_depth` | integer | Subagent nesting depth (default 2). |
| `experimental.image_generate.model`, `video_generate.model/duration`, `location_idle_timeout` | mixed | Experimental settings. |
| `update` | `"disable"\|"notify"\|"auto"` | Global-only update behavior (project ignored; default notify). |

### 9.6 Limits / not supported

- Config is JSON/JSONC only (not TOML/YAML).
- No OS sandbox documented; shell has host authority; approvals and policies are the guardrails.
- `lsp` accepted/preserved in V2 but V2 **does not run language servers, expose LSP tools, or produce LSP diagnostics**.
- V1 accepted-but-unsupported fields ignored with warning: `logLevel`, `server`, top-level `subagent_depth`, `compaction.tail_turns`, `compaction.prune`, agent `name` in V1 JSON, enabled-only V1 MCP entry without `type`, V1 experimental `batch_tool`/`openTelemetry`/`primary_tools`/`continue_loop_on_deny`, V1 provider `id`/`whitelist`/`blacklist`, V1 provider-model `release_date`/`attachment`/`reasoning`/`temperature`/`experimental`/non-deprecated `status`/boolean `interleaved`.
- Source: https://opencode.ai/docs/migrate-v1/ , https://opencode.ai/docs/config/

---

## 10. Artifact kind 9 — Plugins / extension bundles

OpenCode calls its extension bundles **plugins**. There is no separate `plugin.json` marketplace manifest documented; a plugin is an npm package or local directory loaded by config/discovery.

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
    {
      "package": "@acme/opencode-plugin",
      "options": { "agent": "reviewer", "strict": true }
    }
  ]
}
```

- Supported package forms: npm names with versions/tags/ranges, npm-compatible Git specs (`github:acme/plugin#main`, `git+ssh://...`, `github:acme/plugins#main::path:packages/opencode-plugin`), local directories, `file://` paths (configured local paths must be directories; single files skipped).
- Relative paths resolve from the config file containing the entry. Plugin arrays from applicable config files are applied low → high precedence (combined, not replaced).
- Auto-discovery: direct `.ts`/`.js` files and immediate plugin package directories in every `.opencode/plugins/` (project, scanning config dirs) and `~/.config/opencode/plugins/` (global). A `plugins/` dir beside project-root `opencode.json(c)` is **not** auto-discovered; configure explicitly. V2 also discovers `.opencode/plugin/` legacy dir.
- Control: process in order; prefix ID/wildcard with `-` to disable, `*` for every plugin, `.*` matches ID prefix; later ID re-enables. Example: `["*", "-opencode.provider.*", "opencode.provider.openai", "-acme.reviewer"]`. Built-in policy plugins `opencode.config.policy` and `opencode.provider.opencode` ignore removals.
- Source: https://opencode.ai/docs/plugins/ , https://opencode.ai/docs/build/plugins/

### 10.2 Plugin package structure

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

- **Server part** (`.` or `./server`): runs in OpenCode server with `@opencode/plugin`; adds tools, hooks, integrations, commands, agents, transforms. Entrypoint `export default Plugin.define({ id, setup(ctx) { ... } })`; id comes from server part's `Plugin.define`.
- **TUI part** (`./tui`): terminal UI with `@opencode/plugin/tui`; TUI-only packages go in `~/.config/opencode/cli.json` `plugins`, not `opencode.json(c)`.
- **GUI part** (`./gui-experimental`): `plugin.toml` manifest + CommonJS source loaded by OpenCode Desktop; only loaded from global `opencode.json(c)` plugins; declares own id.
- **RPC part** (`./rpc`): typed contract server implements and other parts/clients call.
- Local directory with `package.json` `name`+`exports` loads via exports; without them uses root files `server` (else `index`), `tui`, `rpc` (`.ts`/`.tsx`/`.js`) and `plugin.toml`.
- OpenCode docs do not document loading Claude Code's `.claude-plugin/plugin.json` skill-folder plugin format; do not assume it works.
- Source: https://opencode.ai/docs/build/plugins/ , https://opencode.ai/docs/plugins/#terminal

### 10.3 What plugins can add/transform

- Tools: `ctx.tool.transform(editor)` with namespaces, name, description, JSON Schema/Schema input, `options: {namespace, codemode}`, `freeform: {type:"text"|"regex"|"lark"}`, `execute(input, context)` returning `{content, ...}`; `context.signal` cancellation; `context.progress(...)`.
- Commands: `ctx.command.transform(editor)` `editor.add({name, description?, execute({sessionID, prompt, delivery})})`.
- Agents: `ctx.agent.transform(editor)` update/add/remove/default.
- Skills: `ctx.skill.transform(editor)` add/update/remove skills with `id`, `name`, `description`, `path`, `content`, `autoinvoke`; call `reload()` after external changes.
- Providers/models: `ctx.provider.transform`, `ctx.model.transform` add/remove/modify models/providers; model settings/variants; transforms replayed in registration order.
- MCP, references, websearch, sessions, storage, etc. have plugin APIs; see https://opencode.ai/docs/build/plugins/server/ .
- Hooks as described in section 8.
- Install/manage CLI: `opencode plugin add <pkg[@version]>`, `opencode plugin list [--builtin]`, `opencode plugin check`, `opencode plugin update [pkg]`, `opencode plugin remove <pkg>`; global package plugins only. Packages with `@latest`, version ranges, Git branches, `semver:` ranges auto-update on startup + every 24h; bare names/Git repos/other tags stay pinned to installed version.
- Reload: watched config directory changes reload automatically; exact npm versions/commit hashes stay pinned; unwatched local dependency changes may need `opencode service restart`. `touch .opencode/plugins/concise/index.ts` is doc example.
- Source: https://opencode.ai/docs/plugins/ , https://opencode.ai/docs/build/plugins/server/

### 10.4 Precedence / behavior

- Plugin `options` read from `ctx.options` during `setup` (object config form).
- Later valid tool registration overrides same effective tool name; agent/command/skill merges as described per kind.
- A package with only a TUI part goes in `cli.json`; a single entry in `opencode.json(c)` loads all parts (server, TUI, GUI, RPC) for the surfaces that use them.
- Console/policy and provider Console plugins cannot be disabled from config; Console workspace config can deliver providers/MCP/skills/policies.
- Source: https://opencode.ai/docs/build/plugins/ , https://opencode.ai/docs/policies/

### 10.5 Not supported / caveats

- No marketplace catalog format (Claude Code `.claude-plugin/marketplace.json` / Codex `.agents/plugins/marketplace.json`) is documented. Distribution is npm packages, Git specs, local dirs, or Console workspace. No `plugin.json` manifest documented; local skill-folder plugin format from Claude is not documented for OpenCode (only V1/V2 plugin packages and `.opencode/plugins/`).
- V1 plugin implementations do not run in V2; plugin API, hooks, events, entrypoints, package exports changed. V2 accepts package with both V1 `server()` and V2 `setup()` for dual support.
- Plugins execute in-process in server/TUI/GUI with host privileges; policies can `plugin.use` deny by package name/path.
- No documented marketplace signing/trust review workflow like Claude plugin trust warnings.
- Source: https://opencode.ai/docs/migrate-v1/#plugins , https://opencode.ai/docs/build/plugins/migrate-v1 (linked migration guide)

---

## 11. Tool names, model names & conceptual mapping

### 11.1 Built-in tools / actions

OpenCode V2 **tool names are lowercase**; permission actions are lowercase strings and are extensible by plugins. Built-in tools documented: `read`, `glob`, `grep`, `edit`, `write`, `patch` (exposed for supported GPT models; others get edit/write), `shell`, `webfetch`, `websearch`, `generate_image`, `question`, `skill`, `subagent`, `execute` (Code Mode). Resource lookup tools: `list_mcp_resources` / `read_mcp_resource` (permission actions `opencode_list_mcp_resources`, `opencode_read_mcp_resource`). Session utilities in Code Mode: `opencode.session` namespace (`opencode_session_rename`, `opencode_session_move`); worktrees `worktree_create`, `worktree_list`, `worktree_remove`; browser `browser` namespace.

Mapping to permission actions: `read`→`read`; `edit`/`write`/`patch`→`edit`; `shell`→`shell`; `skill`→`skill`; `subagent`→`subagent`; `question`→`question`; `webfetch`→`webfetch`; `websearch`→`websearch`; MCP tool `<server>_<tool>` action; Code Mode `execute`; paths outside Location/worktree additionally `external_directory`.

Sources: https://opencode.ai/docs/tools/ , https://opencode.ai/docs/permissions/#actions

### 11.2 Model identifiers

- Format: `provider/model` with optional `#variant`, e.g. `anthropic/claude-sonnet-5-5`, `anthropic/claude-sonnet-5-5#high`, `openai/gpt-6.1-sol#high`, `opencode/deepseek-v4.1-flash#review`.
- Root config `model` uses `provider/model` but docs note root default currently does **not** retain a `#variant`; agent/command model references can select variant.
- Variants are array entries under provider model config `variants: [{ id, settings?, body? }]` in V2; JSON agents may use expanded object `{providerID, model, variant}`.
- `generate_image` default model `experimental.image_generate.model` `providerID/modelID#variant`; `video_generate` similarly.
- Sources: https://opencode.ai/docs/config/#model , https://opencode.ai/docs/agents/#model , https://opencode.ai/docs/migrate-v1/#models-and-variants , https://opencode.ai/docs/config/#image-generation

### 11.3 Model/provider source

Models come from providers/Models.dev, Console, or custom `providers` entries. Custom provider shape V2: `{ package: "aisdk:@ai-sdk/openai-compatible", settings: { baseURL, apiKey } }` (V1 `npm`, `api`, `options` normalized). Provider/model settings split: `settings` for provider package options, `body` for provider JSON fields, `variants[].settings`/`body`. Source: https://opencode.ai/docs/migrate-v1/#providers , #models-and-variants

### 11.4 Conceptual mapping (OpenCode → generic)

| OpenCode concept | Generic concept |
|---|---|
| `AGENTS.md` (+ `CLAUDE.md` fallback) + `instructions` | Always-on instructions (nested files = directory scoping) |
| `.opencode/skills/**/SKILL.md` | Agent Skill; body loaded via `skill` tool / `@skill-id` |
| `.opencode/commands/*.md` or `commands` JSON | Slash command/prompt template with `$ARGUMENTS`, `$N`, `!` shell, optional subagent |
| `.opencode/agents/*.md` / `agents` JSON | Agent/subagent definition (mode, model, system, permissions) |
| `mcp.servers` | MCP server (local stdio / remote Streamable HTTP) |
| Plugins (`.opencode/plugins`, `plugins` array) | Extension bundle + runtime hooks + tools/commands/agents/skills transforms |
| `permissions` array | Ordered allow/ask/deny rules |
| `policies` | Hard binary allow/deny, managed/global overrides |

---

## 12. Conversion notes — what is lossy to/from OpenCode

### 12.1 Into OpenCode (other harness → OpenCode)

- **Instructions**: OpenCode reads `AGENTS.md` (native) and falls back per-directory to `CLAUDE.md`; Claude `CLAUDE.md` + `CLAUDE.local.md` convert roughly to `AGENTS.md` (local file has no OpenCode equivalent; fold into global/user instructions or nested AGENTS). Claude `@import` lines won't expand; inline them or put files in `instructions`. Codex `AGENTS.override.md` has no special override semantics in OpenCode; if renamed to `AGENTS.md` in same directory it would conflict with existing `AGENTS.md` name — pick one or merge. Ordering changes: OpenCode loads workspace→ancestors nearest-first after global, while Codex loads root→cwd and concatenates; Claude loads ancestors broad→specific. Source: https://opencode.ai/docs/instructions/ , https://opencode.ai/docs/migrate-v1/#instruction-files
- **Auto memory**: Claude auto memory (`MEMORY.md` + topic files) and Codex Memories have no OpenCode equivalent; lossy (could be exported into a static instruction file but loses auto-updating/on-demand recall).
- **Scoped/conditional rules**: Claude `.claude/rules/*.md` with `paths` frontmatter and Codex command `.rules`/review rules have no OpenCode conditional-rule format. Claude path-scoped rules must be split into nested `AGENTS.md` (directory-level, not glob-level) or skills; glob semantics lost. Codex `.rules` Starlark execpolicy command rules map only approximately to `permissions`/`policies` `shell` patterns (different matching: Codex exact argument-list prefixes + union patterns + most-restrictive decision; OpenCode whole-string wildcards `*`/`?` + last-match-wins). Source: https://opencode.ai/docs/permissions/ , https://opencode.ai/docs/policies/
- **Skills**: OpenCode auto-discovers `.claude/skills` and `.agents/skills` by directory form (`SKILL.md`); flat `.claude/commands/*.md` are **not** auto-loaded as OpenCode skills or commands (must move to `.opencode/commands/` or `.opencode/skills/<id>/SKILL.md`). Frontmatter mapping: `description` works; `name` in Claude/Codex is display label in OpenCode while ID comes from path; `disable-model-invocation: true` maps to `metadata.opencode/autoinvoke: false` or same field; `license`/`compatibility` accepted but ignored; `allowed-tools`, `disallowed-tools`, `model`, `effort`, `context: fork`, `agent`, `arguments`, `when_to_use`, `argument-hint`, `paths`, `hooks`, `shell` have no OpenCode skill equivalents (lossy). Claude `` !`cmd` `` dynamic context and `$ARGUMENTS` inside skills don't exist in OpenCode skills — move prompt templates into OpenCode commands (which support `$ARGUMENTS`, `$1...`, `!` blocks) or rewrite as supporting scripts. Codex skill `agents/openai.yaml` policy (`allow_implicit_invocation: false`) maps to `opencode/autoinvoke: false`; `dependencies.tools` has no skill-level equivalent (MCP server must be configured separately). Claude/Codex skill names with colons/uppercase/spaces should be normalized to lowercase kebab path IDs (OpenCode recommends `^[a-z0-9]+(-[a-z0-9]+)*$`). Source: https://opencode.ai/docs/skills/ , https://opencode.ai/docs/skills/#precedence
- **Commands**: Claude legacy `.claude/commands/` files → OpenCode `.opencode/commands/` (body prompt; same fields minus `name`/`paths`), but command namespace differs (`:` vs `/` for nested paths) and frontmatter keys that OpenCode doesn't know are ignored. Claude command arguments `$ARGUMENTS[N]`/named `$name` should be rewritten to `$1..$N`/`$ARGUMENTS` (OpenCode: highest positional consumes rest; missing positions become empty; Claude keeps missing indexed literal and named missing empty). OpenCode command `agent`, `model`, `subagent` have no equivalent in Claude custom commands except skill fields (`agent` only with `context: fork`, `model`, etc.); Claude command auto-invocation by model has no direct OpenCode equivalent for commands (OpenCode commands are user slash commands; use skills for model auto-invocation). Codex deprecated custom prompts `~/.codex/prompts/*.md` (`/prompts:name`, `$KEY=value`, `$1..$9`) have no direct config-file command loader in OpenCode; convert to `.opencode/commands/name.md` with `$ARGUMENTS`/`$1...`; named args must be positionalized. `argument-hint`/`description` → `description`; OpenCode shows no argument-hint field (UNVERIFIED if CLI displays hints). Shell blocks in OpenCode commands run **outside** the agent's tool permission flow; Claude skill `` !`cmd` `` runs with permission checks — security semantic differs. Source: https://opencode.ai/docs/commands/
- **Workflows**: Claude `.claude/workflows/*.js` dynamic workflows and Codex multi-agent prompts have no OpenCode workflow format; must be re-expressed as commands with `subagent: true`, agent prompts, or a plugin (TS runtime hooks/transform), losing Claude's `agent/pipeline/parallel/phase/log`, structured output schema validation, resumable runs, and `/workflows` progress UI. Source: https://opencode.ai/docs/commands/#background , https://opencode.ai/docs/build/plugins/server/
- **Agents/subagents**: Claude YAML/Markdown subagents → OpenCode Markdown/JSONC agents: `name`→path/ID (or explicit name); `description`→`description`; body→`system` (Markdown body); `model` alias (`sonnet`, `opus`, `haiku`, `fable`) must become `provider/model[#variant]`; `tools` allowlist → `permissions` rules can only approximate by action/resource (e.g. deny `edit`/`shell`, allow reads); `permissionMode` must be rewritten as permissions; `skills` preload, `mcpServers`, `hooks`, `maxTurns` (OpenCode `steps` limits model steps not identical), `memory`, `background` (OpenCode subagents always background), `isolation`, `omitClaudeMd`, `initialPrompt`, `color` (OpenCode has `color` hex) are lossy. Codex TOML agents (`name`, `description`, `developer_instructions`, model fields, feature disables) map to OpenCode agent with `mode: subagent`, `system`, model; Codex feature disables have no OpenCode direct equivalent (use permissions); Codex's sandbox/approval inheritance differs because OpenCode subagent uses its own permissions. `--agents` JSON ephemeral defs have no OpenCode equivalent (config or file). Source: https://opencode.ai/docs/agents/
- **MCP**: Claude `.mcp.json` `mcpServers.<name>` → OpenCode `mcp.servers.<name>`; `type:"stdio"` → `type:"local"` with `command` as **array** (`command` + `args` concatenated), `env`→`environment`, no `type` + `url` must add `type:"remote"`; Claude `http`/`streamable-http` → `remote`; Claude `sse`/`ws` have no documented OpenCode transport (lossy). Claude `${VAR}`/`${VAR:-default}` → OpenCode `{env:VAR}` (no default syntax documented; missing env becomes empty string); OpenCode config also supports `{file:...}`. OAuth field differences: Claude `clientId`/`callbackPort`/`scopes` → OpenCode `client_id`/`callback_port`/`scope`; OpenCode `redirect_uri`, `auth_server_metadata_url` available. Timeout differences (Claude per-server `timeout` ms; OpenCode `{startup,catalog,execution}` ms). `alwaysLoad`, `headersHelper` have no OpenCode equivalent (`headers` static + `{env:...}` only). Tool names change: Claude `mcp__server__tool` → OpenCode permission action `<normalized-server>_<tool>`; server/tool names with dots/spaces normalize to underscores (hyphens preserved in OpenCode, converted to `_` in Claude). Codex `[mcp_servers.*]` → OpenCode `mcp.servers.*`: `command`+`args`→`command` array; `url`→`type:"remote"`; `env`→`environment`; `env_vars` no direct equivalent; Codex `oauth`/`bearer_token_env_var`/`http_headers`/`http_headers_helper` map to OpenCode `oauth`/`headers`/`env` substitution (helper not supported); Codex `enabled=false`→`disabled=true`; Codex `startup_timeout_sec`/`tool_timeout_sec`→OpenCode `timeout.startup`/`timeout.execution` (ms); Codex `enabled_tools`/`disabled_tools`/approval modes have no MCP-server-level OpenCode fields (use permission rules on `<server>_<tool>` / policies). Codex only stdio + remote Streamable HTTP also, so SSE/WS lossy both ways. Plugin MCP servers in OpenCode only via plugin code transforms (no plugin manifest `mcpServers` field documented). Source: https://opencode.ai/docs/mcp-servers/
- **Hooks**: Claude settings `hooks` JSON and Codex `hooks.json`/inline `[hooks]` cannot be converted declaratively; OpenCode requires writing a TS/JS V2 plugin using `ctx.session.hook`, `ctx.tool.hook`, `ctx.shell.hook`, `ctx.permission.hook`. Event mapping approximate: Claude/Codex `PreToolUse`→`ctx.tool.hook("execute.before")`; `PostToolUse`→`execute.after`; `UserPromptSubmit`→`session.hook("prompt")`; `SessionStart`→plugin `setup`/custom tool guidance injection (no exact session-start hook documented apart from setup and context hook); `SessionEnd`→returned cleanup function or no direct hook (cleanup runs plugin unload, not session end—semantic difference); `Stop`/`SubagentStop`/`PreCompact`/`PostCompact`/`PermissionRequest`/`Notification` etc. have no 1:1 documented hook names (OpenCode `permission.hook("evaluate")` is closest to permission gates; `compaction` hook is before summary generation, not pre/post compaction). Command execution hooks can be implemented in plugin TS using `child_process`/shell, but no declarative `command` handler schema. Claude handler types `http`/`mcp_tool`/`prompt`/`agent` have no OpenCode hook types (plugin can call HTTP/tools manually). Codex hook trust review (`/hooks`) has no equivalent; OpenCode plugins execute with full server privileges once enabled. Source: https://opencode.ai/docs/build/plugins/server/#hooks
- **Permissions/settings**: Claude `permissions.allow/ask/deny` rule strings → OpenCode `permissions` rules ordered last-match-wins; precedence direction differs (Claude deny>ask>allow globally regardless of order; OpenCode later rule can override earlier, and agent rules appended last after global including managed `ask`—only managed policies hard-block). Claude `default`/`acceptEdits`/`plan`/`auto`/`dontAsk`/`bypassPermissions` modes have no direct OpenCode mode setting; approximate with per-agent permissions: Plan ≈ build/plan agent denials, `dontAsk` ≈ default deny, `bypassPermissions` ≈ allow `*` (not equivalent—OpenCode has no permission bypass mode setting; policies still apply). `additionalDirectories` ↔ OpenCode `external_directory` allow rules + `references` for named dirs (not same: OpenCode default allows external_directory, V1 asked). `denyInsteadOfPrompting`/`disableBypassPermissionsMode`/`sandbox`/`statusLine`/`outputStyle`/`enabledPlugins`/`extraKnownMarketplaces`/`skillOverrides`/`disableBundledSkills`/`disableAllHooks` have no direct OpenCode config equivalents (OpenCode has policies/plugins/skills config; no sandbox/statusline/output style docs fetched). Codex `config.toml` settings: `approval_policy`/`sandbox_mode`/`sandbox_workspace_write`/`[permissions.*]` have no direct OpenCode equivalent; OpenCode `permissions` rules + `policies` are coarse equivalents. Codex `[features]` flags map only selectively (`experimental.subagent_depth`, `experimental.todo`, etc.). Codex Starlark `.rules` cannot be mechanically mapped to OpenCode wildcard shell rules (different matching/decision model); lossy. Source: https://opencode.ai/docs/permissions/ , https://opencode.ai/docs/policies/ , Claude/Codex docs cited above.
- **Plugins**: Claude plugin dirs (`.claude-plugin/plugin.json`, skills/commands/agents/hooks/.mcp.json/workflows/output-styles/themes/LSP) and Codex plugin dirs (`plugin.json`/`.codex-plugin/plugin.json`, `skills/`, `mcp.json`/`.mcp.json`, `hooks/`, `assets/`) do not translate to OpenCode plugin packages directly. OpenCode plugin must be a TS/JS server package/`.opencode/plugins/` module with `Plugin.define({id, setup(ctx)})`; only skills can be copied as skills; commands/agents can be re-created in `.opencode/` config; hooks/MCP servers of Claude/Codex plugins must be re-implemented as plugin code/config. Claude `${CLAUDE_PLUGIN_ROOT}`/`${CLAUDE_PLUGIN_DATA}`/`${user_config.KEY}` and Codex `${PLUGIN_ROOT}`/`${PLUGIN_DATA}` have no config-manifest equivalent; OpenCode plugins get `ctx.location`, `ctx.options`, `ctx.storage` instead. Claude marketplace manifests, Codex marketplaces (`.agents/plugins/marketplace.json`), dependencies/version constraints, `userConfig` prompts have no OpenCode marketplace equivalent; npm/Git specs/local dirs in `plugins` array are the distribution mechanism. Source: https://opencode.ai/docs/plugins/ , https://opencode.ai/docs/build/plugins/ , Claude plugin docs, Codex plugin docs.
- **V1 OpenCode → V2 OpenCode**: see section 1; V1 `permission`/`agent`/`command`/`plugin`/`mcp` maps still accepted/normalized, but nested mixing of V1/V2 is bounded (`mcp`, `compaction`, `experimental` only; keep each agent/provider/command/model entry entirely one format). V1 plugin code requires port. V1 `mode`/`mode` dirs still discovered. V2 native `agents` etc. takes precedence over V1 when both set same canonical value. Source: https://opencode.ai/docs/migrate-v1/
- **Claude Code importing/side-by-side**: OpenCode reads `~/.claude/CLAUDE.md` only as global fallback when no global OpenCode `AGENTS.md`; per-directory `CLAUDE.md` fallback. It auto-discovers `.claude/skills` and `.agents/skills`, but **not** `.claude/rules`, `.claude/agents`, `.claude/commands`, `.mcp.json`, hooks, or plugins (no such compatibility documented). Source: https://opencode.ai/docs/instructions/#claude-md-fallback , https://opencode.ai/docs/skills/#discovery

### 12.2 Out of OpenCode (OpenCode → other harness) quick lossy list

- Nested `AGENTS.md` nearest-first order/combine semantics; per-directory `CLAUDE.md` fallback; `instructions` globs/HTTP URLs; hot instruction-update behavior.
- `references` (named local/Git context directories attached by clients) have no Claude Code/Codex equivalent (closest: Claude `--add-dir`/permissions dirs, Codex trusted projects/workspace roots, without alias advertisement/attachment semantics).
- OpenCode `commands` fields `agent`, `subagent` background child, `subtask` alias; OpenCode `!` shell blocks outside permission flow; composer attachment preservation; `/team/review` slash nested names.
- OpenCode agents: `mode: all`, `steps`, `hidden`, `color`, `disabled`, `request` overlays (not active anyway), Markdown frontmatter + JSON merge, built-in `build/plan/general/explore` semantics, per-agent `permissions` append, `question`/`external_directory` actions.
- `permissions` last-match-wins + default allow-all base policy with `.env` asks; `policies` hard allow/deny, authorities, Console workspace policy delivery, `plugin.use`/`mcp.use`/`skill.use`.
- OpenCode plugins/runtime hooks/transforms/tools/freeform tools/RPC/GUI/TUI parts; npm/Git/local plugin distribution and `ctx.storage`/`ctx.options`; V2 hook API.
- MCP: `codemode`, `protocol` versions (`2026-07-28`/legacy), `pool`, `timeout` object, `{file:...}`/`{env:...}` config substitution, OAuth CIMD/DCR details, MCP skills extension, session ID metadata, MCP prompts naming `<server>:<prompt>`.
- Model `provider/model#variant` notation and providers/settings/variants shape; OpenCode Console/go pricing irrelevant to artifact conversion.
- Built-in V1/V2 compat normalization is one-way convenience; exporting V2 native config into V1 loses V2 fields (`mcp.servers`, ordered permissions, plugins V2, etc.).

### 12.3 Open questions / UNVERIFIED

- No documented maximum lengths for OpenCode instruction files, skill body, command templates, or agent files. Marked UNVERIFIED.
- Exact handling of unknown skill frontmatter fields beyond `license`/`compatibility` is not spelled out (docs say all frontmatter optional at runtime; V2 accepts portability fields but does not interpret them). Marked UNVERIFIED for other fields.
- Whether OpenCode supports any transport beyond local stdio and remote Streamable HTTP (e.g. hidden SSE) is not documented; marked UNVERIFIED / not supported per docs.
- The OpenCode Console harness pages (`/docs/console/harnesses/*`) were listed in docs index but not fetched; they concern OpenCode Console running other harnesses, not OpenCode's own customization format.
