# Roo Code — Final Reference

*Merged and verified 2026-12-17 from `docs/research/roo-code.md` (DeepSeek) and `docs/research-qwen/roo-code.md` (Qwen), against frozen `docs.roocode.com` and archived `RooCodeInc/Roo-Code`. Unresolved items marked **UNVERIFIED**.*

## Overview & URLs

**Lifecycle (must read):** Roo Code repository `RooCodeInc/Roo-Code` is **archived (2026-05-15)**; docs pages are frozen ("Last updated on May 15, 2026"). Final release line ~3.5x (changelog includes 3.51.0). Treat outputs as legacy/best-effort; docs are the authoritative snapshot.

Roo Code is a VS Code extension (forked from Cline) built around **modes** (Code, Architect, Ask, Debug, Orchestrator + custom modes) with workspace `.roo/` and global `~/.roo/` configuration.

Citations:

- [R1] Custom Instructions: https://docs.roocode.com/features/custom-instructions
- [R2] Custom Modes: https://docs.roocode.com/features/custom-modes
- [R3] Slash Commands: https://docs.roocode.com/features/slash-commands
- [R4] Skills: https://docs.roocode.com/features/skills
- [R5] MCP in Roo Code: https://docs.roocode.com/features/mcp/using-mcp-in-roo
- [R6] Marketplace: https://docs.roocode.com/features/marketplace
- [R7] `.roomodes` JSON schema: https://raw.githubusercontent.com/RooCodeInc/Roo-Code/main/schemas/roomodes.json
- [R8] Repository/archive: https://github.com/RooCodeInc/Roo-Code
- [R9] Docs site (frozen): https://docs.roocode.com/
- [R10] Changelog v3.51.0: https://raw.githubusercontent.com/RooCodeInc/Roo-Code/main/CHANGELOG.md
- [R11] Custom storage path issue: https://github.com/RooCodeInc/Roo-Code/issues/8122
- [R12] .rooignore: https://docs.roocode.com/features/rooignore

---

## 1. Project / global instruction & memory files

### Locations & format [R1][R2]

| Scope | Path | Format | Notes |
|---|---|---|---|
| Project (preferred) | `.roo/rules/` — any number of files (`01-general.md`, `02-coding-style.txt`) | Plain text / Markdown, **no frontmatter schema** | Read recursively including subdirectories; appended in alphabetical order by filename (case-insensitive basename); per-file header `# Rules from {absolute path}:` |
| Project (fallback file) | `.roorules` at workspace root | Plain text / Markdown | Used only if `.roo/rules/` is missing or empty |
| Project (legacy fallback) | `.clinerules` at workspace root | Plain text / Markdown | Generic legacy fallback used only if no generic rules directory content was loaded |
| Project (standard) | `AGENTS.md` (or `AGENT.md` if `AGENTS.md` absent) at workspace root | Plain Markdown | Auto-loaded by default; header `# Agent Rules Standard (AGENTS.md):` or `(AGENT.md):`; empty/whitespace-only ignored. Only workspace root (no global/nested AGENTS.md documented) |
| Global | `~/.roo/rules/` (Linux/macOS), `%USERPROFILE%\.roo\rules\` (Windows) | Plain text / Markdown | Applied to all projects; location fixed/cannot be customized |

- Rules are plain instructions; no YAML frontmatter, no `@import`, no argument placeholders, no documented size limit — **not supported / UNVERIFIED**.
- **AGENTS.md toggle:** VS Code setting `roo-cline.useAgentRules` (default `true`) disables loading [R1].
- File filters exclude cache/temp files (`.DS_Store`, `*.bak`, `*.cache`, `*.log`, `*.tmp`, `Thumbs.db`, etc.); empty/missing files skipped; symlinks supported (max resolution depth 5) [R1].
- **Memories:** none documented (checkpoints are rollback state, not instructions).

### Exact system-prompt combination order [R1]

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

### Merge / precedence [R1]

- Global rules load first, then project rules; **workspace rules take precedence over global rules on conflict**.
- Both global (`~/.roo/`) and workspace (`.roo/`) directories are aggregated; within each level mode-specific rules load before general rules and complement rather than replace them.
- Directory-based rules take precedence over single-file fallback only for choosing method per level (if dir exists with files, that level's `.roorules` ignored).
- File-based rules get header `# Rules from {filename}:`.

