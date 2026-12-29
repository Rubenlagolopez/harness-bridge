# Changelog

All notable changes to this project are documented in this file. The format is
based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.1] - 2026-12-29

**Before you upgrade:** a conversion that would remove, switch off or override
an existing permission restriction now stops with exit `1` for that target
until you pass `--force`, and an unreadable source folder stops `convert` and
`check` before anything is written. `--secrets env` and `--secrets strip` also
remove text defaults from references such as `${NAME:-value}`, including in
ordinary settings like `TZ`. Set those variables yourself. `--report` now
refuses a path that collides with an input, the config or a planned file.

### Fixed

- **Permission restrictions are protected across conversions.** If a conversion
  would remove an existing restriction in the target's files (such as `deny`,
  `ask` or `disableYoloMode`), switch it off, including sandbox modes, or
  override all of it with a new rule, that target is a conflict: nothing is
  written for it and the exit code is `1`. `--force` writes anyway; `check` and
  `convert --dry-run` report the conflict too. A wider rule that is at least as
  strict keeps a narrower one, for example `git *` for `git push *`, and a new
  rule that allows only a part is merged as before.
- `convert` and `check` stop before writing anything when a source folder
  cannot be listed. Before, they went on without those files.
- Sources are read only inside the source folder, also for fixed paths such as
  `CLAUDE.md` and for linked folders. Links that lead outside, special files
  and files over 16 MiB are skipped and reported.
- `--secrets env` and `--secrets strip` remove the default value from
  references such as `${NAME:-value}`, `${env:NAME:-value}` and
  `{env:NAME:-value}` in ordinary settings too, such as `TZ`, because it could
  be a secret. A switch such as `true`, a short number and a default that is
  only another reference stay. Set the variable if you relied on a default.
- An output folder inside the source folder is no longer read as a source.
- `--report` refuses a path that is also an input, the loaded config or a
  planned output file, and a name that would be read as configuration later,
  such as `opencode.jsonc`. It does so before anything is written, also in a
  dry run, in `check` and with `--force`.
- The check for disabled MCP servers that would still be on looks at the merged
  result, at both Claude settings files, at Gemini's `mcp.excluded`, and at
  OpenCode V1 and V2 entries in JSON and JSONC.

## [0.3.0] - 2026-12-26

**Check your converted permissions before you rely on them.** This version fixes
many rules that allowed more, or blocked less, after a conversion. Tools compare
commands in different ways, though, and every review so far has found another
rare case. Read the loss report, and try a command that must be blocked.

**Before you upgrade:** `check` and `convert --dry-run` now exit with `1` in more
cases, a merge that would remove the only copy of a secret needs `--force`, and
`allow` rules that another tool can only express more broadly are left out.

### Added

- **MCP fields shared by several harnesses (C-5).** OAuth client settings,
  startup timeouts, auto-approved tools and header helper commands now convert
  between the harnesses that document them, in the right unit; the rest get one
  diagnostic per field. New optional `McpServer` fields: `oauth`,
  `startupTimeoutMs`, `autoApproveTools` and `headersHelper`.
- **`--secrets copy|env|strip` (S-3)** and the config key `secrets`, for
  `convert` and `check`. `env` writes the variable reference each target
  documents and prints the names to set; `strip` leaves literal secrets out.
  `copy` stays the default and changes nothing. A merge that keeps an old
  literal secret in the target file says so.
- **`--copy-hook-scripts` (C-4)** and the config key `copyHookScripts`: copy the
  scripts that hook commands run into the hook folder of the target and adjust
  the commands. Files outside the source, possible secrets, binaries, large
  files and scripts that need their neighbours are reported instead.
- `FileComparison.needsForce`, `WriteOptions.isKept`, `Bundle.hooksOffIn` and
  `isLeftEnabled` on the targets of a result (all optional) in the public API.
- `secrets`, `copyHookScripts`, `variables` and `PlannedFile.reportLiteralSecrets`
  (all optional) and `SECRET_MODES` in the public API.
- **Validation (W-3).** `harness-bridge validate --for <id> [dir]` checks the
  files of a harness against its documented format (exit `0`/`1`/`2`, `--json`,
  no values printed), and `convert` and `check` do the same with everything they
  would write, merged files included. An error stops that target before anything
  is written; problems that were already in your file only give a warning. Keys
  and values that are not documented are never more than a warning.
- **`explain` (W-4).** `harness-bridge explain --from A --to B[,C]` shows per
  artifact kind what a conversion keeps, approximates and loses, and why, without
  any files. It is derived from the adapters.
- **`--via` (roadmap C-6)** for `convert` and `check`: `A -> B -> C` in one
  command, with the step on every diagnostic and a warning when a step flattens a
  whole artifact kind.
