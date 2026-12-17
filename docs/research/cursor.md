# Cursor (now branded "Grok Build") — Harness Customization Research

> Research date: 2026-12-17. Sources are official Cursor docs at `cursor.com/docs/...` (pages are branded **Grok Build**; links in the docs point to `cursor.com/build/agents-window/...`), plus `cursor.com/help/...` and the changelog.
> **Naming/status notes (late 2026):**
> - Cursor is now called **Grok Build** (third-party report dated 2026-11-30: https://www.spotdev.co.uk/blog/cursor-rules-skills-subagents-hooks; official docs fetched from cursor.com are branded "Grok Build" throughout). Old paths (`/docs/context/rules`, `/docs/rules`, `/docs/hooks`, `/docs/context/skills`, `/docs/context/subagents`, `/docs/context/mcp`) still serve the docs; `/build/agents-window/...` is the canonical path in links. Some `/docs/...` paths 404 or redirect to `docs.grok.com` (e.g. `/docs/context/commands` in our fetch); verify URLs at code time.
> - There are **two surfaces with different on-disk formats**: the **Agents Window** (desktop app/editor agent; all "Customize" pages unless noted) and the **Terminal UI** (`grok` CLI; docs under `/build/features/...`). A legacy CLI `cursor-agent` is also referenced and mostly follows the Agents Window `.cursor/*` files. Hosted **Cloud Agents** read only repo-committed files (`.cursor/rules`, `.cursor/hooks.json`, etc.) and not `~/.cursor/*`.

## Overview & doc URLs consulted

- https://cursor.com/docs/context/rules (also https://cursor.com/docs/rules.md) — Rules (Agents Window + surface comparison)
- https://cursor.com/help/customization/rules — rules FAQ, `.cursorrules` migration, user rule files, CLAUDE.md
- https://cursor.com/docs/context/skills — Agent Skills / `SKILL.md` schema
- https://cursor.com/docs/context/subagents — Subagents schema
- https://cursor.com/docs/context/commands.md (search-indexed content; page currently returns skills page / 404 on direct fetch in our environment — treat details as **partly UNVERIFIED**) — Commands
- https://cursor.com/docs/hooks.md (also https://cursor.com/docs/agent/hooks) — Hooks (Agents Window)
- https://cursor.com/docs/context/mcp — MCP
- https://cursor.com/docs/customize-cursor.md — Customize overview + "what each surface reads from your home folder"
- https://cursor.com/docs/reference/plugins.md — Plugins reference
- https://cursor.com/docs/reference/permissions — `permissions.json` (Agents Window)
- https://cursor.com/docs/cli/reference/permissions — Terminal UI permissions (redirected from legacy CLI permissions page)
- https://cursor.com/docs/cli/using — legacy CLI reads `.cursor/rules`, `AGENTS.md`, `CLAUDE.md` (per search index)
- https://cursor.com/docs/bugbot — Bugbot rules (`.cursor/BUGBOT.md`)
- Changelog: https://cursor.com/changelog (commands, team rules, hooks, nested `.cursor/rules`)

---

## Artifact kind 1 — Project / global instruction files (`AGENTS.md`, `CLAUDE.md`, legacy `.cursorrules`)

### `AGENTS.md`
- **Location:** project root and **subdirectories** (nested `AGENTS.md` supported). Not stored in a global home path; user-global text lives in account settings ("User Rules", see kind 2). (https://cursor.com/docs/context/rules, https://cursor.com/help/customization/rules)
- **Format:** plain Markdown, no frontmatter/metadata. Read by **both** Agents Window and Terminal UI. (https://cursor.com/docs/context/rules)
- **Merge/precedence:** nested `AGENTS.md` are combined with parent directories; **more specific (deeper) instructions take precedence**. (https://cursor.com/docs/context/rules)
- Example (https://cursor.com/help/customization/rules):
```markdown
# Project instructions

- Use TypeScript for all new files
- Follow the repository pattern for data access
- Keep components under 200 lines
```
- Imports/`@` expansion: **not documented** — `@file` mentions are treated as pointers the agent reads with its tools on demand, not inlined. (https://cursor.com/docs/context/rules under "Referencing files from a rule")

### `CLAUDE.md`
- Read "the same way it reads `AGENTS.md`" — place in project root; picked up automatically; **always applied to every conversation**, regardless of any `alwaysApply` frontmatter (Claude Code compatibility). Legacy CLI also reads project-root `CLAUDE.md`. (https://cursor.com/help/customization/rules)
- Compatibility also exists for Claude rules: Terminal UI reads `*.md` files in `.claude/rules/` for compatibility (loaded every session in full); `.claude/skills`, `.claude/agents`, `.claude/skills` etc. in their respective kinds. (https://cursor.com/docs/context/rules, https://cursor.com/docs/context/skills)

### Legacy `.cursorrules`
- Project root `.cursorrules` — **legacy and will be deprecated** (Cursor help: "The `.cursorrules` file in your project root is legacy and will be deprecated"; migration: create a `.cursor/rules/<name>.mdc`, copy content, set type **Always Apply**, delete `.cursorrules`). Current `/docs/rules` reference page does **not** mention `.cursorrules` at all. (https://cursor.com/help/customization/rules, https://cursor.com/docs/rules.md)
- No frontmatter, no scoping; always-on behavior. Harness-bridge should **read** it on input (as always-on project instructions) and **never emit** it.

### User-global instructions
- **User Rules:** free-form global preferences created in **Customize → Rules**, stored on the account and sync across machines; **not stored on the filesystem** and not included in profile exports. (https://cursor.com/help/customization/rules, https://cursor.com/docs/customize-cursor.md)
- **User rule files:** `~/.cursor/rules` (Windows `%USERPROFILE%\.cursor\rules`) stay machine-local and do not sync; self-hosted workers load the `.mdc` rule files in their own `~/.cursor/rules/`. (https://cursor.com/help/customization/rules, https://cursor.com/docs/customize-cursor.md)
- **Team Rules:** created by admins in the Grok Dashboard; free-form text (no folder structure), optional glob pattern (e.g. `**/*.py`), optional "Enforce" toggle; sync to all team members; precedence **Team → Project → User** (all applicable rules merged; earlier source wins conflicts). (https://cursor.com/docs/context/rules, https://cursor.com/help/customization/rules)

---

## Artifact kind 2 — Scoped / conditional rules (`.cursor/rules/*.mdc`)

### Locations & filenames
- **Project rules:** `.cursor/rules/**/*.mdc` (subfolders allowed; "flat structure is simpler"; rule identity is the **full file path**, not the name — same filename in different folders both apply). Must be `.mdc` for the Agents Window; a plain `.md` file in `.cursor/rules` is **ignored** by the Agents Window (no frontmatter), but is read by the **Terminal UI** (every `*.md` loaded in full every session). (https://cursor.com/docs/context/rules, https://cursor.com/help/customization/rules)
- **User rules:** account UI (kind 1) or `~/.cursor/rules` files (machine-local). (https://cursor.com/help/customization/rules)
- **Terminal UI:** `*.md` files in `.grok/rules/`, plus `*.md` in `.cursor/rules/` and `.claude/rules/` for compatibility; `.mdc` rules are **not read** by the Terminal UI. To cover both surfaces put content in `AGENTS.md`, or duplicate as `.grok/rules/*.md`. (https://cursor.com/docs/context/rules)

### Frontmatter schema
(https://cursor.com/docs/context/rules, https://cursor.com/docs/reference/plugins.md)

| Field | Type | Meaning |
|---|---|---|
| `description` | string | Describes rule; used by the agent to decide relevance ("Apply Intelligently"). |
| `globs` | string (comma-separated glob patterns; plugins reference also allows array) | File patterns the rule auto-attaches to. |
| `alwaysApply` | boolean | `true` = always included (description/globs ignored). |

Activation matrix (https://cursor.com/docs/context/rules):

| `alwaysApply` | `description` | `globs` | Rule type | Behavior |
|---|---|---|---|---|
| `true` | — | — | Always Apply | Always included; globs/description ignored. |
| `false` | — | provided | Apply to Specific Files | Auto-attached when matching file is in context. |
| `false` | provided | omitted | Apply Intelligently | Agent reads description and pulls rule in when relevant. |
| `false` | omitted | omitted | Apply Manually | Included only when `@`-mentioned in chat (e.g. `@my-rule`). |

- No other frontmatter fields are documented for rules. Glob examples: `*`, `**`, `*.ts`, `**/*.ts`, `src/**`, `src/**/*.tsx`, `docs/**/*.md, docs/**/*.mdx`, `tailwind.config.*` (comma-separated). (https://cursor.com/docs/context/rules)
- Referencing files: `@service-template.ts` in rule body is a pointer; agent reads with tools when needed; not inlined. (same)

### Minimal real examples (from https://cursor.com/docs/context/rules)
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

### Folder `RULE.md` format — status: documented then apparently broken; not in current docs
- Cursor forum bug reports (Dec 2025–Jan 2026, Cursor 2.2.x–2.3.x) quote Cursor documentation of that era: *"Each rule corresponds to a folder containing a `RULE.md` file"* and *"Since version 2.2, `.mdc` rules are still available, but all new rules are created as [folders]"*, i.e. `.cursor/rules/<rule-name>/RULE.md`. Multiple users reported those rules were **not recognized** and that the UI still created `.cursor/rules/<name>.mdc`. (https://forum.cursor.com/t/project-rules-documented-rule-md-folder-format-not-working-only-undocumented-mdc-format-works/145907, https://forum.cursor.com/t/bug-project-rules-with-rule-md-folder-format-not-showing-in-settings/147588, https://forum.cursor.com/t/new-project-rules-create-mdc-instead-of-rule-md/147165)
- **Current official docs (Dec 2026)** document only `.cursor/rules/**/*.mdc` and say project rules "must use the `.mdc` extension"; `RULE.md` is not mentioned. (https://cursor.com/docs/rules.md, https://cursor.com/help/customization/rules)
- **Guidance for harness-bridge:** emit `.mdc` only. On input, if `.cursor/rules/*/RULE.md` exists, parse it with the same frontmatter (`description`/`globs`/`alwaysApply`) and flag it as legacy/unsupported (support in current builds is **UNVERIFIED**). `RULE.md` frontmatter schema (description/globs/alwaysApply) per forum quote of old docs; exact field types **UNVERIFIED**.

### Other rule-like things
- **Bugbot rules:** not `.cursor/rules`; Bugbot uses team rules + `.cursor/BUGBOT.md` in project root (always included) or subdirectories (included when reviewing files under that dir), plus `.md`/`.mdc` files linked from it (each counts as a rule; truncated at 30,000 chars per rule; combined cap 100,000 chars). `.cursor/rules/*.mdc` **do not apply** to Bugbot. (https://cursor.com/docs/bugbot)
- **Manual invocation:** `@rule-name` in chat; `/create-rule` built-in skill; Customize → Rules → New creates `.cursor/rules/<name>.mdc`. (https://cursor.com/docs/context/rules, https://cursor.com/help/customization/rules)
- **Size limits:** none enforced/documented; best practice "Keep rules under 500 lines". (https://cursor.com/docs/context/rules)
- **Argument placeholders:** not applicable/supported.

---

## Artifact kind 3 — Skills (`SKILL.md`)

### Locations
Agents Window (https://cursor.com/docs/context/skills):
- Project: `.agents/skills/` and `.cursor/skills/` (recursive; category subfolders allowed; skill identity = folder containing `SKILL.md`; nested project subdirectories like `apps/web/.cursor/skills/` are discovered and automatically scoped to files in that directory).
- User: `~/.agents/skills/` and `~/.cursor/skills/` (local machine; `~/.cursor/skills/` can be synced for Cloud Agents via Settings → Agents → "Sync Skills for Cloud Agents"; `~/.agents/skills/` never syncs).
- Compatibility: `.claude/skills/`, `.codex/skills/`, `~/.claude/skills/`, `~/.codex/skills/`.
- Terminal UI: project `./.grok/skills/`, plugin skills, `[skills] paths`; user `~/.grok/skills/` and `~/.agents/skills/`. `~/.agents/skills/` is the only directory both surfaces read. (https://cursor.com/docs/context/skills)
- Home-folder support: `~/.cursor/skills/` works in editor, legacy CLI, self-hosted worker; not hosted Cloud Agent. `~/.cursor/agents/` not in legacy CLI. (https://cursor.com/docs/customize-cursor.md)
- Built-in skills include `/automate`, `/autopilot`, `/canvas`, `/create-hook`, `/create-rule`, `/create-skill`, `/create-subagent`, `/migrate-to-skills`, `/review`, `/review-bugbot`, `/review-security`, `/shell`, `/split-to-prs`, etc. (https://cursor.com/docs/context/skills)

### Format & schema
`SKILL.md` with YAML frontmatter + Markdown body; optional `scripts/`, `references/`, `assets/` dirs. (https://cursor.com/docs/context/skills)

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string | yes | Lowercase letters, numbers, hyphens; must match parent folder name. |
| `description` | string | yes | What it does and when to use it (used for auto-selection). |
| `paths` | string (comma-separated globs) or string[] | no | Scopes the skill to matching files; only surfaced when agent works with matching files. Legacy `globs` accepted as fallback (new skills should use `paths`). |
| `disable-model-invocation` | boolean | no | `true` = only included when explicitly invoked via `/skill-name` (agent won't auto-apply). |
| `icon` | string | no | Icon for skill used as a Custom Mode (default lightning; e.g. `code`, `terminal`, `bug`, `git-branch`, `book-open`, `beaker`, `shield`, `rocket`). |
| `color` | string enum | no | Custom Mode badge color: `default`, `green`, `cyan`, `blue`, `purple`, `magenta`, `orange`, `yellow`, `red`, `brand`. |
| `metadata` | map | no | Arbitrary key/value metadata. |

### Minimal real example
From https://cursor.com/docs/context/skills:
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
Comma-separated form: (same)
```markdown
---
name: python-style
description: Style rules for Python files.
paths: "**/*.py, scripts/**/*.py"
---
```

### Invocation, management, migration
- Auto-loaded when relevant; manual `/skill-name` (attaches to one message) or `@` select; used as a Custom Mode with Option/Alt+Enter to keep in context for the session. `/create-skill` builds/validates. Personal `~/.cursor/skills/` can be published to team marketplace. Cloud Agents: a skill whose `SKILL.md` can't be read / unparseable frontmatter / missing `description` shows a warning. (https://cursor.com/docs/context/skills)
- `/migrate-to-skills` (v2.4+) converts (a) dynamic rules = `alwaysApply: false` (or undefined) and no `globs`, and (b) user- and workspace-level slash commands → skills with `disable-model-invocation: true`. Rules with `alwaysApply: true` or globs are not migrated; User Rules not migrated (not on filesystem). (https://cursor.com/docs/context/skills)
- Argument placeholders: **not documented / not supported** (`argument-hint` is not a Cursor skill field).

---

## Artifact kind 4 — Commands (`/slash` prompts)

**Status caveat:** official commands docs (~indexed `/docs/context/commands.md`) state "Commands are currently in beta. The feature and syntax may change." It says commands are **plain Markdown files** in three locations; our live fetch of that URL returned the Skills page/404, so parts below rely on the search-indexed official page text and the Plugins reference — mark details **partially UNVERIFIED**.

### Locations
1. **Project commands:** `.cursor/commands/`
2. **Global commands:** `~/.cursor/commands/` (supported in editor, legacy CLI, self-hosted worker; not hosted Cloud Agent — https://cursor.com/docs/customize-cursor.md)
3. **Team commands:** created by team admins in the Cursor dashboard; available to all members automatically. (https://cursor.com/docs/context/commands.md, https://cursor.com/changelog)

### Format & schema
- Plain Markdown `.md` files; filename/heading determines `/command` name (e.g. `review-code.md` → `/review-code`). (https://cursor.com/docs/context/commands.md indexed)
- Plugins reference: commands may be `.md`, `.mdc`, `.markdown`, or `.txt`; optional YAML frontmatter fields: `name` (string, lowercase kebab-case identifier), `description` (string, brief description). (https://cursor.com/docs/reference/plugins.md)
- Third-party converters claim `.cursor/commands/*.md` have no frontmatter/argument support and that description is emitted as a leading Markdown heading; official plugin reference contradicts "no frontmatter" by documenting optional `name`/`description`. Treat richer frontmatter as **UNVERIFIED**; safest output is body-only Markdown or `name`+`description` frontmatter. (https://github.com/EveryInc/compound-engineering-plugin/blob/main/docs/plans/2026-02-12-feat-add-cursor-cli-target-provider-plan.md — third-party)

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
- No `$ARGUMENTS`, `$1`, `{{args}}`, `${input:x}`, or `!{shell}`/`@{file}` substitution is documented for Cursor commands. Typed text after `/command` is passed through to the agent as free text (behavior **UNVERIFIED** officially).
- **Direction of travel:** `/migrate-to-skills` converts slash commands (user + workspace) into skills with `disable-model-invocation: true`, preserving explicit invocation; treated as the preferred modern approach for on-demand prompts. (https://cursor.com/docs/context/skills)
- Size limits: none documented.

---

## Artifact kind 5 — Subagents (`.cursor/agents/*.md`)

### Locations
(https://cursor.com/docs/context/subagents)
- **Project:** `.cursor/agents/` (editor, legacy CLI `cursor-agent`, Cloud Agents). Claude compat `.claude/agents/`; `.grok/agents/`; project subagents win on name conflicts (`.cursor/` > `.claude/`/`.grok/`).
- **User:** `~/.cursor/agents/` (editor, every project, self-hosted workers; **not** loaded by legacy CLI or hosted Cloud Agents). Compat `~/.claude/agents/` (all projects), `~/.grok/agents/` (editor only). `.grok/` folders load only when **Include Third-Party Plugins, Skills, and Other Configs** is on.
- **Terminal UI:** `.grok/agents/` and `~/.grok/agents/` (separate from `.cursor/agents/` for the TUI). (https://cursor.com/docs/context/subagents)
- Built-in subagents (Agents Window): `explore`, `browser`. (same)

### Format & schema
Markdown with YAML frontmatter + body prompt. (https://cursor.com/docs/context/subagents)

| Field | Type | Required | Default | Meaning |
|---|---|---|---|---|
| `name` | string | no | derived from filename | Display name/identifier; lowercase letters + hyphens. |
| `description` | string | no | — | Shown in Task tool hints; drives delegation. |
| `model` | string | no | `inherit` | `inherit` or specific model ID (e.g. `composer-2.5`, `claude-opus-5`), optional params in brackets: `id[fast=false]`, `[effort=high]`, `[context=300k]`, comma-combined. |
| `readonly` | boolean | no | `false` | `true` = restricted write permissions (no file edits, no state-changing shell commands). |
| `is_background` | boolean | no | `false` | `true` = runs in background without blocking parent. |

### Minimal real example
From https://cursor.com/docs/context/subagents:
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
- Automatic delegation (based on task + descriptions), explicit `/name` (e.g. `/security-auditor review the payment module`) or natural-language mention; parallel Task calls; optional isolated worktree per subagent; resumable by agent ID; nesting allowed within a limit (since 2.5: main + direct subagents can launch, grandchildren cannot); subagents inherit parent tools incl. MCP. Background subagents write output under `~/.cursor/subagents/`. (https://cursor.com/docs/context/subagents)
- No documented `tools` allowlist field (unlike Copilot/Claude); only `readonly` boolean. Argument placeholders: none.

---

## Artifact kind 6 — MCP server config

### Locations
- **Project:** `.cursor/mcp.json`; **Global:** `~/.cursor/mcp.json` (editor and Grok Build TUI). Hosted Cloud Agents do **not** read `~/.cursor/mcp.json` (they use servers configured in the web app + team servers); self-hosted workers read command/loopback servers from their own `~/.cursor/mcp.json`. (https://cursor.com/docs/context/mcp, https://cursor.com/docs/customize-cursor.md)
- **Terminal UI:** configures servers in `[mcp_servers]` in `config.toml` + `grok mcp add`; also reads `.cursor/mcp.json` for compatibility. (https://cursor.com/docs/context/mcp)
- **Plugins:** `mcp.json` at plugin root; plugin servers shown as `plugin-<plugin>-<server>`. (https://cursor.com/docs/reference/plugins.md)

### Schema (`mcpServers` top-level map)
(https://cursor.com/docs/context/mcp)
- **Stdio:** `type` (`"stdio"`, listed required in table though examples omit it), `command` (string, required), `args` (string[]), `env` (object), `envFile` (string; stdio only).
- **Remote (HTTP/SSE):** `url` (string), `headers` (object), optional static OAuth `auth` object: `CLIENT_ID` (string, required), `CLIENT_SECRET` (string, optional), `scopes` (string[]).
- Supported transports: `stdio`, `SSE`, `Streamable HTTP`. OAuth: PKCE authorization-code, dynamic client registration or static `CLIENT_ID`; fixed redirect URLs `https://www.cursor.com/agents/mcp/oauth/callback` (web/Agents) and `http://localhost:8787/callback` (desktop).
- **Interpolation** in `command`, `args`, `env`, `url`, `headers`: `${env:NAME}`, `${userHome}`, `${workspaceFolder}`, `${workspaceFolderBasename}`, `${pathSeparator}`, `${/}`. Not in `auth`? Docs say auth values support same interpolation (example uses `${env:MCP_CLIENT_ID}`).
- No `tools` allowlist in `mcp.json`; tool approval is default-on (permissions handled via Run Modes / `permissions.json` `mcpAllowlist`).

### Minimal real examples
(https://cursor.com/docs/context/mcp)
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

---

## Artifact kind 7 — Hooks (`.cursor/hooks.json`)

### Locations & precedence (Agents Window)
(https://cursor.com/docs/hooks.md)
- **Project:** `<project-root>/.cursor/hooks.json` (runs in trusted workspaces; used by Cloud Agents).
- **User:** `~/.cursor/hooks.json` (runs from `~/.cursor/`; not available in hosted Cloud Agents).
- **Team:** configured in web dashboard (Enterprise), synced.
- **Enterprise/MDM:** macOS `/Library/Application Support/Cursor/hooks.json`; Linux/WSL `/etc/cursor/hooks.json`; Windows `C:\ProgramData\Cursor\hooks.json`.
- **Plugins:** `hooks/hooks.json` in plugin (command hooks only; run from plugin install dir, `CURSOR_PLUGIN_ROOT`).
- Precedence high → low: **Enterprise → Team → Project → User**, then plugins. All matching hooks from all sources run; responses merged: permission `deny` > `ask` > `allow`; `user_message`/`agent_message` concatenated; for other fields like `followup_message`, "last response wins … a lower-priority source overrides a higher-priority one" (as written in docs).
- Cloud Agents: repo `.cursor/hooks.json` + Enterprise team/enterprise hooks; supported events: `beforeShellExecution`, `afterShellExecution`, `beforeReadFile`, `afterFileEdit`, `preToolUse`, `postToolUse`, `postToolUseFailure`, `subagentStart`, `subagentStop`, `beforeSubmitPrompt`, `preCompact`, `afterAgentResponse`, `afterAgentThought`, `stop`; **not** `sessionStart`/`sessionEnd`/`beforeMCPExecution`/`afterMCPExecution`/Tab/`workspaceOpen`; **command hooks only** (no prompt hooks).

### Format & schema
Top-level: `version` (number, required, positive integer, use `1`), `hooks` (object mapping event name → array of hook definitions). (https://cursor.com/docs/hooks.md)

Per-script fields:

| Field | Type | Default | Meaning |
|---|---|---|---|
| `command` | string | required (for command hooks) | Shell string, absolute, or relative path. Project hooks run from project root (use `.cursor/hooks/x.sh`); user hooks run from `~/.cursor/` (use `./hooks/x.sh`). |
| `type` | `"command"` \| `"prompt"` | `"command"` | Execution type. |
| `timeout` | number (seconds) | platform default (prompt examples use `10`/`30`) | Execution timeout. |
| `loop_limit` | number \| null | `5` | For `stop`/`subagentStop`; `null` = no limit. |
| `failClosed` | boolean | `false` | If `true`, crashes/timeouts/non-zero exits/no output block the action. Permission hooks block on invalid JSON/invalid response even when false. |
| `matcher` | string (regex; `""` or `"*"` matches all) | — | Filters when hook runs (see below). |
| `prompt` | string | — | For `type: "prompt"`: natural-language condition evaluated by a fast LLM; returns `{ ok: boolean, reason?: string }`; `$ARGUMENTS` replaced by hook input JSON (auto-appended if absent); optional `model` field overrides model (listed in "Hook types" features). |

Events:
- **Agent hooks:** `sessionStart`, `sessionEnd`, `preToolUse`, `postToolUse`, `postToolUseFailure`, `subagentStart`, `subagentStop`, `beforeShellExecution`, `afterShellExecution`, `beforeMCPExecution`, `afterMCPExecution`, `beforeReadFile`, `afterFileEdit`, `beforeSubmitPrompt`, `preCompact`, `stop`, `afterAgentResponse`, `afterAgentThought`.
- **Tab hooks:** `beforeTabFileRead`, `afterTabFileEdit`.
- **App lifecycle:** `workspaceOpen`. (https://cursor.com/docs/hooks.md)

Matchers: `preToolUse`/`postToolUse`/`postToolUseFailure` by tool type (`Shell`, `Read`, `Write`, `Grep`, `Delete`, `Task`, `MCP:<tool_name>`); `subagentStart`/`subagentStop` by subagent type (`generalPurpose`, `explore`, `shell`); `beforeShellExecution`/`afterShellExecution` by full shell command text; `beforeReadFile`→`Read`; `afterFileEdit`→`Write`; `beforeTabFileRead`→`TabRead`; `afterTabFileEdit`→`TabWrite`; `beforeSubmitPrompt`→`UserPromptSubmit`; `stop`→`Stop`; `afterAgentResponse`→`AgentResponse`; `afterAgentThought`→`AgentThought`. (same)

### Minimal real example
From https://cursor.com/docs/hooks.md:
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

### I/O & exit codes
- Command hooks: JSON on stdin, final JSON on stdout. Common input: `conversation_id`, `generation_id`, `model`, `model_id?`, `model_params?`, `hook_event_name`, `cursor_version`, `workspace_roots` (string[]), `user_email` (string|null), `transcript_path` (string|null), plus event fields (`tool_name`, `tool_input`, `tool_use_id`, `cwd` for preToolUse; `command`, `cwd`, `sandbox` for beforeShellExecution; `file_path`, `content`, `attachments` for beforeReadFile; `file_path`, `edits` for afterFileEdit; `prompt`, `attachments` for beforeSubmitPrompt; `tool_name`, `tool_input`, `mcp_server_name` (+`url`/`mcp_server_url` or `command`) for beforeMCPExecution; etc.). (https://cursor.com/docs/hooks.md)
- Outputs: `preToolUse`: `permission` (`allow`|`deny`; `ask` accepted by schema but not enforced today), `user_message`, `agent_message`, `updated_input`; `postToolUse`: `updated_mcp_tool_output`, `additional_context`; `beforeShellExecution`/`beforeMCPExecution`: `permission` (`allow`|`deny`|`ask`), `user_message`, `agent_message`; `beforeSubmitPrompt`: `continue` (bool), `user_message`; `stop`: `followup_message`; `subagentStop`: `followup_message`; `beforeReadFile`: `permission`, `user_message`. (same)
- Exit codes: `0` = success, parse JSON (for permission hooks invalid JSON/schema mismatch **blocks**); `2` = block action (`permission: "deny"`); other = hook failed, **fail-open** by default (unless `failClosed: true`). (same)
- Hooks config files are watched/reloaded automatically. (same)
- **Terminal UI hooks differ:** many `*.json` files under `<project>/.grok/hooks/` and `~/.grok/hooks/`; PascalCase event names (`PreToolUse`, `UserPromptSubmit`); only `PreToolUse`/`UserPromptSubmit` block; default timeout 5 s; malformed response allows action unless `failClosed: true`; project hooks require `/hooks-trust`. (https://cursor.com/docs/hooks.md "How hooks differ on the two surfaces")
- **Third-party hook compatibility:** Cursor docs page `/docs/agent/third-party-hooks` covers loading hooks from tools like Claude Code; compatibility is partial (see surface table in hooks page: `loop_limit` default 5 for Grok Build hooks, `null` for Claude Code hooks). (https://cursor.com/docs/agent/third-party-hooks per search index; referenced from hooks.md)

---

## Artifact kind 8 — Permissions / settings

### Agents Window: `permissions.json`
Locations: `~/.cursor/permissions.json` (per-user) and `<workspace>/.cursor/permissions.json` (per-repo). Both optional; when both exist, arrays in every field are **concatenated** (not replaced). JSONC (comments) supported; re-read on change. (https://cursor.com/docs/reference/permissions)

| Field | Type | Meaning |
|---|---|---|
| `mcpAllowlist` | string[] | MCP tools allowed without approval. Entries `server:tool`, case-insensitive, `*` wildcards (`my-server:*`, `*:my_tool`, `*:*`, `my-server:list_*`). Entries without `:` ignored. When set, **overrides** the in-app MCP allowlist. |
| `terminalAllowlist` | string[] | Terminal commands allowed without approval. Prefix matching, case-sensitive (`git` matches `git status`; `git status`; `npm:install*` base + args glob). Overrides in-app terminal allowlist. |
| `autoRun` | object | `allow_instructions` (string[]) and `block_instructions` (string[]): natural-language hints steering the Auto-review mode LLM classifier. Only consulted in Auto-review mode; not enforcement. |

- Precedence: team admin (dashboard) > `permissions.json` (per-user ∪ per-repo) > IDE settings UI. Empty array after concatenation = empty allowlist (no fallback to IDE). Only takes effect when Run Modes enabled (**Auto-review**, **Allowlist**, or **Run Everything**; "Ask Every Time" deprecated before Grok Build 3.5). Not a security boundary. (https://cursor.com/docs/reference/permissions)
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
- **Deny lists do not exist in `permissions.json`** (allowlists + classifier steering only). Blocking is done with hooks (`beforeShellExecution`, `beforeMCPExecution`, `beforeReadFile`, `preToolUse`) or Run Mode controls. (https://cursor.com/docs/reference/permissions, https://cursor.com/docs/hooks.md)

### Terminal UI (`grok`) permissions
From https://cursor.com/docs/cli/reference/permissions (page currently titled "Permissions / Features / Terminal UI"):
- Modes: **Ask** (default when auto unavailable), **Auto** (default in Terminal UI; classifier auto-approves safe tools, dangerous may prompt; deny rules and hooks still apply), **Always-approve** (`--always-approve`, `/always-approve`).
- User config (`~/.grok/config.toml` or managed; not project `.grok/config.toml`): `[ui] permission_mode = "auto" | "ask" | "always-approve"` (legacy `approval_mode`, `yolo = true` still work; `permission_mode` wins).
- Allow/deny rules in `[permission]` `rules = [ { action = "allow", tool = "bash", pattern = "git *" }, { action = "allow", tool = "read" }, { action = "deny", tool = "bash", pattern = "rm -rf *" } ]`; filters include `Bash`, `Edit`, `Read`, `Grep`, `MCPTool`, `WebFetch`, `WebSearch`; `--allow`/`--deny` CLI flags; `deny` always wins over `allow`.
- **Legacy Cursor CLI format (still referenced in search-indexed Cursor docs, but the live URL now shows Terminal UI docs → status UNVERIFIED):** `~/.cursor/cli-config.json` (global) and `<project>/.cursor/cli.json` (project) with `{ "permissions": { "allow": ["Shell(ls)", "Shell(git)", "Read(src/**/*.ts)", "Write(package.json)", "WebFetch(docs.github.com)", "Mcp(datadog:*)"], "deny": ["Shell(rm)", "Read(.env*)", "Write(**/*.key)", "WebFetch(malicious-site.com)"] } }`. Permission token families: `Shell(commandBase)`, `Read(glob)`, `Write(glob)`, `WebFetch(host)`, `Mcp(server:*)`. (https://cursor.com/docs/cli/reference/permissions per search index; old page text)

### Other settings-ish files
- `.cursor/BUGBOT.md` (Bugbot review rules; see kind 2). (https://cursor.com/docs/bugbot)
- `.cursorignore` / `.cursorindexingignore` ignore files (changelog 0.46/0.47); `.cursor/rules` not applied to Tab or Bugbot. (https://cursor.com/changelog, https://cursor.com/docs/context/rules)

---

## Artifact kind 9 — Plugins / extensions bundles

### Formats
(https://cursor.com/docs/reference/plugins.md)
1. **Agent Plugins (open standard):** root `plugin.json` manifest; portable components `skills/<name>/SKILL.md` and `mcp.json`. Cursor does **not** expand standard `${PLUGIN_ROOT}`/`${PLUGIN_DATA}` in `mcp.json`; use `${CURSOR_PLUGIN_ROOT}`.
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
(https://cursor.com/docs/reference/plugins.md)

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
| `variables` | object (JSON Schema) | no | Declares variable **names** (e.g. `API_TOKEN`) substituted as `${VAR}` in config (e.g. `mcp.json`); values set by users/team admins in dashboard `Plugins → Configure`. Top level must be `{ "type":"object", "properties": {...} }`; limited JSON Schema keywords. |

Automatic discovery when manifest doesn't specify paths: `skills/` (each subdir with `SKILL.md`), `rules/` (all `.md`, `.mdc`, `.markdown`), `agents/` (all `.md`, `.mdc`, `.markdown`), `commands/` (all `.md`, `.mdc`, `.markdown`, `.txt`), `hooks/hooks.json`, `mcp.json`, root `SKILL.md` (single-skill plugin only if no `skills/` and no manifest `skills`). Specifying a manifest field **replaces** folder discovery for that component. (https://cursor.com/docs/reference/plugins.md)
- Plugin MCP expansion: `${CURSOR_PLUGIN_ROOT}` and `${CLAUDE_PLUGIN_ROOT}` expanded in `command`, `args`, `env` values, `cwd`. (same)
- Plugin variables example: `mcp.json` header `"Authorization": "Bearer ${API_TOKEN}"` + `variables` schema in `plugin.json` (same).
- Component formats inside plugins: rules `.mdc` with `description`/`alwaysApply`/`globs`; skills frontmatter `name`/`description`; agents `name`/`description`; commands `name`/`description`; hooks `hooks/hooks.json` events list (plugin hook `hooks.json` example omits `version`). (same)

### Marketplace
`.cursor-plugin/marketplace.json` at repo root (required for importing a repo as marketplace/plugin; marketplace file must be ≤10 MB): (https://cursor.com/docs/reference/plugins.md)

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string | yes | Marketplace id (kebab-case). |
| `owner` | object | yes | `{name (required), email?}`. |
| `plugins` | array | yes | Plugin entries. |
| `metadata` | object | no | `description`, `version`, `pluginRoot` (prefix for sources). |

Plugin entry: `name` (required), `source` (required; path or object with `path`/options), `description`, `version`, `author`, `homepage`, `repository`, `license`, `keywords`, `logo`, `category`, `tags`, `skills`, `rules`, `agents`, `commands`, `hooks`, `mcpServers`, `variables` (manifest values take precedence when merged with per-plugin manifest). Resolution: looks for `<source>/.cursor-plugin/plugin.json`, merges marketplace entry + plugin manifest, then component discovery in the plugin dir. (same)

- Local plugins: `~/.cursor/plugins/local/` (if local plugin imports allowed; editor/legacy CLI/self-hosted worker; not hosted Cloud Agent). (https://cursor.com/docs/customize-cursor.md)
- Terminal UI: `[plugins]` section of `config.toml` (separate surface config). (https://cursor.com/docs/reference/plugins.md)
- Plugin MCP servers appear in approval prompts as `plugin-<plugin>-<server>`. (same)
- Extension API (`vscode.cursor.mcp.registerServer()`, plugin paths without manifest via auto-discovery) exists for programmatic MCP registration. (https://cursor.com/docs/context/mcp, https://cursor.com/docs/extension-api per search index)

---

## Tool names / model names referenced inside artifacts

- **Rules / skills / commands / AGENTS.md:** natural-language references only; no documented `allowed-tools` or tool allowlist frontmatter for rules, skills, or commands. Tool mentions in prose are advisory.
- **Subagents:** no tool names; only `readonly: true` restricts writes/state-changing shell. Models: `inherit` or model IDs like `composer-2.5`, `claude-opus-5` with `[fast=false]`, `[effort=high]`, `[context=300k]`. (https://cursor.com/docs/context/subagents)
- **Hooks tool identifiers:** `Shell`, `Read`, `Write`, `Grep`, `Delete`, `Task`, MCP tools as `MCP:<tool_name>`; subagent types `generalPurpose`, `explore`, `shell`; `preToolUse` payload uses `tool_name` in those families. (https://cursor.com/docs/hooks.md)
- **Permissions tokens:** Agents Window `permissions.json`: `server:tool` MCP allowlist patterns; terminal prefix commands (`git`, `npm:install*`). Terminal UI rules: `tool = "bash"|"read"|...`, filters `Bash`, `Edit`, `Read`, `Grep`, `MCPTool`, `WebFetch`, `WebSearch`. Legacy CLI tokens: `Shell(...)`, `Read(...)`, `Write(...)`, `WebFetch(...)`, `Mcp(...)`. (https://cursor.com/docs/reference/permissions, https://cursor.com/docs/cli/reference/permissions)
- **Hook config output fields** use `permission`, not `allowed-tools` etc.

---

## Conversion notes (lossy points)

### Converting INTO Cursor / Grok Build
- **Instructions:** emit `AGENTS.md` (root; nested for directory scoping) because both Agents Window and Terminal UI read it — best portability. `CLAUDE.md` also works (always applied). Do **not** emit `.cursorrules`. Account-level User Rules/Team Rules are UI/server-side and cannot be written by a file converter (flag as manual step).
- **Scoped rules:** map source rule types → `.cursor/rules/<name>.mdc`:
  - always-on → `alwaysApply: true`.
  - glob/path-scoped (Copilot `applyTo`, Claude `paths`) → `globs: "<comma-separated>"`, `alwaysApply: false`.
  - agent-requested/model-decided → `description: ...`, `alwaysApply: false`, no `globs`.
  - manual/@-mention only → `alwaysApply: false` with no description/globs.
  - Description-only constraints from Gemini/commands → consider a skill (on-demand) rather than a rule, or make it agent-requested.
  - Globs are comma-separated strings; convert YAML arrays to comma-separated string for rules (plugins reference also allows array, rules doc shows comma-separated). Terminal UI ignores `.mdc`: duplicate as `.grok/rules/<name>.md` (plain content, loaded every session) or move content to `AGENTS.md` if TUI users matter. `RULE.md` folders: don't emit; convert to `.mdc`.
  - External file references: replace inline imports/`@import` with plain `@path` pointers (contents are not inlined; agent reads on demand) or paste critical content into rule body.
- **Skills:** keep `name`, `description`; add Cursor-only `paths` (from Copilot/Gemini none; from rules globs if converting rule→skill) — optional. `disable-model-invocation: true` for slash-only commands (matches Cursor's `/migrate-to-skills` convention). Strip `allowed-tools`, `argument-hint`, `context: fork`, `user-invocable` (Cursor has no equivalent; model always can load unless `disable-model-invocation`), `license` (ignored/unsupported; not in documented schema), `metadata` only if needed. Folder name must equal `name`.
- **Commands:** emit `.cursor/commands/<name>.md` (body-only or `name`+`description` frontmatter). There is **no documented argument placeholder / shell injection / file injection / model/tools/agent selection** — Gemini `{{args}}`/`!{}`/`@{}` and Copilot `${input:x}`/`${selection}`/`argument-hint`/`agent`/`model`/`tools` are all lost (dynamic prompt content becomes static instructions telling the agent what to do). Better: convert to a skill (`SKILL.md`) when the workflow needs assets/scripts or explicit-only invocation, consistent with `/migrate-to-skills`. Note Cursor commands are "in beta".
- **Subagents:** emit `.cursor/agents/<name>.md`: map `name`, `description`, body, `model` (`inherit` or Cursor model ID; `[params]` supported). Copilot `tools` allowlist → Cursor only has `readonly`: if source restricts to read/search, set `readonly: true`; otherwise **drop tool restriction** (lossy). `is_background` has no Copilot/Gemini equivalent. `argument-hint`/`handoffs`/`skills`/`mcp-servers`/`hooks`/`user-invocable`/`disable-model-invocation`/`model-policy`/`reasoning-effort`/`include-custom-instructions` have no Cursor subagent field. Subagents aren't loaded from `~/.cursor/agents/` by legacy CLI or hosted Cloud Agents; commit project `.cursor/agents/`.
- **MCP:** emit `.cursor/mcp.json` or `~/.cursor/mcp.json` with `mcpServers`. Drop `type: "local"|"stdio"` (inferred from `command`; `type` is documented for stdio but examples omit it). Map Copilot/Claude `type: "http"` → `url` + headers (Cursor infers transport from `url` vs `command`; no separate `httpUrl`). `tools` allowlist → dropped; approximate with `permissions.json` `mcpAllowlist` entries `server:tool`/`server:*`. `${NAME}`/`${VAR}` from Copilot → `${env:NAME}`; `${workspaceFolder}`/`${userHome}` are supported natively (keep); Gemini `$VAR`/`${VAR}` → `${env:VAR}`. `oauthClientId` → `auth.CLIENT_ID`. `type: "sse"` → `url`. `envFile` supported (stdio only) — Copilot doesn't have it. Hosted Cloud Agents ignore `~/.cursor/mcp.json` (must configure in web app) — lossy for user-scope configs.
- **Hooks:** emit `.cursor/hooks.json` with `version: 1` and `hooks` map (event → array of `{command, timeout, matcher, ...}`). Map events: Copilot `preToolUse`→`preToolUse` (matcher e.g. `Shell|Read|Write`; Cursor `matcher` semantics differ from Copilot's regex/token rules — verify), `postToolUse`→`postToolUse`, `postToolUseFailure`→`postToolUseFailure`, `subagentStart`/`subagentStop` same, `sessionStart`/`sessionEnd` same, `agentStop`→`stop`, `preCompact`→`preCompact`, `userPromptSubmitted`→`beforeSubmitPrompt`. Gemini `BeforeTool`→`preToolUse`, `AfterTool`→`postToolUse`, `BeforeAgent`→`beforeSubmitPrompt`, `AfterAgent`→`stop`, `SessionStart`/`SessionEnd` same, `PreCompress`→`preCompact`; Gemini `BeforeModel`/`AfterModel`/`BeforeToolSelection`/`Notification` have **no Cursor equivalent**. Rewrite scripts to Cursor I/O (stdin JSON with snake_case fields, e.g. `hook_event_name`, `tool_name`, `tool_input`, `command`, `file_path`, `edits`, `prompt`; stdout JSON with `permission`/`user_message`/`agent_message`/`updated_input`/`additional_context`/`continue`/`followup_message`). Exit codes: `2` blocks; other non-zero fail-open unless `failClosed: true`; permission hooks block on invalid JSON/schema. Cursor-only `type: "prompt"` LLM hooks can't be represented in Copilot (except prompt hooks on sessionStart, CLI) or Gemini (command-only). Project hooks run from project root — adjust relative paths (`.cursor/hooks/x.sh`). Copilot `ask` permission is not enforced for Cursor `preToolUse` (accepted by schema, not enforced per docs) — lossy; use `beforeShellExecution`/`beforeMCPExecution` for allow/deny/ask. Tab hooks (`beforeTabFileRead`, `afterTabFileEdit`) and `workspaceOpen` are Cursor-specific.
- **Permissions:** `permissions.json` has allowlists + `autoRun` classifier hints only. Source deny rules (Gemini policy, Cursor legacy CLI deny, Copilot hook denies) cannot be expressed as denies here → convert denies to hooks or drop with warning. Source `allowed-tools`/tool allowlists → `mcpAllowlist` for MCP parts; terminal commands → `terminalAllowlist`; Gemini `allow` policy rules → allowlist entries; `ask_user`/ask semantics have no permissions.json analog (Run Modes govern). `autoRun` has no equivalent in Copilot/Gemini. Terminal UI uses its own `config.toml` `[permission]` rules — separate from `permissions.json`; `~/.cursor/cli.json` legacy token syntax is deprecated/changed in current docs.
- **Plugins/extensions:** create `.cursor-plugin/plugin.json` + component dirs (`rules/*.mdc`, `skills/<name>/SKILL.md`, `agents/*.md`, `commands/*.md`, `hooks/hooks.json`, `mcp.json`) or Agent Plugin (only skills + mcp portable). Gemini extension (`gemini-extension.json`, commands TOML, GEMINI.md context, policies, themes) → rewrite: TOML commands → `.cursor/commands/*.md`; extension GEMINI.md → rule with `alwaysApply: true` or AGENTS.md content; policies → hooks/permissions.json (lossy); extension settings/themes/`migratedTo`/`plan` dropped. Copilot plugin → skills/MCP direct, agents `.agent.md`→Cursor agents (lossy fields), commands → Cursor commands, hooks rewrite, rules/components unknown in Copilot map to `rules/`. Marketplaces differ (`.cursor-plugin/marketplace.json` with `owner`/`plugins`/`metadata`).

### Converting FROM Cursor / Grok Build
- `.mdc` rules: `alwaysApply: true` → Copilot `copilot-instructions.md`/AGENTS.md or instructions with `applyTo: "**"`; `globs` → `.instructions.md` `applyTo` (comma-separated) or Gemini nested GEMINI.md/skill (no globs); `description`-only (agent-requested) → Copilot has no direct equivalent (use a skill or always-on) / Gemini skill; manual-only → Gemini skill / Copilot skill with `disable-model-invocation` or prompt file (Local). Glob and alwaysApply mapping is clean for Copilot; agent-requested/manual are lossy everywhere except skills.
- Rules `@file` pointers: targets without read-on-demand semantics (Gemini `@import` inlines; Copilot `@` imports only in CLI for specific files) may need content pasted or converted to markdown links.
- `RULE.md` folder inputs (if encountered) → normalize to `.mdc` (or target harness format); legacy `.cursorrules` → always-on instructions.
- Skills: mostly portable (`SKILL.md` open standard). Drop `paths` / `globs` / `icon` / `color` / `metadata` for Copilot & Gemini (Copilot has no `paths`; description must carry scope). `disable-model-invocation` → Copilot (`disable-model-invocation`) and partially Gemini (not documented → lossy). `paths` could be converted to Copilot `applyTo` instructions only if the skill is really static rules.
- Subagents: `readonly: true` → Copilot tools list without edit/execute (or Gemini tools limited to read/grep); `is_background` dropped; `model` params `[effort=...]` may map to Copilot `reasoning-effort` / `model-policy` (lossy); Cursor has no `tools` allowlist to export. No `model-policy`/`handoffs`/`skills`/`allowed-tools`.
- Commands: `.cursor/commands/*.md` → Copilot prompt files (`.prompt.md`, Local-only) or skills (recommended); Gemini TOML commands (`prompt` = body, `description` = frontmatter description). No placeholders to translate. Cursor plugin commands `.mdc/.txt` should be normalized to `.md`.
- MCP: `.cursor/mcp.json` → Copilot `.mcp.json`/`mcp-config.json` with `type: "stdio"` for command entries / `"http"` for `url` entries, `tools: ["*"]` added (Cursor has no per-tool allowlist in mcp.json; if source `permissions.json` `mcpAllowlist` exists, translate to `tools` list as closely as possible); `${env:NAME}` → `${NAME}`; `${workspaceFolder}`/`${userHome}` → literal paths or env (not supported in Copilot portable schema — lossy); `auth.CLIENT_ID` → `oauthClientId`; `auth.CLIENT_SECRET`/`scopes` dropped (Copilot handles OAuth dynamically). → Gemini: command → stdio; url → `httpUrl` (Streamable HTTP) or `url` if SSE; `${env:NAME}` → `${NAME}` or `$NAME`; `${workspaceFolder}` not a Gemini variable (lossy; use literal or `${extensionPath}` inside extensions); drop `auth` (use `oauth` object fields, e.g. `enabled`, `clientId`, `scopes`).
- Hooks: rewrite to target contract (Copilot camelCase + top-level `permissionDecision`/`additionalContext`; Gemini PascalCase + nested `{matcher, hooks:[...]}` and `decision`/`reason`/`hookSpecificOutput.*`). Event mapping: `beforeShellExecution` → Copilot `preToolUse` (tool bash) / Gemini `BeforeTool` matcher `run_shell_command`; `afterFileEdit` → Copilot `postToolUse` (edit tools) / Gemini `AfterTool` matcher `write_file|replace`; `beforeMCPExecution` → Copilot `preToolUse`/`permissionRequest` / Gemini `BeforeTool` matcher `mcp_*`; `beforeReadFile` → Copilot `preToolUse` (read) / Gemini `BeforeTool` matcher `read_file|read_many_files`; `beforeSubmitPrompt` → Copilot `userPromptSubmitted` / Gemini `BeforeAgent`; `stop` → Copilot `agentStop` / Gemini `AfterAgent`; `sessionStart`/`sessionEnd`/`preCompact`/`subagentStart`/`subagentStop` direct. Cursor-only events with no target: Tab hooks, `workspaceOpen`, `afterAgentResponse`, `afterAgentThought` (Gemini has AfterModel/AfterAgent retry; approximate), prompt-type hooks (LLM-evaluated) → no Copilot/Gemini equivalent (lossy; rewrite as command script or drop). `loop_limit`, `failClosed` semantics may not map. Payload fields differ (`conversation_id` vs `sessionId`/`session_id`, `tool_name` etc.); scripts need rewriting.
- `permissions.json`: allowlists → Gemini policy `allow` rules (`commandPrefix`, `argsPattern` RE2 for terminal patterns like `npm:install*`; `mcpName` + `toolName` for MCP) or Copilot `tools` allowlist / hooks; `autoRun` classifier instructions dropped (no equivalent). Deny rules don't exist in Cursor permissions.json; hooks must be inspected for deny logic.
- User Rules / Team Rules / hosted Cloud Agent MCP config are server-side, not files → not exportable.
- Plugins: Grok Build `.cursor-plugin` bundles → Copilot plugin (legacy/Agent Plugins) or Gemini extension; `variables` schema has no Gemini equivalent (drops to literal/env), Copilot plugin has no variables schema in fetched docs (plugin `mcpServers` inline / env refs; **UNVERIFIED**); marketplace `.cursor-plugin/marketplace.json` → `.github/plugin/marketplace.json` (Copilot) or none (Gemini).
