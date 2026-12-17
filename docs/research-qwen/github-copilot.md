# Harness Research: GitHub Copilot

Research-only reference for harness-bridge conversion. Compiled from official
docs.github.com/en/copilot and code.visualstudio.com/docs pages, current as of
late 2026. Every claim is cited to an official URL; anything not confirmed by
official docs is marked **UNVERIFIED**.

> **Naming note:** GitHub's docs now split "Copilot" surfaces. The
> customization reference pages live under docs.github.com/en/copilot/reference
> and code.visualstudio.com/docs (agent customization moved under
> `/docs/agent-customization/` and `/docs/agents/reference/`).

## Overview & doc URLs consulted

| Topic | URL |
| --- | --- |
| Repository custom instructions | https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions |
| CLI custom instructions | https://docs.github.com/en/copilot/how-tos/copilot-cli/add-repository-instructions |
| Custom agents configuration reference | https://docs.github.com/en/copilot/reference/custom-agents-configuration |
| VS Code custom agent file reference | https://code.visualstudio.com/docs/agents/reference/custom-agent-file-reference |
| Prompt files (concept) | https://docs.github.com/en/copilot/concepts/prompting-and-context/prompt-files |
| Prompt files (VS Code) | https://code.visualstudio.com/docs/agent-customization/prompt-files |
| Agent skills | https://docs.github.com/en/copilot/concepts/agents/about-agent-skills |
| Creating skills | https://docs.github.com/en/copilot/concepts/agents/create-skills (per skill docs) |
| Hooks reference | https://docs.github.com/en/copilot/reference/hooks-reference |
| Hooks (VS Code) | https://code.visualstudio.com/docs/agent-customization/hooks |
| CLI overview / MCP | https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/overview |
| Configure MCP servers | https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/configure-mcp-servers |
| VS Code MCP configuration | https://code.visualstudio.com/docs/agents/reference/mcp-configuration |
| Customization cheat sheet | https://docs.github.com/en/copilot/reference/customization-cheat-sheet |
| Copilot feature matrix | https://docs.github.com/en/copilot/reference/copilot-feature-matrix |
| VS Code agent plugin reference | https://code.visualstudio.com/docs/agents/reference/agent-plugin-reference |
| VS Code custom instructions | https://code.visualstudio.com/docs/agent-customization/custom-instructions |

---

## 1. Instruction / memory files

### File locations
- **Repository-wide:** `.github/copilot-instructions.md` (discovered in the
  repository root, the current working directory, intermediate directories
  between them, and directories nested in the path of files being worked on).
  https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions
- **User/global (CLI):** `$HOME/.copilot/copilot-instructions.md` — applies
  across repositories. `COPILOT_HOME` can relocate `$HOME/.copilot`.
  https://docs.github.com/en/copilot/how-tos/copilot-cli/add-repository-instructions
- **AGENTS.md:** supported; discovered in the standard locations (CLI).
  https://docs.github.com/en/copilot/how-tos/copilot-cli/add-repository-instructions
- **CLAUDE.md / GEMINI.md:** supported at the repository root for
  cross-harness compatibility.
  https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions

### Filename conventions
- Fixed names: `copilot-instructions.md`, `AGENTS.md`, `CLAUDE.md`,
  `GEMINI.md`. No frontmatter required for these files.
  https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions

### Format
- Plain Markdown.

### Precedence / merge
- **Personal > repository > organization** priority for custom instructions.
  https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions
- For `AGENTS.md`, the **nearest** file in the directory hierarchy wins
  (nearest-wins discovery).
  https://docs.github.com/en/copilot/how-tos/copilot-cli/add-repository-instructions

### Size limits
- Not documented for instruction files. **UNVERIFIED** (the 30,000-character
  limit applies to custom agent prompts, see §5).

### Not supported
- No dedicated "memory" artifact beyond these instruction files; no
  auto-generated memories documented. **UNVERIFIED**

---

## 2. Scoped rules (path-specific instructions)

### File locations
- **Repository:** `.github/instructions/**/*.instructions.md` — discovered in
  standard locations but **not** intermediate directories.
  https://docs.github.com/en/copilot/how-tos/copilot-cli/add-repository-instructions
- **User (CLI):** `$HOME/.copilot/instructions/**/*.instructions.md`.
  https://docs.github.com/en/copilot/how-tos/copilot-cli/add-repository-instructions

### Filename conventions
- Must end in `.instructions.md`.

### Format / frontmatter schema
| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `applyTo` | string | yes | Comma-separated glob patterns; instructions apply only to matching files (e.g. `"**/*.ts"`, `"src/**/*.ts,tests/**/*.ts"`) |
| `excludeAgent` | string | no | Exclude this rule from a specific agent; documented values: `"code-review"`, `"cloud-agent"` |

