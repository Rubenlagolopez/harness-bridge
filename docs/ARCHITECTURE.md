# harness-bridge — Architecture & Build Spec

Convert AI-coding-harness customization artifacts (instructions, rules, skills,
commands, agents, MCP servers, hooks, permissions) from one harness's on-disk
format to another's, with an explicit report of everything that is lossy or
dropped.

**Source of truth for every format detail:** `docs/research-final/<slug>.md`.
Where this spec and a research-final file disagree on a format detail, the
research-final file wins. `docs/comparison/` explains the reconciliation.
Do not invent fields that are not in research-final.

## 1. Tech stack

- Node 24, TypeScript (strict), ESM (`"type": "module"`).
- Runtime deps (keep minimal): `yaml` (frontmatter + YAML files), `smol-toml`
  (TOML), `jsonc-parser` (JSONC like `opencode.jsonc`, `.vscode/mcp.json`),
  `commander` (CLI). Use `node:fs`/`node:path`; Node 24 has `fs.glob`.
- Dev deps: `typescript`, `vitest`, `@types/node`, `tsx`.
- Scripts: `build` (tsc -> `dist/`), `test` (vitest run), `typecheck`,
  `start` (`tsx src/cli.ts`). Binary name `harness-bridge` (`bin` in package.json).

## 2. Layout

```
src/
  cli.ts                  # commander entry
  index.ts                # public API: readHarness, writeHarness, convert, check
  config.ts               # project config file, ignore/rename, starter config
  secrets.ts              # --secrets env|strip: rewrites the bundle before plan
  hook-scripts.ts         # --copy-hook-scripts: finds, checks and copies hook scripts
  ir/types.ts             # canonical IR (section 3)
  ir/placeholders.ts      # argument/shell/file placeholder normalization
  ir/tools.ts             # canonical tool-name map per harness
  ir/events.ts            # canonical hook-event map per harness
  util/frontmatter.ts     # parse/serialize markdown + YAML frontmatter (round-trip safe)
  util/fs.ts              # safe walk/read, atomic plan writer with rollback (no writes outside out dir)
  util/merge.ts           # format-preserving JSONC/YAML/TOML merges (pure text -> text)
  util/mask.ts            # secret masking for text we did not write (diffs, parser errors)
  util/secret-values.ts   # tells literal secrets, plain settings and references apart
  util/diff.ts            # bounded unified diff
  util/diagnostics.ts     # Diagnostic type + collector
  adapters/<slug>.ts      # one adapter per harness
  adapters/mcp.ts         # MCP fields several harnesses share
  adapters/registry.ts
test/
  fixtures/<slug>/...     # realistic sample trees per harness (from research-final examples)
  unit/*.test.ts
  roundtrip.test.ts       # A -> IR -> A
  matrix.test.ts          # every source x every target
```

## 3. Canonical IR (`ir/types.ts`)

```ts
type Scope = 'project' | 'user';

interface Bundle {
  source: HarnessId;
  instructions: Instruction[];
  rules: Rule[];
  skills: Skill[];
  commands: Command[];
  agents: Agent[];
  mcpServers: McpServer[];
  hooks: Hook[];
  permissions?: Permissions;
  diagnostics: Diagnostic[];
}

interface Base {
  name: string;                 // kebab-case id
  scope: Scope;
  sourcePath?: string;          // relative path it was read from
  extra?: Record<string, Record<string, unknown>>; // extra[harnessId] = unmapped fields, restored when writing back to the same harness
}

interface Instruction extends Base { dir: string; body: string; } // dir '' = root; nested AGENTS.md etc. keep their subdir
interface Rule extends Base {
  description?: string;
  activation: 'always' | 'glob' | 'model' | 'manual';
  globs?: string[];
  body: string;
}
interface Skill extends Base {
  description: string;
  body: string;
  files: { path: string; content: Uint8Array }[]; // scripts/, references/, assets/ ... copied verbatim
  paths?: string[];             // globs scoping when the skill is surfaced (Claude/Cursor/Grok)
  allowedTools?: string[];      // canonical tool names
  disableModelInvocation?: boolean;
  license?: string; compatibility?: string; metadata?: Record<string, string>;
}
interface Command extends Base {
  description?: string;
  argumentHint?: string;
  body: string;                 // placeholders in canonical form (section 4)
  model?: string; agent?: string; allowedTools?: string[];
}
interface Agent extends Base {
  description: string;
  body: string;                 // system prompt
  tools?: string[];             // canonical; undefined = inherit all
  disallowedTools?: string[];
  model?: string;               // passed through verbatim + 'model' diagnostic
  mode?: 'primary' | 'subagent' | 'all';
}
interface McpServer extends Base {
  transport: 'stdio' | 'http' | 'sse';
  command?: string; args?: string[]; env?: Record<string, string>; cwd?: string;
  url?: string; headers?: Record<string, string>;
  enabled?: boolean; timeoutMs?: number;
  includeTools?: string[]; excludeTools?: string[];
}
interface Hook {
  event: CanonicalEvent;        // ir/events.ts
  matcher?: string;             // tool matcher, canonical tool names where possible
  type: 'command' | 'http' | 'prompt';
  command?: string; url?: string; prompt?: string;
  timeoutMs?: number;
  scope: Scope; sourcePath?: string; extra?: Base['extra'];
}
interface Permissions { allow: string[]; ask: string[]; deny: string[]; } // canonical "tool(pattern)" strings

interface Diagnostic {
  level: 'info' | 'warn' | 'error';
  code: 'dropped' | 'lossy' | 'approximated' | 'unverified' | 'parse-error' | 'model' | 'unsupported-kind';
  kind: ArtifactKind; item?: string;
  field?: string;                // field-level losses on written items / config key groups
  message: string;
}
```

