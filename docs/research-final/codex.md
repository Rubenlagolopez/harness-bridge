# OpenAI Codex CLI — Authoritative Harness Artifact Reference

> Merged and verified: **2026-12-17**. Sources are OpenAI's official Codex docs (primarily `https://learn.chatgpt.com/docs/...`, fetched as Markdown `.md` twins; plugin packaging at `https://developers.openai.com/plugins/build/plugins` and `/plugins/deploy/submission`). Docs describe Codex CLI behavior in the **0.175–0.177** range (skill-list behavior changed in 0.176.0; profiles behavior changed in 0.134.0) plus newer Beta/Experimental features.
> This file supersedes both `docs/research/codex.md` and `docs/research-qwen/codex.md`; discrepancies resolved in `docs/comparison/codex.md`. Items not confirmed against fetched docs are marked **UNVERIFIED**.

## 1. Overview & documentation URLs

Codex's local customization is TOML-heavy (`config.toml`) with Markdown instructions (`AGENTS.md`) and skills (`SKILL.md`), TOML custom agents, JSON/TOML hooks, JSON plugin manifests/marketplaces, Starlark `.rules`, and deprecated Markdown custom prompts.

| Topic | Official URL |
|---|---|
| Codex docs index | https://learn.chatgpt.com/docs/llms.txt |
| AGENTS.md custom instructions | https://learn.chatgpt.com/docs/agent-configuration/agents-md |
| Config basics / precedence | https://learn.chatgpt.com/docs/config-file/config-basic |
| Advanced config (profiles, project config, hooks, roles, sandbox/approval) | https://learn.chatgpt.com/docs/config-file/config-advanced |
| Configuration reference (all `config.toml` keys) | https://learn.chatgpt.com/docs/config-file/config-reference |
| Sample config | https://learn.chatgpt.com/docs/config-file/config-sample |
| Custom prompts (deprecated) | https://learn.chatgpt.com/docs/custom-prompts |
| Build skills | https://learn.chatgpt.com/docs/build-skills |
| Skills & plugins overview | https://learn.chatgpt.com/docs/skills-and-plugins |
| Subagents / custom agents | https://learn.chatgpt.com/docs/agent-configuration/subagents |
| Command rules (Starlark `.rules`) | https://learn.chatgpt.com/docs/agent-configuration/rules |
| MCP | https://learn.chatgpt.com/docs/extend/mcp |
| Hooks | https://learn.chatgpt.com/docs/hooks |
| Permissions (beta permission profiles) | https://learn.chatgpt.com/docs/permissions |
| Permission modes | https://learn.chatgpt.com/docs/permission-modes |
| Auto-review | https://learn.chatgpt.com/docs/sandboxing/auto-review |
| Memories | https://learn.chatgpt.com/docs/customization/memories |
| Import from another agent | https://learn.chatgpt.com/docs/import |
| Plugins (use/install) | https://learn.chatgpt.com/docs/plugins |
| Package your plugin (developer spec) | https://developers.openai.com/plugins/build/plugins |
| Plugin submission / manifest field reference | https://developers.openai.com/plugins/deploy/submission |
| CLI built-in slash commands | https://learn.chatgpt.com/docs/developer-commands?surface=cli |

---

## 2. Artifact kind 1 — Instructions & memory

### 2.1 Discovery & locations (`AGENTS.md` family)

Codex builds an instruction chain **once per run** (once per TUI launch). Discovery order:

1. **Global scope**: in Codex home directory (default `~/.codex`, overridable with `CODEX_HOME`), Codex reads `AGENTS.override.md` if it exists; otherwise `AGENTS.md`. Only the **first non-empty** file at this level is used.
2. **Project scope**: Codex determines project root (default: directory containing `.git`; customizable with `project_root_markers`). Starting at project root, it walks down to cwd. In **each directory** it checks, in order: `AGENTS.override.md`, `AGENTS.md`, then names in `project_doc_fallback_filenames`. It includes **at most one file per directory**. If no project root found, it checks only cwd.
3. **Merge**: files concatenated root-down, joined by blank lines. Closer-to-cwd files appear later and therefore override earlier guidance **in prompt order** (no structured override mechanism).

| Scope | Path | Notes |
|---|---|---|
| Global default | `~/.codex/AGENTS.md` or `~/.codex/AGENTS.override.md` | `CODEX_HOME` changes root. Global override temporarily replaces global `AGENTS.md`. |
| Project/ancestor | `<dir>/AGENTS.md` or `<dir>/AGENTS.override.md` from project root down to cwd | One file per directory; later directories appear later in prompt. |
| Fallback names | Configured in `project_doc_fallback_filenames` (e.g. `["TEAM_GUIDE.md", ".agents.md"]`) | Checked after `AGENTS.override.md` and `AGENTS.md` in each directory. |
| Subdirectories below cwd | Not discovered in initial chain | Codex stops at cwd; start new run or `cd` deeper. |
| System/admin/team config | Team Config locations; `/etc/codex/config.toml` may exist | Managed config separate from AGENTS.md. |
| Memory (auto) | `$CODEX_HOME/memories_v2/` in fresh home, else `$CODEX_HOME/memories/` | Generated state, opt-in; not hand-authored instructions. |

Source: https://learn.chatgpt.com/docs/agent-configuration/agents-md , https://learn.chatgpt.com/docs/config-file/config-advanced#project-root-detection

### 2.2 Format, ordering, limits

- **Plain Markdown**, no required frontmatter/schema. Empty files skipped. No `@import`, no HTML-comment stripping, no `AGENTS.md` frontmatter fields.
- **Argument placeholders**: none.
- **Size limit**: `project_doc_max_bytes` default **32 KiB (32,768 bytes)**. The AGENTS.md guide says Codex "stops adding files once the **combined size** reaches the limit"; config-advanced wording says "how much to read from **each** `AGENTS.md` file" and config-reference says "Maximum bytes read from `AGENTS.md` when building project instructions" — **use combined-size behavior per primary guide**; exact boundary semantics flagged by doc inconsistency (partly **UNVERIFIED**).
- Config knobs:
  - `project_doc_fallback_filenames = ["TEAM_GUIDE.md", ".agents.md"]` (`array<string>`)
  - `project_doc_max_bytes = 65536` (`number`)
  - `project_root_markers = [".git", ".hg", ".sl"]` (`array<string>`; default `.git`; `[]` treats cwd as project root)
- Config-level instruction injection keys:
  - `developer_instructions` (string): additional developer instructions injected into session.
  - `model_instructions_file` (string path): replacement for built-in instructions instead of `AGENTS.md`; paths in project `.codex/config.toml` resolve relative to that `.codex/` folder. Exact precedence vs AGENTS.md not fully specified (**UNVERIFIED**).
  - `instructions` (string): "Reserved for future use; prefer `model_instructions_file` or `AGENTS.md`."
- Message-framing detail from one report — chunks injected as user-role messages headed `# AGENTS.md instructions for <dir>` — **UNVERIFIED** (not found in fetched AGENTS.md page).
- Source: https://learn.chatgpt.com/docs/agent-configuration/agents-md , https://learn.chatgpt.com/docs/config-file/config-advanced , https://learn.chatgpt.com/docs/config-file/config-reference

### 2.3 Examples (from docs)

`~/.codex/AGENTS.md`:

```markdown
# ~/.codex/AGENTS.md

## Working agreements

- Always run `npm test` after modifying JavaScript files.
- Prefer `pnpm` when installing dependencies.
- Ask for confirmation before adding new production dependencies.
```

Repository root `AGENTS.md`:

```markdown
# AGENTS.md

## Repository expectations

- Run `npm run lint` before opening a pull request.
- Document public utilities in `docs/` when you change behavior.
```

Nested `services/payments/AGENTS.override.md`:

```markdown
# services/payments/AGENTS.override.md

## Payments service rules

- Use `make test-payments` instead of `npm test`.
- Never rotate API keys without notifying the security channel.
```

### 2.4 Codex code review rules convention

For Codex code review on GitHub, add a `## Code Review Rules` section to the `AGENTS.md` closest to the code it governs (headings/bullets, e.g. `### Experiment cohorts` + "Do not ... Safe path: ..."). Repo-wide checks in root, service-specific in nested AGENTS.md. Source: https://learn.chatgpt.com/docs/agent-configuration/agents-md#add-code-review-rules

### 2.5 Local Memories (auto-memory)

- **Off by default.** Enable with `[features] memories = true` (CLI/TUI), or desktop **Settings > Personalization > Enable Codex memories**. Interactive toggle per chat `/memories` (does not change global settings).
- Storage: under `$CODEX_HOME`. With memories enabled on fresh home, CLI uses `$CODEX_HOME/memories_v2/`; if `$CODEX_HOME/memories/` exists, CLI keeps that store by default. `memories.version` = `"v1" | "v2"` selects explicitly; `memories.dual_write` boolean (setting `false` keeps fresh profile on v1); desktop may read `memories/` and write both during migration.
- Memory config keys: `features.memories` boolean; `memories.version`; `memories.dual_write`; `memories.generate_memories`; `memories.use_memories`; `memories.disable_on_external_context` (older alias `memories.no_memories_if_mcp_or_web_search`); `memories.min_rate_limit_remaining_percent`; `memories.extract_model`; `memories.consolidation_model`; `memories.max_raw_memories_for_consolidation`, `memories.max_unused_days`, `memories.max_rollout_age_days`, `memories.max_rollouts_per_startup`, `memories.min_rollout_idle_hours`, `memories.consolidation_service_tier`.
- Memories generated in background after idle chats, skip active/short-lived sessions, redact secrets, can skip generation below rate-limit threshold. Keep required team guidance in `AGENTS.md`/checked-in docs.
- Source: https://learn.chatgpt.com/docs/customization/memories , https://learn.chatgpt.com/docs/config-file/config-reference

### 2.6 Not supported / caveats

- No `@import` expansion, no `CLAUDE.local.md`-style private overlay, no `paths`/glob rules in AGENTS.md.
- Only one file per directory (`AGENTS.override.md` wins over `AGENTS.md`; not both). Global override replaces only the global AGENTS.md; project files still append after it.
- Nested AGENTS.md below cwd aren't part of startup chain; restart or run from subdirectory.
- AGENTS.md content is not enforced; use sandbox/approval/rules/hooks.
- No `CLAUDE.md` support documented.

---

## 3. Artifact kind 2 — Scoped/conditional rules & `.rules`

### 3.1 Instruction-style scoped rules

**Not supported as a dedicated glob/path-frontmatter rule file format.** No `.codex/rules/*.md` instruction rule with `paths`/`globs`/`alwaysApply`. Closest mechanisms:

1. **Directory scoping via `AGENTS.md`/`AGENTS.override.md`** — directory-level, not per-glob.
2. **Code Review Rules** section in closest AGENTS.md.
3. **Custom agent instructions** (`developer_instructions` scoped to agent thread, not file paths).
4. **Command execution rules (`.rules`)** — Starlark execpolicy, a permission artifact, not instructions.

### 3.2 `.rules` files (execpolicy; experimental)

- **Status**: experimental and may change.
- **Locations**: `.rules` files under a `rules/` folder next to an active config layer. Examples: `~/.codex/rules/default.rules` (user); project `<repo>/.codex/rules/` loaded only when project `.codex/` layer trusted; Team Config locations; system layer. Codex scans `rules/` under every active config layer at startup. TUI allow-list additions written to `~/.codex/rules/default.rules`; Smart approvals may propose `prefix_rule`.
- **Format**: Starlark (Python-like safe config) calling `prefix_rule(...)`.
- Fields:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `pattern` | non-empty list; each element literal string or list of literal strings (union alternatives at argument position) | Yes | Command-prefix match against argument vector (execvp-style). |
| `decision` | `"allow"`, `"prompt"`, `"forbidden"` | No (default `"allow"`) | Action when Codex requests matching command. Multiple matches: **most restrictive wins**: `forbidden > prompt > allow`. |
| `justification` | non-empty string | No | Human-readable reason; may surface in approval/rejection; for `forbidden` include safer alternative when appropriate. |
| `match` | list of strings | No (default `[]`) | Inline examples Codex validates at rule-load time. |
| `not_match` | list of strings | No (default `[]`) | Inline negative examples validated at load. |

