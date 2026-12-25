# harness-bridge Adapter Guide

This guide explains exactly how to implement a new harness adapter on top of the
core. Read `docs/ARCHITECTURE.md` first, then the authoritative format
reference for your harness in `docs/research-final/<slug>.md`. **Never invent
fields**: if a field, path or convention is not in the research-final file,
leave it in `extra`/drop it with a diagnostic instead of guessing.

All 14 harness adapters are implemented (`claude-code`, `opencode`, `codex`,
`gemini-cli`, `copilot`, `cursor`, `grok`, `windsurf`, `cline`, `kiro`,
`roo-code`, `zed`, `aider`, `agents-md`). New work extends or adds an adapter
in its own file (`src/adapters/<slug>.ts`).

---

## 1. Adapter contract

From `src/ir/types.ts`:

```ts
interface Adapter {
  id: HarnessId;
  displayName: string;
  status: 'active' | 'legacy' | 'archived';
  supports: Record<ArtifactKind, 'full' | 'partial' | 'none'>;
  detect(root: string): Promise<boolean>;
  read(root: string, opts: { scope: Scope; kinds: ArtifactKind[] }): Promise<Bundle>;
  plan(bundle: Bundle, opts: { kinds: ArtifactKind[]; options?: AdapterOptions }): { files: PlannedFile[]; diagnostics: Diagnostic[] };
}
interface PlannedFile {
  path: string;                       // POSIX relative path under --out
  content: string | Uint8Array;
  merge?: 'json' | 'toml' | 'yaml' | 'append-md';
  mode?: number;                      // e.g. 0o755 for executable hooks
}
type AdapterOptions = Record<string, Record<string, unknown>>;
```

Adapter options are keyed by adapter id. Examples: `opencode.configVersion`
(`1` default / `2`; CLI `--opencode-config v1|v2`) and
`copilot.legacyPrompts` (`true`; CLI `--legacy-prompts`).

Rules that every adapter must follow:

- **`plan` is pure.** No filesystem reads/writes, network, clock or random
  values. It receives a canonical `Bundle` and returns planned files + loss
  diagnostics. The shared writer (`src/util/fs.ts`) is the only code that
  touches the output tree.
- **`read` tolerates malformed input.** On invalid JSON/YAML/TOML emit a
  `warn` diagnostic with code `parse-error` naming the file/item and keep
  reading the remaining artifacts. Never throw on bad user files.
- **Kinds filter.** `opts.kinds` is a list; if it is empty treat it as all
  eight kinds. Only read/plan the kinds listed. Use `wantKind(kinds, kind)`.
- **Scope.** `read(root, { scope: 'user' })` receives `root = $HOME` (the CLI
  resolves that; adapters read user paths relative to `root`, e.g.
  `.claude/settings.json` or `.config/opencode/opencode.json`). `plan` still
  emits paths relative to `--out`; for user-scope items mirror the user layout
  under `--out` (e.g. Claude `.claude/...`, OpenCode `.config/opencode/...`).
- **`supports`** must reflect reality: `full`, `partial` or `none` per kind.
  Anything with at least one non-`none` kind is picked up automatically by the
  round-trip and matrix tests and **must** have a fixture directory.
- **Skeleton** (new file `src/adapters/<slug>.ts`):

```ts
import { ALL_KINDS, createBundle, diag, wantKind, ... } from './common.js';
import { registerToolMap } from '../ir/tools.js';
import { registerEventMap } from '../ir/events.js';
import type { Adapter, ArtifactKind, Bundle, Diagnostic, PlannedFile, Scope } from '../ir/types.js';

registerToolMap('<slug>', { /* see section 3 */ });
registerEventMap('<slug>', { /* see section 3, omit if no declarative hooks */ });

const ADAPTER_ID = '<slug>' as const;

async function read(root: string, opts: { scope: Scope; kinds: ArtifactKind[] }): Promise<Bundle> {
  const bundle = createBundle(ADAPTER_ID);
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  // read each wanted kind using helpers from util/fs.ts + util/frontmatter.ts
  return bundle;
}

function plan(bundle: Bundle, opts: { kinds: ArtifactKind[] }): { files: PlannedFile[]; diagnostics: Diagnostic[] } {
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const files = new Map<string, PlannedFile>();
  const diagnostics: Diagnostic[] = [];
  // build files + diagnostics (pure!)
  return { files: [...files.values()], diagnostics };
}

export const <camelSlug>Adapter: Adapter = {
  id: ADAPTER_ID,
  displayName: '<Human name>',
  status: 'active', // 'legacy' for legacy-only harnesses, 'archived' for archived ones
  supports: { instructions: 'full', rules: 'none', /* ...all eight kinds... */ },
  async detect(root) { /* cheap path checks only */ return false; },
  read,
  plan,
};
export default <camelSlug>Adapter;
```

Then update `src/adapters/registry.ts`: add your adapter import and
`register(yourAdapter)`. (Keep every impl in its own file; do not put maps in
central tables unless you prefer to — self-registration keeps parallel work
conflict-free.)

---

## 2. IR quick reference

`Bundle` holds arrays for `instructions`, `rules`, `skills`, `commands`,
`agents`, `mcpServers`, `hooks`, optional `permissions`, `diagnostics`, and
optional bundle-level `extra`. Every artifact extends `Base`:

```ts
interface Base {
  name: string;                 // kebab-case id (deterministic from file path if not supplied)
  scope: 'project' | 'user';
  sourcePath?: string;          // relative path read from (ignored by round-trip compare)
  extra?: Record<string, Record<string, unknown>>; // extra[harnessId] = unmapped fields
}
```

Read the exact fields of `Instruction`, `Rule`, `Skill`, `Command`, `Agent`,
`McpServer`, `Hook`, `Permissions` and `Diagnostic` in `src/ir/types.ts`.
Notable conventions:

- `Instruction.dir`: `''` at root, subdirectory POSIX path for nested
  `AGENTS.md`/`CLAUDE.md`/`GEMINI.md`.
- `Skill.files`: supporting files **excluding** `SKILL.md`, paths relative to
  the skill directory, content as `Uint8Array`.
- `Skill.paths`: optional glob patterns scoping when the skill is surfaced.
  Read/write it in `claude-code`, `cursor`, and `grok` (`paths` frontmatter,
  array or comma-separated string). Every other adapter must call
  `reportSkillPathsDropped(targetId, skill, diagnostics)` in its skills plan
  so a skill with `paths` gets **one** `lossy` diagnostic with `field: 'paths'`
  naming the skill (never a misleading generic foreign-field message).
- `Command.body` / `Skill.body`: placeholders in canonical form
  (`{{ARGS}}`, `{{ARG:n}}` 1-based, `{{ARGNAME:name}}`, `{{SHELL:cmd}}`,
  `{{FILE:path}}`, `{{INPUT:name}}`).
- `Command.arguments` / `Skill.arguments`: named arguments in positional order.
  Only names listed there become `{{ARGNAME:name}}`; any other `$name` is text.
- `Agent.body` is the system prompt verbatim (not placeholder-normalized).
- `Agent.tools` / `Skill.allowedTools` / `Command.allowedTools`: canonical tool
  names (`read`, `bash`, `mcp:<server>:<tool>`, ...). A token with a permission
  specifier (`Bash(git status)`) is stored as `bash(git status)` so it can be
  rendered back; use `canonicalToolList` / `harnessToolList` helpers.
- `Hook.event` is a canonical event or `other:<harnessName>`.
- `Permissions` lists canonical `tool(pattern)` strings grouped by
  `allow`/`ask`/`deny`. If the target is order-based (like OpenCode), say so in
  a `lossy` diagnostic and emit rules in an order that approximates the
  canonical precedence.
- `Command.body` trimming: reference adapters `trim()` markdown bodies for
  rules/skills/commands/agents and keep `Instruction.body` verbatim. Be
  consistent between `read` and `plan` so round-trips are stable.
- Sort artifact arrays deterministically (`sortByName` from `common.ts`) so
  round-trip IR comparisons are order-stable.

---

## 3. Registering tool / event / placeholder mappings

### 3.1 Tools (`src/ir/tools.ts`)

Each adapter registers its own map at module top-level. Importing the adapter
(which the registry does) runs the registration. (The phase-1 maps for
`claude-code`, `opencode` and `agents-md` are also preloaded in `ir/tools.ts`
and `ir/events.ts`, so importing those modules directly works too.)

```ts
import { registerToolMap } from '../ir/tools.js';

registerToolMap('myslug', {
  // harness tool/action name -> canonical name
  toCanonical: { ReadFile: 'read', RunShell: 'bash', 'web_search': 'websearch' },
  // canonical name -> harness tool/action name
  fromCanonical: { read: 'ReadFile', bash: 'RunShell', websearch: 'web_search' },
  // optional MCP naming convention
  mcp: {
    toCanonical(raw, ctx) {
      // ctx?.mcpServers lists configured server names when the naming is ambiguous
      const m = /^mcp__(.+?)__(.+)$/.exec(raw);
      return m ? `mcp:${m[1]}:${m[2]}` : undefined;
    },
    fromCanonical(server, tool) {
      return `mcp__${server.replace(/[^A-Za-z0-9_-]/g, '_')}__${tool}`;
    },
  },
});
```

Canonical tool names are in `CANONICAL_TOOLS` (`read, write, edit, bash, grep,
glob, list, webfetch, websearch, task, todo, notebook, skill`) plus
`mcp:<server>:<tool>`. Rules:

- Unknown tool -> caller must pass it through unchanged and emit a `lossy`
  diagnostic. Use the helpers, which do this for you:
  - `toCanonicalTool(harness, raw, ctx?)` / `fromCanonicalTool(harness, canonical, ctx?)`
  - `toCanonicalRule(harness, rawRule, ctx?)` / `fromCanonicalRule(...)`
    (splits `tool(specifier)`)
  - `toCanonicalMatcher(harness, matcher, ctx?)` / `fromCanonicalMatcher(...)`
    (simple `|`/`,` tool lists; regexes pass through). Read hooks with
    `readHookMatcher(harness, event, matcher, ctx?)`, which leaves matchers alone
    that are not about tools, such as the type of a subagent
  - `canonicalToolList(harness, value, kind, itemName, diagnostics, ctx?)` and
    `harnessToolList(harness, tools, kind, itemName, diagnostics, ctx)` for
    allowed-tools/agent tool lists (handles YAML arrays and space/comma strings,
    preserving `Bash(git add *)` style specifiers).