Fidelity rules:
- Never silently drop. Every field/feature not representable in the target
  emits a diagnostic naming the item. `dropped` is reserved for whole items
  that are not written and never sets `field`. An item that is still written
  (even approximated) must not carry a whole-item `dropped` diagnostic:
  field-level losses on a written item use `lossy` (or `approximated` when
  mapped to something close), set `field` (e.g. `allowedTools`, `license`,
  `timeoutMs`, `frontmatter.argument-hint`, `settings.$schema`), and end with
  `; not carried over` rather than `; dropped`. Config-level extras use
  field-level `lossy` with `item` = the config key group (e.g.
  `settings.$schema`, `permissions.defaultMode`) and the matching `field`.
  Foreign extra fields reported by `reportForeignExtras` are field-level
  `lossy` diagnostics with `field`, and command field losses use `lossy` with
  `field`; internal location hints (`file`, `instructionsEntry`, `dirName`,
  `frontmatterName`, ...) are skipped. `Skill.paths` emits one `lossy`
  diagnostic per skill with `field: 'paths'` on targets that cannot express it
  (F-01).
- Unknown/unmapped source fields go to `extra[sourceHarness]` and are re-emitted
  only when writing to the same harness (round-trip fidelity).
- When a target lacks a kind, apply the documented fallback (section 6) and
  emit `approximated`.

## 4. Placeholders (`ir/placeholders.ts`)

Canonical tokens inside command/skill bodies:
`{{ARGS}}` (all arguments), `{{ARG:n}}` (positional, 1-based),
`{{ARGNAME:name}}` (named, declared in order by the item),
`{{SHELL:cmd}}` (inline shell output), `{{FILE:path}}` (file inclusion),
`{{INPUT:name}}` (named prompt input). Each adapter provides `toCanonical`
/`fromCanonical`, e.g. Claude `$ARGUMENTS`/`$1`/`` !`cmd` ``/`@path`,
OpenCode `$ARGUMENTS`/`$1`/`` !`cmd` ``/`@path`, Gemini `{{args}}`/`!{cmd}`/`@{path}`,
Copilot prompt files `${input:name}`, Kiro CLI `${1}`/`$ARGUMENTS`/`${@}`.
Unsupported tokens in the target: leave a readable fallback
(e.g. "the user's arguments") and emit `lossy`. Be careful not to rewrite
literal text inside fenced code blocks unless it's the harness's own syntax.

Placeholder support is declared **per artifact kind** on each codec
(`PlaceholderCodec.supports: { skills: TokenType[]; commands: TokenType[] }`).
A codec must not silently emit a native token for a kind that does not
substitute it. OpenCode skills (and skills for most other targets) support no
placeholders and get readable fallbacks + `lossy` diagnostics; Kiro skill
bodies keep `$ARGUMENTS`/`${n}` tokens with one `lossy` "Kiro CLI-only"
substitution note because only the Kiro CLI expands them. The matrix test
asserts that every canonical token in a source body survives in the target
re-read or is covered by a diagnostic naming the item.

## 5. Tool and event maps