### Example (`~/.roo/rules/coding-standards.md`) [R1]

```markdown
# Global Coding Standards

1. Always use TypeScript for new projects
2. Write unit tests for all new functions
3. Use descriptive variable names
4. Add JSDoc comments for public APIs
```

---

## 2. Scoped / conditional rules

**No frontmatter-conditional rules** (no `paths:`, `globs:`, `alwaysApply`). Scoping mechanisms [R1][R2]:

| Scope | Preferred directory | Fallback file |
|---|---|---|
| Project mode-specific | `.roo/rules-{modeSlug}/` (e.g. `.roo/rules-code/`, `.roo/rules-docs-writer/`) | `.roorules-{modeSlug}` (e.g. `.roorules-code`) |
| Project mode-specific legacy | — | `.clinerules-{modeSlug}` (backward compatibility, not recommended) |
| Global mode-specific | `~/.roo/rules-{modeSlug}/` | No global fallback file documented |

- Mode-specific rules are combined with mode's `customInstructions`; file/dir content appended after `customInstructions` [R2].
- Directory takes precedence over `.roorules-{modeSlug}` when it exists and contains files [R1][R2].
- Built-in mode slugs: `code`, `architect`, `ask`, `debug`, `orchestrator`; custom slugs from `.roomodes` [R2].
- No glob/path-based activation documented — **not supported** (file-type scoping exists only via mode `groups` edit `fileRegex`).
- No frontmatter fields, placeholders, or size limit documented.

Example (`~/.roo/rules-code/typescript-rules.md`) [R1]:

```markdown
# TypeScript Code Mode Rules

1. Use strict mode in tsconfig.json
2. Prefer interfaces over type aliases for object shapes
3. Always specify return types for functions
```

---

## 3. Skills (Agent Skills)

### Locations & override priority [R4]

Project:
- `.roo/skills/{skill-name}/SKILL.md` (Roo-specific, higher priority)
- `.agents/skills/{skill-name}/SKILL.md` (cross-agent)
- `.roo/skills-{modeSlug}/{skill-name}/SKILL.md` (mode-specific)
- `.agents/skills-{modeSlug}/{skill-name}/SKILL.md` (mode-specific, cross-agent)

Global:
- `~/.roo/skills/{skill-name}/SKILL.md`, `~/.roo/skills-{modeSlug}/...`
- `~/.agents/skills/{skill-name}/SKILL.md`, `~/.agents/skills-{modeSlug}/...`

Priority (highest → lowest) [R4]: 1) project `.roo` mode-specific, 2) project `.roo` generic, 3) project `.agents` mode-specific, 4) project `.agents` generic, 5) global `.roo` mode-specific, 6) global `.roo` generic, 7) global `.agents` mode-specific, 8) global `.agents` generic. Project always overrides global same-name; within same level `.roo/` overrides `.agents/`.

### `SKILL.md` format [R4]

| Field | Required | Constraints |
|---|---|---|
| `name` | yes | Must exactly match directory (or symlink) name; 1–64 chars; lowercase letters/numbers/hyphens only; no leading/trailing hyphen; no consecutive hyphens |
| `description` | yes | 1–1024 chars (trimmed); tells Roo when to use skill |

Roo says skills follow Agent Skills format; optional spec fields (`license`, `compatibility`, `metadata`, `allowed-tools`) are not documented as parsed by Roo → **UNVERIFIED/ignored**. Roo-specific enhancements: mode-specific `skills-{modeSlug}/` dirs and cross-agent `.agents/skills/` locations.

### Example [R4]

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