- **`convert --no-validate`** and `ConvertOptions.validate`: write without the
  checks of W-3. The output, `--json` (`validationSkipped`) and `--report` say
  so. There is no config key, so a repository cannot switch the checks off.
- **Generated README tables (roadmap C-7).** `npm run docs:notes` writes the
  support matrix and a table of what each target loses, taken from `explain`; a
  test fails when they are out of date.
- **Windows and macOS (roadmap S-4).** Names Windows cannot have are an error
  there and a note elsewhere; names that differ only in case get a note, and are
  never written over each other. CI runs the test suite on both systems.
- `validateContent`, `validateDirectory`, `explain`, and the optional
  `ConversionOptions.via`, `Diagnostic.stage`, `validation` and
  `WriteOptions.inspect` in the public API.
- **`check` with `--diff` (W-2).** Compares what `convert` would write with the
  files on disk and writes nothing: exit `0` in sync, `1` drift or error, `2`
  bad usage. It uses the same preflight as `convert`, supports `--json` and
  `--report`, and masks secrets on both sides of the diff.
- **Project configuration file (W-1).** `.harness-bridge.json` or
  `.harness-bridge.jsonc` holds defaults for `convert` and `check`, including
  `ignore` patterns and `rename` maps. It is strictly validated, its paths
  cannot leave the project, and flags override it (`--config`, `--no-config`,
  `--no-legacy-prompts`). `harness-bridge init` writes a starter file.
- `check`, `comparePlannedFiles`, the config functions and types, and the
  optional `ignore`, `rename`, `preview` and `warnings` fields in the public
  API.
- **Format-preserving merges (S-1).** Merging into an existing JSON/JSONC or
  YAML config edits only the keys that change: comments, key order,
  indentation, trailing commas, CRLF line endings, a BOM and YAML anchors are
  kept. A merge that changes nothing leaves the file byte-identical in every
  format. TOML has no comment-preserving writer, so a changed TOML file is
  still re-serialized, now with a `NOTE` in the output, `--json` and `--report`.
- **Atomic writes and rollback (S-2).** Files are written to a temporary
  sibling and renamed into place, keeping the existing mode. If a write fails,
  the files already written for that target are restored or removed and a
  `ROLLBACK` line says whether that worked.
- `WrittenFile.notes`, `WrittenFile.plannedPath` and `WriteResult.rollback`
  (all optional) in the public API.
- **Named arguments (roadmap C-1).** Claude Code `arguments` frontmatter is read
  into the IR (`Skill.arguments`, `Command.arguments`) and `$name` becomes
  `{{ARGNAME:name}}` for declared names only. Targets with positional arguments
  (OpenCode, Kiro) get the declared position, Gemini CLI `{{args}}` when there is
  just one, legacy Copilot prompt files `${input:name}`, the rest readable text;
  every case is reported, as are names left in code blocks and shell commands.
- **`--expand-imports` (roadmap C-2)** and `ConvertOptions.expandImports`: inline
  `@path` instruction imports for targets without imports, with cycle, depth,
  count and size limits, and never from outside the source directory or from
  files that may hold secrets. Off by default.
- **`--model-map` (roadmap C-3)** and `PlanOptions.modelMap`: replace model names
  for all targets or for one (`codex:sonnet=...`).

### Changed

- **Private instructions stay private.** `CLAUDE.local.md` and `AGENTS.local.md`
  were merged into the shared instruction file of the target. They are left out
  now, with a warning, and `--expand-imports` does not inline `*.local.md` files.
- **Permission rules never allow more after a conversion.** An `allow` rule that
  would get wider in the target, or whose limiting `ask`/`deny` rule is lost, is
  left out with a warning. For example `Bash(git status)` became a prefix rule in
  Codex, Gemini CLI, Cursor and Devin, which allowed every command that starts
  with it. `ask` and `deny` may get wider, and are reported.
- Permission rules are translated between exact commands, prefixes, globs and
  Zed's regular expressions. Before, a Codex or Gemini CLI `rm -rf` deny only
  matched that exact text in Claude Code, OpenCode, Grok and Zed, and Zed
  expressions were copied as globs, so both had no effect.
- Zed: a `webfetch(domain:x)` rule matches that host and its subdomains only,
  with a warning that Zed does not document what `fetch` patterns are compared
  with. `mcp:server:*` rules are dropped instead of written under a key that is
  not documented. A bare `deny` is no longer undercut by an `allow` pattern.
- Gemini CLI policies get a `priority`, so that `deny` wins over `ask` and `ask`
  over `allow`.
- Devin: a tool that a skill approves for some commands only is left out of
  `allowed-tools`, which would approve all of them.
- `convert` and `check` no longer treat CRLF line endings in the output as a
  difference, and keep them when a text file changes.
- **A disabled MCP server no longer comes out enabled.** Claude Code, Copilot,
  Cursor, Gemini CLI and Grok have no switch in the server entry, so the server
  is left out with a warning. It used to be written and start.
