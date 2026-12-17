# Aider — Final Reference

*Merged and verified 2026-12-17 from `docs/research/aider.md` (DeepSeek) and `docs/research-qwen/aider.md` (Qwen), against `aider.chat/docs` and full `sample.aider.conf.yml`. Unresolved items marked **UNVERIFIED**.*

## Overview & URLs

Aider is a terminal-based AI pair-programming tool (github.com/Aider-AI/aider), not a tool-calling agent harness. It has no modes-with-tools, skills, MCP, hooks, subagents, plugins, or structured conditional rules. Customization surface: **read-only context files** (commonly `CONVENTIONS.md`, optionally `AGENTS.md`) loaded via chat/CLI or `read:` in `.aider.conf.yml`, plus YAML config options (models, git, lint/test, ignore, commands).

Citations:

- [A1] Specifying coding conventions: https://aider.chat/docs/usage/conventions.html
- [A2] YAML config file: https://aider.chat/docs/config/aider_conf.html (full sample: https://github.com/Aider-AI/aider/blob/main/aider/website/assets/sample.aider.conf.yml)
- [A3] AGENTS.md FAQ: https://agents.md/ (FAQ "How do I configure Aider?")
- [A4] Aider docs root: https://aider.chat/docs/
- [A5] Community conventions repo: https://github.com/Aider-AI/conventions
- [A6] In-chat commands: https://aider.chat/docs/usage/commands.html
- [A7] Chat modes: https://aider.chat/docs/usage/modes.html
- [A8] .env: https://aider.chat/docs/config/dotenv.html
- [A9] Model aliases: https://aider.chat/docs/config/model-aliases.html

---

## 1. Project / global instruction & memory files

### Locations & format [A1][A2][A3]

| Scope | Path | Format | Notes |
|---|---|---|---|
| Project (convention) | `CONVENTIONS.md` (filename convention, not enforced) | Plain Markdown | **Not auto-loaded.** Load with `/read CONVENTIONS.md`, `aider --read CONVENTIONS.md`, or `read: CONVENTIONS.md` in `.aider.conf.yml` |
| Project (AGENTS.md) | `AGENTS.md` | Plain Markdown | Only used if configured: `read: AGENTS.md` in `.aider.conf.yml` (official FAQ) |
| Any other read-only context | Any files under `read:` / `--read` | Any text | Multiple files allowed: inline or block YAML list |
| User/global config | `~/.aider.conf.yml` | YAML | Search order: home dir → git repo root → current dir; loaded in that order, **files loaded last take priority** |
| Project config | `.aider.conf.yml` at git repo root and/or cwd | YAML | `--config <filename>` loads **only** that file (no merging) |

- Best practice (official): load conventions with `/read CONVENTIONS.md` or `aider --read CONVENTIONS.md` because "this way it is marked as read-only, and cached if prompt caching is enabled" [A1].
- Files added as read-only are part of chat context, not edited by model [A1].
- **Frontmatter/schema:** none — plain Markdown/text; no YAML frontmatter parsed in context files.
- **Imports:** no `@import`; `read:` is a list of files.
- **Argument placeholders:** none — **not supported**.
- **Size limits:** none documented — **UNVERIFIED**.
- **Merge/precedence:** config files merge home → git root → cwd with last loaded winning for scalar options; whether `read:` lists append or replace across config layers is **UNVERIFIED** [A2].
- **Memories:** no auto-memory artifact. History files are transcripts, not instructions: `chat-history-file` (default `.aider.chat.history.md`), `input-history-file` (default `.aider.input.history`), `llm-history-file`, `restore-chat-history` [A2].

### Examples [A1][A2]

```markdown
- Prefer httpx over requests for making http requests.
- Use types everywhere possible.
```

```yaml
# alone
read: CONVENTIONS.md

# multiple files
read: [CONVENTIONS.md, anotherfile.txt]

# block list
read:
  - CONVENTIONS.md
  - anotherfile.txt
  - thirdfile.py
```

