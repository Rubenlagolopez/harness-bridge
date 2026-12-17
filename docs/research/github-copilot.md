# GitHub Copilot — Harness Customization Research

> Research date: 2026-12-17. Primary sources: GitHub Docs (`docs.github.com/en/copilot/...`) and VS Code Docs (`code.visualstudio.com/docs/agent-customization/...`, dated 2026-12-15).
> **Key 2026 change:** VS Code now has two agent runtimes: the **Copilot harness** (shared by VS Code, GitHub Copilot app, and GitHub Copilot CLI; reads native Copilot folders and portable formats) and the **Local harness** (`feature(local-harness)`), which is **deprecated and will be removed by February 2027**. Prompt files (`*.prompt.md`) run **only in Local harness sessions**; `.vscode/mcp.json` (`servers` format) and VS Code profile storage are "editor-managed / Local" formats; Copilot-harness artifacts live in native Copilot folders. Sources: https://code.visualstudio.com/docs/agent-customization/overview.md, https://code.visualstudio.com/docs/agent-customization/prompt-files.md, https://code.visualstudio.com/docs/agent-customization/hooks.md, https://code.visualstudio.com/docs/agent-customization/migrate-customizations.md.

## Overview & doc URLs consulted

- https://docs.github.com/en/copilot/reference/customization-cheat-sheet — feature/location/surface matrix
- https://docs.github.com/en/copilot/reference/custom-instructions-support — instruction support per surface
- https://docs.github.com/en/copilot/concepts/prompting-and-context/custom-instructions — precedence, types
- https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions — repo + `.instructions.md`
- https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions — CLI instructions, `@` refs
- https://docs.github.com/en/copilot/concepts/prompting-and-context/prompt-files — prompt files concept
- https://code.visualstudio.com/docs/agent-customization/prompt-files.md — `.prompt.md` schema
- https://code.visualstudio.com/docs/agent-customization/custom-instructions.md and https://code.visualstudio.com/docs/agents/reference/custom-instructions-reference.md
- https://docs.github.com/en/copilot/concepts/agents/copilot-cli/about-custom-agents and https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/create-custom-agents-for-cli
- https://docs.github.com/en/copilot/reference/custom-agents-configuration — agent frontmatter (GitHub/CLI)
- https://code.visualstudio.com/docs/agents/reference/custom-agent-file-reference.md — VS Code agent fields
- https://docs.github.com/en/copilot/concepts/agents/about-agent-skills and https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills
- https://code.visualstudio.com/docs/agents/reference/agent-skills-reference.md and https://code.visualstudio.com/docs/agent-customization/agent-skills.md
- https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers
- https://code.visualstudio.com/docs/agents/reference/mcp-configuration.md
- https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/configure-mcp-servers
- https://docs.github.com/en/copilot/reference/hooks-reference and https://code.visualstudio.com/docs/agent-customization/hooks.md
- https://code.visualstudio.com/docs/agent-customization/migrate-customizations.md
- https://code.visualstudio.com/docs/agents/reference/agent-plugin-reference.md
- https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference
- https://code.visualstudio.com/docs/agent-customization/overview.md

### Surfaces (from cheat sheet: https://docs.github.com/en/copilot/reference/customization-cheat-sheet)
| Feature | VS Code | Visual Studio | JetBrains | Eclipse | Xcode | GitHub.com | Copilot CLI |
|---|---|---|---|---|---|---|---|
| Custom instructions | ✓ | ✓ | P | P | P | ✓ | ✓ |
| Prompt files | ✓ | ✓ | P | ✗ | P | ✗ | ✗ |
| Custom agents | ✓ | ✓ | P | P | P | ✓ | ✓ |
| Subagents | ✓ | ✗ | P | P | P | ✗ | ✓ |
| Agent skills | ✓ | ✓ | P | ✗ | ✗ | ✓ | ✓ |
| Hooks | P | ✗ | ✗ | ✗ | ✗ | ✓ | ✓ |
| MCP servers | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

---

## Artifact kind 1 — Project / global instruction files (always-on)

