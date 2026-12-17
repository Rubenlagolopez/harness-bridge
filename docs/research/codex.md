# OpenAI Codex CLI — Harness Artifact Research

Research date: **2026-12-17**. Sources are OpenAI's official Codex documentation (now primarily at `learn.chatgpt.com/docs/...`, with developer packaging docs and config references at `developers.openai.com/...`). Pages were fetched as Markdown (`.md` twins). Docs reference Codex CLI behavior in the 0.175–0.177 range (e.g. skill-list behavior changed in 0.176.0; linked Codex source tag `rust-v0.177.4`), plus newer features still marked Beta/Experimental. Everything below is current per the fetched docs on the research date.

## 1. Overview & documentation URLs consulted

Codex's local customization is TOML-heavy (`config.toml`) with Markdown for instructions (`AGENTS.md`) and skills (`SKILL.md`), TOML for custom agents, JSON/TOML for hooks, JSON for plugin manifests/marketplaces, and deprecated Markdown custom prompts.

| Topic | Official URL |
|---|---|
| Codex docs index | https://developers.openai.com/codex/llms.txt |
| Docs home / overview | https://learn.chatgpt.com/docs/codex/cli (and Codex section of `developers.openai.com/codex`) |
| AGENTS.md custom instructions | https://learn.chatgpt.com/docs/agent-configuration/agents-md |
| Config basics | https://learn.chatgpt.com/docs/config-file/config-basic |
| Advanced configuration (profiles, project config, hooks, agent roles, sandbox/approval) | https://learn.chatgpt.com/docs/config-file/config-advanced |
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
| Permission modes (desktop/IDE/CLI modes) | https://learn.chatgpt.com/docs/permission-modes |
| Auto-review | https://learn.chatgpt.com/docs/sandboxing/auto-review |
| Memories | https://learn.chatgpt.com/docs/customization/memories |
| Customization overview | https://learn.chatgpt.com/docs/customization/overview |
| Import from another agent | https://learn.chatgpt.com/docs/import |
| Plugins (use/install) | https://learn.chatgpt.com/docs/plugins |
| Build plugins (ChatGPT guide) | https://learn.chatgpt.com/docs/build-plugins |
| Package your plugin (developer spec) | https://developers.openai.com/plugins/build/plugins |
| Plugin submission / manifest field reference | https://developers.openai.com/plugins/deploy/submission |
| CLI built-in slash commands / commands | https://learn.chatgpt.com/docs/developer-commands?surface=cli |

---

## 2. Artifact kind 1 — Project/global instruction & memory files

### 2.1 Discovery & locations (`AGENTS.md` family)

Codex builds an instruction chain **once per run** (once per TUI launch). Discovery order:

1. **Global scope**: in the Codex home directory (default `~/.codex`, overridable with `CODEX_HOME`), Codex reads `AGENTS.override.md` if it exists; otherwise `AGENTS.md`. Only the **first non-empty** file at this level is used.
2. **Project scope**: Codex determines the project root (by default a directory containing `.git`; customizable with `project_root_markers`). Starting at project root, it walks down to the current working directory. In **each directory** it checks, in order: `AGENTS.override.md`, `AGENTS.md`, then names in `project_doc_fallback_filenames`. It includes **at most one file per directory**. If no project root can be found, it checks only the current directory.
3. **Merge**: files are concatenated root-down, joined by blank lines. Closer-to-cwd files appear later and therefore override earlier guidance **in prompt order** (no structured override mechanism).

Locations summary:

| Scope | Path | Notes |
|---|---|---|
| Global default | `~/.codex/AGENTS.md` or `~/.codex/AGENTS.override.md` | `CODEX_HOME` changes root (e.g. `CODEX_HOME=$(pwd)/.codex`). `AGENTS.override.md` temporarily replaces global `AGENTS.md`. |
| Project/ancestor | `<dir>/AGENTS.md` or `<dir>/AGENTS.override.md` from project root down to cwd | One file per directory; later directories override earlier guidance in prompt order. |
| Fallback names | Names configured in `project_doc_fallback_filenames` (e.g. `["TEAM_GUIDE.md", ".agents.md"]`) | Checked after `AGENTS.override.md` and `AGENTS.md` in each directory. |
| Subdirectories below cwd | Not discovered in the initial chain | Codex stops at cwd; start a new run or cd deeper for nested guidance (docs: "stops searching once it reaches your current directory"). |
| System/admin/team config | Team Config locations; `/etc/codex/config.toml` system config can exist | Managed config separate from AGENTS.md; see admin docs linked from config-advanced. |
| Memory (auto) | `$CODEX_HOME/memories_v2/` by default in fresh home, else `$CODEX_HOME/memories/` | Generated state, opt-in; not hand-authored instructions. |

Source: https://learn.chatgpt.com/docs/agent-configuration/agents-md , https://learn.chatgpt.com/docs/config-file/config-advanced#project-root-detection

### 2.2 Format, imports, ordering, effective size limit

- Format: **plain Markdown**, no required frontmatter or schema. Empty files are skipped. Codex reads files before doing any work and treats content as instructions; no enforcement.
- **No import syntax** (`@path` etc.) is documented for `AGENTS.md`; concatenation is the composition mechanism.
- **Argument placeholders**: none. (Docs mention "argument/shell interpolation or file-path placeholders" only in the import caveats for imported prompts/skills; no `AGENTS.md` placeholders.)
- **No `@` imports, no HTML-comment stripping, no frontmatter fields documented for AGENTS.md.**
- Size limit: `project_doc_max_bytes` default **32 KiB** (32,768 bytes). Codex stops adding files once the combined size reaches this limit (AGENTS.md guide). Note: the advanced-config page describes the same key as "how much to read from each `AGENTS.md` file", while config-reference says "Maximum bytes read from `AGENTS.md` when building project instructions" — the combined-limit description is from the dedicated AGENTS.md page; treat exact per-file vs combined behavior as **partly ambiguous/UNVERIFIED** in docs.
- Config knobs:
  - `project_doc_fallback_filenames = ["TEAM_GUIDE.md", ".agents.md"]` (array<string>)
  - `project_doc_max_bytes = 65536` (number)
  - `project_root_markers = [".git", ".hg", ".sl"]` (array<string>; default `.git`; `[]` treats cwd as project root)
- Config-level instruction injection keys in `config.toml`:
  - `developer_instructions` (string): "Additional developer instructions injected into the session (optional)."
  - `model_instructions_file` (string path): "Replacement for built-in instructions instead of `AGENTS.md`." (Paths in project `.codex/config.toml` resolve relative to that `.codex/` folder.) Treat exact precedence vs AGENTS.md as not fully specified (UNVERIFIED beyond this description).
  - `instructions` (string): "Reserved for future use; prefer `model_instructions_file` or `AGENTS.md`."
- Source: https://learn.chatgpt.com/docs/agent-configuration/agents-md , https://learn.chatgpt.com/docs/config-file/config-advanced#project-instructions-discovery , https://learn.chatgpt.com/docs/config-file/config-reference

### 2.3 Minimal real example (from docs)

`~/.codex/AGENTS.md`:

```md
# ~/.codex/AGENTS.md

## Working agreements

- Always run `npm test` after modifying JavaScript files.
- Prefer `pnpm` when installing dependencies.
- Ask for confirmation before adding new production dependencies.
```

Repository root `AGENTS.md`:

```md
# AGENTS.md

## Repository expectations

- Run `npm run lint` before opening a pull request.
- Document public utilities in `docs/` when you change behavior.
```

Nested `services/payments/AGENTS.override.md`:

```md
# services/payments/AGENTS.override.md

## Payments service rules

- Use `make test-payments` instead of `npm test`.
- Never rotate API keys without notifying the security channel.
```

### 2.4 Local Memories (Codex's auto-memory feature)

- **Off by default.** Enable with config `[features] memories = true` (CLI/TUI), or in desktop app **Settings > Personalization > Enable Codex memories**. Interactive toggle per chat: `/memories` (controls whether current chat can use existing memories and/or become input for future memories; does not change global settings).
- Storage: under `$CODEX_HOME` (default `~/.codex`). With memories enabled on a fresh Codex home, CLI uses `$CODEX_HOME/memories_v2/`; if `$CODEX_HOME/memories/` already exists, CLI keeps that store by default. `memories.version` = `"v1" | "v2"` selects explicitly; `memories.dual_write` boolean; desktop app may read `memories/` and write both during migration. Files are described as **generated state**: inspect for troubleshooting, don't rely on hand-editing as primary control.
- Memory config keys (types from config reference): `features.memories` boolean; `memories.version` (`v1|v2`); `memories.dual_write` boolean; `memories.generate_memories` boolean; `memories.use_memories` boolean; `memories.disable_on_external_context` boolean (older alias `memories.no_memories_if_mcp_or_web_search`); `memories.min_rate_limit_remaining_percent`; `memories.extract_model`; `memories.consolidation_model`; `memories.max_raw_memories_for_consolidation`, `memories.max_unused_days`, `memories.max_rollout_age_days`, `memories.max_rollouts_per_startup`, `memories.min_rollout_idle_hours`, `memories.consolidation_service_tier` (all present in config reference).
- Memories are generated in background after idle chats, skip active/short-lived sessions, redact secrets from generated fields, and can skip generation when rate-limit remaining is below threshold. Docs explicitly say: keep required team guidance in `AGENTS.md`/checked-in docs; memories are a recall layer, not the source for mandatory rules.
- Source: https://learn.chatgpt.com/docs/customization/memories , https://learn.chatgpt.com/docs/config-file/config-reference (memories.* and features.memories)

### 2.5 Not supported / caveats

- No `@import` expansion, no `CLAUDE.local.md`-style private overlay, no `paths`/glob rules in AGENTS.md.
- Only one file per directory (`AGENTS.override.md` wins over `AGENTS.md`; they are not both loaded from same directory). Global override replaces only the global AGENTS.md; project files still append after it per discovery order.
- Nested AGENTS.md files below cwd aren't part of the startup chain; docs direct users to restart or run from the subdirectory.
- AGENTS.md content is not enforced; use sandbox/approval/rules/hooks for enforcement.
- Source: https://learn.chatgpt.com/docs/agent-configuration/agents-md

---

## 3. Artifact kind 2 — Scoped / conditional rules

### 3.1 Instruction-style scoped rules

**Not supported as a dedicated glob/path-frontmatter rule file format in Codex.** There is no `.codex/rules/*.md` instruction rule with `paths`/`globs`/`alwaysApply`. The closest mechanisms:

1. **Directory scoping via `AGENTS.md` / `AGENTS.override.md`**: each directory contributes at most one file, detected from project root down to cwd; nested project services get their own `AGENTS.override.md` or `AGENTS.md`. This is directory-level scoping, not per-glob scoping. Source: https://learn.chatgpt.com/docs/agent-configuration/agents-md
2. **Code Review Rules** section in the closest `AGENTS.md`: for Codex code review on GitHub, add a `## Code Review Rules` Markdown section (headings/bullets, e.g. `### Experiment cohorts` + "Do not ... Safe path: ..."). Repo-wide checks at root, service-specific in nested AGENTS.md. Source: https://learn.chatgpt.com/docs/agent-configuration/agents-md#add-code-review-rules
3. **Custom agent instructions**: per-agent TOML files carry `developer_instructions` scoped to that agent thread, not to file paths. Source: https://learn.chatgpt.com/docs/agent-configuration/subagents
4. **Command execution rules (`.rules`)**: a separate **Starlark execpolicy** format for controlling which commands Codex may run outside the sandbox. This is a permission/execution policy artifact, **not** conditional instruction scoping.

### 3.2 `.rules` files (execpolicy; experimental)

- **Status**: experimental and may change (docs explicitly say so).
- **Locations**: `.rules` files under a `rules/` folder next to an active config layer. Example: `~/.codex/rules/default.rules` (user layer); project-local `<repo>/.codex/rules/` loads only when project `.codex/` layer is trusted. Codex scans `rules/` under every active config layer at startup, including Team Config locations. TUI allow-list additions are written to `~/.codex/rules/default.rules`.
- **Format**: Starlark (Python-like safe config language) calling `prefix_rule(...)`.
- `prefix_rule` fields:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `pattern` | non-empty list; each element either literal string or list of literal strings (union alternatives at that argument position) | Yes | Command prefix match against argument vector (execvp-style). |
| `decision` | `"allow"`, `"prompt"`, `"forbidden"` | No (default `"allow"`) | Action when Codex requests to run a matching command. If multiple rules match, **most restrictive wins**: `forbidden > prompt > allow`. |
| `justification` | non-empty string | No | Human-readable reason; may surface in approval/rejection; for `forbidden`, include safer alternative when appropriate. |
| `match` | list of strings | No (default `[]`) | Inline examples Codex validates at rule-load time. |
| `not_match` | list of strings | No (default `[]`) | Inline negative examples validated at rule-load time. |

- Shell wrapping: `bash -lc`/`bash -c` and `zsh`/`sh` equivalents are specially handled. If the script is a linear chain of plain words joined only by `&&`, `||`, `;`, `|` (no variable expansion, `VAR=...`, `$FOO`, `*`, etc.), Codex parses/splits it with tree-sitter into individual commands and evaluates each rule (most restrictive result wins). With advanced shell features (redirection, substitutions, env assignments, wildcards, control flow, assignments), Codex does not split and treats whole invocation as `["bash","-lc","<script>"]` against rules.
- Test tool: `codex execpolicy check --pretty --rules ~/.codex/rules/default.rules -- gh pr view 7888 --json title,body,comments`; multiple `--rules` flags combine; output is JSON with strictest decision + matching rules/justifications.
- Admins can enforce restrictive `prefix_rule` entries from `requirements.toml`.
- Minimal real example (from docs):