https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions

Minimal example:

```markdown
---
applyTo: "**/*.ts"
---
# TypeScript rules
Use strict typing; avoid `any`.
```

### Precedence / merge
- All matching instruction files apply (additive); no documented conflict
  resolution between overlapping globs. **UNVERIFIED**

### Size limits
- Not documented. **UNVERIFIED**

---

## 3. Skills

### File locations
- **Repository:** `.github/skills/<skill-name>/SKILL.md`; compatibility dirs
  `.claude/skills/` and `.agents/skills/` are also read.
  https://docs.github.com/en/copilot/concepts/agents/about-agent-skills
- **User/global:** `~/.copilot/skills/` and `~/.agents/skills/`.
  https://docs.github.com/en/copilot/concepts/agents/about-agent-skills

### Filename conventions
- Directory name = skill name; entry file `SKILL.md` (Agent Skills open
  standard). https://docs.github.com/en/copilot/concepts/agents/about-agent-skills

### Format / frontmatter schema
| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `name` | string | yes | Skill identifier |
| `description` | string | yes | When to use the skill |
| `license` | string | no | License identifier |
| `allowed-tools` | string | no | Restricts tools the skill may use (docs show e.g. `allowed-tools: shell`) |

https://docs.github.com/en/copilot/concepts/agents/about-agent-skills

### Precedence / merge
- Not explicitly documented for same-name skills across repo/personal dirs.
  **UNVERIFIED**

### Argument placeholders
- None documented. **UNVERIFIED**

### Size limits
- Not documented. **UNVERIFIED**

### Notes
- Skills are model-invoked based on description; skills can bundle scripts and
  resources (progressive disclosure).
  https://docs.github.com/en/copilot/concepts/agents/about-agent-skills
- Skill management/installation tooling is referenced in the skill docs; exact
  CLI commands: **UNVERIFIED**.

---

## 4. Slash commands / prompt files / workflows

### File locations
- **Repository:** `.github/prompts/*.prompt.md`. VS Code and JetBrains IDEs
  can configure a different location.
  https://docs.github.com/en/copilot/concepts/prompting-and-context/prompt-files
- Support is per-IDE: Visual Studio Code, Visual Studio, JetBrains IDEs, and
  Xcode. Copilot CLI support is **not listed** → treat as unsupported/
  **UNVERIFIED** for CLI.
  https://docs.github.com/en/copilot/concepts/prompting-and-context/prompt-files

### Filename conventions
- `<name>.prompt.md`.

### Format / frontmatter schema (VS Code reference)
| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `description` | string | no | Prompt description |
| `name` | string | no | Display name |
| `argument-hint` | string | no | Hint shown for expected arguments |
| `agent` | string | no | Which agent runs the prompt |
| `model` | string | no | Model override |
| `tools` | string[] | no | Tool restrictions |

https://code.visualstudio.com/docs/agent-customization/prompt-files

### Argument placeholders
| Placeholder | Meaning |
| --- | --- |
| `${input:var}` | Prompt the user for a named input variable |
| `${input:var:placeholder}` | Named input with placeholder text |
| `${selection}` | Inject the current editor selection |

https://code.visualstudio.com/docs/agent-customization/prompt-files

### Precedence / merge
- Prompt files are invoked explicitly (not auto-applied); no merge semantics
  documented.

### Size limits
- Not documented. **UNVERIFIED**

### Deprecation / status note
- Prompt files are tied to the **local/IDE harness**; cloud agents do not
  consume them (support limited to IDEs listed above).
  https://docs.github.com/en/copilot/concepts/prompting-and-context/prompt-files

---

## 5. Subagents / custom agents / chat modes

### File locations
- **Repository:** `.github/agents/*.agent.md` (plain `*.md` also accepted).
  https://docs.github.com/en/copilot/reference/custom-agents-configuration
- **User/global (CLI):** `~/.copilot/agents/`.
  https://docs.github.com/en/copilot/reference/custom-agents-configuration
- **Organization / enterprise:** `agents/` directory in the `.github-private`
  configuration repository.
  https://docs.github.com/en/copilot/reference/custom-agents-configuration

### Filename conventions
- `<name>.agent.md` preferred; legacy `<name>.md` accepted.
  https://docs.github.com/en/copilot/reference/custom-agents-configuration
- **Rename note:** VS Code chat mode files `.chatmode.md` were renamed to
  `.agent.md`; `.chatmode.md` is deprecated.
  https://code.visualstudio.com/docs/agents/reference/custom-agent-file-reference

