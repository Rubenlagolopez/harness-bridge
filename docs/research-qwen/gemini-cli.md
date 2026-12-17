# Harness Research: Google Gemini CLI

Research-only reference for harness-bridge conversion. Compiled from official
Gemini CLI documentation (geminicli.com/docs), current as of late 2026.
Every claim is cited to an official URL; anything not confirmed by official
docs is marked **UNVERIFIED**.

> **Product note (official banner, late 2026):** "Unpaid tier and Google One
> users: Gemini CLI was replaced by Antigravity CLI on June 18th, 2026." and
> "Gemini CLI has not been optimized for Gemini 4 Neon. To use Gemini 4 Neon,
> please use Antigravity." — https://geminicli.com/docs/cli/tutorials/mcp-setup/

## Overview & doc URLs consulted

| Topic | URL |
| --- | --- |
| GEMINI.md / context files | https://geminicli.com/docs/cli/gemini-md |
| Memory Port (context loading) | https://geminicli.com/docs/core/memport |
| Custom commands (TOML) | https://geminicli.com/docs/cli/custom-commands |
| Settings | https://geminicli.com/docs/cli/settings |
| Configuration reference | https://geminicli.com/docs/reference/configuration |
| Extensions reference | https://geminicli.com/docs/extensions/reference |
| Skills | https://geminicli.com/docs/cli/skills |
| Creating skills | https://geminicli.com/docs/cli/creating-skills |
| Subagents | https://geminicli.com/docs/core/subagents |
| Hooks | https://geminicli.com/docs/hooks |
| Hooks reference | https://geminicli.com/docs/hooks/reference |
| MCP servers | https://geminicli.com/docs/tools/mcp-server |
| MCP setup tutorial | https://geminicli.com/docs/cli/tutorials/mcp-setup/ |
| Tools reference | https://geminicli.com/docs/reference/tools |
| Enterprise / system settings | https://geminicli.com/docs/cli/enterprise/ |

---

## 1. Instruction / memory files

### File locations
- **Project:** `GEMINI.md` in the project root (name configurable via
  `context.fileName` setting). https://geminicli.com/docs/cli/gemini-md
- **User/global:** `~/.gemini/GEMINI.md`. https://geminicli.com/docs/cli/gemini-md
- Discovery is hierarchical: global file plus project-root file(s), and files
  in directories between the project root and the current working directory
  are loaded. https://geminicli.com/docs/core/memport

### Filename conventions
- Default filename is `GEMINI.md`; the `context.fileName` setting controls the
  filename(s) loaded as context. https://geminicli.com/docs/cli/gemini-md
  Whether multiple filenames can be listed simultaneously: **UNVERIFIED**.

### Format
- Plain Markdown. No frontmatter is required or defined.
  https://geminicli.com/docs/cli/gemini-md

### Imports
- GEMINI.md supports `@file.md` import lines that pull in other Markdown
  files (paths relative to the importing file). https://geminicli.com/docs/cli/gemini-md
  Imports are processed during context loading (Memory Port).
  https://geminicli.com/docs/core/memport

### Precedence / merge
- All discovered GEMINI.md files are concatenated into context in hierarchy
  order (global → project → nested directories down to CWD).
  https://geminicli.com/docs/core/memport
- The docs do not define hard override semantics for conflicting
  instructions; treat context as additive. **UNVERIFIED** whether any
  "nearest-wins" rule exists.

### Size limits
- Not documented. **UNVERIFIED**

### Not supported
- Path-scoped/glob-scoped instruction files (no equivalent of Copilot
  `applyTo` or Cursor `.mdc` globs). https://geminicli.com/docs/cli/gemini-md
  documents no scoping mechanism; closest substitute is manual `@file.md`
  imports or skills.

---

## 2. Scoped rules

**Not supported as a distinct artifact.** Gemini CLI has no glob-scoped rules
file. The official docs describe only hierarchical GEMINI.md context and
imports. https://geminicli.com/docs/cli/gemini-md

Nearest equivalents for conversion purposes:
- `@file.md` imports inside GEMINI.md (manual composition, no path scoping).
  https://geminicli.com/docs/cli/gemini-md
- Skills (model-invoked, description-based rather than path-scoped).
  https://geminicli.com/docs/cli/skills

---

## 3. Skills

### File locations
- **Workspace (project):** `.gemini/skills/<skill-name>/SKILL.md` and
  `.agents/skills/<skill-name>/SKILL.md`. https://geminicli.com/docs/cli/skills
- **User/global:** `~/.gemini/skills/<skill-name>/SKILL.md` and
  `~/.agents/skills/<skill-name>/SKILL.md`. https://geminicli.com/docs/cli/skills
