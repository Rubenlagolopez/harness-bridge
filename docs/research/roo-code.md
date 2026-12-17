# Roo Code — Harness Research

*Researched 2026-12-17. Claims cite an official URL; anything not confirmed in official docs is marked **UNVERIFIED**.*

## Overview & doc URLs consulted

**Lifecycle status (must read):** Roo Code was **shut down on May 15, 2026**; the `RooCodeInc/Roo-Code` repository was archived on that date, docs pages are frozen ("Last updated on May 15, 2026"), and the README recommends community fork **ZooCode** and **Cline** as alternatives [R8]. Configuration formats below are those of the final release line (3.5x).

Roo Code is a VS Code extension (originally forked from Cline) built around **modes** (Code, Architect, Ask, Debug, Orchestrator + custom modes) with workspace `.roo/` and global `~/.roo/` configuration.

Reference keys:

- [R1] Custom Instructions (rules, AGENTS.md, loading order): https://docs.roocode.com/features/custom-instructions
- [R2] Custom Modes (`.roomodes`, `custom_modes.yaml`): https://docs.roocode.com/features/custom-modes (also https://docs.roocode.com/advanced-usage/custom-modes)
- [R3] Slash Commands: https://docs.roocode.com/features/slash-commands
- [R4] Skills: https://docs.roocode.com/features/skills
- [R5] MCP in Roo Code: https://docs.roocode.com/features/mcp/using-mcp-in-roo
- [R6] Roo Code Marketplace (install scopes/paths): https://docs.roocode.com/features/marketplace
- [R7] `.roomodes` JSON schema: https://github.com/RooCodeInc/Roo-Code/blob/main/schemas/roomodes.json
- [R8] Repository / shutdown notice: https://github.com/RooCodeInc/Roo-Code
- [R9] Roo Code docs site (frozen): https://docs.roocode.com/
- [R10] Changelog (v3.51.0 skills-as-slash-commands): https://github.com/RooCodeInc/Roo-Code/blob/main/CHANGELOG.md
- [R11] Custom storage path issue (global settings dir details): https://github.com/RooCodeInc/Roo-Code/issues/8122

---

## 1. Project / global instruction & memory files

### Locations

| Scope | Path | Format | Notes |
|---|---|---|---|
| Project (preferred) | `.roo/rules/` — any number of files (e.g. `01-general.md`, `02-coding-style.txt`) | Plain text / Markdown (no frontmatter defined) | Read recursively including subdirectories; appended in alphabetical order by filename (case-insensitive basename); per-file header `# Rules from {absolute path}:` [R1] |
| Project (fallback file) | `.roorules` at workspace root | Plain text / Markdown | Used only if `.roo/rules/` is missing or empty [R1] |
| Project (legacy fallback) | `.clinerules` at workspace root | Plain text / Markdown | Generic legacy fallback used only if no generic rules directory content was loaded [R1] |
| Project (standard) | `AGENTS.md` (or `AGENT.md` if `AGENTS.md` absent) at workspace root | Plain Markdown | Auto-loaded by default; header `# Agent Rules Standard (AGENTS.md):` [R1] |
| Global | `~/.roo/rules/` (Linux/macOS), `%USERPROFILE%\.roo\rules\` (Windows) | Plain text / Markdown | Applied to all projects [R1] |
| Global (standard) | Not documented — **not supported** officially (only workspace-root AGENTS.md is documented) [R1] | — | — |

- Rules are plain instructions; **no YAML frontmatter schema** is documented for Roo rule files [R1].
- **AGENTS.md toggle:** VS Code setting `roo-cline.useAgentRules` (default `true`) disables AGENTS.md loading [R1].
- **File filters:** cache/temp files are excluded (`.DS_Store`, `*.bak`, `*.cache`, `*.log`, `*.tmp`, `Thumbs.db`, etc.); empty/missing files skipped; symlinks supported (max depth 5) [R1].
- **No `@import` mechanism, no argument placeholders, no documented size limit** — **UNVERIFIED / not supported**.

### Exact combination order in the system prompt (from docs)

```text
====
USER'S CUSTOM INSTRUCTIONS
  Language Preference
  Global Instructions (Prompts tab)
  Mode-specific Instructions (Prompts tab for current mode)
  Rules:
    # Rules from rules-{modeSlug} directories:   (~/.roo/rules-{modeSlug}/ AND .roo/rules-{modeSlug}/)
    # Rules from .roorules-{modeSlug}:           (only if no mode-specific directory has files)
    # Rules from .rooignore:                     (if applicable)
    # Agent Rules Standard (AGENTS.md):          (workspace root AGENTS.md / AGENT.md)
    # Rules from rules directories:              (~/.roo/rules/ AND .roo/rules/)
    # Rules from .roorules:                      (only if no general rules directory has files)
