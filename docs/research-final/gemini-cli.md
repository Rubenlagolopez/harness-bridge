# Google Gemini CLI — Authoritative Harness Customization Reference

> Merged/corrected 2026-12-17 from `docs/research/gemini-cli.md` (DeepSeek) and `docs/research-qwen/gemini-cli.md` (Qwen), verified against official docs at `geminicli.com/docs`.
> **Status note (late 2026):** Every official docs page carries the banner: *"Unpaid tier and Google One users: Gemini CLI was replaced by Antigravity CLI on June 18th, 2026."* and *"Gemini CLI has not been optimized for Gemini 4 Neon. To use Gemini 4 Neon, please use Antigravity."* Gemini CLI docs are still updated (pages last-updated Apr–Dec 2026); this reference covers Gemini CLI itself. Antigravity CLI formats were not researched (out of scope).

## Overview & doc URLs consulted

- https://geminicli.com/docs/ — landing / deprecation banner
- https://geminicli.com/docs/cli/gemini-md/ — context/memory files
- https://geminicli.com/docs/reference/memport/ — memory import processor (canonical; `/docs/core/memport` redirects)
- https://geminicli.com/docs/reference/configuration/ — full `settings.json` schema and precedence
- https://geminicli.com/docs/cli/settings/ — `/settings` reference
- https://geminicli.com/docs/cli/custom-commands/ — TOML custom commands
- https://geminicli.com/docs/cli/skills/ — Agent Skills overview, discovery tiers
- https://geminicli.com/docs/cli/creating-skills/ — `SKILL.md` format
- https://geminicli.com/docs/cli/tutorials/skills-getting-started/ — discovery depth/trust/frontmatter checks
- https://geminicli.com/docs/core/subagents/ — subagents
- https://geminicli.com/docs/tools/mcp-server/ — MCP servers
- https://geminicli.com/docs/hooks/ and https://geminicli.com/docs/hooks/reference/ — hooks
- https://geminicli.com/docs/reference/policy-engine/ — Policy Engine (permissions)
- https://geminicli.com/docs/reference/tools/ — built-in tool names and `argsPattern` keys
- https://geminicli.com/docs/extensions/reference/ — extensions / `gemini-extension.json`
- https://geminicli.com/docs/cli/auto-memory/ — Auto Memory (experimental)

### Core config model (needed for every artifact)