- Shell wrapping: `bash -lc`/`bash -c` and `zsh`/`sh` equivalents specially handled. If script is a linear chain of plain words joined only by `&&`, `||`, `;`, `|` (no variable expansion, `VAR=...`, `$FOO`, `*`, etc.), Codex parses/splits it with tree-sitter into individual commands and evaluates each rule (most restrictive result wins). With advanced shell features (redirection, substitutions, env assignments, wildcards, control flow), Codex does not split and matches whole invocation as `["bash","-lc","<script>"]`.
- Testing: `codex execpolicy check --pretty --rules ~/.codex/rules/default.rules -- gh pr view 7888 --json title,body,comments`; multiple `--rules` flags combine; output JSON with strictest decision + matching rules/justifications.
- Admins can enforce restrictive `prefix_rule` entries from `requirements.toml`.
- Example (from docs):

```python
prefix_rule(
    pattern = ["gh", "pr", "view"],
    decision = "prompt",
    justification = "Viewing PRs is allowed with approval",
    match = [
        "gh pr view 7888",
        "gh pr view --repo openai/codex",
        "gh pr view 7888 --json title,body,comments",
    ],
    not_match = [
        "gh pr --repo openai/codex view 7888",
    ],
)
```

- Source: https://learn.chatgpt.com/docs/agent-configuration/rules

### 3.3 Not supported / lossy

- No glob-scoped instruction rule files (`paths:` frontmatter) — cannot represent Claude `.claude/rules` natively.
- No `alwaysApply`/agent-requested/manual rule metadata model; AGENTS.md always loaded (subject to byte limit), skills model/request-triggered.
- `.rules` is not an instruction format.

---

## 4. Artifact kind 3 — Skills (`SKILL.md`)

### 4.1 Locations

| Scope | Location | Notes |
|---|---|---|
| REPO | `$CWD/.agents/skills` | Where Codex launches. |
| REPO | `$CWD/../.agents/skills` … `$REPO_ROOT/.agents/skills` | Codex scans `.agents/skills` in **every directory** from cwd up to repo root. |
| USER | `$HOME/.agents/skills` | Personal skills across repos. `~/.codex/skills` is **not** documented (UNVERIFIED whether legacy loads). |
| ADMIN | `/etc/codex/skills` | Machine/container-wide. |
| SYSTEM | Bundled with Codex by OpenAI | e.g. `skill-creator`, `skill-installer`; enabled by default; disable per-project via `[skills.bundled] enabled = false` in trusted `.codex/config.toml`. |
| Plugins | Bundled in plugin `skills/` | Standalone skills supported in ChatGPT desktop, Codex CLI, IDE extension; plugin skills also on ChatGPT web/mobile; IDE extension does not support plugins. |

Codex follows symlinked skill folders. Same-`name` skills are **not merged** — both can appear in selectors. Source: https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills

### 4.2 Format & schema

A skill is a directory with `SKILL.md` (required) plus optional `scripts/`, `references/`, `assets/`, and `agents/openai.yaml`:

```text
my-skill/
├── SKILL.md
├── scripts/
├── references/
├── assets/
└── agents/
    └── openai.yaml
```

- Built on Agent Skills standard (`agentskills.io`).
- **`SKILL.md` frontmatter** (YAML) requires `name` and `description`:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string | Yes | Skill name used for matching/selectors. |
| `description` | string | Yes | Concise when-to-use/when-to-skip text. Starting in Codex CLI **0.176.0**, descriptions are **omitted from model's initial skill list by default**; list includes only names and locations unless `[features] omit_skill_descriptions = false`. CLI skill picker shows this text when skill has no short description. |

- No other `SKILL.md` fields documented; unknown fields not covered (**UNVERIFIED** for exact validator behavior).
- **`agents/openai.yaml`** (optional; UI metadata, invocation policy, tool dependencies):

```yaml
interface:
  display_name: "Optional user-facing name"
  short_description: "Optional user-facing description"
  icon_small: "./assets/small-logo.svg"
  icon_large: "./assets/large-logo.png"
  brand_color: "#3B82F6"
  default_prompt: "Optional surrounding prompt to use the skill with"

policy:
  allow_implicit_invocation: false

dependencies:
  tools:
    - type: "mcp"
      value: "openaiDeveloperDocs"
      description: "OpenAI Docs MCP server"
      transport: "streamable_http"
      url: "https://developers.openai.com/mcp"
```

  - `policy.allow_implicit_invocation` (boolean, default `true`): `false` disables implicit model invocation from user prompt; explicit `$skill` invocation still works.
  - `interface`: `display_name`, `short_description`, `icon_small`, `icon_large`, `brand_color`, `default_prompt`.
  - `dependencies.tools[]`: `type` (`"mcp"`), `value`, `description`, `transport` (`"streamable_http"`), `url`.
  - Source: https://learn.chatgpt.com/docs/build-skills#optional-metadata

### 4.3 Example (from docs)

```markdown
---
name: commit
description: Stage and commit changes in semantic groups. Use when the user wants to commit, organize commits, or clean up a branch before pushing.
---

1. Do not run `git add .`. Stage files in logical groups by purpose.
2. Group into separate commits: feat → test → docs → refactor → chore.
3. Write concise commit messages that match the change scope.
4. Keep each commit focused and reviewable.
```

### 4.4 Invocation, context budget, enable/disable

- Explicit invocation: Codex CLI/IDE `$` mention (e.g. `$skill-creator`) or `/skills`; ChatGPT uses `@`. Implicit invocation by default when model selects skill. `$skill-installer` installs curated skills.
- Progressive disclosure: initial list has names/locations (descriptions only if feature flag changed); full `SKILL.md` loaded when selected; references/scripts read/run as needed.
- Initial-list context budget: default **2% of model context window**; if context window unknown, **8,000 characters**; `skills.max_context_tokens` positive integer capped at **10,000 tokens**. Over budget: descriptions shortened first, then skills omitted with warning. Budget does not apply to `SKILL.md` after selection.
- Config controls:
  - `[skills]` `bundled.enabled` boolean default true; `include_instructions` boolean default true; `max_context_tokens` integer; `config` array of `{path?: absolute SKILL.md path, name?: exact skill name, enabled: boolean}` (exactly one selector per entry; last matching wins).
  - `[[skills.config]] path = "/path/to/skill/SKILL.md"` `enabled = false`, or `name = "..."` `enabled = false`.
  - `[features] omit_skill_descriptions = false` (documented in build-skills; config-reference key list does not show it — minor **UNVERIFIED**).
- Codex detects skill changes automatically; restart if update doesn't appear.
- Source: https://learn.chatgpt.com/docs/build-skills , https://learn.chatgpt.com/docs/config-file/config-reference

### 4.5 Placeholders / limits / not supported

- **Not supported / not documented**: `$ARGUMENTS`, `$1`, `{{args}}`, named placeholders, `` !`cmd` `` shell injection, `@path` import, `allowed-tools`/`model` frontmatter. Arguments conveyed by user prompt/agent tool use.
- No documented `SKILL.md` body size cap (**UNVERIFIED**).
- No `.claude/skills` or `.opencode/skills` auto-discovery; Codex scans `.agents/skills`, `$HOME/.agents/skills`, `/etc/codex/skills`, plugin `skills/`.
- No argument substitution/templating; no invocation control beyond `agents/openai.yaml` and config enable/disable; no automatic namespacing on collision.

---

## 5. Artifact kind 4 — Custom prompts (deprecated), TUI presets, workflows

### 5.1 Custom prompts — **deprecated**

- Status: **deprecated**; use skills for reusable instructions (explicit or implicit). Custom prompts require explicit invocation and live only in local Codex home, not repo-shareable.
- Locations: `$CODEX_HOME/prompts/` (default `~/.codex/prompts/`). Only top-level `.md` files; subdirectories ignored; non-Markdown ignored.
- Format: Markdown + YAML frontmatter:
  - `description` (string, optional): shown under command name in popup.
  - `argument-hint` (string, optional): e.g. `[FILES=<paths>] [PR_TITLE="<title>"]` or `KEY=<value>`.
- Placeholders:
  - `$1`–`$9`: positional args from space-separated arguments after command.
  - `$ARGUMENTS`: all arguments.
  - Named placeholders: uppercase names like `$FILE`, `$TICKET_ID` supplied as `KEY=value`; values with spaces quoted: `FOCUS="loading state"`.
  - `$$`: literal single `$`.
- Invocation: `/prompts:<name>` in CLI/IDE slash menu (e.g. `/prompts:draftpr FILES="src/pages/index.astro src/lib/api.ts" PR_TITLE="Add hero animation"`); expanded prompt sent as message. Metadata/placeholders resolved at next session start; restart Codex / open new chat after editing.
- Example (from docs):

```markdown
---
description: Prep a branch, commit, and open a draft PR
argument-hint: [FILES=<paths>] [PR_TITLE="<title>"]
---

Create a branch named `dev/<feature_name>` for this work.
If files are specified, stage them first: $FILES.
Commit the staged changes with a clear message.
Open a draft PR on the same branch. Use $PR_TITLE when supplied; otherwise write a concise summary yourself.
```

- No shell command injection, `@path` import, or size limit documented (**UNVERIFIED**). Source: https://learn.chatgpt.com/docs/custom-prompts

### 5.2 TUI presets (`/presets`)

- `/presets` saves a prompt or slash command in one of **ten numbered slots (`0`–`9`)**, stored in `config.toml`:
  - `tui.presets.<digit>.input` (string): prompt/slash command text, **up to 8,000 UTF-8 bytes** of nonempty text; **shell commands beginning with `!` are unsupported**.
  - `tui.presets.<digit>.label` (string, optional): name in picker/shortcut hints.
- Global config only (`~/.codex/config.toml`), not repo-shared. No placeholder/frontmatter schema.
- Source: https://learn.chatgpt.com/docs/config-file/config-reference (`tui.presets.*`) , https://learn.chatgpt.com/docs/developer-commands?surface=cli

```toml
[tui.presets.0]
label = "Review branch"
input = "Review this branch for correctness and missing tests."
```

### 5.3 Workflows

- **Not supported as a distinct artifact kind.** No `.codex/workflows/`, no workflow JS runtime, no workflow manifest. Parallel/multi-step work via AGENTS.md/skill instructions requesting delegation, prompts asking for parallel subagents, built-in commands (`/plan`, `/goal`, `/review`, `/subagents`), `features.multi_agent` + `[agents]` config, or external orchestrators via `codex exec`/SDK/App Server.
- Built-in slash commands (not user-authored artifacts): `/init`, `/permissions`, `/mcp`, `/skills`, `/hooks`, `/plugins`, `/subagents`, `/agents`, `/memories`, `/import`, `/model`, `/plan`, `/goal`, `/review`, `/diff`, `/compact`, `/status`, `/debug-config`, `/presets`, etc.
- Source: https://learn.chatgpt.com/docs/developer-commands?surface=cli , https://learn.chatgpt.com/docs/agent-configuration/subagents

### 5.4 Not supported

- No project-scoped custom prompt directory (global `$CODEX_HOME/prompts` only, deprecated).
- No Claude-style `$ARGUMENTS[N]`/declared named argument frontmatter, shell-injection blocks in prompts/skills, `.claude/workflows/*.js`.
- No arbitrary custom slash command registry beyond deprecated custom prompts and TUI presets.

---

## 6. Artifact kind 5 — Subagents/custom agents

### 6.1 Built-in agents & locations

- Built-in agents: `default` (general-purpose fallback), `worker` (implementation/fixes), `explorer` (read-heavy codebase exploration). Subagent workflows enabled by default (`features.multi_agent` true; `[agents] enabled` true). `/subagents` inspects/switches active agent threads; `/agents` opens agent command center.
- Custom agents: standalone **TOML files**:
  - Personal: `~/.codex/agents/<name>.toml`
  - Project: `.codex/agents/<name>.toml` (trusted project `.codex/` only; untrusted projects skip project-local layers)