- `ir/tools.ts`: canonical names `read, write, edit, bash, grep, glob, list,
  webfetch, websearch, task, todo, notebook, mcp:<server>:<tool>, skill`.
  Per-harness table both directions (Claude `Read`, `Bash(git:*)`; OpenCode
  `read`, `bash`; Gemini `read_file`, `run_shell_command`, `google_web_search`;
  Copilot `read`, `edit`, `search`, `runCommands`...; Cursor/Grok etc. from
  research-final). MCP tool naming conventions differ
  (`mcp__server__tool`, `mcp_<server>_<tool>`, `mcp:<server>:<tool>`) — map them.
  Unknown tool -> pass through + `lossy` diagnostic.
- `ir/events.ts`: canonical events `sessionStart, sessionEnd, userPromptSubmit,
  preToolUse, postToolUse, stop, subagentStart, subagentStop, preCompact,
  notification, fileSave` plus per-harness extras kept as `other:<name>`.
  Map to each harness's real names (PascalCase vs camelCase per research-final).

## 6. Harnesses (adapter ids) and v1 support

| id | instructions | rules | skills | commands | agents | mcp | hooks | permissions |
|---|---|---|---|---|---|---|---|---|
| `claude-code` | CLAUDE.md (+nested, @imports kept as text) | .claude/rules/*.md (`paths`) | .claude/skills | .claude/commands | .claude/agents | .mcp.json | .claude/settings.json hooks | settings.json permissions |
| `opencode` (V1 default; V2 via `opencode.configVersion: 2` / `--opencode-config v2`) | AGENTS.md, `instructions[]` | none -> fallback | .opencode/skills | .opencode/commands | .opencode/agents | opencode.json(c) `mcp` (`mcp.<name>` in V1, `mcp.servers` in V2) | plugin code only -> drop | opencode.json `permission` (V1) / `permissions` (V2) |
| `codex` | AGENTS.md | none -> fallback | .agents/skills | deprecated prompts -> skills | .codex/agents TOML | .codex/config.toml `mcp_servers` | hooks per research-final | config.toml |
| `gemini-cli` | GEMINI.md | none -> fallback | .gemini/skills | .gemini/commands/*.toml | .gemini/agents | .gemini/settings.json `mcpServers` | settings.json hooks | policies TOML (best effort) |
| `copilot` | .github/copilot-instructions.md | .github/instructions/*.instructions.md (`applyTo`) | .github/skills | .github/prompts/*.prompt.md (legacy, warn) | .github/agents/*.agent.md | .mcp.json (Copilot harness) | .github/hooks/*.json | — |
| `cursor` | AGENTS.md | .cursor/rules/*.mdc (read legacy .cursorrules and RULE.md as input only) | .cursor/skills | -> skills with disable-model-invocation (2.4+ migration) | .cursor/agents | .cursor/mcp.json | .cursor/hooks.json | — |
| `grok` (Cursor Terminal UI) | AGENTS.md | .grok/rules/*.md | .grok/skills | -> skills | .grok/agents | config.toml | .grok/hooks | — |
| `windsurf` (Devin Desktop; legacy .windsurf read, write .devin per research-final) | AGENTS.md | rules with `trigger` | skills | workflows (legacy) -> skills | subagents | mcp_config.json | hooks | per research-final |
| `cline` | AGENTS.md | .clinerules/*.md (`paths`) | skills | workflows | — | global only -> emit snippet file + warn | hooks (executable files) | — |
| `kiro` | AGENTS.md | .kiro/steering (`inclusion`, `fileMatchPattern`) | .kiro/skills | CLI prompts | agents | .kiro/settings/mcp.json | hooks | — |
| `roo-code` (archived 2026-05-15; warn on write) | AGENTS.md | .roo/rules | skills | .roo/commands | .roomodes | .roo/mcp.json | — | — |
| `zed` | AGENTS.md / .rules (first match) | none -> fallback | .agents/skills | — | profiles -> drop/warn | settings `context_servers` (emit snippet + warn) | — | — |
| `aider` | CONVENTIONS.md + .aider.conf.yml `read:` | none -> fallback | — | — | — | — | — | — |
| `agents-md` (generic) | AGENTS.md + .agents/skills | — | .agents/skills | — | — | — | — | — |

Paths above are a summary; exact paths, file names, extensions and schemas
must come from `docs/research-final/<slug>.md`.

Fallbacks when the target lacks a kind:
- rules -> appended to the main instruction file as sections, with glob scope
  stated in prose ("Applies to files matching `src/**/*.ts`"); `approximated`.
  If the target has nested instruction files and the glob is a simple directory
  prefix, prefer a nested AGENTS.md in that directory.
- commands -> skills (with `disable-model-invocation: true` where supported).
- agents -> skill or dropped with diagnostic (decide per research-final).
- hooks/permissions -> dropped with `dropped` diagnostic (never fabricate code).
- global-only config (Cline MCP, Zed settings) -> write
  `harness-bridge-out/<target>/<file>.snippet.json` under the out dir plus
  instructions in the report; never touch files outside `--out`.

## 7. Adapter interface

```ts
interface Adapter {
  id: HarnessId; displayName: string; status: 'active' | 'legacy' | 'archived';
  supports: Record<ArtifactKind, 'full' | 'partial' | 'none'>;
  detect(root: string): Promise<boolean>;
  read(root: string, opts: { scope: Scope; kinds: ArtifactKind[] }): Promise<Bundle>;
  plan(bundle: Bundle, opts: { kinds: ArtifactKind[]; options?: AdapterOptions }): { files: PlannedFile[]; diagnostics: Diagnostic[] };
}
interface PlannedFile { path: string; content: string | Uint8Array; merge?: 'json' | 'toml' | 'yaml' | 'append-md'; }
type AdapterOptions = Record<string, Record<string, unknown>>; // e.g. { opencode: { configVersion: 1 | 2 } }, { copilot: { legacyPrompts: true } }
```

`plan` is pure (no I/O) so tests can assert on it. A shared writer applies
plans: refuses to write outside `--out`, refuses to overwrite existing files
unless `--force`; for shared config files (`opencode.json`, `.mcp.json`,
`settings.json`, `config.toml`) it deep-merges only the relevant key instead of
clobbering. Read must tolerate malformed files: emit `parse-error` and continue.

## 8. CLI

```
harness-bridge list                         # harnesses + support matrix
harness-bridge detect [dir]                 # which harness configs exist in dir
harness-bridge inspect --from <id> [--src dir] [--json]   # dump IR
harness-bridge convert --from <id> --to <id[,id...]> [--src dir] [--out dir]
        [--kinds instructions,rules,skills,commands,agents,mcp,hooks,permissions]
        [--scope project|user] [--dry-run] [--force] [--report report.md] [--json]
        [--legacy-prompts] [--opencode-config v1|v2] [--via <id[,id...]>]
