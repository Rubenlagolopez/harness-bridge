# Harness Research: Cursor

Research-only reference for harness-bridge conversion. Compiled from official
cursor.com/docs pages (Agents Window surface), current as of late 2026. Every
claim is cited to an official URL; anything not confirmed by official docs is
marked **UNVERIFIED**.

> **Naming note (late 2026):** Cursor docs pages now reference "Grok Build" as
> the product/brand name in several places (e.g. "Grok Build supports four
> types of rules", Terminal UI binary `xai-grok-shell`). The docs URLs remain
> `cursor.com/docs/*`. Third-party sources also describe a Nov 30, 2026
> rebrand; treating the rebrand itself as **UNVERIFIED** (official docs use
> both names interchangeably without a changelog citation in the pages
> consulted).

## Overview & doc URLs consulted

| Topic | URL |
| --- | --- |
| Rules | https://cursor.com/docs/rules |
| Rules (legacy docs) | https://docs.cursor.com/context/rules |
| Skills | https://cursor.com/docs/skills |
| Subagents | https://cursor.com/docs/subagents |
| MCP | https://cursor.com/docs/mcp |
| Hooks | https://cursor.com/docs/hooks |
| Third-party (Claude-format) hooks | https://cursor.com/docs/reference/third-party-hooks |
| Plugins reference | https://cursor.com/docs/reference/plugins |
| CLI usage (modes/commands) | https://cursor.com/docs/cli/using |
| Permissions | https://cursor.com/docs/permissions (linked from CLI docs) |
| Changelog (commands 1.6, modes removal 2.1, skills migration 2.4) | https://cursor.com/changelog |
| Terminal UI rules / AGENTS.md | https://cursor.com/build/features/project-rules (linked from /docs/rules) |
| Terminal UI skills/plugins/marketplaces | https://cursor.com/build/features/skills-plugins-marketplaces (linked from /docs/skills) |
| Terminal UI MCP servers | https://cursor.com/build/features/mcp-servers (linked from /docs/mcp) |

---

## 1. Instruction / memory files

Cursor supports four rule types (official rules doc):
https://cursor.com/docs/rules

### File locations
- **Project:** `AGENTS.md` (agent instructions in Markdown, "simple
  alternative to .cursor/rules"); nested AGENTS.md files are supported.
  https://cursor.com/docs/rules
- **User/global:** User Rules — global to the environment, defined in
  settings, always applied. https://cursor.com/docs/rules
- **Team:** Team Rules — managed from the dashboard (Team and Enterprise
  plans). https://cursor.com/docs/rules
- **Memories:** automatically generated rules based on conversations.
  Storage location/file format: **UNVERIFIED** (not documented as a file
  artifact). https://docs.cursor.com/context/rules

### Filename conventions
- `AGENTS.md` (fixed name, plain Markdown, no frontmatter).
  https://cursor.com/docs/rules
- Terminal UI also reads `AGENTS.md` and rules from `.cursor/rules`.
  https://cursor.com/build/features/project-rules

### Format
- Plain Markdown; no frontmatter defined. https://cursor.com/docs/rules

### Precedence / merge
- The official rules page lists the four rule types but does **not** define a
  single explicit precedence order between AGENTS.md and `.cursor/rules` or
  Team Rules. **UNVERIFIED** (a "Team Rules precedence" claim exists only in
  third-party sources; not adopted here).
- Rule contents are included at the start of the model context when applied.
  https://cursor.com/docs/rules

### Size limits
- Not documented. **UNVERIFIED**

---

## 2. Scoped rules (`.mdc` project rules)

### File locations
- **Project:** `.cursor/rules/*.mdc` — version-controlled; subfolders are OK.
  https://cursor.com/docs/rules
- Plain `.md` files inside `.cursor/rules` are **ignored** (only `.mdc` is
  used). https://cursor.com/docs/rules (legacy rules doc confirms MDC format)
- **Legacy:** `.cursorrules` at repo root — still supported but **deprecated**;
  use Project Rules. https://docs.cursor.com/context/rules

### Filename conventions
- `<name>.mdc` inside `.cursor/rules/`.

### Format / frontmatter schema
MDC = Markdown with YAML frontmatter. Fields:

| Field | Type | Meaning |
| --- | --- | --- |
| `description` | string | Rule description; used for "Agent Requested" mode (model decides relevance) |
| `globs` | string / string[] | Path glob patterns for "Auto Attached" mode |
| `alwaysApply` | boolean | `true` = rule always applied ("Always" mode) |

https://cursor.com/docs/rules

### Apply modes (four)
1. **Always** — always applied (`alwaysApply: true`).
2. **Auto Attached** — applied when matching files are in context (`globs`).
3. **Agent Requested** — model invokes based on `description`.
4. **Manual** — invoked manually in chat.
https://cursor.com/docs/rules

### "Folder RULE.md format"
- **Not found in any official documentation.** No `RULE.md` folder convention
  exists in cursor.com/docs. Treat as **not supported / not found**.

### Precedence / merge
- Not explicitly documented for overlapping globs or rule-vs-AGENTS.md.
  **UNVERIFIED**

### Size limits
- Not documented. **UNVERIFIED**

---

## 3. Skills

### File locations
- **Project:** `.cursor/skills/<skill-name>/SKILL.md`; Cursor also reads
  `.claude/skills/` and `.agents/skills/` (compatibility).
  https://cursor.com/docs/skills
- **User/global:** user-level skills directory — exact path **UNVERIFIED**
  (the skills page fetched in this pass did not confirm a `~/.cursor/skills`
  path).

### Filename conventions
- Directory name = skill name; entry file `SKILL.md` (Agent Skills open
  standard). https://cursor.com/docs/skills

### Format / frontmatter schema
| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `name` | string | yes | Skill identifier |
| `description` | string | yes | When to use the skill |
| `disable-model-invocation` | boolean | no | `true` = manual-only skill (acts like a command; not auto-invoked by the model) |

https://cursor.com/docs/skills

- Skills are portable across agents supporting the Agent Skills standard and
  may bundle scripts/templates/resources loaded on demand.
  https://cursor.com/docs/skills
- Skills load resources on demand (progressive disclosure), keeping context
  usage efficient. https://cursor.com/docs/skills

### Invocation
- Auto-discovered at start; the agent decides when relevant based on
  `description`. https://cursor.com/docs/skills
- In the Terminal UI, user-invocable skills also appear as slash commands.
  https://cursor.com/docs/cli/using

### Argument placeholders
- None documented. **UNVERIFIED**

### Size limits
- Not documented. **UNVERIFIED**

### Migration note
- Custom commands are being migrated to skills; `/migrate-to-skills` exists
  (Cursor 2.4+). Skills with `disable-model-invocation: true` serve as manual
  commands. https://cursor.com/changelog (2.4 entry); https://cursor.com/docs/skills

---

## 4. Slash commands / prompt files / workflows

### File locations
- **Project:** `.cursor/commands/*.md`
- **User/global:** `~/.cursor/commands/`
- Introduced in Cursor 1.6; invoked via `/command-name`.
  https://cursor.com/changelog (1.6)

### Format
- Plain Markdown files; no documented frontmatter schema and **no documented
  argument-placeholder syntax**. **UNVERIFIED** for any placeholder support.

### Status / deprecation
- Commands are being superseded by skills (migration path
  `/migrate-to-skills`, Cursor 2.4+).
  https://cursor.com/changelog
- **Custom modes were removed in Cursor 2.1** — chat-mode-style artifacts are
  no longer supported. https://cursor.com/changelog (2.1)

### Precedence / merge
- Project vs user same-name precedence: **UNVERIFIED**.

### Size limits
- Not documented. **UNVERIFIED**

---

## 5. Subagents / custom agents / chat modes

### File locations (official table)
https://cursor.com/docs/subagents

| Type | Location | Scope |
| --- | --- | --- |
| Project subagents | `.cursor/agents/` | Current project only |
| Project subagents (Claude compat) | `.claude/agents/` | Current project only |
| Project subagents (Codex compat) | `.codex/agents/` | Current project only |
| User subagents | `~/.cursor/agents/` | User-level |

- User-level `.claude/agents/` / `.codex/agents/` compatibility paths:
  **UNVERIFIED** (table row truncated in fetch).

### Format / frontmatter schema
- YAML frontmatter with `name` and `description`, followed by the prompt body.
  (Official quick-start example: "Create a subagent file at
  .cursor/agents/verifier.md with YAML frontmatter (name, description)
  followed by the prompt.") https://cursor.com/docs/subagents
- Additional fields (`tools`, `model`, etc.): **UNVERIFIED** — not documented
  in the subagents page fetched.

### Invocation
- The agent automatically uses subagents when appropriate; custom subagents
  can also be created manually or by asking the agent.
  https://cursor.com/docs/subagents

### Chat modes
- **Removed** (custom modes removed in Cursor 2.1). Not supported.
  https://cursor.com/changelog (2.1)

### Size limits
- Not documented. **UNVERIFIED**

---

## 6. MCP server configuration

### File locations & formats
- **Agents Window:** servers are configured in `mcp.json` — project file
  `.cursor/mcp.json` is confirmed (Terminal UI reads `.cursor/mcp.json` for
  compatibility, so Agents Window servers are picked up there).
  https://cursor.com/docs/mcp
- **User-level `~/.cursor/mcp.json`:** **UNVERIFIED** (not confirmed in the
  page fetched).
- **Terminal UI:** `[mcp_servers]` sections in `config.toml`, managed via
  `grok mcp add`. https://cursor.com/docs/mcp (Terminal UI note) and
  https://cursor.com/build/features/mcp-servers

### Schema
- Standard MCP server definitions (`command`, `args`, `env`, `url`, etc.);
  servers may be written in any language that prints to `stdout` or serves
  HTTP. Exact field list per the docs: partially confirmed (`command`, `args`,
  `env`, `url`); full schema: **UNVERIFIED**. https://cursor.com/docs/mcp

### Plugins
- Plugins can bundle an `mcp.json`. https://cursor.com/docs/reference/plugins

### Tool naming
- MCP tool naming convention: **UNVERIFIED** (not documented in pages
  consulted).

---

## 7. Hooks

### File locations
- **Project:** `.cursor/hooks.json`
- **User/global:** `~/.cursor/hooks.json`
- **Enterprise/Team:** managed hook sources (enterprise/team paths).
- **Claude-format compatibility:** third-party (Claude-format) hooks are
  supported. https://cursor.com/docs/hooks
  https://cursor.com/docs/reference/third-party-hooks

### Priority / merge
- All matching hooks from every source run.
- Conflict priority: **Enterprise > Team > Project > User**, and for
  Claude-format hooks: Enterprise > Team > Project > User > Claude-local >
  Claude-project > Claude-user.
  https://cursor.com/docs/hooks
  https://cursor.com/docs/reference/third-party-hooks

### Events (partial, confirmed)
`sessionStart`, …, `afterAgentThought`, `beforeTabFileRead`,
`afterTabFileEdit`, `workspaceOpen`. Full event list: see
https://cursor.com/docs/hooks (fetched page truncated; intermediate events
**UNVERIFIED**).

### Behavior / schema fields
| Field | Meaning |
| --- | --- |
| `matcher` | Filters which tools/contexts a hook applies to |
| exit code `2` | Block the action |
| fail-open (default) | If a hook errors, execution continues |
| `failClosed: true` | Fail closed instead |

https://cursor.com/docs/hooks

### Size limits
- Not documented. **UNVERIFIED**

---

## 8. Permissions / settings

### Permission modes (CLI/TUI)
- Permission modes: **ask**, **auto**, **always-approve**.
  https://cursor.com/docs/cli/using
- Session modes (Shift+Tab cycle): Agent → Plan → Ask → Auto (when
  available) → Always-approve. https://cursor.com/docs/cli/using
- **Plan mode** gate: only Markdown files can be edited until approved; this
  file-edit gate is independent of the permission mode. In Ask mode, file
  edits/deletes and shell commands are refused (including for subagents); MCP
  tools are **not** restricted by Ask mode. https://cursor.com/docs/cli/using
- Permissions configuration doc: https://cursor.com/docs/permissions (linked
  from CLI docs; exact file-based schema **UNVERIFIED** in this pass).

### Settings artifacts
- User Rules are defined in settings (Cursor settings UI).
  https://cursor.com/docs/rules
- A file-based permission rules artifact (analogous to other harnesses'
  permission files): **UNVERIFIED / not found** in pages consulted.

### Size limits
- Not documented. **UNVERIFIED**

---

## 9. Plugins / extensions bundles

### Manifest
- `.cursor-plugin/plugin.json` — the plugin manifest.
  https://cursor.com/docs/reference/plugins

### Bundle contents
A plugin can bundle:
- rules
- skills
- agents
- commands
- `hooks.json`
- `mcp.json`

https://cursor.com/docs/reference/plugins

### Distribution
- Marketplaces exist for skills/plugins (Terminal UI: "Skills, plugins, and
  marketplaces"). https://cursor.com/build/features/skills-plugins-marketplaces

### Precedence / merge
- Plugin vs local artifact precedence: **UNVERIFIED** (hooks priority order is
  documented, see §7).

---

## Tool / model name mapping

- **Cursor tool names:** not fully documented publicly in the pages consulted.
  Hooks/permissions reference tool behavior, but a canonical tool-name list is
  **UNVERIFIED**.
- **MCP tool naming:** **UNVERIFIED**.
- **Models:** model selection is via the Cursor/Grok model picker; no
  per-artifact `model` frontmatter field is documented for rules/skills/
  commands (subagent `model` field **UNVERIFIED**).
  https://cursor.com/docs/cli/using

---

## Conversion notes (what is lossy)

1. **`.mdc` frontmatter (`description`/`globs`/`alwaysApply`)** maps well to
   Copilot `applyTo` instructions but has **no Gemini equivalent**; converting
   to GEMINI.md loses auto-attach scoping.
   https://cursor.com/docs/rules
2. **Four apply modes** (Always/Auto/Agent-Requested/Manual) have no direct
   counterparts in Gemini; Manual mode ≈ Gemini custom commands, Agent
   Requested ≈ skill descriptions. https://cursor.com/docs/rules
3. **Commands have no argument placeholders** — prompts using `${input:…}` or
   `{{args}}` convert lossily; and commands themselves are being migrated to
   skills. https://cursor.com/changelog
4. **Hooks schema is Cursor-specific** (matcher, exit-2 block, fail-open/
   `failClosed`, Enterprise>Team>Project>User priority); Claude-format hooks
   are accepted but other harness schemas must be rewritten.
   https://cursor.com/docs/hooks
5. **Plugin bundle manifest** (`.cursor-plugin/plugin.json`) differs from
   Gemini `gemini-extension.json` and VS Code agent plugins; bundle contents
   must be decomposed or re-manifested.
   https://cursor.com/docs/reference/plugins
6. **Subagent format is minimal** (only `name`/`description` documented);
   richer agent frontmatter from other harnesses (tools/model/etc.) has no
   documented Cursor fields — mark as lossy/advisory.
   https://cursor.com/docs/subagents
7. **MCP config split** between Agents Window `mcp.json` and Terminal UI
   `config.toml` `[mcp_servers]`; `.cursor/mcp.json` is the compatibility
   bridge. https://cursor.com/docs/mcp
8. **Deprecated/removed:** `.cursorrules` (deprecated), custom modes (removed
   2.1), `.chatmode`-style artifacts — avoid emitting.
   https://docs.cursor.com/context/rules ; https://cursor.com/changelog
9. **AGENTS.md is the common denominator** for plain instruction conversion
   across all three harnesses. https://cursor.com/docs/rules

---

## UNVERIFIED registry (this pass)

- Rules precedence order (AGENTS.md vs `.cursor/rules` vs Team Rules);
  Team Rules precedence (third-party only — not adopted).
- User-level skills path; full skills frontmatter beyond
  `name`/`description`/`disable-model-invocation`.
- Commands frontmatter and any argument-placeholder support.
- Subagent fields beyond `name`/`description`; user-level `.claude`/`.codex`
  agent compat paths.
- Full MCP schema; user-level `~/.cursor/mcp.json`.
- Full hooks event list; intermediate event names.
- File-based permissions schema.
- Plugin precedence vs local artifacts; marketplace install paths.
- Canonical Cursor tool-name list; model field support per artifact.
- The "Grok Build" rebrand details (docs use both names; third-party rebrand
  date not adopted as official).