---

## 2. Scoped / conditional rules

**Not supported.** No rules directory, no glob/path/model-decided/manual rule activation, no frontmatter, no rule precedence beyond "all read files are context". Closest equivalent: split content across multiple read-only files and add via `read:`/`/read`/`--read` [A1][A2].

- No always-on vs on-demand distinction other than whether file is in chat (`--read`).
- No manual-only `@rule-name`, no agent-decided descriptions — **not supported**.

---

## 3. Skills (Agent Skills)

**Not supported.** No `SKILL.md` discovery, skill invocation, or progressive disclosure in Aider docs [A4]. A skill folder can only be consumed by pointing `read:` at individual markdown files; scripts/bundled assets not discovered — lossy.

---

## 4. Custom slash commands / workflows

**No custom command/slash-command file format.**

- In-chat commands (`/read`, `/add`, `/run`, etc.) are built-in, not user-definable templates [A6][A1].
- **`load:`** config option: "Load and execute /commands from a file on launch" (`load: <file>`); file syntax beyond "a file of /commands" not documented → **UNVERIFIED**; no parameters/templating documented [A2].
- **`message:` / `message-file:`** config options: send a single message to LLM, process reply, then exit (disables chat mode) — one-shot automation, not reusable parameterized slash command [A2].
- `--read` doubles as pseudo-workflow: `aider --read CONVENTIONS.md useragent.py` [A1].
- No frontmatter schema, no `$ARGUMENTS`/`$1`/`{{args}}` placeholders, no documented size limit — **not supported/UNVERIFIED**.

Example [A2]:

```yaml
load: .aider.commands
message: "Update the README to reflect the new CLI flag"
# or
message-file: prompts/review.md
```

---

## 5. Subagents / custom agents / chat modes

- **Custom subagents/agent definition files:** **not supported** — no agent profile files or subagent spawning config [A4].
- **Chat modes:** built-in behaviors, not file-defined (code, architect, etc.) [A7][A2]. Config knobs:
  - `architect: true` / `--architect` (architect edit format for main chat)
  - `auto-accept-architect:` (default `true`)
  - `edit-format:` / `editor-edit-format:`
  - `weak-model:` (commit messages/summarization)
  - `editor-model:` (editor tasks)
- **Model selection/config knobs:** `model`, `weak-model`, `editor-model`, `model-settings-file` (default `.aider.model.settings.yml`), `model-metadata-file` (default `.aider.model.metadata.json`), `alias` (repeatable), `reasoning-effort`, `thinking-tokens`, `show-model-warnings` (true), `check-model-accepts-settings` (true), `max-chat-history-tokens`, `verify-ssl` (true), `timeout`, `list-models` [A2].
- No persona/system-prompt field in `.aider.conf.yml` documented in official sample → **UNVERIFIED/not supported**.

Example [A2]:

```yaml
model: sonnet
architect: true
weak-model: haiku
editor-model: sonnet
edit-format: diff
```

(`model: sonnet` relies on supported model alias names; exact alias list in `--model` docs is **UNVERIFIED** here; deprecated `sonnet:` flag also exists and maps to `anthropic/claude-3-7-sonnet-20250219`.)

---

## 6. MCP server config

**Not supported.** No MCP client configuration, no MCP servers/tools concept in Aider docs [A4][A2].

---

## 7. Hooks

**Not supported.** No lifecycle hook system (no PreToolUse/PostToolUse/session hooks, no hooks file). Related deterministic config knobs [A2]:

| Option | Meaning |
|---|---|
| `lint-cmd` | Lint commands per language, e.g. `"python: flake8 --select=..."` (repeatable list) |
| `auto-lint` | Default `true`; automatically lint after changes |
| `lint` | Lint and fix provided files or dirty files, then exit |
| `test-cmd` | Command to run tests |
| `auto-test` | Default `false`; automatically test after changes |
| `test` | Run tests, fix problems found, then exit |
| `git-commit-verify` | Default `false`; enable/disable git pre-commit hooks with `--no-verify` |