harness-bridge explain --from <id> --to <id[,id...]> [--kinds ...] [--json]   # preview without files
harness-bridge validate --for <id> [dir] [--json]         # check files against the documented format
```

- `--opencode-config` selects the OpenCode config dialect: `v1` (default;
  required by stable `opencode-ai@1.19.6`) or `v2` (native V2 `permissions`
  array, `mcp.servers`, `agents`/`commands`). Invalid values exit 2.
  The OpenCode read path accepts both dialects.

- `--src` default `.`, `--out` default `.` (same project). `--from auto` uses
  `detect`.
- `--scope user` reads from `$HOME` paths but still writes only under `--out`.
- `--dry-run` prints the file plan + diagnostics, writes nothing.
- Always print a loss report grouped by kind (counts + messages). Exit code 0
  on success even with warnings; 1 on errors; 2 on bad usage.
- Secrets: never print env/header values from MCP configs in reports or
  `inspect` output (mask as `***`), but copy them to the target config as-is
  unless `--secrets env|strip` asks otherwise.
  Text from files we did not write (diffs, parser errors) goes through
  `util/mask.ts`, which hides what it cannot parse.

## 9. Testing requirements

- Fixtures per harness built from research-final examples (realistic, multiple
  items per kind, including edge cases: globs lists, placeholders, nested
  instructions, MCP stdio + http with env/headers, skills with scripts/).
- Unit tests: frontmatter, placeholders, tool map, event map, each adapter's
  read and plan.
- Round-trip: for every adapter, read fixture -> plan to same harness -> read
  again -> IR deep-equal (ignoring sourcePath).
- Matrix: for every (source, target) pair, convert fixture, assert outputs parse
  (YAML/JSON/TOML valid), target re-read succeeds, no item silently missing
  (each source item is either present in target re-read or has a diagnostic
  with an **exact** matching `item` — no substring matching). Additional
  assertions: an item present in the target re-read has no whole-item
  `dropped` diagnostic (no message-based exemptions); field-level diagnostics
  must set `field` (and only `lossy`/`approximated` diagnostics may carry it);
  field-level fidelity for skills
  (`paths`/`license`/`allowedTools`/`disableModelInvocation`), MCP
  (transport/endpoint/timeout/env+header keys) and hooks
  (event/type/matcher), each mismatch either preserved or diagnosed with the
  expected `field`; every canonical placeholder token in a source body is
  preserved in target re-read or diagnosed naming the item.
- CLI e2e: run convert in a temp dir with `--dry-run` and real write; check
  `--force` and out-dir confinement.
