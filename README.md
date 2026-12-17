# harness-bridge

Convert AI coding harness customization artifacts — instructions, rules,
skills, commands, agents, MCP servers, hooks and permissions — from one
harness's on-disk format to another's, with an explicit report of everything
that is lossy or dropped.

- Canonical intermediate representation (IR) in `src/ir/`; every conversion goes
  `source format -> IR -> target format`.
- Format details follow `docs/research-final/<slug>.md` (authoritative).
- The loss report is grouped by artifact kind and always names dropped/
  approximated items; nothing is dropped silently.
- MCP `env`/`headers` values are masked (`***`) in `inspect`, dry-run, JSON and
  report output, but copied as-is into target config files.
- Writes are confined to `--out`; existing files are not overwritten without
  `--force`; shared config files (`opencode.json`, `.mcp.json`,
  `.claude/settings.json`, TOML configs) are deep-merged key-by-key.

## Requirements

Node 24+, npm. Install and run:

```bash
npm install
npm run build      # tsc -> dist/, also makes dist/cli.js executable
npm start -- list  # or: npx tsx src/cli.ts list
```

Binary name: `harness-bridge` (`bin` in `package.json` -> `dist/cli.js`).

## CLI usage

```
harness-bridge list                         # harnesses + support matrix
harness-bridge detect [dir]                 # which harness configs exist in dir
harness-bridge inspect --from <id> [--src dir] [--scope project|user] [--json]   # dump IR
harness-bridge convert --from <id> --to <id[,id...]> [--src dir] [--out dir]
        [--kinds instructions,rules,skills,commands,agents,mcp,hooks,permissions]
        [--scope project|user] [--dry-run] [--force] [--report report.md] [--json]
```

- `--src` defaults to `.` (`$HOME` when `--scope user`); `--out` defaults to `.`.
- `--from auto` detects the source harness (errors if none or ambiguous).
- `--dry-run` prints the masked file plan + diagnostics and writes nothing.
- Every conversion prints a loss report grouped by kind (counts + messages);
  `--report <file>` writes the same report (file plan + diagnostics, no secrets)
  as Markdown.
- Exit codes: `0` success even with warnings, `1` runtime/IO errors or
  error-level diagnostics (including stub targets), `2` bad usage.
- `list --json`, `detect --json`, `inspect --json`, `convert --json` emit
  machine-readable output with secrets masked.

Examples:

```bash
# Inspect a Claude Code project as canonical IR (secrets masked)
npx tsx src/cli.ts inspect --from claude-code --src ./my-project --json

# Preview + write an OpenCode conversion, with a Markdown loss report
npx tsx src/cli.ts convert --from claude-code --to opencode \
  --src ./my-project --out ./converted --dry-run --report /tmp/report.md
npx tsx src/cli.ts convert --from claude-code --to opencode \
  --src ./my-project --out ./converted

# Convert one source to several targets at once, limited to some kinds
npx tsx src/cli.ts convert --from auto --to opencode,agents-md \
  --src test/fixtures/claude-code --out /tmp/out --kinds instructions,skills

# User-scope reads from $HOME, writes still confined to --out
npx tsx src/cli.ts convert --from claude-code --to opencode --scope user --out ./out
```

## Support matrix (phase 1)

`full` = all IR fields of the kind are read/written; `partial` = supported with
documented lossy fields/transports; `none` = not native (fallback or dropped
with diagnostics).

| Harness id | Display name | Status | instructions | rules | skills | commands | agents | mcp | hooks | permissions |
|---|---|---|---|---|---|---|---|---|---|---|
| `claude-code` | Claude Code | active (implemented) | full | full | full | full | partial | partial | partial | full |
| `opencode` | OpenCode | active (implemented) | full | none | partial | full | partial | partial | none | partial |
| `codex` | Codex | stub | none | none | none | none | none | none | none | none |
| `gemini-cli` | Gemini CLI | stub | none | none | none | none | none | none | none | none |
| `copilot` | GitHub Copilot | stub | none | none | none | none | none | none | none | none |
| `cursor` | Cursor | stub | none | none | none | none | none | none | none | none |
| `grok` | Grok (Cursor Terminal UI) | stub | none | none | none | none | none | none | none | none |
| `windsurf` | Windsurf / Devin Desktop | stub | none | none | none | none | none | none | none | none |
| `cline` | Cline | stub | none | none | none | none | none | none | none | none |
| `kiro` | Kiro | stub | none | none | none | none | none | none | none | none |
| `roo-code` | Roo Code | stub | none | none | none | none | none | none | none | none |
| `zed` | Zed | stub | none | none | none | none | none | none | none | none |
| `aider` | Aider | stub | none | none | none | none | none | none | none | none |
| `agents-md` | AGENTS.md + Agent Skills (generic) | active (implemented) | full | none | partial | none | none | none | none | none |