These are config-time command settings, not event hooks; can be approximated as post-edit hooks when converting to hook-capable harnesses.

---

## 8. Permissions / settings

Main settings artifact: `.aider.conf.yml` (YAML) in home dir/git root/cwd (merge order §1). Every CLI option can be set in YAML; full valid entries in official sample [A2]:

- **Confirmations:** `yes-always` (always say yes to every confirmation) — Aider's only permission-ish artifact.
- **API keys/secrets:** `openai-api-key`, `anthropic-api-key` may live in YAML ("You can only put OpenAI and Anthropic API keys in the YAML config file"); all other providers' keys go in `.env` [A2][A8]. `env-file:` (default `.env` in git root); `set-env:` (repeatable); `api-key: provider=<key>` sets `PROVIDER_API_KEY=<key>` (repeatable). `openai-api-base`; deprecated `openai-api-type`, `openai-api-version`, `openai-api-deployment-id`, `openai-organization-id` → use `set-env:`.
- **Git behavior:** `git` (true), `gitignore` (true; add `.aider*` to `.gitignore`), `add-gitignore-files` (false; include `.gitignore`d files in editing scope), `aiderignore` (default `.aiderignore` in git root, gitignore-style), `subtree-only` (false), `auto-commits` (true), `dirty-commits` (true), `attribute-author` (true), `attribute-committer` (true), `attribute-co-authored-by` (true; takes precedence over defaults unless author/committer explicitly true), `attribute-commit-message-author` (false), `attribute-commit-message-committer` (false), `commit-prompt`, `commit`, `dry-run`, `show-diffs`, `skip-sanity-check-repo` [A2].
- **Lint/test integration:** `lint`, `lint-cmd`, `auto-lint` (true), `test-cmd`, `auto-test` (false), `test` [A2].
- **Repomap:** `map-tokens` (0 disables), `map-refresh` (auto/always/files/manual default auto), `map-multiplier-no-files` (true) [A2].
- **Misc:** `watch-files: false`, `file:` (editable files, repeatable), `read:` (read-only files, repeatable), `chat-language`, `commit-language`, `voice-format`/`voice-language`/`voice-input-device`, `analytics*`, `notifications` (false)/`notifications-command`, `suggest-shell-commands` (true), `detect-urls` (true), `fancy-input` (true), `multiline` (false), `encoding` (utf-8), `line-endings` (platform), `editor` (/editor command), `gui`, `copy-paste`, `vim`, `check-update` (true), `just-check-update`, `show-release-notes`, `install-main-branch`, `upgrade`, `shell-completions`, `disable-playwright`, `verbose`, `help`, `version`, `dark-mode`, `light-mode`, `pretty`, `stream`, color keys, `code-theme`, `show-prompts` (debug), `apply`, `apply-clipboard-edits`, `exit`, `show-repo-map` [A2].
- **Deprecated model flags** (still valid keys; use `model:`): `opus` (claude-3-opus-20240229), `sonnet` (anthropic/claude-3-7-sonnet-20250219), `haiku` (claude-3-5-haiku-20241022), `4` (gpt-4-0613), `4o` (gpt-4o), `mini` (gpt-4o-mini), `4-turbo` (gpt-4-1106-preview), `35turbo` (gpt-3.5-turbo), `deepseek` (deepseek/deepseek-chat), `o1-mini`, `o1-preview` [A2].
- **History:** `input-history-file` (`.aider.input.history`), `chat-history-file` (`.aider.chat.history.md`), `restore-chat-history` (false), `llm-history-file` [A2].

Practical example (fields from [A2]):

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

---

## 9. Plugins / extension bundles

**Not supported.** No plugin manifest, bundle format, or install mechanism documented. `.aider.model.settings.yml` and `.aider.model.metadata.json` are model-metadata files, not plugin bundles [A2]. `Aider-AI/conventions` is a collection of conventions markdown files, not packaged extension format [A5].

---

