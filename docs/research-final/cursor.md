# Cursor (now branded "Grok Build") — Authoritative Harness Customization Reference

> Merged/corrected 2026-12-17 from `docs/research/cursor.md` (DeepSeek) and `docs/research-qwen/cursor.md` (Qwen), verified against official docs. **All `cursor.com/docs/...` URLs now redirect to `docs.grok.com/build/agents-window/...` (and `cursor.com/help/...` to `docs.grok.com/build/agents-window/help/...`) and pages are branded "Grok Build".** The official changelog at `cursor.com/changelog` states "Cursor is now Grok Build". Citations below primarily use the canonical `docs.grok.com` URLs reached from the cited `cursor.com` URLs; markdown variants (`...md`) exist for most docs pages.

## Overview & doc URLs consulted

- https://cursor.com/changelog → https://docs.grok.com/ (branding: "Cursor is now Grok Build")
- https://docs.grok.com/build/agents-window/rules (from https://cursor.com/docs/context/rules , https://cursor.com/docs/rules.md) — Rules (Agents Window + surface comparison)
- https://docs.grok.com/build/agents-window/help/customization/rules (from https://cursor.com/help/customization/rules) — rules FAQ, `.cursorrules`, user rules/rule files, CLAUDE.md
- https://docs.grok.com/build/agents-window/skills (from https://cursor.com/docs/context/skills) — Agent Skills / `SKILL.md` schema, surfaces, migration
- https://docs.grok.com/build/agents-window/help/customization/skills — skills FAQ, migrate commands to skills
- https://docs.grok.com/build/agents-window/subagents (from https://cursor.com/docs/context/subagents) — Subagents schema/surfaces
- https://docs.grok.com/build/features/subagents — Terminal UI subagents
- https://docs.grok.com/build/agents-window/hooks (from https://cursor.com/docs/hooks.md) — Hooks (Agents Window)
- https://docs.grok.com/build/features/hooks — Hooks (Terminal UI)
- https://docs.grok.com/build/agents-window/reference/third-party-hooks (from https://cursor.com/docs/reference/third-party-hooks) — Claude-format hooks
- https://docs.grok.com/build/agents-window/mcp (from https://cursor.com/docs/context/mcp) — MCP (Agents Window)
- https://docs.grok.com/build/features/mcp-servers — MCP (Terminal UI)
- https://docs.grok.com/build/agents-window/customize-cursor (from https://cursor.com/docs/customize-cursor.md) — Customize overview + home-folder surface matrix
- https://docs.grok.com/build/agents-window/reference/plugins (from https://cursor.com/docs/reference/plugins.md) — Plugins reference (Grok Build + Agent Plugins)
- https://docs.grok.com/build/features/skills-plugins-marketplaces — Terminal UI skills/plugins/marketplaces
- https://docs.grok.com/build/agents-window/reference/permissions (from https://cursor.com/docs/reference/permissions) — Agents Window `permissions.json`
- https://docs.grok.com/build/features/permissions (from https://cursor.com/docs/cli/reference/permissions) — Terminal UI permissions (`config.toml` `[permission]`)
- https://docs.grok.com/build/modes-and-commands (from https://cursor.com/docs/cli/using) — TUI modes/commands
- https://docs.grok.com/build/settings/reference — TUI `settings.toml`/`config.toml` reference
- https://docs.grok.com/build/agents-window/bugbot (from https://cursor.com/docs/bugbot) — Bugbot rules (`.cursor/BUGBOT.md`)
- https://docs.grok.com/build/agents-window/agent/prompting — Custom Modes (skills as modes)
- https://docs.grok.com/build/features/project-rules — AGENTS.md/rules in Terminal UI
- Forum (historical `RULE.md` documentation): https://forum.cursor.com/t/project-rules-documented-rule-md-folder-format-not-working-only-undocumented-mdc-format-works/145907

### Surfaces (critical for conversion)

| Surface | Binary / entry | Config files read | Notes |
|---|---|---|---|
| **Agents Window** (desktop app / editor agent) | Grok Build desktop/editor | `.cursor/*` in repo; `~/.cursor/*` locally | All "Customize" pages refer to this surface. |
| **Terminal UI** | `grok` (its pager/commands involve `xai-grok-shell`) | `.grok/*`, `~/.grok/config.toml`, `[mcp_servers]`, `[permission]`, `[plugins]`, `[skills]`, `[compat.*]`; also compatibility reads of `.cursor/`, `.claude/`, `.mcp.json` | PascalCase hooks, skills via `.grok/skills`/`~/.grok/skills`, separate MCP/permissions. |
| **Legacy CLI** | `cursor-agent` | Mostly `.cursor/*`; reads home folder except `~/.cursor/agents/` (not loaded) | Referenced in docs and customize home-folder table. |
| **Hosted Cloud Agents** | Grok Build cloud VM | Repo-committed files only (`.cursor/rules`, `.cursor/hooks.json`, `.cursor/agents/`, `.cursor/skills/`, `.cursor/mcp.json` not read for home) | Do **not** read `~/.cursor/*`; use web app MCP/team servers, synced skills; Cloud Hooks run command hooks only from `.cursor/hooks.json`. |
| **Self-hosted workers** | Worker machine | Own home folder: `~/.cursor/skills/`, `~/.cursor/agents/`, `~/.cursor/mcp.json` (command/loopback servers), `~/.cursor/hooks.json`, `.mdc` rules in `~/.cursor/rules/`, plugins if allowed | Also loads synced skills and team/dashboard MCP. |

Home-folder support table (`customize-cursor`):

| Path | Editor | Legacy CLI (`cursor-agent`) | Hosted Cloud Agent | Self-hosted worker |
|---|---|---|---|---|
| `~/.cursor/skills/` | Yes | Yes | No (sync skills instead) | Yes (listed in `/` menu) |
| `~/.agents/skills/` | Yes | Yes | No | Yes (agent only; not listed in `/` menu) |
| `~/.cursor/agents/` | Yes | No | No | Yes |
| `~/.cursor/commands/` | Yes | Yes | No | Yes |
| `~/.cursor/mcp.json` | Yes | Yes | No | Command/loopback URL servers, read on start |
| `~/.cursor/hooks.json` | Yes | Yes | No | Yes |
| `~/.cursor/plugins/local/` | If local plugin imports allowed | If allowed | No | If allowed |

---

## Artifact kind 1 — Project / global instruction files (`AGENTS.md`, `CLAUDE.md`, legacy `.cursorrules`)