- OpenCode's MCP tool names (`<server>_<tool>`) are ambiguous without the
  configured server list: pass `{ mcpServers: [...] }` in `ToolContext`.

### 3.2 Events (`src/ir/events.ts`)

Only adapters with declarative hooks register an event map:

```ts
import { registerEventMap, toCanonicalEvent, fromCanonicalEvent } from '../ir/events.js';

registerEventMap(
  'myslug',
  {
    sessionStart: 'SessionStart',
    sessionEnd: 'SessionEnd',
    userPromptSubmit: 'UserPromptSubmit',
    preToolUse: 'PreToolUse',
    postToolUse: 'PostToolUse',
    stop: 'Stop',
    subagentStart: 'SubagentStart',
    subagentStop: 'SubagentStop',
    preCompact: 'PreCompact',
    notification: 'Notification',
    fileSave: 'FileChanged', // map the closest real event; mention approximation if semantics differ
  },
  // Optional matcher metadata (F-08): only events whose vendor documentation
  // describes matcher semantics, with what the matcher is tested against
  // (`toolName`, `agentType`, `sessionStartReason`, `compactTrigger`, ...).
  // Omit events with no documented matcher support (including UNVERIFIED).
  {
    preToolUse: 'toolName',
    postToolUse: 'toolName',
    sessionStart: 'sessionStartReason',
  },
);
```

- Canonical events: `sessionStart, sessionEnd, userPromptSubmit, preToolUse,
  postToolUse, stop, subagentStart, subagentStop, preCompact, notification,
  fileSave`, plus `other:<name>` for harness-specific events.
- Unmapped source event -> `other:<RawName>` automatically; `other:<X>` renders
  back as `<X>`. If a canonical event has no mapping in the target (or the
  target has no hook system), drop the hook and emit a `dropped` diagnostic
  naming the event — never fabricate plugin/hook code.
- Events that the target cannot represent should still round-trip through
  `other:<RawName>` when reading/writing the same harness.

**Hook matcher vocabulary.** `toCanonicalMatcher` / `fromCanonicalMatcher`
use the adapter's tool map unless the adapter registers a dedicated matcher
map with `registerMatcherMap(harnessId, { toCanonical, fromCanonical })`
(`src/ir/tools.ts`). Register one whenever hook matchers use a different
vocabulary than agent/allowlist tool names — e.g. Copilot hooks match runtime
tool names (`bash`, `view`, `create`, `edit`, `apply_patch`, `grep`, `rg`, …)
while custom-agent `tools` use aliases (`execute`, `read`, …). Values in
`fromCanonical` may contain `|`-separated alternatives; duplicates are removed
automatically.

**Events of other harnesses.** The registry removes a hook on `other:<name>`
before `plan` when the source is another harness and `DOCUMENTED_EVENTS` of the
target does not have `<name>`, with a `dropped` diagnostic. `plan` can therefore
write `other:<name>` back as `<name>`.

**Hook matcher semantics per event (F-08).** `registerEventMap` takes an
optional third argument mapping canonical events to the subject their matcher
is tested against (`MatcherSubject` in `src/ir/events.ts`). Populate it only
from `docs/research-final/<slug>.md`: events with no documented matcher
semantics (or marked UNVERIFIED) must be omitted. In `plan`, never call
`fromCanonicalMatcher` directly; call
`resolveHookMatcher(targetId, bundle.source, hook, diagnostics, ctx)` from
`common.ts`. It drops the matcher (keeping the hook) when the target lacks
matcher semantics or tests something else, emits exactly one `lossy`
`field: 'matcher'` diagnostic naming the dropped value and warning that the
hook now runs more often, keeps tool-event matchers unchanged, and preserves
everything on same-harness conversions.

### 3.3 Placeholders (`src/ir/placeholders.ts`)

Canonical tokens: `{{ARGS}}`, `{{ARG:n}}` (1-based), `{{ARGNAME:name}}`,
`{{SHELL:cmd}}`, `{{FILE:path}}`, `{{INPUT:name}}`. Each adapter has a codec:

```ts
import {
  registerPlaceholderCodec,
  mapOutsideFences,
  findCanonicalPlaceholders,
  replaceCanonicalPlaceholders,
  placeholderFallback,
  type PlaceholderCodec,
} from '../ir/placeholders.js';

export const myCodec: PlaceholderCodec = {
  id: 'myslug',
  // Required declaration: which canonical token types each artifact kind
  // actually substitutes. Never declare a kind that leaves dead tokens.
  supports: { skills: ['args', 'arg'], commands: ['args', 'arg', 'shell'] },
  toCanonical(text) {
    // Use mapOutsideFences(text, transform) so literal examples in fenced code
    // blocks are not rewritten. Convert native syntax to canonical tokens:
    // $ARGUMENTS -> {{ARGS}}, ${1} (1-based) -> {{ARG:1}}, !{cmd} -> {{SHELL:cmd}}, ...
    return mapOutsideFences(text, (chunk) => chunk.replace(/\$ARGUMENTS\b/g, '{{ARGS}}'));
  },
  fromCanonical(text) {
    const diagnostics = [];
    const out = replaceCanonicalPlaceholders(text, (token) => {
      switch (token.type) {
        case 'args': return '$ARGUMENTS';
        case 'arg': return `\${${token.index}}`;
        case 'shell': return `!{${token.command}}`;
        default:
          diagnostics.push({ code: 'lossy', message: `... ${token.raw} replaced with readable text` });
          return placeholderFallback(token);
      }
    });
    return { text: out, diagnostics };
  },
};
registerPlaceholderCodec('myslug', myCodec);
```