## Tool names / model names referenced inside artifacts

Aider artifacts contain **no tool allowlists** (no tool-calling tools to gate). Names appearing in config:

- **Edit/chat formats:** `edit-format`, `editor-edit-format` (e.g. `diff`, architect format via `architect: true`/`--architect`); values documented at https://aider.chat/docs/more/edit-formats.html [A2].
- **Model names/aliases:** `model`, `weak-model`, `editor-model`, `alias`; deprecated convenience flags listed above; `model-settings-file` keys are model names; `model-metadata-file` context/cost entries. `alias:` example repeatable [A2][A9].
- **Lint command keys:** language prefix in `lint-cmd`, e.g. `"python: flake8 --select=..."` [A2].
- **Read-only files:** arbitrary paths from `read:` [A1][A2].
- **Provider env names:** `OPENAI_API_TYPE`, `OPENAI_API_VERSION`, `OPENAI_API_DEPLOYMENT_ID`, `OPENAI_ORGANIZATION` via `set-env:`; `PROVIDER_API_KEY` pattern via `api-key:`; `OPENAI_API_KEY`/`ANTHROPIC_API_KEY` from `.env` [A8][A2].

---

## Conversion notes (what is lossy)

**From Aider → other harnesses**
- `CONVENTIONS.md` + all `read:` files are effectively one flat always-on context blob: convert to `AGENTS.md` (portable), a single always-on rule, or split semantically into triggered rules (guessing intent is lossy).
- Aider has no scoping metadata → nothing maps into Kiro `inclusion`, Cline `paths:`, Windsurf `trigger`, or Roo modes.
- `lint-cmd` / `test-cmd` / `auto-lint` / `auto-test` → closest targets are hooks (post-edit/post-write or Stop hooks in Devin/Kiro/Cline) or workflow/command steps; semantics imperfect (Aider runs after edits automatically; `auto-test` default false).
- `.aiderignore` → target ignore files (`.clineignore` [deprecated], `.rooignore`, `.kiroignore`, `.devinignore`) or gitignore-respecting settings; gitignore-like semantics not guaranteed identical.
- `load:` command files and `message-file:` prompts → workflows/commands/skills only by rewriting; built-in `/commands` in `load:` files don't exist in other harnesses.
- Model config (`model`, `alias`, `model-settings-file`, `model-metadata-file`) is runtime config, not portable artifact.

**Into Aider from other harnesses**
- No skills, commands-file engine, hooks, MCP, subagents, plugins, or conditional rules → drop those artifacts or flatten into extra read-only Markdown files (e.g. a skill's `SKILL.md` body can be `read:`, losing activation logic/scripts discovery/argument substitution).
- Rules: always-on rules (AGENTS.md, `.windsurfrules`, global rules) can be concatenated into `CONVENTIONS.md`/multiple read files and wired with `read:`; glob-scoped/model-decided rules cannot activate conditionally — include always or drop (warn token cost).
- Manual rules/workflows with `$ARGUMENTS` become prompt text with placeholders removed; one-shot invocation approximated with `--message`/`--message-file` or separate `load:` files; no slash-command template engine.
- Hooks/guardrails: approximate only with lint/test commands; permission allow/deny policies and tool restrictions have no Aider equivalent.
- MCP tools unavailable → workflows relying on MCP cannot be reproduced.
- AGENTS.md is **not read automatically** by Aider; emit `.aider.conf.yml` with `read: AGENTS.md` (per agents.md FAQ) or write to `CONVENTIONS.md` and instruct `--read`.
- Config layering: home → repo-root → cwd, later wins, all merged; detect/warn about user home config silently affecting repo config. `--config file` disables merging.
- Secrets: never write non-OpenAI/Anthropic keys into `.aider.conf.yml`; route to `.env` (`env-file:`) or `set-env:`/`api-key:`.
- Deprecated flags: migrate `opus:`/`sonnet:`/`4o:`/`4-turbo:`/… to `model:`; `openai-api-*` keys to `set-env:`.
