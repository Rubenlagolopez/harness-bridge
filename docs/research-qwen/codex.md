# OpenAI Codex CLI — Artifact Research

> Researched: 2026-12-17. RESEARCH ONLY — no app code.
> Every claim cites an official docs URL. Items that could not be confirmed against a fetched page are marked **UNVERIFIED**.
> Docs base: `https://learn.chatgpt.com/docs/<page>` (append `.md` for raw Markdown; index: https://learn.chatgpt.com/docs/llms.txt). The older `developers.openai.com/codex/*` URLs now redirect into this set; plugin-packaging docs live at `https://developers.openai.com/plugins/build/*`.

## Overview & docs consulted

Codex (CLI + IDE extension + ChatGPT desktop app) customization surface: layered `AGENTS.md` instruction files, experimental Starlark `.rules` for out-of-sandbox commands, Agent-Skills-format skills (`.agents/skills/`), **deprecated** custom prompts (`~/.codex/prompts/`), TOML custom subagents, MCP servers in `config.toml`, declarative JSON hooks with a trust model, TOML config with sandbox/approval policies and permission profiles, and Agent-Plugins-format plugins with a repo/personal marketplace.

Pages consulted (all fetched 2026-12-17 unless noted):

| Topic | URL |
| --- | --- |
| Doc index | https://learn.chatgpt.com/docs/llms.txt |
| AGENTS.md instructions | https://learn.chatgpt.com/docs/agent-configuration/agents-md.md |
| Rules (experimental) | https://learn.chatgpt.com/docs/agent-configuration/rules.md |
| Skills | https://learn.chatgpt.com/docs/build-skills.md |
| Custom prompts (deprecated) | https://learn.chatgpt.com/docs/custom-prompts.md |
| Subagents / custom agents | https://learn.chatgpt.com/docs/agent-configuration/subagents.md |
| MCP | https://learn.chatgpt.com/docs/extend/mcp.md |
| Hooks | https://learn.chatgpt.com/docs/hooks.md |
| Config basics (precedence, approvals, sandbox) | https://learn.chatgpt.com/docs/config-file/config-basic.md |
| Config advanced (profiles, approval policies, env policy) | https://learn.chatgpt.com/docs/config-file/config-advanced.md |
| Config reference | https://learn.chatgpt.com/docs/config-file/config-reference.md |
| Permissions (named profiles) | https://learn.chatgpt.com/docs/permissions.md |
| Memories | https://learn.chatgpt.com/docs/customization/memories.md |
| Plugins (overview) | https://learn.chatgpt.com/docs/plugins.md |
| Plugin packaging / manifest / marketplace | https://developers.openai.com/plugins/build/plugins |

Notable recent changes:

- **Custom prompts are deprecated** — replaced by skills. (https://learn.chatgpt.com/docs/custom-prompts.md)
- **`approval_policy = "untrusted"` retired**; migrate per docs. (https://learn.chatgpt.com/docs/config-file/config-advanced.md)
- Since CLI **0.176.0**, skill descriptions are omitted from the model's initial skill list by default (`[features] omit_skill_descriptions`). (https://learn.chatgpt.com/docs/build-skills.md)
- Memories storage migrated `memories/` → `memories_v2/` (dual-write during migration). (https://learn.chatgpt.com/docs/customization/memories.md)
- Docs moved from `developers.openai.com/codex/` to `learn.chatgpt.com/docs/` (old URLs redirect — verified via llms.txt pointers).

---

## 1. Instructions / Memory (`AGENTS.md`)

### File locations (project + global)

| Scope | Path | Notes |
| --- | --- | --- |
| Global | `$CODEX_HOME/AGENTS.override.md`, else `$CODEX_HOME/AGENTS.md` (default `~/.codex`) | Only the **first non-empty** file at this level is used |
| Project | `AGENTS.override.md` → `AGENTS.md` → `project_doc_fallback_filenames` names, checked per directory from project root (typically Git root) down to CWD | At most **one file per directory**; if no project root, only CWD is checked |

Source: https://learn.chatgpt.com/docs/agent-configuration/agents-md.md

### Filename conventions

- Fixed names: `AGENTS.md`, `AGENTS.override.md`; fallback names configurable via `project_doc_fallback_filenames` (e.g. `["TEAM_GUIDE.md", ".agents.md"]`). Names not on the list are ignored. (https://learn.chatgpt.com/docs/agent-configuration/agents-md.md)
- Plain Markdown, no frontmatter. A `## Code Review Rules` section is convention for GitHub code review. (https://learn.chatgpt.com/docs/agent-configuration/agents-md.md)

### Minimal example

```markdown
# AGENTS.md

## Repository expectations
- Run `npm run lint` before opening a pull request.
```

### Precedence / merge rules

- Files are concatenated **root → CWD**, joined with blank lines; closer-to-CWD content appears later and thus overrides earlier guidance in practice. Each chunk is injected as a user-role message headed `# AGENTS.md instructions for <dir>` (per earlier-verified page content; header behavior confirmed in search snippet — treat exact heading text as UNVERIFIED). (https://learn.chatgpt.com/docs/agent-configuration/agents-md.md)
- Empty files are skipped. Chain rebuilds every run / TUI session (no cache). (https://learn.chatgpt.com/docs/agent-configuration/agents-md.md)
- `CODEX_HOME` env var relocates the whole Codex home (profiles/automation users). (https://learn.chatgpt.com/docs/agent-configuration/agents-md.md)

### Argument placeholders

None. **Not supported.**

### Size limits

Combined instruction chain stops at `project_doc_max_bytes` — **default 32 KiB**. (https://learn.chatgpt.com/docs/agent-configuration/agents-md.md)

### Memories (auto-memory, separate mechanism)

- Off by default; enable with `[features] memories = true` in `config.toml`. (https://learn.chatgpt.com/docs/customization/memories.md)
- Stored under `$CODEX_HOME/memories_v2/` (new) or `$CODEX_HOME/memories/` (existing v1 store kept); `memories.version` selects explicitly. Treat as generated state, not hand-edited. (https://learn.chatgpt.com/docs/customization/memories.md)
- Settings: `memories.generate_memories`, `memories.use_memories`, `memories.disable_on_external_context` (alias `memories.no_memories_if_mcp_or_web_search`), `memories.min_rate_limit_remaining_percent`, `memories.extract_model`, `memories.consolidation_model`. `/memories` controls per-chat. (https://learn.chatgpt.com/docs/customization/memories.md)
- **No `CLAUDE.md` support documented** — Codex reads AGENTS.md (+ configured fallbacks) only. (https://learn.chatgpt.com/docs/agent-configuration/agents-md.md)

### Tool/model names

None in instruction files. Mapping: Claude Code `CLAUDE.md`, OpenCode `AGENTS.md`.

---

## 2. Rules (exec-permission rules — experimental)

> These are **command-permission** rules (which commands may run outside the sandbox), not instruction rules. "Rules are experimental and may change." (https://learn.chatgpt.com/docs/agent-configuration/rules.md)

### File locations

- `rules/` folder under **every active config layer**: user `~/.codex/rules/` (e.g. `default.rules`), project `<repo>/.codex/rules/` (loaded only when the project `.codex/` layer is trusted), Team Config locations, system layer. (https://learn.chatgpt.com/docs/agent-configuration/rules.md)
- TUI allow-list additions are written to `~/.codex/rules/default.rules`. Smart approvals may propose `prefix_rule` entries. (https://learn.chatgpt.com/docs/agent-configuration/rules.md)

### Format / schema

Starlark (Python-like, side-effect-free) files with `*.rules` extension. Verified API: `prefix_rule()`: (https://learn.chatgpt.com/docs/agent-configuration/rules.md)

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `pattern` | list of string or list-of-string unions | Yes | Command-prefix argv to match (each element a literal or alternatives, e.g. `["view","list"]`) |
| `decision` | `allow` \| `prompt` \| `forbidden` | No (default `allow`) | Action on match; **most restrictive wins** (`forbidden` > `prompt` > `allow`) |
| `justification` | string | No | Human-readable reason surfaced in prompts/rejections |
| `match`, `not_match` | list of strings | No (default `[]`) | Inline unit tests validated at load |

### Minimal example

```python
prefix_rule(
    pattern = ["gh", "pr", "view"],
    decision = "prompt",
    justification = "Viewing PRs is allowed with approval",
    match = ["gh pr view 7888"],
    not_match = ["gh pr --repo openai/codex view 7888"],
)
```

### Precedence / merge rules

All matching rules across layers apply; the most restrictive decision wins. Compound shell commands (`bash -lc "a && b"`) are split with tree-sitter into individual commands when the script is a linear chain of plain words joined by `&&`/`||`/`;`/`|`; otherwise the whole invocation is matched as one argv. (https://learn.chatgpt.com/docs/agent-configuration/rules.md)

### Testing

`codex execpolicy check --pretty --rules <file> -- <command…>` emits JSON with the strictest decision and matching rules; multiple `--rules` flags combine files. (https://learn.chatgpt.com/docs/agent-configuration/rules.md)

### Argument placeholders / size limits

None documented. **Not supported / not documented.**

### Mapping

Closest analogues: OpenCode `permissions` deny rules and Claude `permissions.deny` — but Codex rules are argv-prefix based, Starlark-authored, and experimental.

---

## 3. Skills

### File locations

| Scope | Location |
| --- | --- |
| REPO | `$CWD/.agents/skills`, ancestor `$CWD/../.agents/skills` (inside a Git repo), `$REPO_ROOT/.agents/skills` — scanned from CWD up to repo root |
| USER | `$HOME/.agents/skills` |
| ADMIN | `/etc/codex/skills` (macOS/Linux; machine/container-wide) |
| SYSTEM | Bundled with Codex by OpenAI (`skill-creator`, `skill-installer`; enabled by default) |

Same-`name` skills are **not merged** — both can appear in selectors. Symlinked skill folders are followed. (https://learn.chatgpt.com/docs/build-skills.md)

### Filename conventions

- One directory per skill containing **`SKILL.md`** (required) plus optional `scripts/`, `references/`, `assets/`, and `agents/openai.yaml`. Built on the open Agent Skills standard (agentskills.io). (https://learn.chatgpt.com/docs/build-skills.md)

### Format / frontmatter fields

`SKILL.md` frontmatter — **`name` and `description` are the only required fields** (docs state these two; the Agent Skills spec allows more — treat additional standard fields as UNVERIFIED for Codex): (https://learn.chatgpt.com/docs/build-skills.md)

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string | Skill name (required) |
| `description` | string | When to use / skip; keep concise (required) |

Optional sidecar `agents/openai.yaml` (ChatGPT desktop UI metadata + invocation policy + tool dependencies): (https://learn.chatgpt.com/docs/build-skills.md)

| Field | Type | Meaning |
| --- | --- | --- |
| `interface.display_name` | string | User-facing name |
| `interface.short_description` | string | User-facing description |
| `interface.icon_small` / `icon_large` | path | Icons |
| `interface.brand_color` | string | Hex color |
| `interface.default_prompt` | string | Surrounding prompt |
| `policy.allow_implicit_invocation` | bool (default `true`) | `false` → no implicit invocation; explicit `$skill` still works |
| `dependencies.tools[]` | list | `{type: "mcp", value, description, transport, url}` tool dependencies |

### Minimal example

```markdown
---
name: skill-name
description: Explain exactly when this skill should and should not trigger.
---

Skill instructions for ChatGPT or Codex to follow.
```

### Invocation / loading

- Explicit: `/skills` or `$` mention (e.g. `$skill-creator`, `$skill-installer linear`); implicit: model selects by name/description. (https://learn.chatgpt.com/docs/build-skills.md)
- Progressive disclosure: initial list carries names (+locations; descriptions omitted by default since 0.176.0). Initial-list budget: **2% of the context window**, or **8,000 characters** if window unknown; `skills.max_context_tokens` raises it up to 10,000 tokens. Overflow: descriptions shortened first, then skills omitted with a warning. Budget doesn't apply to the loaded `SKILL.md` body. (https://learn.chatgpt.com/docs/build-skills.md)

### Enable/disable

```toml
[[skills.config]]
path = "/path/to/skill/SKILL.md"   # or name = "..." — exactly one selector per entry
enabled = false                     # last matching entry wins

[skills.bundled]
enabled = false                      # all bundled system skills for this project
```

Restart Codex after config changes; skill file changes are detected automatically. (https://learn.chatgpt.com/docs/build-skills.md)

### Argument placeholders

None documented in SKILL.md (prompt args go through the conversation, not placeholders). **Not supported** (unlike deprecated custom prompts — §4).

### Tool/model names

`dependencies.tools` can declare MCP servers (e.g. `openaiDeveloperDocs`, `streamable_http`). No model fields in skills. (https://learn.chatgpt.com/docs/build-skills.md)

---

## 4. Commands (custom prompts — DEPRECATED)

> "Custom prompts are deprecated. Use skills for reusable instructions." (https://learn.chatgpt.com/docs/custom-prompts.md)

### File locations

- `~/.codex/prompts/*.md` only (**top-level** Markdown files; subdirectories ignored). Local-only — not shared via the repo. Works in CLI and IDE extension; restart required after edits. (https://learn.chatgpt.com/docs/custom-prompts.md)

### Format / frontmatter fields

| Field | Type | Meaning |
| --- | --- | --- |
| `description` | string | Shown under the command name in the popup |
| `argument-hint` | string | Documents expected `KEY=<value>` parameters |

### Minimal example

```markdown
---
description: Prep a branch, commit, and open a draft PR
argument-hint: [FILES=<paths>] [PR_TITLE="<title>"]
---
Create a branch named `dev/<feature_name>`. Stage files: $FILES.
Open a draft PR; use $PR_TITLE when supplied.
```

### Invocation & placeholders

- Invoked as `/prompts:draftpr` (or by prompt name) from the slash menu. (https://learn.chatgpt.com/docs/custom-prompts.md)
- `$1`…`$9` positional (space-separated); `$ARGUMENTS` = all; **named** `$KEY` placeholders filled via `KEY=value` (quote values with spaces); `$$` emits a literal `$`. (https://learn.chatgpt.com/docs/custom-prompts.md)

### Precedence / limits

No project-level location, no merge rules (local-only). No size limits documented. (https://learn.chatgpt.com/docs/custom-prompts.md)

### Mapping

Nearest current equivalents: OpenCode `commands/*.md` (has `$ARGUMENTS`/`$N` but no named args) and Claude skills with `arguments`. Codex named `KEY=value` args + `$$` escape are unique.

---

## 5. Agents (custom subagents)

### File locations

| Scope | Path |
| --- | --- |
| Personal (global) | `~/.codex/agents/*.toml` |
| Project | `.codex/agents/*.toml` |

One agent per file. Custom agents **inherit** the parent's permissions, provider, and MCP servers — a custom agent file **cannot override** those (`sandbox_mode`, `approval_policy`, `model_provider`, `mcp_servers` in the file are ignored). Skills inherit from the parent; individual skills can be disabled via `skills.config`. A custom `name` matching a built-in (`explorer` etc.) **takes precedence**. (https://learn.chatgpt.com/docs/agent-configuration/subagents.md)

Built-ins: `default`, `worker`, `explorer`. (https://learn.chatgpt.com/docs/agent-configuration/subagents.md)

### File schema

Required: (https://learn.chatgpt.com/docs/agent-configuration/subagents.md)

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string | Identity used when spawning (source of truth; filename is convention) |
| `description` | string | When Codex should use this agent |
| `developer_instructions` | string | Core behavior instructions |

Optional: `model`, `model_reasoning_effort`, `model_reasoning_summary`, `model_verbosity` (values per config reference); capability reduction via `features.shell_tool`, `features.apps`, `features.plugins`, `features.memories`, `features.request_permissions_tool` set to `false`; `skills.config`; `skills.include_instructions = false`. (https://learn.chatgpt.com/docs/agent-configuration/subagents.md)

Model resolution order: explicit spawn value → `[agents]` default → parent's value; a file setting only `model` preserves the previously resolved effort. (https://learn.chatgpt.com/docs/agent-configuration/subagents.md)

### Global `[agents]` settings (config.toml)

| Field | Type | Meaning |
| --- | --- | --- |
| `agents.enabled` | bool | Multi-agent tools on/off (default `true`) |
| `agents.max_concurrent_threads_per_session` | number | Cap on concurrent spawned threads (legacy alias `agents.max_threads`) |
| `agents.default_subagent_model` | string | Default spawned model |
| `agents.default_subagent_reasoning_effort` | string | Default spawned effort |
| `agents.interrupt_message` | bool | Model-visible interruption message (default `true`) |

(https://learn.chatgpt.com/docs/agent-configuration/subagents.md)

### Minimal example (`.codex/agents/reviewer.toml`)

```toml
name = "reviewer"
description = "PR reviewer focused on correctness, security, and missing tests."
model = "gpt-6.2-sol"
model_reasoning_effort = "medium"
developer_instructions = """
Review code like an owner. Do not edit files.
Lead with concrete findings; avoid style-only comments.
"""
```

### Argument placeholders / size limits

None. **Not supported / not documented.**

### Mapping

Claude subagents (Markdown frontmatter) are richer: `tools`, `hooks`, `mcpServers`, `permissionMode`, `isolation: worktree`, `memory` — all unavailable in Codex agent files (inherit-only). OpenCode agents are Markdown with `mode`/`permissions`.

---

## 6. MCP servers

### Location

`[mcp_servers.<server-name>]` tables in `~/.codex/config.toml` (user) or project `.codex/config.toml` (trusted projects only). Config is shared between CLI and IDE extension. (https://learn.chatgpt.com/docs/extend/mcp.md, https://learn.chatgpt.com/docs/config-file/config-basic.md)

### Schema

STDIO servers: (https://learn.chatgpt.com/docs/extend/mcp.md)

| Field | Type | Meaning |
| --- | --- | --- |
| `command` | string | **Required** executable |
| `args` | list | Arguments |
| `env` | object | Env vars to set |
| `env_vars` | list | Env vars to forward; entries are names or `{name, source = "local"|"remote"}` |
| `cwd` | string | Working directory |

Streamable HTTP servers: (https://learn.chatgpt.com/docs/extend/mcp.md)

| Field | Type | Meaning |
| --- | --- | --- |
| `url` | string | **Required** endpoint |
| `auth` | `oauth` (default) \| `chatgpt` | Auth to try after bearer/header credentials |
| `bearer_token_env_var` | string | Env var holding bearer token |
| `http_headers` | object | Static headers |
| `env_http_headers` | object | Header → env-var-name map |
| `http_headers_helper` | string | Local command printing JSON headers (local connections only; refreshed once on 401/403) |

Common options: `environment_id` (default `local`; remote executor ID), `startup_timeout_sec` (default `10`), `tool_timeout_sec` (default `60`), `enabled` (default true), `required` (fail startup if not ready), `startup_readiness` (`connection` default \| `catalog`), `enabled_tools`, `disabled_tools`, `default_tools_approval_mode` (`auto`|`prompt`|`writes`|`approve`), `tools.<tool>.approval_mode`, `tools.<tool>.output_token_limit`. Lazy stdio startup controlled by `features.mcp_lazy_stdio_startup`; `mcp_optional_startup_grace_ms` (default 1000). (https://learn.chatgpt.com/docs/extend/mcp.md)

### CLI / TUI

`codex mcp add <name> [--env K=V]... -- <command>` (stdio) or `--url` (HTTP); `codex mcp list`; `codex mcp login <name> [--no-browser]` for OAuth; `/mcp` in TUI. (https://learn.chatgpt.com/docs/extend/mcp.md)

### Minimal example

```toml
[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]

[mcp_servers.openaiDeveloperDocs]
url = "https://developers.openai.com/mcp"
```

### Naming

Hook matchers reference MCP tools as `mcp__<server>__<tool>` (e.g. `mcp__filesystem__read_file`). (https://learn.chatgpt.com/docs/hooks.md)

### Argument placeholders / merge

No `${VAR}` expansion documented in MCP tables (UNVERIFIED absence — config reference not exhaustively checked for env interpolation). Config layers follow normal precedence (project closest wins, trusted only). (https://learn.chatgpt.com/docs/config-file/config-basic.md)

---

## 7. Hooks

### File locations

| Scope | `hooks.json` location |
| --- | --- |
| System (macOS/Linux) | `/etc/codex/hooks.json` |
| System (Windows) | `%ProgramData%\OpenAI\Codex\hooks.json` |
| User | `$CODEX_HOME/hooks.json` (`~/.codex/hooks.json`) |
| Trusted project | `.codex/hooks.json` (checked project root → CWD; trusted layers only) |
| Plugin | `hooks/hooks.json` by default, or `extensions.com.openai.hooks` in the manifest (manually installed Codex desktop plugins only) |

Hooks can also be declared inline under `[hooks]` in `config.toml` (`[[hooks.Event]]` / `[[hooks.Event.hooks]]`). If a layer declares both formats, Codex loads both and warns — prefer one. Matching hooks from multiple sources **all run** (same command in two files can run twice). (https://learn.chatgpt.com/docs/hooks.md)

### Trust model

Non-managed hooks must be **reviewed and trusted** before running; trust is recorded against the hook's hash (changed hooks are skipped until re-trusted). `/hooks` inspects/trusts/disables. Managed hooks (system/MDM/cloud/`requirements.toml`) are trusted by policy and can't be disabled by users. `--dangerously-bypass-hook-trust` bypasses for one invocation. (https://learn.chatgpt.com/docs/hooks.md)

### Config shape

```json
{
  "description": "Optional lifecycle hooks for this workspace.",
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "/usr/bin/python3 .codex/hooks/pre_tool_use_policy.py",
            "timeout": 30,
            "statusMessage": "Checking Bash command"
          }
        ]
      }
    ]
  }
}
```

Handler fields: `type` — `command` and `mcp_tool` supported; **`prompt` and `agent` are parsed but skipped**. Also `command`, `commandWindows`/`command_windows`, `timeout` (seconds; default **600**; `SessionEnd`/`Interrupt` default 1s, max 3s), `statusMessage`, `additionalContextLimit`, `async` (background). Commands run with the session cwd. (https://learn.chatgpt.com/docs/hooks.md)

### Events (verified list)

`SessionStart` (matcher: `startup|resume|clear|compact|fork`), `SessionEnd` (matcher: `other`), `SubagentStart`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreModelRequest`, `PostModelRequest` (no matcher), `PreCompact` / `PostCompact` (matcher: `manual|auto`), `UserPromptSubmit` (no matcher), `SubagentStop`, `Stop` (no matcher), `Interrupt` (no matcher). `matcher` is a regex; `"*"`, `""`, or omitted = match all. (https://learn.chatgpt.com/docs/hooks.md)

Tool coverage for Pre/PostToolUse: shell (`Bash`), `apply_patch` (matchable as `apply_patch`/`Edit`/`Write`), MCP tools (`mcp__fs__read`), other local function tools (`update_plan`; `spawn_agent` matches `Agent`). Not covered: MCP Apps direct calls, hosted tools like `WebSearch`. (https://learn.chatgpt.com/docs/hooks.md)

### I/O contract

- Input: one JSON object on stdin — common fields `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `model` (Codex-specific), `permission_mode` (`default|acceptEdits|plan|dontAsk|bypassPermissions`), `turn_id` (turn-scoped events). (https://learn.chatgpt.com/docs/hooks.md)
- Output: exit 0 + no output = success. Shared JSON fields `continue`, `stopReason`, `systemMessage`, `suppressOutput` (parsed, not implemented). `PreToolUse` deny: `hookSpecificOutput.permissionDecision: "deny"` + `permissionDecisionReason` (legacy `decision: "block"` + `reason` also accepted; exit code 2 + stderr also blocks); `permissionDecision: "allow"` + `updatedInput` rewrites the call; `"ask"`/`continue:false` parsed but **not supported yet**. (https://learn.chatgpt.com/docs/hooks.md)
- Large outputs: `additionalContextLimit` caps model-visible context; excess saved to disk with a preview. (https://learn.chatgpt.com/docs/hooks.md)

### Placeholders / merge

No `${...}` path placeholders documented (use `$(git rev-parse --show-toplevel)` in commands — docs recommend git-root resolution). Hooks merge across sources (all matching run). (https://learn.chatgpt.com/docs/hooks.md)

### Mapping

Structurally the closest to Claude Code hooks (JSON, events, matcher, exit-2/JSON decisions), but: Codex adds hash-based trust review, `mcp_tool` handlers, `async`, and model-request events; Claude has more events (FileChanged, ConfigChange, Worktree*, Elicitation*, etc.) and `http`/`prompt`/`agent` handler types.

---

## 8. Permissions / Settings

### Config files & precedence

`~/.codex/config.toml` (TOML) + project `.codex/config.toml`. Resolution order (**highest first**): (https://learn.chatgpt.com/docs/config-file/config-basic.md)

1. CLI flags and `--config` / `-c key=value` overrides
2. Project `.codex/config.toml` files, project root → CWD (closest wins; **trusted projects only**)
3. Profile file selected with `--profile <name>` (`~/.codex/<name>.config.toml`)
4. User config `~/.codex/config.toml`
5. Cloud-managed `config.toml` defaults (signed-in workspace)
6. System config `/etc/codex/config.toml` (Unix)
7. Built-in defaults

Enforcement constraints come from `requirements.toml` (MDM/managed): e.g. disallow `approval_policy = "never"` or `sandbox_mode = "danger-full-access"`; MDM/legacy managed-device requirements rank above Agent Security. Untrusted projects skip project `.codex/` layers entirely (config, hooks, rules). (https://learn.chatgpt.com/docs/config-file/config-basic.md)

### Approvals & sandbox

| Key | Values | Meaning |
| --- | --- | --- |
| `approval_policy` | `"on-request"` \| `"never"` \| `{granular = {sandbox_approval, rules, mcp_elicitations, request_permissions, skill_approval}}` | When Codex pauses. **`"untrusted"` retired.** |
| `approvals_reviewer` | `"user"` \| `"auto_review"` | Route approvals to Auto-review |
| `sandbox_mode` | `"read-only"` \| `"workspace-write"` \| `"danger-full-access"` | FS/network isolation |
| `[sandbox_workspace_write]` | `writable_roots`, `exclude_tmpdir_env_var`, `exclude_slash_tmp`, `network_access` | workspace-write tuning |
| `allow_login_shell` | bool | Disallow login shells for shell tools |

In `workspace-write`, `.git/`, `.agents/`, `.codex/`, `.aws/` stay read-only. `web_search` ∈ `cached` (default) \| `indexed` \| `live` \| `disabled`. `[shell_environment_policy]` (`inherit = "none"|"core"`, `set`, `filters` with `include`/`exclude`, `ignore_default_excludes`) controls env passed to commands. (https://learn.chatgpt.com/docs/config-file/config-basic.md, https://learn.chatgpt.com/docs/config-file/config-advanced.md)

### Named permission profiles (beta)

Built-ins: `:read-only`, `:workspace`, `:danger-full-access`. Custom: `[permissions.<name>]` + `default_permissions = "<name>"`. Profile fields: `description`, `extends` (cannot extend `:danger-full-access`; no cycles), `workspace_roots."<path>" = true`, `filesystem."<path>" = read|write|deny` (+ subpath maps, `glob_scan_max_depth`; deny wins over equally specific rules), `network.enabled`, `network.domains."<pattern>" = allow|deny` (`*.example.com`, `**.example.com`, `*` allow-only), `network.unix_sockets`, proxy settings (`proxy_url` default `http://127.0.0.1:3128`, SOCKS5, etc.). Requires `[features] network_proxy = true` unless managed. Higher-precedence layers can add/replace entries under the same profile name without restating it. (https://learn.chatgpt.com/docs/permissions.md)

### Minimal example

```toml
model = "gpt-6.1-sol"
approval_policy = "on-request"
sandbox_mode = "workspace-write"

[permissions.project-edit]
extends = ":workspace"

[permissions.project-edit.filesystem.":workspace_roots"]
"**/*.env" = "deny"
```

### Argument placeholders

No placeholder syntax documented for config values (env interpolation in config UNVERIFIED; `${OTLP_TOKEN}` appears inside an OTel headers example — https://learn.chatgpt.com/docs/config-file/config-advanced.md — so *some* interpolation exists; treat generally as UNVERIFIED).

### Size limits

`project_doc_max_bytes` (32 KiB default) affects AGENTS.md, not config. No config size limits documented.

### Mapping

Three-way mismatch: Claude settings are JSON with merged lists + `Tool(specifier)` permissions; OpenCode is JSONC with ordered `action/resource/effect` rules; Codex is TOML with layered files, sandbox modes, Starlark rules, and profiles. No lossless conversion.

---

## 9. Plugins

### Manifest & structure

- Portable plugin: `plugin.json` at the plugin root declaring the **Agent Plugins schema** (`$schema: https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`). Layout: `plugin.json`, optional `skills/`, optional `mcp.json` (bundled MCP servers), optional assets; OpenAI-specific settings under `extensions.com.openai`. A separate `.codex-plugin/plugin.json` is an optional **compatibility fallback** — when `extensions.com.openai` is an object it **replaces** the overlay entirely (not merged). OpenAI "also accepts legacy and Claude-compatible manifests". (https://developers.openai.com/plugins/build/plugins)

Verified manifest fields (portable root): `$schema`, `name`, `version`, `description`, `author` (`name`, `email`, `url`), `homepage`, `repository`, `license`, `keywords`. (https://developers.openai.com/plugins/build/plugins)

`extensions.com.openai` fields: `apps` (path to `.app.json` with registered MCP server mappings), `hooks` (path to lifecycle hooks JSON), `onboardingSkill` (path to a `SKILL.md`), `interface` (`displayName`, `shortDescription`, `longDescription`, `developerName`, `category`, `capabilities[]`, `websiteURL`, `privacyPolicyURL`, `termsOfServiceURL`, `defaultPrompt[]`, `brandColor`, `composerIcon`, `logo`). Extension paths are relative to the plugin root and start with `./`. (https://developers.openai.com/plugins/build/plugins)

### Bundled MCP & hooks

Root `mcp.json`: Agent Plugins MCP schema + named `mcpServers` entries, e.g. `{"docs": {"type": "streamable-http", "url": "...", "extensions": {"com.openai": {"auth": {"type": "none"}}}}}`. Auth types, registered OAuth clients, automatic client registration, fixed bearer tokens, and installed-server policy are documented on the same page. **Lifecycle hooks in plugins are supported only for manually installed Codex desktop plugins**; plugins containing hooks are ineligible for the public plugin directory. (https://developers.openai.com/plugins/build/plugins)

### Marketplaces

- Repo marketplace: `$REPO_ROOT/.agents/plugins/marketplace.json`; personal: `~/.agents/plugins/marketplace.json`. (https://developers.openai.com/plugins/build/plugins)
- Top-level: `name`, `interface.displayName`, `plugins[]`. Each entry: `name`, `source`, `policy.installation` (`AVAILABLE` | `INSTALLED_BY_DEFAULT` | `NOT_AVAILABLE`), `policy.authentication` (e.g. `ON_INSTALL`), `category` — policy fields "always include". (https://developers.openai.com/plugins/build/plugins)
- `source` types: `local` (`path`, relative `./`, inside marketplace root; or a plain string path), `url` (repo root), `git-subdir` (`url`, `path`, `ref`|`sha`), `npm` (`package` required, optional `version` range/dist-tag, optional HTTPS `registry`; downloaded without running lifecycle scripts). Unresolvable entries are skipped, not fatal. (https://developers.openai.com/plugins/build/plugins)
- Cloud-managed and system config can define marketplaces and default-enabled plugins (enterprise). (https://learn.chatgpt.com/docs/config-file/config-basic.md)

### Surfaces

Universal plugin directory shared by ChatGPT (web/desktop/mobile) and Codex (desktop app; CLI has a plugin browser; IDE extension does **not** support plugins). (https://learn.chatgpt.com/docs/plugins.md)

### Minimal example (`plugin.json`)

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "my-plugin",
  "version": "0.1.0",
  "description": "Bundle reusable skills and MCP servers.",
  "license": "MIT"
}
```

### Size limits

None documented for manifests. **Not documented.**

### Mapping

Claude plugins (`.claude-plugin/plugin.json` + marketplaces with github/git-subdir/npm/archive/command sources) and Codex Agent Plugins overlap conceptually (skills + MCP + metadata) but differ in schema host, component directories (Claude: `commands/`, `agents/`, `hooks/`, `bin/`; Codex portable: `skills/` + `mcp.json` only), and hook support. OpenAI explicitly accepts "Claude-compatible manifests" as legacy — field-level compatibility UNVERIFIED.

---

## Conversion notes (what's lossy)

1. **Instructions**: AGENTS.md is portable, but Codex's per-directory `AGENTS.override.md` (replaces, not appends) and `project_doc_fallback_filenames` have no Claude/OpenCode equivalent; the 32 KiB combined cap (`project_doc_max_bytes`) is Codex-specific. Claude `CLAUDE.local.md` and `@imports` don't exist in Codex.
2. **Rules**: Codex Starlark `prefix_rule` files are exec-permission policy, not instructions — converting Claude `.claude/rules` (path-scoped instructions) to Codex has **no target**; converting Codex rules to Claude `permissions.deny Bash(...)` loses argv-prefix precision, `justification`, and match/not_match tests.
3. **Skills**: shared SKILL.md base, but Codex requires `name`+`description` only and moves invocation policy (`allow_implicit_invocation`) + UI metadata into `agents/openai.yaml`; Claude keeps invocation control in frontmatter (`disable-model-invocation`, `user-invocable`) and supports far more extension fields (`context: fork`, `agent`, `hooks`, `model`, …) that Codex drops. Locations differ: Codex `.agents/skills` (repo/user/admin) vs Claude `.claude/skills` vs OpenCode `.opencode/skills` (+ compat dirs). Codex duplicate-name behavior (no merge) vs Claude resolution order (enterprise>personal>project).
4. **Commands**: Codex custom prompts are deprecated and local-only (`~/.codex/prompts`), with unique named `KEY=value` args and `$$` escaping; Claude/OpenCode command artifacts support positional args only. Converting Codex prompts → skills loses the slash-menu invocation and argument hints (skills have no argument placeholders in Codex).
5. **Agents**: Codex TOML agents cannot override permissions/MCP/sandbox (inherit-only) and have no `tools` allowlist — converting Claude agents (with `tools`, `permissionMode`, `mcpServers`, `isolation`) to Codex is lossy by design; Codex `developer_instructions` maps to the Claude agent body / OpenCode agent body.
6. **MCP**: Codex lacks Claude's `sse`/`ws` types and OpenCode's `codemode`/`pool`; Codex-unique: `env_vars` forwarding (local/remote source), per-tool `approval_mode`, `output_token_limit`, `required`/`startup_readiness`, `http_headers_helper` refresh semantics. Tool naming matches Claude (`mcp__server__tool`) but differs from OpenCode (`server_tool`).
7. **Hooks**: Codex and Claude hook JSON are similar but not identical: event sets differ (Codex has PreModelRequest/PostModelRequest/PermissionRequest/Interrupt; Claude has FileChanged/ConfigChange/Worktree*/Elicitation*/Task* etc.), handler types differ (Codex: command + mcp_tool, prompt/agent skipped; Claude: command/http/mcp_tool/prompt/agent), and Codex adds hash-based trust review + `async` + `additionalContextLimit`. Claude's `${CLAUDE_PROJECT_DIR}`-style placeholders have no Codex equivalent.
8. **Permissions**: Codex's sandbox/approval/profile model has no direct Claude/OpenCode counterpart; `requirements.toml` enforcement is enterprise-only. Granular approval policy categories (`request_permissions`, `skill_approval`, …) are Codex-unique.
9. **Plugins**: manifest schema host differs (agent-plugins.org vs `.claude-plugin/`); Codex portable plugins carry only `skills/` + `mcp.json` (no commands/agents/bin); plugin hooks are desktop-manual-install only; marketplace schema (`.agents/plugins/marketplace.json`) differs from Claude's (`.claude-plugin/marketplace.json`) in required policy fields and source types (no `archive`/`command` sources documented for Codex).