### `AGENTS.md`
- **Location:** project root and **subdirectories** (nested supported). No documented global `~/.cursor/AGENTS.md`; user-global text lives in account settings "User Rules". (https://docs.grok.com/build/agents-window/rules , https://docs.grok.com/build/agents-window/help/customization/rules)
- **Format:** plain Markdown, no frontmatter/metadata. Read by **both** Agents Window and Terminal UI. (https://docs.grok.com/build/agents-window/rules)
- **Merge/precedence:** nested `AGENTS.md` combined with parents; **more specific (deeper) instructions take precedence**. (https://docs.grok.com/build/agents-window/rules)
- **Terminal UI discovery:** loads rules in order: global rules in `~/.grok/`, then every directory from repo root down to cwd (or cwd only outside git repo); within each directory reads `AGENTS.md`, `Agents.md`, `AGENT.md`, `CLAUDE.md`, `Claude.md`, `CLAUDE.local.md`, plus every `*.md` in `.grok/rules/`; deeper files take precedence on conflicts; `.gitignore`-ignored files skipped. (https://docs.grok.com/build/features/project-rules)
- **Example** (https://docs.grok.com/build/agents-window/rules):
```markdown
# Project Instructions

## Code Style

- Use TypeScript for all new files
- Prefer functional components in React
- Use snake_case for database columns

## Architecture

- Follow the repository pattern
- Keep business logic in service layers
```
- **Imports/`@` expansion:** **not inlined** — `@file` mentions are pointers the agent reads with its tools on demand; same in editor, TUI, Cloud Agents. Put must-have content directly in rule/instruction body. (https://docs.grok.com/build/agents-window/rules)

### `CLAUDE.md`
- Read the same way as `AGENTS.md`; place in project root; picked up automatically; **always applied to every conversation**, regardless of any `alwaysApply` frontmatter (Claude Code compatibility). Terminal UI also reads `CLAUDE.md`, `Claude.md`, `CLAUDE.local.md`. (https://docs.grok.com/build/agents-window/help/customization/rules , https://docs.grok.com/build/features/project-rules)
- Compatibility: Terminal UI reads `*.md` directly in `.claude/rules/` and `.cursor/rules/` (frontmatter stripped, no nested subdirs, `.mdc` ignored). Agents Window also supports `.claude/skills/`, `.claude/agents/` and `.claude/skills` etc. in respective kinds; `.claude/rules/*.md` compatibility in Agents Window is not explicitly documented (TUI only). (https://docs.grok.com/build/features/project-rules , https://docs.grok.com/build/agents-window/skills)

### Legacy `.cursorrules`
- Project-root `.cursorrules` is **legacy and will be deprecated**; migrate to `.cursor/rules/<name>.mdc` with type **Always Apply**, copy content, delete `.cursorrules`. Current rules reference does not mention `.cursorrules`. Harness-bridge should **read** it on input as always-on project instructions and **never emit** it. (https://docs.grok.com/build/agents-window/help/customization/rules)

### User-global & team instructions
- **User Rules:** free-form global preferences in **Customize → Rules**, stored on account and synced across machines; not on filesystem, not in profile exports. (https://docs.grok.com/build/agents-window/help/customization/rules , https://docs.grok.com/build/agents-window/rules)
- **User rule files:** `~/.cursor/rules` (Windows `%USERPROFILE%\.cursor\rules`), machine-local, do not sync; self-hosted workers load `.mdc` rule files in their own `~/.cursor/rules/`. (same; https://docs.grok.com/build/agents-window/customize-cursor)
- **Team Rules:** created by admins in Grok Dashboard (`https://grok.com/dashboard/rules`); free-form text (no folder structure), optional glob pattern (e.g. `**/*.py`), optional Enable/Enforce toggles; sync to all team members; precedence **Team → Project → User** (all applicable rules merged; earlier source wins conflicts). (https://docs.grok.com/build/agents-window/rules , https://docs.grok.com/build/agents-window/help/customization/rules)
- No argument placeholders in instructions; no documented size limit (best practice for rules: <500 lines).

---

## Artifact kind 2 — Scoped / conditional rules (`.cursor/rules/*.mdc`)

### Locations & filenames
- **Project rules:** `.cursor/rules/**/*.mdc` (subfolders work; flat recommended; rule identity = **full file path**, not name — same filename in different folders both apply). Must be `.mdc` for Agents Window; plain `.md` in `.cursor/rules` is **ignored** by Agents Window (no frontmatter), but **read by Terminal UI** (every `*.md` loaded in full every session; frontmatter stripped). (https://docs.grok.com/build/agents-window/rules , https://docs.grok.com/build/agents-window/help/customization/rules)
- **User rules:** account UI (User Rules) or `~/.cursor/rules` machine-local files. (https://docs.grok.com/build/agents-window/help/customization/rules)
- **Terminal UI:** reads `*.md` in `.grok/rules/` plus `*.md` directly in `.cursor/rules/` and `.claude/rules/` for compatibility; **does not read `.mdc`**; no nested subdirs searched in compat dirs; frontmatter stripped; every rule loads every session (no globs/alwaysApply activation). To cover both surfaces put content in `AGENTS.md` or copy rule as `.grok/rules/<name>.md`. (https://docs.grok.com/build/agents-window/rules , https://docs.grok.com/build/features/project-rules)

### Frontmatter schema
(https://docs.grok.com/build/agents-window/rules , https://docs.grok.com/build/agents-window/reference/plugins)

| Field | Type | Meaning |
|---|---|---|
| `description` | string | Describes rule; used by agent to decide relevance ("Apply Intelligently"). |
| `globs` | string (comma-separated glob patterns; plugins reference also allows array) | File patterns the rule auto-attaches to ("Apply to Specific Files"). |
| `alwaysApply` | boolean | `true` = always included (description/globs ignored). |

Activation matrix (https://docs.grok.com/build/agents-window/rules):

| `alwaysApply` | `description` | `globs` | Rule type | Behavior |
|---|---|---|---|---|
| `true` | — | — | Always Apply | Always included; globs/description ignored. |
| `false` | — | provided | Apply to Specific Files | Auto-attached when matching file is in context. |
| `false` | provided | omitted | Apply Intelligently | Agent reads description and pulls rule in when relevant. |
| `false` | omitted | omitted | Apply Manually | Included only when `@`-mentioned in chat (e.g. `@my-rule`). |

- No other frontmatter fields documented for rules. Glob examples: `*`, `**`, `*.ts`, `**/*.ts`, `src/**`, `src/**/*.tsx`, `docs/**/*.md, docs/**/*.mdx`, `tailwind.config.*` (comma-separated). (https://docs.grok.com/build/agents-window/rules)
- Referencing files: `@service-template.ts` in rule body is a pointer; agent reads with tools when needed; not inlined. (same)

### Minimal real examples (from https://docs.grok.com/build/agents-window/rules)
```markdown
---
alwaysApply: true
---

- All source files must include the company copyright header
- When you are unsure about implementation details, read the relevant
  source files before proposing changes
- Never modify generated files in the `dist/` or `build/` directories
```
```markdown
---
globs: src/components/**/*.tsx
alwaysApply: false
---

- Use named exports, not default exports
- Co-locate styles in a module CSS file next to the component
- Keep components under 200 lines. Extract subcomponents into the same
  directory when a file grows beyond that
- Prefer composition over prop drilling. Pass children or render props
  instead of threading data through multiple layers
```
```markdown
---
description: RPC service conventions and patterns for the backend
alwaysApply: false
---

- Define each service in its own file under `src/services/`
- Always validate inputs at the service boundary before passing data
  to internal functions
- Return structured error objects with a `code` and `message` field,
  never throw raw strings
```
```markdown
---
alwaysApply: false
---

- Every database migration must have both `up` and `down` functions
  so it can be fully reversed
- Never alter a column type in-place. Add a new column, backfill,
  then drop the old one in a separate migration
```

### Folder `RULE.md` format — legacy / undocumented / broken
- Historical docs (Dec 2025–Jan 2026, Cursor 2.2.x–2.3.x) stated: *"Each rule corresponds to a folder containing a `RULE.md` file"* and *"Since version 2.2, `.mdc` rules are still available, but all new rules are created as [folders]"* → `.cursor/rules/<rule-name>/RULE.md`. Multiple forum reports (Dec 2025) showed those rules were **not recognized** and UI still created `.mdc`. (https://forum.cursor.com/t/project-rules-documented-rule-md-folder-format-not-working-only-undocumented-mdc-format-works/145907)
- **Current official docs/sitemap (Dec 2026)** document only `.cursor/rules/**/*.mdc`; `RULE.md` is not mentioned anywhere. (https://docs.grok.com/build/agents-window/rules)
- **Guidance for harness-bridge:** emit `.mdc` only. On input, if `.cursor/rules/*/RULE.md` exists, parse it with the same frontmatter (`description`/`globs`/`alwaysApply`) and flag as legacy/unsupported (support in current builds is **UNVERIFIED**). Exact legacy field types remain **UNVERIFIED** (per old docs/forum quote: string/string[] globs, boolean alwaysApply, string description).

### Other rule-like things
- **Bugbot rules:** not `.cursor/rules`; Bugbot uses team rules + repository rules + `.cursor/BUGBOT.md` files (root always included; nested files included when reviewing files under that dir) plus `.md`/`.mdc` files linked from them (each linked file counts as a rule; per-rule truncation 30,000 chars; combined cap 100,000 chars; `.cursor/rules/*.mdc` do **not** apply unless linked; frontmatter stripped from linked `.mdc`). Order: Team Rules → project `.cursor/BUGBOT.md` (including nested) → learned rules → manual rules. (https://docs.grok.com/build/agents-window/bugbot)
- **Manual invocation:** `@rule-name` in chat; `/create-rule` built-in skill; Customize → Rules → New creates `.cursor/rules/<name>.mdc`. (https://docs.grok.com/build/agents-window/rules)
- **Size limits:** none enforced/documented; best practice "Keep rules under 500 lines". (same)
- **Argument placeholders:** not applicable/supported.

---

## Artifact kind 3 — Skills (`SKILL.md`)

### Locations
Agents Window (https://docs.grok.com/build/agents-window/skills):
- Project: `.agents/skills/` and `.cursor/skills/` (recursive walk; category subfolders allowed; skill identity = folder containing `SKILL.md`; nested project subdirs like `apps/web/.cursor/skills/` discovered and automatically scoped to files in that directory).
- User: `~/.agents/skills/` and `~/.cursor/skills/` (local machine; `~/.cursor/skills/` can be synced for Cloud Agents via Settings → Agents → "Sync Skills for Cloud Agents"; `~/.agents/skills/` never syncs).
- Compatibility: `.claude/skills/`, `.codex/skills/`, `~/.claude/skills/`, `~/.codex/skills/`.
- Terminal UI: project `./.grok/skills/` (walked up to repo root), plugin skills, `[skills] paths` in `~/.grok/config.toml`; user `~/.grok/skills/` and `~/.agents/skills/`. `~/.agents/skills/` is the only directory both surfaces read. (https://docs.grok.com/build/agents-window/skills , https://docs.grok.com/build/features/skills-plugins-marketplaces)
- Home-folder support: `~/.cursor/skills/` works in editor, legacy CLI, self-hosted worker; not hosted Cloud Agent. `~/.cursor/agents/` not loaded by legacy CLI. (https://docs.grok.com/build/agents-window/customize-cursor)
- Built-in skills (Agents Window): `/automate`, `/autopilot`, `/canvas`, `/create-hook`, `/create-rule`, `/create-skill`, `/create-subagent`, `/cursor-blame`, `/loop`, `/migrate-to-skills`, `/review`, `/review-bugbot`, `/review-security`, `/sdk`, `/shell`, `/split-to-prs`, `/update-cursor-settings`. (https://docs.grok.com/build/agents-window/skills)

### Format & schema (Agents Window)
`SKILL.md` with YAML frontmatter + Markdown body; optional `scripts/`, `references/`, `assets/` dirs. (https://docs.grok.com/build/agents-window/skills)

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string | yes | Lowercase letters, numbers, hyphens; must match parent folder name. |
| `description` | string | yes | What it does and when to use it (used for auto-selection). |
| `paths` | string (comma-separated globs) or string[] | no | Scopes skill to matching files; only surfaced when agent works with matching files. Legacy `globs` accepted as fallback (new skills should use `paths`). |
| `disable-model-invocation` | boolean | no | `true` = only included when explicitly invoked via `/skill-name` (agent won't auto-apply based on context). |
| `icon` | string | no | Icon for skill used as a Custom Mode (default lightning; e.g. `code`, `terminal`, `bug`, `git-branch`, `book-open`, `beaker`, `shield`, `rocket`). |
| `color` | string enum | no | Custom Mode badge color: `default`, `green`, `cyan`, `blue`, `purple`, `magenta`, `orange`, `yellow`, `red`, `brand`. |
| `metadata` | map | no | Arbitrary key/value metadata. |

**Terminal UI skill frontmatter** (https://docs.grok.com/build/features/skills-plugins-marketplaces): extra keys ignored; `name` (defaults directory name), `description` (defaults first body paragraph), `when-to-use` (alias `when_to_use`), `paths` (gitignore globs; hidden until matching file touched), `allowed-tools` (does NOT grant/restrict tools; accepts YAML list or comma/space string), `argument-hint`, `user-invocable` (default true; only literal `true` counts; `false` hides from user and model), `disable-model-invocation` (default false), `metadata` (`author`/`short-description` shown). Accepts but does not apply `model`, `effort`, `license`, `compatibility`.

### Minimal real example (Agents Window)
From https://docs.grok.com/build/agents-window/skills:
```markdown
---
name: react-component-patterns
description: Conventions for writing React components in this codebase.
paths:
  - "**/*.tsx"
  - "packages/ui/**/*.ts"
---

# React component patterns

...
```
Comma-separated form (same):
```markdown
---
name: python-style
description: Style rules for Python files.
paths: "**/*.py, scripts/**/*.py"
---
```

### Invocation, management, migration
- Auto-loaded when relevant; manual `/skill-name` (attaches to one message) or `@` select; used as a **Custom Mode** with Option/Alt+Enter to keep in context for the session (skills-backed Custom Modes exist on both Agents Window and Terminal UI). `/create-skill` builds/validates. Personal `~/.cursor/skills/` can be published to team marketplace. Cloud Agents warn when a skill's `SKILL.md` can't be read/unparseable/missing `description`. (https://docs.grok.com/build/agents-window/skills , https://docs.grok.com/build/agents-window/agent/prompting)
- **`/migrate-to-skills` (v2.4+)** converts (a) **dynamic rules** = `alwaysApply: false` (or undefined) and no `globs`, and (b) user- and workspace-level slash commands → skills with `disable-model-invocation: true`. Rules with `alwaysApply: true` or globs are not migrated; User Rules not migrated (not on filesystem). Review generated skills in `.cursor/skills/`. (https://docs.grok.com/build/agents-window/skills , https://docs.grok.com/build/agents-window/help/customization/skills)
- Argument placeholders: **not documented / not supported** (`argument-hint` is not an Agents Window skill field; TUI documents it as slash-command autocomplete hint only).
- Size limits: none documented.

---

## Artifact kind 4 — Commands (`/slash` prompts)

**Status caveat:** Current `docs.grok.com` sitemap has **no dedicated commands reference page**. The former `/docs/context/commands` URL now redirects to `/build/agents-window/help/customization/skills#how-do-i-migrate-commands-to-skills`; older indexed page text called commands "currently in beta" and described plain Markdown files in project/user/team locations. Current docs still list **Commands** as a Customize component: "Reusable prompts you invoke with `/` in Agent chat. Commands are markdown files that define a focused workflow or action." Plugin reference documents command file formats/frontmatter (below). Treat non-plugin command locations/team commands/frontmatter details as **partly UNVERIFIED** against current docs. Version-history claims from old changelog entries (e.g. "introduced in 1.6", "custom modes removed in 2.1") are not present on the current changelog (old `/changelog/1.6`, `/2.1`, `/2.4` return 404). (https://docs.grok.com/build/agents-window/customize-cursor , https://docs.grok.com/build/agents-window/reference/plugins , https://docs.grok.com/build/agents-window/help/customization/skills)

### Locations
1. **Project commands:** `.cursor/commands/`
2. **Global commands:** `~/.cursor/commands/` (documented read by editor, legacy CLI, self-hosted worker; not hosted Cloud Agent — https://docs.grok.com/build/agents-window/customize-cursor)
3. **Team commands:** historically created by team admins in the dashboard (indexed old docs); current docs do not detail team commands — **UNVERIFIED** in current docs.

### Format & schema
- Plain Markdown `.md` files; filename/heading determines `/command` name (e.g. `review-code.md` → `/review-code`). Current customize component description: Commands are Markdown files. (https://docs.grok.com/build/agents-window/customize-cursor)
- **Plugins reference** (authoritative for command files in/bundled by plugins): commands may be `.md`, `.mdc`, `.markdown`, or `.txt`; optional YAML frontmatter fields: `name` (string, lowercase kebab-case identifier), `description` (string, brief description). (https://docs.grok.com/build/agents-window/reference/plugins)
- Whether standalone `.cursor/commands/*.md` supports frontmatter outside plugins is not separately documented; safest output is body-only Markdown or `name`+`description` frontmatter.

### Example (from plugins reference format)
```markdown
---
name: deploy-staging
description: Deploy the current branch to the staging environment
---

# Deploy to staging

Steps to deploy to staging:
1. Run tests
2. Build the project
3. Push to staging branch
```

### Placeholders / argument handling
- No `$ARGUMENTS`, `$1`, `{{args}}`, `${input:x}`, `!{shell}`, or `@{file}` substitution is documented for Cursor commands. Text typed after `/command` passed to agent as free text (behavior **UNVERIFIED** officially).
- **Direction of travel:** `/migrate-to-skills` converts user- and workspace-level slash commands into skills with `disable-model-invocation: true`, preserving explicit invocation; preferred modern approach for on-demand prompts. (https://docs.grok.com/build/agents-window/skills , https://docs.grok.com/build/agents-window/help/customization/skills)
- Custom modes are **not** removed: any skill with valid frontmatter can back a Custom Mode (keep skill in context for a session); Terminal UI also supports workflows (`/create-workflow`, `.grok/workflows/<name>.js`). (https://docs.grok.com/build/agents-window/agent/prompting , https://docs.grok.com/build/modes-and-commands)
- Size limits: none documented.

---

## Artifact kind 5 — Subagents (`.cursor/agents/*.md`)

### Locations
(https://docs.grok.com/build/agents-window/subagents)

| Type | Location | Where it loads |
|---|---|---|
| **Project subagents** | `.cursor/agents/` | Editor, legacy CLI (`cursor-agent`), Cloud Agents, current project |
| | `.claude/agents/` | Current project only (Claude compatibility) |
| | `.grok/agents/` | Same as `.cursor/agents/` (Grok compatibility) |
| **User subagents** | `~/.cursor/agents/` | Editor every project + self-hosted workers; **not** legacy CLI or hosted Cloud Agents |
| | `~/.claude/agents/` | All projects for current user (Claude compatibility) |
| | `~/.grok/agents/` | Editor only (Grok compatibility) |

- `.grok/` folders load only when **Include Third-Party Plugins, Skills, and Other Configs** is on in Settings → Agents → Third-Party Imports. (same)
- **Terminal UI:** reads `.grok/agents/` and `~/.grok/agents/` (separate from `.cursor/agents/` for TUI; built-ins differ). (https://docs.grok.com/build/features/subagents)
- Project subagents take precedence on name conflicts: `.cursor/` > `.claude/` or `.grok/`. (same)
- **Built-in subagents:** Agents Window: `explore`, `browser`; Terminal UI: `general-purpose`, `explore`, `plan`, plus personas. (same)

### Format & schema
Markdown with YAML frontmatter + body prompt. (https://docs.grok.com/build/agents-window/subagents)

| Field | Type | Required | Default | Meaning |
|---|---|---|---|---|
| `name` | string | no | derived from filename | Display name/identifier; lowercase letters + hyphens. |
| `description` | string | no | — | Shown in Task tool hints; drives delegation. |
| `model` | string | no | `inherit` | `inherit` or specific model ID (e.g. `composer-2.5`, `claude-opus-5`), optional params in brackets: `id[fast=false]`, `[effort=high]`, `[context=300k]`, comma-combined (`claude-opus-5[effort=high,context=300k]`); `composer-2.5[]` pins standard/base variant. |
| `readonly` | boolean | no | `false` | `true` = restricted write permissions (no file edits, no state-changing shell commands). |
| `is_background` | boolean | no | `false` | `true` = runs in background without blocking parent. |

- No documented `tools` allowlist field (unlike Copilot/Claude); subagents inherit parent tools incl. MCP (except Cloud subagents use team/web-app MCP servers). (same)

### Minimal real example
From https://docs.grok.com/build/agents-window/subagents:
```markdown
---
name: security-auditor
description: Security specialist. Use when implementing auth, payments, or handling sensitive data.
model: inherit
readonly: true
---

You are a security expert auditing code for vulnerabilities.

When invoked:
1. Identify security-sensitive code paths
2. Check for common vulnerabilities (injection, XSS, auth bypass)
3. Verify secrets are not hardcoded
4. Review input validation and sanitization

Report findings by severity:
- Critical (must fix before deploy)
- High (fix soon)
- Medium (address when possible)
```

### Invocation & behavior
- Automatic delegation (based on task + descriptions); explicit `/name` or natural-language mention; parallel Task calls; optional isolated project copies (git worktree or cloud VM per subagent); cloud subagents via `/in-cloud` / `/autopilot`; resumable by agent ID. (https://docs.grok.com/build/agents-window/subagents)
- Nesting: since 2.5, main + direct subagents can launch subagents, grandchildren cannot (needs Task tool access; hooks/policies can block). (same)
- Background subagents write output under `~/.cursor/subagents/`. (same)
- Argument placeholders: none. Size limits: none documented.

---

## Artifact kind 6 — MCP server config

### Locations
- **Agents Window project:** `.cursor/mcp.json`; **global:** `~/.cursor/mcp.json` (editor and Grok Build TUI). Hosted Cloud Agents do **not** read `~/.cursor/mcp.json` (use servers configured in web app + team servers); self-hosted workers read command/loopback servers from their own `~/.cursor/mcp.json`. (https://docs.grok.com/build/agents-window/mcp , https://docs.grok.com/build/agents-window/customize-cursor)
- **Terminal UI:** configures servers in `[mcp_servers]` in `config.toml` + `grok mcp add`; also reads `.cursor/mcp.json`, `.mcp.json`, `~/.claude.json` for compatibility, merged below `config.toml` priority; can disable vendor via `[compat.claude] mcps = false` / `[compat.cursor] mcps = false`; project `.grok/config.toml` can define `[mcp_servers]`, and same-name project server replaces user server entirely. TUI namespaces tools as `<server>__<tool>`; OAuth tokens stored `~/.grok/mcp_credentials.json`. (https://docs.grok.com/build/agents-window/mcp , https://docs.grok.com/build/features/mcp-servers)
- **Plugins:** `mcp.json` at plugin root; plugin servers shown as `plugin-<plugin>-<server>`. (https://docs.grok.com/build/agents-window/reference/plugins)

### Schema (`mcpServers` top-level map)
(https://docs.grok.com/build/agents-window/mcp)

- **Stdio:**
  - `type` (`"stdio"`, listed required in table though examples omit it)
  - `command` (string, required)
  - `args` (string[])
  - `env` (object)
  - `envFile` (string; STDIO only; remote HTTP/SSE do not support it)
- **Remote (HTTP/SSE):**
  - `url` (string)
  - `headers` (object)
  - optional static OAuth `auth` object: `CLIENT_ID` (string, required), `CLIENT_SECRET` (string, optional), `scopes` (string[])
- Supported transports: `stdio`, `SSE`, `Streamable HTTP`.
- OAuth: PKCE authorization-code; dynamic client registration or static `CLIENT_ID`; fixed redirect URLs `https://www.cursor.com/agents/mcp/oauth/callback` (web/Agents) and `http://localhost:8787/callback` (desktop). Register both if users authenticate from both. (same)
- **Interpolation** in `command`, `args`, `env`, `url`, `headers` (and documented in `auth` example values): `${env:NAME}`, `${userHome}`, `${workspaceFolder}`, `${workspaceFolderBasename}`, `${pathSeparator}`, `${/}`. (same)
- No `tools` allowlist in `mcp.json`; tool approval default-on, handled via Run Modes / `permissions.json` `mcpAllowlist`. (https://docs.grok.com/build/agents-window/mcp , https://docs.grok.com/build/agents-window/reference/permissions)

### Minimal real examples
(https://docs.grok.com/build/agents-window/mcp)
```json
{
  "mcpServers": {
    "server-name": {
      "command": "npx",
      "args": ["-y", "mcp-server"],
      "env": {
        "API_KEY": "value"
      }
    }
  }
}
```
```json
{
  "mcpServers": {
    "local-server": {
      "command": "python",
      "args": ["${workspaceFolder}/tools/mcp_server.py"],
      "env": {
        "API_KEY": "${env:API_KEY}"
      }
    }
  }
}
```
```json
{
  "mcpServers": {
    "oauth-server": {
      "url": "https://api.example.com/mcp",
      "auth": {
        "CLIENT_ID": "${env:MCP_CLIENT_ID}",
        "CLIENT_SECRET": "${env:MCP_CLIENT_SECRET}"
      }
    }
  }
}
```
Terminal UI `config.toml` (https://docs.grok.com/build/features/mcp-servers):
```toml
[mcp_servers.filesystem]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/dir"]
env = { API_KEY = "${MY_API_KEY}" }   # ${VAR} expands at load time
startup_timeout_sec = 30              # default 30
tool_timeout_sec = 6000               # default 6000

[mcp_servers.linear]
url = "https://mcp.linear.app/mcp"
headers = { "x-mcp-session-id" = "{{session_id}}" }
```
CLI: `grok mcp add filesystem -- npx -y ...`, `grok mcp add --transport http linear https://...`, `grok mcp list|remove|doctor [--json]`; `--scope project` writes `.grok/config.toml`. (same)

---

## Artifact kind 7 — Hooks

### Agents Window locations & precedence
(https://docs.grok.com/build/agents-window/hooks)
- **Project:** `<project-root>/.cursor/hooks.json` (trusted workspaces; used by Cloud Agents).
- **User:** `~/.cursor/hooks.json` (scripts run from `~/.cursor/`; not available in hosted Cloud Agents; self-hosted workers read own `~/.cursor/hooks.json`).
- **Team:** configured in web dashboard (`https://grok.com/dashboard/rules/hooks`, Enterprise), synced.
- **Enterprise/MDM:** macOS `/Library/Application Support/Cursor/hooks.json`; Linux/WSL `/etc/cursor/hooks.json`; Windows `C:\ProgramData\Cursor\hooks.json`.
- **Plugins:** `hooks/hooks.json` in plugin (command hooks only; run from plugin install directory; `CURSOR_PLUGIN_ROOT`; `stop`/`subagentStop` plugin hooks run from workspace root).
- Precedence high → low: **Enterprise → Team → Project → User**, then plugins. All matching hooks from all sources run; responses merged: permission `deny` > `ask` > `allow`; `user_message`/`agent_message` concatenated; for other fields like `followup_message`, last response wins (docs: a lower-priority source overrides a higher-priority one).
- **Cloud Agents:** repo `.cursor/hooks.json` + Enterprise team/enterprise hooks; supported events: `beforeShellExecution`, `afterShellExecution`, `beforeReadFile`, `afterFileEdit`, `preToolUse`, `postToolUse`, `postToolUseFailure`, `subagentStart`, `subagentStop`, `beforeSubmitPrompt`, `preCompact`, `afterAgentResponse`, `afterAgentThought`, `stop`; **not** `sessionStart`/`sessionEnd`/`beforeMCPExecution`/`afterMCPExecution`/Tab/`workspaceOpen`; **command hooks only** (no prompt hooks). HTTP MCP servers: `preToolUse` can deny but ignores `updated_input`; `postToolUse` gets `{"redacted": true}` and can't replace output.
- UI/Hooks config files watched/reloaded automatically.

### Agents Window schema (`hooks.json`)
Top-level: `version` (number, required positive integer, use `1`), `hooks` (object mapping event name → array of hook definitions). (https://docs.grok.com/build/agents-window/hooks)

Per-script fields:

| Field | Type | Default | Meaning |
|---|---|---|---|
| `command` | string | required (for command hooks) | Shell string, absolute, or relative path. Project hooks run from project root (use `.cursor/hooks/x.sh`); user hooks run from `~/.cursor/` (use `./hooks/x.sh`). |
| `type` | `"command"` \| `"prompt"` | `"command"` | Execution type. |
| `timeout` | number (seconds) | platform default (prompt examples use `10`/`30`) | Execution timeout. |
| `loop_limit` | number \| null | `5` | For `stop`/`subagentStop`; `null` = no limit. Default `5` for Grok Build hooks, `null` for Claude Code hooks. |
| `failClosed` | boolean | `false` | If `true`, crashes/timeouts/non-zero exits/no output block action. Permission hooks block on invalid JSON/invalid response even when false. |
| `matcher` | string (regex; `""` or `"*"` matches all) | — | Filters when hook runs (see below). |
| `prompt` | string | — | For `type: "prompt"`: natural-language condition evaluated by fast LLM; returns `{ ok: boolean, reason?: string }`; `$ARGUMENTS` replaced by hook input JSON (auto-appended if absent); optional `model` field overrides model. |

Events (https://docs.grok.com/build/agents-window/hooks):
- **Agent hooks:** `sessionStart`, `sessionEnd`, `preToolUse`, `postToolUse`, `postToolUseFailure`, `subagentStart`, `subagentStop`, `beforeShellExecution`, `afterShellExecution`, `beforeMCPExecution`, `afterMCPExecution`, `beforeReadFile`, `afterFileEdit`, `beforeSubmitPrompt`, `preCompact`, `stop`, `afterAgentResponse`, `afterAgentThought`.
- **Tab hooks:** `beforeTabFileRead`, `afterTabFileEdit`.
- **App lifecycle:** `workspaceOpen`.

Matchers: `preToolUse`/`postToolUse`/`postToolUseFailure` by tool type (`Shell`, `Read`, `Write`, `Grep`, `Delete`, `Task`, `MCP:<tool_name>`); `subagentStart`/`subagentStop` by subagent type (`generalPurpose`, `explore`, `shell`); `beforeShellExecution`/`afterShellExecution` full shell command text; `beforeReadFile`→`Read`; `afterFileEdit`→`Write`; `beforeTabFileRead`→`TabRead`; `afterTabFileEdit`→`TabWrite`; `beforeSubmitPrompt`→`UserPromptSubmit`; `stop`→`Stop`; `afterAgentResponse`→`AgentResponse`; `afterAgentThought`→`AgentThought`. (same)

### Agents Window example
From https://docs.grok.com/build/agents-window/hooks:
```json
{
  "version": 1,
  "hooks": {
    "afterFileEdit": [{ "command": ".cursor/hooks/format.sh" }]
  }
}
```
```json
{
  "version": 1,
  "hooks": {
    "beforeShellExecution": [
      {
        "command": "./scripts/approve-network.sh",
        "timeout": 30,
        "matcher": "curl|wget|nc"
      }
    ]
  }
}
```

### Agents Window I/O & exit codes
- Command hooks: JSON on stdin, final JSON on stdout. Common input: `conversation_id`, `generation_id`, `model`, `model_id?`, `model_params?`, `hook_event_name`, `cursor_version`, `workspace_roots` (string[]), `user_email` (string|null), `transcript_path` (string|null), plus event fields (`tool_name`, `tool_input`, `tool_use_id`, `cwd` for preToolUse; `command`, `cwd`, `sandbox` for beforeShellExecution; `file_path`, `content`, `attachments` for beforeReadFile; `file_path`, `edits` for afterFileEdit; `prompt`, `attachments` for beforeSubmitPrompt; `tool_name`, `tool_input`, `mcp_server_name` (+`url`/`mcp_server_url` or `command`) for beforeMCPExecution; `subagent_id`, `subagent_type`, `task`, ... for subagentStart; `subagent_type`, `status`, `summary`, `loop_count`, ... for subagentStop; etc.). (https://docs.grok.com/build/agents-window/hooks)
- Outputs: `preToolUse`: `permission` (`allow`|`deny`; `ask` accepted by schema but not enforced today), `user_message`, `agent_message`, `updated_input`; `postToolUse`: `updated_mcp_tool_output`, `additional_context`; `postToolUseFailure`: `additional_context`; `beforeShellExecution`/`beforeMCPExecution`: `permission` (`allow`|`deny`|`ask`), `user_message`, `agent_message`; `subagentStart`: `permission` (`allow`|`deny`; `ask` treated as deny), `user_message`; `subagentStop`: `followup_message`; `beforeSubmitPrompt`: `continue` (bool), `user_message`; `stop`: `followup_message`; `beforeReadFile`: `permission`, `user_message`; `afterAgentResponse`/`afterAgentThought`: no output fields currently supported. (same)
- Exit codes: `0` = success, parse JSON (for permission hooks invalid JSON/schema mismatch **blocks**); `2` = block action (`permission: "deny"`); other = hook failed, **fail-open** by default unless `failClosed: true`. (same)
- **Terminal UI hooks differ** (https://docs.grok.com/build/features/hooks):
  - Many `*.json` files under `<project>/.grok/hooks/` and `~/.grok/hooks/` (also `~/.grok/hooks-paths`); plugin hooks; also reads Claude `.claude/settings.json` and Agents Window `.cursor/hooks.json` (including camelCase event names).
  - PascalCase events: `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionDenied`, `Stop`, `StopFailure`, `Notification`, `SubagentStart`, `SubagentStop`, `PreCompact`, `PostCompact`.
  - Schema: `{ "hooks": { "<Event>": [ { "matcher": "Bash", "hooks": [ { "type": "command"|"http", "command": "...", "url": "...", "timeout": 10, "failClosed": true } ] } ] } }` (note: TUI docs example uses nested `hooks` array; only `type` `"command"` or `"http"`; `timeout` seconds).
  - Only `PreToolUse` and `UserPromptSubmit` gate/block; exit `0` allows, exit `2` denies, malformed output/timeouts/crash fail-open unless `failClosed: true` (applies only to PreToolUse + UserPromptSubmit; Claude uses `"onFailure": "block"`); `{ "decision": "deny", "reason": "..." }` on `UserPromptSubmit` blocks prompt.
  - Default timeouts event-dependent: 5 s default (`PreToolUse` included); 600 s for `PostToolUse`/`Stop`/`SubagentStop`; 30 s for `UserPromptSubmit`; 1.5 s for `SessionEnd` (clipped at 60 s).
  - Project hooks require `/hooks-trust` (or `--trust`); stored in `~/.grok/trusted_folders.toml`; hook stdin includes `hookEventName`, `sessionId`, `cwd`, `workspaceRoot`, tool events `toolName`/`toolInput`; env `GROK_HOOK_EVENT`, `GROK_HOOK_NAME`, `GROK_SESSION_ID`, `GROK_WORKSPACE_ROOT`.
  - Plugin hooks receive `GROK_PLUGIN_ROOT`/`GROK_PLUGIN_DATA`.
- **Third-party Claude-format hooks** (https://docs.grok.com/build/agents-window/reference/third-party-hooks): loads `.claude/settings.local.json`, `.claude/settings.json`, `~/.claude/settings.json` when "Include Third-Party Plugins, Skills, and Other Configs" is on (default on). Priority: Enterprise > Team > Project `.cursor/hooks.json` > User `~/.cursor/hooks.json` > Claude project local > Claude project > Claude user. Maps `PreToolUse`→`preToolUse`, `PostToolUse`→`postToolUse`, `UserPromptSubmit`→`beforeSubmitPrompt`, `Stop`→`stop`, `SubagentStop`→`subagentStop`, `SessionStart`→`sessionStart`, `SessionEnd`→`sessionEnd`, `PreCompact`→`preCompact`. Supports both nested `hookSpecificOutput` (`permissionDecision`/`permissionDecisionReason`/`updatedInput`) and flat Grok native (`permission`/`user_message`/`updated_input`); `Stop`/`SubagentStop` `decision:"block"` + `reason` maps to `followup_message`. Exit code 2 blocks both.

---

## Artifact kind 8 — Permissions / settings

### Agents Window `permissions.json`
Locations: `~/.cursor/permissions.json` (per-user) and `<workspace>/.cursor/permissions.json` (per-repo). Both optional; when both exist, arrays in every field are **concatenated** (not replaced). JSONC supported; re-read on change. (https://docs.grok.com/build/agents-window/reference/permissions)

| Field | Type | Meaning |
|---|---|---|
| `mcpAllowlist` | string[] | MCP tools allowed without approval. Entries `server:tool`, both parts case-insensitive, `*` wildcards (`my-server:*`, `*:my_tool`, `*:*`, `my-server:list_*`). Entries without `:` ignored. When set, **overrides** in-app MCP allowlist. |
| `terminalAllowlist` | string[] | Terminal commands allowed without approval. Prefix matching, case-sensitive (`git` matches `git status` but not `gitk`; `git status`; `npm:install*` base + args glob). Overrides in-app terminal allowlist. |
| `autoRun` | object | `allow_instructions` (string[]) and `block_instructions` (string[]): natural-language hints steering Auto-review mode LLM classifier. Only consulted in Auto-review mode; steering not enforcement. |

- Precedence: team admin (dashboard) > `permissions.json` (per-user ∪ per-repo) > IDE settings UI. Empty array after concatenation = empty allowlist (no fallback to IDE). Only takes effect when Run Modes enabled (**Auto-review**, **Allowlist**, **Run Everything**; "Ask Every Time" deprecated before Grok Build 3.5). Not a security boundary. (same)
- Example (same):
```json
{
  "mcpAllowlist": ["github:*", "linear:list_issues"],
  "terminalAllowlist": ["git", "npm", "yarn", "pnpm", "cargo", "make"],
  "autoRun": {
    "allow_instructions": ["Read-only inspections of build artifacts under ./dist are fine."],
    "block_instructions": ["Never run database migrations against the production schema in this repo."]
  }
}
```
- **Deny lists do not exist in `permissions.json`** (allowlists + classifier steering only). Blocking is done with hooks (`beforeShellExecution`, `beforeMCPExecution`, `beforeReadFile`, `preToolUse`) or Run Mode controls. (https://docs.grok.com/build/agents-window/reference/permissions , https://docs.grok.com/build/agents-window/hooks)

### Terminal UI (`grok`) permissions
From https://docs.grok.com/build/features/permissions and https://docs.grok.com/build/settings/reference:
- Modes: **Ask** (default when auto unavailable), **Auto** (default in Terminal UI; classifier auto-approves safe tools, dangerous may prompt; deny rules and hooks still apply), **Always-approve** (`--always-approve`, `/always-approve`, `Ctrl+O`, `Shift+Tab`).
- Session modes cycle with `Shift+Tab`: Agent → Plan → Ask → Auto (when available) → Always-approve. **Plan mode** is independent: only Markdown files editable until approved (`/plan`, `/view-plan`). **Ask mode**: file edits/deletes/shell commands refused (including for subagents); MCP tools are **not** restricted. (https://docs.grok.com/build/modes-and-commands)
- User config (`~/.grok/config.toml` or managed; **not** project `.grok/config.toml`): `[ui] permission_mode = "auto" | "ask" | "always-approve"` (legacy `approval_mode`, `yolo = true` still work; `permission_mode` wins). (https://docs.grok.com/build/features/permissions)
- Allow/deny rules in `[permission]` `rules = [ { action = "allow", tool = "bash", pattern = "git *" }, { action = "allow", tool = "read" }, { action = "deny", tool = "bash", pattern = "rm -rf *" } ]`; also compact form `allow`/`deny`/`ask` = string arrays, e.g. `Bash(git *)`, `Read(src/**)`, `Edit(**/*.rs)`, `MCPTool(server__*)`; verbose `tool` values include `any`, `bash`, `edit`, `read`, `grep`, `mcp`, `webfetch`; evaluation order **deny > ask > allow**. Filters include `Bash`, `Edit`, `Read`, `Grep`, `MCPTool`, `WebFetch`, `WebSearch`; `--allow`/`--deny` CLI flags take same patterns. `deny` always wins over `allow`. (same)
- Legacy Cursor CLI format (`~/.cursor/cli-config.json` global + `<project>/.cursor/cli.json` project with `{ "permissions": { "allow": ["Shell(ls)", "Read(src/**)", "Write(package.json)", "WebFetch(docs.github.com)", "Mcp(datadog:*)"], "deny": [...] } }`): referenced in search-indexed older docs, **not present in current official docs** → **UNVERIFIED** legacy input only; do not emit. (https://docs.grok.com/build/features/permissions)

### Other settings-ish files
- `.cursor/BUGBOT.md` (Bugbot review rules; see kind 2). (https://docs.grok.com/build/agents-window/bugbot)
- Project `.grok/config.toml` only contributes `[mcp_servers]`, `[plugins]`, `[permission]`; other sections belong in user config `~/.grok/config.toml` or `$GROK_HOME/config.toml`. (https://docs.grok.com/build/settings/reference)
- `.cursorignore`/`.cursorindexingignore` ignore files (changelog/old docs); `.cursor/rules` not applied to Tab or Bugbot. (https://docs.grok.com/build/agents-window/rules)

---

## Artifact kind 9 — Plugins / extensions bundles

### Formats
(https://docs.grok.com/build/agents-window/reference/plugins)
1. **Agent Plugins (open standard):** root `plugin.json` manifest; portable components `skills/<name>/SKILL.md` and `mcp.json` (Agent Plugin `mcp.json` example includes `"$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"`). Grok Build does **not** expand standard `${PLUGIN_ROOT}`/`${PLUGIN_DATA}` in `mcp.json`; use `${CURSOR_PLUGIN_ROOT}` (or `${CLAUDE_PLUGIN_ROOT}`).
2. **Grok Build Plugins (Cursor plugin format):** `.cursor-plugin/plugin.json` manifest; components skills, MCP servers, rules, agents, commands, hooks, variables.

### Layout (Grok Build plugin)
```text
my-plugin/
├── .cursor-plugin/
│   └── plugin.json        # Required: Grok Build plugin manifest
├── rules/                 # rules (.mdc files)
├── skills/code-reviewer/SKILL.md
├── agents/security-reviewer.md
├── commands/deploy.md
├── hooks/hooks.json
├── mcp.json
├── assets/logo.svg
├── scripts/format-code.py
└── README.md
```

### Manifest `.cursor-plugin/plugin.json`
(https://docs.grok.com/build/agents-window/reference/plugins)

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string | yes | Lowercase kebab-case (alphanumerics, hyphens, periods; start/end alphanumeric). |
| `description` | string | no | Brief description. |
| `version` | string | no | SemVer. |
| `author` | object | no | `{name (required), email?}`. |
| `homepage`, `repository`, `license`, `logo` (relative path or URL), `keywords` (array) | mixed | no | Metadata. |
| `rules` | string \| string[] | no | Path(s) to rule files/dirs. |
| `agents` | string \| string[] | no | Path(s) to agent files/dirs. |
| `skills` | string \| string[] | no | Path(s) to skill dirs. |
| `commands` | string \| string[] | no | Path(s) to command files/dirs. |
| `hooks` | string \| object | no | Path to hooks config or inline hook config. |
| `mcpServers` | string \| object \| array | no | Path to MCP config, inline config, or array; overrides default `mcp.json` discovery. |
| `variables` | object (JSON Schema) | no | Declares variable **names** (e.g. `API_TOKEN`) substituted as `${VAR}` in config (e.g. `mcp.json`); values set by users/team admins in dashboard `Plugins → Configure`. Top level must be `{ "type":"object", "properties": {...} }`; limited JSON Schema keywords (`type`, `title`, `description`, `default`, `enum`, `const`, `properties`, `required`, `items`, common length/numeric constraints). |

Automatic discovery when manifest doesn't specify paths: `skills/` (each subdir with `SKILL.md`), `rules/` (all `.md`, `.mdc`, `.markdown`), `agents/` (all `.md`, `.mdc`, `.markdown`), `commands/` (all `.md`, `.mdc`, `.markdown`, `.txt`), `hooks/hooks.json`, `mcp.json`, root `SKILL.md` (single-skill plugin only if no `skills/` and no manifest `skills`). Specifying a manifest field **replaces** folder discovery for that component. (same)
- Plugin MCP expansion: `${CURSOR_PLUGIN_ROOT}` and `${CLAUDE_PLUGIN_ROOT}` expanded in `command`, `args`, `env` values, `cwd`. Grok Build plugin variables in `mcp.json` use `${VAR}` placeholder (declare under `variables`); not shell `${env:...}`. (same)
- Component formats inside plugins: rules `.mdc` with `description`/`alwaysApply`/`globs`; skills `name`/`description`; agents `name`/`description`; commands `name`/`description`; hooks `hooks/hooks.json` events list (plugin hook `hooks.json` example omits `version`). (same)

### Marketplace
`.cursor-plugin/marketplace.json` at repo root (required for importing repo as marketplace/plugin; file must be ≤10 MB): (https://docs.grok.com/build/agents-window/reference/plugins)

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string | yes | Marketplace id (kebab-case). |
| `owner` | object | yes | `{name (required), email?}`. |
| `plugins` | array | yes | Plugin entries. |
| `metadata` | object | no | `description`, `version`, `pluginRoot` (prefix for sources). |

Plugin entry: `name` (required), `source` (required; path or object with `path`/options), `description`, `version`, `author`, `homepage`, `repository`, `license`, `keywords`, `logo`, `category`, `tags`, `skills`, `rules`, `agents`, `commands`, `hooks`, `mcpServers`, `variables` (manifest values take precedence when merged with per-plugin manifest). Resolution: looks for `<source>/.cursor-plugin/plugin.json`, merges marketplace entry + plugin manifest, then component discovery in plugin dir. (same)

- Local plugins: `~/.cursor/plugins/local/` (if local plugin imports allowed; editor/legacy CLI/self-hosted worker; not hosted Cloud Agent). (https://docs.grok.com/build/agents-window/customize-cursor)
- Terminal UI plugins: `./.grok/plugins/`, `~/.grok/plugins/`, marketplace installs `~/.grok/plugins/marketplaces/`, `[plugins] paths` in `~/.grok/config.toml`, `--plugin-dir <PATH>`; marketplace sources `[[marketplace.sources]]` in `~/.grok/config.toml` + `~/.grok/plugins/known_marketplaces.json`; unified extensions modal `/plugins`, `/hooks`, `/skills`, `/mcps`. (https://docs.grok.com/build/features/skills-plugins-marketplaces)
- Plugin MCP servers appear in approval prompts as `plugin-<plugin>-<server>`. (https://docs.grok.com/build/agents-window/reference/plugins)
- Extension API (`vscode.cursor.mcp.registerServer()`) exists for programmatic MCP registration. (https://docs.grok.com/build/agents-window/mcp)

---

## Tool names / model names referenced inside artifacts

- **Rules / skills / commands / AGENTS.md (Agents Window):** natural-language references only; no documented `allowed-tools` or tool allowlist frontmatter for rules, skills (Agents Window), or commands. Tool mentions in prose are advisory. Terminal UI skills accept `allowed-tools` but docs explicitly say it does not grant or restrict tools. (https://docs.grok.com/build/agents-window/skills , https://docs.grok.com/build/features/skills-plugins-marketplaces)
- **Subagents:** no tool names; only `readonly: true` restricts writes/state-changing shell. Models: `inherit` or model IDs like `composer-2.5`, `claude-opus-5` with `[fast=false]`, `[effort=high]`, `[context=300k]`. (https://docs.grok.com/build/agents-window/subagents)
- **Hooks tool identifiers:** `Shell`, `Read`, `Write`, `Grep`, `Delete`, `Task`, MCP tools as `MCP:<tool_name>`; subagent types `generalPurpose`, `explore`, `shell`; `preToolUse` payload uses `tool_name` in those families. (https://docs.grok.com/build/agents-window/hooks)
- **Permissions tokens:**
  - Agents Window `permissions.json`: `server:tool` MCP allowlist patterns; terminal prefixes/globs (`git`, `npm:install*`).
  - Terminal UI rules: verbose `tool = "any"|"bash"|"edit"|"read"|"grep"|"mcp"|"webfetch"` (+ `pattern`); filter names `Bash`, `Edit`, `Read`, `Grep`, `MCPTool`, `WebFetch`, `WebSearch`; compact tokens `Bash(...)`, `Read(...)`, `Edit(...)`, `MCPTool(server__*)`.
  - Legacy CLI tokens (unverified/legacy): `Shell(...)`, `Read(...)`, `Write(...)`, `WebFetch(...)`, `Mcp(...)`. (https://docs.grok.com/build/agents-window/reference/permissions , https://docs.grok.com/build/features/permissions , https://docs.grok.com/build/settings/reference)
- **Hook config output fields** use `permission`, not `allowed-tools` etc.
- **Terminal UI MCP tool naming:** `<server>__<tool>`; plugin prefix `plugin-<plugin>-<server>`. (https://docs.grok.com/build/features/mcp-servers)

---

## Conversion notes (lossy points)

### Converting INTO Cursor / Grok Build
- **Instructions:** emit `AGENTS.md` (root; nested for directory scoping) because both Agents Window and Terminal UI read it — best portability. `CLAUDE.md` also works (always applied). Do **not** emit `.cursorrules`. Account-level User Rules/Team Rules are UI/server-side and cannot be written by a file converter (flag as manual step). For TUI-only compatibility, also note `.cursorrules` is read only as legacy input.
- **Scoped rules:** map source rule types → `.cursor/rules/<name>.mdc`:
  - always-on → `alwaysApply: true`.
  - glob/path-scoped (Copilot `applyTo`, Claude `paths`) → `globs: "<comma-separated>"`, `alwaysApply: false`.
  - agent-requested/model-decided → `description: ...`, `alwaysApply: false`, no `globs`.
  - manual/@-mention only → `alwaysApply: false` with no description/globs.
  - Description-only constraints from Gemini/commands → consider skill (on-demand) rather than rule, or make it agent-requested.
  - Globs are comma-separated strings; convert YAML arrays to comma-separated string for rules (plugins reference also allows array; rules doc shows comma-separated). Terminal UI ignores `.mdc`: duplicate as `.grok/rules/<name>.md` (plain content, loaded every session) or move content to `AGENTS.md` if TUI users matter; `.md` in `.cursor/rules/` also read by TUI but its frontmatter is stripped. `RULE.md` folders: don't emit; convert to `.mdc`. Legacy `.cursorrules` → `.mdc` Always Apply.
  - External file references: replace inline imports/`@import` with plain `@path` pointers (contents not inlined; agent reads on demand) or paste critical content into rule body.
- **Skills:** keep `name`, `description`; add Cursor-only `paths` (comma string or list; legacy `globs` accepted fallback) when scope needed; `disable-model-invocation: true` for slash-only commands (matches `/migrate-to-skills` convention). Strip `allowed-tools`, `argument-hint`, `context: fork`, `user-invocable`, `license`, `metadata` only if needed (Cursor Agents Window has no equivalent; model always can load unless `disable-model-invocation`; TUI accepts-but-ignores model/effort/license/compatibility and treats allowed-tools as no-op). Folder name must equal `name`; nested skill folders `packages/ui/.cursor/skills/...` auto-scope to their subtree. For Cloud Agents, put project skills in `.cursor/skills/`; personal `~/.cursor/skills/` only works after sync and `~/.agents/skills/` never syncs.
- **Commands:** emit `.cursor/commands/<name>.md` (body-only or `name`+`description` frontmatter). There is **no documented argument placeholder / shell injection / file injection / model/tools/agent selection** — Gemini `{{args}}`/`!{}`/`@{}` and Copilot `${input:x}`/`${selection}`/`argument-hint`/`agent`/`model`/`tools` are all lost (dynamic content becomes static instructions telling the agent what to do). Better: convert to a skill (`SKILL.md`) when workflow needs assets/scripts or explicit-only invocation, consistent with `/migrate-to-skills`. Command files inside plugins may be `.md/.mdc/.markdown/.txt`; normalize on input.
- **Subagents:** emit `.cursor/agents/<name>.md`: map `name`, `description`, body, `model` (`inherit` or Cursor model ID; `[params]` supported). Copilot `tools` allowlist → Cursor only has `readonly`: if source restricts to read/search, set `readonly: true`; otherwise drop tool restriction (lossy). `is_background` has no Copilot/Gemini equivalent. `argument-hint`/`handoffs`/`skills`/`mcp-servers`/`hooks`/`user-invocable`/`disable-model-invocation`/`model-policy`/`reasoning-effort`/`include-custom-instructions` have no Cursor subagent field. Subagents aren't loaded from `~/.cursor/agents/` by legacy CLI or hosted Cloud Agents; commit project `.cursor/agents/`. For Terminal UI, emit `.grok/agents/` separately.
- **MCP:** emit `.cursor/mcp.json` or `~/.cursor/mcp.json` with `mcpServers`. Drop `type: "local"|"stdio"` (inferred from `command`; `type` is documented for stdio but examples omit it). Map Copilot/Claude `type: "http"` → `url` + headers (Cursor infers transport from `url` vs `command`; no separate `httpUrl`). `tools` allowlist → dropped; approximate with `permissions.json` `mcpAllowlist` entries `server:tool`/`server:*`. `${NAME}`/`${VAR}` from Copilot → `${env:NAME}`; `${workspaceFolder}`/`${userHome}` supported natively (keep); Gemini `$VAR`/`${VAR}` → `${env:VAR}`. `oauthClientId` → `auth.CLIENT_ID`; `auth.CLIENT_SECRET`/`scopes` preserved in Cursor. `type: "sse"` → `url`. `envFile` supported (stdio only) — Copilot doesn't have it. Hosted Cloud Agents ignore `~/.cursor/mcp.json` (must configure in web app) — lossy for user-scope configs. TUI `config.toml` `[mcp_servers]` separate; `.cursor/mcp.json` is compat bridge.
- **Hooks:** emit `.cursor/hooks.json` with `version: 1` and `hooks` map (event → array of `{command, timeout, matcher, ...}`). Map events: Copilot `preToolUse`→`preToolUse` (matcher e.g. `Shell|Read|Write`; Cursor matcher semantics differ from Copilot regex/token rules — verify), `postToolUse`→`postToolUse`, `postToolUseFailure`→`postToolUseFailure`, `subagentStart`/`subagentStop` same, `sessionStart`/`sessionEnd` same, `agentStop`→`stop`, `preCompact`→`preCompact`, `userPromptSubmitted`→`beforeSubmitPrompt`. Gemini `BeforeTool`→`preToolUse`, `AfterTool`→`postToolUse`, `BeforeAgent`→`beforeSubmitPrompt`, `AfterAgent`→`stop`, `SessionStart`/`SessionEnd` same, `PreCompress`→`preCompact`; Gemini `BeforeModel`/`AfterModel`/`BeforeToolSelection`/`Notification` have **no Cursor equivalent**. Rewrite scripts to Cursor I/O (stdin JSON snake_case fields e.g. `hook_event_name`, `tool_name`, `tool_input`, `command`, `file_path`, `edits`, `prompt`; stdout JSON with `permission`/`user_message`/`agent_message`/`updated_input`/`additional_context`/`continue`/`followup_message`). Exit codes: `2` blocks; other non-zero fail-open unless `failClosed: true`; permission hooks block on invalid JSON/schema. Cursor-only `type: "prompt"` LLM hooks can't be represented in Copilot (except prompt hooks on sessionStart CLI) or Gemini (command-only). Project hooks run from project root — adjust relative paths (`.cursor/hooks/x.sh`). Copilot `ask` permission is not enforced for Cursor `preToolUse` (accepted by schema, not enforced per docs) — lossy; use `beforeShellExecution`/`beforeMCPExecution` for allow/deny/ask. Tab hooks (`beforeTabFileRead`, `afterTabFileEdit`) and `workspaceOpen` are Cursor-specific. For Terminal UI, hooks use different files/events/timeouts/trust model (`.grok/hooks/*.json`, PascalCase) — generate separately or rely on Agents Window hooks read compat (TUI reads `.cursor/hooks.json`, camelCase accepted).
- **Permissions:** `permissions.json` has allowlists + `autoRun` classifier hints only. Source deny rules (Gemini policy, Cursor legacy CLI deny, Copilot hook denies) cannot be expressed as denies here → convert denies to hooks or drop with warning. Source `allowed-tools`/tool allowlists → `mcpAllowlist` for MCP parts; terminal commands → `terminalAllowlist`; Gemini `allow` policy rules → allowlist entries; `ask_user`/ask semantics have no permissions.json analog (Run Modes govern). `autoRun` has no equivalent in Copilot/Gemini. Terminal UI uses its own `config.toml` `[permission]` rules — separate from `permissions.json`; legacy `~/.cursor/cli.json` token syntax is deprecated/changed in current docs.
- **Plugins/extensions:** create `.cursor-plugin/plugin.json` + component dirs (`rules/*.mdc`, `skills/<name>/SKILL.md`, `agents/*.md`, `commands/*.md`, `hooks/hooks.json`, `mcp.json`) or Agent Plugin (only skills + mcp portable; Grok build does not expand `${PLUGIN_ROOT}`/`${PLUGIN_DATA}`, use `${CURSOR_PLUGIN_ROOT}`). Gemini extension (`gemini-extension.json`, commands TOML, GEMINI.md context, policies, themes) → rewrite: TOML commands → `.cursor/commands/*.md`; extension GEMINI.md → rule with `alwaysApply: true` or AGENTS.md content; policies → hooks/permissions.json (lossy); extension settings/themes/`migratedTo`/`plan` dropped. Copilot plugin → skills/MCP direct, agents `.agent.md`→Cursor agents (lossy fields), commands → Cursor commands, hooks rewrite, rules/components map to `rules/`. Marketplaces differ (`.cursor-plugin/marketplace.json` with `owner`/`plugins`/`metadata`).

### Converting FROM Cursor / Grok Build
- `.mdc` rules: `alwaysApply: true` → Copilot `copilot-instructions.md`/`AGENTS.md` or instructions with `applyTo: "**"`; `globs` → `.instructions.md` `applyTo` (comma-separated) or Gemini nested `GEMINI.md`/skill (no globs); `description`-only (agent-requested) → Copilot has no direct equivalent (use skill or always-on) / Gemini skill; manual-only → Gemini skill / Copilot skill with `disable-model-invocation` or prompt file (Local). Glob and alwaysApply mapping is clean for Copilot; agent-requested/manual are lossy everywhere except skills.
- Rules `@file` pointers: targets without read-on-demand semantics (Gemini `@import` inlines; Copilot `@` imports only in CLI for specific files) may need content pasted or converted to markdown links.
- `RULE.md` folder inputs (if encountered) → normalize to `.mdc` (or target harness format); legacy `.cursorrules` → always-on instructions.
- Skills: mostly portable (`SKILL.md` open standard). Drop `paths`/`globs`/`icon`/`color`/`metadata` for Copilot & Gemini (Copilot has no `paths`; description must carry scope; keep `disable-model-invocation` for Copilot, lossy for Gemini). `paths` could convert to Copilot `applyTo` instructions only if skill is really static rules. Note `~/.cursor/skills/` vs `~/.agents/skills/` surface/sync differences; Cloud Agents don't read local home skills unsynced.
- Subagents: `readonly: true` → Copilot tools list without edit/execute (or Gemini tools limited to read/grep); `is_background` dropped; `model` params `[effort=...]` may map to Copilot `reasoning-effort`/`model-policy` (lossy); Cursor has no `tools` allowlist to export. No `model-policy`/`handoffs`/`skills`/`allowed-tools`.
- Commands: `.cursor/commands/*.md` → Copilot prompt files (`.prompt.md`, Local-only) or skills (recommended); Gemini TOML commands (`prompt` = body, `description` = frontmatter description). No placeholders to translate. Cursor plugin commands `.mdc/.txt` should be normalized to `.md`.
- MCP: `.cursor/mcp.json` → Copilot `.mcp.json`/`mcp-config.json` with `type: "stdio"` for command entries / `"http"` for `url` entries, `tools: ["*"]` added (Cursor has no per-tool allowlist in mcp.json; if source `permissions.json` `mcpAllowlist` exists, translate to `tools` list as closely as possible); `${env:NAME}` → `${NAME}`; `${workspaceFolder}`/`${userHome}` → literal paths or env (not supported in Copilot portable schema — lossy); `auth.CLIENT_ID` → `oauthClientId`; `auth.CLIENT_SECRET`/`scopes` dropped (Copilot handles OAuth dynamically). → Gemini: command → stdio; url → `httpUrl` (Streamable HTTP) or `url` if SSE; `${env:NAME}` → `${NAME}` or `$NAME`; `${workspaceFolder}` not a Gemini variable (lossy; use literal or `${extensionPath}` inside extensions); drop `auth` (use `oauth` object fields, e.g. `enabled`, `clientId`, `scopes`). Terminal UI `[mcp_servers]` has separate schema (`startup_timeout_sec`, `tool_timeout_sec`, `${VAR}` expansion, tool names `<server>__<tool>`).
- Hooks: rewrite to target contract (Copilot camelCase + top-level `permissionDecision`/`additionalContext`; Gemini PascalCase + array of `{matcher, sequential, hooks:[...]}` and `decision`/`reason`/`hookSpecificOutput.*`). Event mapping: `beforeShellExecution` → Copilot `preToolUse` (tool bash) / Gemini `BeforeTool` matcher `run_shell_command`; `afterFileEdit` → Copilot `postToolUse` (edit tools) / Gemini `AfterTool` matcher `write_file|replace`; `beforeMCPExecution` → Copilot `preToolUse`/`permissionRequest` / Gemini `BeforeTool` matcher `mcp_*`; `beforeReadFile` → Copilot `preToolUse` (read) / Gemini `BeforeTool` matcher `read_file|read_many_files`; `beforeSubmitPrompt` → Copilot `userPromptSubmitted` / Gemini `BeforeAgent`; `stop` → Copilot `agentStop` / Gemini `AfterAgent`; `sessionStart`/`sessionEnd`/`preCompact`/`subagentStart`/`subagentStop` direct. Cursor-only events with no target: Tab hooks, `workspaceOpen`, `afterAgentResponse`, `afterAgentThought` (Gemini has AfterModel/AfterAgent retry; approximate), prompt-type hooks (LLM-evaluated) → no Copilot/Gemini equivalent (lossy; rewrite as command script or drop). `loop_limit`, `failClosed` semantics may not map. Payload fields differ (`conversation_id` vs `sessionId`/`session_id`, `tool_name` etc.); scripts need rewriting. TUI hooks are yet another schema (PascalCase events, `hooks` map / nested command hooks, `decision`/`failClosed`, event-specific timeouts).
- `permissions.json`: allowlists → Gemini policy `allow` rules (`commandPrefix`, `argsPattern` RE2 for terminal patterns like `npm:install*`; `mcpName` + `toolName` for MCP) or Copilot `tools` allowlist / hooks; `autoRun` classifier instructions dropped (no equivalent). Deny rules don't exist in Cursor permissions.json; hooks must be inspected for deny logic.
- User Rules / Team Rules / hosted Cloud Agent MCP config are server-side, not files → not exportable.
- Plugins: Grok Build `.cursor-plugin` bundles → Copilot plugin (legacy/Agent Plugins) or Gemini extension; `variables` schema has no Gemini equivalent (drops to literal/env), Copilot plugin has no variables schema in fetched docs (plugin `mcpServers` inline / env refs; **UNVERIFIED**); marketplace `.cursor-plugin/marketplace.json` → `.github/plugin/marketplace.json` (Copilot) or none (Gemini).

## UNVERIFIED registry

- Legacy `.cursor/rules/*/RULE.md` support status in current builds and exact legacy field types (historical docs/forum confirm `.mdc` works; current docs only `.mdc`).
- Standalone Cursor command locations/team commands/frontmatter beyond plugin reference; old version-history claims (1.6 commands, custom modes removal 2.1).
- Legacy Cursor CLI permission files `~/.cursor/cli-config.json` / `<project>/.cursor/cli.json` token syntax (not in current docs; use `~/.grok/config.toml` `[permission]`).
- Whether `cursor-agent` legacy CLI reads `.cursor/hooks.json`/`.cursor/mcp.json`/`.cursor/skills` exactly as editor (docs home-folder table says yes for listed paths except `~/.cursor/agents/`).
- Copilot plugin variables schema equivalent (none documented).
- Exact current model ID/slug catalog beyond examples (`composer-2.5`, `claude-opus-5`); model availability is plan/team-controlled.
- Skills/commands/rules hard size limits (none documented; rules best practice <500 lines; Bugbot caps 30k/100k).
