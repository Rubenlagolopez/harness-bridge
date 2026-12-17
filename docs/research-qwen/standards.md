# Cross-harness standards: AGENTS.md + Agent Skills

> Researched 2026-12-17 by the qwen subagent. Sources: https://agents.md/ (official site, fetched in full) and https://agentskills.io/specification (fetched in full), plus per-harness official docs cited in the sibling research files (windsurf.md, cline.md, roo-code.md, kiro.md, aider.md, zed.md in this folder).

These two open standards are the interchange backbone for harness-bridge: nearly every assigned harness reads AGENTS.md and/or Agent Skills, and both are simple enough to convert losslessly in the common case.

---

## Part 1 — AGENTS.md (https://agents.md/)

### What it is
- "A simple, open format for guiding coding agents" — a **README for agents**: a dedicated, predictable place for build steps, tests, and conventions that would clutter a README (https://agents.md/).
- Used by **60k+ open-source projects** (GitHub code search linked from the site, fetched 2026-12-17).
- Emerged from collaborative efforts across OpenAI Codex, Amp, Jules (Google), Cursor, and Factory; **now stewarded by the Agentic AI Foundation (AAIF) under the Linux Foundation** (https://openai.com/index/agentic-ai-foundation/ linked from the site) (same page).
- Copyright: "AGENTS.md a Series of LF Projects, LLC" (site footer).

### Format
- **Plain Markdown. No required fields.** "Use any headings you like; the agent simply parses the text you provide." (FAQ, https://agents.md/)
- No frontmatter, no imports, no schema, **no size limits documented**.
- Official minimal example (site):
```markdown
# AGENTS.md

## Setup commands
- Install deps: `pnpm install`
- Start dev server: `pnpm dev`
- Run tests: `pnpm test`

## Code style
- TypeScript strict mode
- Single quotes, no semicolons
- Use functional patterns where possible
```
- Recommended content (site guidance): project overview, build/test commands, code style, testing instructions, security considerations, commit/PR guidelines, deployment steps — "anything you'd tell a new teammate."

### Precedence & nesting (official FAQ)
- **Nested files**: place an AGENTS.md inside each package/subproject for monorepos; "Agents automatically read the nearest file in the directory tree, so the **closest one takes precedence**." (OpenAI's main repo has 88 AGENTS.md files, per the site.)
- **Conflict rule**: "The closest AGENTS.md to the edited file wins; **explicit user chat prompts override everything**."
- Test commands listed in the file are executed automatically by compatible agents if relevant ("The agent will attempt to execute relevant programmatic checks and fix failures before finishing the task").
- Treat as living documentation (updatable at any time).

### Migration (official)
```bash
mv AGENT.md AGENTS.md && ln -s AGENTS.md AGENT.md
```

### Tool-specific configuration (official FAQ)
- **Aider** (no native AGENTS.md loading): `.aider.conf.yml` → `read: AGENTS.md`.
- **Gemini CLI**: `.gemini/settings.json` → `{ "context": { "fileName": "AGENTS.md" } }`.

### Ecosystem compatibility (site logo list, fetched 2026-12-17)
Codex (OpenAI), Jules (Google), Factory, Aider, goose (Block), opencode, Zed, Warp, VS Code, Devin (Cognition), UiPath Autopilot & Coded Agents, Junie (JetBrains), Amp, Cursor, RooCode, Gemini CLI (Google), Kilo Code, Phoenix, Semgrep, GitHub Copilot coding agent, Ona, Windsurf (Cognition), Augment Code. (Note: the site still links Zed to the old `zed.dev/docs/ai/rules` page, which now covers the Instructions migration.)

### Per-harness support (from the sibling research files; all official-docs verified)

| Harness | Project location(s) | Global location | Loading semantics |
|---|---|---|---|
| Windsurf/Devin | Workspace root + every dir between root and working dir; also `AGENT.md`, `AGENTS.local.md` (https://docs.devin.ai/desktop/devin-local/customizations) | `~/.config/devin/AGENTS.md`; `~/.claude/CLAUDE.md` read (https://docs.devin.ai/cli/extensibility/rules) | Always-on; directory-tree aware (nearest-scoped files load as agent descends) |
| Cline | `AGENTS.md` at project root, "searched recursively" (https://docs.cline.bot/features/cline-rules/overview) | `~/.agents/AGENTS.md` (https://docs.cline.bot/customization/cline-rules) | Loads after `.clinerules/` folder and single `.clinerules` file |
| Roo Code | Workspace root `AGENTS.md` (or `AGENT.md` fallback); toggle `roo-cline.useAgentRules` (default true) (https://docs.roocode.com/features/custom-instructions) | none documented | Loaded between mode-specific rules and general rules in the prompt |
| Kiro | Workspace root, or `~/.kiro/steering/AGENTS.md` (https://kiro.dev/docs/steering/) | same file serves as global steering | **Always included; no inclusion modes / no frontmatter** |
| Zed | `AGENTS.md` is 7th in the first-match-only project list (https://zed.dev/docs/ai/instructions) | `~/.config/zed/AGENTS.md` (personal) | Project overrides personal; only one project instruction file loads |
| Aider | none native | none native | Via `read: AGENTS.md` in `.aider.conf.yml` |

---

## Part 2 — Agent Skills (https://agentskills.io/specification)

### Directory structure
A skill is a directory containing, at minimum, a `SKILL.md`:
```
skill-name/
├── SKILL.md          # Required: metadata + instructions
├── scripts/          # Optional: executable code
├── references/       # Optional: documentation
├── assets/           # Optional: templates, resources
└── ...               # Any additional files or directories
```
- `scripts/`: self-contained executable code (Python/Bash/JS common; depends on agent implementation), helpful error messages.
- `references/`: on-demand docs (`REFERENCE.md`, `FORMS.md`, domain files); keep files focused/small (less context use).
- `assets/`: static resources (templates, images, data files, schemas).

### `SKILL.md` format
YAML frontmatter followed by Markdown body. Frontmatter fields (official spec table):

| Field | Required | Constraints |
|---|---|---|
| `name` | Yes | Max 64 chars; lowercase letters, numbers, hyphens only; must not start/end with hyphen; **no consecutive hyphens**; **must match the parent directory name** |
| `description` | Yes | 1–1024 chars, non-empty; what the skill does **and when to use it**; include trigger keywords |
| `license` | No | License name or reference to a bundled license file (keep short) |
| `compatibility` | No | Max 500 chars; environment requirements (product, system packages, network); most skills don't need it |
| `metadata` | No | Map of string keys → string values; use reasonably unique key names |
| `allowed-tools` | No | **Experimental.** Space-separated string of pre-approved tools (e.g. `Bash(git:*) Bash(jq:*) Read`); support varies between agents |

Minimal official example:
```markdown
---
name: skill-name
description: A description of what this skill does and when to use it.
---
```
With optional fields:
```markdown
---
name: pdf-processing
description: Extract PDF text, fill forms, merge files. Use when handling PDFs.
license: Apache-2.0
metadata:
  author: example-org
  version: "1.0"
---
```

### Body content
- No format restrictions; recommended: step-by-step instructions, input/output examples, common edge cases.
- The whole file loads on activation → keep `SKILL.md` **under 500 lines**; split detail into referenced files.
- File references: relative paths from skill root; keep references **one level deep** (avoid nested chains).

### Progressive disclosure (official)
1. **Metadata** (~100 tokens): name + description loaded at startup for all skills.
2. **Instructions** (<5000 tokens recommended): full body loaded on activation.
3. **Resources** (as needed): scripts/references/assets loaded only when required.

### Validation & ecosystem
- Reference validator: `skills-ref validate ./my-skill` (library: https://github.com/agentskills/agentskills/tree/main/skills-ref).
- Community registry: **skills.sh** (referenced by Zed docs; install = copy folder into skills root).

### Per-harness support matrix (condensed from sibling files; citations there)

| | Windsurf/Devin | Cline | Roo Code | Kiro | Zed | Aider |
|---|---|---|---|---|---|---|
| `name` | ✓ (unique id; lowercase/numbers/hyphens) | ✓ **must match dir name** | ✓ must match dir/symlink name (1–64, hyphen rules) | ✓ (standard) | ✓ (strict validation; invalid fails to load) | ✗ no skills |
| `description` | ✓ | ✓ ≤1024 | ✓ 1–1024 (trimmed) | ✓ | ✓ ≤1024 recommended (longer loads w/ warning) | — |
| `license`/`compatibility`/`metadata` | not documented | not documented | not documented | not documented | **planned, not yet** | — |
| `allowed-tools` | not documented | not documented | not documented | not documented | not yet | — |
| Extra fields | — | — | — | — | `disable-model-invocation` (Zed-only) | — |
| Project dirs | `.devin/skills/`, `.agents/skills/`, legacy `.windsurf/skills/` | `.cline/skills/`, `.clinerules/skills/`, `.claude/skills/`, `.agents/skills/` | `.roo/skills/`, `.agents/skills/` (+ mode-specific `skills-{mode}/`) | `.kiro/skills/` | `.agents/skills/` (flat only) | — |
| Global dirs | `~/.config/devin/skills/`, `~/.agents/skills/` | `~/.cline/skills/`, `~/.agents/skills/ | `~/.roo/skills/`, `~/.agents/skills/` (+ mode dirs) | `~/.kiro/skills/` | `~/.agents/skills/` | — |
| Same-name precedence | `.devin` over `.windsurf`; plugins separate | ⚠️ **global beats project** (inverted!) | project > global; `.roo/` > `.agents/`; mode dirs top | workspace wins (skills page) vs merged (config page) — ambiguous | project > global | — |
| Invocation | auto + `/skill-name` | auto + `/skill-name` | auto (no slash documented) | `/skill-name` | auto + `/` slash + `@skill` | — |
| Extra constraints | 12k-char rule limits (rules, not skills) | progressive loading ~100 tok/5k tok | 8-level priority scheme; watchers | all surfaces incl. Web/Mobile; embeddable via agent `resources` (`skill://`) | 50KB catalog budget; trusted worktrees only; live reload | — |

---

## Conversion notes (standards level)

1. **AGENTS.md → harness rules is mostly lossless** (plain text in, plain text out) — *except* nesting semantics: only Windsurf/Devin (dir-tree) and Cline (recursive) genuinely load nested AGENTS.md files; Roo/Kiro read the workspace root only; **Zed loads a single first-match file**. Flattening nested AGENTS.md trees into one file loses per-subproject scoping for Roo/Kiro/Zed — concatenate with per-section headers as mitigation, and warn.
2. **Nearest-wins vs first-match vs merge**: when converting *from* a harness with its own precedence (e.g. Roo's mode-rules-then-AGENTS.md-then-general-rules order, Zed's fixed file list), record the original order — re-emitting files in a different order changes effective precedence.
3. **`AGENT.md` (singular) → `AGENTS.md`**: universal migration direction (official symlink recipe exists for backward compat). Devin reads both; Roo prefers AGENTS.md with AGENT.md fallback; Zed lists AGENT.md *before* AGENTS.md (so a repo with both gets AGENT.md in Zed but AGENTS.md-first semantics elsewhere — dedupe!).
4. **Chat-prompts-override-everything** (AGENTS.md FAQ) has no file representation — nothing to convert; note it when users ask whether rules can be "overridden by config."
5. **Skills: `name` must match directory name** in Cline/Roo/Zed (spec requirement too). Renaming a skill during conversion = rename the folder; validate hyphen rules (no leading/trailing/consecutive hyphens, ≤64 chars, lowercase).
6. **Optional spec fields are near-universally ignored**: only Zed documents a roadmap for `license`/`compatibility`/`metadata`/`allowed-tools`; Windsurf/Cline/Roo/Kiro don't document them. Keeping them in frontmatter is usually harmless (YAML parsers ignore unknown keys) but **UNVERIFIED** per harness — safest is to strip on export unless the target documents support.
7. **`allowed-tools` is experimental and vocabulary-divergent**: spec example uses Claude-Code-style tool names (`Bash(git:*)`, `Read`); Roo uses 4 tool *groups* (`read/edit/command/mcp`); Kiro uses `tools`/`excludedTools` lists; Zed uses boolean tool toggles in profiles. No automatic mapping exists — manual conversion required, and most harnesses don't read the field at all.
8. **Directory conventions**: standard is `scripts/` + `references/` + `assets/`; Cline docs illustrate `docs/` + `templates/` + `scripts/`. Any extra files load everywhere (spec: "any additional files"), so normalize to the standard trio on export for portability; don't rename existing dirs unless targeting a doc-strict reviewer.
9. **Progressive disclosure is universal** (~100-token metadata / <5k-token body / on-demand resources): keep exported SKILL.md bodies slim (<500 lines) or Zed's 50KB catalog budget and other harnesses' context windows suffer.
10. **Description quality carries the invocation logic**: harnesses auto-invoke on description match (all except Roo's auto-only... Roo also auto-invokes; the difference is invocation *by slash* which Roo doesn't document). Write descriptions with trigger keywords ("Use when…") per the spec's good/pr poor examples.
11. **Cline's inverted skill precedence** (global > project) breaks the universal "project overrides global" assumption — when syncing a skill set across harnesses, test name collisions in Cline specifically.
12. **Zed's `disable-model-invocation`** is the only cross-harness-ish "manual skill" flag; the equivalents elsewhere are Windsurf rules `trigger: manual` / Kiro steering `inclusion: manual` (rules-level, not skills-level). For skills, "manual-only" is a Zed-only capability; elsewhere a skill is either auto-invocable or effectively private.
13. **No harness in this set documents argument placeholders for skills** ($ARGUMENTS etc.) — skills are context packages, not parameterized commands. Parameterized workflows belong in command/workflow artifacts (Windsurf workflows, Kiro recipes, Roo commands, Cline workflows), where placeholder support is also mostly undocumented (see sibling files).