====
```
(source: [R1])

### Merge / precedence

- Global rules load first, then project rules; **workspace rules take precedence over global rules when they conflict** [R1].
- Both global (`~/.roo/`) and workspace (`.roo/`) directories are aggregated (not either-or); mode-specific rules appear before general rules and complement rather than replace them [R1].
- Directory-based rules take precedence over file-based fallbacks only for choosing the method (if dir exists and has files, the fallback file for that same level is ignored) [R1].

### Minimal real example

```markdown
# Global Coding Standards

1. Always use TypeScript for new projects
2. Write unit tests for all new functions
3. Use descriptive variable names
4. Add JSDoc comments for public APIs
```
(source: [R1], `~/.roo/rules/coding-standards.md`)

---

## 2. Scoped / conditional rules

Roo Code has **no frontmatter-conditional rules** (no `paths:` / `globs:` / `alwaysApply`). Scoping is achieved in two ways [R1]:

1. **Per-mode rules** — apply only when a given mode is active:

| Scope | Preferred directory | Fallback file |
|---|---|---|
| Project | `.roo/rules-{modeSlug}/` (e.g. `.roo/rules-code/`, `.roo/rules-docs-writer/`) | `.roorules-{modeSlug}` (e.g. `.roorules-code`) |
| Project (legacy) | — | `.clinerules-{modeSlug}` (backward compatibility, not recommended) |
| Global | `~/.roo/rules-{modeSlug}/` | — (docs only document global directories) |

2. **AGENTS.md** applies always (workspace root only) [R1].

- Mode-specific rules are combined with the mode's `customInstructions` property; file/dir content is appended after `customInstructions` [R2].
- Directory takes precedence over the `.roorules-{modeSlug}` file when it exists and contains files [R1][R2].
- Built-in modes usable as slugs: `code`, `architect`, `ask`, `debug`, `orchestrator`; custom mode slugs come from `.roomodes` [R2].
- No glob/path-based activation mechanism documented — **not supported**.
- No frontmatter fields, no argument placeholders, no size limit documented.

### Minimal real example

```markdown
# TypeScript Code Mode Rules