- Check `docs/research-final/<slug>.md` for exact native syntax and positional
  base (Claude `$0` is first/0-based; OpenCode `$1` is first/1-based).
- Tokens the target cannot express -> leave `placeholderFallback(token)` (e.g.
  "the user's arguments") and return a `lossy` diagnostic for each.
- In `plan`, never call `fromCanonical` directly; call
  `renderPlaceholders(targetId, bundle.source, codec, kind, item, diagnostics)`
  from `common.ts`. It forwards the codec's diagnostics and resolves named
  arguments (C-1) from the codec's `supports`: kept with `argname`, by position
  with `arg`, as all arguments with `args` when the item declares just one.
- Harness variables such as `${CLAUDE_SKILL_DIR}` are not placeholders: write
  them unchanged. The registry reports them for every adapter from the table in
  `src/adapters/harness-variables.ts`; add new ones there.
- Apply the codec to command bodies and skill bodies (not instructions or agent
  system prompts), using the kind-appropriate behavior. Audit both kinds:
  a codec that works for commands must not be reused blindly for skills if
  the target only substitutes placeholders in one of them (OpenCode and most
  targets substitute only in commands; Codex/agents-md substitute nowhere;
  Kiro CLI substitutes `$ARGUMENTS`/`${N}` in skills, but it is CLI-only, so
  keep the tokens and emit one `lossy` "Kiro CLI-only" note per skill; never
  emit a native placeholder for a kind that does not expand it).
- `PlaceholderCodec.supports` is tested for every registered adapter, and the
  matrix test checks every canonical token in a source body is preserved in
  target re-read or covered by a diagnostic naming the item.

---

## 4. Helpers you should use

### `src/adapters/common.ts`

| Helper | Purpose |
|---|---|
| `ALL_KINDS`, `wantKind(kinds, kind)` | kind filtering |
| `createBundle(source)`, `diag(level, code, kind, message, item?)` | bundle + diagnostics |
| `toKebab`, `kebabFromPath`, `kebabBasename` | deterministic kebab identifiers |
| `trimBody`, `joinPath`, `sortByName`, `isPlainObject`, `stripUndefinedDeep` | misc |
| `copyPlainObject(value)` | deep-copy a plain object dropping `undefined`; non-objects become `{}` |
| `safeRelFile(rel)` | security check for safe relative planned-file paths (no absolute/traversal/control chars/overlong segments); adapters with reserved files (e.g. Aider `.aider.conf.yml`) add their own check |
| `firstNonEmptyLine(body)` | first trimmed non-empty line (used for synthesized descriptions) |
| `filesMapPut(map, file)` / `filesMapPut(map, diagnostics, kind, item, file)` | insert a `PlannedFile` by path; the diagnostic overload reports a `lossy` collision when a path is overwritten |
| `mergeBundleExtra(bundle, harnessId, patch)` | merge bundle-level extras under `bundle.extra[harnessId]`, preserving existing keys |
| `normalizeMcpPart(server)` | sanitize an MCP server name for harnesses whose MCP tool identifiers only allow `[A-Za-z0-9_-]` |
| `sortHooks(hooks, { includeSourcePath? })`, `hookSortKey(hook, includeSourcePath?)` | deterministic hook ordering (`includeSourcePath` defaults to `true`; Cursor orders without it) |
| `ensurePendingInstructionFile(pending, rel)` (`PendingInstructionFile`) | per-path accumulator for merging instruction bodies/rule sections |
| `setItemExtra(target, harnessId, data)` | store unmapped fields on an item, pruning `undefined`/empty objects |
| `reportForeignExtras(targetId, kind, itemName, item.extra, diagnostics, skipKeys?)` | emit field-level `lossy` diagnostics (with `field`) for every foreign harness's extra fields not re-emitted by the target |
| `reportForeignBundleExtras(targetId, bundle, diagnostics, kind?)` | same for bundle-level config/settings extras (`bundle.extra`), with `item` = config key group and `field` = full key |
| `canonicalToolList`, `harnessToolList` | tool allow/deny lists with specifier preservation + unknown-tool diagnostics |
| `planRulesAsInstructionSections(rules, targetId, { allowNestedDirs, nestedFileName })` | shared section-6 rules fallback (returns `sectionsByDir` + `approximated` diagnostics) |
| `simpleDirPrefix(globs)`, `ruleSectionText(rule)` | building blocks for the rules fallback |
| `hookItemName(hook)` | stable diagnostic item name for hooks |
| `resolveHookMatcher(targetId, sourceId, hook, diagnostics, ctx?)` | F-08 matcher-semantics resolution: converts tool-event matchers, drops unsupported/mismatched matchers with one `lossy` diagnostic (`field: 'matcher'`, warns about running more often), preserves same-harness matchers |
| `planPermissionEffect(targetId, effect, rules, diagnostics, opts)` | F-09 permission mapping: drops canonical tools the target does not know (with `warn`, mentioning protection loss for deny/ask), maps via `mapRule`, dedupes mapped rules per effect keeping the first (with `roundTrip`, for same-harness conversions, they all stay). Effects are planned separately so allow never swallows deny |
| `renderPlaceholders(targetId, sourceId, codec, kind, item, diagnostics)` | render a skill/command body for the target, including named arguments, and report every loss (section 3.3) |
| `resolveModel(targetId, kind, itemName, model, modelMap, diagnostics, unmappedMessage?)` | the model to write, after the user's `modelMap` |
| `permissionDropDiagnostic(effect, rule, message)` | `warn`/`dropped` permission diagnostic; appends the deny/ask "weakens protection" note |
| `commandPrefix`, `withoutPattern`, `domainPattern`, ... (`permission-rules.ts`) | Write a rule from another harness in the target's kind of pattern. The registry has already turned it into a glob; an `allow` rule that would get wider must be dropped (`test/unit/permissions.test.ts` compares what both tools decide, `permission-fuzz.test.ts` does it with random rules). Where the last match wins, also fill `Permissions.ordered` |
| `plannedFileMap()` | `Map<path, PlannedFile>` so one path (e.g. `opencode.json`, `.claude/settings.json`) is built once |