- Hook script warnings also cover paths behind a project directory variable,
  such as `"$CLAUDE_PROJECT_DIR"/.claude/hooks/lint.sh`.
- An existing `opencode.jsonc` is merged into instead of creating a second
  `opencode.json`. If both exist, `opencode.jsonc` is used and a note says so.
- Empty and comment-only JSON/YAML config files are merged into; they used to
  be conflicts that needed `--force`. Files starting with a BOM are accepted.
- A write now stops at the first failure instead of trying the remaining files,
  and refuses to replace a file that was changed during the run.
- **`convert --dry-run` exits `1` when the real run would refuse a file**, and shows
  it as `CONFLICT`. It used to exit `0`.
- **`--force` is needed for every merge that would remove the only copy of a
  secret**, in all `--secrets` modes and also in a file that is only a target. Before,
  that was only so for MCP servers in the files of the source.
- `check` exits `1` when an MCP server or a hook that is switched off in the source
  is still on in an existing target file. A warning names it; nothing is removed.
- A Zed `allow` pattern for commands is only converted when a glob allows nothing
  more. `^npm run .*$` or `^npm run ` are left out; they were converted with a warning.
- `convert --dry-run` shows the file that would really be written, such as an
  existing `opencode.jsonc`; `--json` then adds `plannedPath`.
- `convert` with several targets plans all of them before writing the first.
- Harness variables (`${CLAUDE_SKILL_DIR}`, `${CLAUDE_PROJECT_DIR}`,
  `${workspaceFolder}`, `${selection}`, ...) stay literal and get one `lossy`
  diagnostic per item and variable for every target. Cursor MCP output no longer
  rewrites `${CLAUDE_PROJECT_DIR}` and the like to `${env:...}`.

### Fixed

- Diffs and previews hide more secrets: in `.env` files with Windows line
  endings, values and private keys over several lines, `Authorization` headers
  and options such as `--api-key` whose value has no digit, tokens of a known
  form, and `DB_PASS=...`.
- A `*` inside a command prefix of Cursor, Gemini CLI or Devin is an ordinary
  character there; as a wildcard elsewhere it allowed more. Such `allow` rules
  are left out, also a rule that is only `*`. `alwaysAllow: ["*"]` of Roo Code and Cline no longer approves
  every tool in Kiro.
- The check for the only copy of a secret also works when `--out` is a link to
  the source folder.
- **Secrets are masked in all output**, also in hook commands, permission rules,
  scripts and prose, in addresses such as `mongodb+srv://`, in commented lines of
  `.env` files and in files with a BOM. `--secrets env` and `strip` report every secret
  they still write there. Variable names in Codex `env_http_headers` are no longer
  taken for secrets, and `env` gives no secret a name that is used in an argument,
  address or command.
- **Permissions that got wider or stopped protecting:** Zed `\b` (`^python\b` allowed
  `python3`), Claude Code `mcp__git*` (allowed every MCP server), Zed patterns that
  match everything in OpenCode, OpenCode V2 rules written as V1 (also those of an
  agent), Grok `Any`, Devin addresses without a path, and a merge that took
  `*.env` for a part of `?.env`. OpenCode rules that a later one overrules are left
  out whatever their effect. A string that is not closed in a Codex `.rules` file no
  longer hides the rules after it. A broader `deny` is no longer reported as weaker.
- **Hooks that are switched off stay off** for Codex (`[features] hooks = false`),
  Claude Code `.claude/settings.local.json` and the settings of a Copilot repository.
  `PostToolUseFailure` and `PostCompact` keep their matcher where both harnesses have
  it; that Copilot may ignore a matcher on `preToolUse` and `postToolUse` is reported.
- **Renamed MCP servers** are followed into every native field: Claude Code
  `disabledMcpjsonServers` and agents, Gemini CLI `mcp.excluded`, Kiro tool lists and
  matchers, OpenCode agent permissions and Zed profiles. A rename in place can be
  repeated.
- Skills with equal folders no longer overwrite each other, `@imports` of Copilot
  files move with them, copied scripts of Cline hooks are not read as hooks, and a
  broken `.claude/settings.json` is reported for `--kinds mcp` too.
- `explain` says `partly` when some items of a kind are lost, Kiro
  `oauth.oauthScopes` is read, an up-to-date file keeps its mode, `init --from` keeps the
  other harnesses, and `validate` no longer warns about valid free-form objects.
- **Merging into your files.** Lists that lose entries of yours (hooks, deny
  rules) and OpenCode permissions that get weaker are named in a `NOTE`. A broad
  OpenCode rule such as `"*": "allow"` is added before your own stricter patterns,
  which it used to switch off. An MCP server with another command or URL is
  replaced as a whole: the new one used to get your headers and variables.