1. Use strict mode in tsconfig.json
2. Prefer interfaces over type aliases for object shapes
3. Always specify return types for functions
```
(source: [R1], `~/.roo/rules-code/typescript-rules.md`)

---

## 3. Skills (Agent Skills)

### Locations & override priority

Project (specific to workspace):
- `.roo/skills/{skill-name}/SKILL.md` (Roo-specific, higher priority)
- `.agents/skills/{skill-name}/SKILL.md` (cross-agent)
- `.roo/skills-{modeSlug}/{skill-name}/SKILL.md` (mode-specific)
- `.agents/skills-{modeSlug}/{skill-name}/SKILL.md` (mode-specific, cross-agent)

Global:
- `~/.roo/skills/{skill-name}/SKILL.md`, `~/.roo/skills-{modeSlug}/…`
- `~/.agents/skills/{skill-name}/SKILL.md`, `~/.agents/skills-{modeSlug}/…`
[ R4 ]

Override priority (highest → lowest) [R4]:

1. Project `.roo` mode-specific
2. Project `.roo` generic
3. Project `.agents` mode-specific
4. Project `.agents` generic
5. Global `.roo` mode-specific
6. Global `.roo` generic
7. Global `.agents` mode-specific
8. Global `.agents` generic

A project skill always overrides a global skill of the same name; within the same level `.roo/` overrides `.agents/` [R4].

### `SKILL.md` format

| Field | Required | Constraints |
|---|---|---|
| `name` | yes | Must exactly match directory (or symlink) name; 1–64 chars; lowercase letters/numbers/hyphens only; no leading/trailing hyphen; no consecutive hyphens [R4] |
| `description` | yes | 1–1024 chars (trimmed); tells Roo when to use the skill [R4] |

Roo states skills "follow the Agent Skills format"; additional optional spec fields (`license`, `compatibility`, `metadata`, `allowed-tools`) are not documented as parsed by Roo — **UNVERIFIED**. Roo-specific enhancements: mode-specific `skills-{modeSlug}/` dirs and cross-agent `.agents/skills/` locations [R4].

### Minimal real example

```markdown
---
name: pdf-processing
description: Extract text and tables from PDF files using Python libraries
---

# PDF Processing Instructions

When the user requests PDF processing:

1. Check if PyPDF2 or pdfplumber is installed
2. For text extraction, use pdfplumber for better table detection
3. For simple text-only PDFs, PyPDF2 is sufficient
4. Always handle encoding errors gracefully
5. Offer to save extracted content to a file
```
(source: [R4])

- Progressive disclosure: at startup Roo indexes `name`/`description` from each SKILL.md; on match it reads full `SKILL.md` via `read_file`; bundled files (scripts/templates/references) are discovered on-demand, no resource manifest [R4].
- Invocation: automatic when request matches description; skills are also exposed as slash commands (with skill fallback execution) in v3.51.0 [R4][R10].
- Symlinks supported; skill name comes from symlink name; frontmatter `name` must match it (no aliases) [R4].
- Mode filtering: only skills relevant to the current mode are available (`skills-code/` won't load in Architect mode) [R4].
- File watchers detect SKILL.md changes during development [R4].
- No file size limit besides description limit documented; docs advise focused SKILL.md.

---

---

## 4. Custom slash commands / workflows

| Scope | Location | Format |
|---|---|---|
| Project | `.roo/commands/` in workspace root | Markdown file per command, `.md` extension required [R3] |
| Global | `~/.roo/commands/` in home directory | Same [R3] |

- Commands are **full Markdown files** (unlike skills, no JSON metadata); the **filename becomes the command name**: `review.md` → `/review`, `test-api.md` → `/test-api`, `deploy-check.md` → `/deploy-check` [R3].
- Settings → Slash Commands UI manages commands; names created there are slugified (lowercase, spaces → dashes, special chars removed) [R3].
- Subdirectories: docs "Best Practices" say "Group related commands in subdirectories"; symlinked command dirs supported [R3]. (How nested paths affect command names is **UNVERIFIED**.)
- **Precedence:** project commands override global commands of the same name; built-in commands cannot be overridden; custom mode slugs become mode commands (`/reviewer`) that cannot be overridden by custom commands [R3].
- Built-in commands: `/init` (generates mode-specific `AGENTS.md`/rules for `.roo/rules-*` and supports Claude/Cursor/Copilot formats), `/code`, `/ask`, `/mode`, etc. [R3].
- **No placeholder substitution documented** (no `$ARGUMENTS`, `$1`, `{{args}}`) — `argument-hint` is UI-only; the hint text is not inserted, user types arguments after the command [R3]. **Not supported / UNVERIFIED**.
- No size limit documented.

### Frontmatter schema (YAML)

| Field | Type | Required | Meaning |
|---|---|---|---|
| `description` | string | optional (recommended) | Shown in the command menu / description preview [R3] |
| `argument-hint` | string | optional | Hint shown in menu, e.g. `<file or directory to review>`, `<endpoint-name> <http-method>`; angle-bracket placeholders recommended [R3] |
| `mode` | string | optional | Mode slug to switch to before running, e.g. `code`, `architect`; Roo switches mode first, then executes content in that mode's context [R3] |

### Minimal real example (from docs)

```markdown
---
description: Comprehensive code review focusing on security and performance
argument-hint: <file or directory to review>
---