- Alternative role declaration in config: `[agents.<name>]` table with `description` (string) and `config_file` (string path to TOML config layer; relative paths resolve from config file declaring role). Scalar `[agents]` setting names are reserved and cannot be custom role names.
- Source: https://learn.chatgpt.com/docs/agent-configuration/subagents , https://learn.chatgpt.com/docs/config-file/config-reference

### 6.2 Standalone custom agent file schema (TOML)

Required: `name`, `description`, `developer_instructions`. `name` is source of truth for identity; filename need not match. A custom `name` matching a built-in (e.g. `explorer`) **takes precedence**.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string | Yes | Agent name Codex uses when spawning/referring. |
| `description` | string | Yes | Human-facing guidance for when Codex should use this agent. |
| `developer_instructions` | string (TOML multiline string) | Yes | Core instructions defining agent behavior. |
| `model` | string | No | Model override; takes precedence over resolved model (explicit spawn > `[agents]` default > parent). |
| `model_reasoning_effort` | string (model-supported levels, e.g. `low`, `medium`, `high`, `xhigh`, `max`, `ultra`) | No | Reasoning effort override. If custom agent sets `model` but not effort, previously resolved effort preserved; set explicitly if model doesn't support it. |
| `model_reasoning_summary` | `auto \| concise \| detailed \| none` | No | Reasoning summary detail. |
| `model_verbosity` | `low \| medium \| high` | No | Response verbosity (GPT-5 Responses API override). |
| `features.shell_tool`, `features.apps`, `features.plugins`, `features.memories`, `features.request_permissions_tool` | boolean | No | Set to `false` to reduce custom agent capabilities. Managed requirements still apply. |
| `skills.config` | array of `{path?, name?, enabled}` | No | Inherit parent skills but disable individual skills. |
| `skills.bundled.enabled` | boolean | No | Disable bundled skills for this agent. |
| `skills.include_instructions` | boolean | No | Set `false` to omit automatic skills instructions block. |

Not allowed to override in custom agent file: `sandbox_mode`, `approval_policy`, `model_provider`, `mcp_servers`, service tier — subagents inherit parent turn's sandbox/approval settings and parent's provider/MCP servers. A custom agent file **cannot create a separate read-only sandbox**; tool allowlists by name are **not** a field. Source: https://learn.chatgpt.com/docs/agent-configuration/subagents#custom-agent-file-schema

### 6.3 Global `[agents]` config & role declarations

| Field | Type | Default | Purpose |
|---|---|---|---|
| `agents.enabled` | boolean | `true` | Enable/disable multi-agent tools. |
| `agents.max_concurrent_threads_per_session` | number | unset (Codex chooses) | Max concurrent spawned-agent threads, excluding primary. Legacy alias `agents.max_threads`. |
| `agents.default_subagent_model` | string | unset | Default model for spawned agents; explicit spawn overrides. |
| `agents.default_subagent_reasoning_effort` | string | unset | Default reasoning effort; explicit spawn overrides. |
| `agents.interrupt_message` | boolean | `true` | Record model-visible message when an agent turn is interrupted. |
| `agents.<name>.description` | string | — | Role guidance shown to Codex when choosing/spawning agent type. |
| `agents.<name>.config_file` | string path | — | TOML config layer for role; relative to config file declaring role. |

### 6.4 Example (`.codex/agents/reviewer.toml`)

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

Global config snippet:

```toml
[agents]
max_concurrent_threads_per_session = 8
```

### 6.5 Model resolution, inheritance, limits

- Model/effort resolution: explicit spawn value > relevant `[agents]` default > parent's value. If explicit spawn or `[agents]` default selects a model without effort, Codex uses that model's default effort. Custom agent file's `model`/`model_reasoning_effort` take precedence when set.
- Custom agent inherits parent's permissions, provider, MCP servers, **skills** (disable subset via `skills.config`), sandbox/approval settings (including mid-session `/permissions`, `--yolo` changes); cannot override these in file.
- Spawned subagent runs as agent thread; parent collects results into final response; concurrency cap and context/token costs apply.
- Source: https://learn.chatgpt.com/docs/agent-configuration/subagents

### 6.6 Not supported

- No Markdown/YAML custom agent files.
- No per-agent tool allowlist/denylist, no `permissionMode`, no custom hooks/MCP server tables, no agent memory config, no worktree isolation field, no background flag, no initial-prompt auto-submit, no explicit invocation handle like `@agent-name`.
- No custom agent "primary" mode; subagents spawn from main thread; built-ins `default`/`worker`/`explorer`.

---

## 7. Artifact kind 6 — MCP servers

### 7.1 Locations

- Stored in `config.toml` under `[mcp_servers.<server-name>]`; user `~/.codex/config.toml` or project `.codex/config.toml` (trusted only; `mcp_servers` allowed in project config). ChatGPT desktop, Codex CLI, IDE extension share MCP config for same Codex host.
- Plugin-bundled servers: portable root `mcp.json` or compatibility `.mcp.json`; user policy under `[plugins."<plugin>@<marketplace>".mcp_servers.<server>]`.
- Source: https://learn.chatgpt.com/docs/extend/mcp , https://learn.chatgpt.com/docs/config-file/config-advanced

### 7.2 Schema (config reference + MCP guide)

STDIO fields:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `command` | string | Yes for stdio | Launcher command. |
| `args` | `string[]` | No | Arguments. |
| `env` | `map<string,string>` | No | Environment variables forwarded to server. |
| `env_vars` | array<string \| {name: string, source: "local"\|"remote"}> | No | Additional env vars to whitelist/forward; string entries default `source="local"`; `remote` only with executor-backed remote stdio. |
| `cwd` | string | No | Working directory. |
| `environment_id` | string | No | Execution environment ID; default `local`; configured executor runs stdio or connects HTTP there. |

Streamable HTTP fields:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `url` | string | Yes for HTTP | Endpoint. |
| `auth` | `"oauth"` (default) or `"chatgpt"` | No | Auth fallback after configured bearer tokens/authorization headers. |
| `oauth.client_id` | string | No | Pre-registered OAuth client ID. |
| `oauth.client_secret` | string | No | Client secret for token exchange; requires nonempty `client_id`; stored in config. |
| `oauth.callback_url` | string | No | Server-specific OAuth callback URL. |
| `oauth.callback_port` | integer | No | Fixed OAuth callback listener port for server; overrides `mcp_oauth_callback_port`. |
| `bearer_token_env_var` | string | No | Env var sourcing bearer token for `Authorization` header. |
| `http_headers` | `map<string,string>` | No | Static headers on each request. |
| `http_headers_helper` | string (command) | No | Local command printing JSON object of header names/string values; local HTTP connections only; refreshed once on same-origin 401/403 if helper returns changed values; explicit bearer/OAuth takes precedence over helper `Authorization`. |
| `env_http_headers` | `map<string,string>` | No | Header name → env var name. |
| `scopes` | `string[]` | No | OAuth scopes to request at login (server level, not under `oauth`). |
| `oauth_resource` | string | No | Optional RFC 8707 OAuth `resource` parameter at login (server level). |

Common fields (both transports):

| Field | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | boolean | true (implied) | `false` disables server without removing config. |
| `required` | boolean | false | Require enabled server ready at startup. |
| `startup_readiness` | `"connection"` (default) or `"catalog"` | `connection` | Live connection establishes readiness (`catalog` accepts valid cached tool catalog; calls still require live connection). |
| `startup_timeout_sec` | number | 10 s | Startup timeout. |
| `startup_timeout_ms` | number | — | Alias for `startup_timeout_sec` in ms. |
| `tool_timeout_sec` | number | 60 s | Per-tool timeout. |
| `enabled_tools` | `string[]` | — | Allow list of exposed tool names. |
| `disabled_tools` | `string[]` | — | Deny list applied after `enabled_tools`. |
| `supports_parallel_tool_calls` | boolean | `false` | Mark every tool on server safe to run in parallel. |
| `tool_input_schema_max_bytes` | positive integer | **5,000 bytes** | Compact MCP tool input schema over this UTF-8 byte size. |
| `omit_tools_from` | array of `"direct"`\|`"deferred"`\|`"code_mode"` | — | Omit server tools from selected model-facing surfaces (empty list clears inheritance). |
| `default_tools_approval_mode` | `"auto"`\|`"prompt"`\|`"writes"`\|`"approve"` | — | Default approval behavior for server tools. |
| `tools.<tool>.approval_mode` | same enum | — | Per-tool approval override. |
| `tools.<tool>.output_token_limit` | positive integer | — | Token budget for one tool's output before standard 20% serialization allowance. |