```python
# Prompt before running commands with the prefix `gh pr view` outside the sandbox.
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

- No glob-scoped instruction rule files (`paths:` frontmatter) — cannot represent Claude Code `.claude/rules` or path-scoped skills/agents natively.
- No `alwaysApply`/agent-requested/manual rule metadata model; AGENTS.md is always loaded (subject to byte limit), skills are model/request-triggered.
- `.rules` is not an instruction format; do not conflate with Claude/OpenCode "rules" (permissions/tool policy).

---

## 4. Artifact kind 3 — Skills (`SKILL.md`)

### 4.1 Locations

| Skill Scope | Location | Notes |
|---|---|---|
| `REPO` | `$CWD/.agents/skills` | Current working directory where Codex launches. |
| `REPO` | `$CWD/../.agents/skills` … `$REPO_ROOT/.agents/skills` | Codex scans `.agents/skills` in **every directory** from cwd up to repository root. |
| `USER` | `$HOME/.agents/skills` | Personal skills across all repos. |
| `ADMIN` | `/etc/codex/skills` | Machine/container shared admin/system skills. |
| `SYSTEM` | Bundled with Codex by OpenAI | e.g. `skill-creator`, `skill-installer`; enabled by default; disable per-project via `[skills.bundled] enabled = false` in trusted `.codex/config.toml`. |
| Plugins | Bundled in plugin `skills/` | See kind 9. Standalone skills supported in ChatGPT desktop, Codex CLI, IDE extension; plugin skills also on ChatGPT web/mobile; **IDE extension does not support plugins**. |
| ChatGPT Desktop | `$CODEX_HOME/skills` is **not** a documented user skill path in fetched docs | Do not assume `~/.codex/skills` loads (UNVERIFIED; docs say `$HOME/.agents/skills`). |

Codex supports symlinked skill folders and follows the symlink target. If two skills share the same `name`, Codex does **not** merge them; both can appear in skill selectors. Source: https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills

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

- Skills build on the open Agent Skills standard (`agentskills.io`).
- **`SKILL.md` frontmatter** (YAML) requires `name` and `description`:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string | Yes | Skill name used for matching/selectors. Codex identifies custom agents by `name`; for skills, `name` is required. |
| `description` | string | Yes | Concise when-to-use/when-to-skip text. Starting in Codex CLI **0.176.0**, descriptions are **omitted from the model's initial skill list by default**; the list includes only names and locations unless `[features] omit_skill_descriptions = false`. The CLI skill picker shows this text when the skill has no short description (from `agents/openai.yaml` metadata). |

- No other `SKILL.md` fields are documented in the Codex build-skills table; unknown fields not covered. For portability, other harness-specific fields are not interpreted by Codex (UNVERIFIED for exact validator behavior).
- **`agents/openai.yaml`** (optional; "appearance and dependencies" / UI metadata, invocation policy, tool dependencies):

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
  - `interface` fields: `display_name`, `short_description`, `icon_small`, `icon_large`, `brand_color`, `default_prompt` (strings/paths).
  - `dependencies.tools[]`: `type` (`"mcp"`), `value` (tool/server name), `description`, `transport` (`"streamable_http"`), `url`.
  - Source: https://learn.chatgpt.com/docs/build-skills#optional-metadata

### 4.3 Minimal real examples (from docs)

```md
---
name: skill-name
description: Explain exactly when this skill should and should not trigger.
---

Skill instructions for ChatGPT or Codex to follow.
```

```md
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

- Explicit invocation: Codex CLI/IDE `$` mention (e.g. `$skill-creator`) or `/skills`; ChatGPT uses `@`. Implicit invocation by default when the model selects skill. `$skill-installer` installs curated skills.
- Progressive disclosure: model starts with initial list of skill names/locations (and descriptions only if 0.176+ default changed via feature flag); full `SKILL.md` loaded when selected; references/scripts read/run only as needed.
- Context budget for initial skill list: default **2% of model context window**; if context window unknown, **8,000 characters**; explicit `skills.max_context_tokens` positive integer capped at **10,000 tokens**. If over budget, Codex shortens descriptions first, then omits skills with a warning. Budget does **not** apply to `SKILL.md` after selection.
- Config controls:
  - `[skills]` `bundled.enabled` boolean default true; `include_instructions` boolean default true; `max_context_tokens` integer; `config` array of `{path?: absolute SKILL.md path, name?: exact skill name, enabled: boolean}` (exactly one selector per entry; if several match, last wins).
  - `[[skills.config]] path = "/path/to/skill/SKILL.md" enabled = false`, or `name = "..." enabled = false`.
  - `[features] omit_skill_descriptions = false` (in `build-skills` docs; note config-reference features table did not list this key in fetched excerpt — rely on build-skills doc).
- Codex detects skill changes automatically; restart Codex if an update doesn't appear.
- Source: https://learn.chatgpt.com/docs/build-skills , https://learn.chatgpt.com/docs/config-file/config-reference

### 4.5 Argument placeholders / dynamic context / limits

- **Not supported / not documented**: no `$ARGUMENTS`, `$1`, `{{args}}`, named placeholders, `` !`cmd` `` shell injection, `@path` import, or `allowed-tools`/`model` frontmatter is documented for Codex skills. Arguments and context are conveyed by the user's prompt and agent tool use; scripts run when the model chooses to invoke them under normal sandbox/approval policy.
- Context budget: 2% / max 10,000 tokens (above). No documented `SKILL.md` body size limit (UNVERIFIED). Codex's initial list only names+locations by default from 0.176.0.
- Source: https://learn.chatgpt.com/docs/build-skills

### 4.6 Not supported

- No `.claude/skills` or `.opencode/skills` auto-discovery; Codex scans `.agents/skills` (and `$HOME/.agents/skills`, `/etc/codex/skills`, plugin `skills/`).
- No argument substitution/templating, no skill invocation control beyond `agents/openai.yaml` `policy.allow_implicit_invocation` and config enable/disable.
- No automatic skill namespacing/prefix on same-name collision; both can appear.

---

## 5. Artifact kind 4 — Custom slash commands / prompt files / workflows

### 5.1 Custom Prompts — **deprecated**

- Status: **deprecated**; docs direct users to **skills** for reusable instructions that Codex can invoke explicitly or implicitly. Custom prompts require explicit invocation and live only in local Codex home, so they're not repository-shareable.
- Locations: `$CODEX_HOME/prompts/` (default `~/.codex/prompts/`). Only top-level `.md` files in that folder; subdirectories ignored; non-Markdown ignored. Docs examples: `~/.codex/prompts/draftpr.md`.
- Format: Markdown with YAML frontmatter; fields:
  - `description` (string, optional): shown under command name in popup.
  - `argument-hint` (string, optional): expected parameters hint, documented as `argument-hint: [FILES=<paths>] [PR_TITLE="<title>"]` or `KEY=<value>`.
- Placeholders:
  - `$1` through `$9`: positional args from space-separated arguments after command.
  - `$ARGUMENTS`: all arguments.
  - Named placeholders: uppercase names like `$FILE`, `$TICKET_ID` supplied as `KEY=value`; values with spaces quoted: `FOCUS="loading state"`.
  - `$$`: literal single `$`.
- Invocation: `/prompts:<name>` in CLI or IDE extension slash menu (e.g. `/prompts:draftpr FILES="src/pages/index.astro src/lib/api.ts" PR_TITLE="Add hero animation"`); expanded prompt sent as message. Metadata/placeholders resolved at next session start; restart Codex / open new chat after editing.
- Real example from docs:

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

- No shell command injection, `@path` import, or size limit documented for custom prompts (UNVERIFIED for hidden limits). Not repository-scoped/shareable. Source: https://learn.chatgpt.com/docs/custom-prompts

### 5.2 TUI presets (`/presets`)

- `/presets` saves a prompt or slash command in one of **ten numbered slots (`0`–`9`)**, stored in `config.toml`:
  - `tui.presets.<digit>.input` (string): prompt/slash command text, **up to 8,000 UTF-8 bytes** of nonempty text; **shell commands beginning with `!` are unsupported**.
  - `tui.presets.<digit>.label` (string, optional): name in picker/shortcut hints.
- Also can save current model/permissions/terminal title/status line as a preset via `s`. Global config only (`~/.codex/config.toml`), not repo-shared. No placeholder/frontmatter schema.
- Source: https://learn.chatgpt.com/docs/config-file/config-reference (`tui.presets.*`) , https://learn.chatgpt.com/docs/developer-commands?surface=cli#reuse-prompts-and-commands-with-presets

### 5.3 Skills as the supported replacement

- OpenAI points custom prompts → skills. Skills are directory-shareable (`.agents/skills`), can be implicit or explicit, carry supporting scripts/references, and support `agents/openai.yaml` metadata. See kind 3. Source: https://learn.chatgpt.com/docs/custom-prompts , https://learn.chatgpt.com/docs/build-skills

### 5.4 Workflows

- **Not supported as a distinct artifact kind in Codex CLI.** No `.codex/workflows/`, no workflow JS runtime, no workflow manifest. Parallel/multi-step work is expressed through:
  - `AGENTS.md` or skill instructions requesting delegation (subagent workflows),
  - prompts asking for parallel subagents,
  - built-in tools/commands (`/plan`, `/goal`, `/review`, `/subagents`, etc.),
  - feature flags `features.multi_agent = true` (default) and `[agents]` config,
  - hooks / external orchestrators via `codex exec` or Codex SDK/App Server (out of artifact scope).
- Built-in slash commands (not user-authored artifacts): `/init` (generate AGENTS.md), `/permissions`, `/mcp`, `/skills`, `/hooks`, `/plugins`, `/subagents`, `/agents`, `/memories`, `/import`, `/model`, `/plan`, `/goal`, `/review`, `/diff`, `/compact`, `/status`, `/debug-config`, `/presets`, etc. Source: https://learn.chatgpt.com/docs/developer-commands?surface=cli#built-in-slash-commands
- Minimal workflow-like example from docs (plain prompt instructing subagents, not a reusable artifact format):

```text
Review this branch with parallel subagents. Spawn one subagent for security risks, one for test gaps, and one for maintainability. Wait for all three, then summarize the findings by category with file references.
```

- Source: https://learn.chatgpt.com/docs/agent-configuration/subagents#triggering-subagent-workflows

### 5.5 Not supported

- No project-scoped custom prompt directory (custom prompts are global `$CODEX_HOME/prompts` only and deprecated).
- No Claude-style `$ARGUMENTS[N]`/named-declared argument frontmatter, shell-injection blocks in prompts/skills, `.claude/workflows/*.js`, or `/prompts:` local repo files.
- No arbitrary custom slash command registry file other than deprecated custom prompts and TUI presets.

---

## 6. Artifact kind 5 — Subagents / custom agents

### 6.1 Built-in agents & locations

- Built-in agents: `default` (general-purpose fallback), `worker` (implementation/fixes), `explorer` (read-heavy codebase exploration). Current local Codex releases enable subagent workflows by default (`features.multi_agent` default true; `[agents] enabled` default true). Use `/subagents` in CLI to inspect/switch active agent threads; `/agents` opens agent command center.
- Custom agents: standalone **TOML files** (not Markdown):
  - Personal: `~/.codex/agents/<name>.toml`
  - Project: `.codex/agents/<name>.toml` (project `.codex/` trusted only; untrusted projects skip project-local layers)
- Alternative role declaration in config: `[agents.<name>]` table with `description` (string) and `config_file` (string path to TOML config layer; relative paths resolve from config file declaring role). Scalar `[agents]` setting names are reserved and cannot be custom role names.
- Source: https://learn.chatgpt.com/docs/agent-configuration/subagents#custom-agents , https://learn.chatgpt.com/docs/config-file/config-reference (`agents.<name>.*`)

### 6.2 Standalone custom agent file schema (TOML)

Required fields: `name`, `description`, `developer_instructions`. `name` is the source of truth for agent identity; filename need not match (matching is convention). If a custom agent name matches a built-in (e.g. `explorer`), custom agent takes precedence.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string | Yes | Agent name Codex uses when spawning/referring. |
| `description` | string | Yes | Human-facing guidance for when Codex should use this agent. |
| `developer_instructions` | string (TOML multiline string) | Yes | Core instructions defining agent behavior. |
| `model` | string | No | Model override. If set, takes precedence over resolved model (explicit spawn > `[agents]` default > parent). |
| `model_reasoning_effort` | string (model-supported levels, e.g. `low`, `medium`, `high`, `xhigh`, `max`, `ultra`) | No | Reasoning effort override. If custom agent sets `model` but not effort, previously resolved effort is preserved; set explicitly if model doesn't support it. |
| `model_reasoning_summary` | `auto \| concise \| detailed \| none` | No | Reasoning summary detail. |
| `model_verbosity` | `low \| medium \| high` | No | Response verbosity (GPT-5 Responses API override). |
| `features.shell_tool`, `features.apps`, `features.plugins`, `features.memories`, `features.request_permissions_tool` | boolean | No | Set to `false` to reduce custom agent capabilities. Managed requirements still apply. |
| `skills.config` | array of `{path?, name?, enabled}` | No | Inherit parent skills but disable individual skills. |
| `skills.bundled.enabled` | boolean | No | Disable bundled skills for this agent. |
| `skills.include_instructions` | boolean | No | Set `false` to omit automatic skills instructions block. |

Not allowed to override in custom agent file: `sandbox_mode`, `approval_policy`, `model_provider`, `mcp_servers`, service tier — subagents inherit parent turn's sandbox/approval settings and parent's provider/MCP servers. A custom agent file **cannot create a separate read-only sandbox**; instructions can ask agent to avoid edits but permissions still inherited. Tool allowlists by name are **not** a field.

Source: https://learn.chatgpt.com/docs/agent-configuration/subagents#custom-agent-file-schema

### 6.3 Global `[agents]` config fields

| Field | Type | Default | Purpose |
|---|---|---|---|
| `agents.enabled` | boolean | `true` | Enable/disable multi-agent tools. |
| `agents.max_concurrent_threads_per_session` | number | unset (Codex chooses) | Max concurrent spawned-agent threads, excluding primary. Legacy alias `agents.max_threads`. |
| `agents.default_subagent_model` | string | unset | Default model for spawned agents; explicit spawn model overrides. |
| `agents.default_subagent_reasoning_effort` | string | unset | Default reasoning effort; explicit spawn effort overrides. |
| `agents.interrupt_message` | boolean | `true` | Record model-visible message when an agent turn is interrupted. |
| `agents.<name>.description` | string | — | Role guidance shown to Codex when choosing/spawning agent type. |
| `agents.<name>.config_file` | string path | — | TOML config layer for role; relative to config file declaring role. |

Source: https://learn.chatgpt.com/docs/agent-configuration/subagents#global-settings , https://learn.chatgpt.com/docs/config-file/config-reference

### 6.4 Minimal real examples (from docs)

`.codex/agents/pr-explorer.toml`:

```toml
name = "pr_explorer"
description = "Read-only codebase explorer for gathering evidence before changes are proposed."
model = "gpt-6-luna"
model_reasoning_effort = "high"
developer_instructions = """
Stay in exploration mode.
Do not edit files.
Trace the real execution path, cite files and symbols, and avoid proposing fixes unless the parent agent asks for them.
Prefer fast search and targeted file reads over broad scans.
"""
```

`.codex/agents/reviewer.toml`:

```toml
name = "reviewer"
description = "PR reviewer focused on correctness, security, and missing tests."
model = "gpt-6.2-sol"
model_reasoning_effort = "medium"
developer_instructions = """
Review code like an owner.
Do not edit files.
Prioritize correctness, security, behavior regressions, and missing test coverage.
Lead with concrete findings, include reproduction steps when possible, and avoid style-only comments unless they hide a real bug.
"""
```