# Security-First Code Review

Please perform a thorough security review of the selected code:

1. **Authentication & Authorization**
   - Check for proper access controls
   - Verify token validation
   - Review permission checks
```
(source: [R3])

Mode-targeting example:

```markdown
---
description: Analyze architecture and propose improvements
mode: architect
---

Review the current system architecture and suggest improvements for:
- Scalability bottlenecks
- Component coupling
- Security boundaries
- Data flow optimization
```
(source: [R3])

---

## 5. Subagents / custom agents / chat modes (`.roomodes`, `custom_modes.yaml`)

Roo "modes" are full agent personas with their own system prompt, tool groups and file restrictions; the Orchestrator (boomerang) mode delegates to other modes via the `new_task` tool and mode switching uses `switch_mode` [R1][R2].

### Locations & formats

| Scope | File | Format |
|---|---|---|
| Project | `.roomodes` in project root | YAML (preferred) **or** JSON; format detected by parsing as YAML first; UI edits rewrite a JSON `.roomodes` as YAML [R2] |
| Global | `custom_modes.yaml` (preferred), else `custom_modes.json`, in Roo Code's extension global settings directory (`settings/custom_modes.yaml`; shown in docs as `settings/custom_modes.yaml` under VS Code globalStorage `rooveterinaryinc.roo-cline/`, redirectable via `roo-cline.customStoragePath` — storage-path detail from repo issue, treat as implementation detail **UNVERIFIED** against final release) | YAML/JSON, same `customModes` list [R2][R6][R11] |

Global modes auto-migrate `custom_modes.json` → `custom_modes.yaml` on startup when no YAML exists; `.roomodes` is not auto-migrated [R2].

### Schema (JSON schema `schemas/roomodes.json`, `additionalProperties: false`) [R7]

Top-level object: `{ "customModes": [ ... ] }` (both required, no other keys).

| Field | Type | Required | Meaning |
|---|---|---|---|
| `slug` | string, pattern `^[a-zA-Z0-9-]+$` | yes | Unique internal identifier; used for `.roo/rules-{slug}/` and the `/slug` mode command. Overriding a built-in mode uses its slug (`code`, `debug`, `ask`, `architect`, `orchestrator`) [R2][R7] |
| `name` | string, minLength 1 | yes | Display name in UI [R2][R7] |
| `roleDefinition` | string, minLength 1 | yes | Core identity/expertise placed at the beginning of the system prompt [R2][R7] |
| `groups` | array | yes | Tool groups the mode can use: simple strings from `"read"`, `"edit"`, `"command"`, `"mcp"`, `"modes"`, `"browser"`, or a 2-tuple `["edit", {"fileRegex": string, "description": string}]` to restrict edits to paths matching the JS regex [R2][R7]. (Docs prose lists `read`, `edit`, `command`, `mcp`; schema also allows `modes` and `browser`; community source analysis says `browser` is deprecated/dropped in 3.54.0 — **UNVERIFIED**.) |
| `description` | string | optional | Short UI summary shown under name in mode selector [R2][R7] |
| `whenToUse` | string | optional | Guidance for automatic mode selection/orchestration (`new_task`, `switch_mode`); not shown in UI; falls back to first sentence of `roleDefinition` [R2][R7] |
| `customInstructions` | string | optional | Behavioral guidelines added near end of system prompt; combined with rule files [R2][R7] |
| `source` | `"global"` \| `"project"` | auto-added | System-managed; docs say should not be manually set [R2][R7] |
| `rulesFiles` | array of `{relativePath: string (required), content: string}` | optional | Used by mode export/import to bundle rules (e.g. `rules-my-custom-mode/rules.md`) [R2][R7] |

### Minimal real example (from docs)

```yaml
customModes:
  - slug: docs-writer
    name: 📝 Documentation Writer
    description: A specialized mode for writing and editing technical documentation.
    roleDefinition: You are a technical writer specializing in clear documentation.
    whenToUse: Use this mode for writing and editing documentation.
    customInstructions: Focus on clarity and completeness in documentation.
    groups:
      - read
      - - edit  # First element of tuple
        - fileRegex: \.(md|mdx)$  # Second element is the options object
          description: Markdown files only
  - slug: another-mode
    name: Another Mode