- **`--secrets env` no longer overwrites the only copy of a secret.** Converting
  Claude Code to Copilot in place replaced the values in `.mcp.json`, which both
  use; that now needs `--force`.
- Secrets in MCP arguments and URLs (`--token x`, `?api_key=x`) are masked in
  `inspect`, `--dry-run`, `--json` and `--diff`.
- **Permissions.** Claude Code rules for a whole MCP server (`mcp__github`) are
  converted, a `Read` deny also blocks edits as it does there, and rules for
  unknown tools are kept in a same-harness conversion. Codex rules with
  alternatives (`["git", ["push", "fetch"]]`) are read; they were dropped, and the
  `allow` they limited stayed. When an `ask` or `deny` rule cannot be read (Gemini
  CLI regular expressions, some Zed ones), the `allow` rules it may limit are left
  out. A Gemini CLI `allow` for one mode or subagent no longer becomes general.
- An agent whose tools have no Roo Code group no longer gets all groups, and tool
  patterns that Roo Code, Gemini CLI and Copilot lists cannot hold are reported.
  A pattern in Claude Code `disallowedTools` removes the whole tool, as it does
  there.
- **Hook matchers.** `Edit|Write|MultiEdit` is translated as far as possible; one
  unknown name used to leave all of it in the words of the source, so that the hook
  never ran. What cannot be translated is reported. MCP tools are named as Cursor
  and Kiro expect. Hooks switched off with `disableAllHooks` are left out instead of
  starting to run.
- **Order of OpenCode permissions.** OpenCode to OpenCode keeps the order of the
  rules, which decides there; they used to be grouped by effect. A rule that a later
  one switches off is not brought back to life in another harness. A merge keeps the
  order of your rules and of the new ones, and a `NOTE` names each new rule that is
  an exception to a stricter one of yours.
- **Patterns that got wider or stopped protecting:** Devin `Write(**)` also denies
  edits; `https://example.com*` is no longer taken for one site; Grok hosts without
  a dot (`localhost`); runs of spaces, tabs and line breaks before the arguments;
  Cursor entries that look like `command:arguments`; a final `:*`, which only Claude
  Code reads as a prefix; Devin URL patterns with a `*` in the host; `**/foo*` in
  OpenCode. That Zed patterns ignore upper and lower case is reported.
- In Gemini CLI a default for a whole tool (OpenCode, Zed) no longer beats the more
  specific rules, and Gemini CLI to Gemini CLI writes priorities, so that `deny` wins.
- Tool patterns of an agent are written for OpenCode as it reads them; `Bash(git add:*)`
  matched nothing there, and `Read(src/*)` allowed subfolders too.
- An unreadable `ask` or `deny` rule follows `rename.mcp`.
- **Secrets.** A diff also hides a token that is repeated without its URL, option or
  `Bearer`. `--secrets env` does not reuse a variable that Codex forwards already.
  `%NAME%` of Gemini CLI is a reference. A config path through a link that leads
  nowhere is refused.
- **Hooks.** `PermissionRequest` keeps its matcher between Claude Code, Codex and
  Kiro. Arguments of a Copilot `exec` hook reach the target unchanged, and a script
  among them is copied or reported. A hook that is switched off in Gemini CLI stays
  off with `--copy-hook-scripts`.
- An `@import` between Claude Code and Gemini CLI still leads to the same file when
  the instruction file moves; imports in indented code blocks are left alone.
- `--dry-run` shows what would block the run, and `--json` and `--report` include its
  notes. `--via` no longer repeats remarks about the source files.
- A file that is up to date already is still checked for changes during the run and
  for a second name that only differs in case.
- `validate` knows the user files of Devin, `.mcp.json` without `mcpServers`, and the
  objects of Kiro resources, matchers and old hooks.
- **Codex rules.** Text in strings and docstrings of a `.rules` file is no longer
  read as a rule, a `#` in a string no longer hides the rule after it, and an
  argument with spaces (`"fix bug"`) stays one argument. A literal `*` no longer
  becomes a wildcard that allows more. When a rule cannot be read, other harnesses
  get no `allow` rule that it may have limited.
- **Roo Code modes without tool groups** (`groups: []`, `groups: [mcp]`) no longer
  come out with all tools. Copilot `tools: ["*"]` means all tools everywhere;
  Roo Code and Zed used to get none.
- Kiro hooks with `enabled: false`, Copilot hook files with `disableAllHooks` and
  hooks switched off in Gemini CLI `hooksConfig` no longer start to run elsewhere.
- A Copilot hook for PowerShell, for Bash or with `exec` stays that way in Copilot;
  elsewhere the arguments of `exec` are kept and the lost limit is reported.
- Kiro hooks on a group of tools (`write`) also run for the other tools of that
  group, and matchers on subagent types are no longer changed into tool names.