Stub adapters are registered, support no kinds, and emit error-level
`unsupported-kind` diagnostics so every CLI command works end to end today.
See `docs/ADAPTER_GUIDE.md` for how to implement them (fixtures added under
`test/fixtures/<slug>/` are picked up by the round-trip and matrix tests
automatically).

### Implemented adapters (phase 1)

**`claude-code`** (`docs/research-final/claude-code.md`)
- Instructions: `CLAUDE.md`, `CLAUDE.local.md`, `.claude/CLAUDE.md`, nested
  `CLAUDE.md`/`CLAUDE.local.md`; `@imports` kept as text.
- Rules: `.claude/rules/**/*.md`, `paths` list or comma-separated string;
  unscoped rules are `always`; other frontmatter preserved in `extra`.
- Skills: `.claude/skills/<name>/SKILL.md` + supporting files; frontmatter
  fields mapped to IR, unmapped fields (`argument-hint`, `context`, `agent`,
  ...) preserved in `extra` and reported dropped when targeting other harnesses.
- Commands: `.claude/commands/**/*.md` with placeholders normalized (note:
  Claude `$ARGUMENTS[N]`/`$N` are 0-based, canonical `{{ARG:n}}` is 1-based).
- Agents: `.claude/agents/**/*.md` recursive; canonical tools/disallowedTools,
  model, extra frontmatter (permissionMode, maxTurns, color, memory, ...).
- MCP: `.mcp.json` `mcpServers` (stdio/http/sse; `ws` dropped with diagnostic;
  extra fields like `alwaysLoad`, `headersHelper`, `oauth` preserved).
- Hooks: `.claude/settings.json` `hooks` (command/http/prompt; `mcp_tool` and
  `agent` handler types are dropped with diagnostics; matchers canonicalized).
- Permissions: `.claude/settings.json` `permissions` allow/ask/deny; unmapped
  settings/permissions keys (`$schema`, `defaultMode`, `additionalDirectories`,
  ...) preserved in bundle `extra`.

**`opencode`** (`docs/research-final/opencode.md`, V2 format)
- Instructions: `AGENTS.md` root/nested, per-directory `CLAUDE.md` fallback,
  config `instructions` entries (local files read; globs/URLs preserved as
  config entries with `unverified` diagnostics and empty body).
- Rules: none native -> fallback appends sections with prose glob scope to
  `AGENTS.md`, preferring nested `AGENTS.md` directories for simple glob
  prefixes, with `approximated` diagnostics.
- Skills: `.opencode/skills/**/SKILL.md` (+ legacy `.opencode/skill`,
  compatible `.agents/skills`/`.claude/skills`), flat `*.md` at source root,
  path-derived IDs, `metadata.opencode/autoinvoke` / `disable-model-invocation`;
  `allowedTools` has no equivalent -> dropped diagnostic.
- Commands: `.opencode/commands/**/*.md` (legacy `command/`) and config
  `commands` (`template`); canonical placeholders (`$ARGUMENTS`, `$1..$N`,
  `` !`cmd` ``); `@path` is literal in OpenCode (canonical FILE -> readable
  fallback + lossy diagnostic).
- Agents: `.opencode/agents/**/*.md` (legacy `agent/`) and config `agents`;
  mode/model (string or `{providerID, model, variant}` preserved), extra
  frontmatter (`permissions`, `steps`, `hidden`, `color`, `request`, ...)
  preserved; Claude tools/disallowedTools approximated as agent `permissions`
  rules with diagnostics.
- MCP: config `mcp.servers` local/remote (`command` array, `environment`,
  `headers`, `disabled`, timeout object preserved; `timeoutMs` -> `timeout.execution`);
  global `mcp.timeout` preserved; SSE has no OpenCode transport -> dropped.
- Hooks: no declarative format -> dropped with diagnostics (never fabricates
  plugin code).
- Permissions: ordered `permissions` `{action, resource, effect}` rules grouped
  into canonical allow/ask/deny with lossy ordering diagnostic; when writing,
  emitted allow→ask→deny to approximate deny>ask>allow; `write` maps to `edit`
  with diagnostic; unmapped config keys (`$schema`, policies, model, ...)
  preserved in bundle `extra`.