```
(source: [R2])

JSON equivalent from the same page uses `"groups": ["read", ["edit", {"fileRegex": "\\.(md|mdx)$", "description": "Markdown files only"}]]` [R2].

Export/import YAML format [R2]:

```yaml
customModes:
  - slug: "my-custom-mode"
    name: "My Custom Mode"
    roleDefinition: "You are a helpful assistant."
    groups: ["read", "edit"]
    rulesFiles:
      - relativePath: "rules-my-custom-mode/rules.md"
        content: "These are the rules for my custom mode."
```

### Precedence / merge

1. Project `.roomodes` (highest)
2. Global `custom_modes.yaml`, then `custom_modes.json` if YAML absent
3. Default mode configurations
- Same slug in `.roomodes` and global: **project version completely overrides global (all properties; no merging)** [R2].
- Project `.roo/rules-{slug}/` takes precedence over `.roorules-{slug}` [R2].
- Model selection is not a `.roomodes` field: each mode remembers its last-used model via "Sticky Models" (runtime state) [R2].
- `fileRegex` is a JavaScript regex matched against the full relative path from workspace root, case-sensitive; invalid regex is rejected; blocked edits raise `FileRestrictionError` [R2].
- Importing/exporting a mode packages `.roo/rules-{slug}/` content; exporting built-in modes includes customizations [R2].
- Community source analysis notes one invalid mode rejects loading the whole `.roomodes` file — **UNVERIFIED** (consistent with schema-level validation) [R7].

---

## 6. MCP server config

| Scope | Location | Notes |
|---|---|---|
| Project | `.roo/mcp.json` in project root | Auto-detected; committed to share with team [R5] |
| Global | `mcp_settings.json` in Roo Code extension's global settings directory (`settings/mcp_settings.json`) | Accessible via "Edit Global MCP"; **precedence: project-level configuration takes precedence** when a server name exists in both [R5][R6] |

Both files use JSON `{ "mcpServers": { "<name>": { ... } } }` [R5].

| Field | Type | Transport | Meaning |
|---|---|---|---|
| `command` | string | STDIO (required) | Executable (e.g. `node`, `python`, `npx`, absolute path) |
| `args` | string[] | STDIO | Args; `${env:VARIABLE_NAME}` syntax is expanded from system env |
| `cwd` | string | STDIO | Working directory (defaults to first workspace folder / main process cwd) |
| `env` | object | STDIO | Environment variables |
| `type` | string | remote | **`"streamable-http"`** (Streamable HTTP, recommended) or **`"sse"`** (legacy). Required for URL-based configs; omitting `type` on a URL config causes an immediate error. Defaults to `"stdio"` when `command` is used |
| `url` | string | remote (required) | Full endpoint URL |
| `headers` | object | remote | Custom HTTP headers |
| `alwaysAllow` | string[] | both | Tool names auto-approved |
| `disabled` | boolean | both | Disable the server |
| `timeout` | integer | both | Per-server timeout in **seconds**, 1–3600; default 60 |
| `watchPaths` | string[] | STDIO | Files to watch; server restarts when any change |
| `disabledTools` | string[] | both | Tool names hidden from the model |

Minimal real example [R5]:

```json
{
  "mcpServers": {
    "server1": {
      "command": "python",
      "args": ["/path/to/server.py"],
      "env": {
        "API_KEY": "your_api_key"
      },
      "alwaysAllow": ["tool1", "tool2"],
      "disabled": false
    }
  }
}
```

Remote example:

```json
{
  "mcpServers": {
    "modern-remote-server": {
      "type": "streamable-http",
      "url": "https://your-modern-server.com/api/mcp-endpoint",
      "headers": { "X-API-Key": "your-secure-api-key" },
      "alwaysAllow": ["newToolA", "newToolB"],
      "disabled": false
    }
  }
}
```
(source: [R5])

- Env var expansion is supported in `args` via `${env:VAR}`; the variable must exist in the system environment [R5].
- Per-tool auto-approval also requires the global "Use MCP servers" auto-approve setting enabled; otherwise no MCP tools auto-approve (unless mode includes the `mcp` group to expose MCP tools) [R5][R2].
- Tools: `use_mcp_tool` and `access_mcp_resource` (disabled when "Enable MCP Servers" unchecked) [R5].

---

## 7. Hooks

**Not supported.** The official Roo Code documentation contains no hooks feature page, no `hooks.json`, and no `.roo/hooks/` configuration; the repository is archived and there is no lifecycle-hook implementation documented (a prompt-based hook enhancement request #11504 remained open when the repo was archived). Lifecycle events exist only as an internal extension API for programmatic consumers, not a user-configurable hook surface — **not supported** [R8][R9]. (Closest in-product automation: experimental model-invoked Custom Tools and Orchestrator/Boomerang mode delegation — model-driven, not deterministic hooks; **UNVERIFIED** details beyond docs index.)

---

## 8. Permissions / settings

- **Mode tool permissions:** `.roomodes` `groups` define which tool groups are visible (`read`, `edit`, `command`, `mcp`, `modes`, `browser`) and `edit` tuples add `fileRegex` path restrictions with `description`; blocked edits raise `FileRestrictionError` [R2][R7]. This is the main permissions artifact.
- **`.rooignore`:** workspace file listing files Roo should not access; its notes are injected into the system prompt under `# Rules from .rooignore:` [R1].
- **VS Code settings:** `roo-cline.useAgentRules` (default `true`) toggles AGENTS.md loading [R1]; `roo-cline.customStoragePath` redirects the extension storage root (including `settings/mcp_settings.json` and `settings/custom_modes.yaml`) per repo issue [R11]; auto-approve settings UI ("Auto-Approving Actions") including per-tool "Always allow" [R5].
- **Prompts tab:** global "Custom Instructions for All Modes" and per-mode custom instructions text areas (not repo files) [R1].
- **Language preference** and global instructions appear first in the system prompt [R1].
- No file-based permission policy (allow/deny command lists) documented — **UNVERIFIED / not supported** beyond `groups`/`fileRegex`.