### Locations & filenames
- **Repository-wide:** `.github/copilot-instructions.md` at repo root. Plain Markdown, natural language, **no YAML frontmatter required**; whitespace between instructions ignored. (https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions, https://code.visualstudio.com/docs/agents/reference/custom-instructions-reference.md)
- **Agent instructions:** `AGENTS.md` (anywhere in repo; nearest file in directory tree takes precedence per GitHub docs; VS Code Copilot discovers root, working dir, intermediate dirs, and along paths to files being worked on and combines applicable instructions), or a single `CLAUDE.md` or `GEMINI.md` at repo root. (https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions, https://code.visualstudio.com/docs/agents/reference/custom-instructions-reference.md)
- **Copilot CLI specifics:** discovers in "standard locations" (repo root, cwd, intermediate dirs, nested dirs along paths of files worked on): `.github/copilot-instructions.md`, `AGENTS.md`, `CLAUDE.md` (also `.claude/CLAUDE.md`), `GEMINI.md`; user `$HOME/.copilot/copilot-instructions.md` and `$HOME/.copilot/instructions/**/*.instructions.md` (`COPILOT_HOME` overrides `$HOME/.copilot`); extra directories in `COPILOT_CUSTOM_INSTRUCTIONS_DIRS` (comma-separated) for `AGENTS.md` and `*.instructions.md`. `/instructions` shows/toggles files per session. (https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions)
- **VS Code Copilot harness user scope:** `~/.copilot/copilot-instructions.md` (general), `~/.copilot/instructions/**/*.instructions.md` (modular). (https://code.visualstudio.com/docs/agents/reference/custom-instructions-reference.md)
- **GitHub.com:** personal instructions (UI), organization instructions (UI; org Copilot Business/Enterprise; supported for GitHub website sessions + code review, **not local client sessions**). (https://docs.github.com/en/copilot/concepts/prompting-and-context/custom-instructions)
- **Code review only:** `REVIEW.md` also recognized as agent instructions on GitHub.com. (https://docs.github.com/en/copilot/reference/custom-instructions-support)

### Format & schema
- Instruction files (`copilot-instructions.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) are plain Markdown with **no frontmatter fields**. (https://code.visualstudio.com/docs/agents/reference/custom-instructions-reference.md)
- Personal/org instructions on GitHub.com are entered in UI, not files.

### Minimal real example
From https://docs.github.com/en/copilot/concepts/prompting-and-context/custom-instructions:
```markdown
# Project Overview

This project is a web application that allows users to manage their tasks and to-do lists. It is built using React and Node.js, and uses MongoDB for data storage.

## Libraries and Frameworks
- React and Tailwind CSS for the frontend.
- Node.js and Express for the backend.
- MongoDB for data storage.

## Coding Standards
- Use semicolons at the end of each statement.
- Use single quotes for strings.
- Use function based components in React.
- Use arrow functions for callbacks.
```

### References / imports (`@file`)
- In `.github/copilot-instructions.md`, `AGENTS.md`, or `CLAUDE.md`: `@` followed by a **relative path** includes another file. Copilot CLI reads the referenced file immediately and supports references within referenced files. Must stay within the repository (or within the custom instructions dir for local instructions); absolute paths and `~/` are **not** loaded. **Not expanded in `GEMINI.md` or `*.instructions.md`.** (https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions)
- Markdown links in instructions point to supporting docs but do not guarantee inclusion; IDE harnesses use their native mechanisms. (https://code.visualstudio.com/docs/agents/reference/custom-instructions-reference.md)

### Precedence / merge
- **CLI, VS Code, Visual Studio:** combine applicable instruction files; **no general precedence order**; CLI removes duplicate identical copies of user-level `copilot-instructions.md`, repo-wide, and agent instructions. Avoid conflicts. (https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions, https://docs.github.com/en/copilot/concepts/prompting-and-context/custom-instructions)
- **GitHub.com Chat / cloud agent / code review:** order high → low: **Personal instructions → repository path-specific instructions (`.github/instructions/**/*.instructions.md`) → repository-wide `.github/copilot-instructions.md` → agent instructions (`AGENTS.md` etc.) → organization instructions**; all relevant sets are provided. (https://docs.github.com/en/copilot/concepts/prompting-and-context/custom-instructions)
- Applicable files are combined even when a path-specific file also matches. (https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions)

### Size limits
- No hard limit documented. The official "onboard repo" prompt instructs "Instructions must be no longer than 2 pages" — a writing guideline, not enforced. (https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions)

### Support matrix caveat
- GitHub.com path-specific instructions currently supported **only** for Copilot cloud agent and Copilot code review. VS Code Copilot Chat supports repo-wide, path-specific, `AGENTS.md`; Copilot code review in VS Code only repo-wide. (https://docs.github.com/en/copilot/reference/custom-instructions-support)

---

## Artifact kind 2 — Scoped / conditional rules (`*.instructions.md`)

Copilot has no standalone "rule" type separate from instructions; conditional/glob-scoped behavior is expressed with `.instructions.md` files.

### Locations & naming
- `.github/instructions/**/NAME.instructions.md` — must end with `.instructions.md`; subdirectories allowed and searched recursively. VS Code also recognizes `.claude/rules/*.md` (Claude harness format, `paths` array). (https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions, https://code.visualstudio.com/docs/agents/reference/custom-instructions-reference.md)
- User modular: `~/.copilot/instructions/**/*.instructions.md`. (https://code.visualstudio.com/docs/agents/reference/custom-instructions-reference.md)
- Extra search locations in VS Code: `chat.instructionsFilesLocations` (supported, editor-only; not inherited by Copilot CLI/app). (same)

### Frontmatter schema
From https://code.visualstudio.com/docs/agents/reference/custom-instructions-reference.md and https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `applyTo` | string | no (for automatic scoping effectively yes) | One or more **comma-separated glob patterns** matching files. No default pattern; pattern relative to workspace/project root (not the instructions dir). |
| `excludeAgent` | string | no | `"code-review"` or `"cloud-agent"` — prevents that feature from using the file. If omitted both use it. Files with `excludeAgent: "cloud-agent"` are also ignored by Copilot CLI. |
| `name` | string | no | Display name in VS Code UI (defaults to filename). |
| `description` | string | no | Task description; in VS Code **Local** sessions the agent can use it to load the file on demand (not an extra restriction on `applyTo`). |

- Glob semantics: `*` (current dir), `**`/`**/*` (all files), `*.py`, `**/*.py`, `src/*.py`, `src/**/*.py`, comma-separated patterns e.g. `"**/*.ts,**/*.tsx"`. (https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions)
- In VS Code Local, omitting both `description` and `applyTo` leaves file available only for manual attachment. (https://code.visualstudio.com/docs/agents/reference/custom-instructions-reference.md)
- No `alwaysApply`, `globs` (Cursor-style), or agent-requested/manual activation types beyond the above. For always-on use `copilot-instructions.md`/`AGENTS.md`.

### Minimal real example
From https://code.visualstudio.com/docs/agent-customization/custom-instructions.md:
```markdown
---
applyTo: 'tests/**/*.py'
---
# Python tests

* Reuse fixtures from `tests/conftest.py` instead of duplicating setup.
* Name tests `test_<behavior>_<condition>`.
* Run `python -m pytest <test-file>` after changing a test.
```
Exclusion example (https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions):
```markdown
---
applyTo: "**"
excludeAgent: "code-review"
---
```

### Merge / activation
- Included only when `applyTo` matches a file Copilot is working with; combined with repo-wide instructions when both exist. In VS Code Local, `chat.includeApplyingInstructions` controls auto-attachment. Disabled files via `/instructions` (CLI) are excluded. (https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions, https://code.visualstudio.com/docs/agents/reference/custom-instructions-reference.md)
- Argument placeholders: **not supported** in instruction files. Manual attachment: VS Code "Add Context" > Instructions (or attach file context). (https://code.visualstudio.com/docs/agent-customization/custom-instructions.md)

---

## Artifact kind 3 — Agent Skills (`SKILL.md`)

### Locations
- **Project:** `.github/skills/<skill-name>/SKILL.md`, `.claude/skills/<skill-name>/SKILL.md`, `.agents/skills/<skill-name>/SKILL.md`. (https://docs.github.com/en/copilot/concepts/agents/about-agent-skills, https://docs.github.com/en/copilot/reference/customization-cheat-sheet)
- **Personal:** `~/.copilot/skills/<skill-name>/SKILL.md`, `~/.agents/skills/<skill-name>/SKILL.md`. For cloud sandbox sessions personal skills must be in `.copilot/skills` in the dotfiles repo (not GitHub-Actions-based sessions). (same)
- VS Code harness table: Copilot project `.github/skills/`, personal `~/.copilot/skills/`; Local also reads `.claude/skills`, `.agents/skills`, `~/.claude/skills`, `~/.agents/skills`. (https://code.visualstudio.com/docs/agents/reference/agent-skills-reference.md)
- **CLI precedence (dedup by `name` field, first found wins):** `.github/skills/` → `.agents/skills/` → `.claude/skills/` → parents → `~/.copilot/skills/` → `~/.agents/skills/` → plugin skills → `COPILOT_SKILLS_DIRS`/config; skills override commands. Plugin skills with colliding names are silently ignored (project/personal win). (https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference)
- Installed via `gh skill` (GitHub CLI) or custom agent `skills` field; VS Code extension contribution point `chatSkills` in `package.json` (`{ "contributes": { "chatSkills": [{ "path": "./skills/my-skill/SKILL.md" }] } }`); MCP-server-provided skills in VS Code require `chat.agentHost.mcpSkills.enabled`. (https://docs.github.com/en/copilot/concepts/agents/about-agent-skills, https://code.visualstudio.com/docs/agents/reference/agent-skills-reference.md)

### Format & schema
`SKILL.md` with YAML frontmatter + Markdown body; skill folder may include scripts, references, assets (all files in directory discovered and made available). (https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills)

Fields from https://code.visualstudio.com/docs/agents/reference/agent-skills-reference.md:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string | yes | Lowercase letters, numbers, hyphens only; max 64 chars; must match parent directory; no slashes/colons/dots/namespaces (invalid chars → silently fails to load). |
| `description` | string | yes | What + when to use; max 1024 chars. |
| `argument-hint` | string | no | Hint shown in chat input when invoked as slash command, e.g. `[test file] [options]`. |
| `user-invocable` | boolean | no | Default `true`. `false` hides from `/` menu but allows model auto-load. |
| `disable-model-invocation` | boolean | no | Default `false`. `true` = only manual `/` invocation. |
| `context` | string | no | VS Code: `fork` runs the skill in a dedicated subagent; default inline. Requires `github.copilot.chat.skillTool.enabled`. |

Fields documented additionally by GitHub CLI docs (https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills): `name` (required), `description` (required), `license` (optional), `allowed-tools` (optional; pre-approves listed tools e.g. `allowed-tools: shell`; warning: in Copilot CLI omitting a tool from `allowed-tools` does not guarantee a permission prompt; existing permission settings/approvals can still allow it). `allowed-tools` is not listed in the VS Code reference — treat as CLI/cloud-surface field (surface difference).

### Minimal real example
From https://code.visualstudio.com/docs/agent-customization/agent-skills.md:
```markdown
---
name: test-changes
description: Run relevant project tests and report the results. Use when validating a code change.
---

# Test changes

1. Identify the tests that cover the changed code.
1. Run them using the test commands documented in this repository.
1. Report what passed, what failed, and any checks you couldn't run.
```
CLI example with `allowed-tools` (https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills):
```markdown
---
name: image-convert
description: Converts SVG images to PNG format. Use when asked to convert SVG files.
allowed-tools: shell
---
```

### Invocation & placeholders
- Automatic by description; `/skill-name` slash invocation; plugin skills namespaced `/my-plugin:test-runner` (do not put prefixes in `name`). CLI: `/skills list`, `/skills get NAME`, `/skills add DIR`, `/skills reload`, `/skills remove NAME`, `copilot skill ...`. (https://code.visualstudio.com/docs/agents/reference/agent-skills-reference.md, https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills)
- No argument placeholder substitution syntax is documented (no `$ARGUMENTS`, `{{args}}`, `${input:x}`). `argument-hint` is display-only. Text typed after `/skill-name` is passed as free text (the latter behavior from third-party comparison, **UNVERIFIED** officially).

---

## Artifact kind 4 — Custom slash commands / prompt files (`*.prompt.md`)

**Status: legacy / Local-only.** Prompt files run only in VS Code **Local** harness sessions (Chat view); Local harness is deprecated and removed by February 2027. The Copilot harness, Copilot CLI, and GitHub.com do not load `*.prompt.md`; convert reusable workflows to agent skills (conversion adds `disable-model-invocation: true` and drops `agent`, `model`, `tools` selection). (https://code.visualstudio.com/docs/agent-customization/prompt-files.md, https://code.visualstudio.com/docs/agent-customization/migrate-customizations.md, https://docs.github.com/en/copilot/reference/customization-cheat-sheet)

### Locations
- Workspace: `.github/prompts/*.prompt.md`; user: VS Code profile storage (synced via Settings Sync "Prompts and Instructions"); extra locations via `chat.promptFilesLocations`. (https://code.visualstudio.com/docs/agent-customization/prompt-files.md)

### Format & schema
Markdown with `.prompt.md` extension; optional YAML frontmatter: (https://code.visualstudio.com/docs/agent-customization/prompt-files.md)

| Field | Type | Required | Meaning |
|---|---|---|---|
| `description` | string | no | Short description. |
| `name` | string | no | Prompt name after `/`; defaults to filename. |
| `argument-hint` | string | no | Hint shown in chat input. |
| `agent` | string | no | `ask`, `agent`, `plan`, or name of a custom agent; default current agent; if `tools` specified default agent is `agent`. |
| `model` | string | no | Model for running prompt; default current picker model. |
| `tools` | array of strings | no | Tools available for this prompt (built-in, MCP, extension). `<server name>/*` for all tools of an MCP server. Tool-set references deprecated. |

- Body Markdown prompt. File refs: Markdown links (relative to prompt file or `~/...`) or `#file:`; tool ref: `#tool:<tool-name>`. Input variables: `${input:variableName}`, `${input:variableName:placeholder}` (plain text substitution that models generally understand); built-in variables like `${selection}`. (same)
- Tool list priority: prompt file `tools` > referenced custom agent `tools` > selected agent defaults. (same)

### Minimal real example
From https://code.visualstudio.com/docs/agent-customization/prompt-files.md:
```markdown
---
name: review-api-security
agent: agent
description: Review a REST API implementation for common security risks
argument-hint: [API folder or file]
---
Review the REST API implementation identified by the user. If no path is provided, ask which folder or file to review.

Check authentication, authorization, input validation, sensitive-data handling, and rate limiting. Do not claim that a control exists unless the available code demonstrates it.

Return a Markdown TODO list grouped by high, medium, and low priority. For each item, cite the relevant file and explain the risk. If you find no issue in a category, say what you checked.
```

### Invocation, size limits
- `/name` in Local chat, **Chat: Run Prompt**, editor play button. (same)
- Size limits: none documented.

---

## Artifact kind 5 — Custom agents / subagents (`*.agent.md`, legacy `*.chatmode.md`)

### Locations
- **Workspace:** `.github/agents/` with `.agent.md` or `.md` files (VS Code editor); `.claude/agents/*.md` Claude format. (https://code.visualstudio.com/docs/agents/reference/custom-agent-file-reference.md)
- **User (Copilot):** `~/.copilot/agents/`; Claude-format user `~/.claude/agents/`. (same)
- **GitHub.com org/enterprise:** `/agents/AGENT-NAME.md` in the org's `.github` or `.github-private` repository (org-level) or a designated `.github-private` repository (enterprise-level). (https://docs.github.com/en/copilot/reference/customization-cheat-sheet)
- **Legacy:** custom agents were "custom chat modes"; `.chatmode.md` files must be renamed to `.agent.md` and moved to a supported location. (https://code.visualstudio.com/docs/agents/reference/custom-agent-file-reference.md)
- **CLI precedence (dedup by ID = filename minus `.agent.md`/`.md`; subdirectory names joined with `--`, e.g. `security/security-auditor.agent.md` → `security--security-auditor`):** `~/.copilot/agents/` → project `.github/agents/` → parent `.github/agents/` → project/parent `.claude/agents/` → `--add-dir` roots → plugin agents → remote org/enterprise agents. Note: **if personal and repository agents share the same ID, the personal agent is used.** (https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/create-custom-agents-for-cli, https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference)
- **GitHub.com/cloud dedup:** filename (minus `.md`/`.agent.md`) is the dedup key; **lowest level overrides higher**: repository > organization > enterprise. (https://docs.github.com/en/copilot/reference/custom-agents-configuration)
- **Built-in CLI agents:** `explore`, `general-purpose`, `code-review`, `research`, `rubber-duck`, `security-review`. (https://docs.github.com/en/copilot/concepts/agents/copilot-cli/about-custom-agents)

### Format & schema
Markdown with YAML frontmatter + body (agent instructions; max **30,000 characters** for the prompt per GitHub docs). (https://docs.github.com/en/copilot/reference/custom-agents-configuration)

GitHub-wide fields (https://docs.github.com/en/copilot/reference/custom-agents-configuration):

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string | no | Display name. |
| `description` | string | **yes** | Purpose/capabilities (drives inference). |
| `target` | string | no | `vscode` or `github-copilot` (editor schema selection); default both. |
| `tools` | list of strings OR comma-separated string | no | Allowed tools. Unset = all tools; `["*"]` = all; `[]` = none. Aliases case-insensitive: `execute` (aliases `shell`, `Bash`, `powershell`), `read` (`Read`, `NotebookRead`), `edit` (`Edit`, `MultiEdit`, `Write`, `NotebookEdit`), `search` (`Grep`, `Glob`), `agent` (`custom-agent`, `Task`), `web` (`WebSearch`, `WebFetch`), `todo` (`TodoWrite`). MCP tools `server/tool` or `server/*`; extension tools `azure.some-extension/some-tool`; unknown names ignored. |
| `model` | string | no | Model for execution; unset inherits default. |
| `disable-model-invocation` | boolean | no | `true` = must be manually selected (cloud won't auto-use); default `false`; equivalent to `infer: false`. |
| `user-invocable` | boolean | no | `false` = cannot be selected by user, programmatic only; default `true`. |
| `infer` | boolean | no | **Retired**; use `disable-model-invocation`/`user-invocable`. |
| `mcp-servers` | object | no | Agent-scoped MCP servers (YAML map). **Not used in VS Code and other IDE custom agents** (GitHub/cloud/CLI). |
| `metadata` | object (string→string) | no | Annotations. Not used in VS Code/IDE. |

Additional fields in VS Code reference (https://code.visualstudio.com/docs/agents/reference/custom-agent-file-reference.md):
- `argument-hint` (string, Local chat input; not supported by Copilot schema), `advancedOptions` (object, Local only), `agents` (string[], Local subagent allowlist), `model-policy` (`preferred` default | `required`), `reasoning-effort` (string), `skills` (string[] names of skills loaded into agent context in Copilot), `deferred-tool-loading` (bool), `strict-tools-list` (bool), `include-custom-instructions` (bool), `github` ({toolsets: [], permissions: {}}), `mcp-servers` (object|null), `handoffs` (array; Local only; in Copilot translated to `request_agent_handoff` instructions at session launch when `chat.agentHost.handoffs.enabled` is on), `hooks` (event map; agent-scoped hooks, CLI/Copilot), `target`, `user-invocable`, `disable-model-invocation`.
- VS Code caveat: editor schema support ≠ runtime support. When converting agent files to SDK custom-agent config (incl. plugin-provided), VS Code does **not** forward `model-policy`, `mcp-servers`, `github`, `deferred-tool-loading`, `strict-tools-list`, `include-custom-instructions`. Copilot doesn't accept `handoffs`, `agents`, `argument-hint`, `advancedOptions` per the Copilot schema. (same)
- Copilot CLI-specific fields: `strict-tools-list: true` omits default tools for delegated subagents; `include-custom-instructions: true` keeps repository instructions for subagents (subagents do NOT follow repo custom instructions by default); `model-policy: required`; `argument-hint`/`handoffs` currently not supported for cloud. (https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/create-custom-agents-for-cli, https://docs.github.com/en/copilot/reference/custom-agents-configuration)

### Minimal real examples
VS Code (https://code.visualstudio.com/docs/agent-customization/custom-agents.md):
```markdown
---
name: Reviewer
description: Review code for incorrect behavior and missing tests without editing files
tools: ['read', 'search']
---
Review the code supplied in the request. Read related code and tests
when needed to check the behavior.

Focus on:
* Incorrect behavior and unhandled errors.
* Missing tests for important behavior and error cases.

Report only actionable findings. For each finding, include the file
and line, the problem, its impact, and a suggested fix or test.
If you find no issues, say so and note anything you couldn't verify.

Do not edit files or run terminal commands.
```
CLI with local model (https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/create-custom-agents-for-cli):
```markdown
---
name: local-coder
description: >
  Use for small, well-defined coding tasks, such as a
  single-file change or a focused test fix.
model: LOCAL-PROVIDER/LOCAL-MODEL
model-policy: required
tools: ["read", "grep", "glob", "edit", "execute"]
strict-tools-list: true
include-custom-instructions: true
---

Complete only the requested task. Inspect the relevant
code, make the smallest correct change, and run focused
checks. Report what changed and any remaining issues.
```
Cloud agent with MCP (https://docs.github.com/en/copilot/reference/custom-agents-configuration):
```yaml
---
name: my-custom-agent-with-mcp
description: Custom agent description
tools: ['tool-a', 'tool-b', 'custom-mcp/tool-1']
mcp-servers:
  custom-mcp:
    type: 'local'
    command: 'some-command'
    args: ['--arg1', '--arg2']
    tools: ["*"]
    env:
      ENV_VAR_NAME: ${{ secrets.COPILOT_MCP_ENV_VAR_VALUE }}
---
Prompt with suggestions for behavior and output
```

### Body placeholders / references
- Copilot schema body placeholders (case-sensitive): `{{cwd}}`, `{{homedir}}`, `{{configDir}}`, `{{grepToolName}}`, `{{globToolName}}`, `{{shellToolName}}`, `{{shellCommandExamples}}`. Local-only `#file:` and `#tool:` refs are unsupported for Copilot — use Markdown links. (https://code.visualstudio.com/docs/agents/reference/custom-agent-file-reference.md)
- Invocation: CLI `/agent`, `copilot --agent <ID|name>`, natural language/inference; VS Code agent dropdown; GitHub.com agents tab/panel/issue assignment. (https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/create-custom-agents-for-cli)

---

## Artifact kind 6 — MCP server config

Copilot has **three different MCP schemas** depending on surface. Do not mix them.

### A. Portable Copilot format (Copilot harness: VS Code Copilot, Copilot CLI, Copilot app)
- **User:** `$COPILOT_HOME/mcp-config.json` or `~/.copilot/mcp-config.json`. **Workspace root:** `.mcp.json` (top-level `mcpServers`); CLI also reads `.github/mcp.json` (shared, committed) and walks from cwd up to repo root loading `.mcp.json`/`.github/mcp.json` at each level. (https://code.visualstudio.com/docs/agents/reference/mcp-configuration.md, https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers)
- **CLI precedence:** in same directory `.mcp.json` > `.github/mcp.json`; closer to cwd wins on server-name conflict; project > user `mcp-config.json`; plugin MCP servers last-wins (plugin overrides existing same-name server); `--additional-mcp-config` highest. Project-level files accept either `{ "mcpServers": {...} }` or bare top-level server map; loaded only after folder trust in interactive mode. `.vscode/mcp.json` is **not read** by Copilot CLI. (https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers, https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference)
- **Fields** (https://code.visualstudio.com/docs/agents/reference/mcp-configuration.md):

| Field | Applies to | Meaning |
|---|---|---|
| `type` | all | `stdio`, `http`, or `sse` (legacy). (CLI example uses `"local"` for stdio in `mcp-config.json`; cloud accepts `local`, `stdio`, `http`, `sse` — docs inconsistency worth normalizing to `stdio`/`http`.) |
| `command`, `args` | stdio | Executable and args. |
| `env` | stdio | Env strings (supports `${NAME}`, `${NAME:-default}`). |
| `cwd` | stdio | Working directory (supported in user config form; not workspace-root form). |
| `url`, `headers` | http/sse | Endpoint and headers. |
| `tools` | all | Tool names available; `["*"]` = all (doesn't bypass approvals). |
| `oauthClientId` | http/sse | Pre-registered OAuth client id (flat field). |

- Env references: `${NAME}` or `${NAME:-default}` (braced form recommended; bare `$NAME` treated literally by the VS Code MCP client). No `inputs`, `envFile`, `dev`, `sandboxEnabled` in portable files. (same)
- Example (https://code.visualstudio.com/docs/agents/reference/mcp-configuration.md):
```json
{
  "mcpServers": {
    "playwright": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@playwright/mcp@latest"],
      "tools": ["*"]
    }
  }
}
```
CLI `~/.copilot/mcp-config.json` example (https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers):
```json
{
  "mcpServers": {
    "playwright": {
      "type": "local",
      "command": "npx",
      "args": ["@playwright/mcp@latest"],
      "env": {},
      "tools": ["*"]
    },
    "context7": {
      "type": "http",
      "url": "https://mcp.context7.com/mcp",
      "headers": { "CONTEXT7_API_KEY": "YOUR-API-KEY" },
      "tools": ["*"]
    }
  }
}
```
- CLI commands: `/mcp add`, `copilot mcp add SERVER -- CMD [ARGS]` / `--transport http`, `/mcp list|get|edit|remove|disable|enable`, `/mcp search` (registry). (same)

### B. Editor-managed VS Code format (`.vscode/mcp.json`, profile `mcp.json`) — Local harness / deprecated for Copilot
- Top-level `servers`, `inputs`, `sandbox`. Stdio: `type: "stdio"`, `command`, `args`, `cwd` (supports `${workspaceFolder}`), `env`, `envFile`, `dev` {watch, debug}, `sandboxEnabled`, `sandbox` {filesystem.allowWrite/denyRead/denyWrite, network.allowedDomains/deniedDomains}. HTTP/SSE: `type: "http"|"sse"`, `url`, `headers`, `oauth` {clientId} (client secret stored in VS Code secret storage). `inputs`: `promptString` {id, description, default, password}, `pickString` {id, description, options, default}, `command` {id, command, args}; referenced as `${input:id}`. (https://code.visualstudio.com/docs/agents/reference/mcp-configuration.md)
- VS Code can forward eligible `.vscode/mcp.json`/profile entries into Copilot sessions, but rejects `${input:...}`/`${command:...}`; `tools: ["*"]` is added on migration; `cwd`/`envFile`/SSE/oauth/minimum-version/dev/sandbox are not migrated automatically. (https://code.visualstudio.com/docs/agent-customization/migrate-customizations.md)

### C. GitHub.com repository MCP settings (cloud agent, automations, code review)
- Entered as JSON in repo Settings → Copilot → MCP servers (not a repo file). Top-level `mcpServers`; required per server: `tools` (string[], `*` allowed), `type` (`local`|`stdio`|`http`|`sse`); local: `command`, `args`, `env`; remote: `url`, `headers`. Variable substitution: `$COPILOT_MCP_*`, `${COPILOT_MCP_*}`, `${COPILOT_MCP_*:-default}`; secrets/variables must be Agents secrets/variables named with prefix `COPILOT_MCP_`. Cloud only supports MCP tools (no resources/prompts) and no remote OAuth. Built-in `github` (read-only scoped) and `playwright` servers enabled by default. (https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/configure-mcp-servers)
- Custom agent `mcp-servers` YAML is a YAML representation of this format; `stdio` maps to `local`; `tools` required per server in examples; `${{ secrets.X }}`/`${{ vars.X }}` extra syntax. (https://docs.github.com/en/copilot/reference/custom-agents-configuration)
- Also: Copilot connectors (managed service connections, preview) and GitHub MCP registry; organization registry/allowlist policies apply to CLI. (https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers)

---

## Artifact kind 7 — Hooks

### Locations & order (Copilot harness: VS Code Copilot, Copilot app, Copilot CLI)
- **Repository:** `.github/hooks/*.json` at repo root.
- **User:** `~/.copilot/hooks/*.json` (`$COPILOT_HOME/hooks/` if set).
- **Inline `hooks` map:** `.github/copilot/settings.json`, `.github/copilot/settings.local.json`, `~/.copilot/settings.json` (NOT `~/.copilot/config.json`), and cross-tool repo `.claude/settings.json` / `.claude/settings.local.json`.
- **Plugins:** `hooks.json` or `hooks/hooks.json` in plugin; Agent Plugins 1.0 → `com.github.copilot/hooks/hooks.json`.
- **Policy (CLI):** `/etc/github-copilot/policy.d/*.json` (Linux/macOS), `C:\ProgramData\GitHub\Copilot\policy.d\*.json` + Windows registry `HKLM\Software\Policies\GitHub\Copilot`.
- Load order policy → user → project → plugins; **all matching hook entries run** (a repo hook does not replace user/plugin hooks). Repo/custom-agent hooks require trusted folder. (https://docs.github.com/en/copilot/reference/hooks-reference, https://code.visualstudio.com/docs/agent-customization/hooks.md)
- **Cloud agent:** only `.github/hooks/*.json` from the cloned repo; Linux sandbox, only `bash` (or `command` fallback) honored; subset of events (no `notification`; `preToolUse` `ask` treated as deny; `preCompact` auto only). (https://docs.github.com/en/copilot/reference/hooks-reference)

### Schema (version 1)
From https://docs.github.com/en/copilot/reference/hooks-reference and https://code.visualstudio.com/docs/agent-customization/hooks.md:
```json
{
  "version": 1,
  "hooks": {
    "preToolUse": [
      {
        "type": "command",
        "command": "node .github/hooks/log-tool-use.cjs",
        "timeoutSec": 10
      }
    ]
  }
}
```
Top-level: `version` (number, must be `1`), `hooks` (map event → array of hook entries), optional `disableAllHooks` (bool; in standalone file skips that file's hooks; in repository settings skips hooks from all non-policy sources for that repo).

Hook entries:
- **Command**: `type: "command"` (optional, defaults to command), `command` (string, cross-platform fallback copied to bash/powershell), `bash` (string, Unix), `powershell` (string, Windows), `exec` + `args` (CLI only, shell-free), `cwd` (string, repo-relative or absolute), `env` (object, supports expansion), `timeoutSec` (number, seconds, default 30), `timeout` (alias seconds; `timeoutSec` wins).
- **HTTP**: `type: "http"`, `url` (https only unless localhost allowed), `headers` (object), `allowedEnvVars` (string[]), `timeoutSec`/`timeout`. `preToolUse`/`permissionRequest` require https (response can grant permissions).
- **Prompt**: `type: "prompt"`, `prompt` (string, natural language or slash command); only `sessionStart`, CLI only for new interactive sessions (not resume / `-p`).
- **Matcher**: `matcher` regex on `notification` (`notification_type`), `permissionRequest` (`toolName`), `preCompact` (`manual`|`auto`), `subagentStart` (agent name, full-match regex `^(?:...)$`). Matcher support on other events / Claude-format matcher semantics apply to PascalCase `PreToolUse` (tokens/regex matched against Claude tool names, e.g. `Bash`, `Edit|Write`). Whether `matcher` works on camelCase `preToolUse` is **UNVERIFIED** (docs only describe it for the listed events).

### Events
(https://docs.github.com/en/copilot/reference/hooks-reference)
`agentStop`, `errorOccurred`, `notification`, `permissionRequest`, `postToolUse`, `postToolUseFailure`, `preCompact`, `preToolUse`, `sessionEnd`, `sessionStart`, `subagentStart`, `subagentStop`, `userPromptSubmitted`, `userPromptTransformed`.
- Two payload formats by event-name casing: **camelCase** event (`preToolUse`) → camelCase fields (`sessionId`, `timestamp` epoch-ms, `cwd`, `toolName`, `toolArgs`, `toolResult`); **PascalCase** alias (`PreToolUse`, `SessionStart`, `Stop`, `SubagentStop`, etc.) → VS Code compatible snake_case fields (`session_id`, `timestamp` ISO 8601, `cwd`, `tool_name`, `tool_input`, `tool_result`).
- `preToolUse` output: top-level `permissionDecision` (`"allow"` | `"deny"` | `"ask"`), `permissionDecisionReason`, `modifiedArgs`; return `{}` for no decision. `postToolUse`: top-level `additionalContext`. `sessionStart`/`subagentStart`: `additionalContext` (joined with `\n\n`, capped at 10 MiB combined). `agentStop`/`subagentStop` `decision: "block"` forces continuation. `userPromptSubmitted`: `modifiedPrompt` only honored by SDK programmatic hooks.
- Exit codes / failure: command `preToolUse` errors and non-zero exits **deny** (fail-closed); **timeouts are fail-open** (normal permission flow). HTTP `preToolUse` fail-open. Output bounded at 10 MiB. Progress messages via stdout lines `{"type":"progress","message":"..."}` (CLI; stripped before final JSON parse).
- Agent-scoped hooks (CLI only): `hooks` map in custom agent frontmatter (event names runtime or PascalCase aliases; `command`, `windows`/`linux`/`osx` overrides; paths relative to repo root; scoped `Stop` maps to `SubagentStop`; remote/org-hosted agent definitions don't run scoped hooks). Example: (https://docs.github.com/en/copilot/reference/hooks-reference)
```yaml
---
name: formatter
description: Formats changed files
hooks:
  PostToolUse:
    - type: command
      command: ./scripts/format-changed-files.sh
      windows: ./scripts/format-changed-files.ps1
---
Format the files you change.
```
- **Deprecated VS Code Local hooks format:** different contract (PascalCase map without `version`, `command` with `windows`/`linux`/`osx` overrides, `timeout` seconds default 30, nested `hookSpecificOutput.permissionDecision`/`updatedInput`/`additionalContext`, exit 2 blocking, tool fields `tool_name`/`tool_input`/`tool_use_id`). Local discovers user/repo hook files, `chat.hookFilesLocations`, agent/plugin hooks, Claude settings (with `chat.useClaudeHooks`). Migration is manual/agent-assisted; no automatic hook conversion. (https://code.visualstudio.com/docs/agent-customization/migrate-customizations.md, https://code.visualstudio.com/docs/agent-customization/hooks.md)
- Trust controls: `chat.useHooks` (User setting) turns off repository and custom-agent hooks; not a global switch (user hooks, policy hooks, plugin hooks still run). (https://code.visualstudio.com/docs/agent-customization/hooks.md)

---

## Artifact kind 8 — Permissions / settings

- **No portable, repo-level permissions artifact** (no allow/deny rule file equivalent to Claude/Gemini/Cursor). Enforcement/controls are spread across:
  - **Tool restriction per custom agent:** `tools` allowlist (`[]` = none, `["*"]` or omitted = all) — a capability restriction, not a user-approval policy. (https://docs.github.com/en/copilot/reference/custom-agents-configuration)
  - **Hooks:** `preToolUse` (`permissionDecision: allow|deny|ask`, fail-closed on command error, fail-open on timeout) and `permissionRequest` (can allow/deny programmatically). (https://docs.github.com/en/copilot/reference/hooks-reference)
  - **VS Code settings / org policies:** `chat.useHooks`, workspace trust, `chat.toolApproval`-style UI settings and enterprise-managed settings (not fully inventoried here). (https://code.visualstudio.com/docs/agent-customization/hooks.md)
  - **Repository settings files:** `.github/copilot/settings.json` / `settings.local.json` hold `hooks`, plugin defaults (`enabledPlugins`, `extraKnownMarketplaces`). (https://code.visualstudio.com/docs/agents/reference/agent-plugin-reference.md)
  - **GitHub.com cloud agent:** firewall controls, `COPILOT_MCP_`-prefixed secrets/variables, environment via `copilot-setup-steps.yml` Actions workflow; MCP tools are used autonomously without approval once configured. (https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/configure-mcp-servers)
  - **Copilot CLI** has its own permission/approval system and managed policy settings (e.g. `allowManagedHooksOnly`, `strictPluginOnlyCustomization`) — detailed permission tokens not researched here; treat as **UNVERIFIED** beyond hook-related managed restrictions in https://docs.github.com/en/copilot/reference/hooks-reference.

---

## Artifact kind 9 — Plugins / extensions bundles

### Formats
From https://code.visualstudio.com/docs/agents/reference/agent-plugin-reference.md and https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference:

1. **Agent Plugins 1.0 (open standard)** — root `plugin.json` with `"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"` (CLI also accepts 1.1.0). Fields: `$schema` (required), `name`, `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords`, `extensions` (client-specific data keyed by reverse-domain namespace). Portable components: `skills/<name>/SKILL.md`, `mcp.json` (root, must declare matching `$schema`). Client-specific for Copilot lives in `com.github.copilot/`: `agents/`, `commands/`, `rules/`, `hooks/hooks.json`, `lsp.json`. Copilot CLI: `stdio`/`streamable-http`/`sse` transports; `${PLUGIN_ROOT}`, `${PLUGIN_DATA}` expanded in stdio `args`/`env`/`cwd` (not remote configs). Unknown top-level manifest fields rejected/ignored; closed schema.
2. **Copilot legacy format** — `plugin.json` (or `.plugin/plugin.json`, `.github/plugin/plugin.json`, `.claude-plugin/plugin.json`; root Agent Plugins manifest takes precedence). Fields: `name` (required, kebab-case, ≤64), `description` (≤1024), `version`, `author` {name, email?, url?}, `homepage`, `repository`, `license`, `keywords`, `category`, `tags`; component path fields: `agents` (default `agents/`, `.agent.md`), `skills` (default `skills/`; root `SKILL.md` fallback), `commands`, `hooks` (path or inline), `extensions`, `mcpServers` (path or inline; default `.mcp.json`/`.github/mcp.json`), `lspServers`.
3. **Claude format** — `.claude-plugin/plugin.json` (also supported); hooks in `hooks/hooks.json`; MCP in `.mcp.json`; `${CLAUDE_PLUGIN_ROOT}`.
4. **Legacy OpenPlugin** — `.plugin/plugin.json`.

### Example structures
Agent Plugins 1.0 (https://code.visualstudio.com/docs/agents/reference/agent-plugin-reference.md):
```text
my-testing-plugin/
  plugin.json              # $schema declares Agent Plugins 1.0
  skills/test-runner/SKILL.md
  mcp.json
  com.github.copilot/
    agents/test-reviewer.agent.md
    hooks/hooks.json
```
Legacy Copilot plugin (https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference):
```text
my-plugin/
├── plugin.json
├── agents/helper.agent.md
├── skills/deploy/SKILL.md
├── hooks.json
└── .mcp.json
```

### Marketplaces & install
- Marketplace manifest `marketplace.json` in `.github/plugin/`, `.plugin/`, `.claude-plugin/`, or root (CLI checks order); fields: `name` (required, kebab-case), `owner` {name, email?} (required), `plugins` (required array), `metadata` {description?, version?, pluginRoot?}. Plugin entry: `name`, `source` (required; relative path or `{source:"github"|"url", repo/url, ref?, sha?, path?}`), `description`, `version`, `author`, `homepage`, `repository`, `license`, `keywords`, `category`, `tags`, `commands`, `agents`, `skills`, `hooks`, `mcpServers`, `lspServers`, `strict`. (https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference, https://websearch-result snippet of https://docs.github.com/en/copilot/reference/plugin-and-marketplace-reference)
- CLI: `copilot plugin install SPEC` (`plugin@marketplace`, `OWNER/REPO`, `OWNER/REPO:PATH`, git URL, local path), `uninstall`, `list [--json]`, `update`, `enable|disable`, `copilot plugin marketplace add|list|remove|browse|update`. Built-in `awesome-copilot` marketplace (auto-updates first-party plugins at session start). Installed under `~/.copilot/installed-plugins/<MARKETPLACE>/<PLUGIN>` or `_direct/<SOURCE-ID>/`. Interactive: `/plugin list|install|update|enable|disable|uninstall`, `/plugin marketplace ...`. (https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference)
- VS Code: `/plugin ...`, Agent Customizations editor, `chat.plugins.marketplaces` (shorthand `owner/repo#ref`, https/scp git remote, file URI), `chat.pluginLocations` (dev registration), workspace defaults `extraKnownMarketplaces` + `enabledPlugins` in `.github/copilot/settings.json` (or `.claude/settings.json`). (https://code.visualstudio.com/docs/agents/reference/agent-plugin-reference.md)
- VS Code **extensions** (separate from agent plugins) can contribute tools (extension-only while active), MCP servers, custom agents, skills (`chatSkills` contribution point in `package.json`), and instructions. (https://code.visualstudio.com/docs/agent-customization/agent-skills.md, https://code.visualstudio.com/docs/agent-customization/migrate-customizations.md)
- Cloud agent: plugins configured through repository settings (`enabledPlugins`/`extraKnownMarketplaces`). (https://docs.github.com/en/copilot/concepts/customizations/plugins, per search result)
- Plugin hooks: plugin-wide hooks run alongside workspace/user hooks using the Copilot hook schema; Copilot format hook files are `hooks.json`/`hooks/hooks.json`, Agent Plugins `com.github.copilot/hooks/hooks.json`; `${PLUGIN_ROOT}` token is expanded in hook commands. (https://code.visualstudio.com/docs/agents/reference/agent-plugin-reference.md)

### Precedence
- Agents/skills: first-found-wins; plugin cannot override project/personal agents or skills (Dedup: agents by ID from filename, skills by `name`). MCP servers: last-wins (plugin overrides user-level same-name server; `--additional-mcp-config` overrides plugins). Built-in tools/agents cannot be overridden. (https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference)

---

## Tool names / model names referenced inside artifacts

- **Tool aliases** (custom agents `tools` and cloud/CLI): `execute` = `shell`/`Bash`/`powershell`; `read` = `Read`/`NotebookRead`; `edit` = `Edit`/`MultiEdit`/`Write`/`NotebookEdit`; `search` = `Grep`/`Glob`; `agent` = `custom-agent`/`Task`; `web` = `WebSearch`/`WebFetch`; `todo` = `TodoWrite`. Case-insensitive. (https://docs.github.com/en/copilot/reference/custom-agents-configuration)
- **VS Code Copilot tools:** built-in aliases `execute`, `read`, `edit`, `search`, `agent`, `web`, `todo`; `*`; client-provided canonical qualified refs `browser/<tool>`, `notebook/<tool>`, `vscode/<tool>`, extension tools `<extensionId>/<tool>`; MCP `<server name>/*`. Local-only (legacy): `agent/runSubagent`, `#tool:web/fetch`, tool sets (`.toolsets.jsonc`, deprecated). (https://code.visualstudio.com/docs/agents/reference/custom-agent-file-reference.md)
- **Copilot CLI built-in runtime tools** (per CLI plugin reference diagram): `bash`, `view`, `apply_patch`, `glob`, `rg`, `task`, etc. Claude-name mapping used by PascalCase `PreToolUse` hooks/matchers: `bash`/`powershell`→`Bash`, `view`→`Read`, `create`→`Write`, `edit`/`str_replace_editor`/`apply_patch`→`Edit`, `grep`/`rg`→`Grep`, `glob`→`Glob`, `web_fetch`→`WebFetch`, `web_search`→`WebSearch`, `ask_user`→`AskUserQuestion`, `update_todo`→`TodoWrite`, `task`→`Agent`/`Task`. (https://docs.github.com/en/copilot/reference/hooks-reference)
- **Hook tool names (VS Code diagnostics example):** `view` used as toolName in `preToolUse` fixture. (https://code.visualstudio.com/docs/agent-customization/migrate-customizations.md)
- **Tool names in skills/instructions/commands:** prose only; no structured tool allowlist in instructions or prompt files except prompt-file `tools` frontmatter (Local). Skills: `allowed-tools` (CLI docs; e.g. `shell`, `bash`).
- **Model names:** `model` in agents/prompt files uses model picker IDs; Copilot CLI example uses provider-qualified ID `LOCAL-PROVIDER/LOCAL-MODEL` (`local/qwen3:8b` format from `providers.json` `provider` + `id`); `model-policy: preferred|required`; `reasoning-effort` values depend on model. Built-in cloud agent mapping ignores `web`/`todo` tools. (https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/create-custom-agents-for-cli, https://code.visualstudio.com/docs/agents/reference/custom-agent-file-reference.md)

---

## Conversion notes (lossy points)

### Converting INTO GitHub Copilot
- **Instructions:** choose `.github/copilot-instructions.md` (works VS Code/VS/CLI/cloud) and/or `AGENTS.md` (cross-tool; also read by CLI, cloud, code review, VS Code Copilot; nearest-file/combined semantics differ by surface). User-scope → `~/.copilot/copilot-instructions.md` + `~/.copilot/instructions/`. `@` imports only work in Copilot CLI for `copilot-instructions.md`/`AGENTS.md`/`CLAUDE.md`; inline imported content for IDE/cloud compatibility. Cursor `RULE.md`/`.mdc` rules: always-on → `copilot-instructions.md`/`AGENTS.md`; glob rules → `.github/instructions/NAME.instructions.md` with `applyTo` (comma-separated globs; relative to repo root); agent-requested (`description` only) and manual (`alwaysApply: false` only) have **no Copilot equivalent** outside VS Code Local → convert to a skill (description-driven) or prompt file (Local-only/manual) or merge into always-on. Cursor `paths` on skills has no Copilot skill field → put glob scope in description or drop. Cursor/Claude `@rule` mentions are lost.
- **Gemini `GEMINI.md`:** copy to `.github/copilot-instructions.md` or `AGENTS.md`; inline `@imports` (not expanded in `GEMINI.md`/`.instructions.md`). `context.fileName` multi-name loading can be approximated with both `AGENTS.md` + `copilot-instructions.md`.
- **Commands:** prefer converting to **skills** (`.github/skills/<name>/SKILL.md`) with `disable-model-invocation: true` to preserve explicit `/slash` invocation; prompt-file conversion drops `agent`, `model`, `tools` frontmatter and `${input:x}`/`${selection}` variables are not available in skills → move input handling into the skill body/argument-hint. If targeting VS Code Local only, `.github/prompts/<name>.prompt.md` keeps `argument-hint`, `agent`, `model`, `tools`, `#file:`/`#tool:` refs and `${input:x}`; note Local harness removal Feb 2027.
- **Subagents/custom agents:** emit `.github/agents/<id>.agent.md` (or `~/.copilot/agents/`). Translate tool names to aliases; use `tools: []` for no tools; `readonly` (Cursor) → list only read/search tools; no tools list = all tools. Required `description`. Local `handoffs`/`argument-hint`/`advancedOptions`/`agents`/`skills`/`github`/`hooks` are not portable Copilot runtime fields (handoffs only with Agent Host setting; skills recognized in VS Code Copilot; hooks CLI). `model` must be remapped to a model ID valid in the target surface; `model-policy: required` + `reasoning-effort` are VS Code/CLI editor-recognized (not forwarded when converting agents to SDK config in VS Code). Cloud prompt body capped at 30,000 chars.
- **Skills:** map `name` (≤64, lowercase/hyphen, must match folder) and `description` (≤1024). Preserve `allowed-tools` only where target accepts it (CLI/cloud docs); VS Code reference doesn't list it. `disable-model-invocation`/`user-invocable` supported in VS Code Copilot; VS Code `context: fork` is VS Code-only. Cursor `paths`/`icon`/`color`/`metadata` unsupported. Ensure folder nesting/name match (invalid names silently fail). No argument placeholders.
- **MCP:** emit `.mcp.json` (workspace root, `mcpServers`, `type: stdio|http|sse`, `tools: ["*"]` needed) or `~/.copilot/mcp-config.json` (or `.github/mcp.json` shared). Convert from `.vscode/mcp.json`: `servers` → `mcpServers`; `${input:api-key}` → env var reference (`${API_KEY}`) — prompted secrets/`command` inputs/`envFile`/`dev`/`sandbox` do not migrate; `${env:NAME}` → `${NAME}`; `${workspaceFolder}` gets resolved literally on migration (lossy for portability). Add `tools` allowlist. `${env:...}`/`${workspaceFolder}` from Cursor → `${NAME}` (no workspaceFolder interpolation in portable Copilot schema — lossy). For cloud/code review also configure GitHub.com repo MCP settings JSON (not a file) and prefix secrets `COPILOT_MCP_`.
- **Hooks:** emit `.github/hooks/<name>.json` with `{ "version": 1, "hooks": { "<camelCaseEvent>": [ { "type": "command", "command": "...", "timeoutSec": N } ] } }`. Rewrite scripts: stdin payload camelCase (`sessionId`, `timestamp` ms, `cwd`, `toolName`, `toolArgs`, `toolResult`); output top-level `permissionDecision`/`permissionDecisionReason`/`modifiedArgs` and top-level `additionalContext`. Event mapping from Cursor: `beforeShellExecution` → `preToolUse` (toolName `bash`/`Bash`; docs show `view`, `bash`/`powershell`), `afterFileEdit` → `postToolUse` (tool name `edit`/`apply_patch` etc.), `beforeMCPExecution` → `preToolUse`/`permissionRequest`, `beforeSubmitPrompt` → `userPromptSubmitted`, `stop` → `agentStop`, `sessionStart` → `sessionStart`, `sessionEnd` → `sessionEnd`, `subagentStart`/`subagentStop` same names, `preCompact` same. Gemini hooks: `BeforeTool`→`preToolUse`, `AfterTool`→`postToolUse`, `BeforeAgent`→`userPromptSubmitted` (no prompt-block output via command hooks? `userPromptSubmitted` output `modifiedPrompt` ignored for command hooks; blocking prompt is documented via hooks "A hook can also block a submitted prompt" — details not fully in fetched text, **UNVERIFIED**), `AfterAgent`→`agentStop`, `SessionStart`→`sessionStart`, `SessionEnd`→`sessionEnd`, `PreCompress`→`preCompact`, `Notification`→`notification`. Gemini-specific model/tool-selection hooks (`BeforeModel`, `AfterModel`, `BeforeToolSelection`) have **no Copilot equivalent**. Prompt-type hooks only on `sessionStart` (CLI). Fail behavior differs (Copilot command `preToolUse` errors deny, timeouts fail-open). Agent-scoped hooks: CLI only, in agent `hooks` frontmatter.
- **Permissions:** no portable file. Encode restrictions as custom agent `tools` lists and `preToolUse`/`permissionRequest` hooks; for cloud MCP autonomy cannot be gated per-tool beyond the `tools` allowlist; Cursor `permissions.json` allowlists (`terminalAllowlist`, `mcpAllowlist`, `autoRun`) and Gemini policy TOML tiers have no direct equivalents (lossy). Keep approval/deny logic in hooks.
- **Plugins:** package as Agent Plugins 1.0 (portable skills + `mcp.json`, Copilot-specific under `com.github.copilot/`) or Copilot legacy `plugin.json` (agents/skills/commands/hooks/mcpServers/lspServers); marketplace needs `marketplace.json`. Rules from Cursor/Gemini extensions map to `com.github.copilot/rules/` (copilot-specific, not portable) or become instructions/skills. Gemini `gemini-extension.json` settings/themes/plan fields have no equivalent; Cursor `.cursor-plugin` variables/marketplace metadata differ (`marketplace.json` instead of `.cursor-plugin/marketplace.json`).

### Converting FROM GitHub Copilot
- `.instructions.md` `applyTo` (comma-separated globs) → Cursor `.mdc` `globs` (comma-separated; `alwaysApply: false`); if no `applyTo`/`description` → manual/Cursor rule type choice needed. → Gemini: no glob rules → flatten to `GEMINI.md` or skill.
- `AGENTS.md` → Cursor `AGENTS.md` (best, both surfaces) / Gemini `context.fileName: ["AGENTS.md", ...]` or `GEMINI.md`.
- `.prompt.md`: → Gemini TOML (`prompt`, `description`); `argument-hint` lost, `agent`/`model`/`tools` lost, `${input:x}`/`${selection}` have no Gemini substitution (lossy); → Cursor `.cursor/commands/<name>.md` (keep name/description in frontmatter; body; no documented argument placeholders/vars; `agent`/`model`/`tools` lost) or better Cursor skill with `disable-model-invocation: true`. Copilot CLI doesn't read prompt files at all.
- `.agent.md`: translate tool aliases (`read`→`read_file`/`Read` etc., `execute`→`run_shell_command`/`Bash`, `edit`→`replace`/`write_file`/`Edit`, `search`→`grep_search`/`glob`/`Grep,Glob`, `agent`→subagent/task concept, `web`, `todo`); `tools: []` semantics differ per target (Cursor has no allowlist except `readonly`; Gemini `tools` omitted = all); `skills`, `handoffs`, `mcp-servers` (agent-scoped, cloud/CLI), `github`, `metadata`, `model-policy`, `reasoning-effort`, `context: fork`, `hooks` (agent-scoped, CLI) have no Gemini equivalents (partial in Cursor: none except hooks via hooks.json). Model IDs must be remapped (Copilot `LOCAL-PROVIDER/LOCAL-MODEL` → Gemini/Cursor model id or `inherit`).
- Skills: drop `allowed-tools`, `argument-hint`, `context: fork` outside Copilot; keep `name`/`description`/`disable-model-invocation` (Cursor and Gemini: Gemini documents only name/description → `disable-model-invocation` lossy there). Note Cursor folder name must match `name` too.
- MCP: `.mcp.json` `mcpServers` + `tools` (allowlist) → Cursor `.cursor/mcp.json` (drop `tools`; use `permissions.json` `mcpAllowlist` to approximate; `type: stdio` ok, `sse`/`http` via `url`; `${NAME}` → `${env:NAME}`; `headers`/`env` preserved; `oauthClientId` → `auth.CLIENT_ID`). → Gemini `mcpServers` in `settings.json`: `type: http`/SSE `url` mapping: Copilot `http` → `httpUrl`, `sse` → `url`; `tools` → `includeTools`; `${NAME}` → `$NAME`/`${NAME}`; drop `type`.
- Hooks: map camelCase Copilot events back to Cursor camelCase (many overlap: `preToolUse`, `postToolUse`, `postToolUseFailure`, `subagentStart`, `subagentStop`, `preCompact`, `sessionStart`, `sessionEnd`; `agentStop`→Cursor `stop`; `userPromptSubmitted`→`beforeSubmitPrompt`; `userTransformed` none; `notification`/`errorOccurred`/`permissionRequest` no Cursor analog) and to Gemini PascalCase events. Payload/key rewrite needed in all cases (`toolName`/`toolArgs` vs `tool_name`/`tool_input`; `permissionDecision` vs `permission` vs `decision`); exit-code semantics differ (Copilot `preToolUse` nonzero = deny; Cursor nonzero≠2 fail-open unless `failClosed`; Gemini 2=block).
- Cloud-only artifacts with no file representation (GitHub.com personal/org instructions, repo MCP settings JSON) cannot be exported from a repo; only report as non-convertible.
- Copilot plugins: Agent Plugins skills+mcp portable; legacy Copilot components (agents/commands/hooks) map to Cursor Grok Build plugin layout (`agents/`, `commands/`, `hooks/hooks.json`, `.cursor-plugin/plugin.json`) or Gemini extension dirs with manifest rewrite; marketplace format differs (`marketplace.json` vs `.cursor-plugin/marketplace.json`; Gemini has no marketplace manifest — extensions installed by repo URL/path).
