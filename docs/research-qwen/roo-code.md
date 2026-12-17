# Roo Code — customization artifacts research

> Researched 2026-12-17 by the qwen subagent. All claims cite official docs (docs.roocode.com) unless marked UNVERIFIED. Roo Code is the open-source VS Code extension (fork lineage of Cline); docs pages last-updated May 15, 2026 per page footers.

### Doc URLs consulted
- https://docs.roocode.com/features/custom-instructions (rules directories, load order, AGENTS.md support)
- https://docs.roocode.com/features/custom-modes (`.roomodes`, custom_modes.yaml/json, full property reference)
- https://docs.roocode.com/features/slash-commands (`.roo/commands/`)
- https://docs.roocode.com/features/skills (Agent Skills support, mode-specific skills)
- https://docs.roocode.com/features/mcp/using-mcp-in-roo (`.roo/mcp.json`, global `mcp_settings.json`)
- https://docs.roocode.com/features/marketplace (install scopes)
- https://docs.roocode.com/features/rooignore (.rooignore)

---

## 1. Instruction / memory files (custom instructions & rules)

### Locations
| Scope | Preferred | Fallback (single file) | Legacy |
|---|---|---|---|
| Global (all projects) | `~/.roo/rules/` + `~/.roo/rules-{modeSlug}/` (Windows `%USERPROFILE%\.roo\rules\`, `rules-{modeSlug}\`) | — | — |
| Workspace (all modes) | `.roo/rules/` | `.roorules` (workspace root) | `.clinerules` (workspace root, generic only) |
| Mode-specific | `.roo/rules-{modeSlug}/` (e.g. `.roo/rules-code/`) | `.roorules-{modeSlug}` | `.clinerules-{modeSlug}` |

(https://docs.roocode.com/features/custom-instructions)

- Global rules directory location is **fixed, cannot be customized**. (same)
- Directory rules are read **recursively** (subdirectories included), `.md`/`.txt` (any text file), appended in **alphabetical order by basename, case-insensitive**. System/temp files excluded (`.DS_Store`, `*.bak`, `*.cache`, `*.log`, `*.tmp`, `Thumbs.db`); empty files silently skipped; symlinks supported (max resolution depth 5). Each file gets a `# Rules from {absolute path}:` header in the prompt. (same)
- Directory method takes precedence over the single-file fallback **per scope** (file used only if directory missing/empty). All applicable directories (global + workspace) are **aggregated**, not either-or. (same)

### Load order / system-prompt assembly (exact, official)
```
====
USER'S CUSTOM INSTRUCTIONS
Language Preference: ...
Global Instructions: (Prompts tab, all modes)
Mode-specific Instructions: (Prompts tab, current mode)
Rules:
# Rules from rules-{modeSlug} directories:   (~/.roo/rules-{mode}/ AND .roo/rules-{mode}/)
# Rules from .roorules-{modeSlug}:           (only if no mode-specific dir files)
# Rules from .rooignore:                     (if applicable)
# Agent Rules Standard (AGENTS.md):          (workspace root AGENTS.md or AGENT.md)
# Rules from rules directories:              (~/.roo/rules/ AND .roo/rules/)
# Rules from .roorules:                      (only if no general rules dir content)
====
```
(https://docs.roocode.com/features/custom-instructions)

- Loading order summary: global rules first, then workspace rules (workspace wins conflicts); within each level, mode-specific rules load before general rules. (same)

### AGENTS.md support
- Workspace-root `AGENTS.md` (or `AGENT.md` fallback; AGENTS.md preferred) loaded automatically by default; disable via VS Code setting `"roo-cline.useAgentRules": false` (default `true`). Loaded after mode-specific rules and `.rooignore`, before generic rules. Empty/whitespace-only file ignored. (https://docs.roocode.com/features/custom-instructions)

### Format
- Plain Markdown/text, **no frontmatter, no schema, no conditional/glob scoping** → glob-based conditional rules: **Not supported** (file-type scoping exists only via mode `fileRegex` edit restrictions, §5).
- No `@import` mechanism → Not supported.
- No size limits documented.

### Memories
- No auto-memory artifact documented. (Persistent context = rules files + checkpoints; checkpoints are rollback state, not instruction artifacts.)

## 2. Scoped / conditional rules

- **Not supported** as a rules concept. The only scoping mechanisms:
  1. Mode-specific rule directories (`rules-{modeSlug}/`) — scope by *mode*, not by file pattern.
  2. Mode `groups` edit restrictions via `fileRegex` — scope by *file path regex* for the edit tool only.
- Mapping guidance for harness-bridge: glob rules → Roo has no direct equivalent; nearest is a custom mode with `fileRegex` (edit-scoping only) or plain rules (always-on for that mode).

## 3. Skills

- Roo Code follows the **Agent Skills standard** (agentskills.io): skill = directory with `SKILL.md` (YAML frontmatter + Markdown body) + optional bundled files. (https://docs.roocode.com/features/skills)
- Frontmatter (required conventions, official):
  | Field | Required | Constraints |
  |---|---|---|
  | `name` | Yes | Must **exactly match directory (or symlink) name**; 1–64 chars; lowercase letters/numbers/hyphens; no leading/trailing/consecutive hyphens |
  | `description` | Yes | 1–1024 chars (trimmed); tells Roo when to use the skill |
  - `license`/`compatibility`/`metadata`/`allowed-tools`: not documented for Roo → not supported/documented.
- Locations & mode targeting:
  ```
  ~/.roo/skills/{name}/SKILL.md        # global, Roo-specific (higher priority)
  ~/.agents/skills/{name}/SKILL.md     # global, cross-agent
  .roo/skills/{name}/SKILL.md          # project, Roo-specific
  .agents/skills/{name}/SKILL.md       # project, cross-agent
  ~/.roo/skills-{mode}/  .roo/skills-{mode}/  ~/.agents/skills-{mode}/  .agents/skills-{mode}/
      # mode-specific variants (e.g. skills-code/, skills-architect/)
  ```
- Override priority (highest→lowest, official): 1) project `.roo/skills-{mode}/`, 2) project `.roo/skills/`, 3) project `.agents/skills-{mode}/`, 4) project `.agents/skills/`, 5) global `~/.roo/skills-{mode}/`, 6) global `~/.roo/skills/`, 7) global `~/.agents/skills-{mode}/`, 8) global `~/.agents/skills/`. Project always beats global; `.roo/` beats `.agents/` at the same level.
- Progressive disclosure: Level 1 discovery (frontmatter name+description indexed at startup, file watchers for changes); Level 2 instructions (full SKILL.md loaded via `read_file` tool on match); Level 3 resources (bundled scripts/templates/references discovered on demand — **no resource manifest**).
- Invocation: automatic on description match. (No documented slash-command invocation for skills; slash commands are a separate feature.)
- Official minimal example:
  ```
  ---
  name: pdf-processing
  description: Extract text and tables from PDF files using Python libraries
  ---
  # PDF Processing Instructions ...
  ```