---

## 9. Plugins / extension bundles

- **Roo Code Marketplace** (modes and MCP servers) with two install scopes [R6]:

| Scope | MCPs | Modes |
|---|---|---|
| Project | `.roo/mcp.json` at project root | `.roomodes` at project root |
| Global | `mcp_settings.json` in extension global settings directory | `custom_modes.yaml` in extension global settings directory |

- Mode export/import produces a portable YAML file containing `customModes` plus bundled `rulesFiles` (see section 5); slug can be renamed in the exported file and import rewrites rule paths [R2].
- No native plugin bundle/manifest format (no equivalent of Cline `AgentPlugin`, Devin `plugin.json`, or Kiro powers) is documented — **not supported**. VS Code extension packaging/`.vsix` is the only extension mechanism [R9].

---

## Tool names / model names referenced inside artifacts

- **Mode tool groups (`groups`):** `read`, `edit`, `command`, `mcp`, `modes`, `browser`; `edit` restrictions use `fileRegex` (JS regex) + `description` [R2][R7]. Conceptual mapping: `read` ≈ Read/Grep/Glob/List, `edit` ≈ Write/Edit (with path regex), `command` ≈ shell/Bash, `mcp` ≈ MCP tools, `modes` ≈ mode switching/delegation, `browser` ≈ browser tool (deprecated per third-party).
- **Tool names in docs:** `new_task`, `switch_mode`, `ask_followup_question`, `read_file`, `use_mcp_tool`, `access_mcp_resource` [R1][R2][R5].
- **Mode slugs:** built-ins `code`, `architect`, `ask`, `debug`, `orchestrator`; custom slugs `^[a-zA-Z0-9-]+$` [R2].
- **Slash commands:** built-ins `/init`, `/code`, `/ask`, `/mode`; custom `/name`; custom modes auto-exposed as `/<slug>` [R3].
- **Models:** no model field in `.roomodes`; per-mode model is remembered at runtime ("Sticky Models") [R2]. Skills/commands/rules contain no tool allowlists or model names.

