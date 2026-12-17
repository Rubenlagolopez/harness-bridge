# Cross-Tool Standards — AGENTS.md & Agent Skills (`standards.md`)

*Researched 2026-12-17. Claims cite the official standard URLs below; anything not confirmed is marked **UNVERIFIED**.*

## Overview & doc URLs consulted

This file covers the two open, vendor-neutral formats that most harnesses now share:

1. **AGENTS.md** — "a simple, open format for guiding coding agents" / "README for agents": plain Markdown instructions file. Stewarded by the **Agentic AI Foundation** under the Linux Foundation; emerged from collaboration among OpenAI Codex, Amp, Jules (Google), Cursor, and Factory; used by "over 60k open-source projects" [S1].
2. **Agent Skills** — directory + `SKILL.md` specification for portable instruction packages with optional scripts/references/assets, using progressive disclosure [S3].

Reference keys:

- [S1] AGENTS.md site (examples, FAQ, supported agents, About): https://agents.md/
- [S2] AGENTS.md GitHub repo: https://github.com/agentsmd/agents.md
- [S3] Agent Skills specification: https://agentskills.io/specification
- [S4] Agent Skills docs index: https://agentskills.io/llms.txt ; reference validator `skills-ref`: https://github.com/agentskills/agentskills/tree/main/skills-ref
- [S5] Agent Plugins spec (referenced by Kiro Powers / Devin plugin compat): https://agent-plugins.org/

---

## 1. Project / global instruction & memory files — AGENTS.md

### What it is

- A Markdown file named `AGENTS.md` placed at the root of a repository (and optionally in subdirectories/packages) containing agent-focused instructions: setup commands, code style, testing instructions, PR/commit rules, security notes, etc. [S1].
- **Format:** plain Markdown ("AGENTS.md is just standard Markdown. Use any headings you like; the agent simply parses the text you provide") [S1].
- **Schema / required fields:** **None.** "Are there required fields? No." No YAML frontmatter, no schema, no field names are defined by the format [S1].
- **Filename:** `AGENTS.md` uppercase; `AGENT.md` (singular) is mentioned as a legacy/alternative name users migrate from (`mv AGENT.md AGENTS.md && ln -s AGENTS.md AGENT.md` for backward compatibility) [S1].

### Locations

| Scope | Path | Notes |
|---|---|---|
| Project | `AGENTS.md` at repo root; additional `AGENTS.md` in subdirectories/packages | Root = project-level; nested files for monorepos/subprojects ("Place another AGENTS.md inside each package") [S1] |
| Global / user | **Not defined by the AGENTS.md specification.** Each tool invents its own location: e.g. Cline `~/.agents/AGENTS.md`, Devin `~/.config/devin/AGENTS.md`, Zed `~/.config/zed/AGENTS.md`, Kiro `~/.kiro/steering/AGENTS.md`, Aider via `read: AGENTS.md` in `~/.aider.conf.yml`/repo config; Roo Code only workspace root | Per-tool convention, not standard [S1] |

### Minimal real example (from agents.md)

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
(source: [S1])

### Precedence / merge / nesting

- **Nested files:** "Place another AGENTS.md inside each package. Agents automatically read the nearest file in the directory tree, so the closest one takes precedence and every subproject can ship tailored instructions." Example: OpenAI's repo had 88 AGENTS.md files at time of writing [S1].
- **Conflicts:** "The closest AGENTS.md to the edited file wins; explicit user chat prompts override everything." [S1]
- **Imports (`@file` etc.):** **not part of the spec** — not defined/not supported by the standard; some tools layer their own import syntaxes on top [S1].
- **Argument placeholders:** none defined — not part of the format [S1].
- **Size limits:** none defined by the format — not part of the spec [S1].
- **Testing commands:** if you list test commands, the agent will attempt to run relevant programmatic checks and fix failures before finishing [S1].

### Tool configuration for AGENTS.md (from FAQ)

- **Aider** (`.aider.conf.yml`):
  ```yaml
  read: AGENTS.md
  ```
- **Gemini CLI** (`.gemini/settings.json`):
  ```json
  { "context": { "fileName": "AGENTS.md" } }
  ```
  (both quoted from [S1])

### Adopters listed on agents.md