Global config snippet:

```toml
[agents]
max_concurrent_threads_per_session = 8

[mcp_servers.openaiDeveloperDocs]
url = "https://developers.openai.com/mcp"
```

### 6.5 Model resolution, inheritance, limits

- Model/effort resolution order: explicit spawn value > relevant `[agents]` default > parent's value. If explicit spawn or `[agents]` default selects a model without effort, Codex uses that model's default effort. Custom agent file's `model`/`model_reasoning_effort` then takes precedence when set.
- Custom agent inherits parent's permissions, provider, MCP servers, and **skills** (can disable subset via `skills.config`), sandbox and approval settings (including mid-session `/permissions`, `--yolo` changes); cannot override those in file.
- Spawned subagent runs as agent thread; parent collects results into final response; concurrency cap and context/token costs apply.
- Source: https://learn.chatgpt.com/docs/agent-configuration/subagents

### 6.6 Not supported

- No Markdown/YAML custom agent files (Claude/OpenCode style). TOML only.
- No per-agent tool allowlist/denylist by tool name, no `permissionMode`, no custom hooks/MCP server tables, no agent memory config, no worktree isolation field, no background flag, no initial-prompt auto-submit, no explicit invocation handle like Claude `@agent-name` (delegation by prompt or explicit model tool call; inspect via `/subagents`).
- No custom agent "primary" mode: subagents spawn from main thread; `default`/`worker`/`explorer` built-ins.

---

## 7. Artifact kind 6 — MCP server configuration

### 7.1 Where configured

- Stored in `config.toml` at `[mcp_servers.<server-name>]`; user `~/.codex/config.toml` or project `.codex/config.toml` (trusted projects only; project config forbidden keys do not include `mcp_servers`, so project MCP servers are allowed; `environment_id` can choose remote executor). ChatGPT desktop, Codex CLI, and IDE extension share MCP config for same Codex host.
- Plugin-bundled servers: portable root `mcp.json` or compatibility `.mcp.json` (see kind 9); user policy under `[plugins."<plugin>@<marketplace>".mcp_servers.<server>]`.
- Source: https://learn.chatgpt.com/docs/extend/mcp , https://learn.chatgpt.com/docs/config-file/config-advanced#project-config-files-codexconfigtoml

### 7.2 `config.toml` schema (from config reference + MCP guide)

STDIO server fields:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `command` | string | Yes for stdio | Launcher command for MCP stdio server. |
| `args` | string[] | No | Arguments passed to command. |
| `env` | map<string,string> | No | Environment variables forwarded to MCP stdio server. |
| `env_vars` | array<string \| {name: string, source: "local"\|"remote"}> | No | Additional env vars to whitelist/forward; string entries default `source="local"`; `remote` only with executor-backed remote stdio. |
| `cwd` | string | No | Working directory for server process. |
| `environment_id` | string | No | Execution environment ID; default `local`; ID of configured executor runs stdio or connects HTTP there. |

Streamable HTTP server fields:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `url` | string | Yes for HTTP | Endpoint for MCP Streamable HTTP server. |
| `auth` | `"oauth"` (default) or `"chatgpt"` | No | Auth fallback after configured bearer tokens/authorization headers. `oauth` uses stored MCP OAuth credentials when available; `chatgpt` uses current ChatGPT session for trusted first-party ChatGPT origin then stored OAuth; both can connect unauthenticated if no credential resolves. |
| `oauth.client_id` | string | No | Pre-registered OAuth client ID. |
| `oauth.client_secret` | string | No | Client secret for token exchange; requires nonempty `client_id`; stored in config (keep file private, out of VCS). |
| `oauth.callback_url` | string | No | Server-specific OAuth callback URL. |
| `oauth.callback_port` | integer | No | Fixed OAuth callback listener port for server; overrides `mcp_oauth_callback_port`. |
| `bearer_token_env_var` | string | No | Env var sourcing bearer token for `Authorization` header. |
| `http_headers` | map<string,string> | No | Static headers on each request. |
| `http_headers_helper` | string (command) | No | Local command printing JSON object of header names/string values; local HTTP connections only; refreshed once on same-origin 401/403 if helper returns changed values; explicit bearer tokens/OAuth take precedence over helper `Authorization`. |
| `env_http_headers` | map<string,string> | No | Header name → env var name; value pulled from environment. |
| `scopes` | string[] | No | OAuth scopes to request at login. |
| `oauth_resource` | string | No | Optional RFC 8707 OAuth `resource` parameter at login. |

Common fields (both transports):

| Field | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | boolean | true (implied) | `false` disables server without removing config. |
| `required` | boolean | false | Require enabled server ready at startup. |
| `startup_readiness` | `"connection"` (default) or `"catalog"` | `connection` | Live connection establishes readiness (`catalog` accepts valid cached tool catalog; calls still require live connection). |
| `startup_timeout_sec` | number | 10 s | Startup timeout. |
| `startup_timeout_ms` | number | — | Alias for `startup_timeout_sec` in ms. |
| `tool_timeout_sec` | number | 60 s | Per-tool timeout. |
| `enabled_tools` | string[] | — | Allow list of exposed tool names. |
| `disabled_tools` | string[] | — | Deny list applied after `enabled_tools`. |
| `supports_parallel_tool_calls` | boolean | `false` | Mark every tool on server safe to run in parallel (enable only if server supports concurrent calls to all tools). |
| `tool_input_schema_max_bytes` | positive integer | **5,000 bytes** | Compact each ordinary MCP tool's input schema when over this UTF-8 byte size (also used by Code Mode type rendering). |
| `omit_tools_from` | array of `"direct"`\|`"deferred"`\|`"code_mode"` | — | Omit server's tools from selected model-facing surfaces (empty list clears inheritance). |
| `default_tools_approval_mode` | `"auto"` \| `"prompt"` \| `"writes"` \| `"approve"` | — | Default approval behavior for server's tools. `writes` prompts for tools not marked read-only. |
| `tools.<tool>.approval_mode` | same enum | — | Per-tool approval override. |
| `tools.<tool>.output_token_limit` | positive integer | — | Token budget for one tool's output before standard 20% serialization allowance. |