- **Built-in / extension-shipped skills** also exist as a tier.
  https://geminicli.com/docs/cli/skills

### Filename conventions
- Directory name = skill name; entry file must be `SKILL.md`.
  https://geminicli.com/docs/cli/creating-skills

### Format / frontmatter schema
Agent Skills-style Markdown with YAML frontmatter:

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `name` | string | yes | Skill identifier |
| `description` | string | yes | When/how the skill should be used; drives model invocation |

https://geminicli.com/docs/cli/creating-skills

- The Markdown body contains the skill instructions; skills may bundle
  scripts/templates/resources loaded on demand (progressive disclosure).
  https://geminicli.com/docs/cli/creating-skills
- Other Agent-Skills-standard fields (e.g. `license`, `allowed-tools`,
  `metadata`): **UNVERIFIED** for Gemini CLI — not listed in the official
  creating-skills doc.

### Precedence / merge
Tier order (lowest → highest): **built-in < extension < user < workspace**;
the workspace tier wins for a given skill name. https://geminicli.com/docs/cli/skills

### Argument placeholders
- None documented for skills. **UNVERIFIED**

### Size limits
- Not documented. **UNVERIFIED**

### Invocation
- Model-invoked automatically when the description matches the task; no
  documented user-facing toggle to disable model invocation.
  https://geminicli.com/docs/cli/skills

---

## 4. Slash commands / prompt files / workflows

Gemini CLI's artifact is the **custom command**, defined in **TOML** (not
Markdown). https://geminicli.com/docs/cli/custom-commands

### File locations
- **Project:** `.gemini/commands/<command-name>.toml`
- **User/global:** `~/.gemini/commands/<command-name>.toml`
- Subdirectories create namespaces: `.gemini/commands/git/commit.toml` becomes
  `/git:commit`. https://geminicli.com/docs/cli/custom-commands

### Filename conventions
- Filename without `.toml` extension is the command name; directories map to
  `namespace:command`. https://geminicli.com/docs/cli/custom-commands

### Format / schema
TOML file with top-level keys:

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `prompt` | string | yes | The prompt template sent when the command runs |
| `description` | string | no | Shown in the command list / help |

Minimal example (from official docs style):

```toml
# .gemini/commands/explain.toml
description = "Explain the selected code"
prompt = """
Explain how the following code works:
{{args}}
"""
```

https://geminicli.com/docs/cli/custom-commands

### Argument placeholders
| Placeholder | Meaning |
| --- | --- |
| `{{args}}` | Replaced with all arguments passed after the command name |
| `!{shell command}` | Executes a shell command and injects its output (shell-escaped) |
| `@{path}` | Injects the contents of a file |

Processing order: `@{...}` file injections are resolved **first**, then
`!{...}` shell execution, then `{{args}}` substitution.
https://geminicli.com/docs/cli/custom-commands

### Precedence / merge
- For the same command name, a **project** command overrides the **user**
  command. https://geminicli.com/docs/cli/custom-commands

### Size limits
- Not documented. **UNVERIFIED**

---

## 5. Subagents / custom agents / chat modes

### File locations
- **Project:** `.gemini/agents/<name>.md`
- **User/global:** `~/.gemini/agents/<name>.md`
- Extensions can bundle agents (`agents/` directory in an extension).
  https://geminicli.com/docs/extensions/reference

https://geminicli.com/docs/core/subagents

### Filename conventions
- One Markdown file per agent; filename is the agent name (frontmatter `name`
  should match). https://geminicli.com/docs/core/subagents

