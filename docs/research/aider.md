# Aider — Harness Research

*Researched 2026-12-17. Claims cite an official URL; anything not confirmed in official docs is marked **UNVERIFIED**.*

## Overview & doc URLs consulted

Aider is a terminal-based AI pair-programming tool (not a tool-calling agent harness). It does not have modes-with-tools, skills, MCP, hooks, subagents, plugins, or structured rules. Its customization surface is narrow: **read-only context files** (commonly `CONVENTIONS.md`, optionally `AGENTS.md`) loaded via CLI/chat commands or the `read:` list in `.aider.conf.yml`, plus a large set of YAML config options (models, git, lint/test commands, ignore file).

Reference keys:

- [A1] Specifying coding conventions: https://aider.chat/docs/usage/conventions.html
- [A2] YAML config file (`.aider.conf.yml`): https://aider.chat/docs/config/aider_conf.html
- [A3] AGENTS.md FAQ (Aider setup): https://agents.md/ (FAQ "How do I configure Aider?")
- [A4] Aider docs root: https://aider.chat/docs/
- [A5] Community conventions repo: https://github.com/Aider-AI/conventions

---

## 1. Project / global instruction & memory files

### Locations & format

| Scope | Path | Format | Notes |
|---|---|---|---|
| Project (convention) | `CONVENTIONS.md` (filename is convention, not enforced) | Plain Markdown | **Not auto-loaded.** Load with `/read CONVENTIONS.md`, `aider --read CONVENTIONS.md`, or `read: CONVENTIONS.md` in `.aider.conf.yml` [A1] |
| Project (AGENTS.md) | `AGENTS.md` | Plain Markdown | Only used if configured: `read: AGENTS.md` in `.aider.conf.yml` [A3] |
| Any other read-only context | Any file(s) listed under `read:` / `--read` | Any text | Multiple files allowed: `read: [CONVENTIONS.md, anotherfile.txt]` [A1][A2] |
| User/global config | `~/.aider.conf.yml` (home directory) | YAML | Config search order: home dir → git repo root → current directory; loaded in that order, **files loaded last take priority** [A2] |
| Project config | `.aider.conf.yml` at git repo root and/or current directory | YAML | Same search order; `--config <filename>` loads **only** that file [A2] |

- `CONVENTIONS.md` example content from docs [A1]:

```markdown
- Prefer httpx over requests for making http requests.
- Use types everywhere possible.
```

- Docs note it's best to load conventions with `/read CONVENTIONS.md` or `aider --read CONVENTIONS.md` because "this way it is marked as read-only, and cached if prompt caching is enabled" [A1].
- Files added as read-only are part of the chat context; they are not edited by the model [A1].
- **Frontmatter/schema:** none — plain Markdown/text only; no YAML frontmatter fields are parsed [A1].
- **Imports:** no `@import` mechanism; `read:` is just a list of files [A2].
- **Argument placeholders:** none — **not supported**.
- **Size limits:** none documented — **UNVERIFIED**.
- **Precedence/merge:** all `read:` files and `--read` files accumulate as read-only context; config files merge home → git root → cwd with last loaded winning for scalar options; list values combine per YAML list replacement semantics of the later file (**UNVERIFIED** whether `read:` lists append or replace across config layers) [A2].

### Minimal real config example (from docs)

```yaml
# alone
read: CONVENTIONS.md

# multiple files
read: [CONVENTIONS.md, anotherfile.txt]
```
(source: [A1])

Block-list form:

```yaml
read:
  - CONVENTIONS.md
  - anotherfile.txt
  - thirdfile.py
```
(source: [A2])

---

## 2. Scoped / conditional rules

**Not supported.** Aider has no rules directory, no glob/path/model-decided/manual rule activation, no frontmatter, and no rule precedence beyond "all read files are context." The closest equivalent is splitting content across multiple read-only files and adding them with `read:` / `/read` / `--read` [A1][A2].

- No always-on vs on-demand distinction other than whether a file is in the chat (`--read`).
- No manual-only rule invocation (`@rule-name`) — **not supported**.
- No agent-decided rule descriptions — **not supported**.

---

## 3. Skills (Agent Skills)

**Not supported.** There is no `SKILL.md` discovery, skill invocation, or progressive disclosure in Aider docs [A4]. (A skill folder can only be consumed by pointing `read:` at individual markdown files; scripts/bundled assets are not discovered by Aider — lossy.)

