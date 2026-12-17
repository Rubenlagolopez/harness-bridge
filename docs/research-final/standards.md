# Cross-Tool Standards — AGENTS.md & Agent Skills (Final Reference)

*Merged and verified 2026-12-17 from `docs/research/standards.md` (DeepSeek) and `docs/research-qwen/standards.md` (Qwen), against `agents.md` and `agentskills.io/specification` plus per-harness docs. Unresolved items marked **UNVERIFIED**.*

## Overview & URLs

Two open, vendor-neutral formats shared across harnesses:

1. **AGENTS.md** — "a simple, open format for guiding coding agents" / "README for agents": plain Markdown instructions file. Stewarded by the **Agentic AI Foundation (AAIF)** under the Linux Foundation; emerged from collaboration among OpenAI Codex, Amp, Jules (Google), Cursor, Factory; used by "over 60k open-source projects" [S1].
2. **Agent Skills** — directory + `SKILL.md` specification for portable instruction packages with optional scripts/references/assets, using progressive disclosure [S3].

Citations:

- [S1] AGENTS.md site (examples, FAQ, supported agents, About): https://agents.md/
- [S2] AGENTS.md GitHub repo: https://github.com/agentsmd/agents.md
- [S3] Agent Skills specification: https://agentskills.io/specification
- [S4] Agent Skills docs index / reference validator `skills-ref`: https://agentskills.io/llms.txt ; https://github.com/agentskills/agentskills/tree/main/skills-ref
- [S5] Agent Plugins spec (Kiro Powers / Devin plugin compat): https://agent-plugins.org/
- [S6] Agent Skills community registry: https://skills.sh
- Harness details verified in sibling final files: [windsurf](./windsurf.md), [cline](./cline.md), [roo-code](./roo-code.md), [kiro](./kiro.md), [aider](./aider.md), [zed](./zed.md)

---

## 1. Project / global instruction & memory files — AGENTS.md

### What it is

- Markdown file named `AGENTS.md` at repo root (and optionally subdirectories/packages) containing agent-focused instructions: setup/build/test commands, code style, testing, PR/commit rules, security notes, etc. [S1].
- **Format:** plain Markdown ("just standard Markdown. Use any headings you like; the agent simply parses the text you provide") [S1].
- **Schema/required fields:** **None.** "Are there required fields? No." No YAML frontmatter, no schema, no field names defined by format [S1].
- **Filename:** `AGENTS.md` uppercase; `AGENT.md` (singular) legacy/alternative name; official migration recipe: `mv AGENT.md AGENTS.md && ln -s AGENTS.md AGENT.md` for backward compatibility [S1].

### Locations (standard vs per harness)

| Scope | Standard | Per-tool global conventions |
|---|---|---|
| Project | `AGENTS.md` at repo root; additional `AGENTS.md` in subdirectories/packages ("Place another AGENTS.md inside each package") [S1] | Root and nesting behavior varies: Devin/Windsurf reads workspace root + every dir between root and working dir + `~/.config/devin/AGENTS.md` global (plus `AGENT.md`, `AGENTS.local.md`, `.windsurfrules`, `CLAUDE.md`); Cline reads project-root `AGENTS.md` + `~/.agents/AGENTS.md` global (recursive discovery UNVERIFIED/outdated); Roo reads workspace-root `AGENTS.md`/`AGENT.md` only; Kiro reads root, **any subdirectories throughout workspace**, and `~/.kiro/steering/AGENTS.md`, always-on no inclusion modes; Zed reads personal `~/.config/zed/AGENTS.md` plus **one** project file (first match in 9-name list); Aider only via `read: AGENTS.md` in `.aider.conf.yml` |
| Global/user | **Not defined by AGENTS.md specification** — per-tool convention [S1] | Cline `~/.agents/AGENTS.md`; Devin `~/.config/devin/AGENTS.md`; Zed `~/.config/zed/AGENTS.md`; Kiro `~/.kiro/steering/AGENTS.md`; Aider via `read:` in `~/.aider.conf.yml`; Roo no global AGENTS.md documented |

### Minimal example [S1]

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

### Precedence / merge / nesting

- **Nested files:** "Place another AGENTS.md inside each package. Agents automatically read the nearest file in the directory tree, so the closest one takes precedence and every subproject can ship tailored instructions." OpenAI repo had 88 AGENTS.md files at time of writing [S1].
- **Conflicts:** "The closest AGENTS.md to the edited file wins; explicit user chat prompts override everything." [S1]
- **Imports (`@file` etc.):** **not part of spec** — not defined/not supported by standard; some tools layer own syntaxes [S1].
- **Argument placeholders:** none defined — not part of format.
- **Size limits:** none defined by format.
- **Testing commands:** if listed, compatible agents attempt to run relevant programmatic checks and fix failures before finishing [S1].
- Tool-specific discovery varies: Cascade legacy subdir AGENTS.md auto-glob `<dir>/**` (legacy docs, UNVERIFIED current); Devin/Kiro load nested files as always-on; Roo root only; Zed single first-match file.