Global MCP keys: `mcp_optional_startup_grace_ms` (integer ms, default `1000`; `0` waits each server's `startup_timeout_sec`), `mcp_oauth_callback_port`, `mcp_oauth_callback_url`; feature `features.mcp_lazy_stdio_startup` (default true effectively — optional stdio servers can wait until first tool call if cached catalog exists).

Source: https://learn.chatgpt.com/docs/config-file/config-reference (`mcp_servers.*`), https://learn.chatgpt.com/docs/extend/mcp

### 7.3 Minimal real examples (from docs)

Stdio:

```toml
[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]
env_vars = ["LOCAL_TOKEN"]

[mcp_servers.context7.env]
MY_ENV_VAR = "MY_ENV_VALUE"
```

Remote with bearer env var + static header:

```toml
[mcp_servers.figma]
url = "https://mcp.figma.com/mcp"
bearer_token_env_var = "FIGMA_OAUTH_TOKEN"
http_headers = { "X-Figma-Region" = "us-east-1" }
```

HTTP with tool filters and approval overrides:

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

OAuth pre-registered client saved by `codex mcp add example --url ... --oauth-client-id my-client`:

```toml
[mcp_servers.example]
url = "https://mcp.example.com"

[mcp_servers.example.oauth]
client_id = "my-client"
callback_url = "http://127.0.0.1/callback"
```

### 7.4 CLI, naming, features, precedence

- CLI: `codex mcp add <name> --env VAR=VALUE -- <stdio command...>`; `codex mcp add example --url https://... [--oauth-client-id ... --oauth-client-secret ...]`; `codex mcp list`; `codex mcp login <name> [--no-browser] [--oauth-client-registration auto|dcr|cimd]`; `codex mcp --help`; TUI `/mcp [verbose]`. Example `codex mcp add context7 -- npx -y @upstash/context7-mcp`.
- Supported features: STDIO servers (env vars), Streamable HTTP servers (bearer token, OAuth incl CIMD & DCR, ChatGPT session auth for trusted first-party), server `instructions` read at initialization and used as server-wide guidance (keep first 512 chars self-contained). No SSE/WebSocket transport documented.
- Tool naming in hooks: MCP tools matched as `mcp__filesystem__read_file` / `mcp__filesystem__.*`; calls from code mode also hook-match. Source: https://learn.chatgpt.com/docs/hooks#matcher-patterns
- Plugin-provided MCP servers: launched from plugin; user config cannot set transport command but can set `enabled`, `default_tools_approval_mode`, `enabled_tools`, `disabled_tools`, per-tool `approval_mode` under `[plugins."sample@test".mcp_servers.sample]`. Plugin HTTP OAuth manifest uses camelCase `clientId`, `callbackUrl`, `callbackPort` in `.mcp.json`.
- Precedence: config layers as in section 9; project `.codex/config.toml` can define `mcp_servers`; plugin servers via manifest; duplicate server names resolved by config layer precedence (closest project overrides; table keys replaced/merged per TOML layer behavior). Server tables under config are values of `mcp_servers` key; project config closest-to-cwd wins on conflicts. Source: https://learn.chatgpt.com/docs/config-file/config-basic#configuration-precedence

### 7.5 Not supported / caveats

- Streamable HTTP and stdio only per docs; SSE/WebSocket not documented.
- Static headers and `http_headers_helper` are local; `env_http_headers` maps env var names; no generic `${VAR}` substitution documented inside `config.toml` URLs (except helper output / shell command strings). Use `bearer_token_env_var`/`env_http_headers`/`env_vars`.
- No config-level `alwaysLoad`, MCP skills catalog, or MCP prompts-as-commands documented in fetched Codex docs (MCP server can expose tools/resources/prompts; customization overview lists resources/prompts/tools as capabilities, but no slash-command exposure is documented). Marked not documented.
- OAuth client secret stored in `config.toml`; docs warn treat file sensitive/out of VCS.

---

## 8. Artifact kind 7 — Hooks

### 8.1 Status & locations

Hooks are enabled by default; config feature `[features] hooks = true` (default true; deprecated alias `codex_hooks` still works). Disable with `[features] hooks = false`; admins can force off in `requirements.toml`. Hooks are described as an extensibility framework for scripts/MCP tools during agentic loop.

| Scope | `hooks.json` location |
|---|---|
| System (macOS/Linux) | `/etc/codex/hooks.json` |
| System (Windows) | `%ProgramData%\OpenAI\Codex\hooks.json` |
| User | `$CODEX_HOME/hooks.json` (default `~/.codex/hooks.json`) |
| Trusted project | `.codex/hooks.json` (walked root → cwd; trusted layers only; in linked git worktree can read main checkout's corresponding dir) |
| Inline | `[hooks]` tables in `config.toml` at any active layer (system, user, project) |
| Plugins | `hooks/hooks.json` by default or manifest `extensions.com.openai.hooks` / legacy `.codex-plugin/plugin.json` `hooks` field (see kind 9) |
| Managed | `[hooks]` in `requirements.toml`; `allow_managed_hooks_only = true` can ignore user/project/session/plugin hooks while keeping admin managed hooks. |

- Matching hooks from multiple files all run. Multiple matching command hooks for same event launch concurrently. If layer has both `hooks.json` and inline `[hooks]`, Codex loads both and warns at startup; prefer one per layer. Same command registered in two files can run twice.
- **Trust review**: non-managed hooks must be reviewed and trusted before running; trust is recorded against hook definition hash, so new/changed hooks are skipped until trusted. Use `/hooks` in CLI to inspect sources, review/trust, disable individual non-managed hooks. `--dangerously-bypass-hook-trust` skips persisted trust for one invocation. Managed hooks (system, MDM, cloud, `requirements.toml`) are trusted by policy and can't be disabled from user hook browser.
- Source: https://learn.chatgpt.com/docs/hooks#where-codex-looks-for-hooks , #review-and-trust-hooks

### 8.2 Config shape & handler fields

Three levels: event → matcher group `{ matcher?, hooks: [handler] }` → handler. JSON file has optional top-level `description` string. Inline TOML equivalent uses `[[hooks.<Event>]] matcher = "..."` and `[[hooks.<Event>.hooks]] type = "command" ...`.

Common handler fields:
- `type`: `"command"` or `"mcp_tool"` are supported. `prompt` and `agent` handlers are **parsed but skipped** (not executed).
- `timeout`: seconds. Default **600 s** for most hooks; `SessionEnd` and `Interrupt` default **1 s**, max **3 s**.
- `statusMessage`: optional spinner text.
- `additionalContextLimit`: approximate per-handler token threshold for saving oversized `additionalContext` to disk and showing preview; default **2500**; `0` passes full context directly (dangerous for context window).
- `async`: boolean, default `false`; runs command hook in background without delaying triggering op; `SessionEnd` always synchronous; background hooks can't block/approve/rewrite; up to **8** background hooks concurrently per session; `Interrupt` hooks use a 1-second default and 3-second maximum, including when run in the background.
- `commandWindows` (or TOML `command_windows` / `commandWindows`): Windows-only command override.

Command handler fields:
- `type`: `"command"` (required)
- `command`: string (required) — shell command run with session `cwd`; for repo-local hooks prefer resolving git root (`$(git rev-parse --show-toplevel)/.codex/...`) since Codex may start from subdirectory.
- `timeout`, `statusMessage`, `async`, `additionalContextLimit`, `commandWindows` as above.

MCP tool hook fields:
- `type`: `"mcp_tool"` (required)
- `server`: string (required) — already-connected MCP server name.
- `tool`: string (required) — tool exposed by server.
- `input`: JSON object of argument templates, default `{}`; `${field.nested}` reads dotted field from hook event; whole-value placeholder keeps JSON type, embedded placeholder rendered as text, objects/arrays expanded recursively (example `{"path":"${tool_input.file_path}","count":"${tool_input.count}"}`).
- `timeout` (default 600 s), `statusMessage`.
- Runs synchronously; does not request tool approval or trigger other hooks; uses existing MCP connection (doesn't start/reconnect); shorter of hook/server timeout; `SessionEnd` does not support MCP tool hooks; `SessionStart` may run before server ready (doesn't block session); tool error/missing server/tool does not block unless tool returns blocking decision.

Source: https://learn.chatgpt.com/docs/hooks#config-shape , #mcp-tool-hooks , #run-hooks-in-the-background

### 8.3 Events and matcher coverage

Events (14): `SessionStart`, `SessionEnd`, `SubagentStart`, `SubagentStop`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreModelRequest`, `PostModelRequest`, `PreCompact`, `PostCompact`, `UserPromptSubmit`, `Stop`, `Interrupt`.

Timing summary: during, a turn: `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreCompact`, `PostCompact`, `UserPromptSubmit`, `SubagentStop`, `Stop`; each model request attempt: `PreModelRequest`, `PostModelRequest`; interrupt active turn: `Interrupt` (not subagents); session/subagent start: `SessionStart`, `SubagentStart`; main thread end: `SessionEnd` (not subagents).

Matcher patterns:
- `matcher` is a **regex string**. `"*"`, `""`, or omitted matches every occurrence of supported event.
- Only some events honor matcher:

| Event | Matcher filters |
|---|---|
| `PermissionRequest`, `PreToolUse`, `PostToolUse` | tool name; supports `Bash`, `apply_patch` (also matches `Edit`/`Write`), MCP names (`mcp__filesystem__read_file`), other local function tools (`update_plan`, `spawn_agent` also matches `Agent`); examples `^Bash$`, an `Edit`-or-`Write` alternation, and `mcp__filesystem__.*`. |
| `PreCompact`, `PostCompact` | trigger: `manual` or `auto` |
| `SessionEnd` | end reason: currently only `other` |
| `SessionStart` | source: `startup`, `resume`, `clear`, `compact`, `fork` |
| `SubagentStart`, `SubagentStop` | subagent type |
| `PreModelRequest`, `PostModelRequest`, `UserPromptSubmit`, `Stop`, `Interrupt` | **matcher not supported** (PreModel/PostModel run for every model request attempt; any configured matcher ignored on UserPromptSubmit/Stop/Interrupt). |

- Tool coverage: shell commands (match as `Bash`), unified exec `exec_command` (match as `Bash`; later `write_stdin` poll can deliver original command's PostToolUse), `apply_patch` (match `apply_patch`/`Edit`/`Write`; input still reports `tool_name:"apply_patch"`), MCP tools called by model (including from Code Mode), other local function tools. **Not covered**: direct MCP Apps calls, hosted tools such as `WebSearch`, some specialized tool paths opting out. Docs call tool hooks a useful guardrail, not complete enforcement boundary.
- Source: https://learn.chatgpt.com/docs/hooks#matcher-patterns , #tool-coverage , https://learn.chatgpt.com/docs/config-file/config-reference (`hooks.<Event>` list)

### 8.4 Input / output contract

- Command hooks receive one JSON object on stdin. Common inputs: `session_id` (subagent hooks use parent session id), `transcript_path` (string|null; not stable interface), `cwd`, `hook_event_name`, `model` (Codex-specific active model slug). Turn-scoped hooks include `turn_id` (Codex extension). `SessionStart`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `UserPromptSubmit`, `SubagentStart`, `SubagentStop`, `Stop`, `Interrupt` also include `permission_mode`: `default`, `acceptEdits`, `plan`, `dontAsk`, or `bypassPermissions`.
- Event-specific input includes e.g. PreToolUse/PermissionRequest/PostToolUse: `tool_name`, `tool_input`, `tool_use_id` (Pre/Post), `tool_response` (Post); `tool_input.command` for Bash/apply_patch; `tool_input.description` may exist for PermissionRequest.
- Exit 0 with no output = success, continue. Exit 2 + reason on stderr can block/feedback on blocking events (see events below). JSON on stdout controls results.
- Common output fields: `continue` (bool), `stopReason` (string), `systemMessage` (string, shown as warning), `suppressOutput` (parsed not implemented). `SessionStart`, `PreCompact`, `PostCompact`, `UserPromptSubmit`, `SubagentStop`, `Stop` support shared fields; `SubagentStart` accepts same shape for `systemMessage`/context but `continue:false` doesn't stop subagent. PreToolUse/PermissionRequest support `systemMessage` only of the common fields (others marked failed + call continues); PostToolUse supports `systemMessage`, `continue:false`, `stopReason` (`suppressOutput` not supported).
- Event decision shapes:
  - **PreToolUse**: `hookSpecificOutput: {hookEventName:"PreToolUse", permissionDecision:"deny"|"allow", permissionDecisionReason?, additionalContext?, updatedInput?}`; legacy `{decision:"block", reason}` accepted; exit 2 + stderr blocks. `permissionDecision:"allow"` + `updatedInput` rewrites input (String `command` for Bash/apply_patch; replacement arguments object for MCP/other local function tools). `permissionDecision:"ask"`, legacy `decision:"approve"`, `continue:false`, `stopReason`, `suppressOutput` parsed but **not supported yet** (hook run marked failed, error reported, tool call continues).
  - **PermissionRequest**: `hookSpecificOutput: {hookEventName:"PermissionRequest", decision:{behavior:"allow"}}` or `{behavior:"deny", message}`. Any deny wins; otherwise allow skips approval prompt; no decision → normal approval flow. `updatedInput`, `updatedPermissions`, `interrupt` reserved/fail closed. Doesn't run for commands needing no approval.
  - **PostToolUse**: can't undo already-run tool side effects; `{decision:"block", reason, hookSpecificOutput:{hookEventName:"PostToolUse", additionalContext}}` replaces tool result with feedback and continues model; exit 2 + stderr also feedback; `continue:false` stops processing original result. `updatedMCPToolOutput`, `suppressOutput` parsed not supported.
- Large output: default each model-visible hook-output message limited to ~**2,500 tokens**; oversized output saved under `<temp_dir>/hook_outputs/<session_id>/<uuid>.txt`, model receives head-and-tail preview + path. Applies only to `additionalContext` (not tool feedback/continuation prompts). `additionalContextLimit` per handler adjusts threshold.
- Background hook (`async:true`) output delivered at next safe point; can add `additionalContext`/surface `systemMessage`; cannot block/approve/rewrite/control triggering op.
- Hook prompt/agent handlers: config reference says `hooks.<Event>[].hooks` command and MCP tool supported while "prompt and agent hook handlers are parsed but skipped".
- Source: https://learn.chatgpt.com/docs/hooks#common-input-fields , #common-output-fields , #large-hook-output , event sections (lines for PreToolUse, PermissionRequest, PostToolUse) on same page

### 8.5 Minimal real example (from docs)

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

- Handler types `prompt` and `agent` are parsed but skipped; no HTTP hook type documented. Only `command` and `mcp_tool`.
- Non-managed hooks require trust; no per-hook enable/disable JSON key documented beyond `/hooks` UI and feature flag `features.hooks=false`.
- Default timeouts 600 s; SessionEnd/Interrupt 1 s default, max 3 s. Up to 8 background hooks concurrent. additionalContext default spill threshold ~2,500 tokens (configurable).
- **Enterprise/cloud limitation**: plugin hooks are not supported in ChatGPT tasks coordinated in the cloud; Work Cloud with local computer access supports only admin-defined MCP hooks configured in Agent Security for cloud orchestration (command hooks, local config hooks, and plugin hooks are unsupported with cloud orchestration; local-only threads support existing hooks). Source: https://learn.chatgpt.com/docs/plugins , https://learn.chatgpt.com/docs/hooks#managed-hooks-from-requirementstoml
- Plugin-bundled hooks are non-managed → skipped until user trusts current hook definition; installing/enabling plugin doesn't auto-trust hooks. Source: https://developers.openai.com/plugins/build/plugins#bundled-mcp-servers-and-lifecycle-hooks

---

## 9. Artifact kind 8 — Permissions & settings

### 9.1 Config files & precedence

- Format: **TOML** (`config.toml`). Schema comment `#:schema https://developers.openai.com/codex/config-schema.json` documented at top of config reference.
- Locations:
  - User: `~/.codex/config.toml` (or `$CODEX_HOME/config.toml`)
  - Project: `.codex/config.toml` in repo/subfolders; Codex walks project root → cwd and loads every `.codex/config.toml`; closest to cwd wins on conflicting keys. **Trusted projects only**; untrusted project skips all project `.codex/` layers including config, hooks, rules.
  - Profile files: `~/.codex/<profile-name>.config.toml` (or `$CODEX_HOME/...`) selected with `--profile profile-name`; top-level keys, not `[profiles.<name>]`. Profile names letters/numbers/hyphens/underscores. Since Codex 0.134.0, `--profile` no longer reads `[profiles.profile-name]` from `config.toml`, and top-level `profile = "..."` selector is no longer supported.
  - System: `/etc/codex/config.toml` on Unix (if present)
  - Cloud-managed `config.toml` defaults (signed-in workspace)
  - Managed enforced constraints: `requirements.toml` (separate from defaults; e.g. `allowed_approval_policies`, `allowed_approvals_reviewers`, `allowed_sandbox_modes`, `allowed_permission_profiles`, `default_permissions`, `[features] hooks`, `allow_managed_hooks_only`, etc.).
- Precedence (highest first):
  1. CLI flags and `--config`/`-c` overrides (values parsed as TOML, dot notation supported)
  2. Project `.codex/config.toml` files, project root → cwd (closest wins; trusted only)
  3. Profile file selected with `--profile`
  4. User `~/.codex/config.toml`
  5. Cloud-managed `config.toml` defaults
  6. System `/etc/codex/config.toml`
  7. Built-in defaults
- Project config forbidden keys (ignored with startup warning): `openai_base_url`, `chatgpt_base_url`, `apps_mcp_product_sku`, `model_provider`, `model_providers`, `notify`, `profile`, `profiles`, `experimental_realtime_ws_base_url`, `otel`. Relative paths inside project config (e.g. `model_instructions_file`) resolve relative to the `.codex/` folder containing that `config.toml`.
- `requirements.toml` constraints are enforced on top of config; chat desktop/local-access policy precedence details differ (see docs).
- Source: https://learn.chatgpt.com/docs/config-file/config-basic , https://learn.chatgpt.com/docs/config-file/config-advanced , https://learn.chatgpt.com/docs/config-file/config-reference

### 9.2 Approval policy, sandbox, permission profiles

- `approval_policy` type: `"on-request" | "never" | { granular = { sandbox_approval: bool, rules: bool, mcp_elicitations: bool, request_permissions: bool, skill_approval: bool } }`. `"untrusted"` is unsupported/retired; `"on-failure"` deprecated (use `on-request` interactive, `never` non-interactive). Granular policy allows/auto-rejects individual prompt categories.
- `approvals_reviewer`: `"user"` (manual review) or `"auto_review"` (Auto-review for eligible interactive approval requests under `on-request` or granular policies). CLI uses `user` unless config/policy overrides; desktop defaults to `auto_review` unless setting/policy applies. `auto_review.policy`: Markdown string replacing default Auto-review policy (managed `guardian_policy_config` takes precedence; blank ignored).
- `sandbox_mode`: `"read-only" | "workspace-write" | "danger-full-access"` (filesystem/network access during command execution). In `workspace-write`, some environments keep `.git/`, `.agents/`, `.codex/`, `.aws/` read-only even when workspace writable. Disable sandboxing entirely only if environment already isolates processes.
- `[sandbox_workspace_write]` fields: `writable_roots` string[] (additional writable roots), `network_access` boolean (outbound network inside workspace-write; default false), `exclude_tmpdir_env_var` boolean, `exclude_slash_tmp` boolean. `[sandbox_workspace_write]` / `sandbox_mode` are the older system; **do not compose with `default_permissions`/`[permissions]`** — if `sandbox_mode` appears in any loaded config, CLI `--sandbox`, or selected profile, Codex uses older sandbox settings and ignores `default_permissions` (managed `allowed_permission_profiles` exception).
- **Beta permission profiles** (under active development; may change): built-ins `:read-only`, `:workspace`, `:danger-full-access`; select with top-level `default_permissions = "<name>"` matching `[permissions.<name>]` or built-in. Profile fields:
  - `description` string
  - `extends` string (built-in `:read-only`/`:workspace` or another named profile; cannot extend `:danger-full-access`; rejects unknown parents/cycles)
  - `[permissions.<name>.workspace_roots]` table of `"<path>" = true|false` (enabled roots receive `:workspace_roots` rules; false inactive)
  - `[permissions.<name>.filesystem]` table: `glob_scan_max_depth` number optional; `"<path>" = "read"|"write"|"deny"`; nested `[permissions.<name>.filesystem."<path>"]` table of `"<subpath>" = "read"|"write"|"deny"` (subpaths relative descendants; `.` = base path; no `.`/`..` components). `deny` wins over equally specific `write`/`read`; more specific overrides broader; `deny` can carve out subpaths. Supported path forms: `:root`, `:minimal`, `:workspace_roots`, `:tmpdir`, `:slash_tmp`, `/absolute/path`, `~/path`.
  - `[permissions.<name>.network]`: `enabled` boolean (default false; does not start proxy), `domains` table `"<pattern>" = "allow"|"deny"` (exact hosts, `*.example.com` subdomains only, `**.example.com` apex+subdomains, `*` allow-only global wildcard; active only when network proxy active), `unix_sockets` table `"<abs path>" = "allow"|"deny"`, `proxy_url` (default `http://127.0.0.1:3128`), `enable_socks5` (default true), `socks_url` (default `http://127.0.0.1:8081`), `enable_socks5_udp`, `allow_upstream_proxy`, `allow_local_binding` (default false), `dangerously_allow_non_loopback_proxy`, `dangerously_allow_all_unix_sockets`.
  - Network domain rules require `[features] network_proxy = true` (or managed `[experimental_network]` requirements); without proxy, `network.enabled = true` gives direct unrestricted network.
- Source: https://learn.chatgpt.com/docs/permissions , https://learn.chatgpt.com/docs/config-file/config-advanced#approval-policies-and-sandbox-modes , https://learn.chatgpt.com/docs/config-file/config-reference

### 9.3 Other config keys relevant to artifacts

| Key | Type | Meaning |
|---|---|---|
| `model` | string | Model to use (e.g. `gpt-6.2-sol`). |
| `review_model` | string | Optional model override used by `/review` (default current session model). |
| `model_provider` | string | Provider id from `model_providers`; default `openai`. |
| `openai_base_url` | string | Base URL override for built-in `openai` provider. |
| `model_reasoning_effort` | string | Model-supported effort: `low`, `medium`, `high`, `xhigh`, `max`, `ultra` (availability depends on model/client). |
| `plan_mode_reasoning_effort` | string | Plan-mode-specific reasoning override. |
| `model_reasoning_summary` | `auto\|concise\|detailed\|none` | Reasoning summary detail or disable. |
| `model_verbosity` | `low\|medium\|high` | GPT-5 Responses API verbosity override. |
| `model_context_window` | number | Context window token override. |
| `model_auto_compact_token_limit` | number | Token threshold for automatic history compaction. |
| `personality` | `none\|friendly\|pragmatic` | Deprecated; `none` omits built-in Personality section; `friendly`/`pragmatic` no longer select style. |
| `developer_instructions` | string | Extra developer instructions injected into session. |
| `model_instructions_file` | string path | Replacement for built-in instructions instead of AGENTS.md. |
| `project_root_markers` | string[] | Project root marker filenames. |
| `project_doc_max_bytes` | number | Max bytes read for AGENTS.md instructions. |
| `project_doc_fallback_filenames` | string[] | Additional filenames tried when AGENTS.md absent. |
| `notify` | string[] | Command invoked for notifications; receives JSON payload from Codex (user-level only; forbidden in project config). |
| `shell_environment_policy` | table | `inherit` (`all\|core\|none`), `ignore_default_excludes` bool, `filters` map pattern→`exclude`/`include`, legacy `exclude`/`include_only` arrays, `set` map, `experimental_use_profile` bool. |
| `features.*` | booleans/tables | Feature flags: `apps` (true), `goals` (true), `hooks` (true), `fast_mode` (true), `memories` (false), `multi_agent` (true), `remote_plugin` (true), `shell_snapshot` (true), `shell_tool` (true), `unified_exec` (true), `network_proxy`, `mcp_lazy_stdio_startup`, `prefer_mxc`, etc.; deprecated `web_search`/`web_search_cached`/`web_search_request` legacy toggles. |
| `web_search` | `cached\|indexed\|live\|disabled` | Web search mode (default `cached`; live with full access/yolo). |
| `skills.*` | table | `bundled.enabled`, `include_instructions`, `max_context_tokens`, `config[]`. |
| `mcp_servers.*` | table | See kind 6. |
| `hooks.*` | table/array | Inline hooks (kind 7). |
| `agents.*` | table | Multi-agent settings/custom roles (kind 5). |
| `marketplaces.*`, `plugins.*` | tables | Plugin marketplaces and enable/tool policy (kind 9). |
| `tui.presets.<digit>.input/label` | string | TUI presets (kind 4). |
| `tui.keymap.<context>.<action>` | string/string[]/empty list | TUI keybindings; empty list unbinds. |
| `desktop.custom_file_handlers.<id>.*` | table | Desktop "Open in" custom file handlers. |
| `otel.*` | table | OpenTelemetry logs/metrics config; `exporter` none/otlp-http/otlp-grpc. |

Full key list with types: https://learn.chatgpt.com/docs/config-file/config-reference . Note `developer_instructions`, `project_doc_*`, `features`, `skills`, `mcp_servers`, `hooks`, `agents`, `marketplaces`, `plugins`, `tui`, `otel` etc. Source for common flags: https://learn.chatgpt.com/docs/config-file/config-basic#feature-flags

### 9.4 Minimal real example (from docs)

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

(Older sandbox style:)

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

### 9.5 Not supported / caveats

- `approval_policy = "untrusted"` retired/unsupported; `on-failure` deprecated; `personality` deprecated compatibility setting (friendly/pragmatic no longer select styles).
- Permission profiles are **Beta** and don't compose with `sandbox_mode`/`sandbox_workspace_write`; enabling network proxy is separate from `network.enabled`.
- Project config cannot set credential/provider/profile/notify/telemetry keys (list in 9.1); untrusted projects skip project `.codex/`.
- No per-tool `allow`/`ask`/`deny` rule strings or skills `allowed-tools` fields in Codex; enforcement via sandbox, approvals, execpolicy `.rules`, MCP approval modes, permission profiles, and hooks. Sandbox protected paths `.git/`, `.agents/`, `.codex/`, `.aws/`.
- Source: https://learn.chatgpt.com/docs/config-file/config-reference , https://learn.chatgpt.com/docs/agent-approvals-security (linked), https://learn.chatgpt.com/docs/permissions

---

## 10. Artifact kind 9 — Plugins / extension bundles & marketplaces

Codex's plugin format is in transition between two layouts (docs as of 2026-12-17):

1. **Portable Agent Plugins package**: root `plugin.json` declaring `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`; fixed `skills/` directory and root `mcp.json`; OpenAI-specific settings under `extensions.com.openai`.
2. **Codex compatibility layout** (current `@plugin-creator` scaffold): `.codex-plugin/plugin.json` plus optional `.mcp.json`, `.app.json`, `skills/`, `hooks/`, `scripts/`, `assets/`. Existing `.codex-plugin/plugin.json` files remain supported as compatibility fallback. When `extensions.com.openai` is an object in root `plugin.json`, it replaces the `.codex-plugin/plugin.json` overlay as source of OpenAI-specific settings (not merged); root identity and portable components remain canonical. OpenAI also "accepts legacy and Claude-compatible manifests" (exact compatibility mapping not enumerated in fetched docs — UNVERIFIED).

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

Minimal `plugin.json` (from docs):

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "my-first-plugin",
  "version": "1.0.0",
  "description": "Reusable greeting workflow"
}
```

Portable manifest with OpenAI overlay (from docs):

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

### 10.2 Codex compatibility `.codex-plugin/plugin.json` fields

Example from submission docs (abridged presentation/review; full example at source):

```json
{
  "name": "acme-notes",
  "version": "1.0.0",
  "description": "Search and summarize notes from your Acme workspace.",
  "author": {
    "name": "Acme",
    "email": "support@example.com",
    "url": "https://example.com"
  },
  "homepage": "https://example.com/notes",
  "repository": "https://github.com/example/acme-notes",
  "license": "MIT",
  "keywords": ["notes", "search", "productivity"],
  "skills": "./skills/",
  "mcpServers": "./.mcp.json",
  "interface": {
    "displayName": "Acme Notes",
    "shortDescription": "Find and summarize your notes",
    "longDescription": "Search notes in your Acme workspace, open matching notes, and summarize decisions with links to the source.",
    "developerName": "Acme",
    "category": "Productivity",
    "capabilities": ["Search notes", "Read notes"],
    "websiteURL": "https://example.com/notes",
    "supportURL": "https://example.com/support",
    "privacyPolicyURL": "https://example.com/privacy",
    "termsOfServiceURL": "https://example.com/terms",
    "defaultPrompt": ["Find my notes about the launch."],
    "brandColor": "#2357C6",
    "composerIcon": "./assets/icon.png",
    "logo": "./assets/logo.png"
  },
  "extensions": {
    "com.openai": {
      "onboardingSkill": "./skills/get-started/SKILL.md"
    }
  }
}
```

| Field | Type | Requirement | Meaning |
|---|---|---|---|
| `$schema` | string URL | Required for Agent Plugins; **omit for Codex** standalone compatibility manifest | `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`. |
| `name` | string ≤64 chars | Required | Stable identifier; lowercase letters/numbers/single hyphens for submissions; package identity. |
| `version` | string | Required for Codex; optional portable schema | Release version (e.g. `1.0.0`). |
| `description` | string ≤4000 chars | Required for Codex; optional portable | Package summary. |
| `author` | `{name: string ≤120 (required for Codex), email?: string ≤320, url?: HTTPS ≤2048}` | Required for Codex; optional portable | Publisher. |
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
| `interface.composerIcon`, `composerIconDark`, `logo`, `logoDark` | relative paths | `composerIcon`/`logo` required for Codex; primary icon for submission | Presentation images. |
| `extensions.com.openai.onboardingSkill` | path to packaged `SKILL.md` | Optional | Skill invoked when user runs setup after install. |
| `extensions.com.openai.apps` | path (e.g. `./.app.json`) | Optional | Registered MCP server mappings only. |
| `extensions.com.openai.hooks` | path, path[], inline hooks object, or array of inline objects | Optional | Overrides default `hooks/hooks.json` discovery (explicit value **replaces** default, not adds). |
| `extensions.com.openai.review`, `.publication`, `.id` | object/string | Optional/dashboard | Review/publication metadata and managed catalog identity. |

Portable root metadata fields are same names/types as above; OpenAI-specific root fields (`interface`, etc.) move under `extensions.com.openai` for portable packages. Portable `plugin.json` and `mcp.json` fixed paths; `skills`/`mcpServers` declarations in inline extension or compatibility overlay cannot replace/disable/add to portable components (they apply only to packages without recognized portable root manifest).

Source: https://developers.openai.com/plugins/deploy/submission#manifest-fields , https://developers.openai.com/plugins/build/plugins

### 10.3 Bundled MCP servers, hooks, app mappings

- **Portable MCP** (`mcp.json` root, Agent Plugins MCP schema `https://agent-plugins.org/schemas/1.0.0/mcp.schema.json`):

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

  - Portable server `type` declared (`streamable-http`); `extensions.com.openai.auth.type`: `"none"` (no sign-in), `"oauth"` (OAuth required), `"mixed"` (anonymous + OAuth), or `"api_key"` with `headerScheme: "bearer"|"basic"|"custom_header"` (custom_header requires `headerName`; `Host` disallowed). OAuth config: `authorizationUrl`, `tokenUrl`, `registrationUrl` (required for DCR), `client` `{mode: "provided"|"dcr"|"cimd", clientId?, tokenEndpointAuthMethod?}` plus optional `authorizationServerBase`, `resource`, `baseScopes`, `defaultScopes`, `oidcEnabled`, `oidcConfigurationUrl`, `oidcUserinfoEndpoint`, `oidcScopesSupported`; absolute HTTPS URLs without credentials/fragments; field names case-sensitive. Public remote MCP submissions don't support API keys/fixed bearer tokens.
  - **Codex compatibility MCP** at `.mcp.json` root: no Agent Plugins schema; `mcpServers.<name>` with `type` (e.g. `"http"`), `url`, `oauth: {clientId, callbackUrl, callbackPort}` camelCase for plugin manifests. `.mcp.json` starts empty `mcpServers: {}` in scaffold.
- **Hooks**: default discovery `hooks/hooks.json` at plugin root when OpenAI extension/compat manifest doesn't define `hooks`; explicit `extensions.com.openai.hooks` replaces default-file discovery. Same event schema as regular hooks. Plugin hook processes receive env `PLUGIN_ROOT`, `PLUGIN_DATA`, plus compatibility `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA`. Non-managed hooks require trust review. Lifecycle hooks supported for plugins installed manually in Codex desktop; plugins with hooks aren't eligible for public plugin directory; installing on web doesn't deploy hook scripts (scripts must exist in execution environment; admins can deploy via MDM).
- **Apps**: `.app.json` holds registered MCP server mappings (empty `apps: {}` in scaffold); `extensions.com.openai.apps` points to it.
- Plugin hooks **not supported** in ChatGPT cloud-coordinated tasks; Work Cloud with local access supports only admin-defined MCP hooks configured in Agent Security (command/local-config/plugin hooks unsupported with cloud orchestration). Source: https://learn.chatgpt.com/docs/plugins , https://developers.openai.com/plugins/build/plugins

### 10.4 Marketplaces & installing/enabling

- Marketplace files: repo marketplace `$REPO_ROOT/.agents/plugins/marketplace.json`; personal `~/.agents/plugins/marketplace.json`; legacy-compatible `$REPO_ROOT/.claude-plugin/marketplace.json`. Installed plugins cached under `~/.codex/plugins/cache/$MARKETPLACE_NAME/$PLUGIN_NAME/$VERSION/` (local plugins `$VERSION = local`); loaded from cache copy, not directly from marketplace entry.
- Marketplace format (from docs example):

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

  - Top-level `name`, optional `interface.displayName`; `plugins[]` entries with `name`, `source`, `policy.installation`, `policy.authentication`, `category` (always include per docs).
  - `source`: local `{source:"local", path:"./..."}` or plain string `"./plugins/my-plugin"` (path relative to marketplace root, starts `./`, stays inside root); Git-backed `{source:"url", url, ref?/sha?}` at repo root or `{source:"git-subdir", url, path, ref?/sha?}`; npm `{source:"npm", package, version?, registry?}` (package required, version optional range/tag, registry HTTPS without creds/query/fragment, npm CLI must be installed). Unresolvable entry skipped rather than failing marketplace.
  - `policy.installation` values such as `AVAILABLE`, `INSTALLED_BY_DEFAULT`, `NOT_AVAILABLE`; `policy.authentication` decides auth on install vs first use.
- Enable/disable plugin via config `.codex/config.toml` (or user/system/cloud config):

```toml
[plugins."my-plugin@local-repo"]
enabled = true
```

  - Config keys: `[marketplaces.<name>]` `source_type = "git" | "local"`, `source` (Git repo location or local marketplace root dir with `.agents/plugins/marketplace.json`), `ref?` (branch/tag/commit for Git), `sparse_paths?` array; `plugins._default.enabled` boolean; `plugins.<plugin>.enabled` boolean keyed `plugin-name@marketplace-name` (local-marketplace plugin; trusted project can override user/cloud/system defaults; doesn't override workspace-managed enabled state); `plugins.<plugin>.mcp_servers.<server>.{enabled, default_tools_approval_mode, enabled_tools, disabled_tools, tools.<tool>.approval_mode}`.
  - For project config, quote key: `[plugins."my-plugin@local-repo"]`.
- CLI: `codex plugin marketplace add owner/repo [--ref main]` / `codex plugin marketplace add https://github.com/example/plugins.git --sparse .agents/plugins` / `codex plugin marketplace add ./local-marketplace-root`; `codex plugin marketplace list|upgrade [name]|remove <name>`. In Codex CLI run `/plugins` to open plugin browser (browse by marketplace, install/uninstall entries, press Space to turn installed plugin on/off); install then start new session before using bundled skills/tools.
- Surfaces: plugins available in ChatGPT web/desktop/mobile and Codex in ChatGPT desktop; Codex CLI has plugin browser for Codex environments; **IDE extension does not support plugins**. Public plugin directory shared by ChatGPT and Codex; workspace admins can sync GitHub marketplace.
- Source: https://developers.openai.com/plugins/build/plugins#build-your-own-curated-plugin-list , #add-a-marketplace-from-the-cli , https://learn.chatgpt.com/docs/plugins , https://learn.chatgpt.com/docs/config-file/config-reference (`marketplaces.*`, `plugins.*`)

### 10.5 Not supported / caveats

- Lifecycle hooks/app references not accepted for public plugin directory ZIP submissions (remove hooks before submission; manually installed desktop plugins only for hooks). Plugin hooks aren't supported in cloud tasks; cloud orchestration only admin MCP hooks.
- Plugins not available in Codex IDE extension. Installing a plugin on web doesn't deploy hook scripts.
- Unrecognized fields in plugin manifest / portable vs compatibility overlay: if `extensions.com.openai` present it replaces compatibility overlay entirely (no merge); portable components fixed paths can't be overridden by inline declarations. Exact validation for unknown fields not detailed in fetched docs (UNVERIFIED).
- OpenCode plugins (TS runtime packages) are a different concept; no compatibility documented.

---

## 11. Tool names, model names & conceptual mapping

### 11.1 Tool names referenced in Codex artifacts

Codex docs don't publish a single exhaustive built-in tool name table like Claude Code, but the hooks reference documents canonical names for hook matching and the tool paths:

- Shell/exec: `Bash` (canonical match name for shell commands and unified exec `exec_command`; `write_stdin` is transport for existing unified-exec session, doesn't re-run PreToolUse). Internal metric docs mention tools like `shell`/`apply_patch`; docs for custom agents mention disabling `features.shell_tool` rather than naming per-tool allowlists.
- File edits: `apply_patch` canonical tool name (`tool_input.command` is the patch/command string); hook matcher aliases `Edit` and `Write` also match `apply_patch`.
- MCP tools: `mcp__<server>__<tool>` (e.g. `mcp__filesystem__read_file`, `mcp__fs__read`); regex matching `mcp__filesystem__.*`. Direct calls from MCP Apps aren't hookable.
- Other local function tools: docs explicitly give `update_plan` as an example and note `spawn_agent` also matches `Agent`; other local function tools are matched by their function-tool name. Related feature keys exist for `features.request_permissions_tool` and `features.view_image`, but the fetched hooks page does not list those exact canonical hook tool names — treat those two names as UNVERIFIED until checked against the tool schema.
- Hosted tools: `WebSearch` (hosted tools use a different path; **not covered** by PreToolUse/PostToolUse hooks). `web_search` config accepts cached/indexed/live/disabled.
- `apply_patch` and Bash are the only tool names with special matcher aliases documented.
- Sources: https://learn.chatgpt.com/docs/hooks#matcher-patterns , #tool-coverage , https://learn.chatgpt.com/docs/agent-configuration/subagents#custom-agent-file-schema , https://learn.chatgpt.com/docs/config-file/config-basic#web-search-mode

Permission/agent artifacts don't use a tool-name allowlist: Codex custom agents disable feature keys (`features.shell_tool`, `features.apps`, `features.plugins`, `features.memories`, `features.request_permissions_tool`), skills config, and bundled skills. Hooks/rules/permissions/MCP approval modes are where tool names appear. Skills/AGENTS.md have no documented tool-name field. Source: https://learn.chatgpt.com/docs/agent-configuration/subagents#custom-agent-file-schema

### 11.2 Model names & reasoning levels

- Model IDs named in current docs: `gpt-6.3-astra` (complex investigations across services), `gpt-6.2-sol` (everyday agents that plan/use tools/check work; default examples in config reference), `gpt-6-luna` (fast, narrowly scoped/high-volume work), `gpt-6.1-sol` (examples in config-basic, config-advanced; requires account/workspace access), plus generic `gpt-6.1-sol` custom catalog entries. Model availability depends on signed-in account/workspace and surface; see docs pricing/model pages. `model` accepts any available model in catalog; `model_catalog_json` optional path to model catalog loaded at startup (profile can override).
- Reasoning effort: `model_reasoning_effort` = model-advertised level such as `low`, `medium`, `high`, `xhigh`, `max`, `ultra` (availability depends on model/client). Defaults for subagents: inherit parent; if an explicit spawn/[agents] default selects a model without effort, use that model's default effort. Example guidance from docs: start subagents on same model+effort as parent; `gpt-6-luna` starts at `high`; `ultra` only deepest models supporting it; `max`/`xhigh` for especially demanding reasoning.
- Subagent model examples: `gpt-6-luna` + `high` for explorer; `gpt-6.2-sol` + `medium` for reviewer; `gpt-6.3-astra` for complex investigations.
- `review_model` sets `/review` model override; `agents.default_subagent_model`/`default_subagent_reasoning_effort` set defaults; `memories.extract_model`/`consolidation_model` override memory models.
- Source: https://learn.chatgpt.com/docs/agent-configuration/subagents#choosing-models-and-reasoning , https://learn.chatgpt.com/docs/config-file/config-reference , https://learn.chatgpt.com/docs/config-file/config-basic

### 11.3 Conceptual mapping (Codex → generic)

| Codex concept | Generic concept |
|---|---|
| `AGENTS.md` / `AGENTS.override.md` chain | Always-on instructions, directory-scoped, concatenated root→cwd |
| Markdown `## Code Review Rules` in AGENTS.md | Code review guidance (GitHub review) |
| `.rules` Starlark `prefix_rule` | Command execution permission policy (not instructions) |
| `.agents/skills/**/SKILL.md` + `agents/openai.yaml` | Agent Skill + optional UI/invocation/dependency metadata |
| `~/.codex/prompts/*.md` (deprecated) | Global slash-command prompt template with `$1..$9`, `$ARGUMENTS`, `$KEY=value`, `$$` |
| `tui.presets.<digit>` (config.toml) | Global TUI prompt/command preset slots 0–9 |
| `.codex/agents/*.toml` / `[agents.<name>]` | Custom subagent role (TOML, required name/description/developer_instructions) |
| `[mcp_servers.*]` | MCP server (stdio / Streamable HTTP) |
| `hooks.json` / `[hooks]` / plugin hooks | Lifecycle hooks (command / mcp_tool only, trust-gated) |
| `approval_policy` + `sandbox_mode` / `[permissions.*]` + `.rules` + MCP approval modes | Permissions & sandbox enforcement |
| `plugin.json` + `skills/` + `mcp.json`/`.mcp.json` + `hooks/hooks.json` + `.agents/plugins/marketplace.json` | Extension bundle + catalog |
| `[features] memories = true` + `$CODEX_HOME/memories*` | Local generated memory recall layer |

---

## 12. Conversion notes — what is lossy to/from Codex

### 12.1 Into Codex (Claude Code/OpenCode → Codex)

OpenAI's own `/import` flow (CLI `/import`, desktop Settings > Import) can import from **Claude Code** or **Cursor** (desktop also Claude Cowork). Documented destination mapping:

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

Docs tell users to review after import: tool restrictions/permissions in imported skills/agents; MCP server settings with custom auth/headers/env/transports (may need re-sign-in); hooks whose behavior may differ; plugins/marketplaces needing manual follow-up; prompt templates/command prompts depending on arguments, shell interpolation, or file-path placeholders. Import leaves existing agent setup unchanged. Source: https://learn.chatgpt.com/docs/import

Detailed loss analysis:

- **Instructions**: Codex reads `AGENTS.md`/`AGENTS.override.md` with no `@import`, no local overlay file, no HTML-comment stripping, no frontmatter. Claude `CLAUDE.md` with `@docs/...` imports must be inlined; `CLAUDE.local.md` cannot be represented per-project privately (put in user global AGENTS.md or keep out); `.claude/rules` unscoped rules can be appended to nearest AGENTS.md, but path-scoped rules have no equivalent (directory split only). OpenCode `instructions` globs/URLs must be materialized into AGENTS.md or pre-fetched (Codex has no URL instruction fetch key; `instructions` reserved). Ordering flips: OpenCode concatenates global→nearest→ancestors, Codex global→root→cwd; Claude broad→specific; conflicts resolve by prompt order/position in Codex, whereas Claude lets model pick. Codex's 32 KiB `project_doc_max_bytes` truncation silently loses tail content if instructions are long. OpenCode per-directory `CLAUDE.md` fallback and live-update behavior don't map. OpenCode/Claude nested on-demand instruction loading below cwd has no Codex startup equivalent. Codex memory feature is off by default and generated (not hand-authored); Claude auto-memory/`MEMORY.md` content could be copied into AGENTS.md or memories dir but loses auto-update/on-demand recall/index boundary. Sources: Codex agents-md/config reference, Claude memory doc, OpenCode instructions doc.
- **Scoped rules**: Claude `.claude/rules` with `paths` frontmatter and OpenCode nested AGENTS.md can't map glob-level activation to Codex; convert path-scoped rules to nested AGENTS.md (directory-level) or skills (model-invoked), losing deterministic glob trigger. Codex `.rules` is a different thing (command execpolicy Starlark); Claude/OpenCode permission rules can't be converted to `.rules` mechanically because matching is prefix argument-list with union patterns + most-restrictive decision, not shell wildcard/glob/deny-first. Conversely exporting `.rules` to Claude/OpenCode permissions loses union patterns/inline tests/justification fields and exact argument-prefix semantics. Code Review Rules section in AGENTS.md is Codex/cloud-review specific with no Claude/OpenCode equivalent. Source: Codex rules doc, Claude memory/permissions docs, OpenCode permissions/policies docs.
- **Skills**: Codex requires `name` and `description` in `SKILL.md` YAML; Claude allows all optional fields and OpenCode allows missing description (not advertised). Codex ignores/loses Claude frontmatter extensions (`allowed-tools`, `disallowed-tools`, `model`, `effort`, `context`, `agent`, `background`, `hooks`, `paths`, `when_to_use`, `arguments`, `argument-hint`, `shell`), Claude `metadata`, and dynamic features (`$ARGUMENTS` substitutions, `` !`cmd` `` injection, `${CLAUDE_*}` variables, supporting file auto-link semantics). OpenCode frontmatter `metadata.opencode/autoinvoke: false` / `disable-model-invocation: true` maps to Codex `agents/openai.yaml` `policy.allow_implicit_invocation: false`; OpenCode's `description`-based advertising differs because Codex 0.176+ omits descriptions from initial list by default (task discoverability is name/location-based unless `[features] omit_skill_descriptions = false`). Locations differ: Claude `~/.claude/skills`/`.claude/skills` → Codex `$HOME/.agents/skills`/`.agents/skills` (Codex does not auto-read `.claude/skills` or `.opencode/skills`; copy/move required); Codex scans cwd→repo root `.agents/skills`; OpenCode scans `.opencode/skills`, `.claude/skills`, `.agents/skills` with precedence. Duplicate names: Codex keeps both in selector, OpenCode later-source overrides, Claude enterprise/personal/project precedence. OpenCode flat `skills/review.md` form isn't documented for Codex (Codex expects `SKILL.md` in directory); convert to `<name>/SKILL.md`. Claude claude.ai-synced skills/plugin skills need separate handling. Codex `$` invocation vs Claude `/name` vs OpenCode `@skill-id`. Supporting scripts/references/assets copy cleanly; `agents/openai.yaml` dependencies.tools needs matching MCP server configuration. Source: Codex build-skills, Claude skills, OpenCode skills.
- **Commands/workflows**: Claude `.claude/commands/*.md` and OpenCode `.opencode/commands/*.md` should be converted to Codex **skills** (the documented import mapping "Slash commands → Skills") because Codex custom prompts are deprecated and only global `$CODEX_HOME/prompts`. Argument placeholders (`$ARGUMENTS`, `$1..$N`, `$name`, OpenCode highest-positional-consumes-rest/quotes/missing empty, Claude missing-indexed-literals/named-empty) do not exist in Codex skills; prompt must be rewritten to use natural-language input or Codex custom prompt (lossy, global-only, `/prompts:name`, `$1..$9`, `$ARGUMENTS`, `$UPPERCASE=value`, `$$`). Shell injection blocks (Claude `` !`cmd` ``/```` ```! ```` with permission checks, OpenCode `` !`cmd` `` outside permission flow) do not exist in Codex skills/prompts; move commands into scripts/skills and ask model to run them (now subject to Codex sandbox/approval) or into hooks. `argument-hint`/`description` metadata lost in skills except `description`; OpenCode `agent`/`model`/`subagent` command fields have no custom-command equivalent (skills are model-run with parent agent/model; Codex has no per-skill agent/model field). Claude dynamic JS workflows (`.claude/workflows/*.js`) have no Codex artifact; rewrite as skill/AGENTS.md delegation instructions, prompts, or external orchestration using Codex subagents (`features.multi_agent`, `[agents]`), losing structured schemas, `agent/pipeline/parallel/phase/log` runtime, `/workflows` resumable runs/UI, plugin workflow namespacing. OpenCode commands with `subagent: true` background child semantics approximate Codex subagent prompts but not as a saved template. Codex TUI presets (`tui.presets.<digit>`) are global-only and have no Claude/OpenCode equivalent unless mapped to user-level command/skill; they don't support `!` shell-start. Codex `/goal`, `/plan`, `/review` built-ins aren't portable artifacts. Source: Codex custom-prompts/config-reference/import, Claude skills/workflows, OpenCode commands.
- **Subagents**: Claude Markdown+YAML agents and OpenCode Markdown+YAML/JSONC agents cannot be copied as Codex agents; Codex requires TOML files (`~/.codex/agents/*.toml` or `.codex/agents/*.toml`) with required `name`, `description`, `developer_instructions`. Field mapping:
  - Claude `description`/OpenCode `description` → `description`; system prompt/body → TOML multiline `developer_instructions`; `model` alias or `provider/model#variant` → Codex model slug; Claude `effort`/OpenCode variant reasoning → `model_reasoning_effort`; color is lost (no Codex color field); Claude `name` binding → `name` file field; OpenCode `name`/path ID → Codex `name`.
  - Claude `tools`/`disallowedTools`, `permissionMode`, `hooks`, `mcpServers`, `skills` preload list, `memory`, `background`, `omitClaudeMd`, `isolation`, `initialPrompt`, `maxTurns`/auto-compact window have **no Codex custom-agent fields**. Codex subagents inherit all parent skills (can disable individual via `skills.config`/bundled), inherit parent sandbox/approval/provider/MCP, and cannot override them; read-only behavior can only be requested in instructions, not enforced per-agent (parent sandbox governs). OpenCode `mode` (`primary`/`subagent`/`all`), `steps` (Codex has no max-step field in custom agent schema), `hidden`, `color`, `disabled`, `request`, per-agent `permissions` have no Codex equivalents. OpenCode built-in `build/plan/general/explore` vs Codex built-ins `default/worker/explorer`; custom agent named `explorer` overrides Codex built-in. `--agents` JSON ephemeral definitions (Claude) require writing temp TOML or config. OpenCode subagent own permissions vs Codex inherited parent permissions is a security-semantic difference. Source: Codex subagents, Claude sub-agents, OpenCode agents.
- **MCP**: Claude `.mcp.json` `mcpServers` → Codex `[mcp_servers.<name>]` TOML; OpenCode `mcp.servers` → Codex. Field conversion table:

  | Generic/Claude/OpenCode | Codex `mcp_servers` |
  |---|---|
  | Claude stdio `command` string + `args[]`; OpenCode `command[]` | `command` string + `args[]`; OpenCode array must be split into command/args |
  | `env` (Claude) / `environment` (OpenCode) | `env` table for explicit values; `env_vars` to forward host env vars |
  | Claude/OpenCode `url` + `type` http/remote | `url` (Streamable HTTP only; Codex infers HTTP from `url`) |
  | Claude `headers` / OpenCode `headers` | `http_headers` (static) or `env_http_headers` (values from host env), `bearer_token_env_var`, `http_headers_helper` |
  | Claude `oauth {clientId, callbackPort, authServerMetadataUrl, scopes}`; OpenCode `oauth {client_id, client_secret, scope, callback_port, redirect_uri, auth_server_metadata_url}` | `[mcp_servers.<id>.oauth]` `client_id`, `client_secret`, `callback_url`, `callback_port`; `scopes` (array), `oauth_resource`, `auth` = `oauth|chatgpt`; global `mcp_oauth_callback_port`/`mcp_oauth_callback_url` |
  | `timeout` ms (Claude) / `{startup,catalog,execution}` ms (OpenCode) | `startup_timeout_sec`/`tool_timeout_sec` (seconds) or `startup_timeout_ms`; global `mcp_optional_startup_grace_ms`; no per-server catalog/execution split |
  | `disabled` (OpenCode) / omitted | `enabled = false` |
  | Claude `alwaysLoad`, OpenCode `codemode`, `pool`, `protocol` | No Codex equivalents (Codex Code Mode is feature/namespace-level via `features.code_mode`, `omit_tools_from`, `tool_input_schema_max_bytes`; no MCP `codemode=false` per server field documented) |
  | — | Codex-only: `required`, `startup_readiness`, `enabled_tools`, `disabled_tools`, `default_tools_approval_mode`, `tools.<tool>.approval_mode`, `output_token_limit`, `supports_parallel_tool_calls`, `environment_id`, `auth: chatgpt` |

  Transport limit: Claude `sse`/`ws` and OpenCode (only local/remote) cannot be represented in Codex (only stdio + Streamable HTTP documented). Naming: Claude tool `mcp__server__tool` matches Codex hook naming `mcp__server__tool` (note Codex examples use `mcp__filesystem__read_file`), while OpenCode normalizes to `<server>_<tool>` with `_`/`-`; plugin MCP naming differs across all three. OAuth credential storage differs; Codex can store `oauth.client_secret` in `config.toml` (project config only trusted) whereas Claude/OpenCode caution/share differently. Env var substitution syntaxes differ (`${VAR}` / `{env:VAR}` / Codex TOML literal + helper/env fields). Source: Codex MCP + config ref, Claude MCP, OpenCode MCP.
- **Hooks**: Codex supports only `command` and `mcp_tool` handlers; Claude `http`/`prompt`/`agent` handlers and OpenCode JS hooks cannot be represented directly. Convert HTTP/prompt/agent hooks into command scripts that call HTTP/model themselves (Codex runs command with JSON stdin; exit 2/JSON output contract applies) or drop. Event coverage differs: Codex has 14 events (`SessionStart`, `SessionEnd`, `SubagentStart`, `SubagentStop`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreModelRequest`, `PostModelRequest`, `PreCompact`, `PostCompact`, `UserPromptSubmit`, `Stop`, `Interrupt`); Claude has many more (`InstructionsLoaded`, `UserPromptExpansion`, `PreSkillShellCommand`, `MessageDisplay`, `PostToolUseFailure`, `PostToolBatch`, `PermissionDenied`, `Notification`, `TaskCreated`, `TaskCompleted`, `StopFailure`, `TeammateIdle`, `ConfigChange`, `CwdChanged`, `DirectoryAdded`, `FileChanged`, `WorktreeCreate/Remove`, `PreModelSwitch/PostModelSwitch`, `Elicitation/Result`, `Setup`) with no Codex equivalent; Codex `PreModelRequest`/`PostModelRequest`/`Interrupt` have no exact Claude equivalents. Matcher differences: Codex matcher is regex (`^Bash$`, `Edit|Write`, `mcp__fs__.*`) but **not honored** on `UserPromptSubmit`, `Stop`, `Interrupt`, `PreModelRequest`, `PostModelRequest`; Claude matcher defaults to exact/list unless special chars then unanchored regex, and has `if` permission-rule per-handler filter with no Codex equivalent. Tool names: Claude `Bash`/`Edit`/`Write`/`Read`/etc. vs Codex canonical `Bash`/`apply_patch` (aliases Edit/Write); Codex does not hook hosted tools like WebSearch, while Claude's tool events include WebFetch and WebSearch inputs (per Claude hooks PreToolUse input reference). Hook I/O differs: Codex common input has `model` and `turn_id`; `permission_mode` values include Claude-like names; output JSON uses `hookSpecificOutput` with `hookEventName`, PreToolUse `permissionDecision` allow/deny (ask unsupported), `updatedInput`; legacy `decision:"block"` accepted; exit 2 block; Claude has universal `continue`, `stopReason`, `systemMessage`, `terminalSequence`, `suppressOutput`, 10k char caps, many hookSpecificOutput types. OpenCode hooks must be rewritten to Codex command hooks (spawn script for runtime hooks) or plugin hooks; OpenCode `permission.hook("evaluate")` maps loosely to `PermissionRequest`/`PreToolUse`; OpenCode `session.hook("prompt")` maps to `UserPromptSubmit`; tool hooks to Pre/PostToolUse; `session.hook("context")` to `PreModelRequest`; no `SessionStart` JS hook equivalent in OpenCode and no Codex `compaction` summary-result override. Codex adds **trust review** (`/hooks`, hash-bound trust, `--dangerously-bypass-hook-trust`) absent in Claude/OpenCode; Codex hook output spill threshold default ~2,500 tokens (`additionalContextLimit`) differs from Claude's 10,000-char caps. Codex default timeout 600 s (SessionEnd/Interrupt 1 s max 3 s) vs Claude per-event defaults; OpenCode no declarative timeout. Source: Codex hooks, Claude hooks, OpenCode plugin server hooks.
- **Permissions/settings**: Codex has no per-tool `allow`/`ask`/`deny` rule strings or permission modes like Claude/OpenCode. Claude permissions map only coarsely to Codex sandbox + approvals + execpolicy:
  - `permissions.deny` for paths (`Read(./secrets/**)`) → permission profile filesystem `deny` subpaths (glob deny supported with caveats) or sandbox writable/read boundaries; cannot represent per-tool specifiers like `Bash(git push *)` except as `.rules` `prefix_rule(decision="forbidden")` (approximate; Codex rules only check commands outside sandbox/approval requests and most-restrictive logic).
  - `permissions.ask` (`Bash(git push *)`) → `.rules` `decision="prompt"` (approximate; `.rules` applies to command outside sandbox requests), or `approval_policy`/granular prompt categories; no file-rule ask equivalent.
  - `permissions.allow` → `.rules` `decision="allow"` for commands, permission profile filesystem/network allows (beta), or sandbox writable roots; no per-tool ask/allow strings.
  - Permission modes: Claude `plan` has no Codex config mode setting (Codex `/plan` is an interactive session mode; `approval_policy` is not a plan mode); Claude `auto` classifier is roughly analogous to Codex Auto-review (`approvals_reviewer="auto_review"` + eligible `on-request`/granular policy), but review triggers and semantics differ; Claude `dontAsk` is not equivalent to `approval_policy="never"` + sandbox (Codex can still be constrained by sandbox while skipping approvals); Claude `bypassPermissions` has no exact single Codex key (closest is `sandbox_mode="danger-full-access"` + `approval_policy="never"`, not recommended); Claude `acceptEdits` has no one-key equivalent (a `:workspace` permission profile + approvals is not the same semantics).
  - OpenCode `permissions` ordered last-match-wins + policies hard allow/deny → Codex `.rules` only commands, permission profiles filesystem/network, MCP approval modes; no direct mapping for per-action `read`/`edit`/`glob`/`grep`/`webfetch`/`websearch`/`skill`/`subagent`/`question` rules or plugin-defined actions. Codex sandbox (OS-level) is stronger for shell/file access than OpenCode/Claude prompt permissions; converting Codex permission profiles/`sandbox_mode` to Claude settings cannot enforce equivalently (Claude has `sandbox` Bash sandbox settings, and `permissions.deny` path rules; not 1:1—Claude sandbox docs not covered in depth here).
  - Codex `config.toml` keys like `approval_policy`, `sandbox_mode`, `sandbox_workspace_write`, `default_permissions`, `[permissions.*]`, `approvals_reviewer`, `auto_review.policy`, `.rules`, `requirements.toml` managed constraints, `features.network_proxy`, `shell_environment_policy` have no equivalents in Claude `settings.json` or OpenCode `opencode.json(c)` (OpenCode has no sandbox config documented). Claude `settings.json` keys like `permissions.defaultMode`, `denyInsteadOfPrompting`, `blockReadsOutsideWorkingDirectories`, `skillOverrides`, `enableAllProjectMcpServers`, `statusLine`, `outputStyle`, `attribution`, `autoMemoryEnabled`, `sandbox.*` have no Codex equivalents in `config.toml` (some map to different features: `attribution` n/a, auto memory→memories experimental, `sandbox`→Codex native sandbox by default). OpenCode `permissions`/`policies` keys have no Codex equivalents. Sources: Codex permission/approval/auto-review docs, Claude permissions/settings docs, OpenCode permissions/policies docs.
  - Config layering differs: Claude list keys merge across scopes with deny>ask>allow; OpenCode config arrays mostly replace/append per field, policy precedence reversed (broader wins), permission rules append/order last-match; Codex TOML tables overlay by layer with closest-wins and project trusted-only + profile layer + forbidden project keys + `requirements.toml` enforcement. Merging exported configs mechanically can change effective permissions.
- **Plugins/marketplaces**: Claude plugin manifest (`.claude-plugin/plugin.json` + `.claude-plugin/marketplace.json`) and Codex plugin format (portable `plugin.json` + `mcp.json` + `skills/` or legacy `.codex-plugin/plugin.json` + `marketplace.json`) share concepts (skills, MCP servers, hooks, metadata) but fields differ:
  - Codex portable `plugin.json` requires `$schema`, uses root `skills/` and `mcp.json`; Codex compat requires `version`, `description`, `author.name`, `interface` with `displayName`, `shortDescription`, `longDescription`, `developerName`, `category`, `capabilities`, `composerIcon`, `logo`; Claude `plugin.json` requires only `name` and uses `skills`/`commands`/`agents`/`hooks`/`mcpServers` key forms, `userConfig`, `outputStyles`, `lspServers`, `workflows`, etc. Claude commands/agents/hooks as separate files don't map to portable plugin fixed layout (Codex portable only fixed `skills/`, `mcp.json`, hooks via OpenAI extension). Claude `userConfig` prompts, `${user_config.KEY}`, channels, LSP, output styles/themes/monitors, mods, plugin `network`, `engines`, dependency semver ranges, marketplace source objects (`archive`, `command`, etc.) have no Codex equivalents. Codex plugin `extensions.com.openai.interface/review/publication/onboardingSkill/hooks/apps` has no Claude equivalent (Claude has no onboardingSkill/review/publication metadata, channels are Claude-specific). Codex portable `mcp.json` requires transport `type` and `extensions.com.openai.auth` schema; legacy `.mcp.json` differs from Claude `.mcp.json` (Claude requires explicit `type` on URL entries; Codex plugin OAuth manifest uses camelCase `clientId`, `callbackUrl`, `callbackPort`).
  - Codex docs state "OpenAI also accepts legacy and Claude-compatible manifests" for plugins, and marketplace discovery includes legacy-compatible `.claude-plugin/marketplace.json`; exact subset of Claude manifest fields accepted is not enumerated in fetched docs (**UNVERIFIED**; validate with Codex tooling before relying on it). Claude Code, by contrast, documents its own plugin format only; does not document reading Codex `.codex-plugin/plugin.json` or `.agents/plugins/marketplace.json`.
  - Codex marketplaces support local, git `url`/`git-subdir`, npm, with `policy.installation`/`policy.authentication`/`category`; Claude marketplaces support relative path/github/url/git-subdir/npm/archive/command with `strict`, dependencies, engines, headers/headersHelper, relevance. OpenCode has no marketplace manifest; plugins are TS/JS packages with exports/parts/hooks/transforms; converting a Claude/Codex plugin bundle into an OpenCode plugin requires re-implementing runtime hooks/MCP/tools as plugin code, while skills can be copied (and commands/agents re-created in `.opencode/`).
  - Source: https://developers.openai.com/plugins/build/plugins , https://learn.chatgpt.com/docs/plugins , https://learn.chatgpt.com/docs/config-file/config-reference , https://code.claude.com/docs/en/plugins/manifest-reference , https://code.claude.com/docs/en/plugins/marketplace-reference , https://opencode.ai/docs/plugins/
- **Tool/model vocabulary**:
  - Tool mapping: Codex shell tool (`Bash` matcher / `exec_command` / `shell`) ↔ Claude `Bash`/`PowerShell` ↔ OpenCode `shell`; Codex `apply_patch` (aliases `Edit`/`Write`) ↔ Claude `Edit`/`Write`/`NotebookEdit` ↔ OpenCode `edit`/`write`/`patch`; Codex MCP tools `mcp__server__tool` ↔ Claude `mcp__server__tool` ↔ OpenCode `<server>_<tool>`; Codex `spawn_agent` (alias `Agent`) / subagent tools ↔ Claude `Agent` + `SendMessage`/`Task*` ↔ OpenCode `subagent`; Codex skills `$skill`/`/skills` ↔ Claude `Skill` tool & `/name` ↔ OpenCode `skill` tool & `@skill-id`; Codex `update_plan` ↔ Claude task/plan tools (`TaskCreate` etc., `EnterPlanMode`/`ExitPlanMode`) ↔ OpenCode `question`/plan agent; Codex `view_image` ↔ Claude `Read` on images ↔ OpenCode `read` on images; Codex hosted `WebSearch` ↔ Claude `WebSearch`/`WebFetch` ↔ OpenCode `websearch`/`webfetch`. Codex has no hook coverage for hosted WebSearch; Claude/OpenCode web tools are permission-controlled/action rules. Codex tool names only appear in hooks/rules/MCP policy/features; Claude/OpenCode use names in permission/agent/skill config.
  - Model mapping: Claude aliases (`opus`, `sonnet`, `haiku`, `fable`, `best`, `[1m]`, `opusplan`, `inherit`) and OpenCode `provider/model#variant` have no Codex equivalents; Codex models are OpenAI slugs (`gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6-luna`, `gpt-6.1-sol` examples) or custom provider model IDs (`model_provider` + `model_providers.<id>`). Claude `effort` values `low|medium|high|xhigh|max` map approximately to Codex `model_reasoning_effort` (which adds `ultra` on supported models; availability model/client-dependent). OpenCode `#variant` maps loosely to Codex model + `model_reasoning_effort`/model catalog entry, but variants contain arbitrary settings/body not expressible per-agent in Codex. Claude full IDs like `claude-opus-5-5` aren't valid OpenAI models; conversion must choose target model or leave placeholder. Source: model docs cited above.
- **V1/Codex version caveats**: Codex `--profile` now uses separate `~/.codex/<name>.config.toml` files; `[profiles.<name>]` in `config.toml` and top-level `profile` selector no longer supported (since Codex 0.134.0). Custom prompts deprecated. `approval_policy="untrusted"` unsupported; `on-failure` deprecated; `notify` still supported but user-level only. `personality` deprecated compatibility. Plugin layout transitioning (Agent Plugins vs `.codex-plugin`); docs still mention `.claude-plugin/marketplace.json` compatibility for local marketplaces. Source: https://learn.chatgpt.com/docs/config-file/config-advanced , https://learn.chatgpt.com/docs/config-file/config-reference , https://learn.chatgpt.com/docs/custom-prompts

### 12.2 Out of Codex (Codex → Claude Code / OpenCode) quick lossy list

- `AGENTS.md`/`AGENTS.override.md` chain: Claude can read `AGENTS.md` only when no `CLAUDE.md`/`CLAUDE.local.md` above cwd or via `/config` project instructions; Claude ignores `AGENTS.override.md` and `.agents/`; OpenCode reads `AGENTS.md` natively but not `AGENTS.override.md` override semantics; Codex root→cwd concatenation order flips in OpenCode. `project_doc_fallback_filenames`, `project_doc_max_bytes`, `project_root_markers`, `developer_instructions`, `model_instructions_file` have no Claude/OpenCode equivalents (materialize fallback files to AGENTS.md; split long files; replace `model_instructions_file` with managed/user instructions or `--append-system-prompt` in Claude; OpenCode has no system-prompt replacement key documented other than agent `system` and instructions).
- Codex Memories store (`$CODEX_HOME/memories_v2/` or `memories/`, generated) has no Claude/OpenCode auto-memory file-compatible format; Claude auto memory uses `~/.claude/projects/<project>/memory/MEMORY.md`; OpenCode has no auto memory. Migration requires summarizing generated state into static instructions or losing auto recall.
- `.rules` Starlark `prefix_rule` has no Claude/OpenCode equivalent; approximate with permission rules (loses exact argument-prefix matching, unions, inline `match`/`not_match` tests, justification, most-restrictive decision semantics). Codex `rules/` discovery next to config layers has no equivalent.
- Skills: remove Codex-only `agents/openai.yaml` (or map `policy.allow_implicit_invocation: false` to Claude `disable-model-invocation: true` / OpenCode `metadata.opencode/autoinvoke: false`; `dependencies.tools` has no skill-level equivalent in Claude/OpenCode; `interface` metadata has no Claude/OpenCode SKILL.md field). Copy `SKILL.md` + supporting files; Claude/OpenCode invocation/arguments/shell features not present in Codex won't appear (must add manually if desired). Codex user path `$HOME/.agents/skills` is not auto-scanned by Claude (only `.claude/skills`) though OpenCode scans `.agents/skills` (project/global). Codex `.agents/skills` in every directory cwd→repo root can be copied to `.claude/skills`/`.opencode/skills`; Claude nested loading-on-demand vs Codex startup scan of ancestor `.agents/skills` differs. Codex CLI 0.176+ default hiding descriptions means a Codex-optimized skill's `name` carries trigger info; Claude/OpenCode rely more on description — ensure description is explicit when exporting.
- Custom prompts (`~/.codex/prompts/*.md`, deprecated): convert to Claude `.claude/commands/<name>.md` or `.claude/skills/<name>/SKILL.md` (Claude accepts `description`; `argument-hint` accepted in skills; placeholders must be rewritten: `$1..$9`/`$ARGUMENTS` are Claude-supported positional forms but Codex's `$ARGUMENTS` is all args and `$1..$9` positional; Codex `$UPPERCASE` named `KEY=value` placeholders are not a Claude syntax — convert to `arguments` frontmatter + `$name` with positional ordering or remove; `$$` literal-dollar escaping has no Claude equivalent); OpenCode `.opencode/commands/<name>.md` supports `description`, `$ARGUMENTS`, `$1..`, no named `KEY=value` args (positionalize). Codex prompt folder is top-level-only/global; Claude/OpenCode commands/skills are project-scoped/shareable. Codex TUI presets (`tui.presets.*`, 8,000-byte max, no `!` shell start) have no Claude/OpenCode preset format; convert to user command/skill or drop.
- Custom agents TOML → Claude `.claude/agents/<name>.md` or OpenCode `.opencode/agents/<name>.md`: map `name`, `description`, `developer_instructions` → body/system; `model` + `model_reasoning_effort` → Claude model alias/full ID + `effort` (or OpenCode `model` with variant/agent config); Codex `features.*=false`/skills disabling have no Claude/OpenCode agent fields directly (Claude `tools`/`disallowedTools` only approximate feature removal; OpenCode permissions rules approximate; both require manual restriction choices); Codex inherits parent sandbox/approval/MCP/provider with no per-agent override, while Claude/OpenCode agents can define permissionMode/permissions/mcp/hooks/skills preload — exporting Codex agent yields no explicit restrictions, so target agent may be more permissive unless you add restrictions manually. Codex required `developer_instructions` maps to body; filename convention may need aligning. Codex built-ins `default/worker/explorer` differ from Claude/OpenCode built-ins; `/subagents` inspection UI not portable.
- MCP `[mcp_servers.*]` TOML → Claude `.mcp.json` (array structure differs!) or OpenCode `mcp.servers`; conversion table in 12.1 reversed. Codex-only fields lost in Claude/OpenCode: `required`, `startup_readiness`, `enabled_tools`/`disabled_tools` (use permission rules by tool name in Claude/OpenCode; OpenCode permissions `<server>_<tool>`, Claude `mcp__server__tool`), `default_tools_approval_mode`/per-tool approval modes (no equivalent), `output_token_limit`, `supports_parallel_tool_calls`, `omit_tools_from`, `tool_input_schema_max_bytes`, `environment_id`, `auth: chatgpt`; `oauth.client_secret` handling differs (Claude has `--client-secret` CLI, `oauth` object fields differ; OpenCode supports `client_secret`). Codex `http_headers_helper` has no OpenCode equivalent (Claude has `headersHelper` command), `env_http_headers` has no Claude/OpenCode equivalent (use explicit env substitution), `env_vars` no Claude equivalent, `cwd` in OpenCode local only. `type` must be added for Claude remote entries (`http`) and `local`/`remote` for OpenCode. Transports: Codex stdio + Streamable HTTP map; SSE/WS not available in Codex to begin with. Timeouts convert seconds↔ms. Tool naming `mcp__server__tool` (Claude/Codex hook) vs `<server>_<tool>` (OpenCode), plugin MCP naming differs. Codex server `instructions` guidance passes through underlying server if target loads same server; no config field needed.
- Hooks: Codex `command` hooks can be ported to Claude command hooks (same event names partly; handler schema differs: Codex `command` string + `timeout` seconds; Claude accepts same `type:"command"`, `command`, `timeout` seconds, etc., but event list/matchers/decision JSON differ; Codex `matcher` regex vs Claude exact/list-unless-special; Codex has no `if` filter, no HTTP handlers; Codex `additionalContextLimit` is tokens vs Claude 10k char cap; Codex hook trust requirements vanish in Claude; Claude project subagent hooks need workspace trust). Codex `mcp_tool` hooks map conceptually to Claude `type:"mcp_tool"` fields (`server`, `tool`, `input` with `${tool_input.*}` substitution), but trust/config fields differ. Codex `PreToolUse` `updatedInput` requires `permissionDecision:"allow"` and supports command rewrite; Claude `updatedInput` handled via hookSpecificOutput in `PreToolUse`; Codex `permissionDecision:"ask"` unsupported; Claude action phrases/`PermissionRequest` decision schema differ (`decision.behavior` in Codex vs Claude permissionDecision shape—verify per target before porting). Codex events `PreModelRequest`, `PostModelRequest`, `PreCompact`, `PostCompact`, `Interrupt`, `SessionEnd`, `SubagentStart/Stop`, `Stop`, `UserPromptSubmit`, `PermissionRequest`, `PreToolUse`, `PostToolUse`, `SessionStart` have partial naming overlaps; Claude covers many more events; OpenCode requires TS plugin hook implementation. Codex plugin-bundled hooks require manual trust and only load via plugin `hooks/hooks.json`/manifest; exporting to Claude plugin `hooks/hooks.json` keeps JSON shape mostly (event names not all valid in Claude), exporting to OpenCode requires plugin code.
- Permissions/settings: Codex sandbox modes, approval policies/granular, Auto-review (`approvals_reviewer`, `auto_review.policy`), beta permission profiles (`default_permissions`, `[permissions.*]` filesystem/network domains/workspace roots), Starlark rules, `requirements.toml` managed constraints, `shell_environment_policy`, `features.*`, `marketplaces`, `plugins` config all lack direct Claude/OpenCode equivalents (approximate with Claude permissions/sandbox/`env`/hooks or OpenCode permissions/policies/plugins; many are lost). Conversely Claude/OpenCode permissions/policies/statusline/skill controls/plugin configs have no Codex equivalent (approximate sandbox/approval/rules/MCP approval; or drop). `sandbox` differences: Codex native sandbox by default; Claude Bash sandbox opt-in settings; OpenCode no documented sandbox. `approval_policy="never"` differs from Claude `bypassPermissions`; Codex can still be constrained by sandbox while bypassing approvals, so mapping must decide desired security boundary. Profiles: Codex profile files `$CODEX_HOME/<name>.config.toml` top-level overlay; Claude has no profile files (settings layers/`--settings`), OpenCode no profile files. Codex project config `.codex/config.toml` is trusted-only and has a forbidden-keys list with no Claude/OpenCode analog (Claude project `.claude/settings.json` gate applies to allow/additionalDirectories/marketplaces rather than all settings; OpenCode project config docs describe managed settings/policies precedence but not a project trust gate).
- Plugins/marketplaces: Codex portable `plugin.json`/`mcp.json`/`skills/` + `extensions.com.openai` → Claude needs `.claude-plugin/plugin.json` (name required, optional fields; components in standard dirs; `skills/` copyable; `mcp.json` portable → `.mcp.json` with Claude server shapes and explicit `type` for remote; `mcp.json` `extensions.com.openai.auth` → Claude `oauth`/headers mapping; hooks override → `hooks/hooks.json`; interface/review/publication/onboardingSkill lost except description); OpenCode needs plugin TS package/dir for hooks/tools, skills copied, MCP servers moved to `opencode.json(c)`/plugin code, commands/agents re-created. Codex legacy `.codex-plugin/plugin.json` → Claude plugin manifest fields (`name`, `version`, `description`, `author`, etc.) but Codex `skills`/`mcpServers` path strings vs Claude manifest component paths mostly align; `interface`→ Claude `displayName`/directory listing fields only partially; hooks path syntax differs; `apps`/.app.json (registered MCP mappings) has no Claude/OpenCode equivalent; `onboardingSkill` has no Claude/OpenCode plugin field. Codex marketplaces `.agents/plugins/marketplace.json` (name/interface/plugins[{name,source,policy,category}]) → Claude `.claude-plugin/marketplace.json` (name/owner/plugins[{name,source,...}]) fields differ; Codex `source` types local/url/git-subdir/npm map subset of Claude relative/github/url/git-subdir/npm; Claude `archive`/`command`/github `ref`/`sha` and `strict`/dependencies/engines/relevance/headers lost; Codex `policy.installation`/`policy.authentication` lost. Codex plugins not available in IDE extension, hooks not accepted in public directory / cloud constraints — target platforms may support them, so platform policy differences apply. `legacy and Claude-compatible manifests` acceptance by Codex is documented in prose but exact fields/semantics **UNVERIFIED**.
- Tool/model vocabulary: tool names/capabilities map conceptually as in 11.3, but Codex's `apply_patch` alias and `Bash` canonical hook names vs Claude `Edit`/`Write`/`Bash`, OpenCode lowercase actions; permission rules, hook matchers, and agent tool restrictions must all be rewritten per target vocabulary. Model slugs differ completely; reasoning effort levels are model-specific; OpenCode `#variant` has no Codex equivalent; Claude aliases resolve per provider. `gpt-6.x` names from docs are subject to workspace/account availability (docs warn to check plan/workspace before using examples).

### 12.3 Open questions / UNVERIFIED

- **`project_doc_max_bytes` semantics**: dedicated AGENTS.md guide says Codex "stops adding files once the combined size reaches the limit defined by `project_doc_max_bytes` (32 KiB by default)"; advanced config says "how much to read from each `AGENTS.md` file"; config reference says "Maximum bytes read from `AGENTS.md` when building project instructions." Exact per-file vs combined application should be verified empirically before implementing a converter that depends on boundary. Marked partly UNVERIFIED.
- **Codex acceptance of Claude-compatible plugin manifests**: developer docs say "OpenAI also accepts legacy and Claude-compatible manifests" and marketplaces include "$REPO_ROOT/.claude-plugin/marketplace.json" as legacy-compatible; the exact supported Claude fields/conversion rules are not enumerated in fetched pages. Validate with `codex plugin marketplace`/Codex tooling. Marked UNVERIFIED.
- **User skill directory**: docs specify `$HOME/.agents/skills` (and `.agents/skills` ancestors, `/etc/codex/skills`, plugin `skills/`); `~/.codex/skills` is not listed in fetched docs. Whether legacy `~/.codex/skills` also loads is UNVERIFIED (not documented).
- **Complete built-in tool list**: Codex docs do not provide a single exhaustive built-in tool-name table in the fetched pages; names listed in section 11 are those explicitly referenced by hook coverage, feature/agent docs, and rules docs. The full list may include additional local function tools (e.g. plan/task tools, image tool, request_permissions) whose exact canonical names are only partially shown. Marked not exhaustive.
- **`omit_skill_descriptions` config key placement**: build-skills doc says set `omit_skill_descriptions = false` under `[features]` in `~/.codex/config.toml`; config-reference feature flags table excerpt fetched did not list it. Treat as documented in build-skills, not independently confirmed in config reference. Marked minor UNVERIFIED.
- **Profiles legacy**: docs mention Codex 0.134.0+ behavior; older releases may still read `[profiles.<name>]`; target current docs.
- **Plugin manifest strictness**: unknown fields / validation behavior for portable vs compatibility manifests not fully enumerated in fetched pages; `@plugin-creator` scaffold is "current Codex compatibility layout, not portable Agent Plugins layout". Marked UNVERIFIED for edge validation behavior.
- **Hosted/cloud hooks**: Codex cloud orchestration hook limitations were taken from Hooks and Plugins pages; enterprise managed hook `requirements.toml` details beyond examples not fully researched (out of artifact scope).