- **`--scope user`** writes permissions to the user file of OpenCode, Zed and Devin,
  also when there is nothing else to write.
- A Kiro agent whose prompt is a `file://` address gets the text of that file.
  OpenCode agents in `.opencode/mode(s)`, its fallback to `~/.claude/CLAUDE.md`, a
  Gemini CLI skill directly in the skills folder and Zed servers of an extension
  are no longer lost.
- Commands become Devin skills that only the user can start, `is_background` is
  kept between Cursor and Grok, OpenCode V2 `references` is written as V1
  `reference`, and a rule for `src/../app/**` no longer lands in `src`.
- Loss reports no longer list notes of harness-bridge itself as lost fields, and
  say when a shell command ends up in a code block that does not run.
- **Nothing is lost in silence.** Items whose names become equal (`a/b.md` and
  `a-b.md`, or two Chinese names) no longer overwrite each other. Symbolic links in
  harness folders, `.claude/settings.local.json`, MCP servers in `~/.claude.json`,
  files that are not UTF-8 and OpenCode prompts that refer to a file are reported.
- Converting in place no longer adds the same rules to `AGENTS.md` in every run, and
  Claude Code to Claude Code keeps files in subfolders where they are.
- Shell commands with braces (`docker inspect --format '{{.State}}'`) are no longer
  cut, `@types/node` in inline code is no longer taken for a file, empty MCP
  arguments are kept, and scripts of skills stay executable.
- Rules, tool lists and hooks follow `rename.mcp` for `mcp__server` and for server
  names with dots or spaces.