### `src/adapters/mcp.ts`

MCP fields that at least two harnesses document with the same meaning are
declared once in `FIELD_NAMES`. An adapter with MCP support

- calls `promoteMcpFields(id, server, extra)` in `read`, right before
  `setItemExtra`, which copies them into the IR (`extra` keeps the native
  spelling for exact round trips);
- loops over `portableMcpServers(id, bundle, diagnostics)` in `plan` and starts
  each entry from `nativeMcpFields(id, bundle, server, diagnostics)`. Fields the
  target does not document are diagnosed there.

If a server entry cannot be switched off in your target, add it to
`NO_DISABLED_SWITCH`: a disabled server must never come out enabled. An allow
list, a deny list and an auto-approve list are three different things.

### `src/util/frontmatter.ts`

- `parseFrontmatter(text)` -> `{ hasFrontmatter, data, body, error? }`.
  Never throws; invalid YAML gives `data: {}` + `error` (emit a `parse-error`
  diagnostic and continue). Only recognises `---` on the first line.
- `serializeFrontmatter(data, body)` -> `---\n<yaml>---\n<body>` (no block if
  `data` is empty; adds a trailing newline if missing).
- Lenient coercion: `asString`, `asBoolean` (accepts `true/false/yes/no/on/off/1/0`),
  `asStringList` (comma/newline/whitespace splitting options), `asStringRecord`.

### `src/util/fs.ts` (read helpers + writer)

The registry reports links that `walkFiles` skips and files that are not UTF-8,
gives items with equal names different ones, and carries the executable bit of
skill files; adapters need no code for that.

Read helpers (never throw on missing files): `pathExists`, `isDirectory`,
`readTextIfExists`, `readBytesIfExists`, `readJsoncIfExists` (comments/trailing
commas, returns `{exists, value, errors}`), `readJsonStrictIfExists` (use for
Claude settings, which forbid comments), `readTomlIfExists`, `parseJsonc`,
`walkFiles(root, { skipDirs })`, `walkDirs(root, { skipDirs })`. Both walkers
skip symlinks, `.git`, `node_modules` and return sorted POSIX relative paths.

Writer (`writePlannedFiles(outDir, files, { force })`) guarantees:

- Path confinement: absolute paths, `..`, NUL bytes and symlink escapes are
  refused (preflight throws on invalid paths/duplicates).
- Existing non-merge files are never overwritten without `force`; if any file
  conflicts, **nothing** is written and conflicts are returned.
- `merge: 'json'` deep-merges planned keys into an existing JSON **or JSONC**
  file (objects recurse, arrays/primitives replace) by editing it in place, so
  comments and formatting survive; `merge: 'yaml'` does the same for YAML;
  `merge: 'toml'` deep-merges TOML tables but re-serializes the file (reported
  in `written[].notes`); `merge: 'append-md'` appends to markdown. Malformed
  existing merge targets are conflicts unless `force`.
- If the tool accepts another name for the same config file, add it to
  `ALTERNATIVE_CONFIG_NAMES` in `src/util/merge.ts` so an existing file is
  reused.
- Each file is replaced atomically; the first failure rolls back the files
  already written for that target (`WriteResult.rollback`).
- Planned `merge: 'json'|'toml'|'yaml'` content is validated before writing.
- Use `merge` for every shared config file (`opencode.json`, `.mcp.json`,
  `.claude/settings.json`, `config.toml`, `settings.json`, ...), so unrelated
  user keys survive conversion.
- `plan` must return unique paths. Do not write files yourself.

### `src/util/diagnostics.ts`