### Format / frontmatter schema
| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `name` | string | yes | Unique agent identifier |
| `description` | string | yes | When to invoke the agent |
| `target` | string | no | Target surface/platform (VS Code reference) |
| `tools` | string[] | no | Tool aliases the agent may use (see mapping below) |
| `model` | string | no | Model slug override |
| `disable-model-invocation` | boolean | no | Prevent the model from auto-invoking this agent |
| `user-invocable` | boolean | no | Whether users can invoke it directly |
| `mcp-servers` | object/array | no | MCP servers available to the agent |
| `metadata` | object | no | Additional metadata; exact subfields **UNVERIFIED** |
| `include-custom-instructions` | boolean | no | (CLI subagents) whether the subagent inherits custom instructions |

https://docs.github.com/en/copilot/reference/custom-agents-configuration

- **Retired field:** `infer` — retired, do not use.
  https://docs.github.com/en/copilot/reference/custom-agents-configuration
- VS Code-only additional fields: `argument-hint`, `advancedOptions`, `agents`,
  `model-policy`, `reasoning-effort`, `skills`, `handoffs`, `hooks`.
  https://code.visualstudio.com/docs/agents/reference/custom-agent-file-reference

### Size limits
- **Prompt body limit: 30,000 characters.**
  https://docs.github.com/en/copilot/reference/custom-agents-configuration

### Precedence / merge
- Agents exist at org/enterprise, repo, and user scopes; exact same-name
  precedence across scopes is **UNVERIFIED** in this pass.

### Chat modes
- Deprecated/renamed into custom agents (`.chatmode.md` → `.agent.md`).
  https://code.visualstudio.com/docs/agents/reference/custom-agent-file-reference
- **Local harness deprecation:** the "Local" harness is deprecated with
  removal scheduled February 2027.
  https://code.visualstudio.com/docs/agents/reference/custom-agent-file-reference

---

## 6. MCP server configuration

### File locations & formats
- **VS Code / IDE:** `.vscode/mcp.json` (workspace) with a `servers` object;
  supports `inputs` for variable substitution and server `type` of
  `stdio` / `http` / `sse`.
  https://code.visualstudio.com/docs/agents/reference/mcp-configuration
- **Copilot CLI:** `~/.copilot/mcp-config.json` (relocatable via `COPILOT_HOME`);
  managed interactively with the `/mcp add` slash command. The GitHub MCP
  server is preconfigured.
  https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/overview
- **Repository/cloud-agent MCP:** "Configure MCP servers for your repository"
  documents a JSON configuration for MCP servers; exact file location for the
  cloud-agent path: **UNVERIFIED** in this pass.
  https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/configure-mcp-servers

### Schema (standard MCP JSON, as used by `.vscode/mcp.json`)
```json
{
  "servers": {
    "my-server": {
      "type": "stdio",
      "command": "node",
      "args": ["server.js"],
      "env": {}
    }
  }
}
```
Field set (`type`, `command`, `args`, `env`, `url` for HTTP/SSE, `inputs`) per
https://code.visualstudio.com/docs/agents/reference/mcp-configuration

### Precedence / merge
- Not documented across the CLI config vs IDE config vs repo config.
  **UNVERIFIED**

### Tool naming
- MCP tool naming convention for Copilot: **UNVERIFIED** (not stated in the
  pages consulted).

---

## 7. Hooks

### File locations
- **Repository:** `.github/hooks/*.json`
- **User/global:** `~/.copilot/hooks/`
- **Inline:** hooks can also be declared in `.github/copilot/settings.json`.
- **Agent-scoped:** agents can declare hooks in their frontmatter.

https://docs.github.com/en/copilot/reference/hooks-reference
https://code.visualstudio.com/docs/agent-customization/hooks

### Format / schema
```json
{
  "version": 1,
  "hooks": {
    "preToolUse": [
      {
        "type": "command",
        "command": "./scripts/check.sh",
        "timeoutSec": 10
      }
    ]
  }
}
```
https://docs.github.com/en/copilot/reference/hooks-reference

| Field | Type | Meaning |
| --- | --- | --- |
| `version` | integer | Schema version (currently `1`) |
| `hooks.<event>[]` | array | Hook definitions per event |
| `type` | string | `"command"` / `"bash"` / `"powershell"` |
| `command` | string | Command to run |
| `timeoutSec` | number | Timeout in seconds |
| OS overrides | — | `windows` / `linux` / `osx` command overrides |

https://docs.github.com/en/copilot/reference/hooks-reference

### Events
`sessionStart`, `sessionEnd`, `userPromptSubmitted`, `preToolUse`,
`postToolUse`, `errorOccurred`.
https://docs.github.com/en/copilot/reference/hooks-reference

### Notes
- The **cloud agent** supports a subset of events and operates on the default
  branch only. https://docs.github.com/en/copilot/reference/hooks-reference
- Hook matcher/filtering semantics beyond the above: **UNVERIFIED**.

---

## 8. Permissions / settings