- Progressive disclosure: startup indexes `name`/`description`; on match reads full `SKILL.md` via `read_file`; bundled files (scripts/templates/references) discovered on demand, no resource manifest [R4].
- Invocation: automatic when request matches description. **v3.51.0 also exposes skills as slash commands with skill fallback execution** (docs page still shows auto-only; changelog is authoritative) [R10].
- Mode filtering: only skills relevant to current mode available (`skills-code/` not loaded in Architect mode).
- Symlinks supported; skill name from symlink name; frontmatter `name` must match (no aliases). File watchers detect `SKILL.md` changes. No file size cap besides description limit documented.

---

## 4. Custom slash commands / workflows

| Scope | Location | Format |
|---|---|---|
| Project | `.roo/commands/` in workspace root | Markdown `.md` required; subdirectories/symlinked dirs supported |
| Global | `~/.roo/commands/` in home dir | Same |

- **Filename becomes command name:** `review.md` → `/review`, `test-api.md` → `/test-api`, `deploy-check.md` → `/deploy-check`. The `.md` extension is added/removed as needed. Settings → Slash Commands UI creates files; UI names slugified (lowercase, spaces→dashes, specials removed, consecutive dashes collapsed, leading/trailing dashes removed) [R3].
- Subdirectories allowed ("Group related commands in subdirectories"); effect of nested path on command name **UNVERIFIED** [R3].
- **Precedence:** project commands override global same-name; built-in commands cannot be overridden; custom modes appear as mode commands (`/reviewer`) that cannot be overridden by custom commands [R3].
- Built-in commands include `/init` (generates mode-specific `AGENTS.md`/rules in `.roo/rules-*`, supports Claude/Cursor/Copilot formats), `/code`, `/ask`, `/mode`, etc. [R3].
- **No placeholder substitution documented** (no `$ARGUMENTS`, `$1`, `{{args}}`); `argument-hint` is UI-only hint and is not inserted — user types arguments after command [R3]. No `@import`, no size limit documented.
- Note: skills-page comparison table says slash command format is "JSON metadata + content" — **stale/contradicts** slash-commands page; authoritative format is Markdown + optional YAML frontmatter [R3][R4].

### Frontmatter schema (YAML) [R3]

| Field | Type | Required | Meaning |
|---|---|---|---|
| `description` | string | optional (recommended) | Shown in command menu/description preview |
| `argument-hint` | string | optional | Hint shown in menu, e.g. `<file or directory to review>`, `<endpoint-name> <http-method>`; angle brackets recommended |
| `mode` | string | optional | Mode slug to switch to before running (e.g. `code`, `architect`); Roo switches mode first, then executes content in that mode's context |

### Example [R3]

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

Mode-targeting example [R3]:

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

---

## 5. Subagents / custom agents / chat modes (`.roomodes`, `custom_modes.yaml`)

Roo "modes" are agent personas with system prompt, tool groups, file restrictions; Orchestrator (boomerang) delegates via `new_task`; mode switching uses `switch_mode` [R1][R2].

### Locations & formats [R2]

| Scope | File | Format |
|---|---|---|
| Project | `.roomodes` in project root | YAML (preferred) **or** JSON; format auto-detected by parsing YAML first; UI edits rewrite JSON `.roomodes` as YAML |
| Global | `custom_modes.yaml` (preferred), else `custom_modes.json`, in Roo Code extension global settings directory (`settings/custom_modes.yaml` under extension globalStorage; redirectable via `roo-cline.customStoragePath` per repo issue → exact storage-path detail **UNVERIFIED** against final release) | YAML/JSON, same `customModes` list |

- Global modes auto-migrate `custom_modes.json` → `custom_modes.yaml` on startup when no YAML exists (original preserved/renamed); `.roomodes` not auto-migrated [R2].
- Export/import: UI exports mode + `.roo/rules-{slug}/` rules into YAML `customModes` with `rulesFiles`; import Project → `.roomodes` + `.roo/rules-{slug}/`, Global → global settings + `~/.roo/rules-{slug}/`; changing slug before import rewrites rule paths; same-slug import overwrites; paths normalized to forward slashes [R2].

### Schema (official `schemas/roomodes.json`, `additionalProperties: false`) [R7][R2]