Global MCP keys: `mcp_optional_startup_grace_ms` (integer ms, default `1000`; `0` waits each server's `startup_timeout_sec`), `mcp_oauth_callback_port`, `mcp_oauth_callback_url`; feature `features.mcp_lazy_stdio_startup`. Source: https://learn.chatgpt.com/docs/config-file/config-reference , https://learn.chatgpt.com/docs/extend/mcp

### 7.3 Examples (from docs)

```toml
[mcp_servers.chrome_devtools]
url = "http://localhost:3000/mcp"
enabled_tools = ["open", "screenshot"]
disabled_tools = ["screenshot"] # applied after enabled_tools
default_tools_approval_mode = "prompt"
startup_timeout_sec = 20
tool_timeout_sec = 45
enabled = true

[mcp_servers.chrome_devtools.tools.open]
approval_mode = "approve"
output_token_limit = 30000
```

```toml
[mcp_servers.example]
url = "https://mcp.example.com"

[mcp_servers.example.oauth]
client_id = "my-client"
callback_url = "http://127.0.0.1/callback"
```

```toml
[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]
env_vars = ["LOCAL_TOKEN"]

[mcp_servers.context7.env]
MY_ENV_VAR = "MY_ENV_VALUE"
```

### 7.4 CLI, naming, features, precedence

- CLI: `codex mcp add <name> --env VAR=VALUE -- <stdio command...>`; `codex mcp add example --url https://... [--oauth-client-id ... --oauth-client-secret ...]`; `codex mcp list`; `codex mcp login <name> [--no-browser] [--oauth-client-registration auto|dcr|cimd]`; `codex mcp --help`; TUI `/mcp [verbose]`.
- Supported features: stdio (env vars), Streamable HTTP (bearer token, OAuth incl CIMD/DCR, ChatGPT session auth), server `instructions` used as server-wide guidance. No SSE/WebSocket transport documented.
- Tool naming in hooks: `mcp__<server>__<tool>` (e.g. `mcp__filesystem__read_file`, regex `mcp__filesystem__.*`); calls from Code Mode also hook-match.
- Plugin-provided MCP servers: launched from plugin; user config cannot set transport command but can set `enabled`, `default_tools_approval_mode`, `enabled_tools`, `disabled_tools`, per-tool `approval_mode` under `[plugins."sample@test".mcp_servers.sample]`. Plugin HTTP OAuth manifest uses camelCase `clientId`, `callbackUrl`, `callbackPort` in `.mcp.json` (portable `mcp.json` uses `extensions.com.openai.auth`, see §10).
- Precedence: config layers as §9; project `.codex/config.toml` can define `mcp_servers`; duplicate server names resolved by config layer precedence (closest project overrides).
- Source: https://learn.chatgpt.com/docs/extend/mcp , https://learn.chatgpt.com/docs/config-file/config-basic

### 7.5 Not supported / caveats

- Streamable HTTP and stdio only; SSE/WebSocket not documented.
- No generic `${VAR}` substitution documented inside `config.toml` URLs/fields (except helper output/shell commands; OTel headers example shows `${OTLP_TOKEN}`, so some interpolation exists — generally **UNVERIFIED**). Use `bearer_token_env_var`/`env_http_headers`/`env_vars`.
- No config-level `alwaysLoad`, MCP skills catalog, or MCP prompts-as-commands documented.
- OAuth client secret stored in `config.toml`; treat file sensitive/out of VCS.

---

## 8. Artifact kind 7 — Hooks

### 8.1 Status & locations

Hooks enabled by default; `[features] hooks = true` (default true; deprecated alias `codex_hooks` still works). Disable with `[features] hooks = false`; admins can force off in `requirements.toml`.

| Scope | `hooks.json` location |
|---|---|
| System (macOS/Linux) | `/etc/codex/hooks.json` |
| System (Windows) | `%ProgramData%\OpenAI\Codex\hooks.json` |
| User | `$CODEX_HOME/hooks.json` (default `~/.codex/hooks.json`) |
| Trusted project | `.codex/hooks.json` (walked root → cwd; trusted layers only; linked git worktree can read main checkout's corresponding dir) |
| Inline | `[hooks]` tables in `config.toml` at any active layer (system, user, project) |
| Plugins | `hooks/hooks.json` by default or manifest `extensions.com.openai.hooks` / legacy `.codex-plugin/plugin.json` `hooks` field |
| Managed | `[hooks]` in `requirements.toml`; `allow_managed_hooks_only = true` can ignore user/project/session/plugin hooks while keeping admin managed hooks |

- Matching hooks from multiple files all run; multiple matching command hooks for same event launch concurrently. If a layer has both `hooks.json` and inline `[hooks]`, Codex loads both and warns at startup; prefer one per layer. Same command in two files can run twice.
- **Trust review**: non-managed hooks must be reviewed and trusted before running; trust recorded against hook definition hash, so new/changed hooks are skipped until trusted. `/hooks` inspects sources, reviews/trusts, disables individual non-managed hooks. `--dangerously-bypass-hook-trust` skips persisted trust for one invocation. Managed hooks (system, MDM, cloud, `requirements.toml`) trusted by policy and can't be disabled from user hook browser.
- Source: https://learn.chatgpt.com/docs/hooks

### 8.2 Config shape & handler fields

Three levels: event → matcher group `{ matcher?, hooks: [handler] }` → handler. JSON file has optional top-level `description` string. Inline TOML: `[[hooks.<Event>]] matcher = "..."` and `[[hooks.<Event>.hooks]] type = "command" ...`.

Common handler fields:

- `type`: `"command"` or `"mcp_tool"` supported. `prompt` and `agent` handlers are **parsed but skipped** (not executed).
- `timeout`: seconds. Default **600 s** for most hooks; `SessionEnd` and `Interrupt` default **1 s**, max **3 s**.
- `statusMessage`: optional spinner text.
- `additionalContextLimit`: approximate per-handler token threshold for saving oversized `additionalContext` to disk and showing preview; default **2500**; `0` passes full context directly.
- `async`: boolean, default `false`; runs command hook in background without delaying triggering op; `SessionEnd` always synchronous; background hooks can't block/approve/rewrite; up to **8** background hooks concurrently per session; `Interrupt` hooks use 1 s default / 3 s max even in background.
- `commandWindows` (TOML `command_windows` or `commandWindows`): Windows-only command override.

Command handler fields: `command` (required; shell command run with session `cwd`; prefer `$(git rev-parse --show-toplevel)/.codex/...` for repo-local hooks). MCP tool hook fields: `server` (configured server name), `tool`, `input` (JSON object templates; `${field.nested}` reads dotted field from hook event; whole-value placeholder keeps JSON type; objects/arrays expanded recursively; default `{}`), `timeout`, `statusMessage`. Runs synchronously; no tool approval/other hooks; existing MCP connection; shorter of hook/server timeout; `SessionEnd` doesn't support MCP tool hooks; `SessionStart` may run before server ready; tool error/missing server/tool non-blocking unless tool returns blocking decision.

### 8.3 Events (14) and matchers

`SessionStart`, `SessionEnd`, `SubagentStart`, `SubagentStop`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreModelRequest`, `PostModelRequest`, `PreCompact`, `PostCompact`, `UserPromptSubmit`, `Stop`, `Interrupt`.

- `matcher` is a **regex string**. `"*"`, `""`, or omitted matches every occurrence.
- Matcher support:

| Event | Matcher filters |
|---|---|
| `PreToolUse`, `PermissionRequest`, `PostToolUse` | tool name; supports `Bash`, `apply_patch` (also matches `Edit`/`Write`), MCP names (`mcp__filesystem__read_file`), other local function tools (`update_plan`, `spawn_agent` also matches `Agent`); examples `^Bash$`, `Edit\|Write`, `mcp__filesystem__.*` |
| `SessionStart` | `startup`, `resume`, `clear`, `compact`, `fork` |
| `SessionEnd` | end reason; currently only `other` |
| `SubagentStart`, `SubagentStop` | subagent type |
| `PreCompact`, `PostCompact` | `manual` or `auto` |
| `PreModelRequest`, `PostModelRequest`, `UserPromptSubmit`, `Stop`, `Interrupt` | **not supported** (ignored; events run regardless) |

- Tool coverage: shell commands (`Bash`), unified exec `exec_command` (matches as `Bash`; later `write_stdin` poll can deliver original PostToolUse), `apply_patch` (match `apply_patch`/`Edit`/`Write`; input reports `tool_name:"apply_patch"`), MCP tools called by model (incl. Code Mode), other local function tools. **Not covered**: direct MCP Apps calls, hosted tools like `WebSearch`, some specialized paths opting out. Docs call tool hooks a guardrail, not complete enforcement boundary.
- Source: https://learn.chatgpt.com/docs/hooks#matcher-patterns

### 8.4 Input/output contract

- Command hooks receive one JSON object on stdin. Common inputs: `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `model` (Codex-specific active model slug), `turn_id` (turn-scoped events). `SessionStart`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `UserPromptSubmit`, `SubagentStart`, `SubagentStop`, `Stop`, `Interrupt` include `permission_mode`: `default`, `acceptEdits`, `plan`, `dontAsk`, `bypassPermissions`.
- Event-specific input includes e.g. Pre/PostToolUse/PermissionRequest: `tool_name`, `tool_input`, `tool_use_id` (Pre/Post), `tool_response` (Post); `tool_input.command` for Bash/apply_patch.
- Exit 0 + no output = success, continue. Exit 2 + stderr blocks/feeds back on blocking events. JSON on stdout controls results.
- Common output: `continue`, `stopReason`, `systemMessage`, `suppressOutput` (parsed not implemented). `SessionStart`, `PreCompact`, `PostCompact`, `UserPromptSubmit`, `SubagentStop`, `Stop` support shared fields; `SubagentStart` accepts same shape for `systemMessage`/context (`continue:false` doesn't stop subagent); PreToolUse/PermissionRequest support `systemMessage` only; PostToolUse supports `systemMessage`, `continue:false`, `stopReason`.
- Decision shapes:
  - `PreToolUse`: `hookSpecificOutput: {hookEventName:"PreToolUse", permissionDecision:"deny"|"allow", permissionDecisionReason?, additionalContext?, updatedInput?}`; legacy `{decision:"block", reason}` accepted; exit 2 + stderr blocks. `"allow"` + `updatedInput` rewrites input (String `command` for Bash/apply_patch; replacement arguments object for MCP/other local tools). `permissionDecision:"ask"`, legacy `decision:"approve"`, `continue:false`, `stopReason`, `suppressOutput` parsed but **not supported yet**.
  - `PermissionRequest`: `hookSpecificOutput: {hookEventName:"PermissionRequest", decision:{behavior:"allow"}}` or `{behavior:"deny", message}`. Any deny wins; otherwise allow skips approval prompt; no decision → normal approval flow. `updatedInput`, `updatedPermissions`, `interrupt` reserved/fail closed. Doesn't run for commands needing no approval.
  - `PostToolUse`: can't undo side effects; `{decision:"block", reason, hookSpecificOutput:{hookEventName:"PostToolUse", additionalContext}}` replaces tool result with feedback and continues model; exit 2 + stderr also feedback; `continue:false` stops processing original result. `updatedMCPToolOutput`, `suppressOutput` parsed not supported.
- Large output: default each model-visible hook-output message limited to ~**2,500 tokens**; oversized saved under `<temp_dir>/hook_outputs/<session_id>/<uuid>.txt`; model receives head-and-tail preview + path. Applies only to `additionalContext`; `additionalContextLimit` per handler adjusts threshold.
- Background hook (`async:true`) output delivered at next safe point; can add `additionalContext`/surface `systemMessage`; cannot block/approve/rewrite/control triggering op.
- Source: https://learn.chatgpt.com/docs/hooks

### 8.5 Example (from docs)

```json
{
  "description": "Optional lifecycle hooks for this workspace.",
  "hooks": {
    "SessionStart": [
      {
        "matcher": "startup|resume",
        "hooks": [
          {
            "type": "command",
            "command": "python3 ~/.codex/hooks/session_start.py",
            "statusMessage": "Loading session notes",
            "additionalContextLimit": 5000
          }
        ]
      }
    ],
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "/usr/bin/python3 \"$(git rev-parse --show-toplevel)/.codex/hooks/pre_tool_use_policy.py\"",
            "statusMessage": "Checking Bash command"
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Write|Edit",
        "hooks": [
          {
            "type": "mcp_tool",
            "server": "scanner",
            "tool": "scan_patch",
            "input": { "patch": "${tool_input.command}" },
            "timeout": 30,
            "statusMessage": "Scanning edited files"
          }
        ]
      }
    ]
  }
}
```

Inline TOML equivalent:

```toml
[[hooks.PreToolUse]]
matcher = "^Bash$"

[[hooks.PreToolUse.hooks]]
type = "command"
command = '/usr/bin/python3 "$(git rev-parse --show-toplevel)/.codex/hooks/pre_tool_use_policy.py"'
timeout = 30
statusMessage = "Checking Bash command"
```

### 8.6 Limits / not supported

- Handler types `prompt`/`agent` parsed but skipped; no HTTP hook type documented. Only `command` and `mcp_tool`.
- Non-managed hooks require trust; no per-hook enable/disable JSON key beyond `/hooks` UI and feature flag `features.hooks=false`.
- Default timeouts 600 s; SessionEnd/Interrupt 1 s default, max 3 s. Up to 8 background hooks concurrent. `additionalContextLimit` default 2500 tokens.
- **Enterprise/cloud limitation**: plugin hooks not supported in ChatGPT tasks coordinated in cloud; Work Cloud with local computer access supports only admin-defined MCP hooks in Agent Security for cloud orchestration; local-only threads support existing hooks.
- Plugin-bundled hooks non-managed → skipped until user trusts current hook definition.

---

## 9. Artifact kind 8 — Permissions, settings & policies

### 9.1 Config files & precedence

- Format: **TOML** (`config.toml`). Schema comment `#:schema https://developers.openai.com/codex/config-schema.json` documented at top of config reference.
- Locations:
  - User: `~/.codex/config.toml` (or `$CODEX_HOME/config.toml`)
  - Project: `.codex/config.toml` in repo/subfolders; Codex walks project root → cwd and loads every `.codex/config.toml`; closest wins. **Trusted projects only**; untrusted project skips all project `.codex/` layers (config, hooks, rules).
  - Profile files: `~/.codex/<profile-name>.config.toml` (or `$CODEX_HOME/...`) selected with `--profile profile-name`; top-level keys, not `[profiles.<name>]`. Profile names letters/numbers/hyphens/underscores. Since Codex **0.134.0**, `--profile` no longer reads `[profiles.profile-name]` from `config.toml`, and top-level `profile` selector no longer supported.
  - System: `/etc/codex/config.toml` on Unix.
  - Cloud-managed `config.toml` defaults (signed-in workspace).
  - Managed enforced constraints: `requirements.toml` (separate from defaults; e.g. `allowed_approval_policies`, `allowed_approvals_reviewers`, `allowed_sandbox_modes`, `allowed_permission_profiles`, `default_permissions`, `[features] hooks`, `allow_managed_hooks_only`).
- Precedence (highest first):
  1. CLI flags and `--config`/`-c` overrides (values parsed as TOML, dot notation)
  2. Project `.codex/config.toml` files, project root → cwd (closest wins; trusted only)
  3. Profile file selected with `--profile`
  4. User `~/.codex/config.toml`
  5. Cloud-managed `config.toml` defaults
  6. System `/etc/codex/config.toml`
  7. Built-in defaults
- Project config forbidden keys (ignored with startup warning): `openai_base_url`, `chatgpt_base_url`, `apps_mcp_product_sku`, `model_provider`, `model_providers`, `notify`, `profile`, `profiles`, `experimental_realtime_ws_base_url`, `otel`. Relative paths inside project config resolve relative to `.codex/` folder containing that `config.toml`.
- `requirements.toml` enforced on top of config; MDM/legacy managed-device requirements rank above Agent Security (see docs).
- Source: https://learn.chatgpt.com/docs/config-file/config-basic , https://learn.chatgpt.com/docs/config-file/config-advanced , https://learn.chatgpt.com/docs/config-file/config-reference

### 9.2 Approval, sandbox, permission profiles

- `approval_policy`: `"on-request"` | `"never"` | `{ granular = { sandbox_approval: bool, rules: bool, mcp_elicitations: bool, request_permissions: bool, skill_approval: bool } }`. `"untrusted"` retired/unsupported; `"on-failure"` deprecated (use `on-request` interactive, `never` non-interactive). Granular allows/auto-rejects individual prompt categories.
- `approvals_reviewer`: `"user"` or `"auto_review"` (eligible interactive requests under `on-request`/granular). CLI uses `user` unless config/policy overrides; desktop defaults to `auto_review`. `auto_review.policy`: Markdown string replacing default Auto-review policy (managed `guardian_policy_config` takes precedence; blank ignored).
- `sandbox_mode`: `"read-only"` | `"workspace-write"` | `"danger-full-access"`. In `workspace-write`, `.git/`, `.agents/`, `.codex/`, `.aws/` stay read-only even when workspace writable. `[sandbox_workspace_write]`: `writable_roots` string[], `network_access` boolean (default false), `exclude_tmpdir_env_var`, `exclude_slash_tmp`.
- **Non-composition**: do **not** compose `[sandbox_workspace_write]`/`sandbox_mode` with `default_permissions`/`[permissions]`. If `sandbox_mode` appears in any loaded config, CLI `--sandbox`, or selected profile, Codex uses older sandbox settings and ignores `default_permissions` (managed `allowed_permission_profiles` exception).
- **Beta permission profiles**: built-ins `:read-only`, `:workspace`, `:danger-full-access`; select with top-level `default_permissions = "<name>"` matching `[permissions.<name>]` or built-in. Profile fields:
  - `description` string
  - `extends` string (built-in `:read-only`/`:workspace` or another named profile; cannot extend `:danger-full-access`; rejects unknown parents/cycles)
  - `[permissions.<name>.workspace_roots]`: `"<path>" = true|false` (enabled roots receive `:workspace_roots` rules; false inactive)
  - `[permissions.<name>.filesystem]`: `glob_scan_max_depth` number optional; `"<path>" = "read"|"write"|"deny"`; nested `[permissions.<name>.filesystem."<path>"]` table of `"<subpath>" = "read"|"write"|"deny"` (subpaths relative descendants; `.` = base path; no `.`/`..`). `deny` wins over equally specific `write`/`read`; more specific overrides broader; `deny` can carve out subpaths. Supported path forms: `:root`, `:minimal`, `:workspace_roots`, `:tmpdir`, `:slash_tmp`, `/absolute/path`, `~/path`.
  - `[permissions.<name>.network]`: `enabled` boolean (default false; does not start proxy), `domains` table `"<pattern>" = "allow"|"deny"` (exact hosts, `*.example.com` subdomains only, `**.example.com` apex+subdomains, `*` allow-only global wildcard; active only when network proxy active), `unix_sockets` table `"<abs path>" = "allow"|"deny"`, `proxy_url` (default `http://127.0.0.1:3128`), `enable_socks5` (default true), `socks_url` (default `http://127.0.0.1:8081`), `enable_socks5_udp`, `allow_upstream_proxy`, `allow_local_binding` (default false), `dangerously_allow_non_loopback_proxy`, `dangerously_allow_all_unix_sockets`.
  - Network domain rules require `[features] network_proxy = true` (or managed `[experimental_network]`); without proxy, `network.enabled = true` gives direct unrestricted network.
- Example (from docs):

```toml
approval_policy = "on-request"
approvals_reviewer = "auto_review"
default_permissions = ":workspace"

[features]
network_proxy = true

[permissions.project-edit]
description = "Project editing with OpenAI API access."
extends = ":workspace"

[permissions.project-edit.filesystem.":workspace_roots"]
"**/*.env" = "deny"

[permissions.project-edit.network]
enabled = true

[permissions.project-edit.network.domains]
"api.openai.com" = "allow"
```

Older sandbox style:

```toml
approval_policy = "on-request"
approvals_reviewer = "user"
sandbox_mode = "workspace-write"
allow_login_shell = false

[sandbox_workspace_write]
exclude_tmpdir_env_var = false
exclude_slash_tmp = false
writable_roots = ["/Users/YOU/.pyenv/shims"]
network_access = false
```

- Source: https://learn.chatgpt.com/docs/permissions , https://learn.chatgpt.com/docs/config-file/config-reference

### 9.3 Other relevant config keys

| Key | Type | Meaning |
|---|---|---|
| `model` | string | Model to use (e.g. `gpt-6.2-sol`). |
| `review_model` | string | Optional `/review` model override. |
| `model_provider` | string | Provider id from `model_providers`; default `openai`. |
| `openai_base_url` | string | Base URL override for built-in `openai` provider. |
| `model_reasoning_effort` | string | Model-supported effort: `low`, `medium`, `high`, `xhigh`, `max`, `ultra`. |
| `plan_mode_reasoning_effort` | string | Plan-mode-specific reasoning override. |
| `model_reasoning_summary` | `auto\|concise\|detailed\|none` | Reasoning summary detail. |
| `model_verbosity` | `low\|medium\|high` | GPT-5 Responses API verbosity override. |
| `model_context_window` | number | Context window token override. |
| `model_auto_compact_token_limit` | number | Token threshold for automatic compaction. |
| `personality` | `none\|friendly\|pragmatic` | **Deprecated**; `none` omits Personality section; friendly/pragmatic no longer select style. |
| `developer_instructions` | string | Extra developer instructions injected into session. |
| `model_instructions_file` | string path | Replacement for built-in instructions instead of AGENTS.md. |
| `project_root_markers` | string[] | Project root marker filenames. |
| `project_doc_max_bytes` | number | Max bytes read for AGENTS.md instructions (32 KiB default; see §2.2). |
| `project_doc_fallback_filenames` | string[] | Additional filenames tried when AGENTS.md absent. |
| `instructions` | string | Reserved for future use. |
| `notify` | string[] | Notification command; receives JSON payload (user-level only; forbidden in project config). |
| `shell_environment_policy` | table | `inherit` (`all\|core\|none`), `ignore_default_excludes` bool, `filters` map pattern→`exclude`/`include`, legacy `exclude`/`include_only` arrays, `set` map, `experimental_use_profile` bool. |
| `features.*` | booleans/tables | Feature flags: `apps` (true), `goals` (true), `hooks` (true), `fast_mode` (true), `memories` (false), `multi_agent` (true), `remote_plugin` (true), `shell_snapshot` (true), `shell_tool` (true), `unified_exec` (true), `network_proxy`, `mcp_lazy_stdio_startup`, `omit_skill_descriptions`, etc.; deprecated `web_search*` legacy toggles. |
| `web_search` | `cached\|indexed\|live\|disabled` | Web search mode (default `cached`). |
| `skills.*` | table | `bundled.enabled`, `include_instructions`, `max_context_tokens`, `config[]`. |
| `mcp_servers.*` | table | See §7. |
| `hooks.*` | table/array | Inline hooks (§8). |
| `agents.*` | table | Multi-agent settings/custom roles (§6). |
| `marketplaces.*`, `plugins.*` | tables | Plugin marketplaces and enable/tool policy (§10). |
| `tui.presets.<digit>.input/label` | string | TUI presets (§5.2). |
| `tui.keymap.<context>.<action>` | string/string[]/empty list | TUI keybindings; empty list unbinds. |
| `desktop.custom_file_handlers.<id>.*` | table | Desktop "Open in" custom file handlers. |
| `otel.*` | table | OpenTelemetry config; `exporter` none/otlp-http/otlp-grpc. |

Full key list: https://learn.chatgpt.com/docs/config-file/config-reference

### 9.4 Not supported / caveats

- `approval_policy = "untrusted"` retired; `on-failure` deprecated; `personality` deprecated compatibility setting.
- Permission profiles are **Beta** and do not compose with `sandbox_mode`/`sandbox_workspace_write`; enabling network proxy separate from `network.enabled`.
- Project config cannot set credential/provider/profile/notify/telemetry keys; untrusted projects skip project `.codex/`.
- No per-tool `allow`/`ask`/`deny` rule strings or skills `allowed-tools` fields in Codex; enforcement via sandbox, approvals, execpolicy `.rules`, MCP approval modes, permission profiles, hooks. Protected paths `.git/`, `.agents/`, `.codex/`, `.aws/`.

---

## 10. Artifact kind 9 — Plugins & marketplaces

Codex plugin format is in transition between two layouts:

1. **Portable Agent Plugins package**: root `plugin.json` declaring `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`; fixed `skills/` directory and root `mcp.json`; OpenAI settings under `extensions.com.openai`.
2. **Codex compatibility layout** (current `@plugin-creator` scaffold): `.codex-plugin/plugin.json` plus optional `.mcp.json`, `.app.json`, `skills/`, `hooks/`, `scripts/`, `assets/`. Existing `.codex-plugin/plugin.json` files remain supported as compatibility fallback. When `extensions.com.openai` is an object in root `plugin.json`, it **replaces** the `.codex-plugin/plugin.json` overlay entirely (not merged); root identity and portable components remain canonical. OpenAI also "accepts legacy and Claude-compatible manifests" (exact compatibility mapping **UNVERIFIED**).

Source: https://developers.openai.com/plugins/build/plugins , https://learn.chatgpt.com/docs/plugins

### 10.1 Portable plugin structure & example

```text
my-plugin/
├── plugin.json
├── mcp.json              # optional portable MCP servers
├── skills/
│   └── <skill-name>/SKILL.md
└── assets/               # optional referenced files
```

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "my-plugin",
  "version": "0.1.0",
  "description": "Reusable skills and MCP servers",
  "extensions": {
    "com.openai": {
      "apps": "./.app.json",
      "hooks": "./hooks/hooks.json",
      "onboardingSkill": "./skills/setup/SKILL.md",
      "interface": {
        "displayName": "My Plugin",
        "shortDescription": "Reusable skills and MCP servers",
        "longDescription": "Distribute skills and MCP servers together.",
        "developerName": "Your team",
        "category": "Productivity",
        "capabilities": ["Read", "Write"],
        "websiteURL": "https://example.com",
        "privacyPolicyURL": "https://example.com/privacy",
        "termsOfServiceURL": "https://example.com/terms",
        "defaultPrompt": [
          "Use My Plugin to summarize new CRM notes.",
          "Use My Plugin to triage new customer follow-ups."
        ],
        "brandColor": "#10A37F",
        "composerIcon": "./assets/icon.png",
        "logo": "./assets/logo.png"
      }
    }
  }
}
```

Path rules: keep portable `plugin.json`, `mcp.json`, `skills/` at plugin root; paths in `extensions.com.openai` or compatibility manifest relative to plugin root and start with `./`; assets under `./assets/` when possible.

### 10.2 Compatibility `.codex-plugin/plugin.json` fields

| Field | Type | Requirement | Meaning |
|---|---|---|---|
| `$schema` | string URL | Required for Agent Plugins; **omit for Codex** standalone compatibility manifest | `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json` |
| `name` | string ≤64 chars | Required | Stable identifier; lowercase letters/numbers/single hyphens for submissions; package identity. |
| `version` | string | Required for Codex; optional portable | Release version. |
| `description` | string ≤4000 chars | Required for Codex; optional portable | Package summary. |
| `author` | `{name ≤120 (required for Codex), email? ≤320, url? HTTPS ≤2048}` | Required for Codex; optional portable | Publisher. |
| `homepage` | HTTPS string ≤2048 | Optional | Project homepage (does not populate `interface.websiteURL`). |
| `repository` | string URL | Optional | Source repository. |
| `license` | string | Optional | License identifier. |
| `keywords` | string[] | Optional | Discovery terms (≤25 for public submission). |
| `skills` | relative directory path or array of paths (e.g. `"./skills/"`) | For Codex packages with skills | Codex-only manifest field; portable packages discover root `skills/` automatically. |
| `mcpServers` | relative path (e.g. `"./.mcp.json"`) | For Codex packages with MCP servers | Codex-only manifest field; portable packages discover root `mcp.json`. |
| `interface` | object | Required for Codex; optional for Agent Plugins | Presentation metadata. |
| `extensions` | map namespace → object | Optional | OpenAI settings under `extensions.com.openai`. |
| `interface.displayName` | string ≤30 | Required for Codex | Name shown to users. |
| `interface.shortDescription` | string ≤30 | Required for Codex | Subtitle. |
| `interface.longDescription` | string ≤4000 | Required for Codex | Description of tasks/users/limitations. |
| `interface.developerName` | string ≤80 | Required for Codex | Publisher name. |
| `interface.category` | string | Required for Codex | Category title. |
| `interface.capabilities` | string[] ≤20 items ≤120 chars | Required for Codex; optional portable | Capability labels; use `[]` if none. |
| `interface.websiteURL`, `supportURL`, `privacyPolicyURL`, `termsOfServiceURL` | HTTPS URL ≤1024 each | Required for MCP review | Listing URLs. |
| `interface.defaultPrompt` | string or string[] (≤3, each ≤128 chars) | Optional | Starter prompts. |
| `interface.brandColor`, `brandColorDark` | `#RRGGBB` | Optional | Theme colors. |
| `interface.composerIcon`, `composerIconDark`, `logo`, `logoDark` | relative paths | `composerIcon`/`logo` required for Codex | Presentation images. |
| `extensions.com.openai.onboardingSkill` | path to packaged `SKILL.md` | Optional | Skill invoked when user runs setup after install. |
| `extensions.com.openai.apps` | path (e.g. `./.app.json`) | Optional | Registered MCP server mappings only. |
| `extensions.com.openai.hooks` | path, path[], inline hooks object, or array of inline objects | Optional | Overrides default `hooks/hooks.json` discovery (explicit value **replaces** default, not adds). |
| `extensions.com.openai.review`, `.publication`, `.id` | object/string | Optional/dashboard | Review/publication metadata and managed catalog identity. |

Portable root metadata fields are same names/types as above; OpenAI-specific root fields move under `extensions.com.openai` for portable packages. Portable `plugin.json` and `mcp.json` fixed paths; `skills`/`mcpServers` declarations in inline extension or compatibility overlay cannot replace/disable/add to portable components (apply only to packages without recognized portable root manifest).

Source: https://developers.openai.com/plugins/deploy/submission#manifest-fields , https://developers.openai.com/plugins/build/plugins

### 10.3 Bundled MCP servers, hooks, app mappings

- **Portable MCP** (`mcp.json` root, Agent Plugins MCP schema; **must wrap entries under `mcpServers`**):

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": {
    "docs": {
      "type": "streamable-http",
      "url": "https://example.com/mcp",
      "extensions": {
        "com.openai": {
          "auth": { "type": "none" }
        }
      }
    }
  }
}
```

  - Portable server `type` declared (`streamable-http`); `extensions.com.openai.auth.type`: `"none"`, `"oauth"`, `"mixed"`, or `"api_key"` with `headerScheme: "bearer"|"basic"|"custom_header"` (`custom_header` requires `headerName`; `Host` disallowed). OAuth config: `authorizationUrl`, `tokenUrl`, `registrationUrl` (required for DCR), `client` `{mode: "provided"|"dcr"|"cimd", clientId?, tokenEndpointAuthMethod?}` plus optional `authorizationServerBase`, `resource`, `baseScopes`, `defaultScopes`, `oidcEnabled`, `oidcConfigurationUrl`, `oidcUserinfoEndpoint`, `oidcScopesSupported`; absolute HTTPS URLs without credentials/fragments; field names case-sensitive. Public remote MCP submissions don't support API keys/fixed bearer tokens.
  - **Codex compatibility MCP** at `.mcp.json` root: no Agent Plugins schema; `mcpServers.<name>` with `type` (e.g. `"http"`), `url`, `oauth: {clientId, callbackUrl, callbackPort}` camelCase for plugin manifests.
- **Hooks**: default discovery `hooks/hooks.json` at plugin root when OpenAI extension/compat manifest doesn't define `hooks`; explicit `extensions.com.openai.hooks` replaces default-file discovery. Same event schema as regular hooks. Plugin hook processes receive env `PLUGIN_ROOT`, `PLUGIN_DATA`, plus compatibility `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA`. Non-managed hooks require trust review. Lifecycle hooks supported for plugins installed manually in Codex desktop; plugins with hooks aren't eligible for public plugin directory; installing on web doesn't deploy hook scripts.
- **Apps**: `.app.json` holds registered MCP server mappings (empty `apps: {}` in scaffold).
- Plugin hooks not supported in ChatGPT cloud-coordinated tasks; Work Cloud with local access supports only admin-defined MCP hooks.
- Source: https://learn.chatgpt.com/docs/plugins , https://developers.openai.com/plugins/build/plugins

### 10.4 Marketplaces & installing/enabling

- Marketplace files: repo marketplace `$REPO_ROOT/.agents/plugins/marketplace.json`; personal `~/.agents/plugins/marketplace.json`; **legacy-compatible** `$REPO_ROOT/.claude-plugin/marketplace.json`. Installed plugins cached under `~/.codex/plugins/cache/$MARKETPLACE_NAME/$PLUGIN_NAME/$VERSION/` (local plugins `$VERSION = local`); loaded from cache copy.
- Marketplace format:

```json
{
  "name": "local-example-plugins",
  "interface": { "displayName": "Local Example Plugins" },
  "plugins": [
    {
      "name": "my-plugin",
      "source": { "source": "local", "path": "./plugins/my-plugin" },
      "policy": { "installation": "AVAILABLE", "authentication": "ON_INSTALL" },
      "category": "Productivity"
    }
  ]
}
```

  - Top-level `name`, optional `interface.displayName`; `plugins[]` entries with `name`, `source`, `policy.installation` (`AVAILABLE` | `INSTALLED_BY_DEFAULT` | `NOT_AVAILABLE`), `policy.authentication` (e.g. `ON_INSTALL`), `category` ("always include").
  - `source`: local `{source:"local", path:"./..."}` or plain string `"./plugins/my-plugin"` (relative to marketplace root, starts `./`, stays inside root); Git-backed `{source:"url", url, ref?/sha?}` at repo root or `{source:"git-subdir", url, path, ref?/sha?}`; npm `{source:"npm", package, version?, registry?}` (package required, version optional range/tag, registry HTTPS without creds/query/fragment, npm CLI must be installed). Unresolvable entries skipped, not fatal.
- Enable/disable plugin via config:

```toml
[plugins."my-plugin@local-repo"]
enabled = true
```

  - Config keys: `[marketplaces.<name>]` `source_type = "git" | "local"`, `source`, `ref?`, `sparse_paths?`; `plugins._default.enabled`; `plugins.<plugin>.enabled` keyed `plugin-name@marketplace-name`; `plugins.<plugin>.mcp_servers.<server>.{enabled, default_tools_approval_mode, enabled_tools, disabled_tools, tools.<tool>.approval_mode}`.
- CLI: `codex plugin marketplace add owner/repo [--ref main]` / `https://github.com/example/plugins.git --sparse .agents/plugins` / `./local-marketplace-root`; `codex plugin marketplace list|upgrade [name]|remove <name>`. In Codex CLI `/plugins` opens plugin browser; install then start new session before using bundled skills/tools.
- Surfaces: plugins available in ChatGPT web/desktop/mobile and Codex in ChatGPT desktop; Codex CLI has plugin browser; **IDE extension does not support plugins**. Public plugin directory shared by ChatGPT and Codex.
- Source: https://developers.openai.com/plugins/build/plugins , https://learn.chatgpt.com/docs/plugins , https://learn.chatgpt.com/docs/config-file/config-reference