Codex (OpenAI), Jules (Google), Factory, Aider, goose (Block), opencode, Zed, Warp, VS Code, Devin (Cognition), Autopilot & Coded Agents (UiPath), Junie (JetBrains), Amp, Cursor, RooCode, Gemini CLI, Kilo Code, Phoenix, Semgrep, GitHub Copilot, Ona, Windsurf (Cognition), Augment Code [S1]. (Also natively read by Cline, Kiro, and Roo Code per their docs — see `cline.md`, `kiro.md`, `roo-code.md`.)

---

## 2. Scoped / conditional rules — nested AGENTS.md only

- The AGENTS.md format has **no frontmatter, no triggers, no glob patterns, no `alwaysApply`/`paths` fields, and no manual/agent-decided activation** — **not supported by the standard** [S1].
- The only scoping mechanism is **directory nesting** ("closest AGENTS.md to the edited file wins") [S1].
- How tools implement discovery varies (Cascade root=always-on + subdir=auto-glob `<dir>/**`; Devin/Kiro load nested files as always-on along the root→CWD path; Roo only root; Zed only one project instruction file) — see harness files [`windsurf.md`](./windsurf.md), [`kiro.md`](./kiro.md), [`roo-code.md`](./roo-code.md), [`zed.md`](./zed.md) for details and citations.

---

## 3. Skills — Agent Skills open standard

### Directory structure

```text
skill-name/
├── SKILL.md          # Required: metadata + instructions
├── scripts/          # Optional: executable code
├── references/       # Optional: documentation
├── assets/           # Optional: templates, resources
└── ...               # Any additional files or directories
```
(source: [S3])

- `SKILL.md` **must** contain YAML frontmatter followed by Markdown content [S3].
- `scripts/`: executable code agents can run (self-contained or document dependencies; languages depend on agent implementation) [S3].
- `references/`: additional docs read on demand (`REFERENCE.md`, `FORMS.md`, domain files); keep individual reference files focused [S3].
- `assets/`: static resources — templates (document/config), images/diagrams, data files (lookup tables, schemas) [S3].
- Any additional files/directories are allowed beyond the required `SKILL.md` [S3].

### `SKILL.md` frontmatter schema (exact fields from spec)

| Field | Required | Type & constraints | Meaning |
|---|---|---|---|
| `name` | **yes** | string; **max 64 characters**; only lowercase unicode alphanumeric `a-z`, `0-9` and hyphens `-`; must not start or end with `-`; must not contain consecutive hyphens `--`; **must match the parent directory name** | Skill identifier [S3] |
| `description` | **yes** | string; **1–1024 characters**; non-empty | What the skill does **and when to use it**; should include specific keywords to help agents identify relevant tasks [S3] |
| `license` | no | string | License name or reference to a bundled license file; keep short (e.g. `Apache-2.0`, or `Proprietary. LICENSE.txt has complete terms`) [S3] |
| `compatibility` | no | string; **max 500 characters** if provided | Environment requirements (intended product, system packages, network access, etc.); most skills do not need it [S3] |
| `metadata` | no | map from **string keys to string values** | Additional properties not defined by the spec (e.g. `author`, `version: "1.0"`); use reasonably unique key names to avoid conflicts [S3] |
| `allowed-tools` | no | **space-separated string** of pre-approved tools (e.g. `Bash(git:*) Bash(jq:*) Read`) | **Experimental**: tools pre-approved to run; support varies between agent implementations [S3] |

> There are no other fields in the specification. Client-specific fields seen in harness docs (e.g. Zed `disable-model-invocation`, Windsurf/Devin `argument-hint`, `model`, `subagent`, `agent`, `permissions`, `triggers`) are **extensions outside the standard** — see harness files and conversion notes below.

### Minimal examples (from spec)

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
(source: [S3])

Good vs poor descriptions from spec:

```yaml
description: Extracts text and tables from PDF files, fills PDF forms, and merges multiple PDFs. Use when working with PDF documents or when the user mentions PDFs, forms, or document extraction.
```
```yaml
description: Helps with PDFs.
```
(source: [S3])

`compatibility` examples: `Designed for Claude Code (or similar products)`, `Requires git, docker, jq, and access to the internet` [S3].

### Body content