Top-level object: `{ "customModes": [ ... ] }` (required, no other keys). Per mode required: `slug`, `name`, `roleDefinition`, `groups`; no additional properties.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `slug` | string, pattern `^[a-zA-Z0-9-]+$` | yes | Unique internal identifier; used for `.roo/rules-{slug}/` and `/slug` mode command; overriding built-in uses its slug (`code`, `debug`, `ask`, `architect`, `orchestrator`) |
| `name` | string, minLength 1 | yes | Display name in UI |
| `roleDefinition` | string, minLength 1 | yes | Core identity/expertise placed at beginning of system prompt |
| `groups` | array | yes | Tool groups: strings from `"read"`, `"edit"`, `"command"`, `"mcp"`, `"modes"`, `"browser"`, or 2-tuple `["edit", {"fileRegex": string, "description": string}]` to restrict edits to paths matching JS regex. Docs prose lists only `read`, `edit`, `command`, `mcp`; schema enum includes `modes` and `browser` (browser runtime status/deprecation in 3.54.0 community claim **UNVERIFIED**) |
| `description` | string | optional | Short UI summary under name in mode selector |
| `whenToUse` | string | optional | Guidance for automatic mode selection/orchestration (`new_task`, `switch_mode`); not shown in UI; falls back to first sentence of `roleDefinition` |
| `customInstructions` | string | optional | Guidelines added near end of system prompt; combined with rule files |
| `source` | `"global"` \| `"project"` | auto-added | System-managed; should not be manually set |
| `rulesFiles` | array of `{relativePath: string (required), content: string}` | optional | Export/import packaging of rules; items `additionalProperties:false` |

### Example [R2]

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

JSON equivalent uses `"groups": ["read", ["edit", {"fileRegex": "\\.(md|mdx)$", "description": "Markdown files only"}]]`.

Export/import YAML example [R2]:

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

### Precedence / merge [R2]

1. Project `.roomodes` (highest)
2. Global `custom_modes.yaml`, then `custom_modes.json` if YAML absent
3. Default mode configurations
- Same slug in `.roomodes` and global: **project version completely overrides global (all properties; no merging)**; built-ins can be overridden with same slug.
- Project `.roo/rules-{slug}/` takes precedence over `.roorules-{slug}`.
- Invalid regex rejected ("Invalid regular expression pattern"); `fileRegex` is JS regex matched against full relative path from workspace root, case-sensitive; blocked edits raise `FileRestrictionError` (mode name, pattern, description, path, tool). YAML uses single backslashes (`\.(md|mdx)$`); JSON double-escapes.
- Model selection is **not** a `.roomodes` field; each mode remembers last-used model via "Sticky Models" (runtime state).
- One invalid mode rejecting whole `.roomodes` file — **UNVERIFIED** (consistent with schema validation).
- Mode deletion via UI prompts about deleting associated `.roo/rules-{slug}/` folder.

---

## 6. MCP server config

| Scope | Location | Notes |
|---|---|---|
| Project | `.roo/mcp.json` in project root | Auto-detected; committed to share with team; created by "Edit Project MCP" [R5] |
| Global | `mcp_settings.json` in Roo Code extension global settings directory (`settings/mcp_settings.json`; exact OS path not published by docs → **UNVERIFIED**; `roo-cline.customStoragePath` redirects storage root per repo issue → **UNVERIFIED** details) | Opened via "Edit Global MCP"; **precedence: project-level configuration takes precedence** on same server name [R5][R11] |

Both files JSON `{ "mcpServers": { "<name>": { ... } } }` [R5].