### Tool configuration for AGENTS.md (official FAQ) [S1]

**Aider** (`.aider.conf.yml`):

```yaml
read: AGENTS.md
```

**Gemini CLI** (`.gemini/settings.json`):

```json
{ "context": { "fileName": "AGENTS.md" } }
```

### Adopters listed on agents.md [S1]

Codex (OpenAI), Jules (Google), Factory, Aider, goose (Block), opencode, Zed, Warp, VS Code, Devin (Cognition), Autopilot & Coded Agents (UiPath), Junie (JetBrains), Amp, Cursor, RooCode, Gemini CLI, Kilo Code, Phoenix, Semgrep, GitHub Copilot, Ona, Windsurf (Cognition), Augment Code. (Cline, Kiro also read AGENTS.md per their docs.)

---

## 2. Scoped / conditional rules — nested AGENTS.md only

- AGENTS.md format has **no frontmatter, no triggers, no glob patterns, no `alwaysApply`/`paths` fields, no manual/agent-decided activation** — **not supported by standard** [S1].
- Only scoping mechanism is **directory nesting** ("closest AGENTS.md to edited file wins") [S1].
- Tool implementations vary: delegated to harness files (Kiro supports nested; Devin/Windsurf nested along path; Roo root only; Zed one project file; Cascade legacy auto-glob per older docs).

---

## 3. Skills — Agent Skills open standard

### Directory structure [S3]

```text
skill-name/
├── SKILL.md          # Required: metadata + instructions
├── scripts/          # Optional: executable code
├── references/       # Optional: documentation
├── assets/           # Optional: templates, resources
└── ...               # Any additional files or directories
```

- `SKILL.md` **must** contain YAML frontmatter followed by Markdown content [S3].
- `scripts/`: executable code agents can run (self-contained or document dependencies; languages depend on agent implementation; common Python/Bash/JS) [S3].
- `references/`: additional docs read on demand (`REFERENCE.md`, `FORMS.md`, domain files); keep focused/small [S3].
- `assets/`: static resources — templates, images/diagrams, data files/schemas [S3].
- Any additional files/directories allowed beyond required `SKILL.md` [S3].

### `SKILL.md` frontmatter schema (exact fields from spec) [S3]

| Field | Required | Type & constraints | Meaning |
|---|---|---|---|
| `name` | **yes** | string; 1–64 chars; only lowercase unicode alphanumeric `a-z`, `0-9` and hyphens `-`; must not start/end with `-`; must not contain `--`; **must match parent directory name** | Skill identifier |
| `description` | **yes** | string; 1–1024 chars; non-empty | What skill does **and when to use it**; include specific keywords/trigger phrases |
| `license` | no | string | License name or reference to bundled license file; keep short (e.g. `Apache-2.0`, `Proprietary. LICENSE.txt has complete terms`) |
| `compatibility` | no | string; 1–500 chars if provided | Environment requirements (intended product, system packages, network access, etc.); most skills don't need it |
| `metadata` | no | map from string keys to string values | Additional properties not defined by spec (e.g. `author`, `version: "1.0"`); use reasonably unique keys |
| `allowed-tools` | no | **space-separated string** of pre-approved tools (e.g. `Bash(git:*) Bash(jq:*) Read`) | **Experimental**: tools pre-approved to run; support varies between agents |

No other fields in specification. Client-specific fields seen in harness docs are extensions outside standard: Zed `disable-model-invocation`; Devin/Windsurf `argument-hint`, `model`, `subagent`, `agent`, `permissions`, `triggers`, plus **YAML-list** `allowed-tools` with auto-approve (not restriction) semantics; Kiro MCP-served skills & `skill://`; Roo mode-targeting `skills-{modeSlug}/` dirs; Cline `docs/`/`templates/` conventions.

### Minimal examples [S3]

Minimal:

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

Good vs poor descriptions [S3]:

```yaml
description: Extracts text and tables from PDF files, fills PDF forms, and merges multiple PDFs. Use when working with PDF documents or when the user mentions PDFs, forms, or document extraction.
```
```yaml
description: Helps with PDFs.
```

`compatibility` examples: `Designed for Claude Code (or similar products)`, `Requires git, docker, jq, and access to the internet`, `Requires Python 3.14+ and uv` [S3].