---

## Conversion notes (what is lossy)

**From Roo Code → other harnesses**
- `.roomodes` custom modes are the richest single artifact: `roleDefinition` + `whenToUse` + `customInstructions` + `groups` + `edit.fileRegex`. Only `roleDefinition`/`description` map cleanly to subagent/agent definitions (Devin subagent `description`/`allowed-tools`, Kiro custom agent `description`/`tools`/`permissions.rules`, Cline agent profile `description`/`tools`, Claude-style subagent). Within mode, `fileRegex` has no equivalent in Devin/Kiro/Cline agent files (Kiro `permissions.rules` `fs_write` globs are closest; Cline profiles no path restriction) → lossy.
- `groups` → tool names must be remapped per target (`read`→`read`/`Read`, `edit`→`edit`/`Edit`, `command`→`exec`/`shell`/`Bash`, `mcp`→`@mcp`/`mcp__*`, `modes`/`browser` have no direct analog).
- `whenToUse` (mode orchestration) has no analog outside Roo's Orchestrator.
- Per-mode rules `.roo/rules-{slug}/` must be merged into the target agent's prompt or into the target's own mode-scoped rule mechanism.
- `AGENTS.md` is only read at workspace root (not nested) in Roo, and `~/.roo/rules-*`, `.roorules*`, `.clinerules*`, `.clinerules` legacy fallbacks are Roo-specific.
- Slash commands: `mode` frontmatter and `argument-hint` are Roo-specific; no placeholder interpolation, so Kiro `${1}`/`$ARGUMENTS` or Claude `$ARGUMENTS` templates lose substitution.
- Skills are Agent Skills-compatible; Roo's `skills-{modeSlug}/` mode-targeting directories and cross-agent `.agents/skills-{mode}/` dirs have no analog elsewhere → mode targeting is lost.
- MCP: URL servers must declare `type` (`"streamable-http"` or `"sse"`, with hyphen) — differs from Cline (`"streamableHttp"`, default sse when omitted) and Devin (`transport` `"http"`/`"sse"`, omitted defaults to http); Roo adds `cwd`, `watchPaths`, `timeout` (seconds, 1–3600), `disabledTools`, `alwaysAllow` (Cline/Devin use `autoApprove`/`disabledTools`/`disabled`).
- Hooks: none on Roo side; importing hooks from other harnesses has no target.
- Marketplace modes/rules export uses `rulesFiles` (relativePath/content) which is Roo-specific.

**Into Roo Code from other harnesses**
- Windsurf/Devin `trigger` rules and Kiro `inclusion` modes → Roo modes or always-on rules with no path scoping (unless mapped to custom modes); Cline `paths:` → split into rules or modes.
- Kiro custom agents / Cline agent profiles / Devin subagents → `.roomodes` custom modes (tool lists → `groups`; globs/permission rules best-effort to `fileRegex` only for `edit`).
- MCP configs: translate `type` values (`streamableHttp` → `streamable-http`), `transport: "http"` → `type: "streamable-http"`, `autoApprove` → `alwaysAllow`, add `timeout` in seconds (Roo default 60; clamps 1–3600).
- Agent Skills import directly into `.roo/skills/` or `.agents/skills/` with `name` == directory name.
- Hooks/plugins cannot be imported (no Roo target); Roo is frozen/archived, so generating `.roo/` output is legacy/best-effort only.