### Format / frontmatter schema
YAML frontmatter + Markdown body (the body is the agent's system prompt).
https://geminicli.com/docs/core/subagents

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `name` | string | yes | Agent identifier |
| `description` | string | yes | When the main agent should delegate to it |
| `kind` | string | no | `"non-interactive"` or `"interactive"` |
| `tools` | string[] | no | Allowed tool names; supports wildcards `*`, `mcp_*`, `mcp_server_*` |
| `mcpServers` | object | no | Inline MCP server definitions scoped to this agent |
| `model` | string | no | Model override for this agent |
| `temperature` | number | no | Sampling temperature |
| `max_turns` | integer | no | Maximum conversation turns |
| `timeout_mins` | integer | no | Timeout in minutes |

### Built-in agents
`codebase_investigator`, `cli_help`, `generalist`, `browser_agent`.
https://geminicli.com/docs/core/subagents

### Precedence / merge
- User-level and workspace-level agents are both discovered; same-name
  precedence between them is not explicitly documented. **UNVERIFIED**

### Size limits
- Not documented. **UNVERIFIED**

### Chat modes
- Not an artifact of Gemini CLI. **Not supported** (no chat-mode files
  documented).

---

## 6. MCP server configuration

### File locations
- MCP servers are declared in the `mcpServers` object inside **settings.json**:
  - User: `~/.gemini/settings.json`
  - Workspace: `.gemini/settings.json`
  - System-level (enterprise deployments): see enterprise docs.
    https://geminicli.com/docs/cli/enterprise/
- Extensions declare MCP servers in `gemini-extension.json` (without `trust`
  fields). https://geminicli.com/docs/extensions/reference

https://geminicli.com/docs/tools/mcp-server

### Format / schema (per server entry under `mcpServers.<name>`)
| Field | Type | Meaning |
| --- | --- | --- |
| `command` | string | Executable to launch (stdio transport) |
| `args` | string[] | Command arguments |
| `env` | object | Environment variables |
| `cwd` | string | Working directory |
| `url` | string | Server URL (legacy/HTTP) |
| `httpUrl` | string | HTTP server URL |
| `headers` | object | HTTP headers |
| `timeout` | number | Request timeout (ms) |
| `trust` | boolean | Trust the server (skip confirmation) |
| `includeTools` / `excludeTools` | string[] | Tool filtering |
| `oauth` | object | OAuth configuration |
| `authProviderType` | string | Auth provider selection |

https://geminicli.com/docs/tools/mcp-server
https://geminicli.com/docs/reference/configuration

### Precedence / merge
- If multiple transport fields are present, precedence is **`httpUrl` > `url`
  > `command`**. https://geminicli.com/docs/tools/mcp-server
- Workspace settings override/merge over user settings.
  https://geminicli.com/docs/cli/settings

### Tool naming
- MCP tools appear as `mcp_<server>_<tool>`.
  https://geminicli.com/docs/core/subagents (wildcard syntax) and
  https://geminicli.com/docs/tools/mcp-server

### Size limits
- Not applicable / not documented.

---

## 7. Hooks

### File locations
- Hooks are configured in the `hooks` key of **settings.json** (user,
  workspace, and system tiers follow settings precedence).
  https://geminicli.com/docs/hooks

### Format / schema
```json
{
  "hooks": {
    "BeforeTool": {
      "matcher": "run_shell_command",
      "sequential": true,
      "hooks": [
        {
          "name": "block-rm",
          "type": "command",
          "command": "./scripts/check-command.sh",
          "timeout": 5000,
          "description": "Blocks destructive shell commands"
        }
      ]
    }
  }
}
```
https://geminicli.com/docs/hooks
https://geminicli.com/docs/hooks/reference

Per-event object fields: `matcher` (string, tool/pattern filter),
`sequential` (boolean), `hooks[]` (array of hook definitions).
Hook definition fields: `name`, `type` (currently `"command"`), `command`,
`timeout`, `description`. https://geminicli.com/docs/hooks/reference

### Events
`SessionStart`, `SessionEnd`, `BeforeAgent`, `AfterAgent`, `BeforeModel`,
`AfterModel`, `BeforeToolSelection`, `BeforeTool`, `AfterTool`, `PreCompress`,
`Notification`. https://geminicli.com/docs/hooks

### Hook I/O contract
- Hooks receive JSON on **stdin** and may return JSON on **stdout**.
- Exit codes: `0` = success/allow, `2` = block (feedback returned to the
  model), other = error. https://geminicli.com/docs/hooks/reference
- `hooksConfig.*` settings govern per-hook trust/approval.
  https://geminicli.com/docs/hooks

---

## 8. Permissions / settings

### File locations
- **User:** `~/.gemini/settings.json`
- **Workspace:** `.gemini/settings.json`
- **System-level** (enterprise): documented in enterprise docs.
  https://geminicli.com/docs/cli/enterprise/

https://geminicli.com/docs/cli/settings

### Precedence / merge
- Workspace settings take precedence over user settings (deep merge).
  https://geminicli.com/docs/cli/settings
- Exact precedence between system-level and workspace settings: **UNVERIFIED**
  (enterprise page fetched but precedence order not confirmed in this pass).

### Permission-relevant settings
- `coreTools` / `excludeTools`: allow/deny lists for built-in tools.
  https://geminicli.com/docs/reference/configuration
- Tools prompt for confirmation before executing by default; review prompts
  carefully. https://geminicli.com/docs/reference/tools
- Per-MCP-server `trust` flag controls confirmation skipping.
  https://geminicli.com/docs/tools/mcp-server
- A dedicated permission-rules file (e.g. `.gemini/permissions`) is **not
  documented** — **Not supported** as a distinct artifact.

---

## 9. Plugins / extensions bundles

Gemini CLI's bundle artifact is the **extension**.

### Manifest
- `gemini-extension.json` at the extension root.
  https://geminicli.com/docs/extensions/reference

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string | Extension identifier |
| `version` | string | Semver version |
| `description` | string | Summary |
| `mcpServers` | object | MCP servers (extension entries omit `trust`) |
| `contextFileName` | string | Extension-provided context file name |
| `excludeTools` | string[] | Tools hidden when extension is active |
| `migratedTo` | string | Marks the extension as migrated/replaced |

https://geminicli.com/docs/extensions/reference

- The reference also documents additional manifest fields (e.g. settings,
  themes, plan-related fields); exact schemas for those: **UNVERIFIED** in
  this pass.

### Bundled artifact directories
An extension can bundle:
- `commands/` (custom commands)
- `skills/` (skills)
- `agents/` (subagents)
- `hooks/hooks.json` (hooks)
- `policies/` (policies)

https://geminicli.com/docs/extensions/reference

### Precedence
- Extension-shipped skills sit below user and workspace tiers
  (built-in < extension < user < workspace). https://geminicli.com/docs/cli/skills

---

## Tool / model name mapping

### Built-in tool names (for `tools` fields and `coreTools`/`excludeTools`)
Confirmed in the tools reference / subagent docs:
- `run_shell_command` — shell execution (also triggered by `!` prefix)
- `read_file`, `read_many_files` (also triggered by `@` prefix), `write_file`,
  `replace`
- `grep_search`, `search_file_content`, `glob`, `list_directory`
- `web_fetch`, `web_search`

https://geminicli.com/docs/reference/tools
(The full canonical list and per-tool parameter schemas are on the linked
tool pages; only the names above were verified in this pass.)

### MCP tool naming
- `mcp_<server>_<tool>`; wildcards `mcp_*` and `mcp_server_*` are valid in
  subagent `tools`. https://geminicli.com/docs/core/subagents

### Models
- The `model` field (settings, subagents) accepts Gemini model names; current
  slug list is **UNVERIFIED** here. Note the official banner: unpaid tier
  replaced by Antigravity CLI (June 18, 2026) and Gemini 4 Neon requires
  Antigravity. https://geminicli.com/docs/cli/tutorials/mcp-setup/

---

## Conversion notes (what is lossy)

1. **No scoped rules.** Source artifacts with path globs (Copilot
   `applyTo`, Cursor `.mdc` `globs`) have no Gemini equivalent; conversion to
   GEMINI.md imports loses automatic path scoping.
   https://geminicli.com/docs/cli/gemini-md
2. **Commands are TOML, not Markdown.** Markdown prompt bodies must be wrapped
   in a `prompt = """..."""` string. https://geminicli.com/docs/cli/custom-commands
3. **Positional args only.** `{{args}}` has no named-input equivalent
   (`${input:var}` style), so named-input prompts convert lossily.
   https://geminicli.com/docs/cli/custom-commands
4. **`!{shell}` pre-execution** has no counterpart in most harnesses; must be
   inlined or dropped. https://geminicli.com/docs/cli/custom-commands
5. **Hooks schema is Gemini-specific** (`matcher`/`sequential`/`hooks[]`,
   stdin/stdout JSON, exit-code contract); other harness hook files must be
   rewritten, not copied. https://geminicli.com/docs/hooks/reference
6. **MCP config lives in settings.json**, not a standalone `mcp.json`;
   structure must be re-nested under `mcpServers`.
   https://geminicli.com/docs/tools/mcp-server
7. **Tool names differ** from Copilot aliases (execute/read/edit/search/…) and
   Cursor names; remapping required. https://geminicli.com/docs/reference/tools
8. **Skills have no documented tool restriction** (`allowed-tools` unverified);
   converting a tool-restricted skill is advisory-only.
   https://geminicli.com/docs/cli/creating-skills
9. **No chat modes / no plugins beyond extensions**; extension bundles
   (`gemini-extension.json`) have a different manifest than other harness
   plugin formats. https://geminicli.com/docs/extensions/reference

---

## UNVERIFIED registry (this pass)

- Multi-filename `context.fileName` support.
- GEMINI.md conflict-precedence semantics; size limits (all artifacts).
- Skill frontmatter beyond `name`/`description` (`license`, `allowed-tools`).
- Subagent same-name precedence (user vs workspace); subagent size limits.
- System-level settings precedence vs workspace.
- Extension manifest fields beyond the confirmed set (settings/themes/plan).
- Full built-in tool list and current model slugs.