- Markdown after frontmatter: no format restrictions; recommended sections: step-by-step instructions, examples of inputs/outputs, common edge cases. The agent loads the **entire** file once it activates the skill, so split longer content into referenced files [S3].

### Progressive disclosure (normative guidance)

1. **Metadata** (~100 tokens): `name` + `description` loaded at startup for all skills [S3].
2. **Instructions** (**< 5,000 tokens recommended**): full `SKILL.md` body loaded when activated [S3].
3. **Resources** (as needed): `scripts/`, `references/`, `assets/` files loaded only when required [S3].
- Keep `SKILL.md` **under 500 lines**; move detailed reference material to separate files [S3].

### File references

- Use **relative paths from the skill root** (`references/REFERENCE.md`, `scripts/extract.py`) [S3].
- Keep references **one level deep** from `SKILL.md`; avoid deeply nested reference chains [S3].

### Validation

- Reference library `skills-ref` validates `SKILL.md` frontmatter and naming conventions [S3][S4]:
  ```bash
  skills-ref validate ./my-skill
  ```

### Limits summary

- `name` ≤64 chars; `description` ≤1024 chars (non-empty); `compatibility` ≤500 chars; `SKILL.md` body <500 lines / <5000 tokens recommended; metadata ~100 tokens per skill [S3].
- No limit stated on number of skills or total catalog size (implementations add their own, e.g. Zed's 50KB catalog cap) [S3][`zed.md`].

---

## 4. Custom slash commands / workflows — not part of these standards

- AGENTS.md defines no command/prompt template format [S1].
- Agent Skills defines no argument/placeholder syntax (`$ARGUMENTS`, `${1}`, `{{args}}` are not in the spec) and no separate command file format; a skill invoked as a slash command is a client-side behavior, not standardized [S3]. (Kiro, Claude Code, etc. layer client-specific argument substitution on top for skills — see `kiro.md`.)

## 5. Subagents / custom agents / chat modes — not part of these standards

- AGENTS.md: no agent definitions/profiles [S1].
- Agent Skills: a skill is an instruction package, not an executable agent/persona; no subagent/tool-restriction fields in the spec (`allowed-tools` is only pre-approval, experimental) [S3].

## 6. MCP server config — not part of these standards

Neither AGENTS.md nor Agent Skills specifies MCP configuration. MCP is a separate protocol with its own docs (https://modelcontextprotocol.io/) [S1][S3].

## 7. Hooks — not part of these standards

Neither standard defines lifecycle hooks or hook configuration [S1][S3].

## 8. Permissions / settings — not part of these standards

- No permission file or allow/deny policy format is defined. The only permission-adjacent field is the experimental `allowed-tools` pre-approval string in Agent Skills frontmatter [S3].
- Tool-specific permission systems (Zed `agent.tool_permissions`, Devin `permissions`, Kiro `permissions.rules`, Cline/Roo toggles/rule files, etc.) are outside both standards — see harness files.

## 9. Plugins / extension bundles — not part of these standards (adjacent specs)

- Neither AGENTS.md nor Agent Skills defines a plugin/bundle manifest. However, **Agent Skills are the standard payload format inside plugin bundles**:
  - Devin plugins bundle `skills/<name>/SKILL.md` with `.devin-plugin/plugin.json` and optionally load Agent Plugins 1.0.0 / Claude plugin layouts (see [`windsurf.md`](./windsurf.md)).
  - Kiro **Powers** follow the **Agent Plugins** specification ([S5]): directory with required `plugin.json`, `skills/` (Agent Skills), optional `mcp.json`; legacy `POWER.md` powers still work (see [`kiro.md`](./kiro.md)).
- Agent Plugins 1.0.0 spec: https://agent-plugins.org/ [S5] — detailed manifest schema not researched here (**UNVERIFIED**).

---

## Tool names / model names referenced inside artifacts

- **Agent Skills:** only the experimental `allowed-tools` field references tools, as a **space-separated string** in Claude-Code-style notation: doc example `allowed-tools: Bash(git:*) Bash(jq:*) Read` [S3]. The spec does not enumerate tool names or define a canonical tool vocabulary; support varies by client. No model names.
- **AGENTS.md:** no tool names or model names are part of the schema; authors mention concrete CLI commands (e.g. `pnpm install`, `pnpm test`) as free text [S1].

---

## Conversion notes (what is lossy)

**AGENTS.md portability**
- AGENTS.md is the most portable instruction artifact: plain Markdown, no fields, read natively by ~20+ tools (Codex, Cursor, Copilot/VS Code, Cline, Kiro, Roo Code (root only), Zed, Windsurf/Devin, Aider via `read:`, Gemini CLI via `context.fileName`, etc.) [S1].
- Lossy for **scoped/conditional** semantics: converting glob rules (Cline `paths`, Kiro `fileMatch`, Windsurf `trigger: glob`), agent-decided rules (Windsurf `model_decision`, Kiro `auto`), or manual rules/workflows into AGENTS.md flattens them into always-on context. Conversely, AGENTS.md nested-directory scoping is only honored by some tools (Kiro, Devin, Cascade; Roo only root; Zed only a single project file) — see harness files.
- Word/character limits, imports, and placeholder syntax are tool extensions; anything relying on them is lost in AGENTS.md.
- Global AGENTS.md has no standard path; emit per-tool locations or document manual placement.

**Agent Skills portability**
- **Universally portable:** directory `SKILL.md` with `name` matching folder, `description`, Markdown body, and optional `scripts/`/`references/`/`assets/` folders. Kiro, Cline, Roo Code, Zed, Windsurf/Devin all read Agent Skills; Claude/Copilot/Codex skill dirs are imported by Devin and read in place/auto-detected by Cline (`.claude/skills/`) [S3 + harness docs].
- **`allowed-tools` is incompatible across clients:** spec says *space-separated string*, experimental, pre-approved tools. Devin/Windsurf use a **YAML list** of `read|edit|grep|glob|exec|mcp__server__tool` with **auto-approve (not restriction)** semantics for skills, and a separate restrictive `allowed-tools` list for subagent profiles. Cline, Roo, Kiro and Zed docs do not document `allowed-tools` support. Converting a restrictive subagent `allowed-tools` list into a skill `allowed-tools` field loses the restriction (and vice versa, a space-separated spec string is not the YAML-list format Devin expects).
- **Optional spec fields (`license`, `compatibility`, `metadata`)** are documented only by Kiro; Zed says they plan to support other spec fields "in the near future"; Cline/Roo/Windsurf/Devin docs don't mention them → dropped/ignored when targeting those harnesses.
- **Client extensions not in the spec:** Zed `disable-model-invocation` (manual-only), Kiro MCP-served skills and `skill://` resources, Devin `argument-hint`, `model`, `subagent`, `agent`, `permissions`, `triggers`, Roo mode-targeting via `skills-{modeSlug}/` directories, Cline `docs/`+`templates/` convention vs spec `references/`+`assets/`. These must be stripped or remapped when converting to other tools; when converting *into* these tools, their extras are what is lost if only spec fields are emitted.
- **Naming/length constraints:** spec requires lowercase `a-z0-9-`, ≤64 chars, no leading/trailing/consecutive hyphens, and `name` == folder name. Cline and Roo enforce name == directory; Kiro requires name == folder; Zed validates charset/length and says folder "should" match. Descriptions: spec ≤1024; Cline max 1024; Roo 1–1024 trimmed; Kiro max 1024; Zed loads longer descriptions with a warning. Long descriptions may also hit Zed's 50KB catalog budget.
- **Layout/flatness:** Zed requires skills to be direct children of `.agents/skills/`; Kiro/Devin/Cline/Roo allow their own skill roots; cross-tool sharing works best via `.agents/skills/` where supported (Zed global `.agents/skills/`, Cline `.agents/skills/`, Roo `.agents/skills/`, Kiro CLI 3.7.1+ `.agents/skills/`, Devin `.agents/skills/`) [harness docs].
- **Argument substitution varies:** spec defines none; Kiro CLI substitutes `$ARGUMENTS`/`${N}` in skill bodies (IDE does not); other harnesses don't document skill-body substitution. Templates relying on placeholders will show literal tokens elsewhere.
- **Progressive disclosure budget:** spec recommends body <5k tokens / <500 lines; implementations add their own loading quirks (Kiro IDE 1.4.178+ loads ≥30,000-char skills in full when room; Roo reads full SKILL.md via `read_file`; Cline via `skills` tool).