## 4. Custom slash commands / prompt files

- Locations: `.roo/commands/` (project), `~/.roo/commands/` (global). Also creatable via Settings > Slash Commands UI. (https://docs.roocode.com/features/slash-commands)
- **Filename becomes the command name**: `review.md` → `/review`, `test-api.md` → `/test-api`. UI-created names are normalized (lowercase, spaces→dashes, special chars removed, dashes collapsed/trimmed).
- Format: **simple Markdown files**; invoking the command returns the file's content into the chat ("Turn complex multi-step processes into single commands... retrieve pre-written content"). (same)
- No documented frontmatter schema, argument placeholders (`$ARGUMENTS` etc.), or size limits → Not supported/documented. (A comparison table on the skills page oddly lists command format as "JSON metadata + content" — contradicts the slash-commands page; treat as UNVERIFIED.)
- Marketplace can install commands at project/global scope (marketplace page documents modes + MCP explicitly; commands UNVERIFIED).

## 5. Subagents / custom modes (`.roomodes`)

Roo's "custom modes" are the subagent/agent/persona artifact.

### Locations & formats
| Scope | File | Format |
|---|---|---|
| Project | `.roomodes` (workspace root) | YAML (preferred) **or** JSON — auto-detected (YAML parse attempted first) |
| Global | `custom_modes.yaml` (preferred) or `custom_modes.json` in the Roo extension's global settings dir | YAML or JSON |

(https://docs.roocode.com/features/custom-modes)

- Top-level key: `customModes:` (array of mode objects).
- Auto-migration: global `custom_modes.json` → `custom_modes.yaml` on startup only if no YAML exists (original preserved). Project `.roomodes` is **not** auto-migrated; editing via UI rewrites it as YAML. (same)
- Precedence: **project `.roomodes` > global `custom_modes.yaml` > global `custom_modes.json` > defaults**. Same slug = **complete override, no property merging** (a project `code` mode replaces the built-in Code mode entirely). Custom slugs may override built-ins (`code`, `debug`, `ask`, `architect`, orchestrator/"boomerang"). (same)

### Property reference (official)
| Property | Type | Meaning |
|---|---|---|
| `slug` | string | Unique internal identifier; must match `/^[a-zA-Z0-9-]+$/`; used for rules-dir naming (`.roo/rules-{slug}/`) |
| `name` | string | Display name in UI (may include emoji/spaces) |
| `description` | string | Short user-friendly summary shown in mode selector |
| `roleDefinition` | string (multi-line via YAML `>-`/`|-`) | Core identity/expertise; placed at **beginning** of system prompt |
| `groups` | array | Allowed tool groups + file restrictions (below) |
| `whenToUse` | string (optional) | Guidance for automated mode selection / Orchestrator delegation (`new_task`, `switch_mode`); **not shown in UI**; falls back to first sentence of `roleDefinition` |
| `customInstructions` | string (optional) | Extra behavioral guidelines appended near **end** of system prompt; combined with rule files (file content appended after) |
| `source` | (system-added) | Added automatically; do not set manually |

- `groups` values (official): `"read"`, `"edit"`, `"command"`, `"mcp"`. Unrestricted = plain string; restricted edit = tuple `["edit", { fileRegex: "<regex>", description: "<optional>" }]`. (`"modes"` group and `browser` deprecation appear only in third-party sources → UNVERIFIED.)
- `fileRegex`: JavaScript regex matched against the full relative path from workspace root; case-sensitive; invalid regex rejected ("Invalid regular expression pattern"); YAML uses single backslashes (`\.(md|mdx)$`), JSON double (`\\.(md|mdx)$`). Blocked edits raise `FileRestrictionError` (mode name, pattern, description, path, tool). (same)
- Third-party claim (agentkitco.com blog, 2026-11-20): one invalid mode causes the whole `.roomodes` file to fail loading; missing `customModes:` key loads nothing silently — **UNVERIFIED** against official docs.

### Official YAML example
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
```
(https://docs.roocode.com/features/custom-modes)

### Import/Export packaging
- Export bundles mode config **+ rules** into one YAML:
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
- Import levels: **Project** → appended to `.roomodes`, rules written to `.roo/rules-{slug}/`; **Global** → global settings + `~/.roo/rules-{slug}/`. Changing `slug` before import auto-rewrites rule paths. Same-slug import overwrites existing mode. Paths normalized to forward slashes. (same)

### Mode-specific rules
- `.roo/rules-{slug}/` directory (preferred) > `.roorules-{slug}` file > `.clinerules-{slug}` legacy. Directory wins if it exists with files. File content appended after `customInstructions`. Global modes keep rules in `~/.roo/rules-{slug}/`. Deleting a mode via UI prompts about deleting its rules folder. (https://docs.roocode.com/features/custom-modes)

## 6. MCP server config

- **Project**: `.roo/mcp.json` at workspace root — auto-detected, committed to VCS for team sharing. Created via "Edit Project MCP" button. (https://docs.roocode.com/features/mcp/using-mcp-in-roo)
- **Global**: `mcp_settings.json` in the Roo Code extension's global settings directory (VS Code globalStorage; exact OS path not stated in docs → UNVERIFIED). Opened via "Edit Global MCP". (same)
- **Precedence**: same server name in both → **project-level wins**. (same)
- Schema (official STDIO example):
  ```json
  {
    "mcpServers": {
      "server1": {
        "command": "python",
        "args": ["/path/to/server.py"],
       {"API_KEY": "your_api_key"},
        "alwaysAllow": ["tool1", "tool2"],
        "disabled": false
      }
    }
  }
  ```
  - Fields: `command`, `args`, `env`, **`alwaysAllow`** (array of auto-approved tool names — Roo-specific name, unlike `autoApprove` elsewhere), `disabled`. (same)
  - Roo supports STDIO and remote transports (SSE/Streamable HTTP) per the MCP overview (https://docs.roocode.com/features/mcp/overview — not fetched in depth; remote field spelling e.g. `url`/`serverUrl` UNVERIFIED).

## 7. Hooks

- **Not supported / not documented.** No hook system appears in the Roo Code docs navigation or feature pages. (absence verified against docs sidebar 2026-12-17)

## 8. Permissions / settings

- Permission-like controls live in mode `groups` (tool availability + `fileRegex` edit restrictions) and Auto-Approving Actions settings (https://docs.roocode.com/features/auto-approving-actions — per-tool auto-approve UI, not a file artifact).
- `.rooignore` (workspace root): gitignore-style syntax to prevent Roo from reading listed files; referenced in the system-prompt assembly ("Rules from .rooignore"). (https://docs.roocode.com/features/rooignore, custom-instructions page)
- VS Code setting `roo-cline.useAgentRules` toggles AGENTS.md loading. (custom-instructions page)

## 9. Plugins / extensions bundles

- **Roo Code Marketplace** (in-extension): installs items at Project or Global scope. Project scope → MCPs to `.roo/mcp.json`, modes to `.roomodes`; Global scope → MCPs to global `mcp_settings.json`, modes to `custom_modes.yaml`. (https://docs.roocode.com/features/marketplace)
- No general plugin/extension bundle format (skills+hooks+MCP in one package) documented → the closest is the mode export YAML (mode + rules only).

## Tool / model names referenced inside artifacts

- Tool groups in `groups`: `read`, `edit`, `command`, `mcp` (official). Conceptual mapping: read→read_file/list_files/search_files/list_code_definition_names; edit→write_to_file/edit_file/file operations (restricted by `fileRegex`); command→execute_command/terminal; mcp→MCP server tools. (full tool list: https://docs.roocode.com/advanced-usage/available-tools/tool-use-overview — not fetched)
- Tools named in docs: `read_file` (skills loading), `new_task` (Orchestrator delegation), `switch_mode` (mode switching), the "edit tool" (fileRegex enforcement). (custom-modes, skills pages)
- MCP tool permission keys / naming convention: not documented in fetched pages → UNVERIFIED.
- Models: modes have "Sticky Models" (last-used model remembered per mode — UI state, not a file field). No model field in the `.roomodes` schema documented. (https://docs.roocode.com/features/custom-modes)

## Conversion notes (what's lossy)

1. **Modes ↔ subagents**: Roo modes are the richest agent-persona artifact (roleDefinition + whenToUse + tool groups + fileRegex). Converting *to* Roo from Claude-Code-style subagents: map system prompt→`roleDefinition`, description→`description`/`whenToUse`, allowed-tools→`groups` (conceptual: Read/Grep→`read`, Edit/Write→`["edit", {fileRegex}]`, Bash→`command`, mcp__*→`mcp`). Lossy: per-tool granularity collapses to 4 groups; `fileRegex` (regex) ≠ globs — negative lookaheads etc. can't be expressed as globs and vice versa.
2. **Override semantics**: same-slug project mode **completely replaces** global/built-in (no merge) — bridging must not assume merging.
3. **Rules have no conditions**: glob/always/manual distinctions from other harnesses flatten to "always-on for this mode/scope" unless encoded as a mode. Mode-specific rules are directory-name-encoded, not frontmatter-encoded.
4. **Load-order subtlety**: mode rules load before general rules; AGENTS.md sits *between* mode rules and general rules in the prompt — order matters when merging content.
5. **Slash commands**: plain markdown, filename=command, no arguments/frontmatter documented — converting commands with `$ARGUMENTS`-style placeholders is lossy (placeholders would be injected as literal text).
6. **MCP**: `alwaysAllow` (Roo) vs `autoApprove` (Cline/Kiro/Devin) vs permissions allow/deny/ask (Devin) — field renames required; project file `.roo/mcp.json` exists (good for team sharing) but global file lives in VS Code globalStorage (machine-specific, path UNVERIFIED).
7. **Skills priority**: 8-level scheme with `.roo/` > `.agents/` and mode-specific variants; when syncing from tools with 2-level schemes, choose target dir deliberately (mode-specific dirs only make sense if a matching mode slug exists).
8. **Legacy `.clinerules`/`.clinerules-{mode}` fallbacks**: still read (generic + mode-specific) — bridging should treat them as read-only legacy inputs.
9. **No hooks, no memories export, no plugin bundles** — artifacts that depend on those have no Roo target.
10. **YAML vs JSON**: `.roomodes` accepts both but UI edits convert JSON→YAML; prefer emitting YAML (comments allowed) and validate (indentation-sensitive; tabs forbidden).