### Body content

- Markdown after frontmatter: no format restrictions; recommended sections: step-by-step instructions, examples of inputs/outputs, common edge cases. Agent loads **entire** file on activation; split longer content into referenced files [S3].

### Progressive disclosure (normative guidance) [S3]

1. **Metadata** (~100 tokens): `name` + `description` loaded at startup for all skills.
2. **Instructions** (< 5,000 tokens recommended): full `SKILL.md` body loaded when activated.
3. **Resources** (as needed): `scripts/`, `references/`, `assets/` loaded only when required.
- Keep `SKILL.md` **under 500 lines**; move detail to separate files.

### File references [S3]

- Use **relative paths from skill root** (`references/REFERENCE.md`, `scripts/extract.py`).
- Keep references **one level deep** from `SKILL.md`; avoid deeply nested chains.

### Validation & ecosystem [S3][S4][S6]

```bash
skills-ref validate ./my-skill
```

- Reference validator checks `SKILL.md` frontmatter validity and naming conventions [S4].
- Community registry **skills.sh** referenced by Zed docs; install by copying skill folder into skills root [S6].

### Limits summary

- `name` ≤64 chars lowercase `a-z0-9-` no leading/trailing/consecutive hyphen, must match parent dir; `description` 1–1024 chars non-empty; `compatibility` ≤500 chars; `SKILL.md` body <500 lines / <5000 tokens recommended; metadata ~100 tokens per skill [S3].
- No limit on number of skills or total catalog size in spec; implementations add own (e.g. Zed 50KB catalog budget).

### Per-harness support matrix (corrected; citations in harness finals)

| | Windsurf/Devin | Cline | Roo Code | Kiro | Zed | Aider |
|---|---|---|---|---|---|---|
| `name` | directory name identifier; frontmatter display name; lowercase/numbers/hyphens recommended | must exactly match directory name | must exactly match directory/symlink name; 1–64; hyphen rules | must match folder name; lowercase/numbers/hyphens; ≤64 | validates charset/length/hyphen rules; **should** match folder name; invalid fails load | no skills |
| `description` | shown in completions, drives auto-invoke | required; max 1024 | required; 1–1024 trimmed | required; max 1024 | required; ≤1024 recommended; longer loads with warning | — |
| `license` / `compatibility` / `metadata` | not documented | not documented | not documented | **documented optional fields** | planned future, not yet supported | — |
| `allowed-tools` | **documented YAML list**, auto-approve (not restriction); not applied in subagent skills | not documented | not documented | not listed (UNVERIFIED) | not yet supported | — |
| Extra fields | `argument-hint`, `model`, `subagent`, `agent`, `permissions`, `triggers`, `name`, `description` | none documented | none documented (mode targeting via dirs) | `license`,`compatibility`,`metadata`; extras via agent resources | `disable-model-invocation` | — |
| Project dirs | `.devin/skills/`, `.agents/skills/`, legacy `.windsurf/skills/`, `.claude/skills/`, `.github/skills/`, `.codex/skills/`, `.kiro/skills/` (import/read per read_config_from) | `.cline/skills/`, `.clinerules/skills/`, `.claude/skills/`, `.agents/skills/` | `.roo/skills/`, `.agents/skills/`, mode dirs `.roo/skills-{mode}/`, `.agents/skills-{mode}/` | `.kiro/skills/` (all surfaces), `.agents/skills/` CLI 3.7.1+ | `.agents/skills/` (flat only) | — |
| Global dirs | `~/.config/devin/skills/`, `~/.agents/skills/`, imported `~/.codeium/<channel>/skills/`, `~/.claude/skills/`, `~/.copilot/skills/`, `~/.codex/skills/`, `~/.kiro/skills/` | `~/.cline/skills/`, `~/.agents/skills/` | `~/.roo/skills/`, `~/.agents/skills/`, mode dirs | `~/.kiro/skills/` (IDE/CLI), `~/.agents/skills/` CLI 3.7.1+ | `~/.agents/skills/` | — |
| Same-name precedence | `.devin`/imports vs `.windsurf` preference; exact skill collision precedence undocumented UNVERIFIED | ⚠️ **global beats project** (inverted) | project > global; `.roo/` > `.agents/`; 8-level order incl mode dirs | workspace wins (skills page) vs all scopes merged (config page) — **UNVERIFIED conflict** | project > global | — |
| Invocation | auto on description match + `/skill-name`; plugin `/<plugin>:<skill>` | auto + `/skill-name` | auto + **skills as slash commands (v3.51.0 changelog)** | auto + `/skill-name`; trailing args as extra context; `$ARGUMENTS`/`${N}` body substitution **CLI-only** | auto + `/skill-name` + `@skill`; `disable-model-invocation` hides from model | — |
| Custom agent/embedding | skill `subagent:`/`agent:` frontmatter | — | — | agent `resources: ["skill://..."]`; default inheritance docs conflict | — | — |
| Other constraints | 12k rule limits (rules, not skills); `permissions` additive inline only | progressive ~100 tok metadata / <5k tok body; toggles; 50? none | mode dirs; watchers; symlinks | all surfaces incl Web/Mobile project; 30k-char full-load IDE 1.4.178+ | 50KB catalog; trusted worktrees; live reload; agent cannot edit SKILL.md | — |