- `--out` can be a root folder such as `/` or `D:\`.
- OpenCode agents keep the pattern of `Bash(git *)` in their tool lists instead
  of getting the whole tool, and a dropped V1 `deny` pattern says that protection
  is weakened.
- Zed to Zed: a permission pattern without regular expression syntax, such as
  `git status`, is written back as it was instead of as `^git status$`.
- `explain` covers the MCP fields of C-5.
- `docs/research-final` is part of the Docker test image, which the tests need.
- Servers listed in Claude Code `disabledMcpjsonServers`, in Gemini CLI
  `mcp.excluded`, or missing from its `mcp.allowed` are read as disabled.
- An OpenCode `startup` or `catalog` timeout is no longer converted into a
  tool-call timeout, a Kiro `timeout` next to `requestTimeout` is no longer
  lost, and a Kiro limit of `0` ("no limit") is no longer passed on as zero.
- A variable reference in MCP `env`/headers that the target does not expand, and
  an empty MCP tool allow list, are now diagnosed for every target.
- Hooks on events that only the source harness has (Cursor
  `beforeShellExecution`, Cline `TaskResume`, ...) were written into the target
  under that name, where they never run, without a diagnostic. They are now
  dropped and reported.
- Globs with a comma inside braces, such as `**/*.{ts,tsx}`, were split into two
  broken globs when a rule or skill had its globs as one string.
- Windsurf: `edit(src/**)` permission rules were written as `edit`, which allowed
  (or denied) every edit. They are now `Write(src/**)`.
- Cline and Windsurf rule diagnostics name the `field` that was lost.
- TOML dates are no longer turned into empty tables or UTC timestamps when a
  merge touches them.
- Parse-error diagnostics and merge conflicts no longer quote the broken file,
  which could print a secret.
- `$1` inside an awk program (`awk '{print $1}'`) is no longer taken for an
  argument.
- Descriptions generated from a command's first line no longer contain internal
  tokens such as `{{ARGS}}`.
- **Hook matcher semantics per event (audit F-08).** Event maps now declare,
  per target and from `docs/research-final/`, which canonical events accept a
  matcher and what it is tested against. `resolveHookMatcher` drops matchers on
  events where the target documents no matcher support or tests a different
  subject (e.g. Claude `SessionStart` `startup` → Copilot/Cursor), keeps the
  hook, and emits one `lossy` diagnostic with `field: 'matcher'` naming the
  dropped value and warning that the hook now runs more often. Tool-event
  matchers are preserved and same-harness conversions keep every matcher.
- **Permission mapping hygiene (audit F-09).** Permission planning now uses
  the shared `planPermissionEffect` helper in all adapters: canonical tools
  the target does not know are dropped with a `warn` diagnostic (and dropped
  deny/ask rules state that protection is weakened), duplicate mapped rules
  are deduplicated per effect with first-wins order without letting an allow
  swallow a deny (fixing duplicated OpenCode agent `edit` denies), and the
  matrix asserts emitted permission rules only use target-mapped tools or are
  diagnosed.

## [0.2.2] - 2026-12-18

### Changed

- Repository history now credits the maintainer: every commit carries a
  `Co-authored-by: Rubenlagolopez` trailer (GitHub no-reply address). Commit
  contents are unchanged; commit hashes changed, and the `v0.2.0`/`v0.2.1`
  tags were moved to the rewritten commits.
- Released from the rewritten history so the build provenance attestations
  reference commits that exist on `main`. Binaries are functionally identical
  to 0.2.1.

## [0.2.1] - 2026-12-18

### Added

- **Build provenance attestations.** The release workflow signs every release
  archive, `SHA256SUMS` and `install.sh` with a Sigstore-backed GitHub build
  provenance attestation (SLSA). Verify with
  `gh attestation verify <file> --repo Rubenlagolopez/harness-bridge`. The
  attestation permissions (`id-token`, `attestations`) are granted only to the
  release job.

### Notes

- OS code signing (Apple Developer ID notarization, Windows Authenticode) is
  still not done; it needs paid signing identities. Binary size is unchanged:
  `strip` removes Bun's embedded `.bun` section and breaks the executable, so
  binaries must not be stripped.

## [0.2.0] - 2026-12-18

### Added

- **OpenCode V1 default dialect** (`--opencode-config v1|v2`, default `v1`):
  V1 output uses `mcp.<name>`, the `permission` object and V1 agent/command/
  skill frontmatter so the current stable `opencode-ai@1.19.6` loads converted
  configs. `--opencode-config v2` opts into the V2 dialect (`mcp.servers`,
  ordered `permissions[]`, V2 agent frontmatter). Reading accepts both
  dialects; V2-only constructs that cannot be expressed in V1 produce
  `dropped`/`lossy` diagnostics instead of invalid config (sandbox finding
  S-1, audit O-02).
- **Per-kind placeholder support.** Placeholder codecs declare which tokens
  each artifact kind supports; OpenCode skills get readable fallbacks plus
  `lossy` diagnostics, Kiro skills keep tokens with a CLI-only substitution
  note, and the matrix asserts every canonical token survives or is covered by
  a diagnostic naming the item (audit O-02/O-03).
- **Skill `paths` in the IR.** Read/written by `claude-code`, `cursor` and
  `grok`; targets that cannot express it emit one `dropped` diagnostic per
  skill. The matrix gains field-level assertions for skills (`paths`,
  `license`, `allowedTools`, `disableModelInvocation`), MCP
  (transport/endpoint/timeout/env+header keys) and hooks
  (event/type/matcher) (audit F-01/O-04, F-12/O-12).
- **Golden snapshot safety net** (`test/golden/`): 198 target manifests
  (196 source×target plans plus OpenCode V2 and Copilot legacy-prompt
  variants) pinning planned file paths/SHA-256 hashes and diagnostics;
  regenerate intentionally with `UPDATE_GOLDEN=1 npx vitest run test/golden`.
- **Release archives.** `harness-bridge-<target>.tar.gz` and `.tar.xz` for the
  5 Unix targets and `harness-bridge-windows-x64.zip` for Windows, each
  containing a single executable at the archive root, plus `SHA256SUMS` over
  the 11 archives. `scripts/install.sh` downloads, verifies and extracts the
  `.tar.gz` archive; the Windows `.zip` is a manual download (audit O-07).
- **Real-harness verification sandbox** (`sandbox/`): a disposable Docker
  image with the real Claude Code, OpenCode, Codex CLI, Gemini CLI, Copilot
  CLI, Cline CLI, Kiro CLI, Grok Build (Cursor CLI), Aider and Devin CLI plus
  the compiled Linux binary, fixtures, MCP stub and e2e runner. Live checks run
  against the NaN cluster with model `qwen4-35b-a3b` (reasoning effort `high`).
- **Supply-chain and tooling commands:** base images pinned by tag + multi-arch
  index digest in `docker/Dockerfile` ARG defaults; `sh scripts/docker.sh pins`
  prints current digests and detects drift (audit O-10).
- **Documentation and license:** user-first `README.md` rewrite with worked
  recipes, full Spanish translation `README.es.md`, MIT `LICENSE`
  (`Copyright (c) 2026 Ruben Lago Lopez`) and `license: MIT` in `package.json`.

### Changed

- **OpenCode defaults changed from V2 to V1.** V1 is what stable
  `opencode-ai@1.19.6` accepts; V2 remains available with
  `--opencode-config v2` and is covered by its own golden snapshot.
- **CI builds all targets once.** `ci.yml` is reusable via `workflow_call`;
  the `bins` job cross-compiles the 6 targets a single time and uploads the
  `harness-bridge-binaries` artifact, and `test-binary`/`smoke-linux` reuse it
  through a BuildKit named context. `release.yml` now calls the full CI
  workflow (including the native smoke matrix on Linux/macOS/Windows) before
  publishing the same CI-built archives (audit O-05/O-06).
- **Single Docker pipeline entrypoint.** `scripts/docker.sh` is the only
  implementation; Makefile targets delegate to it. `docker-compose.yml` was
  removed (audit O-09).
- **Installer and slug.** `scripts/install.sh` now uses
  `Rubenlagolopez/harness-bridge`, downloads/verifies/extracts the `.tar.gz`
  release archive, and its tests run end-to-end against a local fake release
  server.
- **Adapter helper deduplication.** Shared helpers (`safeRelFile`,
  `filesMapPut`, `copyPlainObject`, `firstNonEmptyLine`, `trimBody`,
  `sortHooks`/`hookSortKey`, `mergeBundleExtra`) moved into
  `src/adapters/common.ts`; output is byte-identical, enforced by the golden
  manifests (audit O-08).
- **Diagnostics accuracy.** Cline (and other adapters) now report items that
  are written in an approximated form as `approximated` instead of `dropped`;
  the matrix asserts that an item present in the target re-read has no
  whole-item `dropped` diagnostic (sandbox finding T-4).
- **Consistent field-level diagnostics (R-1).** `Diagnostic` gains an optional
  `field`; field-level losses on written items across all 14 adapters and
  shared helpers are `lossy`/`approximated` with `field` (for example
  `allowedTools`, `license`, `timeoutMs`, `frontmatter.argument-hint`,
  `settings.$schema`) and `; not carried over` wording, while whole-item
  losses remain `dropped` without `field`. CLI loss reports render
  `[item · field]` and `--json`/`--report` include `field`; the matrix rejects
  any whole-item `dropped` diagnostic for a target-present item with no
  message exemptions and requires `field` on field-level diagnostics; the
  sandbox runner keys expectation policy on `field` (message heuristics kept
  as fallback); READMEs, architecture/adapter docs and golden diagnostic
  snapshots were updated (planned file hashes unchanged).
- **Stricter matrix loss checks.** `diagCovers` uses exact `item` equality
  (no substring matching), the duplicated hook-matcher predicate is
  de-duplicated, and field-level assertions cover the highest-value
  cross-harness fields (audit F-12/O-12).
- **Documentation hygiene.** Fixed `docs/AUDIT.md` auditor attribution to
  `nan/deepseek-v4-flash` (DeepSeek V4 Flash) and added a pointer to
  `docs/AUDIT-OPUS.md` (audit O-13); updated `docs/ROADMAP.md` with v0.2.0
  status and completed items.

### Fixed

- **OpenCode configs now load in stable OpenCode.** The V2-only default
  (`permissions` array, `mcp.servers`, V2 agent `permissions:`) made
  `opencode-ai@1.19.6` reject the whole project config; V1 is now the default
  (S-1).
- **Silent OpenCode/Kiro skill placeholder loss.** Claude Code → OpenCode
  skills no longer keep `$ARGUMENTS`/`$1`/`` !`cmd` `` literally without a
  diagnostic; they get readable fallbacks + `lossy` diagnostics. Kiro skill
  tokens carry a "Kiro CLI-only substitution" note (O-02/O-03).
- **Skill `paths` preserved.** Claude Code ↔ Cursor/Grok no longer drop skill
  `paths` with a factually wrong diagnostic (F-01/O-04).
- **Matrix diagnostic matching.** Short item names can no longer be "covered"
  by unrelated substring matches; duplicate hook-matcher predicates removed
  (F-12/O-12).

### Security

- **Sandbox isolation hardening (T-1/T-2/T-3):** the repository is mounted
  read-only; every live check attempt and negative control runs in a fresh
  child container containing only that check's converted project (no
  `/workspace`, source fixtures or other targets' trees); transcripts are
  parsed so passes that relied on reading the artifact file are reported as
  `pass-via-file-read`; negative controls are added; expected-unsupported
  checks observed passing are reported as `unexpected-pass`; the Docker socket
  is mounted only into the orchestrator (never in live child containers or
  interactive shells).

### Tests

- 33 test files / 809 tests in normal Node mode: 807 passed, 2 binary-mode
  tests skipped without `HB_CLI_BIN` (stripped environment and bunfig/.env
  autoload). Added golden snapshots (198 target manifests), V1/V2 OpenCode
  dialect tests and regressions, per-kind placeholder tests, skill `paths`
  field-level matrix assertions, stricter exact-item matrix checks, installer
  archive end-to-end tests, and sandbox isolation/contract tests.

## [0.1.1] - 2026-12-17

### Security

- **Standalone binaries no longer load configuration or code from the
  working directory** (audit O-01). `bun build --compile` now runs with
  `--no-compile-autoload-bunfig`, `--no-compile-autoload-dotenv`,
  `--no-compile-autoload-tsconfig` and `--no-compile-autoload-package-json`.
  Previously a `bunfig.toml` with `preload = ["./evil.js"]` or a `.env` file
  in an untrusted repository could execute arbitrary code or inject
  environment variables as soon as `harness-bridge` was run inside it (even
  `--version`). Regression checks were added to `scripts/smoke-binary.sh`,
  `scripts/smoke-binary.ps1` and the binary-mode test suite
  (`test/unit/binary.test.ts`).

## [0.1.0] - 2026-12-17

Initial release.

### Added

- **Conversion engine**: canonical intermediate representation (IR) and CLI
  (`list`, `detect`, `inspect`, `convert`) converting instructions, rules,
  skills, commands, agents, MCP servers, hooks and permissions (8 artifact
  kinds) across **14 harness targets**: `claude-code`, `opencode`, `codex`,
  `gemini-cli`, `copilot`, `cursor`, `grok`, `windsurf` (Devin Desktop),
  `cline`, `kiro`, `roo-code` (archived), `zed`, `aider` and `agents-md`
  (AGENTS.md + Agent Skills).
- **Explicit loss reporting**: every conversion reports dropped/approximated
  items grouped by kind; Markdown reports via `--report`; `--dry-run`,
  `convert --json`, `inspect --json` and `list --json` output.
- **Safety**: MCP `env`/headers secret masking in inspect, dry-run, JSON and
  report output; writes confined to `--out`; no overwrite without `--force`;
  preflighted, key-by-key deep merges for shared JSON/JSONC/TOML/YAML configs;
  symlink-escape and path-traversal protections.
- **Standalone binaries**: self-contained executables compiled with Bun inside
  Docker (`bun build --compile --minify`) for six targets —
  `harness-bridge-linux-x64`, `harness-bridge-linux-x64-baseline` (CPUs
  without AVX2), `harness-bridge-linux-arm64`, `harness-bridge-darwin-arm64`,
  `harness-bridge-darwin-x64` and `harness-bridge-windows-x64.exe` — plus
  `SHA256SUMS` and compile-time version injection (`src/version.ts`,
  `__HB_VERSION__`). No Node, npm or Bun required at runtime.
- **Docker-only development pipeline**: multi-stage `docker/Dockerfile`
  (`test`, `typecheck`, `build`, `test-binary`, `smoke`, `export`),
  `Makefile`, `docker-compose.yml`, `scripts/docker.sh` (no-make wrapper),
  `scripts/build-binaries.sh`, and `bun.lock`.
- **Binary verification**: `HB_CLI_BIN` binary-mode test suite support,
  vendor-free POSIX smoke test (`scripts/smoke-binary.sh`), Windows PowerShell
  smoke test (`scripts/smoke-binary.ps1`), tsx-vs-binary parity check
  (`scripts/parity-check.sh`), and binary/installer unit tests.
- **Distribution tooling**: end-user installer `scripts/install.sh`
  (Linux/macOS, SHA-256 verification, `--version`/`--dir`/`--dry-run`) and
  GitHub Actions workflows `.github/workflows/ci.yml` and
  `.github/workflows/release.yml` (tag-driven release with the six binaries,
  `SHA256SUMS` and `install.sh`; workflows run once the repository is pushed
  to GitHub — no remote is configured yet).
- **Documentation**: `README.md` install and Docker development sections,
  `docs/BUILDING.md` maintainer guide, `docs/AUDIT.md`, `docs/ROADMAP.md`,
  `docs/ADAPTER_GUIDE.md`, `docs/ARCHITECTURE.md`, `docs/CHAINING.md`, and
  reconciled format research in `docs/research-final/`.

### Fixed

Audit fixes (see `docs/AUDIT.md`):

- **Copilot hooks/matchers**: prompt hooks are emitted only for
  `sessionStart`, and hook matchers use Copilot runtime tool names rather than
  agent-tool aliases.
- **Claude permission rules**: canonical permission rules with no Claude
  equivalent (e.g. `*(*)`, `external_directory(*)`) are no longer written
  verbatim.
- **`--src` validation**: a nonexistent source directory now exits 1 with an
  error instead of producing an empty successful conversion.
- **Hook-script warnings**: hooks referencing relative script paths emit a
  warning diagnostic that the script is not copied.
- Matcher deduplication (`edit|write` no longer produces repeated Cursor
  matcher entries).

### Tests

- 779 tests across 32 test files covering typecheck, adapters, safe writer,
  adversarial paths, secrets, CLI e2e, round-trip, the full 14×14 conversion
  matrix, binary parity, installer dry-run and audit regressions (778 pass plus
  1 binary-only test skipped in normal mode; all 779 pass in binary mode with
  `HB_CLI_BIN`), plus the Node-free smoke test in a `debian:bookworm-slim`
  container.

### Notes

- The npm package is not published and the binaries are not code-signed or
  notarized (unsigned macOS/Windows builds trigger Gatekeeper/SmartScreen
  prompts). The Linux binaries require glibc and do not run on Alpine/musl.
