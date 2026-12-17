# Aider — customization artifacts research

> Researched 2026-12-17 by the qwen subagent. All claims cite official docs (aider.chat/docs) unless marked UNVERIFIED. Aider is an open-source terminal AI pair-programming tool (github.com/Aider-AI/aider). Its docs are a static Sphinx site — no search API / llms.txt.

## Overview & doc URLs

- Docs consulted:
  - https://aider.chat/docs/config/aider_conf.html (YAML config file — the central artifact; contains a full annotated sample of **all** valid config keys)
  - https://aider.chat/docs/usage/conventions.html (coding conventions / CONVENTIONS.md pattern)
  - https://aider.chat/docs/config/dotenv.html (`.env` keys — referenced from the config page)
  - https://github.com/Aider-AI/aider/blob/main/aider/website/assets/sample.aider.conf.yml (downloadable full sample)
  - https://github.com/Aider-AI/conventions (community conventions repo, linked from conventions page)
- Aider's customization model is deliberately small: **one YAML config file + read-only context files**. No skills, hooks, MCP, subagents, or plugin systems are documented anywhere in the docs navigation (verified against the sidebar 2026-12-17).

---

## 1. The config file: `.aider.conf.yml`

### Discovery & precedence (https://aider.chat/docs/config/aider_conf.html)
Aider looks for `.aider.conf.yml` in:
1. Your **home directory**
2. The **root of your git repo**
3. The **current directory**

"If the files above exist, they will be loaded in that order. **Files loaded later will take priority.**" — i.e. all three merge, cwd > repo root > home. This layering is unusual among the harnesses and matters for conversion.

`--config <filename>` (or the `config:` key, default: "search for .aider.conf.yml in git root, cwd or home directory") loads **only that one file** — no merging.

### List syntax (same page)
YAML values that are lists accept either:
```yaml
read:
  - CONVENTIONS.md
  - anotherfile.txt
```
or inline: `read: [CONVENTIONS.md, anotherfile.txt, thirdfile.py]` (commas + square brackets).

### Format
Plain YAML, `key: value` pairs (keys mirror CLI flags with `-` instead of `--`). Comments allowed. No schema/frontmatter concept — the whole file is CLI-flag equivalents.

## 2. Instruction / memory files

### Conventions pattern (https://aider.chat/docs/usage/conventions.html)
- Aider has **no native instructions file**. The documented approach: create a small Markdown file (community standard name: **`CONVENTIONS.md`**) and load it into chat.
- Best practice (official): load with `/read CONVENTIONS.md` or `aider --read CONVENTIONS.md` "so it is marked as read-only, and cached if prompt caching is enabled."
- Always-load via config:
```yaml
# alone
read: CONVENTIONS.md

# multiple files
read: [CONVENTIONS.md, anotherfile.txt]
```
- Community conventions repo: https://github.com/Aider-AI/conventions (find/contribute conventions files).