### 10.5 Not supported / caveats

- Lifecycle hooks/app references not accepted for public plugin directory ZIP submissions (remove hooks; manually installed desktop plugins only for hooks). Plugin hooks aren't supported in cloud tasks.
- Plugins not available in Codex IDE extension. Installing plugin on web doesn't deploy hook scripts.
- If `extensions.com.openai` present it replaces compatibility overlay entirely; portable fixed paths can't be overridden by inline declarations. Exact validation for unknown fields not detailed (**UNVERIFIED**).
- OpenCode plugins (TS runtime packages) are a different concept.

---

## 11. Tool names, model names & mapping

### 11.1 Tool names referenced in Codex artifacts

Codex docs don't publish one exhaustive built-in tool-name table; hooks reference documents canonical names:

- Shell/exec: `Bash` (canonical match name for shell commands and unified exec `exec_command`; `write_stdin` is transport for existing unified-exec session, doesn't re-run PreToolUse). Internal metric docs mention `shell`/`apply_patch`; custom agents disable `features.shell_tool`.
- File edits: `apply_patch` canonical (`tool_input.command` is patch/command string); hook matcher aliases `Edit` and `Write` also match `apply_patch`.
- MCP tools: `mcp__<server>__<tool>` (e.g. `mcp__filesystem__read_file`, `mcp__fs__read`); regex `mcp__filesystem__.*`. Direct calls from MCP Apps aren't hookable.
- Other local function tools: docs give `update_plan`, `spawn_agent` (also matches `Agent`). Related feature keys `features.request_permissions_tool`, `features.view_image`; exact canonical hook names for these two **UNVERIFIED**.
- Hosted tools: `WebSearch` (hosted tools not covered by PreToolUse/PostToolUse hooks); `web_search` config cached/indexed/live/disabled.
- Only `apply_patch` and `Bash` have special matcher aliases documented.
- Sources: https://learn.chatgpt.com/docs/hooks#matcher-patterns , https://learn.chatgpt.com/docs/agent-configuration/subagents

Permission/agent artifacts don't use a tool-name allowlist: custom agents disable feature keys, skills config, bundled skills. Hooks/rules/permissions/MCP approval modes are where tool names appear.

### 11.2 Model names & reasoning levels

- Model IDs named in current docs: `gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6-luna`, `gpt-6.1-sol`; availability depends on signed-in account/workspace and surface. `model` accepts any available model in catalog; `model_catalog_json` optional path to model catalog loaded at startup.
- Reasoning effort: `model_reasoning_effort` = model-advertised level such as `low`, `medium`, `high`, `xhigh`, `max`, `ultra` (availability depends on model/client). Subagent defaults: inherit parent; if explicit spawn/`[agents]` default selects model without effort, use model's default effort.
- `review_model`, `agents.default_subagent_model`/`default_subagent_reasoning_effort`, `memories.extract_model`/`consolidation_model` override relevant models.
- Source: https://learn.chatgpt.com/docs/agent-configuration/subagents#choosing-models-and-reasoning , https://learn.chatgpt.com/docs/config-file/config-reference

### 11.3 Conceptual mapping

| Codex concept | Generic concept |
|---|---|
| `AGENTS.md` / `AGENTS.override.md` chain | Always-on instructions, directory-scoped, concatenated root→cwd |
| Markdown `## Code Review Rules` in AGENTS.md | Code review guidance (GitHub review) |
| `.rules` Starlark `prefix_rule` | Command execution permission policy (not instructions) |
| `.agents/skills/**/SKILL.md` + `agents/openai.yaml` | Agent Skill + optional UI/invocation/dependency metadata |
| `~/.codex/prompts/*.md` (deprecated) | Global slash-command prompt template with `$1..$9`, `$ARGUMENTS`, `$KEY=value`, `$$` |
| `tui.presets.<digit>` | Global TUI prompt/command preset slots 0–9 |
| `.codex/agents/*.toml` / `[agents.<name>]` | Custom subagent role (TOML, required name/description/developer_instructions) |
| `[mcp_servers.*]` | MCP server (stdio / Streamable HTTP) |
| `hooks.json` / `[hooks]` / plugin hooks | Lifecycle hooks (command / mcp_tool only, trust-gated) |
| `approval_policy` + `sandbox_mode` / `[permissions.*]` + `.rules` + MCP approval modes | Permissions & sandbox enforcement |
| `plugin.json` + `skills/` + `mcp.json`/`.mcp.json` + `hooks/hooks.json` + `.agents/plugins/marketplace.json` | Extension bundle + catalog |
| `[features] memories = true` + `$CODEX_HOME/memories*` | Local generated memory recall layer |

---

## 12. Conversion notes — what is lossy

### 12.1 Into Codex (Claude Code/OpenCode/Cursor → Codex)

OpenAI's own `/import` flow (CLI `/import`; desktop Settings > Import; desktop also Claude Cowork) imports from **Claude Code** or **Cursor**. Documented destination mapping:

| Imported item | Codex destination |
|---|---|
| Instruction files | `AGENTS.md` |
| `settings.json` | `config.toml` |
| Skills | Skills |
| Plugins | Plugins |
| Existing project folders | Projects using same folders |
| Project memories from Claude Code | Memories |
| Chats from last 30 days | ChatGPT chats (CLI imports up to 50 chats) |
| MCP server configuration | Codex MCP configuration |
| Hooks | Codex hooks |
| Slash commands | Skills |
| Subagents | Codex subagents |

Docs tell users to review after import: tool restrictions/permissions in imported skills/agents; MCP server settings with custom auth/headers/env/transports; hooks whose behavior may differ; plugins/marketplaces needing manual follow-up; prompt templates depending on arguments/shell interpolation/file-path placeholders. Import leaves existing setup unchanged. Source: https://learn.chatgpt.com/docs/import

Detailed loss analysis:

- **Instructions**: Codex reads `AGENTS.md`/`AGENTS.override.md` with no `@import`, no local overlay, no HTML-comment stripping, no frontmatter. Claude `CLAUDE.md` imports must be inlined; `CLAUDE.local.md` cannot be represented per-project privately (put in user global AGENTS.md or keep out); `.claude/rules` unscoped rules can append to nearest AGENTS.md, path-scoped rules have no equivalent (directory split only). OpenCode `instructions` globs/URLs must be materialized (Codex has no URL instruction fetch; `instructions` reserved). Ordering flips: OpenCode loads global→nearest→ancestors; Codex global→root→cwd; Claude broad→specific. Codex's 32 KiB combined cap silently loses tail content. OpenCode per-directory `CLAUDE.md` fallback and live-update behavior don't map; nested on-demand loading below cwd has no Codex startup equivalent. Codex memories off by default and generated.
- **Scoped rules**: Claude `.claude/rules` paths and OpenCode nested AGENTS.md can't map glob-level activation; convert to nested AGENTS.md (directory-level) or skills (model-invoked), losing deterministic glob trigger. Codex `.rules` is command execpolicy; Claude/OpenCode permission rules can't convert mechanically because matching is prefix argument-list with union patterns + most-restrictive decision vs shell wildcard/glob/deny-first. Conversely exporting `.rules` to Claude/OpenCode permissions loses union patterns/inline tests/justification/exact prefix semantics. Code Review Rules section has no Claude/OpenCode equivalent.
- **Skills**: Codex requires `name` and `description` in SKILL.md; Claude allows all optional fields; OpenCode allows missing description (not advertised). Codex drops Claude extensions (`allowed-tools`, `disallowed-tools`, `model`, `effort`, `context`, `agent`, `background`, `hooks`, `paths`, `when_to_use`, `arguments`, `argument-hint`, `shell`), `metadata`, and dynamic features (`$ARGUMENTS`, `` !`cmd` ``, `${CLAUDE_*}`). OpenCode `metadata.opencode/autoinvoke: false`/`disable-model-invocation: true` → Codex `agents/openai.yaml` `policy.allow_implicit_invocation: false`. Codex 0.176+ omits descriptions from initial list by default. Locations differ: Claude `~/.claude/skills`/`.claude/skills` → Codex `$HOME/.agents/skills`/`.agents/skills`; Codex doesn't auto-read `.claude/skills`/`.opencode/skills`. OpenCode flat `skills/review.md` → Codex `<name>/SKILL.md` directory. Codex `$` invocation vs Claude `/name` vs OpenCode `@skill-id`.
- **Commands/workflows**: Claude `.claude/commands/*.md` and OpenCode `.opencode/commands/*.md` should convert to Codex **skills** (documented import mapping "Slash commands → Skills") because Codex custom prompts are deprecated and only global `$CODEX_HOME/prompts`. Argument placeholders don't exist in Codex skills; rewrite prompt or use deprecated custom prompt (`/prompts:name`, `$1..$9`, `$ARGUMENTS`, `$UPPERCASE=value`, `$$`, global-only). Shell injection blocks don't exist in Codex skills/prompts; move to scripts/skills or hooks (then subject to sandbox/approval). `argument-hint`/`description` metadata lost except description; OpenCode `agent`/`model`/`subagent` command fields have no custom-command equivalent. Claude JS workflows have no Codex artifact; rewrite as skill/AGENTS.md delegation or external orchestration using subagents. Codex TUI presets global-only, no `!` shell-start.
- **Subagents**: Claude Markdown+YAML agents and OpenCode Markdown+YAML/JSONC agents cannot be copied; Codex requires TOML with required `name`, `description`, `developer_instructions`. Mapping:
  - `description` → `description`; system prompt/body → TOML multiline `developer_instructions`; model alias/`provider/model#variant` → Codex model slug; Claude `effort`/OpenCode variant reasoning → `model_reasoning_effort`; color lost; `name` → `name`.
  - Claude `tools`/`disallowedTools`, `permissionMode`, `hooks`, `mcpServers`, `skills` preload list, `memory`, `background`, `omitClaudeMd`, `isolation`, `initialPrompt`, `maxTurns`/auto-compact window have **no Codex custom-agent fields**. Codex subagents inherit all parent skills (disable via `skills.config`/bundled), parent sandbox/approval/provider/MCP; cannot override. OpenCode `mode`/`steps`/`hidden`/`color`/`disabled`/`request`/per-agent `permissions` have no Codex equivalents. OpenCode built-ins `build/plan/general/explore` vs Codex `default/worker/explorer`; custom agent named `explorer` overrides Codex built-in. `--agents` JSON ephemeral defs require temp TOML/config. OpenCode subagent own permissions vs Codex inherited parent permissions is a security-semantic difference.
- **MCP**: Claude `.mcp.json` `mcpServers` → Codex `[mcp_servers.<name>]` TOML; OpenCode `mcp.servers` → Codex. Field conversion table:

  | Generic/Claude/OpenCode | Codex `mcp_servers` |
  |---|---|
  | Claude stdio `command` string + `args[]`; OpenCode `command[]` | `command` string + `args[]`; split OpenCode array |
  | `env` (Claude) / `environment` (OpenCode) | `env` table for explicit values; `env_vars` to forward host env vars |
  | Claude/OpenCode `url` + `type` http/remote | `url` (Streamable HTTP only; Codex infers HTTP from `url`) |
  | Claude `headers` / OpenCode `headers` | `http_headers` (static) or `env_http_headers` (values from host env), `bearer_token_env_var`, `http_headers_helper` |
  | Claude `oauth {clientId, callbackPort, authServerMetadataUrl, scopes}`; OpenCode `oauth {client_id, client_secret, scope, callback_port, redirect_uri, auth_server_metadata_url}` | `[mcp_servers.<id>.oauth]` `client_id`, `client_secret`, `callback_url`, `callback_port`; server-level `scopes` (array), `oauth_resource`; `auth` = `oauth\|chatgpt`; global `mcp_oauth_callback_port`/`mcp_oauth_callback_url` |
  | `timeout` ms (Claude) / `{startup,catalog,execution}` ms (OpenCode) | `startup_timeout_sec`/`tool_timeout_sec` (seconds) or `startup_timeout_ms`; global `mcp_optional_startup_grace_ms`; no per-server catalog/execution split |
  | `disabled` (OpenCode) / omitted | `enabled = false` |
  | Claude `alwaysLoad`, OpenCode `codemode`/`pool`/`protocol` | No Codex equivalents (Codex Code Mode via `features.code_mode`, `omit_tools_from`, `tool_input_schema_max_bytes`; no per-server `codemode=false`) |
  | — | Codex-only: `required`, `startup_readiness`, `enabled_tools`, `disabled_tools`, `default_tools_approval_mode`, `tools.<tool>.approval_mode`, `output_token_limit`, `supports_parallel_tool_calls`, `environment_id`, `auth: chatgpt` |

  Transport limit: Claude `sse`/`ws` and OpenCode only local/remote cannot be represented in Codex (stdio + Streamable HTTP only). Naming: Claude/Codex hook `mcp__server__tool` vs OpenCode `<server>_<tool>`. Plugin MCP naming differs. OAuth credential storage differs; Codex can store `oauth.client_secret` in `config.toml` (trusted project only). Env substitution syntaxes differ (`${VAR}` / `{env:VAR}` / Codex TOML literal + helper/env fields).
- **Hooks**: Codex supports only `command` and `mcp_tool` handlers; Claude `http`/`prompt`/`agent` and OpenCode JS hooks must become command scripts or be dropped. Event coverage differs: Codex 14 events; Claude has many more (35) with no Codex equivalent; Codex `PreModelRequest`/`PostModelRequest`/`Interrupt` have no exact Claude equivalents. Matcher differences: Codex regex, not honored on `UserPromptSubmit`, `Stop`, `Interrupt`, `PreModelRequest`, `PostModelRequest`; Claude defaults to exact/list unless special chars then unanchored regex, has `if` permission-rule filter. Tool names: Claude `Bash`/`Edit`/`Write`/`Read` vs Codex canonical `Bash`/`apply_patch` (aliases Edit/Write); Codex doesn't hook hosted tools like WebSearch. I/O: Codex common input has `model`, `turn_id`; output uses `hookSpecificOutput` with `hookEventName`, PreToolUse `permissionDecision` allow/deny (ask unsupported), `updatedInput`; legacy `decision:"block"` accepted; exit 2 block; Claude has universal `continue`, `stopReason`, `systemMessage`, `terminalSequence`, `suppressOutput`, 10k char caps. OpenCode hooks rewritten to scripts/plugins; `permission.evaluate` ~ PermissionRequest/PreToolUse; `session.prompt` ~ UserPromptSubmit; tool hooks ~ Pre/PostToolUse; `session.context` ~ PreModelRequest. Codex adds trust review (`/hooks`, hash-bound trust, `--dangerously-bypass-hook-trust`); output spill threshold ~2,500 tokens vs Claude 10,000-char caps. Codex default timeout 600 s (SessionEnd/Interrupt 1 s max 3 s) vs Claude per-event defaults.
- **Permissions/settings**: Codex has no per-tool `allow`/`ask`/`deny` rule strings or modes like Claude/OpenCode. Claude mapping:
  - `permissions.deny` paths (`Read(./secrets/**)`) → permission profile filesystem `deny` subpaths or sandbox boundaries; per-tool specifiers (`Bash(git push *)`) → `.rules` `prefix_rule(decision="forbidden")` (approximate; applies outside sandbox/approval requests).
  - `permissions.ask` → `.rules` `decision="prompt"` or `approval_policy`/granular categories; no file-rule ask equivalent.
  - `permissions.allow` → `.rules` `decision="allow"` for commands, permission profile filesystem/network allows, or sandbox writable roots.
  - Modes: Claude `plan` has no Codex config mode; `auto` classifier ~ Auto-review (`approvals_reviewer="auto_review"` + eligible policy, semantics differ); `dontAsk` not equivalent to `approval_policy="never"` + sandbox; `bypassPermissions` closest `danger-full-access` + `never` (not recommended); `acceptEdits` no one-key equivalent.
  - OpenCode ordered permissions/policies → Codex `.rules` only commands, permission profiles filesystem/network, MCP approval modes; no direct mapping for `read`/`edit`/`glob`/`grep`/`webfetch`/`websearch`/`skill`/`subagent`/`question` or plugin actions. Codex sandbox (OS-level) stronger than OpenCode/Claude prompt permissions.
  - Codex keys (`approval_policy`, `sandbox_mode`, `sandbox_workspace_write`, `default_permissions`, `[permissions.*]`, `approvals_reviewer`, `auto_review.policy`, `.rules`, `requirements.toml`, `features.network_proxy`, `shell_environment_policy`) have no equivalents in Claude `settings.json`/OpenCode config. Claude keys (`permissions.defaultMode`, `denyInsteadOfPrompting`, `blockReadsOutsideWorkingDirectories`, `skillOverrides`, `enableAllProjectMcpServers`, `statusLine`, `outputStyle`, `attribution`, `autoMemoryEnabled`, `sandbox.*`) have no Codex equivalents. OpenCode `permissions`/`policies` have none.
  - Config layering differs: Claude list keys merge with deny>ask>allow; OpenCode arrays replace/append per field, policy precedence reversed (broader wins); Codex TOML tables overlay closest-wins + project trusted-only + profile layer + forbidden project keys + `requirements.toml`. Mechanical merges can change effective permissions.
- **Plugins/marketplaces**: Claude `.claude-plugin/plugin.json` + `.claude-plugin/marketplace.json` vs Codex portable `plugin.json` + `mcp.json` + `skills/` or `.codex-plugin/plugin.json` + `.agents/plugins/marketplace.json`. Codex portable requires `$schema`, fixed root paths; Codex compat requires `version`, `description`, `author.name`, `interface` fields (`displayName`, `shortDescription`, `longDescription`, `developerName`, `category`, `capabilities`, `composerIcon`, `logo`). Claude commands/agents/hooks as separate files don't map to portable fixed layout (portable only `skills/`, `mcp.json`, hooks via OpenAI extension). Claude `userConfig` prompts, `${user_config.KEY}`, channels, LSP, output styles/themes/monitors, mods, plugin `network`, `engines`, dependency semver ranges, marketplace `archive`/`command` sources have no Codex equivalents. Codex `extensions.com.openai.interface/review/publication/onboardingSkill/hooks/apps` has no Claude equivalent. Codex portable `mcp.json` requires `mcpServers` wrapper + transport `type` + `extensions.com.openai.auth`; legacy `.mcp.json` OAuth uses camelCase `clientId`/`callbackUrl`/`callbackPort`. Codex accepts legacy/Claude-compatible manifests and legacy-compatible `.claude-plugin/marketplace.json`; exact accepted subset **UNVERIFIED**. Codex marketplaces support local/url/git-subdir/npm with policy fields; Claude supports relative/github/url/git-subdir/npm/archive/command with strict/dependencies/engines/headers/headersHelper/relevance. OpenCode plugins are TS/JS packages; only skills copy cleanly.
- **Tool/model vocabulary**:
  - Tool mapping: Codex shell (`Bash` matcher/`exec_command`/`shell`) ↔ Claude `Bash`/`PowerShell` ↔ OpenCode `shell`; Codex `apply_patch` (aliases `Edit`/`Write`) ↔ Claude `Edit`/`Write`/`NotebookEdit` ↔ OpenCode `edit`/`write`/`patch`; Codex MCP `mcp__server__tool` ↔ Claude `mcp__server__tool` ↔ OpenCode `<server>_<tool>`; Codex `spawn_agent` (alias `Agent`) ↔ Claude `Agent` + `SendMessage`/`Task*` ↔ OpenCode `subagent`; Codex `$skill`/`/skills` ↔ Claude `Skill` & `/name` ↔ OpenCode `skill` & `@skill-id`; Codex `update_plan` ↔ Claude task/plan tools ↔ OpenCode `question`/plan agent; Codex `view_image` ↔ Claude `Read` on images ↔ OpenCode `read`; Codex hosted `WebSearch` ↔ Claude `WebSearch`/`WebFetch` ↔ OpenCode `websearch`/`webfetch`.
  - Model mapping: Claude aliases (`opus`, `sonnet`, `haiku`, `fable`, `best`, `[1m]`, `opusplan`, `inherit`) and OpenCode `provider/model#variant` have no Codex equivalents; Codex models are OpenAI slugs (`gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6-luna`, `gpt-6.1-sol`) or custom provider IDs. Claude/OpenCode effort levels map approximately to Codex `model_reasoning_effort` (adds `ultra`). OpenCode `#variant` maps loosely to model + effort/catalog entry; variants contain arbitrary settings not expressible per-agent in Codex. Claude full IDs like `claude-opus-5-5` aren't valid OpenAI models.
- **Version caveats**: Codex `--profile` uses separate `~/.codex/<name>.config.toml`; `[profiles.<name>]` and top-level `profile` no longer supported (since 0.134.0). Custom prompts deprecated. `approval_policy="untrusted"` unsupported; `on-failure` deprecated; `notify` user-level only; `personality` deprecated. Plugin layout transitioning (Agent Plugins vs `.codex-plugin`); legacy `.claude-plugin/marketplace.json` accepted.

### 12.2 Out of Codex (Codex → Claude Code / OpenCode) quick lossy list

- `AGENTS.md`/`AGENTS.override.md` chain: Claude reads AGENTS.md only when no `CLAUDE.md`/`CLAUDE.local.md` above cwd or via `/config`; ignores `AGENTS.override.md`/`.agents/`; OpenCode reads AGENTS.md natively but no override semantics; Codex root→cwd concatenation order flips in OpenCode. `project_doc_fallback_filenames`, `project_doc_max_bytes`, `project_root_markers`, `developer_instructions`, `model_instructions_file` have no Claude/OpenCode equivalents.
- Codex Memories store has no Claude/OpenCode compatible auto-memory format; Claude auto memory uses `~/.claude/projects/<project>/memory/MEMORY.md`; OpenCode none.
- `.rules` Starlark `prefix_rule` has no Claude/OpenCode equivalent; approximate with permission rules (lose exact argv-prefix matching, unions, inline tests, justification, most-restrictive decision).
- Skills: remove Codex-only `agents/openai.yaml` (or map `policy.allow_implicit_invocation: false` → Claude `disable-model-invocation: true` / OpenCode `metadata.opencode/autoinvoke: false`; `dependencies.tools` has no skill-level equivalent; `interface` metadata has no Claude/OpenCode SKILL.md field). Codex user path `$HOME/.agents/skills` isn't auto-scanned by Claude; OpenCode scans `.agents/skills`. Codex 0.176+ hides descriptions by default; make description explicit when exporting.
- Custom prompts (`~/.codex/prompts/*.md`, deprecated): convert to Claude `.claude/commands/<name>.md` or skill; rewrite `$UPPERCASE` named args (not Claude syntax; use `arguments` frontmatter + `$name`), `$$` has no Claude equivalent; OpenCode `.opencode/commands/<name>.md` supports `description`, `$ARGUMENTS`, `$1..`, no named `KEY=value` args. Codex prompt folder is top-level-only/global.
- Custom agents TOML → Claude `.claude/agents/<name>.md` or OpenCode `.opencode/agents/<name>.md`: map `name`, `description`, `developer_instructions` → body/system; `model` + effort → Claude model/effort or OpenCode model/variant; Codex `features.*=false`/skills disabling have no direct fields; Codex inherits parent sandbox/approval/MCP/provider so exported agent may be more permissive than Codex unless restrictions added manually.
- MCP `[mcp_servers.*]` TOML → Claude `.mcp.json` or OpenCode `mcp.servers`; conversion table in §12.1 reversed. Codex-only fields lost: `required`, `startup_readiness`, `enabled_tools`/`disabled_tools` (use permission rules), approval modes, `output_token_limit`, `supports_parallel_tool_calls`, `omit_tools_from`, `tool_input_schema_max_bytes`, `environment_id`, `auth: chatgpt`; OAuth secret handling differs; `http_headers_helper` has Claude `headersHelper` but no OpenCode equivalent; `env_http_headers` no Claude/OpenCode equivalent (use env substitution); `env_vars` no Claude equivalent; OpenCode `cwd` local only. `type` must be added for Claude remote (`http`) and OpenCode `local`/`remote`. Timeouts convert seconds↔ms. Tool naming `mcp__server__tool` vs `<server>_<tool>`.
- Hooks: Codex `command` hooks can port to Claude command hooks with event/schema edits; Codex regex matcher vs Claude exact/list-unless-special; no `if` filter in Codex; `additionalContextLimit` tokens vs Claude 10k chars; Codex trust review vanishes in Claude; Claude project subagent hooks need workspace trust. Codex `mcp_tool` hooks map conceptually to Claude `mcp_tool` (`server`, `tool`, `input` with `${tool_input.*}`). `permissionDecision:"ask"` unsupported in Codex but supported in Claude. Codex events `PreModelRequest`/`PostModelRequest`/`PreCompact`/`PostCompact`/`Interrupt`/`SessionEnd`/`SubagentStart/Stop`/`Stop`/`UserPromptSubmit`/`PermissionRequest`/`PreToolUse`/`PostToolUse`/`SessionStart` have partial naming overlaps; Claude has more events. OpenCode requires TS plugin hooks.
- Permissions/settings: Codex sandbox modes, approval policies/granular, Auto-review, beta permission profiles, Starlark rules, `requirements.toml`, `shell_environment_policy`, `features.*`, `marketplaces`, `plugins` config lack direct Claude/OpenCode equivalents. Conversely Claude/OpenCode permissions/policies/statusline/skill controls/plugin configs have no Codex equivalent. `approval_policy="never"` differs from Claude `bypassPermissions`; Codex profiles separate config files vs Claude settings layers/`--settings`, OpenCode no profile files.
- Plugins/marketplaces: Codex portable `plugin.json`/`mcp.json`/`skills/` + `extensions.com.openai` → Claude needs `.claude-plugin/plugin.json` (name required; components in standard dirs; skills copyable; `mcp.json` portable → `.mcp.json` with explicit `type` for remote; `extensions.com.openai.auth` → Claude `oauth`/headers mapping; hooks override → `hooks/hooks.json`; interface/review/publication/onboardingSkill lost except description); OpenCode needs TS plugin package for hooks/tools, skills copied, MCP moved to config, commands/agents re-created. Codex marketplaces `.agents/plugins/marketplace.json` → Claude `.claude-plugin/marketplace.json` fields differ (name/owner/plugins; policy fields lost). Codex plugins not available in IDE extension; hooks not accepted in public directory/cloud.
- Tool/model vocabulary: Codex names/capabilities map per §11; permission rules, hook matchers, agent restrictions must be rewritten per target. Model slugs differ completely; OpenCode `#variant` has no Codex equivalent; Claude aliases resolve per provider. `gpt-6.x` names are subject to workspace/account availability.

### 12.3 Open questions / UNVERIFIED

- **`project_doc_max_bytes` semantics**: dedicated AGENTS.md guide says combined chain stops at limit; advanced-config says "each AGENTS.md file"; config reference says "Maximum bytes read". Use combined per primary guide; verify empirically if boundary matters. Partly **UNVERIFIED**.
- **Codex acceptance of Claude-compatible plugin manifests**: docs say "OpenAI also accepts legacy and Claude-compatible manifests" and include `$REPO_ROOT/.claude-plugin/marketplace.json` as legacy-compatible; exact supported fields/rules not enumerated. Validate with Codex tooling. **UNVERIFIED**.
- **User skill directory**: docs specify `$HOME/.agents/skills` (and `.agents/skills` ancestors, `/etc/codex/skills`, plugin `skills/`); `~/.codex/skills` not listed. Whether legacy loads is **UNVERIFIED**.
- **Complete built-in tool list**: no exhaustive table; names in §11 are those explicitly referenced. Other local function tools may exist (plan/task/image/request_permissions) with canonical names only partially shown.
- **`omit_skill_descriptions` config key placement**: build-skills says `[features]`; config-reference key list excerpt does not show it. Minor **UNVERIFIED**.
- **AGENTS.md message framing**: `# AGENTS.md instructions for <dir>` heading is **UNVERIFIED**.
- **Profiles legacy**: older releases may still read `[profiles.<name>]`; target current docs.
- **Plugin manifest strictness**: unknown-field validation behavior for portable vs compatibility manifests not fully enumerated. **UNVERIFIED**.
- **Hosted/cloud hooks**: cloud orchestration limitations taken from Hooks/Plugins pages; enterprise managed `requirements.toml` details beyond examples not fully researched.