| Field | Type | Transport | Meaning |
|---|---|---|---|
| `command` | string | STDIO (required) | Executable (`node`, `python`, `npx`, absolute path) |
| `args` | string[] | STDIO | Args; `${env:VARIABLE_NAME}` syntax expanded from system env (variable must exist) |
| `cwd` | string | STDIO | Working dir; defaults to first workspace folder path or main process cwd |
| `env` | object | STDIO | Environment variables |
| `type` | string | remote | **`"streamable-http"`** (recommended) or **`"sse"`** (legacy). Required for URL-based configs; omitting `type` on URL config causes immediate error (Roo cannot infer from URL alone). Defaults to `"stdio"` when `command` used |
| `url` | string | remote (required) | Full endpoint URL |
| `headers` | object | remote | Custom HTTP headers |
| `alwaysAllow` | string[] | both | Tool names auto-approved (requires global "Use MCP servers" auto-approve setting enabled; per-tool checkbox UI) |
| `disabled` | boolean | both | Disable server |
| `timeout` | integer | both | Per-server timeout in **seconds**, 1–3600; default 60 |
| `watchPaths` | string[] | STDIO | Files to watch; server auto-restarts when any changes |
| `disabledTools` | string[] | both | Tool names hidden from model |

Examples [R5]:

```json
{
  "mcpServers": {
    "server1": {
      "command": "python",
      "args": ["/path/to/server.py"],
      "env": { "API_KEY": "your_api_key" },
      "alwaysAllow": ["tool1", "tool2"],
      "disabled": false
    },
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

- Tools `use_mcp_tool` and `access_mcp_resource` unavailable when "Enable MCP Servers" unchecked; mode needs `mcp` group to expose MCP tools [R5][R2].
- "Enable MCP Server Creation" toggle controls instructions for Roo to scaffold MCP servers (default on; scaffold default `~/Documents/Cline/MCP` on macOS) [R5].
- No auto-approval if global "Use MCP servers" auto-approve disabled.

---

## 7. Hooks

**Not supported.** Official Roo Code docs contain no hooks feature page, no `hooks.json`, no `.roo/hooks/` config; repo archived with no lifecycle-hook implementation documented. Lifecycle events exist only as internal extension API for programmatic consumers, not a user-configurable hook surface [R8][R9]. Closest automation: experimental model-invoked Custom Tools and Orchestrator/Boomerang delegation (model-driven, not deterministic hooks).

---

## 8. Permissions / settings

- **Mode tool permissions:** `.roomodes` `groups` define tool groups visible (`read`, `edit`, `command`, `mcp`, `modes`, `browser`; docs prose lists first four) and `edit` tuples add `fileRegex` path restrictions + `description`; blocked edits raise `FileRestrictionError` [R2][R7]. Main permissions artifact.
- **`.rooignore`:** workspace root gitignore-style file preventing Roo reading listed files; its notes appear in system prompt under `# Rules from .rooignore:` [R1][R12].
- **VS Code settings:** `roo-cline.useAgentRules` (default `true`) toggles AGENTS.md; `roo-cline.customStoragePath` redirects extension storage root (incl. `settings/mcp_settings.json`, `settings/custom_modes.yaml`) per repo issue [R11][R1]; Auto-Approving Actions UI including per-tool "Always allow" [R5].
- **Prompts tab:** global "Custom Instructions for All Modes" and per-mode custom instructions text areas (not repo files) [R1].
- **Language preference** and global instructions appear first in system prompt [R1].
- No file-based permission policy (allow/deny command lists) documented beyond `groups`/`fileRegex` — **UNVERIFIED/not supported**.

---

## 9. Plugins / extension bundles

- **Roo Code Marketplace** installs modes and MCP servers at two scopes [R6]:

| Scope | MCPs | Modes |
|---|---|---|
| Project | `.roo/mcp.json` | `.roomodes` |
| Global | `mcp_settings.json` in extension global settings dir | `custom_modes.yaml` in extension global settings dir |

- Mode export/import produces portable YAML with `customModes` + bundled `rulesFiles` (section 5); slug rename on import rewrites rule paths [R2].
- No native plugin bundle/manifest format (no `AgentPlugin`, `plugin.json`, Kiro powers equivalent) documented — **not supported**. VS Code `.vsix` is only extension packaging [R9]. Marketplace commands install UNVERIFIED (marketplace page explicitly modes+MCP).

---

## Tool names / model names referenced inside artifacts