**`agents-md`** (`docs/research-final/standards.md`)
- Instructions: root + nested `AGENTS.md`.
- Skills: `.agents/skills/<name>/SKILL.md` + supporting files using Agent
  Skills standard fields (`name`, `description`, `license`, `compatibility`,
  `metadata`, `allowed-tools` in Claude-style notation); standard has no
  `disable-model-invocation` -> dropped diagnostic when present.
- Rules: fallback to root/nested `AGENTS.md` sections with prose glob scope.
- Commands: fallback to Agent Skills (`approximated` + lossy placeholder
  fallbacks/dropped fields diagnostics).
- Agents, MCP, hooks, permissions: no equivalent in the standard -> dropped
  with diagnostics (no fabricated files).

### Fallback summary (spec section 6)

- rules -> appended to main instruction file as sections with glob scope in
  prose ("Applies to files matching `...`"), nested `AGENTS.md` for simple
  directory prefixes; `approximated`.
- commands -> skills (with `disable-model-invocation: true` where supported).
- agents -> skill or dropped with diagnostic per target.
- hooks/permissions -> dropped with `dropped` diagnostics; never fabricate code.
- global-only config -> `harness-bridge-out/<target>/<file>.snippet.json` under
  `--out` + report note (convention documented for future adapters).

## Project layout

```
src/
  cli.ts                  # commander entry
  index.ts                # public API: readHarness, writeHarness, convert
  ir/types.ts             # canonical IR
  ir/placeholders.ts      # placeholder codecs + canonical token helpers
  ir/tools.ts             # canonical tools + registerToolMap + rule/matcher helpers
  ir/events.ts            # canonical events + registerEventMap
  util/frontmatter.ts     # round-trip-safe Markdown + YAML frontmatter
  util/fs.ts              # safe read/walk helpers + confined deep-merging writer
  util/diagnostics.ts     # diagnostics, loss report formatting, secret masking
  adapters/common.ts      # shared adapter helpers (extras, fallbacks, tool lists)
  adapters/registry.ts    # registers every adapter (importing registers maps)
  adapters/claude-code.ts opencode.ts agents-md.ts   # full adapters
  adapters/stub.ts + <slug>.ts                       # registered stubs
test/
  fixtures/<slug>/...     # realistic sample trees
  unit/*.test.ts          # utils, CLI, adapters, stubs
  roundtrip.test.ts       # A -> IR -> A for every implemented adapter
  matrix.test.ts          # every implemented source x target
  helpers.ts
docs/ADAPTER_GUIDE.md     # how to implement/register/test a new adapter
```

## Development

```bash
npm run typecheck
npm test
npm run build
```

Tests cover frontmatter, placeholders, tool/event maps, the safe writer
(confinement, force, JSON/JSONC/TOML merge, symlink escape), each reference
adapter's read/plan, stub behavior, CLI e2e (dry-run, real write, `--force`,
secret masking, exit codes, user scope), round-trip for every implemented
adapter, and the full conversion matrix.

## Status and known limitations / TODO

- **TODO (phase 2):** implement the 11 stub adapters (codex, gemini-cli,
  copilot, cursor, grok, windsurf, cline, kiro, roo-code, zed, aider) on top of
  the core; each has a stub file and is wired into the registry/CLI/tests.
- OpenCode writes its shared config to `opencode.json` (merging into it if it
  exists); an existing `opencode.jsonc` is read but a conversion writes a new
  `opencode.json` rather than rewriting the `.jsonc` file. JSONC comments are
  not preserved when merging.
- Claude user-scope MCP servers (`~/.claude.json` project/user blocks) are not
  read; `.mcp.json` is the project MCP source. Claude plugins/marketplaces and
  dynamic workflows (`.claude/workflows/*.js`) are outside the v1 artifact
  kinds and not converted.
- OpenCode plugin/hook runtime code and config extras such as `policies` are
  preserved on same-harness round-trip and reported dropped otherwise; hooks
  are never translated to generated plugin code.
- OpenCode `instructions` entries that are globs or URLs are not fetched or
  expanded (`unverified`, empty body) and are preserved as config entries for
  round-trip.
- Rule fallback to nested `AGENTS.md` uses a literal directory prefix; complex
  globs/brace expansions fall back to prose scope in the root file.
- `maskPlannedContent` masks planned JSON/JSONC file previews; future adapters
  planning TOML configs should extend it (writer/report file plans never print
  content).