---

## 4. Custom slash commands / workflows

**No custom command/slash-command file format.**

- Aider does have in-chat commands (e.g. `/read CONVENTIONS.md` is documented in [A1]); they are built-in, not user-definable templates.
- **`load:`** config option: "Load and execute /commands from a file on launch" (`load: <file>`) — lets you script a file of built-in in-chat commands; no parameters/templating documented [A2].
- **`message:` / `message-file:`** config options: "Specify a single message to send the LLM, process reply then exit (disables chat mode)" — can be used for one-shot prompt automation; not a reusable parameterized slash command [A2].
- **`--read`** doubles as a pseudo-workflow: `aider --read CONVENTIONS.md useragent.py` [A1].
- No frontmatter schema, no `$ARGUMENTS`/`$1`/`{{args}}` placeholders, no documented size limit — **not supported / UNVERIFIED**.

---

## 5. Subagents / custom agents / chat modes

- **Custom subagents / agent definition files:** **Not supported** — no agent profile files, no subagent spawning config [A4].
- **Chat modes:** Aider has built-in chat/edit modes (e.g. "architect" edit format enabled with `architect: true` / `--architect`; `weak-model` for commit messages/summaries; `editor-model` + `editor-edit-format` for editor tasks) selected via CLI/config, **not defined by files** [A2].
- **Model selection knobs in config:** `model`, `weak-model`, `editor-model`, `model-settings-file` (`.aider.model.settings.yml`), `model-metadata-file` (`.aider.model.metadata.json`), `alias` (repeatable), `reasoning-effort`, `thinking-tokens`, `edit-format`, `editor-edit-format` [A2].
- No persona/system-prompt field in `.aider.conf.yml` is documented in the sample config — **UNVERIFIED / not supported**.

---

## 6. MCP server config

**Not supported.** No MCP client configuration, no MCP servers/tools concept in Aider docs [A4][A2].

---

## 7. Hooks

**Not supported.** Aider has no lifecycle hook system (no PreToolUse/PostToolUse/session hooks, no hooks file). Related deterministic knobs in `.aider.conf.yml` [A2]:

| Option | Meaning |
|---|---|
| `lint-cmd` | Lint commands per language, e.g. `"python: flake8 --select=..."` (repeatable list) |
| `auto-lint` (default `true`) | Automatically lint after changes |
| `test-cmd` | Command to run tests |
| `auto-test` (default `false`) | Automatically test after changes |
| `git-commit-verify` (default `false`) | Enable/disable git pre-commit hooks with `--no-verify` |

These are config-time command settings, not event hooks. (Could be approximated as post-edit hooks when converting to hook-capable harnesses.)

---

## 8. Permissions / settings

- **Main settings artifact:** `.aider.conf.yml` (YAML) in home dir, git root, and/or cwd (merge order as in section 1) [A2]. Every CLI option can be set in YAML; the sample file lists all valid entries, e.g. `model`, `weak-model`, `editor-model`, `edit-format`, `architect`, `auto-accept-architect`, `cache-prompts`, `map-tokens`, `read`, `load`, `lint-cmd`, `test-cmd`, `auto-lint`, `auto-test`, `auto-commits`, `dirty-commits`, `gitignore`, `add-gitignore-files`, `aiderignore`, `attribute-author`, `attribute-committer`, `attribute-co-authored-by`, `commit-prompt`, `yes-always`, `chat-language`, `commit-language`, `vim`, `multiline`, `suggest-shell-commands`, `detect-urls`, `notifications`, `analytics`, `check-update`, and deprecated model flags (`opus`, `sonnet`, `haiku`, `4`, `4o`, `mini`, `35turbo`, `deepseek`, `o1-mini`, `o1-preview`) [A2].
- **`.aiderignore`:** default `.aiderignore` at git root (`aiderignore: .aiderignore`); controls which files are excluded from Aider's view/editing scope [A2].
- **Gitignore interaction:** `gitignore: true` (add `.aider*` to `.gitignore`); `add-gitignore-files: false` (do not automatically add `.gitignore`d files to editing scope) [A2].
- **Secrets:** sample config comment: "You can only put OpenAI and Anthropic API keys in the YAML config file. Keys for all APIs can be stored in a `.env` file"; `env-file: .env` (default `.env` in git root) [A2]. Prefer env vars/`.env` for secrets.
- **Auto-approval:** `yes-always` ("Always say yes to every confirmation") [A2]. No per-tool permission rules exist.
- Example minimal practical config:

```yaml
model: sonnet
read:
  - CONVENTIONS.md
  - AGENTS.md
auto-lint: true
lint-cmd:
  - "python: ruff check"
test-cmd: pytest
```
(fields from [A2]; `model: sonnet` is a valid alias style per sample `alias` / deprecated `sonnet` flag — exact alias list **UNVERIFIED**; `sonnet` deprecated flag exists in sample.)

---

## 9. Plugins / extension bundles

**Not supported.** No plugin manifest, bundle format, or install mechanism is documented. `.aider.model.settings.yml` and `.aider.model.metadata.json` are model-metadata files, not plugin bundles [A2]. The community `Aider-AI/conventions` repo is a collection of conventions markdown files, not a packaged extension format [A5].

---

## Tool names / model names referenced inside artifacts

Aider artifacts contain **no tool allowlists** (there are no tool-calling tools to gate). Names that do appear in config:

- **Edit/chat formats:** `edit-format`, `editor-edit-format` (e.g. architect edit format via `architect: true` / `--architect`) [A2].
- **Model names/aliases:** `model`, `weak-model`, `editor-model`, `alias`; deprecated convenience flags in sample config: `opus` (claude-3-opus-20240229), `sonnet` (anthropic/claude-3-7-sonnet-20250219), `haiku` (claude-3-5-haiku-20241022), `4` (gpt-4-0613), `4o`, `mini`, `35turbo`, `deepseek`, `o1-mini`, `o1-preview` — docs mark these deprecated, use `--model` [A2].
- **Lint command keys:** language prefix in `lint-cmd`, e.g. `"python: flake8 --select=..."` [A2].
- **Read-only files:** arbitrary paths from `read:` [A1][A2].

---

## Conversion notes (what is lossy)

**From Aider → other harnesses**
- `CONVENTIONS.md` + all `read:` files are effectively one flat always-on context blob: convert to `AGENTS.md` (portable), a single always-on rule, or split semantically into rules with triggers if the source files have clear topics (guessing intent is lossy).
- Aider has no scoping metadata, so there is nothing to map into Kiro `inclusion`, Cline `paths:`, Windsurf `trigger`, or Roo modes.
- `lint-cmd` / `test-cmd` / `auto-lint` / `auto-test` → closest targets are hooks (e.g. post-edit/post-write or Stop hooks in Devin/Kiro/Cline) or workflow/command steps; semantic equivalence is imperfect (Aider runs after edits automatically, `auto-test` default false).
- `.aiderignore` → target ignore files (`.clineignore`, `.rooignore`, `.kiroignore`, `.devinignore`) or gitignore-respecting settings; semantics are gitignore-like but not guaranteed identical.
- `load:` command files and `message-file:` prompts → workflows/commands/skills only by rewriting; built-in `/commands` inside `load:` files don't exist in other harnesses.
- Model config (`model`, `alias`, `model-metadata-file`) is runtime config, not portable artifact (targets use their own model IDs/permissions).

**Into Aider from other harnesses**
- No skills, commands, hooks, MCP, subagents, plugins, or conditional rules exist → all of those artifacts are **dropped** or can only be flattened into extra read-only Markdown files (e.g. a skill's `SKILL.md` text could be `read:` directly, losing activation logic, scripts discovery, and argument substitution).
- Rules: always-on rules (AGENTS.md, `.windsurfrules`, global rules) can be concatenated into `CONVENTIONS.md`/multiple read files and wired with `read:`; glob-scoped or model-decided rules cannot be conditionally activated — either always include (extra context/tokens) or drop.
- Manual rules/workflows with `$ARGUMENTS` become prompt text with placeholders removed; one-shot invocation can be approximated with `--message`/`--message-file` or separate `load:` files, but there is no slash-command template engine.
- Hooks/guardrails: only approximate with lint/test commands; permission allow/deny policies and tool restrictions have no Aider equivalent.
- MCP tools unavailable → workflows relying on MCP cannot be reproduced.
- AGENTS.md is not read automatically by Aider; the converter must emit a `.aider.conf.yml` with `read: AGENTS.md` (per agents.md FAQ) or write to `CONVENTIONS.md` and instruct the user to `--read` it.