### File locations
- **CLI configuration directory:** `~/.copilot` (relocatable via `COPILOT_HOME`);
  contains `mcp-config.json`, instructions, agents, skills, hooks.
  https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/overview
- **Org/enterprise policies & feature toggles:** managed via Copilot settings
  (web/dashboard); per-feature availability is tracked in the feature matrix
  and customization cheat sheet.
  https://docs.github.com/en/copilot/reference/copilot-feature-matrix
  https://docs.github.com/en/copilot/reference/customization-cheat-sheet

### Permission artifacts
- A dedicated file-based permission/allowlist schema for the CLI (analogous to
  Claude/Cursor permission files): **UNVERIFIED** / not found in the pages
  consulted. Mark as **Not supported (unconfirmed)**.
- Agent `tools` frontmatter is the closest tool-restriction mechanism.
  https://docs.github.com/en/copilot/reference/custom-agents-configuration

### Size limits
- Not documented. **UNVERIFIED**

---

## 9. Plugins / extensions bundles

- GitHub Copilot does **not** document a first-party "plugin bundle" artifact
  (no manifest bundling rules/skills/agents/hooks/commands the way Cursor
  plugins or Gemini extensions do). **Not supported** as a Copilot-specific
  bundle.
- The nearest analog is the **VS Code agent plugin** (`plugin.json`), which
  packages agent customizations for VS Code.
  https://code.visualstudio.com/docs/agents/reference/agent-plugin-reference
- VS Code **extensions** (Marketplace) remain the general extension mechanism
  for VS Code-based Copilot. (General VS Code extensibility.)
  https://code.visualstudio.com/docs/agents/reference/agent-plugin-reference

---

## Tool / model name mapping

### Tool aliases (agent frontmatter `tools`)
Documented alias groups: `execute`, `read`, `edit`, `search`, `agent`, `web`,
`todo` — with compatible legacy aliases accepted.
https://docs.github.com/en/copilot/reference/custom-agents-configuration

Underlying IDE tool names differ from these aliases; mapping between alias
groups and concrete tool IDs beyond the alias list: **UNVERIFIED**.

### MCP tool naming
- **UNVERIFIED** (not documented in pages consulted).

### Models
- The `model` field accepts Copilot-available model slugs (GPT, Claude, Gemini
  families depending on plan/surface). Exact current slug list: **UNVERIFIED**;
  see the feature matrix / model docs.
  https://docs.github.com/en/copilot/reference/copilot-feature-matrix

---

## Conversion notes (what is lossy)

1. **`applyTo` globs** map cleanly to Cursor `.mdc` `globs`, but have **no**
   Gemini equivalent (scoping lost).
   https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions
2. **`excludeAgent`** has no counterpart in other harnesses; drop or emulate
   manually.
3. **Tool aliases** (`execute`/`read`/`edit`/`search`/`agent`/`web`/`todo`)
   differ from Gemini tool names and Cursor names; remapping required.
   https://docs.github.com/en/copilot/reference/custom-agents-configuration
4. **30,000-char agent prompt limit** forces truncation/splitting when
   converting long agent bodies.
   https://docs.github.com/en/copilot/reference/custom-agents-configuration
5. **Named inputs** (`${input:var}`, `${selection}`) have no equivalent in
   Gemini (`{{args}}` positional) or Cursor commands; lossy.
   https://code.visualstudio.com/docs/agent-customization/prompt-files
6. **Prompt files are IDE-only** (VS Code/VS/JetBrains/Xcode); converting to
   CLI-targeted harnesses loses the invocation surface.
   https://docs.github.com/en/copilot/concepts/prompting-and-context/prompt-files
7. **Hooks JSON schema differs per harness** (`version`/`timeoutSec`/event
   camelCase here vs Gemini PascalCase events vs Cursor's schema); rewrite
   required. https://docs.github.com/en/copilot/reference/hooks-reference
8. **MCP config is split** across `~/.copilot/mcp-config.json` (CLI),
   `.vscode/mcp.json` (IDE), and repo config; conversions must choose a target
   structure.
   https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/overview
9. **No plugin bundle** — bundle artifacts must be decomposed into individual
   files for most targets.
10. **Deprecated surfaces:** `.chatmode.md` (renamed to `.agent.md`) and the
    Local harness (removal Feb 2027) — avoid emitting these.
    https://code.visualstudio.com/docs/agents/reference/custom-agent-file-reference

---

## UNVERIFIED registry (this pass)

- Instruction-file size limits; multi-scope same-name precedence for agents
  and instructions.
- `metadata` subfields; MCP tool naming convention.
- Cloud-agent MCP config file location.
- CLI permission/allowlist file schema.
- Skill management CLI commands; skill same-name precedence.
- Copilot CLI prompt-file support.
- Current model slug list.