---

## 4. Custom slash commands / workflows — not part of these standards

- AGENTS.md defines no command/prompt template format [S1].
- Agent Skills defines no argument/placeholder syntax (`$ARGUMENTS`, `${1}`, `{{args}}` not in spec) and no separate command file format; skill invoked as slash command is client-side behavior, not standardized [S3]. Client-specific extension: **Kiro CLI substitutes `$ARGUMENTS` and `${N}` in skill bodies (IDE passes text without substitution)** [Kiro skills]. Roo Code v3.51.0 exposes skills as slash commands with fallback execution (changelog; docs page lags).
- Harness-specific command/workflow artifacts (Windsurf/Devin workflows & skills, Kiro CLI prompts & workflows, Roo commands with YAML frontmatter, Cline legacy workflows, Zed skills-as-slash) are outside both standards — see harness finals.

---

## 5. Subagents / custom agents / chat modes — not part of these standards

- AGENTS.md: no agent definitions/profiles [S1].
- Agent Skills: skill is instruction package, not executable agent/persona; no subagent/tool-restriction fields in spec (`allowed-tools` only experimental pre-approval) [S3].

---

## 6. MCP server config — not part of these standards

Neither AGENTS.md nor Agent Skills specifies MCP configuration. MCP is separate protocol with own docs (https://modelcontextprotocol.io/) [S1][S3].

---

## 7. Hooks — not part of these standards

Neither standard defines lifecycle hooks or hook configuration [S1][S3]. (Zed Tasks `hooks` field is unrelated worktree automation; Kiro/Devin/Cline hooks are client-specific.)

---

## 8. Permissions / settings — not part of these standards

- No permission file or allow/deny policy format defined. Only permission-adjacent field is experimental `allowed-tools` pre-approval field in Agent Skills frontmatter [S3].
- Tool-specific permission systems (Zed `agent.tool_permissions`, Devin `permissions`, Kiro `permissions.rules`, Cline/Roo toggles/mode groups, etc.) outside both standards.

---

## 9. Plugins / extension bundles — not part of these standards (adjacent specs)

- Neither AGENTS.md nor Agent Skills defines plugin/bundle manifest. However **Agent Skills are standard payload inside plugin bundles**:
  - Devin plugins bundle `skills/<name>/SKILL.md` with `.devin-plugin/plugin.json`; also load Claude plugin and Agent Plugins 1.0.0 layouts and bare skills repos [Devin plugins].
  - Kiro **Powers** follow **Agent Plugins** spec ([S5]): directory with required `plugin.json`, `skills/` (Agent Skills), optional `mcp.json`; legacy `POWER.md` powers still work [Kiro powers].
- Agent Plugins 1.0.0 spec https://agent-plugins.org/ [S5] — detailed manifest schema not researched here (**UNVERIFIED**; see Kiro/Devin finals for observed fields).

---

## Tool names / model names referenced inside artifacts

- **Agent Skills:** only experimental `allowed-tools` references tools, as **space-separated string** in Claude-Code-style notation, doc example `allowed-tools: Bash(git:*) Bash(jq:*) Read` [S3]. Spec does not enumerate tool names or define canonical vocabulary; support varies. No model names in spec fields. (Devin/Windsurf use a non-standard YAML list with `read`, `edit`, `grep`, `glob`, `exec`, `mcp__<server>__<tool>` and auto-approve semantics.)
- **AGENTS.md:** no tool names or model names part of schema; authors mention concrete CLI commands (`pnpm install`, `pnpm test`) as free text [S1].

---

## Conversion notes (what is lossy)

**AGENTS.md portability**
- AGENTS.md is the most portable instruction artifact: plain Markdown, no fields, read natively by ~20+ tools (Codex, Cursor, Copilot/VS Code, Cline, Kiro, Roo Code root only, Zed, Windsurf/Devin, Aider via `read:`, Gemini CLI via `context.fileName`, etc.) [S1] + harness finals.
- Lossy for **scoped/conditional** semantics: converting glob rules (Cline `paths`, Kiro `fileMatch`, Windsurf `trigger: glob`), agent-decided rules (Windsurf `model_decision`, Kiro `auto`), or manual rules/workflows into AGENTS.md flattens them into always-on context. Conversely nested-directory scoping only honored by some tools (Kiro all subdirs; Devin/Dir tree; Cascade legacy; Roo root only; Zed single first-match file).
- Word/character limits, imports, placeholder syntax are tool extensions; anything relying on them lost in AGENTS.md.
- Global AGENTS.md has no standard path; emit per-tool locations or document manual placement. For Aider emit `.aider.conf.yml` with `read: AGENTS.md`.

**Agent Skills portability**
- **Universally portable:** directory `SKILL.md` with `name` matching folder, `description`, Markdown body, optional `scripts/`/`references/`/`assets/` folders. Kiro, Cline, Roo Code, Zed, Windsurf/Devin all read Agent Skills; Claude/Copilot/Codex skill dirs imported by Devin and read/auto-detected by Cline (`.claude/skills/`), plus cross-agent `.agents/skills/` shared by Cline/Roo/Kiro CLI 3.7.1+/Devin/Zed (Zed flat only) [S3 + harness finals].
- **`allowed-tools` is incompatible across clients:** spec says *space-separated string*, experimental, pre-approved tools. Devin/Windsurf use **YAML list** of `read|edit|grep|glob|exec|mcp__server__tool` with **auto-approve (not restriction)** semantics for skills, and separate restrictive `allowed-tools` list for subagent profiles. Kiro does not list `allowed-tools`; Cline/Roo/Zed docs don't document support (Zed plans future). Converting restrictive subagent `allowed-tools` into skill `allowed-tools` loses restriction (and vice versa; space-separated spec string is not Devin's YAML-list format).
- **Optional spec fields (`license`, `compatibility`, `metadata`)** documented by **Kiro** (skills page) and planned by Zed ("near future"); Cline/Roo/Windsurf/Devin docs don't mention them → dropped/ignored when targeting those harnesses (UNVERIFIED whether ignored or error; parsers usually ignore unknown YAML keys).
- **Client extensions not in spec:** Zed `disable-model-invocation` (manual-only), Kiro MCP-served skills and `skill://` resources, Devin `argument-hint`, `model`, `subagent`, `agent`, `permissions`, `triggers` + YAML `allowed-tools`, Roo mode-targeting via `skills-{modeSlug}/` dirs, Cline `docs/`+`templates/` convention vs spec `references/`+`assets/`. Strip or remap when converting; when converting into these tools, extras lost if only spec fields emitted.
- **Naming/length constraints:** spec requires lowercase `a-z0-9-`, ≤64 chars, no leading/trailing/consecutive hyphens, `name` == folder name. Cline and Roo enforce name == directory; Kiro requires name == folder; Zed validates charset/length and says folder "should" match (not explicit equality failure). Descriptions: spec ≤1024; Cline max 1024; Roo 1–1024 trimmed; Kiro max 1024; Zed longer descriptions load with warning. Long descriptions may hit Zed 50KB catalog budget.
- **Layout/flatness:** Zed requires direct children of `.agents/skills/`; Cline/Roo/Kiro/Devin allow own roots; sharing best via `.agents/skills/` where supported.
- **Argument substitution varies:** spec defines none; **Kiro CLI substitutes `$ARGUMENTS`/`${N}` in skill bodies (IDE does not)**; other harnesses don't document skill-body substitution. Templates relying on placeholders show literal tokens elsewhere.
- **Progressive disclosure budget:** spec recommends <5k tokens/<500 lines; implementations add quirks (Kiro IDE 1.4.178+ loads ≥30,000-char skills in full when room; Roo reads full SKILL.md via `read_file`; Cline via `skills` tool; Zed cap 50KB catalog).
- **Same-name precedence differs:** Cline global beats project (inverted); Roo 8-level project > global, `.roo` > `.agents`, mode dirs top; Kiro workspace wins (skills page) vs merged (config page) UNVERIFIED; Zed project > global; Devin import roots preference.
- **Directory conventions:** standard `scripts/` + `references/` + `assets/`; Cline docs use `docs/` + `templates/` + `scripts/`; all extra files load everywhere (spec allows additional files), normalize on export for portability without renaming existing dirs unnecessarily.
- **Client plugins:** Devin agent plugins, Kiro Powers/Agent Plugins, Cline plugins, Zed extensions are client-specific; only skills payload is portable.