Settings live in JSON files. Precedence low → high (https://geminicli.com/docs/reference/configuration/):

1. Hardcoded defaults
2. System defaults file: Linux `/etc/gemini-cli/system-defaults.json`, Windows `C:\ProgramData\gemini-cli\system-defaults.json`, macOS `/Library/Application Support/GeminiCli/system-defaults.json` (override `GEMINI_CLI_SYSTEM_DEFAULTS_PATH`)
3. User `~/.gemini/settings.json`
4. Project `.gemini/settings.json`
5. System `/etc/gemini-cli/settings.json` (Windows `C:\ProgramData\gemini-cli\settings.json`, macOS `/Library/Application Support/GeminiCli/settings.json`; override `GEMINI_CLI_SYSTEM_SETTINGS_PATH`) — overrides all other settings files
6. Environment variables / `.env` files
7. CLI arguments

String values in `settings.json` and `gemini-extension.json` support `$VAR_NAME`, `${VAR_NAME}`, `${VAR_NAME:-DEFAULT_VALUE}` (same page).

---

## Artifact kind 1 — Project / global instruction & memory files (`GEMINI.md`)

### Locations & filename conventions
- Default filename `GEMINI.md`. Configurable via `context.fileName` (`string | string[]`, default `undefined`; docs treat `GEMINI.md` as default when unset). Example: `{ "context": { "fileName": ["AGENTS.md", "CONTEXT.md", "GEMINI.md"] } }`. (https://geminicli.com/docs/cli/gemini-md/, https://geminicli.com/docs/reference/configuration/)
- **Global:** `~/.gemini/GEMINI.md`.
- **Environment/workspace:** configured workspace directories and their parent directories.
- **Just-in-time (JIT):** when a tool accesses a file/directory, CLI scans that directory and its ancestors up to a trusted root. (https://geminicli.com/docs/cli/gemini-md/)
- Discovery boundary: upward traversal stops at the first directory containing any `context.memoryBoundaryMarkers` entry (array, default `[".git"]`; empty array disables parent traversal). Directory scan breadth: `context.discoveryMaxDirs` (number, default `200`). Subdirectory scan respects ignore patterns (`node_modules`, `.git`, etc.) and `.geminiignore`/`.gitignore`. (https://geminicli.com/docs/reference/configuration/, https://geminicli.com/docs/cli/gemini-md/)

### Format & schema
- Plain **Markdown**. No YAML frontmatter or schema fields documented for `GEMINI.md`. Contents are concatenated with origin/path separators and sent with every prompt; UI footer shows loaded file count. (https://geminicli.com/docs/cli/gemini-md/)
- Load order: global → environment/workspace → JIT files. Merge is **concatenation**; no nearest-wins/override mechanism documented besides removing files or `/memory` inspection.
- Related `context.*` settings: `context.importFormat` (string, default `undefined`), `context.includeDirectoryTree` (boolean, default `true`), `context.includeDirectories` (array, default `[]`), `context.loadMemoryFromIncludeDirectories` (boolean, default `false`), `context.fileFiltering.respectGitIgnore` (bool, default `true`), `context.fileFiltering.respectGeminiIgnore` (bool, default `true`), `context.discoveryMaxDirs` (number, default `200`), `context.memoryBoundaryMarkers` (array, default `[".git"]`). (https://geminicli.com/docs/reference/configuration/)

### Minimal real example
Official example (https://geminicli.com/docs/cli/gemini-md/):
```markdown
# Project: My TypeScript Library

## General Instructions
- When you generate new TypeScript code, follow the existing coding style.
- Ensure all new functions and classes have JSDoc comments.
- Prefer functional programming paradigms where appropriate.

## Coding Style
- Use 2 spaces for indentation.
- Prefix interface names with `I` (for example, `IUserService`).
- Always use strict equality (`===` and `!==`).
```

### Imports (`@file.md`)
- Syntax: `@` + path. Supported: relative (`@./file.md`, `@../file.md`, `@./components/file.md`) and absolute (`@/absolute/path/to/file.md`). (https://geminicli.com/docs/reference/memport/)
- **Nested imports** supported; **circular imports** detected/prevented; **maximum import depth default 5 levels**; imports inside code blocks/inline code spans ignored (detected via `marked`); missing files fail gracefully with error comment; `validateImportPath` restricts imports to allowed directories. (same)

### Management / commands
- `/memory show`, `/memory reload`; `/commands reload` and `/commands list` for commands. (Docs configuration page elsewhere mentions `/memory refresh`; treat `/memory reload` as canonical.) `/memory inbox` for Auto Memory. (https://geminicli.com/docs/cli/gemini-md/, https://geminicli.com/docs/cli/auto-memory/)

### Size limits
- No hard size limit documented for `GEMINI.md` or imports. Practical limits: 200-directory discovery cap, import depth 5. Context compression configurable via `model.compressionThreshold` (default `0.5`). (https://geminicli.com/docs/reference/configuration/)

### Memory-related extras
- **Auto Memory (experimental):** enable `"experimental": { "autoMemory": true }`; eligible sessions idle ≥3 h with ≥10 user messages; writes candidate `.patch` files and draft `SKILL.md` files into project-local inbox reviewed via `/memory inbox`; cannot directly edit active memory files or project `GEMINI.md`; global patches target `~/.gemini/GEMINI.md`. (https://geminicli.com/docs/cli/auto-memory/)
- `.geminiignore` excludes files from context/tool searches. (https://geminicli.com/docs/cli/gemini-md/)

---

## Artifact kind 2 — Scoped / conditional rules (globs, always-on, agent-requested, manual)

**Not supported.** Gemini CLI has no rule-file format with `globs`/`applyTo`/`description`-based activation or `@rule` manual attachment. Tool permissions are handled by the Policy Engine (kind 8), not an instruction artifact.

Closest approximations (all lossy):
- **Always-on:** `GEMINI.md`.
- **Directory-scoped:** place `GEMINI.md` in a subdirectory (JIT discovery) or import with `@./path`.
- **Glob/agent-requested/on-demand:** convert to an Agent Skill (`SKILL.md` with `description`, model-invoked + consent) or split into nested `GEMINI.md`.
- **Ignore/exclude:** `.geminiignore`.

---

## Artifact kind 3 — Skills (Agent Skills / `SKILL.md`)

### Locations & precedence
Based on the Agent Skills open standard (`agentskills.io`). Discovery tiers lowest → highest precedence (higher tier wins conflicts; within a tier `.agents/skills/` alias beats `.gemini/skills/`): (https://geminicli.com/docs/cli/skills/)

1. Built-in skills (shipped with CLI)
2. Extension skills: `skills/<name>/SKILL.md` inside an installed extension
3. **User:** `~/.gemini/skills/` or alias `~/.agents/skills/`
4. **Workspace:** `.gemini/skills/` or alias `.agents/skills/`

- Layout: one directory per skill: `my-skill/SKILL.md` (required) + optional `scripts/`, `references/`, `assets/`. Filename must be exactly `SKILL.md` (case-sensitive). Discovery accepts `skills/SKILL.md` or one level deep `skills/<name>/SKILL.md`; **files nested more than one directory deep are not discovered**. Workspace skills require a trusted folder; user skills do not. (https://geminicli.com/docs/cli/creating-skills/, https://geminicli.com/docs/cli/tutorials/skills-getting-started/)
- Settings: `skills.enabled` (boolean, default `true`), `skills.disabled` (array, default `[]`), `admin.skills.enabled` (boolean, default `true`). (https://geminicli.com/docs/reference/configuration/)
- Note: skill identity comes from frontmatter `name`, not directory name; chars `: \ / < > * ? " |` in name replaced with `-`; frontmatter must be the first thing in file and contain both `name` and `description` or the skill is silently skipped. (https://geminicli.com/docs/cli/tutorials/skills-getting-started/)

### Format & schema (YAML frontmatter)
Only two frontmatter fields are documented: (https://geminicli.com/docs/cli/creating-skills/)

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string | yes | Unique identifier; should match directory name (actual loaded identity is frontmatter `name`). |
| `description` | string | yes | When/how to use the skill — drives automatic activation. |

No other fields (e.g. `allowed-tools`, `license`, `paths`) are documented by Gemini CLI. Lifecycle: at session start only name+description injected; model calls `activate_skill`; user sees consent prompt; then body + directory access granted. (https://geminicli.com/docs/cli/skills/)

### Minimal real example
From https://geminicli.com/docs/cli/creating-skills/ (`.gemini/skills/code-reviewer/SKILL.md`):
```markdown
---
name: code-reviewer
description:
  Expertise in reviewing code changes for correctness, security, and style. Use
  when the user asks to "review" their code or a PR.
---

# Code Reviewer Instructions

You act as a senior software engineer specialized in code quality. When this
skill is active, you MUST:

1.  **Analyze**: Review the provided code for logical errors, security
    vulnerabilities, and style violations.
2.  **Review**: Use the bundled `scripts/review.js` utility to perform an
    automated check.
3.  **Feedback**: Provide constructive feedback, clearly distinguishing between
    critical issues and minor improvements.
```

### Management & placeholders
- `/skills list [all] [nodesc]`, `/skills link <path> [--scope user|workspace]`, `/skills disable|enable <name>` (default scope `user`), `/skills reload` (alias `/skills refresh`); CLI `gemini skills list --all`, `gemini skills install <url> [--path] [--consent]`, `gemini skills uninstall <name> [--scope]`. (https://geminicli.com/docs/cli/skills/)
- Argument placeholders (`$ARGUMENTS`, `{{args}}`): **not supported / not documented** for skills.
- Size limits: none documented.

---

## Artifact kind 4 — Custom slash commands (`*.toml`)

### Locations & precedence
1. **User (global):** `~/.gemini/commands/`
2. **Project:** `<project-root>/.gemini/commands/`
3. **Extensions:** `commands/` directory of an extension (lowest precedence)

Project command overrides same-named user command. Extension command conflicts are prefixed with extension name: `/gcp.deploy` (dot separator). (https://geminicli.com/docs/cli/custom-commands/, https://geminicli.com/docs/extensions/reference/)

### Naming / namespacing
Relative path under `commands/`; subdirectories → colon-separated namespace: `~/.gemini/commands/test.toml` → `/test`; `.gemini/commands/git/commit.toml` → `/git:commit`. `/commands reload`, `/commands list`. (same)

### Format & schema — TOML "v1"
(https://geminicli.com/docs/cli/custom-commands/)

| Field | Type | Required | Meaning |
|---|---|---|---|
| `prompt` | string | **yes** | Prompt sent to model (single/multi-line). |
| `description` | string | no | One-line description shown in `/help`; otherwise generated from filename. |

No other fields documented. Files must be `.toml`.

### Argument placeholders & dynamic content
- `{{args}}`: raw substitution outside shell blocks; inside `!{...}` blocks `{{args}}` is automatically **shell-escaped**. (https://geminicli.com/docs/cli/custom-commands/)
- If `prompt` has **no** `{{args}}`: any typed args cause full typed command (e.g. `/mycommand arg1`) to be appended to prompt separated by two newlines; with no args prompt is sent as-is. (same)
- `!{shell command}`: executes shell command and injects stdout (and stderr + `[Shell command exited with code 1]` on failure). Requires user confirmation showing exact resolved command(s). Balanced braces required. (same)
- `@{path}`: injects file content (images/PDF/audio/video as multimodal; binary skipped) or recursive directory listing (respects `.gitignore`/`.geminiignore`). Workspace-aware; absolute paths allowed only inside workspace. Processed **before** `!{...}` and `{{args}}`. (same)

### Minimal real examples
`/git:commit`:
```toml
# In: <project>/.gemini/commands/git/commit.toml
description = "Generates a Git commit message based on staged changes."
prompt = """Please generate a Conventional Commit message based on the following git diff:

```diff
!{git diff --staged}
```
"""
```
`/grep-code`:
```toml
prompt = """Please summarize the findings for the pattern `{{args}}`.

Search Results:
!{grep -r {{args}} .}"""
```
`/review`:
```toml
description = "Reviews the provided context using a best practice guide."
prompt = """You are an expert code reviewer.
Your task is to review {{args}}.
Use the following best practices when providing your review:
@{docs/best-practices.md}"""
```

### MCP prompts as slash commands
MCP server prompts exposed as slash commands (`/poem-writer --title="Gemini CLI" --mood="reverent"` or positional); args substituted server-side via `prompts/get`. (https://geminicli.com/docs/tools/mcp-server/)

### Size limits
- None documented.

---

## Artifact kind 5 — Subagents (`*.md`)

### Locations
- **Project:** `.gemini/agents/*.md`
- **User:** `~/.gemini/agents/*.md`
- **Extensions:** `agents/` directory in extension root (docs note sub-agents are a preview feature under active development). (https://geminicli.com/docs/core/subagents/, https://geminicli.com/docs/extensions/reference/)
- Same-name precedence between user and workspace agent files: **UNVERIFIED** (not documented).
- Enabled by default; disable with `"experimental": { "enableAgents": false }`. (https://geminicli.com/docs/core/subagents/)

### Format & schema
Markdown body = agent system prompt; file **MUST** start with YAML frontmatter. (https://geminicli.com/docs/core/subagents/)

| Field | Type | Required | Default | Meaning |
|---|---|---|---|---|
| `name` | string | yes | — | Unique slug = tool name. Lowercase letters, numbers, hyphens, underscores. |
| `description` | string | yes | — | Shown to main agent to decide delegation. |
| `kind` | string | no | `local` | `local` or `remote` (NOT `interactive`/`non-interactive`). |
| `tools` | array | no | inherits all parent tools | Tool names this agent may use. Wildcards: `*` (all), `mcp_*` (all MCP tools), `mcp_<server>_*` (tools from one server, e.g. `mcp_my-server_*`). |
| `mcpServers` | object | no | — | Inline MCP servers isolated to this agent (e.g. `my-server: { command: 'node', args: [...] }`). |
| `model` | string | no | `inherit` | Specific model (e.g. `gemini-3-flash-preview`, `gemini-3-preview`); default main session model. |
| `temperature` | number | no | `1` | 0.0–2.0. |
| `max_turns` | number | no | `30` | Maximum conversation turns. |
| `timeout_mins` | number | no | `10` | Maximum execution minutes. |

### Minimal real example
From https://geminicli.com/docs/core/subagents/ (`.gemini/agents/security-auditor.md`):
```markdown
---
name: security-auditor
description: Specialized in finding security vulnerabilities in code.
kind: local
tools:
  - read_file
  - grep_search
model: gemini-3-flash-preview
temperature: 0.2
max_turns: 10
---
You are a ruthless Security Auditor. Your job is to analyze code for potential
vulnerabilities.

Focus on:
1.  SQL Injection
2.  XSS (Cross-Site Scripting)
3.  Hardcoded credentials
4.  Unsafe file operations

When you find a vulnerability, explain it clearly and suggest a fix. Do not fix
it yourself; just report it.
```

### Invocation, isolation, overrides
- Automatic delegation; forced with `@<agent-name>` at start of prompt; exposed as tool of same name; subagents cannot call other subagents; isolated context/toolset. Built-ins: `codebase_investigator`, `cli_help`, `generalist`, `browser_agent` (`browser_agent` disabled by default; enable via `agents.overrides.browser_agent.enabled: true`). (https://geminicli.com/docs/core/subagents/)
- Settings overrides: `agents.overrides.<agent>` `{ "enabled": false, "modelConfig": {...}, "runConfig": { "maxTurns": 20, "maxTimeMinutes": 10 } }`; `modelConfigs.overrides[].match.overrideScope`; policy TOML can target subagents. (same)
- Argument placeholders: **not supported / not documented**.
- Size limits: none documented.

---

## Artifact kind 6 — MCP server config

### Locations
- **User:** `~/.gemini/settings.json` → top-level `mcpServers`
- **Project:** `.gemini/settings.json` → `mcpServers`
- **System / system defaults** settings files
- **Extensions:** `mcpServers` object inside `gemini-extension.json` (all options supported **except** `trust`; `${extensionPath}` for files in extension; if same name in extension and `settings.json`, `settings.json` wins). (https://geminicli.com/docs/tools/mcp-server/, https://geminicli.com/docs/extensions/reference/)
- Docs also mention `mcp_config.json` "if configuring standard MCP clients or remote skills" with an example; exact location/schema/merge semantics **UNVERIFIED** (https://geminicli.com/docs/tools/mcp-server/).
- Global controls under `mcp` in `settings.json`: `serverCommand` (string), `allowed` (string[]), `excluded` (string[]). (same)

### Schema — `mcpServers.<serverName>`
(https://geminicli.com/docs/tools/mcp-server/, https://geminicli.com/docs/reference/configuration/)

| Field | Type | Req | Meaning |
|---|---|---|---|
| `command` | string | one of | Stdio executable. |
| `url` | string | one of | **SSE** endpoint URL. |
| `httpUrl` | string | one of | **Streamable HTTP** endpoint URL. |
| `args` | string[] | no | Stdio args. |
| `env` | object | no | Env vars; expansion `$VAR`, `${VAR}` (all OS), `%VAR%` (Windows only). |
| `cwd` | string | no | Stdio working directory. |
| `headers` | object | no | HTTP headers for `url`/`httpUrl`. |
| `timeout` | number | no | Request timeout ms (defaults: handshake 60,000; discovery 10,000; tool execution 600,000). |
| `trust` | boolean | no | `true` bypasses all tool-call confirmations (default `false`). |
| `description` | string | no | Display description. |
| `includeTools` | string[] | no | Allowlist of tool names. |
| `excludeTools` | string[] | no | Denylist; takes precedence over `includeTools`. |
| `oauth` | object | no | `enabled`, `clientId`, `clientSecret`, `authorizationUrl`, `issuer`, `authorizationResponseIssParameterSupported`, `tokenUrl`, `scopes` (string[]), `redirectUri`, `tokenParamName`, `audiences`, `allowPrivateNetwork`. |
| `authProviderType` | string | no | `dynamic_discovery` (default), `google_credentials`, `service_account_impersonation`. |
| `targetAudience`, `targetServiceAccount` | string | no | For service-account impersonation. |

- At least one of `command`, `url`, `httpUrl` required; precedence if multiple: `httpUrl` > `url` > `command`. (https://geminicli.com/docs/reference/configuration/)
- **Do not use underscores in server names** (policy FQN parser splits on first `_` after `mcp_`). Discovered tools registered as `mcp_<serverName>_<toolName>`. (https://geminicli.com/docs/tools/mcp-server/)
- OAuth tokens stored at `~/.gemini/mcp-oauth-tokens.json`; `/mcp auth [server]`. (same)
- Sensitive host env vars redacted before spawning MCP servers; variables explicitly listed in server `env` block are passed. (same)

### Minimal real examples
Stdio (https://geminicli.com/docs/tools/mcp-server/):
```json
{
  "mcpServers": {
    "serverName": {
      "command": "path/to/server",
      "args": ["--arg1", "value1"],
      "env": { "API_KEY": "$MY_API_TOKEN" },
      "cwd": "./server-directory",
      "timeout": 30000,
      "trust": false
    }
  }
}
```
HTTP (same):
```json
{
  "mcpServers": {
    "httpServer": {
      "httpUrl": "http://localhost:3000/mcp",
      "timeout": 5000
    }
  }
}
```

### Merge rules
- Settings layers merge; extension + local `settings.json` merge: `excludeTools` unioned, `includeTools` intersected (if both provide lists), `env` merged (local wins), scalar properties (`command`, `url`, `timeout`) replaced by local value. (https://geminicli.com/docs/tools/mcp-server/)
- MCP server instructions (per MCP spec `initialize` result) appended to system instructions; MCP resources referenced via `@server://resource/path`. (same)
- CLI: `gemini mcp add|list|remove|enable|disable` (`--scope user|project`, `--transport stdio|sse|http`, `-e`, `-H`, `--trust`, `--include-tools`, `--exclude-tools`); project stdio servers only shown "Connected" when folder trusted. (same)
- Size limits: none documented (per-request timeouts above).

---

## Artifact kind 7 — Hooks

### Locations & merge order
- Configured in `settings.json` under top-level `hooks` object. Merge precedence (highest → lowest): project `.gemini/settings.json` → user `~/.gemini/settings.json` → system `/etc/gemini-cli/settings.json` → extensions. (https://geminicli.com/docs/hooks/)
- Extensions: `hooks/hooks.json` inside extension dir (not in `gemini-extension.json`); supports `${extensionPath}`, `${workspacePath}`, `${/}`. (https://geminicli.com/docs/extensions/reference/)
- Settings: `hooksConfig.enabled` (bool, default `true`), `hooksConfig.disabled` (array of hook command names), `hooksConfig.notifications` (bool, default `true`). (https://geminicli.com/docs/reference/configuration/)

### Schema (v1)
**Event value is an ARRAY of hook groups.** (https://geminicli.com/docs/hooks/reference/, https://geminicli.com/docs/hooks/)

```json
{
  "hooks": {
    "BeforeTool": [
      {
        "matcher": "write_file|replace",
        "sequential": false,
        "hooks": [
          {
            "name": "security-check",
            "type": "command",
            "command": "$GEMINI_PROJECT_DIR/.gemini/hooks/security.sh",
            "timeout": 5000,
            "description": "Scans edits for secrets"
          }
        ]
      }
    ]
  }
}
```

| Level | Field | Type | Req | Meaning |
|---|---|---|---|---|
| group | `matcher` | string | no | Regex for tool events (`BeforeTool`, `AfterTool`), exact string for lifecycle events; `"*"` or `""` matches all. |
| group | `sequential` | boolean | no | Run hooks in group sequentially vs parallel. |
| group | `hooks` | array | yes | Hook configurations. |
| hook | `type` | string | yes | Only `"command"`. |
| hook | `command` | string | yes* | Shell command (required for type command). |
| hook | `name` | string | no | Friendly name for logs/`/hooks` commands. |
| hook | `timeout` | number | no | Milliseconds, default `60000`. |
| hook | `description` | string | no | Purpose. |

### Events
`SessionStart` (`source`: `startup|resume|clear`), `SessionEnd` (`reason`: `exit|clear|logout|prompt_input_exit|other`), `BeforeAgent` (`prompt`), `AfterAgent` (`prompt`, `prompt_response`, `stop_hook_active`), `BeforeModel` (`llm_request`), `AfterModel` (`llm_request`, `llm_response`, fires per streaming chunk), `BeforeToolSelection` (`llm_request`), `BeforeTool` (`tool_name`, `tool_input`), `AfterTool` (`tool_name`, `tool_input`, `tool_response`), `PreCompress` (`trigger`: `auto|manual`), `Notification` (`notification_type`, `message`, `details`). (https://geminicli.com/docs/hooks/reference/)

### I/O protocol & exit codes
- stdin JSON; stdout must be **only** the final JSON object (any extra text breaks parsing → CLI defaults to Allow and treats output as `systemMessage`); debug on stderr. Base input: `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `timestamp` (ISO 8601), plus event fields. (https://geminicli.com/docs/hooks/reference/, https://geminicli.com/docs/hooks/)
- Exit codes: `0` success (stdout parsed as JSON); `2` system block (`stderr` = rejection reason; tool/turn aborted); other = warning and action proceeds. (same)
- Common output fields: `systemMessage`, `suppressOutput`, `continue` (false kills agent loop), `stopReason`, `decision` (`allow`/`deny`, alias `block`), `reason`. Event-specific:
  - `BeforeTool`: `hookSpecificOutput.tool_input` (merges/overrides args).
  - `AfterTool`: `hookSpecificOutput.additionalContext`, `hookSpecificOutput.tailToolCallRequest` (`{name,args}`); `decision: "deny"` hides tool output.
  - `BeforeAgent`/`SessionStart`/`AfterTool`: `hookSpecificOutput.additionalContext`.
  - `AfterAgent`: `hookSpecificOutput.clearContext`.
  - `BeforeToolSelection`: `hookSpecificOutput.toolConfig` (`mode`: `AUTO|ANY|NONE`, `allowedFunctionNames`).
  - `BeforeModel`/`AfterModel`: `hookSpecificOutput.llm_request` / `llm_response` (synthetic response can skip LLM call; AfterModel replaces chunk). (same)
- Hooks run synchronously; tool hook matchers match built-in names (e.g. `read_file`, `run_shell_command`) and MCP tools `mcp_<server>_<tool>`. (same)
- Hook env: `GEMINI_PROJECT_DIR`, `GEMINI_PLANS_DIR`, `GEMINI_SESSION_ID`, `GEMINI_CWD`, alias `CLAUDE_PROJECT_DIR`. (https://geminicli.com/docs/hooks/)
- Project hooks fingerprinted; changed hooks treated as new/untrusted and warned before execution. `/hooks panel`, `/hooks enable-all`, `/hooks disable-all`, `/hooks enable <name>`, `/hooks disable <name>`. (same)
- Size limits: not documented (default timeout 60 s).

---

## Artifact kind 8 — Permissions / settings

### Approval & legacy tool settings (`settings.json`)
- `general.defaultApprovalMode`: enum `"default"` | `"auto_edit"` | `"plan"` (default `"default"`). YOLO mode (`--yolo`/`--approval-mode=yolo`) only via CLI. (https://geminicli.com/docs/reference/configuration/, https://geminicli.com/docs/cli/settings/)
- `tools.allowed` (array): tool names bypassing confirmation, e.g. `["run_shell_command(git)", "run_shell_command(npm test)"]`. `tools.confirmationRequired` (array) always asks, takes precedence over allowed and core allowlists. `tools.core` (array) restrict built-ins allowlist. `tools.exclude` (array) — **deprecated** in favor of deny policy rules. (https://geminicli.com/docs/reference/configuration/, https://geminicli.com/docs/reference/policy-engine/)
- `security.disableYoloMode`, `security.disableAlwaysAllow` (booleans, default false), `security.enablePermanentToolApproval`, `security.autoAddToPolicyByDefault`, `security.folderTrust.enabled`, `security.environmentVariableRedaction.enabled`, `security.enableConseca` (context-aware LLM security checker). (https://geminicli.com/docs/cli/settings/)

### Policy Engine (TOML)
Locations (https://geminicli.com/docs/reference/policy-engine/):
- **User:** `~/.gemini/policies/*.toml`
- **Workspace:** `$WORKSPACE_ROOT/.gemini/policies/*.toml` — **currently non-functional/disabled** (issue #18186)
- **Admin:** Linux `/etc/gemini-cli/policies`, macOS `/Library/Application Support/GeminiCli/policies`, Windows `C:\ProgramData\gemini-cli\policies`, plus `--admin-policy` / `adminPolicyPaths` (supplemental ignored if standard admin dir has any `.toml`; admin dirs have strict ownership/permission checks)
- **Extensions:** `policies/*.toml` (tier 2; `allow` decisions and `yolo` mode configs in extension policies are ignored). (https://geminicli.com/docs/extensions/reference/)

Tier bases per table: Default 1, Extension 2, Workspace 3 (disabled), User 4, Admin 5; `final_priority = tier_base + (toml_priority / 1000)`, `priority` integer 0–999. **Official doc inconsistency:** worked example on same page shows Workspace `priority: 10` → `2.010`, User `100` → `3.100`, Admin `20` → `4.020`, off by one vs table; supplemental admin section also says "Tier 4 / Base 4". Prefer the table but verify in source if tier precedence matters.

Example (https://geminicli.com/docs/reference/policy-engine/):
```toml
[[rule]]
toolName = "run_shell_command"
commandPrefix = "git"
decision = "ask_user"
priority = 100
```

`[[rule]]` fields:
- `toolName` (string | string[]; wildcards `*`, `mcp_<server>_*`, `mcp_*_<tool>`, `mcp_*`)
- `subagent` (string; rule applies only to calls made by this subagent)
- `mcpName` (string; combine with simple tool name or alone for all tools; `mcpName = "*"` all MCP servers)
- `toolAnnotations` (map)
- `argsPattern` (RE2 regex against stable JSON args, top-level keys delimited by `\x00`; RE2 limits: no lookarounds/backrefs/`\uXXXX`, repetition ≤1000, compiled size ≤2000 instructions)
- `commandPrefix` (string | string[]), `commandRegex` (RE2; cannot combine with `commandPrefix`)
- `decision` (`allow` | `deny` | `ask_user`; non-interactive `ask_user` → deny)
- `priority` (0–999)
- `denyMessage` (string; docs also show `deny_message` in one subagent example — doc inconsistency; schema uses `denyMessage`)
- `modes` (array of `default`, `autoEdit`, `plan`, `yolo`)
- `interactive` (bool)
- `allowRedirection` (bool), `allowCommandSubstitution` (bool). (same)

- `deny` without `argsPattern` removes the tool from the model's view entirely. (same)
- Subagent names act as virtual `toolName` values for policy matching. (same)
- Example doc note: subagent page shows a stale `[[rules]]`/`action` example; policy-engine `[[rule]]` + `decision` is canonical. (https://geminicli.com/docs/core/subagents/)

---

## Artifact kind 9 — Extensions (bundles)

### Locations & management
- Installed extensions live under `<home>/.gemini/extensions/<name>/`; manifest `gemini-extension.json` at extension root. (https://geminicli.com/docs/extensions/reference/)
- Commands: `gemini extensions install <source> [--ref <ref>] [--auto-update] [--pre-release] [--consent] [--skip-settings]`, `uninstall <name...>`, `enable|disable <name> [--scope user|workspace]`, `update <name>|--all`, `config <name> [setting] [--scope]`, `extensions new <path> [template]`, `link <path>`. (same)
- On update, re-consent requested if hooks, context files/imports, skills, sub-agents, commands, policies, MCP entries, settings/plan directory, or other files change (not when only `version` changes; ignores `.git`, `.gemini-extension-install.json`, `.env`). (same)

### Manifest `gemini-extension.json`
Fields (https://geminicli.com/docs/extensions/reference/):

| Field | Type | Meaning |
|---|---|---|
| `name` | string (required) | Unique id; lowercase letters/numbers/dashes; expected to match directory name; used for conflict prefix. |
| `version` | string | Version. |
| `description` | string | Shown in gallery. |
| `migratedTo` | string (URL) | URL of new repo source; CLI checks it for updates and migrates installation. |
| `mcpServers` | object | Map name → MCP config (same schema as settings `mcpServers`, `trust` not allowed; `${extensionPath}` supported; `settings.json` wins same name). |
| `contextFileName` | string | Context file inside extension dir; if omitted and `GEMINI.md` exists it is loaded. |
| `excludeTools` | string[] | Tools excluded (supports command restrictions like `"run_shell_command(rm -rf)"`). |
| `plan.directory` | string | Fallback planning artifact directory. |
| `settings` | array of `{name, description, envVar, sensitive}` | Install-time settings stored in extension `.env`; `sensitive: true` → OS keychain. |
| `themes` | array | Custom UI themes (objects with `name`, `type`, color maps). |

- Variables `${extensionPath}`, `${workspacePath}`, `${/}` available in `gemini-extension.json` and `hooks/hooks.json`. (same)
- Bundled components: `GEMINI.md` (or `contextFileName`), `commands/*.toml`, `hooks/hooks.json`, `skills/<name>/SKILL.md`, `agents/*.md`, `policies/*.toml`. (same)
- Extension env sanitized: only standard safe vars + vars declared in `settings[].envVar`; extension's own `.env` auto-loaded. (same)
- Conflict resolution: loaded extensions merged; workspace config takes precedence on conflicts; extension commands lowest precedence, prefixed `/ext.command` on conflict. (same)
- Example (from docs):
```json
{
  "name": "my-extension",
  "version": "1.0.0",
  "description": "My awesome extension",
  "mcpServers": {
    "my-server": {
      "command": "node",
      "args": ["${extensionPath}/my-server.js"],
      "cwd": "${extensionPath}"
    }
  },
  "contextFileName": "GEMINI.md",
  "excludeTools": ["run_shell_command"],
  "migratedTo": "https://github.com/new-owner/new-extension-repo",
  "plan": { "directory": ".gemini/plans" }
}
```

---

## Tool names / model names referenced inside artifacts

### Built-in tool names (for `tools`, `excludeTools`, hooks matchers, policy `toolName`)
From https://geminicli.com/docs/reference/tools/:
- Execution: `run_shell_command`
- File system: `glob`, `grep_search` (legacy alias `search_file_content`), `list_directory`, `read_file`, `read_many_files`, `replace`, `write_file`
- Interaction: `ask_user`, `write_todos`
- Experimental tracker: `tracker_create_task`, `tracker_update_task`, `tracker_get_task`, `tracker_list_tasks`, `tracker_add_dependency`, `tracker_visualize`
- MCP: `list_mcp_resources`, `read_mcp_resource`; discovered MCP tools are `mcp_<server>_<tool>`
- Memory/planning/system/web: `activate_skill`, `get_internal_docs`, `enter_plan_mode`, `exit_plan_mode`, `complete_task`, `update_topic`, `google_web_search` (NOT `web_search`), `web_fetch`
- `argsPattern` top-level argument keys (same page): e.g. `write_file`: `file_path`, `content`; `run_shell_command`: `command`, `description`, `dir_path`, `is_background`; full key table available on tools reference.
- Conceptual mapping: snake_case verb_noun; subagent `tools` uses same names; `excludeTools` in `gemini-extension.json`/MCP config uses same names; hooks matchers match these names (regex) or `mcp_<server>_<tool>`.

### Model names
- Subagent `model`: any Gemini model id or `inherit` (default). Docs examples: `gemini-3-flash-preview`, `gemini-3-preview`. (https://geminicli.com/docs/core/subagents/)
- `settings.json` `model.name`; `modelConfigs` aliases. Current built-in defaults (configuration page, Dec 2026) include: `gemini-3-pro-preview`, `gemini-3.1-pro-preview`, `gemini-3.1-pro-preview-customtools`, `gemini-3-flash-preview`, `gemini-3.1-flash-lite-preview`, `gemini-3.1-flash-lite`, `gemini-3.5-flash-lite`, `gemini-3.5-flash`, `gemini-3.8-flash`, `gemini-2.5-pro`, `gemini-2.5-flash`, `gemini-2.5-flash-lite`, `gemma-4-31b-it`, `gemma-4-26b-a4b-it`, `auto`, plus aliases `pro`, `flash`, `flash-lite`, `auto-gemini-3`, `auto-gemini-2.5`. (https://geminicli.com/docs/reference/configuration/)
- Browser agent `visualModel` example: `gemini-2.5-computer-use-preview-10-2025`. (https://geminicli.com/docs/core/subagents/)

---

## Conversion notes (lossy points)

### Converting INTO Gemini CLI
- **Instructions:** emit `GEMINI.md` at project root (and/or `~/.gemini/GEMINI.md`). If source has `AGENTS.md`, either keep `AGENTS.md` and set `context.fileName: ["AGENTS.md", "GEMINI.md"]` or import via `@./AGENTS.md`. Inline/expand imports from other harnesses — `@import` syntax only resolves `@path` text, and `@` inside code spans is ignored.
- **Scoped rules (Cursor `.mdc`, Copilot `*.instructions.md`):** no glob/conditional instruction mechanism. Choices: flatten into `GEMINI.md` (loses globs/activation), split into nested `GEMINI.md` files by directory (directory scoping only), or convert on-demand rules to `SKILL.md` (model-invoked + user consent via `activate_skill`). No manual `@rule` equivalent.
- **Skills:** `SKILL.md` is the most portable artifact. Keep only `name` + `description`; strip Cursor `paths`/`globs`/`icon`/`color`/`metadata`/`disable-model-invocation`, Copilot `allowed-tools`/`argument-hint`/`user-invocable`/`context: fork` (not documented by Gemini). Ensure skill directory nesting ≤1 level under skills root and exact `SKILL.md` casing; frontmatter must start file with `name`+`description`.
- **Commands:** target TOML `prompt` + optional `description`. Map source `$ARGUMENTS`/`{{args}}`/`${input:x}` → `{{args}}` (single positional placeholder; named/positional args lossy). Dynamic shell/file injection only exists in Gemini (`!{...}`, `@{...}`); Copilot/Cursor command templates must inline static text or rely on model. Source frontmatter for `allowed-tools`/`model`/`agent`/`tools` has no TOML equivalent (lossy); `argument-hint` dropped. Copilot prompt files (`*.prompt.md`) → TOML.
- **Subagents:** map `name`, `description`, body, `tools` (translate tool names to Gemini names, e.g. `read`→`read_file`, `search`→`grep_search`/`glob`, `edit`→`replace`/`write_file`, `execute`→`run_shell_command`, unknown/MCP names → `mcp_<server>_*` or omit). `model` → Gemini model id or `inherit`. Cursor `readonly: true` → restrict `tools` to reads or add deny policy; `is_background` has no frontmatter equivalent. Copilot `argument-hint`/`handoffs`/`skills`/`mcp-servers`/`user-invocable`/`disable-model-invocation` have no documented equivalents (`mcpServers` inline is supported but different YAML shape). `kind: remote` requires A2A config not covered here.
- **MCP:** write `mcpServers` into `.gemini/settings.json` or `~/.gemini/settings.json`. Pitfall: generic `url` from Cursor/Copilot/Claude (Streamable HTTP in those clients) must map to Gemini **`httpUrl`**, not `url` (which is SSE). Drop Copilot's `type: "stdio"|"local"` (inferred from `command`); map `tools` array → `includeTools` (or rely on policy); `${env:NAME}`/`${workspaceFolder}`/`${userHome}` syntaxes must be rewritten to `$VAR`/`${VAR}` plus literal paths; `envFile` not supported; `trust: true` only in settings.json, not extensions. Server names should avoid underscores.
- **Hooks:** convert to `settings.json` `hooks` with PascalCase events and nested `{matcher, sequential, hooks:[{type:"command", command, timeout(ms), name}]}` inside an **array**. Event/field mapping lossy: Cursor `afterFileEdit` → `AfterTool` matcher `write_file|replace` (adapt JSON payload `tool_input` vs `file_path`/`edits`); `beforeShellExecution` → `BeforeTool` matcher `run_shell_command`; `beforeMCPExecution` → `BeforeTool` matcher `mcp_<server>_<tool>` or `mcp_*`; `beforeSubmitPrompt` → `BeforeAgent`; `stop` → `AfterAgent`; Copilot `preToolUse` → `BeforeTool`; `sessionStart` → `SessionStart`; `sessionEnd` → `SessionEnd`. Output schemas differ: Gemini top-level `decision`/`reason`/`continue`/`systemMessage` and `hookSpecificOutput.*`; exit 2 = block. Cursor/Copilot prompt/HTTP hooks have no Gemini equivalent (only `"command"` type).
- **Permissions:** map deny rules → policy `decision = "deny"` in `~/.gemini/policies/*.toml` (workspace policies currently disabled — project-scoped permission file cannot be honored today → lossy). `allow` → `allow`, ask/approval → `ask_user`; priorities 0–999 combined with tiers. Tool tokens (`Shell(git)`, `Read(src/**)`, custom agent `tools` allowlists) must be rewritten as `toolName` + `commandPrefix`/`commandRegex`/`argsPattern` rules (RE2 only; no lookarounds/backrefs). Cursor `permissions.json` `autoRun` classifier hints have no direct Gemini equivalent. Legacy `tools.exclude` deprecated; use deny policy.
- **Extensions:** create `gemini-extension.json` + `commands/`, `hooks/hooks.json`, `skills/`, `agents/`, `policies/`. Cursor `.cursor-plugin/plugin.json` and Copilot `plugin.json`/Agent Plugins fields (`author`, `license`, marketplace metadata, `variables`, arbitrary component paths) mostly don't exist in `gemini-extension.json`; rules and subagent/command/hook layouts must be re-laid out. Extension `allow` policy decisions are ignored.

### Converting FROM Gemini CLI
- `GEMINI.md` → `AGENTS.md`/`CLAUDE.md` (Copilot), `AGENTS.md` (Cursor both surfaces) or `.cursor/rules/*.mdc`. Must **inline** `@imports` for targets without import support (Cursor treats `@file` as read-on-demand pointer, not inlined; Copilot CLI expands `@` only in `copilot-instructions.md`/`AGENTS.md`/`CLAUDE.md`). JIT/nested `GEMINI.md` hierarchy has no equal in Copilot (nearest AGENTS.md only); flatten or map to nested `AGENTS.md`/Cursor nested `AGENTS.md` (Cursor supports nested; Terminal UI also).
- TOML commands → Markdown prompt files/commands/skills: `!{shell}` and `@{file}` produce dynamic per-invocation content other harnesses generally cannot reproduce statically (Copilot prompt files can embed `${input:x}` but not shell output; Cursor commands support no documented placeholders) → lossy; consider converting dynamic commands to skills/scripts or documenting the shell step. Cursor migration: on-demand command → `.cursor/skills/<name>/SKILL.md` with `disable-model-invocation: true` (preferred per `/migrate-to-skills`).
- Subagent fields with no clear target equivalents: `kind`, `mcpServers` inline (Claude/Copilot cloud have variants), `temperature`, `max_turns`, `timeout_mins`. `tools` wildcard `mcp_<server>_*` maps cleanly only where harness supports MCP tool namespacing (Claude/Copilot use `<server>/*`; Cursor has no tools allowlist, only `readonly`).
- Policy TOML tiers/priorities/RE2 `argsPattern` have no cross-harness equivalent; convert to Cursor `permissions.json` (allowlists only — deny not representable; use hooks for deny), Cursor hooks, or Copilot custom-agent `tools` + hooks.
- Extensions bundle → Copilot Agent Plugins 1.0 (skills + MCP portable; Copilot-specific components under `com.github.copilot/`) or Cursor Grok Build plugin (`.cursor-plugin/plugin.json`); `GEMINI.md` context file inside extension has no standard plugin slot in Cursor/Copilot (Copilot legacy plugins: skills/MCP portable, agents/hooks/rules under `com.github.copilot/`).

## UNVERIFIED registry

- GEMINI.md conflict-precedence beyond concatenation (no nearest-wins documented) and all artifact hard size limits.
- Same-name subagent precedence between user `~/.gemini/agents/` and workspace `.gemini/agents/` files.
- `mcp_config.json` location, schema, and merge semantics (only mentioned in MCP env-sanitization note/example).
- Exact authoritative policy tier bases due to doc inconsistency noted above (verify in source if tier ordering matters).
- Legacy/future Antigravity CLI formats (out of scope).