`makeDiagnostic`, `DiagnosticCollector`, `groupDiagnostics`,
`formatLossReport`, `formatLossReportMarkdown`, `maskSecrets`,
`maskPlannedContent`, `maskBundleSecrets`. The CLI uses these for reports,
`inspect --json`, `--json` and dry-run previews.

---

## 5. Extras, fidelity and fallbacks

### Unmapped fields (`extra`)

- **Item-level**: store unmapped/frontmatter fields under
  `item.extra[harnessId]`. Recommended shape for markdown frontmatter is
  `{ frontmatter: { ...unknownFields } }` so foreign-extra reporting is
  granular. Internal location hints (e.g. Claude's `file`, OpenCode's `file`,
  skill `dirName`) may also live there; `reportForeignExtras` knows them and
  does not report them as lost fields. Add new ones to `INTERNAL_HINTS` in
  `src/adapters/common.ts`.
- **Bundle-level**: `bundle.extra[harnessId]` holds top-level config/settings
  keys with no IR home (e.g. Claude `$schema`/`permissions.defaultMode`,
  OpenCode `$schema`/`policies`/`mcp.timeout`). Restore them when writing to the
  same harness.
- When planning to another harness, **always** call `reportForeignExtras(...)`
  for every artifact item you process and `reportForeignBundleExtras(...)` for
  bundle extras (typically under kind `permissions`). This is how field losses
  become explicit `dropped` diagnostics.
- When reading the same harness, re-emit your own `extra[ownId]` so a
  round-trip preserves unknown frontmatter/config keys.

### Fallbacks when the target lacks a kind (spec section 6)