- **Mode tool groups (`groups`):** `read`, `edit`, `command`, `mcp`, `modes`, `browser`; `edit` restrictions use `fileRegex` (JS regex) + `description` [R2][R7]. Mapping: `read` ≈ read_file/list_files/search_files/list_code_definition_names; `edit` ≈ write_to_file/edit_file/file ops; `command` ≈ execute_command/terminal; `mcp` ≈ MCP tools; `modes` ≈ mode switching/delegation; `browser` ≈ browser tool.
- **Tool names in docs:** `new_task`, `switch_mode`, `ask_followup_question`, `read_file`, `use_mcp_tool`, `access_mcp_resource`, `execute_command`.
- **Mode slugs:** built-ins `code`, `architect`, `ask`, `debug`, `orchestrator`; custom `^[a-zA-Z0-9-]+$` [R2].
- **Slash commands:** built-ins `/init`, `/code`, `/ask`, `/mode`; custom `/name`; custom modes `/slug`.
- **Models:** no model field in `.roomodes`; per-mode model remembered at runtime ("Sticky Models") [R2]. Skills/commands/rules contain no tool allowlists or model names.

---

## Conversion notes (what is lossy)

**From Roo Code → other harnesses**
- `.roomodes` custom modes richest artifact: `roleDefinition` + `whenToUse` + `customInstructions` + `groups` + `edit.fileRegex`. Only `roleDefinition`/`description` map cleanly to subagent/agent definitions (Devin subagent `description`/`allowed-tools`, Kiro custom agent `description`/`tools`/`permissions.rules`, Cline profile `description`/`tools` [profile format UNVERIFIED], Claude-style subagent). `fileRegex` has no equivalent in Devin/Kiro/Cline agent files (Kiro `permissions.rules` `fs_write` globs closest; Cline profiles no path restriction) → lossy.
- `groups` → tool names remapped (`read`→`read`/`Read`, `edit`→`edit`/`Edit`, `command`→`exec`/`shell`/`Bash`, `mcp`→`@mcp`/`mcp__*`, `modes`/`browser` no direct analog).
- `whenToUse` (mode orchestration) has no analog outside Roo Orchestrator.
- Per-mode rules `.roo/rules-{slug}/` must be merged into target prompt or target's mode-scoped rules.
- `AGENTS.md` only workspace root in Roo; `~/.roo/rules-*`, `.roorules*`, `.clinerules*`, `.clinerules` legacy fallbacks are Roo-specific.
- Slash commands: `mode` and `argument-hint` frontmatter Roo-specific; no placeholder interpolation → Kiro `${1}`/`$ARGUMENTS` or Claude `$ARGUMENTS` templates lose substitution.
- Skills Agent Skills-compatible; Roo's `skills-{modeSlug}/` mode-targeting dirs and `.agents/skills-{mode}/` have no analog elsewhere → mode targeting lost.
- MCP: URL servers must declare `type` (`"streamable-http"`/`"sse"`, hyphen) vs Cline `"streamableHttp"` (defaults SSE when omitted), Devin `transport` `"http"`/`"sse"` (defaults http); Roo adds `cwd`, `watchPaths`, `timeout` seconds 1–3600 default 60, `disabledTools`, `alwaysAllow` (Cline/Devin use `autoApprove`/`disabledTools`/`disabled`).
- Hooks: none on Roo side; importing hooks has no target.
- Marketplace mode export uses `rulesFiles` (relativePath/content), Roo-specific.

**Into Roo Code from other harnesses**
- Windsurf/Devin `trigger` rules and Kiro `inclusion` modes → Roo modes or always-on rules with no path scoping (unless encoded as custom modes); Cline `paths:` → split into rules or modes.
- Kiro custom agents / Cline agent profiles / Devin subagents → `.roomodes` custom modes (tool lists → `groups`; globs/permission rules best-effort to `fileRegex` for `edit` only).
- MCP configs: translate `type` values (`streamableHttp` → `streamable-http`), `transport: "http"` → `type: "streamable-http"`, `autoApprove` → `alwaysAllow`, add `timeout` seconds (default 60, clamp 1–3600).
- Agent Skills import directly into `.roo/skills/` or `.agents/skills/` with `name` == directory name.
- Hooks/plugins cannot be imported (no target); Roo frozen/archived → treat `.roo/` output as legacy/best-effort.