### AGENTS.md
- Aider does **not** auto-load AGENTS.md (no config key for it exists in the official sample). The agents.md standard site documents the integration as (https://agents.md/ FAQ):
```yaml
read: AGENTS.md
```
- No frontmatter, no imports, no size limits documented.

### Memories
- No auto-memory artifact. History files are transcripts, not instructions: `chat-history-file:` (default `.aider.chat.history.md`), `input-history-file:` (default `.aider.input.history`), `llm-history-file:` (e.g. `.aider.llm.history`), `restore-chat-history:` (https://aider.chat/docs/config/aider_conf.html).

## 3. Scoped / conditional rules

- **Not supported.** No glob/path-conditional mechanism exists in any config key. Context files are either loaded (always-on for the session) or not.

## 4. Skills

- **Not supported / not documented.** No skills concept in aider docs.

## 5. Slash commands / workflows

- In-chat commands (`/read`, `/add`, `/run`, etc.) are **built-in** (https://aider.chat/docs/usage/commands.html — not fetched in depth).
- The closest custom-workflow artifact is the **`load:`** key: "Load and execute /commands from a file on launch" (https://aider.chat/docs/config/aider_conf.html). A `load:` file is a list of in-chat commands executed at startup — e.g. adding files, running linters/tests. Exact file syntax beyond "a file of /commands": **UNVERIFIED** (docs give no sample file).
- One-shot prompting (scripting-ish): `message:` / `message-file:` ("send the LLM a single message … then exit").
- No argument placeholders (`$1`, `$ARGUMENTS`, etc.) documented for `load:` files or commands → Not documented.

## 6. Subagents / chat modes

- Chat modes (`code`, `architect`, and others) are **built-in behaviors**, not file artifacts (https://aider.chat/docs/usage/modes.html — not fetched in depth). Config-relevant knobs: `architect: true` (use architect edit format for main chat), `auto-accept-architect:`, `edit-format:` (per-format choice; values documented at https://aider.chat/docs/more/edit-formats.html — not fetched), `weak-model:` (commit messages/summarization), `editor-model:` + `editor-edit-format:`.
- **No user-defined modes/subagents** → Not supported.

## 7. MCP

- **Not supported.** No MCP keys in the full config sample; no MCP pages in docs (verified 2026-12-17). Aider consumes LLMs directly via provider APIs, not tool servers.

## 8. Hooks

- **Not supported** (no agent lifecycle hooks). Nearest related key: `git-commit-verify: false` (skip git pre-commit hooks via `--no-verify`) — a git setting, not an agent hook (https://aider.chat/docs/config/aider_conf.html).

## 9. Permissions / settings / secrets

All from https://aider.chat/docs/config/aider_conf.html unless noted:

- **Confirmations**: `yes-always:` (always say yes to every confirmation) — Aider's only permission-ish artifact.
- **API keys**: `openai-api-key:` and `anthropic-api-key:` may live in the YAML ("You can only put OpenAI and Anthropic API keys in the YAML config file"); **all other providers' keys go in `.env`** (https://aider.chat/docs/config/dotenv.html). `env-file:` (default: `.env` in git root); `set-env:` (set environment variables, repeatable); `api-key: provider=<key>` sets `PROVIDER_API_KEY=<key>` (repeatable).
- **Git behavior**: `git:` (look for repo), `gitignore:` (add `.aider*` to .gitignore, default true), `add-gitignore-files:` (include .gitignored files in editing scope), `aiderignore:` (ignore file, default `.aiderignore` in git root — gitignore-style syntax), `subtree-only:`, `auto-commits:` (default true), `dirty-commits:`, `attribute-author:`/`attribute-committer:`/`attribute-co-authored-by:` (default true; co-author trailer takes precedence), `attribute-commit-message-author:`/`-committer:`, `commit-prompt:` (custom commit-message prompt), `commit:`, `dry-run:`, `show-diffs:`.
- **Lint/test integration**: `lint:` (lint+fix), `lint-cmd:` (per-language commands, e.g. `python: flake8 --select=...`, repeatable), `auto-lint:` (default true), `test-cmd:`, `auto-test:` (default false), `test:`.
- **Model settings**: `model:`, `alias:` (repeatable model aliases; separate page https://aider.chat/docs/config/model-aliases.html), `model-settings-file:` (default suggestion `.aider.model.settings.yml` — per-model settings for unknown models), `model-metadata-file:` (`.aider.model.metadata.json` — context window + costs for unknown models), `reasoning-effort:`, `thinking-tokens:`, `max-chat-history-tokens:`, `show-model-warnings:`, `check-model-accepts-settings:`, `verify-ssl:`, `timeout:`. Advanced model settings: https://aider.chat/docs/config/adv-model-settings.html.
- **Repomap**: `map-tokens:` (0 disables), `map-refresh:` (auto/always/files/manual), `map-multiplier-no-files:` (https://aider.chat/docs/repomap.html).
- **Deprecated model flags** (still valid keys; use `model:` instead): `opus:`, `sonnet:`, `haiku:`, `4:`, `4o:`, `mini:`, `4-turbo:`, `35turbo:`, `deepseek:`, `o1-mini:`, `o1-preview:`; also deprecated `openai-api-type:`, `openai-api-version:`, `openai-api-deployment-id:`, `openai-organization-id:` (→ use `set-env:`).
- **Misc**: `watch-files:` (watch for AI coding comments), `file:` (editable files, repeatable), `read:` (read-only files, repeatable), `chat-language:`/`commit-language:`, `voice-*:` keys, `analytics*:` keys, `notifications:`/`notifications-command:`, `suggest-shell-commands:`, `fancy-input:`, `multiline:`, `encoding:`, `line-endings:`, `editor:` (/editor command), `gui:`/`copy-paste:` (browser mode), `vim:`.

## 10. Plugins / bundles

- **Not supported.** No plugin/extension mechanism documented.

## Tool / model names referenced in artifacts

- Artifacts (config/conventions/load files) never reference tools — Aider edits via LLM diff formats (`edit-format:`), not tool calls; the only "commands" are the built-in in-chat `/commands`.
- Model names appear in `model:`, `alias:`, deprecated flags (`sonnet:`, `4o:` etc.), and `model-settings-file:`/`model-metadata-file:` entries (keys are model names or aliases).
- Provider env names: `OPENAI_API_TYPE`, `OPENAI_API_VERSION`, `OPENAI_API_DEPLOYMENT_ID`, `OPENAI_ORGANIZATION` via `set-env:`; `PROVIDER_API_KEY` pattern via `api-key:`.

## Conversion notes (what's lossy)

1. **Everything instruction-shaped becomes `read:` entries.** Always-on rules → `read:` file(s); there is no scoped/conditional mechanism, so glob-triggered rules from other harnesses must be flattened (all content always loaded) — context-cost warning warranted.
2. **AGENTS.md convention**: emit `read: AGENTS.md` (or merge content into a conventions file); Aider won't auto-read it.
3. **Config layering**: home → repo-root → cwd, later wins, all merged. When exporting a single `.aider.conf.yml` into a repo, remember a user-level home config can silently override/merge — bridging should detect and warn about home-dir configs.
4. **`--config` disables merging** — if the target uses `--config file`, only that file loads (no home/repo fallback).
5. **`load:` files ≈ minimal workflows** (a list of `/commands` run at launch); no arguments, no conditionals. Commands with `$ARGUMENTS`-style placeholders convert lossily (literal text).
6. **Model artifacts are Aider-specific**: `model-settings-file` / `model-metadata-file` / `alias` have no cross-harness equivalent; drop or keep as Aider-only extras.
7. **Secrets**: never write non-OpenAI/Anthropic keys into `.aider.conf.yml`; route to `.env` (`env-file:`) or `set-env:`/`api-key:`.
8. **No MCP / hooks / skills / subagents / plugins** — artifacts of those kinds have **no Aider target**; report "not supported" rather than approximating.
9. **Ignore files**: `.aiderignore` (git root) ≈ other harnesses' ignore files (`.rooignore`, `.devinignore`, `.kiroignore`); `.gitignore` interplay via `add-gitignore-files:` / `gitignore:` is Aider-specific.
10. **Deprecated flags**: when converting old configs, migrate `opus:/sonnet:/4o:/…` to `model:`; migrate `openai-api-*` keys to `set-env:`.