- **rules -> instructions**: use `planRulesAsInstructionSections`. Each rule
  becomes a `## <description|name>` section with prose scope ("Applies to files
  matching `...`") and an `approximated` diagnostic naming the rule. If the
  target supports nested instruction files and all globs share a simple
  literal directory prefix (e.g. `src/api/**/*.ts` -> `src/api`), write a nested
  `AGENTS.md` in that directory instead of appending to the root file. The CLI/
  matrix checks either the converted section is present or the rule is named
  in a diagnostic.
- **commands -> skills**: convert to a skill at the target's skills path with
  `description` (synthesized if missing), body run through the target
  placeholder codec (fallbacks + `lossy` diagnostics), `allowedTools` if
  supported. Emit an `approximated` diagnostic naming the command; report
  dropped `argumentHint`/`model`/`agent`/`allowedTools` fields with diagnostics
  (use code `model` for model fields). If the target skill format supports
  `disable-model-invocation`, set it (see target research); otherwise mention
  the loss in the approximated message.
- **agents -> skill or dropped**: decide per research-final. If your target
  supports no agent concept and you do not convert to skills, emit a `dropped`
  diagnostic per agent naming it (with a message about lost tool/model/mode
  restrictions).
- **hooks / permissions -> dropped** with `dropped` diagnostics per hook/rule
  (never fabricate plugin code or settings).
- **Global-only config** (e.g. Cline MCP, Zed `context_servers`): write
  `harness-bridge-out/<target>/<file>.snippet.json` under the out dir **and**
  emit a `dropped`/`approximated` diagnostic plus instructions in the report;
  never touch files outside `--out`.
- Every registered adapter now implements at least one artifact kind; there is
  no stub adapter factory. Unsupported kinds use the fallbacks above or emit
  `dropped` diagnostics naming each item.

### Diagnostic codes & levels

`info | warn | error` and codes `dropped | lossy | approximated | unverified |
parse-error | model | unsupported-kind`. CLI exit code is 1 when any diagnostic
has level `error` or the writer reports conflicts/errors; warnings do not fail
the run. Use `item` to name the artifact exactly (rule/skill/command/agent
name, MCP server name, hook `event:matcher`/event, permission rule string;
config key group for config-level extras) — the matrix test uses **exact**
`item` matching (never substring matching) to verify no item was silently
lost.

Code conventions (T-4/F-12/R-1):
- `dropped` = the whole artifact item is not written at all; whole-item
  `dropped` diagnostics never set `field`. An item present in the target
  re-read must not have a whole-item `dropped` diagnostic (the matrix has no
  message-based exemptions).
- Field-level losses on a written item use `lossy` (or `approximated` when
  mapped to something close), set `field` (for example `allowedTools`,
  `license`, `timeoutMs`, `frontmatter.argument-hint`, `settings.$schema`),
  keep `item` = item name (config key group for config extras), and end
  messages with `; not carried over` rather than `; dropped`. Only
  `lossy`/`approximated` diagnostics may carry `field`.
- F-01 `Skill.paths` emits one `lossy` diagnostic per skill with
  `field: 'paths'` on targets that cannot express it.
- F-08 dropped hook matchers emit exactly one `lossy` diagnostic with
  `field: 'matcher'` naming the dropped value and warning that the hook will
  run more often; the hook itself is kept.
- F-09 permission rules never contain a canonical tool the target does not
  know; unknown tools are dropped with `warn`/`dropped`, and dropped deny/ask
  rules also say they weaken protection. Duplicate mapped rules are removed
  per effect (first wins) without letting allow swallow deny.
- Internal location hints in `extra` (`file`, `instructionsEntry`, `dirName`,
  `frontmatterName`, `originalName`, `fileName`) are not user fields;
  `reportForeignExtras` never reports them as lost fields. The ones that hold a
  name say which name was written instead, unless the adapter does so itself.
- `reportForeignExtras` and `reportForeignBundleExtras` report foreign
  unmapped fields as field-level `lossy` with `field` (never a whole-item
  drop).

### Secrets

Never include MCP `env`/`environment`/`headers` values (or header/oauth values
in hook/server extras) in diagnostic messages. Keep real values in planned
config content — the CLI masks them in `inspect`, dry-run output, JSON output
and `--report` using `maskSecrets`/`maskBundleSecrets`/`maskPlannedContent`.
Planned JSON config files are masked automatically; if you plan a non-JSON
format that can contain secrets (e.g. TOML), extend `maskPlannedContent` or
avoid embedding values in previews.

`--secrets env|strip` rewrites the bundle before `plan` (`src/secrets.ts`), so
`plan` must write `env`, `headers` and own `extra` values as it gets them. If
your target documents variable references for MCP values, add its syntax to
`REFERENCES` there; add its hook folder to `HOOK_FOLDERS` in
`src/hook-scripts.ts`.

### Models and parse errors

- Write `Agent.model` and `Command.model` (and a model in the harness's own
  skill frontmatter) through `resolveModel(...)` from `common.ts`. It applies the
  user's `modelMap` (info diagnostic naming both models); any other model passes
  through verbatim with your `model` diagnostic telling the user to verify it.
- Invalid JSON/JSONC/TOML/frontmatter -> `warn` + `parse-error`, skip/fallback
  that file and continue.

---

## 6. Fixtures and tests

### Fixtures: `test/fixtures/<slug>/`

Create a realistic project tree drawn from examples in
`docs/research-final/<slug>.md`, with **multiple items per supported kind**.
Include edge cases as applicable:

- multiple root/nested instruction files, globs lists/comma strings, unscoped
  rules, model/manual activation;
- commands/skills with all placeholder kinds and literal placeholders inside
  fenced code blocks;
- skills with supporting `scripts/`, `references/`, `assets/` files; optional
  frontmatter fields (`allowedTools`, `disableModelInvocation`, `license`,
  `compatibility`, `metadata`);
- MCP stdio + http (and sse where supported) servers with `env`/`headers`
  containing obvious fake secrets (e.g. `super-secret-env-value`) so masking is
  testable; disabled servers; timeouts; server extras;
- hooks with matchers, timeout, extra fields, prompt/http handlers;
- permissions in allow/ask/deny (or ordered rules), plus extra settings/config
  keys;
- malformed-input edge cases live in unit tests using temp dirs, not in the
  main fixture (round-trip reads the fixture and expects no parse errors).

Any adapter with `supports != none` is automatically covered by
`test/roundtrip.test.ts` and `test/matrix.test.ts`; if its fixture directory is
missing those tests fail with a clear message.

### Round-trip requirements (`test/roundtrip.test.ts`)

`read(fixture) -> plan(same harness) -> write temp dir -> read -> IR deep-equal`
ignoring `sourcePath` and read `diagnostics`. To make this work:

- Derive `name`s deterministically from the file path (or frontmatter) so the
  regenerated layout reads back with the same names.
- Restore exact paths where several files share a directory role (e.g. Claude
  `CLAUDE.md` / `CLAUDE.local.md` / `.claude/CLAUDE.md`) via an `extra` location
  hint or deterministic naming.
- Normalize bodies consistently (`trimBody` for rules/skills/commands/agents;
  verbatim for instructions), and use `serializeFrontmatter` for output.
- Store/re-emit unknown frontmatter and config keys via `extra` (including
  value-type quirks like OpenCode's boolean `metadata.opencode/autoinvoke`,
  which is represented as the string `"false"` in IR metadata but re-emitted
  as a boolean).
- Sort artifact arrays deterministically (`sortByName`), and make one config
  file per target so JSONC→JSON conversion still re-reads identically.
- The regenerated tree must read back without `error`/`parse-error`
  diagnostics.

### Matrix requirements (`test/matrix.test.ts`)

For every implemented source x target pair (discovered automatically from the
registry): plan all kinds, write to a temp dir, assert every planned `.json`/
`.jsonc`/`.md`/`.toml` file parses (JSONC with no errors, strict JSON parses,
frontmatter has no parse error, TOML parses), re-read the target and assert no
`error`/`parse-error` diagnostics, and assert **no source item is silently
lost**: every source instruction/rule/skill/command/agent/MCP server/hook/
permission rule must either be present in the target IR or be named by a
diagnostic whose `item` equals the item name (exact matching). Name
dropped/synthesized items explicitly in diagnostics.

The matrix also enforces:
- no whole-item `dropped` diagnostic for an item present in the target
  re-read (no message-based exemptions); field-level diagnostics carry
  `field`, and only `lossy`/`approximated` diagnostics may carry it;
- field-level fidelity: skills `paths`/`license`/`allowedTools`/
  `disableModelInvocation`, MCP transport/endpoint/timeout/env+header keys,
  and hooks event/type/matcher — each field is preserved in target re-read or
  covered by a diagnostic naming the item and expected `field`;
- placeholder-token preservation per artifact kind (O-02/O-03): every
  canonical token in a source skill/command body is present in target re-read
  or covered by a diagnostic naming the item;
- the hook matcher predicate lives in one helper (no inline duplicate).

### Golden manifests (`test/golden/golden.test.ts`)

The golden safety net pins `plan()` output for every implemented source
fixture × every implemented target with default options (14 × 14 = 196 pairs),
plus two option variants for the `claude-code` source:
`opencode.configVersion: 2` (`--opencode-config v2`) and
`copilot.legacyPrompts: true` (`--legacy-prompts`).

For each source it stores `test/golden/snapshots/<source>.json` containing,
per target, the sorted list of planned files as `{path, sha256}` (hashes, not
content, so snapshots stay small and hold no fixture secrets) and the sorted
diagnostics as `{level, code, kind, item, message}`.

- **Refactors must keep golden byte-identical**: run `npx vitest run test/golden`
  without `UPDATE_GOLDEN`. Moving/sharing helpers, renaming internals or
  reordering code must not change planned paths, file contents or diagnostics.
- **Regenerate only for intentional output changes** (new adapter behavior,
  corrected conversion or diagnostics, new fixtures):
  ```bash
  UPDATE_GOLDEN=1 npx vitest run test/golden
  ```
  Review the snapshot diff and **justify the regeneration in the commit
  message** (what changed and why). Never regenerate to hide an accidental
  drift; investigate whether `plan()` became nondeterministic instead
  (timestamps, absolute paths, unsorted arrays or map iteration order) and fix
  the adapter (or normalize in the test and report the cause).
- `plan()` must stay pure and deterministic: snapshots contain no timestamps or
  absolute paths and the test must pass identically on repeated runs.

### Unit tests: `test/unit/adapters/<slug>.test.ts`

Cover, at minimum:

- `read` of the fixture: assertions per kind, placeholders, frontmatter extras,
  canonical tool/event names, ordering, user-scope paths if supported;
- malformed input (bad JSON/TOML/YAML, missing required fields, unsupported
  transports/handler types) yields `parse-error`/`dropped` warnings and does
  not throw;
- `plan` from the fixture: expected paths, frontmatter/config content, shared
  config merging, restored extras;
- `plan` from another harness's fixture or a hand-built generic `Bundle`:
  fallbacks, diagnostics for every dropped/lossy/approximated field, secret
  values preserved in planned content, no level-error diagnostics for
  implemented conversions;
- `detect` true/false.

Also run CLI smoke tests (`npx tsx src/cli.ts convert --from <src> --to <dst> --src test/fixtures/<src> --out /tmp/... --dry-run` and a real write) and:

```bash
npm run typecheck
npm test
npm run build
```

---

## 7. Checklist for a new adapter

1. [ ] Read `docs/ARCHITECTURE.md` and `docs/research-final/<slug>.md` fully.
2. [ ] Create `src/adapters/<slug>.ts` with a real `Adapter`; update
       `src/adapters/registry.ts` import/registration if needed.
3. [ ] Set accurate `id`, `displayName`, `status`, `supports` (all 8 kinds).
4. [ ] `detect(root)` checks cheap harness markers.
5. [ ] Register tool map (`registerToolMap`) with both directions and MCP
       naming; unknown tools pass through + `lossy`.
6. [ ] Register event map (`registerEventMap`) if the harness has declarative
       hooks; map canonical -> real names; `other:` round-trips.
7. [ ] Register placeholder codec (`registerPlaceholderCodec`) if the harness
       supports placeholders, using `mapOutsideFences`; declare
       `supports: { skills: [...], commands: [...] }` accurately; fallbacks +
       `lossy` for unsupported tokens/kinds.
8. [ ] Handle `Skill.paths`: read/write if supported, otherwise
       `reportSkillPathsDropped(...)` once per skill.
9. [ ] `read` honours `scope` and `kinds`, tolerates malformed files with
       `parse-error` warnings, preserves unknown fields in `extra`, and sorts
       arrays deterministically.
10. [ ] `plan` is pure, builds each path once (`plannedFileMap`), uses `merge`
        for shared JSON/TOML configs, restores own `extra` fields, reports
        foreign extras, implements section-6 fallbacks, emits `model`
        diagnostics, and names every dropped/lost item in diagnostics.
11. [ ] Secrets never appear in diagnostics; target config keeps real values.
12. [ ] Add `test/fixtures/<slug>/` realistic fixture with edge cases.
13. [ ] Add `test/unit/adapters/<slug>.test.ts` covering read, plan, malformed
        inputs, fallbacks and detect.
14. [ ] `npm run typecheck && npm test` green (round-trip + matrix automatically
        include the new adapter).
15. [ ] Describe the files in `src/validate/rules/<slug>.ts` and, with hooks,
        list the event names in `DOCUMENTED_EVENTS` (`src/ir/events.ts`). Every
        rule cites its line in `docs/research-final/`; `error` is only for what
        that line says the tool refuses, ignores or requires. An IR field you
        add also goes into `src/explain-sample.ts`.
16. [ ] Smoke-test the CLI dry-run and real write; update README support matrix.
