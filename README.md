# harness-bridge

Convert the customization artifacts of one AI coding harness — instructions,
rules, skills, commands, agents, MCP servers, hooks and permissions — into
another harness's native on-disk format, with an explicit report of everything
that was dropped, approximated or changed.

[![CI](https://github.com/Rubenlagolopez/harness-bridge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Rubenlagolopez/harness-bridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/Rubenlagolopez/harness-bridge)](https://github.com/Rubenlagolopez/harness-bridge/releases)

English | [Español](README.es.md)

## Why

Every AI coding harness has its own idea of where your project configuration
lives and how it is written. Claude Code uses `CLAUDE.md`, `.claude/rules/`
and `.claude/commands/`; Cursor uses `AGENTS.md` and `.cursor/rules/*.mdc`;
GitHub Copilot uses `.github/copilot-instructions.md`,
`.github/instructions/` and `.github/agents/`; OpenCode, Codex, Gemini CLI,
Windsurf/Devin, Cline, Kiro, Zed, Aider, Grok and others each have their own
files and syntax for instructions, rules, skills, commands, agents, MCP
servers, hooks and permissions. Moving to a different tool means rewriting all
of that by hand — or leaving your setup behind.

`harness-bridge` reads one harness's native layout into a canonical
intermediate representation (IR) and writes it out in the target harness's
layout:

- **14 harness adapters** (12 harness-specific active adapters, the generic
  AGENTS.md + Agent Skills adapter and the archived Roo Code adapter),
  **8 artifact kinds**.
- **Nothing is lost silently.** Every item or field the target cannot express
  produces a diagnostic in a loss report grouped by artifact kind. You see
  exactly what was dropped, approximated or kept with lossy semantics before
  and after writing.
- **Deterministic and offline.** It is a syntax and format converter, not an
  LLM rewriter: no network calls, no telemetry, no prompt rewriting.
- **Safe by default.** Writes are confined to `--out`; existing files are
  never overwritten without `--force`; shared config files are deep-merged;
  MCP `env`/`headers` secrets are masked in previews, JSON and reports. Target
  config files get them verbatim, or as references to environment variables
  with [`--secrets env`](#secrets).
- **One self-contained binary.** No Node.js, npm or Bun needed to run it.

## Quick start (60 seconds)

Install on Linux or macOS (see [Installation](#installation) for Windows,
archives, and building from source):

```sh
curl -fsSL https://raw.githubusercontent.com/Rubenlagolopez/harness-bridge/main/scripts/install.sh | sh
```

From inside an existing Claude Code project (any project with `CLAUDE.md`
and/or `.claude/`), preview and run a conversion to Cursor:

```sh
# 1. See which harness configuration is detected in the current directory.
harness-bridge detect .

# 2. Preview the conversion: prints the file plan and loss report, writes nothing.
harness-bridge convert --from claude-code --to cursor --dry-run

# 3. Convert for real into ./converted and save a Markdown loss report.
harness-bridge convert --from claude-code --to cursor --out ./converted --report /tmp/hb-report.md

# 4. Read the loss report (also printed in the terminal; no secret values).
cat /tmp/hb-report.md
```

The output of step 2 looks like this (trimmed; run against the bundled
Claude Code fixture, so your own file names and counts will differ):

```text
$ harness-bridge convert --from claude-code --to cursor --dry-run
Converting claude-code -> cursor (src: ., out: ., scope: project, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions, dry-run)

Target cursor:
  plan AGENTS.md (365 bytes)
--- AGENTS.md ---
@AGENTS.md

## Claude Code

- Use 2-space indentation.
...
--- end AGENTS.md ---
  plan packages/api/AGENTS.md (115 bytes)
  plan .cursor/rules/api.mdc (225 bytes)
  ...
  plan .cursor/mcp.json [merge json] (696 bytes)
  ...
Loss report (cursor):
Loss report: 55 diagnostic(s) — errors: 0, warnings: 54, info: 1
  instructions: 1
    - warn/lossy [AGENTS.md]: Multiple instructions (claude-md, claude-local-md, claude-claude-md) merged into AGENTS.md; Cursor has one AGENTS.md per directory
  rules: 1
    - warn/lossy [nested-security · frontmatter.description]: Field 'frontmatter.description' from claude-code is not representable in cursor; not carried over
  skills: 12
    - warn/lossy [changelog · body]: Cursor has no documented placeholder substitution syntax; {{SHELL:git diff HEAD}} replaced with readable text
    - warn/lossy [deploy · allowedTools]: Skill allowedTools (bash(git status), bash(npm run build), read) are not supported in Cursor Agents Window skills; not carried over
  ...
```

Step 3 writes the files and reports what changed:

```text
$ harness-bridge convert --from claude-code --to cursor --out ./converted --report /tmp/hb-report.md
Report written to /tmp/hb-report.md
Converting claude-code -> cursor (src: ., out: ./converted, scope: project, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions)

Target cursor:
  write AGENTS.md (365 bytes)
  write packages/api/AGENTS.md (115 bytes)
  write .cursor/rules/api.mdc (225 bytes)
  ...
  wrote AGENTS.md (created)
  wrote packages/api/AGENTS.md (created)
  wrote .cursor/rules/api.mdc (created)
  ...
Loss report (cursor):
Loss report: 55 diagnostic(s) — errors: 0, warnings: 54, info: 1
  ...
```

How to read the loss report:

- The header counts diagnostics by level: `errors`, `warnings`, `info`.
  Warnings do **not** fail the conversion (exit code `0`); error-level
  diagnostics or write conflicts exit `1`.
- Each line is `level/code [item]: message`, or
  `level/code [item · field]: message` when a field-level loss is reported
  on an item that was still written. For example
  `warn/lossy [deploy · allowedTools]: Skill allowedTools (...) are not
  supported in Cursor ...; not carried over` says the `deploy` skill is still
  written, but its `allowedTools` field was not carried over and why.
- Diagnostics are grouped by artifact kind (`instructions`, `rules`, `skills`,
  `commands`, `agents`, `mcp`, `hooks`, `permissions`). Empty kinds are still
  listed with `0`.
- `dropped` always describes a whole item that was not written and never sets
  `field`; field-level losses on written items use `lossy` or `approximated`
  and carry `field`. The Markdown report written by `--report` contains the
  same diagnostics plus the file plan; it never contains MCP `env`/`header`
  values.
- `--json` emits the same diagnostics as structured JSON, including `field`
  when present.

If the conversion looks good, review the files in `./converted` and copy them
into your target project (or convert directly with `--out .`).

## Installation

### Requirements

**To run the standalone binary** (no Node.js, npm or Bun required):

- **Linux:** x86-64 or arm64, glibc 2.28 or newer (Ubuntu 20.04+, Debian 10+,
  Fedora, ...). **Alpine/musl is not supported**; use a glibc-based
  distribution/container or build from source. For x86-64 CPUs without AVX2,
  use the `linux-x64-baseline` build.
- **macOS:** macOS 11 or newer, Apple Silicon (`darwin-arm64`) or Intel
  (`darwin-x64`).
- **Windows:** Windows 10 or newer, x64.

**To run the install script:** a POSIX shell plus `curl` (or `wget`), `tar`
with gzip support, and a SHA-256 tool (`sha256sum`, `shasum` or `openssl`).
The script downloads the `.tar.gz` archive, so `xz` is not needed.

**To build or develop:** Docker Engine with `buildx` and `git` (Node, npm and
Bun only run inside containers). GNU `make` is optional. Local Node 24 + npm
is optional for direct TypeScript development. See [Development](#development).

### Install script (Linux and macOS)

```sh
curl -fsSL https://raw.githubusercontent.com/Rubenlagolopez/harness-bridge/main/scripts/install.sh | sh
```

The script resolves your platform, downloads the matching
`harness-bridge-<platform>.tar.gz` archive and `SHA256SUMS` from the latest
[GitHub Release](https://github.com/Rubenlagolopez/harness-bridge/releases),
verifies the SHA-256 checksum, extracts `harness-bridge`, and installs it into
`~/.local/bin` (override with `--dir` or `HB_INSTALL_DIR`). If that directory
is not on your `PATH`, it prints the `export PATH=...` line to add.

Installer options:

| Option | Meaning |
|---|---|
| `--version <vX.Y.Z>` | Install a specific release tag (default: latest release) |
| `--dir <dir>` | Install directory (default: `$HB_INSTALL_DIR` or `$HOME/.local/bin`) |
| `--dry-run` | Print the resolved platform, asset, URL and install path; downloads nothing |
| `-h`, `--help` | Show usage |

Useful environment overrides: `HB_INSTALL_DIR` (default install directory),
`HB_REPO` (default `Rubenlagolopez/harness-bridge`), `HB_API_URL` and
`HB_DOWNLOAD_BASE` (for mirrors or testing).

Example dry run (no network access needed):

```text
$ sh scripts/install.sh --dry-run
harness-bridge installer (dry run)
  platform:    linux-x64
  version:     latest (tag resolved from https://api.github.com/repos/Rubenlagolopez/harness-bridge/releases/latest at install time)
  asset:       harness-bridge-linux-x64.tar.gz
  url:         https://github.com/Rubenlagolopez/harness-bridge/releases/download/<tag>/harness-bridge-linux-x64.tar.gz
  checksums:   https://github.com/Rubenlagolopez/harness-bridge/releases/download/<tag>/SHA256SUMS
  install dir: /home/you/.local/bin
  binary:      /home/you/.local/bin/harness-bridge
Dry run: no files were downloaded or installed.
```

### Manual download (release archives)

Each [GitHub Release](https://github.com/Rubenlagolopez/harness-bridge/releases)
publishes compressed archives, `SHA256SUMS` and `scripts/install.sh`. Every
archive contains a single executable (`harness-bridge`, or `harness-bridge.exe`
on Windows) at the archive root:

| Platform / CPU | Release archives |
|---|---|
| Linux x86-64 (glibc 2.28+) | `harness-bridge-linux-x64.tar.gz`, `harness-bridge-linux-x64.tar.xz` |
| Linux x86-64 without AVX2 | `harness-bridge-linux-x64-baseline.tar.gz`, `harness-bridge-linux-x64-baseline.tar.xz` |
| Linux arm64 / aarch64 | `harness-bridge-linux-arm64.tar.gz`, `harness-bridge-linux-arm64.tar.xz` |
| macOS Apple Silicon | `harness-bridge-darwin-arm64.tar.gz`, `harness-bridge-darwin-arm64.tar.xz` |
| macOS Intel | `harness-bridge-darwin-x64.tar.gz`, `harness-bridge-darwin-x64.tar.xz` |
| Windows x64 | `harness-bridge-windows-x64.zip` (contains `harness-bridge.exe`) |

`.tar.gz` is the portable default (the installer uses it); `.tar.xz` is a
smaller optional download for Unix users who have `xz`. Raw executables are
not published as release assets.

Verify the checksum before running the binary. For example, on Linux with
`sha256sum`:

```sh
curl -LO https://github.com/Rubenlagolopez/harness-bridge/releases/latest/download/SHA256SUMS
curl -LO https://github.com/Rubenlagolopez/harness-bridge/releases/latest/download/harness-bridge-linux-x64.tar.gz
grep ' harness-bridge-linux-x64.tar.gz$' SHA256SUMS | sha256sum -c -
tar -xzf harness-bridge-linux-x64.tar.gz
./harness-bridge --version
```

On macOS use `shasum -a 256 -c -` instead of `sha256sum -c -`. For `.tar.xz`,
extract with `tar -xJf harness-bridge-linux-x64.tar.xz`. Move `harness-bridge`
somewhere on your `PATH` (for example `~/.local/bin`).

### Windows

The POSIX install script does not support Windows; install manually:

1. Download `harness-bridge-windows-x64.zip` and `SHA256SUMS` from the
   [latest release](https://github.com/Rubenlagolopez/harness-bridge/releases/latest).
2. Verify the `.zip` hash matches its line in `SHA256SUMS` (for example
   `certutil -hashfile harness-bridge-windows-x64.zip SHA256`).
3. Extract the archive and run `harness-bridge.exe` (add its folder to your
   `PATH` to call `harness-bridge` from any terminal).

The Windows executable is currently unsigned: see [Unsigned binaries](#unsigned-binaries).

### Unsigned binaries

Release binaries are **not code-signed or notarized yet**:

- **macOS Gatekeeper:** if macOS quarantines the download, clear the quarantine
  attribute: `xattr -d com.apple.quarantine ./harness-bridge`.
- **Windows SmartScreen:** when running `harness-bridge.exe`, choose
  **More info → Run anyway**.

### Verify build provenance

From v0.2.1 on, every release archive, `SHA256SUMS` and `install.sh` carries a
signed [GitHub build provenance attestation](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations)
(Sigstore, SLSA provenance). It proves the file was built from this repository
by the release workflow and has not been modified since. Verify a download with
the GitHub CLI (version 2.49 or newer):

```sh
gh attestation verify harness-bridge-linux-x64.tar.gz --repo Rubenlagolopez/harness-bridge
```

This is independent of OS code signing: it does not remove the Gatekeeper or
SmartScreen warnings above, but it lets you check the binary's origin before
you bypass them.

### From source

You do not need Node.js or Bun on your host to build the release binaries:
**Docker Engine with `buildx`** (and `git`) is the only requirement.

```sh
git clone https://github.com/Rubenlagolopez/harness-bridge.git
cd harness-bridge
sh scripts/docker.sh bins     # cross-compile 6 binaries + archives into dist/bin/
```

The Linux binary is `dist/bin/harness-bridge-linux-x64` (see
[docs/BUILDING.md](docs/BUILDING.md) for all targets, archive contents,
checksum verification and the release pipeline).

If you have **Node 24 + npm** locally, you can also run the TypeScript CLI
directly without Docker:

```sh
npm ci
npx tsx src/cli.ts --version
```

## Concepts

### Harness, artifacts and the canonical IR

A **harness** is an AI coding tool with its own on-disk configuration format
(Claude Code, Cursor, GitHub Copilot, OpenCode, Codex, Gemini CLI,
Windsurf/Devin Desktop, Cline, Kiro, Roo Code, Zed, Aider, Grok — Cursor's
terminal UI — and the generic `AGENTS.md` + Agent Skills layout).

`harness-bridge` never converts directly from one harness's writer to
another's. Every conversion is:

```text
source harness files  ──read──▶  canonical IR (Bundle)  ──plan──▶  target files + loss report
```

The IR (`src/ir/types.ts`) has one list per artifact kind plus `diagnostics`.
Adapters also preserve unmapped source fields in `extra[<source harness>]`,
which is restored on same-harness round-trips (for example `claude-code ->
claude-code` keeps fields that no shared IR field models). Format details are
documented per harness in [`docs/research-final/`](docs/research-final) and
summarized in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### Artifact kinds

| Kind | What it is | Typical files |
|---|---|---|
| `instructions` | Always-loaded guidance for the project or user | `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `CONVENTIONS.md` |
| `rules` | Scoped guidance activated by file globs, description or always-on | `.claude/rules/*.md`, `.cursor/rules/*.mdc`, `.github/instructions/*.instructions.md`, `.kiro/steering/*.md`, `.grok/rules/*.md`, `.roo/rules/**` |
| `skills` | Reusable procedures with a description and supporting files/scripts | `.claude/skills/<name>/SKILL.md`, `.agents/skills`, `.opencode/skills`, `.cursor/skills`, `.github/skills`, `.gemini/skills`, `.kiro/skills` |
| `commands` | User-invoked prompts with argument/shell/file placeholders | `.claude/commands/**/*.md`, `.opencode/commands`, `.gemini/commands/*.toml`, `.github/prompts`, `.kiro/prompts`, `.cline/workflows` |
| `agents` | Subagent definitions: system prompt, tools, model, mode | `.claude/agents/**/*.md`, `.opencode/agents`, `.codex/agents/*.toml`, `.gemini/agents`, `.github/agents`, `.cursor/agents`, `.roomodes` |
| `mcp` | Model Context Protocol servers (stdio/HTTP/SSE) | `.mcp.json`, `opencode.json`, `.codex/config.toml`, `.gemini/settings.json`, `.cursor/mcp.json`, `.grok/config.toml`, `.kiro/settings/mcp.json` |
| `hooks` | Event-driven handlers (command/HTTP/prompt) | `.claude/settings.json` `hooks`, `.codex/hooks.json`, `.gemini/settings.json`, `.github/hooks/*.json`, `.cursor/hooks.json`, `.grok/hooks`, `.devin/hooks.v1.json` |
| `permissions` | Allow/ask/deny rules for tools and resources | `.claude/settings.json` `permissions`, `opencode.json` `permission`/`permissions`, `.cursor/permissions.json`, `.gemini/policies/*.toml`, `.devin/config.json` |

### The loss report

Every conversion prints a loss report grouped by artifact kind. Nothing is
dropped silently: every artifact that is missing from the target, and every
field that cannot be represented, is named in a diagnostic. Diagnostic
**levels** are `info`, `warn` and `error`; **codes** are:

| Code | Meaning |
|---|---|
| `dropped` | The whole item has no equivalent in the target and was not written; whole-item drops never set `field`. |
| `lossy` | The item was written, but a field or part of its meaning was lost or replaced with a readable fallback (for example a dropped `license`/`timeoutMs` field, an unsupported placeholder or ordering constraint); field-level losses carry `field`. |
| `approximated` | The target has a related mechanism but not an exact equivalent (for example a rule appended to an instruction file as a section, or a command converted to a manual-only skill); a field mapped only approximately also carries `field`. |
| `unverified` | The field/format could not be verified against the target (for example glob/URL instruction entries that are preserved as config entries without fetching them). |
| `model` | A model name was passed through verbatim (verify it exists in the target) or had no equivalent and was dropped. |
| `parse-error` | A source file was malformed and skipped or partially read; the rest of the conversion continues. |
| `unsupported-kind` | Reserved in the IR schema for an artifact kind with no adapter behaviour; current adapters fall back or emit `dropped`/`approximated` diagnostics instead. |

Item-specific diagnostics carry an `item` field (the canonical item name) so
tooling — and the test matrix — can match them exactly. Field-level losses on
a written item also carry `field` (for example `allowedTools`, `license`,
`timeoutMs`, `frontmatter.argument-hint` or config key groups such as
`settings.$schema`), rendered in the CLI as `[item · field]`; whole-item
`dropped` diagnostics have no `field`. Use `--report <file>` for a Markdown
report (file plan + diagnostics), or `--json` for structured output (both
include `field` when present).

### Scope: project vs user

- `--scope project` (default) reads project files under `--src` (default `.`)
  and writes target files relative to `--out` (default `.`).
- `--scope user` reads user-level files from `$HOME` (override with `--src`)
  and mirrors the user layout **under `--out`** — for example
  `.config/opencode/AGENTS.md` — so a user-scope conversion never modifies
  your real home directory unless you pass `--out` pointing there.
- `--from auto` detects the source harness with `detect` and fails with exit
  code `1` if zero or multiple harnesses are detected.

### Merging, conflicts and `--force`

- **Merge targets** — shared config files such as `opencode.json`, `.mcp.json`,
  `.claude/settings.json`, `.codex/config.toml`, `.gemini/settings.json`,
  `.cursor/mcp.json`, `.cursor/hooks.json`, `.cursor/permissions.json`,
  `.grok/config.toml`, `.devin/*.json`, `.kiro/settings/mcp.json`,
  `.roo/mcp.json`, `.aider.conf.yml` and `.roomodes` — are **deep-merged
  key-by-key** into any existing file. Unrelated keys survive. Arrays and
  primitives replace existing values, except `.aider.conf.yml` `read:` (which
  is additive and deduplicated) and `.roomodes` `customModes` (matched by
  `slug`). JSON/JSONC and YAML files are edited in place: comments, key order,
  indentation, line endings and YAML anchors are kept, and only the changed
  entries are rewritten. TOML comments cannot be kept: a changed TOML file is
  re-serialized and a `NOTE` line says so. If nothing changes, the file stays
  byte-identical. A `NOTE` also names every list that lost entries of yours and
  every OpenCode permission that got weaker. An MCP server whose command or URL
  differs is replaced as a whole, so that your credentials do not go to it. A
  merge that would remove the only copy of a secret is a `CONFLICT` without
  `--force`, see [Secrets](#secrets).
- A missing optional folder is fine. If a folder cannot be listed, `convert`
  and `check` stop and identify it before any files are written.
- **Existing restrictions** such as `deny`, `ask` and `disableYoloMode` are
  protected. If a change would remove one or switch it off, or a new rule would
  override all of it, the whole target is a `CONFLICT` without `--force`. Look at
  the loss report and `check --diff` first. A wider rule that is at least as
  strict, such as `git *` for `git push *`, keeps it. A new rule that allows only
  a part, such as `npm test` where you ask for the rest, is an exception and is
  merged. For OpenCode a `NOTE` names it.
- If `--out` is a subdirectory of `--src`, `convert` and `check` skip that
  directory when reading the source, including when a link points to it.
- **Converting in place** (`--out .`, the default) can change files that the
  source harness reads as well, such as `AGENTS.md`, and add new ones, such as a
  `CLAUDE.md` next to Copilot instructions; a warning says so.
- **Existing non-merge targets** are reported as `CONFLICT` and the whole
  write for that target is aborted (exit code `1`) unless you pass `--force`.
- **Malformed existing merge targets** are treated as conflicts unless
  `--force` overwrites them.
- **`--force`** overwrites existing non-merge files. Repeated conversions with
  `--force` are byte-identical (idempotent).
- **`--dry-run`** exits like the real run: with `1` when a file would be refused.
  Pass the same `--force` to both.
- When converting to **multiple targets in one command**, targets can plan the
  same path (for example Codex and Copilot both write nested
  `packages/api/AGENTS.md`). The later target reports a conflict unless you
  pass `--force`; see the multi-target recipe below.

### Permission rules

The same rule can mean more in another tool: `git push` is one command in
Claude Code and a prefix in Codex, Gemini CLI, Cursor and Devin, where it also
covers `git push --force`. So between harnesses:

- An `allow` rule is never written if it would allow more than in the source, or
  if the `ask` or `deny` rule that limited it is lost in the target. It is left
  out, and a warning says why.
- `ask` and `deny` rules may come out wider, which is reported. When they come
  out narrower or are lost, the warning says that this weakens protection.
- Rules are translated to what the target matches: prefixes, globs or, in Zed,
  regular expressions. In Zed `domain:example.com` becomes a pattern for that host
  and its subdomains only, but Zed does not document what `fetch` patterns are
  compared with, so test those rules. In OpenCode V2 an `allow` covers the host
  without its subdomains, and `ask` and `deny` cover every address with that text;
  OpenCode V1 has no patterns for web addresses, so there the rule is dropped.
- A Zed `allow` pattern for commands is only converted when a glob says the same.
  `^npm run .*$` is left out: `*` would also match a line break and a second
  command after it. `(?s)^npm run( .*)?$` becomes `npm run *`.
- Tools approved in a skill for some commands only (`Bash(git log *)`) are left
  out for Devin, which can only approve all commands.

Within one harness, rules are written back as they were, for OpenCode also in the
same order.

Fixed paths such as `CLAUDE.md` may link to regular files inside `--src`.
Links outside it or to sensitive names, special files and files over 16 MiB
are skipped and reported. Recursive discovery skips links it encounters.

### Out-dir confinement

Writes are confined to `--out`:

- Every planned path is relative; segments containing `..`, absolute paths,
  Windows drive prefixes and NUL bytes are rejected.
- Existing symlink targets are refused, and ancestor symlinks that resolve
  outside `--out` are detected via `realpath` before writing.
- Global-only configuration (for example Cline MCP settings or Zed
  `context_servers`) is written as a snippet under
  `--out/harness-bridge-out/<target>/...`, never to files outside `--out`.
- Existing files outside `--out` are never touched by `merge`.

### Secrets

MCP `env`, `environment`, `headers` and `http_headers` values, plus values
under keys named like `api-key`, `token`, `secret`, `password`,
`authorization` or `credential`, are masked as `***` in `inspect`, `--dry-run`,
`--json` and `--report` output, and diagnostic messages never include them. See
[Safety & secrets](#safety--secrets).

`--secrets` decides what the target config files get:

| Mode | Literal secrets |
|---|---|
| `copy` (default) | Copied verbatim |
| `env` | Replaced by the reference the target documents: `${VAR}`, `${env:VAR}`, `{env:VAR}`, or Codex fields such as `bearer_token_env_var`. The names to set are printed as `.env` lines without values (`variables` in `--json`) |
| `strip` | Left out, with a diagnostic |

- `env` and `strip` keep references and prefixes such as `Bearer `. They remove
  literal secrets from defaults in `${KEY:-abc}`, `${env:KEY:-abc}` and
  `{env:KEY:-abc}`, even for ordinary settings such as `TZ`.
- Where a target documents no variable syntax, `env` leaves the value out and
  says so: all of Cline, Roo Code and Zed, Grok headers, and most MCP servers
  defined inside an agent file.
- An MCP `env` value keeps its key as the variable name; other values get
  `MCP_<SERVER>_<FIELD>`. Two different values never share a name.
- Every literal `env` and header value counts as a secret, except booleans,
  short numbers and standard settings such as `PATH` or `Content-Type`.
- Secrets in commands, arguments, URLs, permission rules, scripts and text are
  reported but not rewritten, because no harness documents a safe reference in all
  of them. A value there is recognized by its form (`Bearer x`, `TOKEN=x`,
  `--token x`, `?token=x`, a password in an address, known token formats) and, except
  in an address, only with a digit in it.
- Merging never deletes an old literal from an existing target file. A `NOTE`
  names every key that still holds one.
- No merge removes the only copy of a secret without `--force`, in any mode: not in
  the files of the source (Copilot and Claude Code share `.mcp.json`), and not in a
  target where the value would become a reference or the server another one. When
  the source has a new value for the same field of the same server, that is an
  update, and a `NOTE` names it.

Use the same mode for `check` and `convert`, or set it in the config file.

### Windows and macOS

- Text files keep the line endings they have. A checkout with CRLF is no drift
  for `check`. `harness-bridge` never adds CRLF to a script.
- Names that Windows cannot have (`aux.md`, `a:b.md`, a trailing dot) are an
  error there and a `NOTE` elsewhere. Files whose names differ only in case get a
  `NOTE`; on a file system that treats them as one, nothing is written.
- Windows has no executable bit, so `check` does not compare it there. Hook
  commands and scripts are not translated from `sh` to PowerShell.
- `--scope user` uses your home directory: `USERPROFILE` on Windows, `HOME`
  elsewhere. Zed and Devin keep their user files in `%APPDATA%` on Windows,
  which is not supported; a warning says so.

## Supported harnesses

The matrix below is generated from `harness-bridge list --json` (run
`harness-bridge list` for the same table in the terminal). `full` = all IR
fields of the kind are read/written; `partial` = supported with documented
lossy fields/transports; `none` = not native (documented fallback or dropped
with diagnostics).

<!-- generated:support (npm run docs:notes) -->

| Harness id | Display name | Status | instructions | rules | skills | commands | agents | mcp | hooks | permissions |
|---|---|---|---|---|---|---|---|---|---|---|
| `claude-code` | Claude Code | active | full | full | full | full | partial | partial | partial | full |
| `opencode` | OpenCode | active | full | none | partial | full | partial | partial | none | partial |
| `codex` | Codex | active | full | none | partial | partial | partial | partial | partial | partial |
| `gemini-cli` | Gemini CLI | active | full | none | partial | partial | partial | partial | partial | partial |
| `copilot` | GitHub Copilot | active | full | partial | partial | partial | partial | partial | partial | none |
| `cursor` | Cursor | active | full | full | partial | none | partial | partial | partial | partial |
| `grok` | Grok (Cursor Terminal UI) | active | full | partial | partial | none | partial | partial | partial | partial |
| `windsurf` | Windsurf / Devin Desktop | active | full | full | partial | partial | partial | partial | partial | full |
| `cline` | Cline | active | full | full | partial | partial | none | partial | partial | none |
| `kiro` | Kiro | active | full | full | partial | partial | partial | partial | partial | none |
| `roo-code` | Roo Code (archived) | archived | full | partial | partial | partial | partial | partial | none | none |
| `zed` | Zed | active | partial | none | partial | none | partial | partial | none | partial |
| `aider` | Aider | active | full | none | none | none | none | none | none | none |
| `agents-md` | AGENTS.md + Agent Skills (generic) | active | full | none | partial | none | none | none | none | none |

<!-- /generated:support -->

All 14 adapters are implemented, each with a fixture under
`test/fixtures/<slug>/`; the round-trip, matrix and golden tests cover every
source×target pair automatically.

### Harness notes

What a conversion from Claude Code loses in each target. This table comes from
running the adapters (`harness-bridge explain`), so it shows what they do, not
what they are meant to do. For another source, or for the reasons, run
`harness-bridge explain --from <id> --to <id>`.

<!-- generated:losses (npm run docs:notes) -->

| To | Lost | Approximated | The others arrive without |
|---|---|---|---|
| `opencode` | hooks | rules, agents, permissions | **skills**: `arguments`, `paths`, `disableModelInvocation`, `allowedTools` and placeholders; **commands**: `arguments`, `argumentHint`, `allowedTools` and file contents; **mcp**: `headersHelper`, `oauth.authServerMetadataUrl` and SSE servers |
| `codex` | – | rules, commands, permissions | **skills**: `arguments`, `paths`, `allowedTools`, `license`, `compatibility`, `metadata` and placeholders; **agents**: `tools` and `disallowedTools`; **mcp**: `oauth.authServerMetadataUrl` and SSE servers; **hooks**: prompt hooks, HTTP hooks, `notification` and `fileSave` |
| `gemini-cli` | – | rules, permissions | **skills**: `arguments`, `paths`, `allowedTools`, `license`, `compatibility`, `metadata`, `disableModelInvocation` and placeholders; **commands**: `arguments`, named arguments, positional arguments, `argumentHint`, `model`, `agent` and `allowedTools`; **agents**: `disallowedTools`; **mcp**: `oauth.callbackPort`, `oauth.authServerMetadataUrl` and `headersHelper`; **hooks**: prompt hooks, HTTP hooks, `subagentStart`, `subagentStop` and `fileSave` |
| `copilot` | permissions | rules, commands | **skills**: `arguments`, `paths`, `compatibility`, `metadata` and placeholders; **agents**: `disallowedTools`; **mcp**: `oauth.callbackPort`, `oauth.authServerMetadataUrl`, `oauth.scopes`, `headersHelper`, `timeoutMs` and SSE servers; **hooks**: `fileSave` |
| `cursor` | – | commands, permissions | **skills**: `arguments`, `allowedTools`, `license`, `compatibility` and placeholders; **agents**: `tools` and `disallowedTools`; **mcp**: `oauth.callbackPort`, `oauth.authServerMetadataUrl`, `headersHelper` and `timeoutMs`; **hooks**: HTTP hooks and `notification` |
| `grok` | – | rules, commands, permissions | **skills**: `arguments` and placeholders; **agents**: `tools` and `disallowedTools`; **mcp**: `headersHelper` and `oauth`; **hooks**: prompt hooks and `fileSave` |
| `windsurf` | – | rules, commands, permissions | **skills**: `arguments`, `paths`, `license`, `compatibility`, `metadata` and placeholders; **agents**: `disallowedTools`; **mcp**: `oauth.callbackPort`, `oauth.authServerMetadataUrl`, `headersHelper` and `timeoutMs`; **hooks**: HTTP hooks, `subagentStart`, `subagentStop`, `notification` and `fileSave` |
| `cline` | agents, permissions | instructions, commands, mcp | **skills**: `arguments`, `paths`, `allowedTools`, `disableModelInvocation`, `license`, `compatibility`, `metadata` and placeholders; **hooks**: `timeoutMs`, prompt hooks, HTTP hooks, `matcher`, `subagentStart`, `subagentStop`, `notification` and `fileSave` |
| `kiro` | permissions | agents | **skills**: `arguments`, `paths`, `allowedTools`, `disableModelInvocation`, shell output and file contents; **commands**: `arguments`, `description`, `argumentHint`, `model`, `agent`, `allowedTools`, shell output and file contents; **mcp**: `oauth.callbackPort`, `oauth.authServerMetadataUrl` and `headersHelper`; **hooks**: HTTP hooks, `subagentStart` and `notification` |
| `roo-code` | hooks, permissions | instructions, rules | **skills**: `arguments`, `paths`, `allowedTools`, `disableModelInvocation`, `license`, `compatibility`, `metadata` and placeholders; **commands**: `arguments`, `model`, `agent`, `allowedTools` and placeholders; **agents**: `disallowedTools` and `model`; **mcp**: `headersHelper` and `oauth` |
| `zed` | hooks | instructions, rules, commands, permissions | **skills**: `arguments`, `paths`, `allowedTools`, `license`, `compatibility`, `metadata` and placeholders; **agents**: `model`; **mcp**: `headersHelper` and `oauth` |
| `aider` | agents, mcp, hooks, permissions | instructions, rules, skills, commands | – |
| `agents-md` | agents, mcp, hooks, permissions | rules, commands | **skills**: `arguments`, `paths`, `disableModelInvocation` and placeholders |

<!-- /generated:losses -->

*Lost*: nothing of that kind arrives. *Approximated*: it arrives in another
form, such as rules as sections of `AGENTS.md`, or only in part, such as
permission rules that the target cannot express. *Placeholders*, such as
`$ARGUMENTS`, become ordinary words there, which nothing fills in.

Where the files are, and what the table cannot say, with the format references
in `docs/research-final/`:

- **`claude-code`** ([research](docs/research-final/claude-code.md)) —
  instructions `CLAUDE.md`, `.claude/CLAUDE.md` and nested
  files (`@imports` kept as text unless `--expand-imports`; `CLAUDE.local.md` is
  private and left out for other harnesses); rules `.claude/rules/**/*.md` with `paths`;
  skills `.claude/skills/<name>/SKILL.md` plus supporting files (`paths`,
  `allowedTools`, `disableModelInvocation`, `license`, `compatibility`,
  `metadata`; unmapped fields in `extra`); commands `.claude/commands/**/*.md`
  with placeholders normalized; agents `.claude/agents/**/*.md`; MCP
  `.mcp.json` (stdio/HTTP/SSE; `ws` dropped); hooks `.claude/settings.json`
  command/HTTP/prompt handlers (`mcp_tool` and `agent` handlers dropped);
  permissions allow/ask/deny. User-scope MCP (`~/.claude.json`), plugins and
  dynamic workflows are not read.
- **`opencode`** ([research](docs/research-final/opencode.md)) — **V1 config
  format by default** (for stable `opencode-ai@1.19.6`); pass
  `--opencode-config v2` to emit V2 (`mcp.servers`, `permissions[]`, V2 agent
  frontmatter). Reading accepts both dialects. Instructions `AGENTS.md`
  root/nested plus per-directory `CLAUDE.md` fallback and config
  `instructions` entries (local files read; globs/URLs preserved as
  `unverified` with empty body); rules have no native format and become nested
  `AGENTS.md` files or sections (approximated); skills `.opencode/skills`;
  commands `.opencode/commands` with placeholders expanded
  (`@path` is replaced with readable text, lossy); agents `.opencode/agents`
  (V1 `permission` map or V2 `permissions` array); MCP in `opencode.json`
  (`mcp.<name>` in V1, `mcp.servers` in V2); hooks have no
  declarative format; permissions mapped to V1 `permission` object or V2
  ordered array with ordering diagnostics. An existing
  `opencode.jsonc` is merged into instead of creating an `opencode.json`; if
  both exist, `opencode.jsonc` is used.
- **`codex`** ([research](docs/research-final/codex.md)) — instructions
  `AGENTS.md` / `AGENTS.override.md` root/nested and configured fallbacks;
  rules fallback into `AGENTS.md` sections; skills `.agents/skills` with
  supporting files and optional `agents/openai.yaml`; deprecated
  `.codex/prompts/*.md` are read as commands and written as skills; agents
  `.codex/agents/*.toml`; MCP `[mcp_servers.*]` in `.codex/config.toml`
  (deep-merged); hooks `.codex/hooks.json` and inline config `[hooks]`;
  experimental Starlark `.rules` `prefix_rule` permissions best effort.
- **`gemini-cli`** ([research](docs/research-final/gemini-cli.md)) —
  instructions `GEMINI.md` (nested/configured/user `~/.gemini/GEMINI.md`);
  rules fallback; skills `.gemini/skills`; commands `.gemini/commands/**/*.toml` with
  `{{args}}`/`!{cmd}`/`@{file}` placeholders; agents `.gemini/agents/*.md`;
  MCP `.gemini/settings.json` `mcpServers`; hooks `settings.json` command
  handlers; policies `.gemini/policies/*.toml` best effort plus
  `tools.allowed`.
- **`copilot`** ([research](docs/research-final/github-copilot.md)) —
  instructions `.github/copilot-instructions.md`, nested `AGENTS.md` and root
  `CLAUDE.md`/`GEMINI.md`; rules `.github/instructions/*.instructions.md`
  (`applyTo`); skills `.github/skills/<name>/SKILL.md`; commands are read from
  legacy `.github/prompts/*.prompt.md` and written by default as manual-only
  skills (`disable-model-invocation: true`), with `--legacy-prompts` writing
  the deprecated prompt files instead; agents `.github/agents/*.agent.md`;
  MCP portable `.mcp.json` (reads `.github/mcp.json` and `.vscode/mcp.json`);
  hooks `.github/hooks/*.json` (prompt hooks only on `sessionStart`); there is
  no portable file for permissions.
- **`cursor`** ([research](docs/research-final/cursor.md)) — instructions
  `AGENTS.md` root/nested (`CLAUDE.md` read as input; legacy `.cursorrules`
  read only); rules `.cursor/rules/**/*.mdc` (always/glob/model/manual
  activation modes); skills `.cursor/skills` (including `paths`); commands
  migrated to manual-only skills; agents `.cursor/agents/*.md`; MCP
  `.cursor/mcp.json`; hooks `.cursor/hooks.json`; permissions
  `.cursor/permissions.json`, which only has lists of what is allowed
  (`terminalAllowlist`, `mcpAllowlist`).
- **`grok`** ([research](docs/research-final/cursor.md), Terminal UI
  sections) — Cursor Terminal UI layout: instructions `AGENTS.md`; rules
  `.grok/rules/*.md`; skills `.grok/skills` (`paths` supported); commands to
  manual-only skills; agents `.grok/agents/*.md`; MCP `.grok/config.toml`
  `mcp_servers` (TOML deep merge); hooks `.grok/hooks/*.json`; permissions
  `permission` table in `.grok/config.toml`.
- **`windsurf`** ([research](docs/research-final/windsurf.md)) — Windsurf is
  Devin Desktop: reads legacy `.windsurf/` and current `.devin/` plus
  `AGENTS.md`/instruction files, and always writes the current `.devin/`
  layout (`.devin/rules/*.md`, `.devin/skills`, `.devin/agents`,
  `.devin/mcp_config.json`, `.devin/hooks.v1.json`, `.devin/config.json`
  permissions). Legacy `.windsurf/` paths are read-only; legacy Cascade
  workflows become manual-only skills.
- **`cline`** ([research](docs/research-final/cline.md)) — current `.cline/`
  layout plus legacy `.clinerules/` reads: instructions `AGENTS.md`, rules
  `.cline/rules/*.md` (`paths`), skills `.cline/skills`, workflows
  `.cline/workflows/*.md`, hooks executable files under `.cline/hooks/`
  (written mode `0755`). Agents have no documented schema; MCP is
  global-only and written as `harness-bridge-out/cline/cline_mcp_settings.snippet.json`
  under `--out`.
- **`kiro`** ([research](docs/research-final/kiro.md)) — instructions
  `AGENTS.md` root/nested; rules `.kiro/steering/*.md` (`inclusion`,
  `fileMatchPattern`); skills `.kiro/skills` (placeholder tokens are kept with
  a CLI-only substitution note); commands `.kiro/prompts/*.md`; agents
  `.kiro/agents/*.md` or `.json`; MCP `.kiro/settings/mcp.json`; hooks
  `.kiro/hooks/*.json`.
- **`roo-code`** ([research](docs/research-final/roo-code.md)) — archived
  2026-05-15; every plan emits a warning diagnostic. Instructions `AGENTS.md`;
  rules `.roo/rules/**`; skills `.roo/skills`; commands
  `.roo/commands/**/*.md`; agents `.roomodes` YAML/JSON custom modes; MCP
  `.roo/mcp.json`.
- **`zed`** ([research](docs/research-final/zed.md)) — instructions are a
  first-match list (`.rules`, `AGENTS.md`, ...; partial); rules fallback;
  skills `.agents/skills`; commands to manual-only skills; agents
  `agent.profiles` in `.zed/settings.json` (tools/model/name only, no
  prompt/persona field); MCP `context_servers` written as a snippet under
  `harness-bridge-out/zed/`; permissions `agent.tool_permissions`.
- **`aider`** ([research](docs/research-final/aider.md)) — instructions
  `CONVENTIONS.md` plus `.aider.conf.yml` `read:`; other config keys are
  preserved in `extra` and merged back; rules, skills and commands are
  appended to `CONVENTIONS.md` as always-on sections.
- **`agents-md`** ([research](docs/research-final/standards.md)) — generic
  `AGENTS.md` root/nested instructions and `.agents/skills/<name>/SKILL.md`
  (standard fields); rules fallback into `AGENTS.md` sections; commands
  fallback to Agent Skills.

### Fallback summary

- **rules** → appended to the main instruction file as sections with the glob
  scope stated in prose, or a nested `AGENTS.md` for simple directory
  prefixes; `approximated`.
- **commands** → manual-only skills (`disable-model-invocation: true` where
  supported) with approximation/loss diagnostics.
- **agents** → a skill or dropped with a diagnostic per target.
- **hooks / permissions** → dropped with diagnostics; `harness-bridge` never
  fabricates plugin or hook code.
- **disabled MCP servers** → left out with a warning where a server entry has no
  switch for it (Claude Code, Copilot, Cursor, Gemini CLI, Grok), so that they
  never come out enabled. `check` considers `disabledMcpjsonServers` in both
  Claude settings files, Gemini's `mcp.excluded` and OpenCode V1 and V2 entries
  in JSON and JSONC. If the planned merge leaves a server enabled, a warning
  names it and `check` exits `1`. A pending change to a native disable switch
  counts as a file difference. Hooks left enabled are also reported.
- **global-only config** → `harness-bridge-out/<target>/<file>.snippet.json`
  under `--out` with a report note.

## CLI reference

```text
harness-bridge <command> [options]

Commands:
  list    [--json]
  detect  [dir] [--json]
  inspect --from <id|auto> [--src <dir>] [--scope project|user] [--json]
  convert --from <id|auto> --to <id[,id...]> [options]
  check   --from <id|auto> --to <id[,id...]> [--diff] [options]
  explain --from <id> --to <id[,id...]> [--kinds <kinds>] [--json]
  validate --for <id> [dir] [--json]
  init    [dir] [--from <id>] [--to <ids>] [--force]
```

### `list`

Lists all harness adapters and their support matrix. `list --json` emits
`[{ id, displayName, status, supports }]` with `supports` for each of the
eight artifact kinds.

### `detect [dir]`

Shows which harness configs exist in `dir` (default `.`). Prints `(none)` if
nothing is detected (exit code `0`). `detect --json` emits
`{ dir, detected: [{ id, displayName, status }] }`.

### `inspect --from <id|auto>`

Reads a harness configuration and dumps the canonical IR. Use `--src <dir>`
(default `.`; `$HOME` with `--scope user`), `--scope project|user`, and
`--json` for machine-readable output. MCP `env`/header values are masked in
both human and JSON output.

### `convert --from <id|auto> --to <id[,id...]>`

Converts from one harness to one or more target harnesses and prints/writes the
result and loss report.

| Flag | Meaning |
|---|---|
| `--from <id>` | Source harness id, or `auto` to detect it (required unless set in the [config file](#configuration-file)) |
| `--to <ids>` | Target harness id or comma-separated list (required unless set in the config file) |
| `--via <ids>` | Pass through other harnesses first: `--via cursor` runs `--from` → Cursor → `--to`. Repeatable or comma-separated. Losses add up, and the report names the step of each one; see [docs/CHAINING.md](docs/CHAINING.md) |
| `--src <dir>` | Source directory (default `.`; `$HOME` when `--scope user`) |
| `--out <dir>` | Output directory (default `.`) |
| `--kinds <kinds>` | Comma-separated subset of `instructions`, `rules`, `skills`, `commands`, `agents`, `mcp`, `hooks`, `permissions` (default all) |
| `--scope <scope>` | `project` (default) or `user` |
| `--dry-run` | Print the masked file plan and diagnostics, with the file names that would really be used (an existing `opencode.jsonc`, for example); write nothing (a `--report` file is still written if requested). Exits `1` when the real run would refuse a file |
| `--force` | Allow overwrites and merges that could weaken restrictions or remove secrets |
| `--no-validate` | Write the files without checking them against the documented format of the target; the output, `--json` and `--report` say so. Not a config file key, so that a repository cannot switch the check off for you |
| `--opencode-config <v>` | OpenCode config dialect: `v1` (default) or `v2`; invalid values exit `2` |
| `--legacy-prompts` | Copilot only: write commands as legacy `.github/prompts/*.prompt.md` instead of manual-only skills (`--no-legacy-prompts` undoes the config setting) |
| `--secrets <mode>` | What target files get for literal MCP secrets: `copy` (default), `env` or `strip`; see [Secrets](#secrets) |
| `--copy-hook-scripts` | Copy the scripts that hook commands run into the hook folder of the target; see [Hook scripts](#hook-scripts) (`--no-copy-hook-scripts` undoes the config setting) |
| `--config <file>` / `--no-config` | Use another config file, or none |
| `--model-map <entries>` | Replace model names: `"sonnet=claude-sonnet-5-5,codex:opus=<model>"` (repeatable; `<harness id>:` limits an entry to one target; malformed or repeated entries exit `2`) |
| `--expand-imports` | Inline `@path` instruction imports for targets that have no imports (see below) |
| `--report <file>` | Write the Markdown report (file plan + diagnostics, no secret values). Use a separate file. A path shared with an input, the loaded config or planned output, or a name that is read as configuration, stops the run before any writes, even with `--force` |
| `--json` | Print machine-readable JSON with secrets masked |
| `-h`, `--help` | Show command help |

Global options: `-V, --version` prints the version, `-h, --help` prints help.

Before writing, `convert` checks every file it is about to leave, including the
result of merging into yours, against the documented format of the target (see
[`validate`](#validate---for-id-dir)). An error stops that target and nothing of
it is written. Problems that were already in your file only give a warning. If a
check is wrong for your version of the tool, `--no-validate` skips all of them.

#### Hook scripts

By default a script that a hook command refers to is only reported. With
`--copy-hook-scripts`, scripts that a command runs through a project-relative
path (`.claude/hooks/lint.sh`, `python3 "$CLAUDE_PROJECT_DIR"/scripts/x.py`) are
copied into the hook folder of the target, for example `.cursor/hooks/` or
`.github/hooks/scripts/`. Only that path in the command changes, and the
executable bit is kept.

- **Review every copied script.** Harnesses send hooks different input and
  expect different output and exit codes; the scripts are not adapted.
- Not copied, but reported: files outside the source directory (also through a
  symlink), files that may hold secrets, binary files, files over 1 MiB, files
  matching `ignore`, and scripts that use files next to them. The command then
  keeps its original path.
- Only paths the command clearly runs are copied, not its arguments or what is
  inside `bash -c '...'`. User-scope hooks are never copied.
- Scripts with the same name and content share one copy; different ones get a
  suffix. Existing files need `--force`, as always.

### `check --from <id|auto> --to <id[,id...]>`

Computes what `convert` would write and compares it with the files on disk.
It writes nothing (except a `--report` file you ask for), so it can guard a
repository that commits the files of several harnesses:

```sh
harness-bridge check --from claude-code --to opencode --diff
```

It takes the options of `convert` except `--dry-run`, `--force` and
`--no-validate`, plus
`--diff`. Exit code `0` means in sync, `1` drift or an error, `2` bad usage.
Each file gets a status:

| Status | Meaning |
|---|---|
| `ok` | `convert` would leave the file as it is. A shared config is `ok` when merging into it changes nothing, whatever else it contains |
| `MISSING` | The file does not exist |
| `CHANGED` | The content differs, or the executable bit is wrong (not checked on Windows) |
| `BLOCKED` | `convert` could not write it, for example because it is a symlink |

- `--diff` prints a unified diff from the file on disk to what `convert` would
  write. Secrets are masked on both sides; if only a secret differs, the diff
  names its key. A file that cannot be parsed and may hold secrets is only
  named, as are binary files and files over 2 MB. Long diffs are cut.
- With several targets, a path that more than one of them writes is compared
  with what the last one leaves, as after `convert --force`.
- Artifacts you deleted from the source are not detected: `check` does not know
  which existing files came from an earlier conversion.

### `explain --from <id> --to <id[,id...]>`

Shows what a conversion keeps, approximates and loses, and why, without needing
any files. Useful to choose a target:

```text
$ harness-bridge explain --from claude-code --to codex,cursor --kinds rules,mcp
       codex         cursor
rules  approximated  kept
mcp    partly kept   partly kept

claude-code -> codex
  rules         approximated
    ~ always, by-description, by-hand: Rule 'always' has no native rule format in codex; ...
  mcp           partly kept
    = http-server, stdio-server; with transport, url, headers, command, args, env
    ~ timeoutMs: MCP server 'http-server' timeoutMs mapped to Codex tool_timeout_sec (30s)
    - sse-server: Codex supports only stdio and Streamable HTTP MCP transports; ...
...
```

The answer comes from the adapters: a made-up project that uses every shared
field goes through a real conversion in memory and in a temporary directory.
Settings that only one harness has are not covered; `convert --dry-run` reports
those for your own files. OpenCode is explained in its default V1 format.

### `validate --for <id> [dir]`

Checks the files of a harness in `dir` (default `.`) against its documented
format: JSON, TOML, YAML and frontmatter syntax, required keys, types and known
values. It works offline and never prints a value from a file.

| Level | Meaning | Exit code |
|---|---|---|
| `ERROR` | The tool is documented to refuse or ignore the file or entry, a required key is missing, or a documented key of a config file has the wrong type (in frontmatter that is a `WARN`, because its parsers are lenient) | `1` |
| `WARN` | A key or value the documentation does not list. Tools change faster than this program, so this is never an error | `0` |
| `INFO` | Deprecated or without effect, or an unknown key where our notes are known to be incomplete | `0` |

Every line ends with the place in [docs/research-final](docs/research-final)
that says so. Files without a schema are not checked: instructions, Codex
`.rules`, hook scripts, Cline workflows and Kiro prompts.

### Configuration file

`convert` and `check` read their defaults from `.harness-bridge.json` or
`.harness-bridge.jsonc` in the current directory (having both is an error).
Comments and trailing commas are allowed in both. The commands print the file
they use (to stderr with `--json`), and command line flags override it.

```jsonc
{
  "from": "claude-code",                     // or "auto"
  "to": ["opencode", "copilot"],
  "kinds": ["skills", "commands", "mcp"],    // default: all
  "scope": "project",
  "src": ".",
  "out": ".",
  "options": {
    "copilot": { "legacyPrompts": false },
    "opencode": { "configVersion": 1 }       // 1 or 2
  },
  "modelMap": { "sonnet": "claude-sonnet-5-5" },
  "expandImports": false,
  "secrets": "copy",                         // or "env", "strip"
  "copyHookScripts": false,
  "ignore": [".claude/rules/private/**", "mcp:internal-*"],
  "rename": { "skills": { "deploy": "ship" } }
}
```

- `src` and `out` are relative to the config file and must stay inside its
  directory, also through symlinks. Without them the defaults of the flags
  apply.
- `ignore` leaves source artifacts out and reports each one as `info`. An entry
  is a path glob (`*`, `**`, `?`; a directory covers its content) or
  `<kind>:<name glob>`; hooks are named by their event as in the report
  (`hooks:preToolUse`). It selects artifacts,
  not parts of a file: use `kinds` to leave permissions out.
- `rename` maps old to new names for `rules`, `skills`, `commands`, `agents`
  and `mcp`. Permission rules and tool lists that name a renamed MCP server,
  and commands that name a renamed agent, are updated; text inside prompts is
  not. Two items with the same resulting name are an error.
- Entries of `ignore` and `rename` that match nothing print a `WARNING`.
- Unknown keys, wrong types and unsafe paths are usage errors (exit `2`) that
  name the key. There is no key for `--force`.
- `modelMap` and `expandImports` do the same as `--model-map` and
  `--expand-imports`. Entries given with `--model-map` win over the file, one by
  one, and `--no-expand-imports` switches the second one off.
- `"scope": "user"` also needs `--scope user` on the command line, unless `src`
  is set: a repository's config cannot decide to read your home directory.
- The file is data only. There is no `.ts`/`.js` config on purpose: running
  code from a repository just to convert its files would be a security risk.

### `init [dir]`

Detects the harnesses in `dir` (default `.`) and writes a commented starter
`.harness-bridge.jsonc`, without asking questions. `--from` and `--to` replace
the guess. An existing config file is only overwritten with `--force`.

**Model names** are written as they are unless `--model-map` has an entry for
the exact source name. It applies to commands, agents and skills on targets
that have a model field, and each replacement is listed in the report. There is
no built-in alias table.

**Instruction imports** (`@docs/style.md` in `CLAUDE.md`, `GEMINI.md` or
Copilot instructions) stay as text by default, which loses nothing but leaves
most targets with a bare path. `--expand-imports` puts the file's content there
instead; the copy no longer follows the original file, so each one is reported
as `approximated`. Claude Code and Gemini CLI targets keep their imports. Files
outside `--src`, files that may hold secrets (`.env`, keys, credentials), binary
files, cycles and missing files are never inlined: the text stays and the report
says why. Limits per instruction file: the source harness's import depth
(Claude Code 4, Gemini CLI 5), 100 files and 1 MiB.

### Exit codes

| Exit code | Meaning |
|---|---|
| `0` | Success, even when there are warnings (lossy/approximated/dropped diagnostics) |
| `1` | Runtime/IO error (for example a nonexistent `--src`, or `--from auto` with zero or multiple detected harnesses), an error-level diagnostic, write conflicts/errors (with `--dry-run` also those the real run would have), a file that would not be valid, drift found by `check`, or an error found by `validate` |
| `2` | Bad usage: unknown command, harness id, kind, scope or option, a missing required flag, a `--via` chain that converts a harness to itself, or an invalid config file |

Examples:

```sh
harness-bridge list
harness-bridge list --json
harness-bridge detect test/fixtures/claude-code
harness-bridge inspect --from claude-code --src test/fixtures/claude-code --json
harness-bridge convert --from auto --to opencode,agents-md --force \
  --src test/fixtures/claude-code --out /tmp/out --kinds instructions,skills
harness-bridge convert --from claude-code --to opencode --opencode-config v2 \
  --src test/fixtures/claude-code --out /tmp/out-v2 --dry-run --report /tmp/report.md
```

## Recipes

All commands below were run against the bundled fixtures in `test/fixtures/`
from the repository root. Outputs are trimmed (marked with `...`); file sizes
and diagnostic counts are from harness-bridge 0.2.0. `harness-bridge` in the
examples is the installed CLI; if you are running from TypeScript instead,
substitute `npx tsx src/cli.ts`.

### Claude Code → Cursor

```sh
harness-bridge convert --from claude-code --to cursor \
  --src test/fixtures/claude-code --out ./out-cursor
```

```text
Converting claude-code -> cursor (src: test/fixtures/claude-code, out: ./out-cursor, scope: project, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions)

Target cursor:
  write AGENTS.md (365 bytes)
  write packages/api/AGENTS.md (115 bytes)
  write .cursor/rules/api.mdc (225 bytes)
  write .cursor/rules/nested-security.mdc (149 bytes)
  write .cursor/rules/style.mdc (125 bytes)
  write .cursor/rules/testing.mdc (154 bytes)
  write .cursor/skills/changelog/SKILL.md (428 bytes)
  write .cursor/skills/deploy/SKILL.md (533 bytes)
  write .cursor/skills/deploy/references/runbook.md (81 bytes)
  write .cursor/skills/deploy/scripts/deploy.sh (58 bytes)
  write .cursor/skills/frontend-component/SKILL.md (188 bytes)
  write .cursor/skills/review/SKILL.md (261 bytes)
  write .cursor/agents/code-reviewer.md (239 bytes)
  write .cursor/agents/security-auditor.md (225 bytes)
  write .cursor/mcp.json [merge json] (696 bytes)
  write .cursor/hooks.json [merge json] (476 bytes)
  write .cursor/permissions.json [merge json] (91 bytes)
  wrote AGENTS.md (created)
  ...
Loss report (cursor):
Loss report: 55 diagnostic(s) — errors: 0, warnings: 54, info: 1
  instructions: 1
    - warn/lossy [AGENTS.md]: Multiple instructions (claude-md, claude-local-md, claude-claude-md) merged into AGENTS.md; Cursor has one AGENTS.md per directory
  rules: 1
    - warn/lossy [nested-security · frontmatter.description]: Field 'frontmatter.description' from claude-code is not representable in cursor; not carried over
  skills: 12
    - warn/lossy [changelog · body]: Cursor has no documented placeholder substitution syntax; {{SHELL:git diff HEAD}} replaced with readable text
    - warn/lossy [deploy · frontmatter.argument-hint]: Field 'frontmatter.argument-hint' from claude-code is not representable in cursor; not carried over
    - warn/lossy [deploy · allowedTools]: Skill allowedTools (bash(git status), bash(npm run build), read) are not supported in Cursor Agents Window skills; not carried over
    ...
  commands: 11
    - warn/approximated [frontend-component]: Command 'frontend-component' converted to a Cursor skill at .cursor/skills/frontend-component/SKILL.md with disable-model-invocation: true (Cursor migrates commands to skills)
    ...
```

Cursor keeps instructions, rules, skills, agents, MCP, hooks and partial
permissions. Commands become manual-only skills; check the report for dropped
`ask`/`deny` permission rules, dropped HTTP hooks and hook-script warnings.

### Claude Code → OpenCode (V1 default, V2 opt-in)

The default is the V1 dialect used by the current stable `opencode-ai@1.19.6`:

```sh
harness-bridge convert --from claude-code --to opencode \
  --src test/fixtures/claude-code --out ./out-opencode-v1
```

```text
Converting claude-code -> opencode (src: test/fixtures/claude-code, out: ./out-opencode-v1, scope: project, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions)

Target opencode:
  write AGENTS.md (657 bytes)
  write packages/api/AGENTS.md (115 bytes)
  write src/api/AGENTS.md (231 bytes)
  write src/auth/AGENTS.md (165 bytes)
  write .opencode/skills/changelog/SKILL.md (428 bytes)
  write .opencode/skills/deploy/SKILL.md (591 bytes)
  write .opencode/skills/deploy/references/runbook.md (81 bytes)
  write .opencode/skills/deploy/scripts/deploy.sh (58 bytes)
  write .opencode/commands/frontend-component.md (122 bytes)
  write .opencode/commands/review.md (200 bytes)
  write .opencode/agents/code-reviewer.md (327 bytes)
  write .opencode/agents/security-auditor.md (254 bytes)
  write opencode.json [merge json] (982 bytes)
  ...
Loss report (opencode):
Loss report: 54 diagnostic(s) — errors: 0, warnings: 49, info: 5
  instructions: 1
    - warn/lossy [AGENTS.md]: Multiple instructions (claude-md, claude-local-md, claude-claude-md) merged into AGENTS.md; OpenCode has one AGENTS.md per directory
  rules: 5
    - warn/lossy [nested-security · frontmatter.description]: Field 'frontmatter.description' from claude-code is not representable in opencode; not carried over
    - warn/approximated [api]: Rule 'api' has no native rule format in opencode; converted to nested instructions at src/api/AGENTS.md (glob scope approximated by directory scoping)
    - warn/approximated [style]: Rule 'style' has no native rule format in opencode; appended to AGENTS.md as an always-loaded section (activation: always)
    ...
```

`opencode.json` from V1 (trimmed; secret values are never in the report, and
in a real target file `headers`/`environment` contain the real values):

```text
{
  "mcp": {
    "api-server": { "type": "remote", "url": "https://api.example.com/mcp", "timeout": 45000 },
    "local-tools": { "type": "local", "command": ["node", "scripts/mcp-server.js", "--port", "3000"] },
    "memory": { "type": "local", "command": ["npx", "-y", "@modelcontextprotocol/server-memory"] }
  },
  "permission": {
    "bash": { "npm run *": "allow", "git push *": "ask", "curl *": "deny" },
    "read": { "src/**": "allow", ".env": "deny", ".env.*": "deny", "secrets/*": "deny" },
    "api-server_*": "allow",
    "edit": { "secrets/*": "deny" }
  }
}
```

Pass `--opencode-config v2` to emit the V2 dialect (`mcp.servers` and an
ordered `permissions` array) for OpenCode V2-capable releases:

```sh
harness-bridge convert --from claude-code --to opencode --opencode-config v2 \
  --src test/fixtures/claude-code --out ./out-opencode-v2
```

```text
Converting claude-code -> opencode (src: test/fixtures/claude-code, out: ./out-opencode-v2, scope: project, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions)

Target opencode:
  ...
  write opencode.json [merge json] (1654 bytes)
Loss report (opencode):
Loss report: 55 diagnostic(s) — errors: 0, warnings: 50, info: 5
  instructions: 1
    - warn/lossy [AGENTS.md]: Multiple instructions (...)
  ...
```

```text
{
  "mcp": {
    "servers": {
      "api-server": { "type": "remote", "url": "https://api.example.com/mcp", "timeout": { "execution": 45000 } },
      ...
    }
  },
  "permissions": [
    { "action": "shell", "resource": "npm run *", "effect": "allow" },
    { "action": "read", "resource": "src/**", "effect": "allow" },
    { "action": "api-server_*", "resource": "*", "effect": "allow" },
    ...
    { "action": "shell", "resource": "git push *", "effect": "ask" },
    ...
    { "action": "shell", "resource": "curl *", "effect": "deny" }
  ]
}
```

The V1 report has 54 diagnostics versus 55 for V2 because the dialects report
different trade-offs: V1 additionally reports that `disableModelInvocation` has
no V1 equivalent for skill `deploy`, while V2 reports the two MCP `timeoutMs`
to `timeout.execution` mappings (and uses V2-specific agent/plugin wording).

### Claude Code → Codex + Copilot (multi-target)

```sh
harness-bridge convert --from claude-code --to codex,copilot --force \
  --src test/fixtures/claude-code --out ./out-multi
```

```text
Converting claude-code -> codex, copilot (src: test/fixtures/claude-code, out: ./out-multi, scope: project, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions)

Target codex:
  write AGENTS.md (657 bytes)
  write packages/api/AGENTS.md (115 bytes)
  write src/api/AGENTS.md (231 bytes)
  write src/auth/AGENTS.md (165 bytes)
  write .agents/skills/changelog/SKILL.md (428 bytes)
  ...
  write .codex/agents/code-reviewer.toml (268 bytes)
  write .codex/hooks.json [merge json] (467 bytes)
  write .codex/rules/harness-bridge.rules (209 bytes)
  write .codex/config.toml [merge toml] (476 bytes)
  ...
Loss report (codex):
Loss report: 61 diagnostic(s) — errors: 0, warnings: 61, info: 0
  ...
Target copilot:
  write .github/instructions/api.instructions.md (208 bytes)
  write .github/instructions/nested-security.instructions.md (132 bytes)
  write .github/instructions/testing.instructions.md (137 bytes)
  write .github/copilot-instructions.md (492 bytes)
  write packages/api/AGENTS.md (115 bytes)
  write .github/skills/changelog/SKILL.md (428 bytes)
  ...
  write .mcp.json [merge json] (742 bytes)
  write .github/hooks/hooks.json [merge json] (503 bytes)
  ...
Loss report (copilot):
Loss report: 53 diagnostic(s) — errors: 0, warnings: 53, info: 0
  ...
```

Both targets plan the nested `packages/api/AGENTS.md` path. Without `--force`,
the first target writes it and the second reports
`CONFLICT packages/api/AGENTS.md: target already exists; use --force to overwrite`;
the whole write for that target is aborted and the command exits `1`. Pass
`--force` when targets share paths, or use separate `--out` directories.

### Cursor → Claude Code

```sh
harness-bridge convert --from cursor --to claude-code \
  --src test/fixtures/cursor --out ./out-claude
```

```text
Converting cursor -> claude-code (src: test/fixtures/cursor, out: ./out-claude, scope: project, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions)

Target claude-code:
  write CLAUDE.md (242 bytes)
  write packages/web/CLAUDE.md (145 bytes)
  write .claude/rules/always.md (241 bytes)
  write .claude/rules/backend-api.md (156 bytes)
  write .claude/rules/migrations.md (212 bytes)
  write .claude/rules/react-components.md (324 bytes)
  write .claude/rules/rpc-conventions.md (248 bytes)
  write .claude/skills/react-patterns/SKILL.md (340 bytes)
  write .claude/skills/react-patterns/references/patterns.md (146 bytes)
  write .claude/skills/release-checklist/SKILL.md (284 bytes)
  write .claude/skills/release-checklist/scripts/verify.sh (70 bytes)
  write .claude/agents/security-auditor.md (567 bytes)
  write .claude/agents/test-writer.md (160 bytes)
  write .mcp.json [merge json] (654 bytes)
  write .claude/settings.json [merge json] (997 bytes)
  ...
Loss report (claude-code):
Loss report: 22 diagnostic(s) — errors: 0, warnings: 19, info: 3
  instructions: 0
  rules: 4
    - warn/lossy [backend-api · description]: Rule description 'Backend API route conventions' is not supported by Claude Code rules; not carried over
    - warn/lossy [migrations · activation]: Rule activation 'manual' approximated as an always-loaded Claude Code rule
    - warn/lossy [rpc-conventions · description]: Rule description 'RPC service conventions and patterns for the backend' is not supported by Claude Code rules; not carried over
    - warn/lossy [rpc-conventions · activation]: Rule activation 'model' approximated as an always-loaded Claude Code rule
  skills: 2
    - warn/lossy [react-patterns · frontmatter.icon]: Field 'frontmatter.icon' from cursor is not representable in claude-code; not carried over
    - warn/lossy [react-patterns · frontmatter.color]: Field 'frontmatter.color' from cursor is not representable in claude-code; not carried over
  ...
```

Cursor's four rule activation modes (always, globs, model, manual) map to
Claude Code rules; manual/model-only rules become always-loaded with a `lossy`
diagnostic, and unsupported descriptions are reported as `lossy` with
`field: 'description'`.

### Gemini CLI → OpenCode

```sh
harness-bridge convert --from gemini-cli --to opencode \
  --src test/fixtures/gemini-cli --out ./out-gemini-opencode
```

```text
Converting gemini-cli -> opencode (src: test/fixtures/gemini-cli, out: ./out-gemini-opencode, scope: project, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions)

Target opencode:
  write AGENTS.md (416 bytes)
  write packages/api/AGENTS.md (135 bytes)
  write .opencode/skills/code-reviewer/SKILL.md (642 bytes)
  write .opencode/skills/code-reviewer/scripts/review.js (154 bytes)
  write .opencode/skills/deploy/SKILL.md (286 bytes)
  write .opencode/skills/deploy/references/runbook.md (114 bytes)
  write .opencode/commands/git-commit.md (190 bytes)
  write .opencode/commands/grep-code.md (168 bytes)
  write .opencode/commands/review.md (249 bytes)
  write .opencode/agents/researcher.md (292 bytes)
  write .opencode/agents/security-auditor.md (494 bytes)
  write opencode.json [merge json] (659 bytes)
  wrote AGENTS.md (created)
  ...
Loss report (opencode):
Loss report: 42 diagnostic(s) — errors: 0, warnings: 37, info: 5
  instructions: 0
  rules: 0
  skills: 0
  commands: 2
    - warn/lossy [git-commit · file]: Field 'file' from gemini-cli is not representable in opencode; not carried over
    - warn/lossy [review · body]: OpenCode commands do not expand @path file references ({{FILE:docs/best-practices.md}} replaced with readable text)
  agents: 12
    - warn/lossy [researcher · kind]: Field 'kind' from gemini-cli is not representable in opencode; not carried over
    ...
```

Gemini CLI TOML commands and agents convert to OpenCode; `@file` placeholders
in commands become readable prose with a `lossy` diagnostic because OpenCode
does not expand stored `@path` templates.

### Inspect and secret masking

```sh
harness-bridge inspect --from claude-code --src test/fixtures/claude-code
```

```text
Harness: claude-code
Instructions: 4
  - claude-md
  - claude-local-md
  - claude-claude-md
  - packages-api-claude-md (dir: packages/api)
Rules: 4
  - api [src/api/**/*.ts, src/api/**/*.tsx]
  - nested-security [src/auth/**]
  - style [always]
  - testing [tests/**, e2e/**]
Skills: 2
  - changelog: Summarize uncommitted changes and flag risky edits. Use when asked what changed or for a review.
  - deploy: Deploy the service to a target environment. Use when the user asks to deploy or roll back a release. (2 supporting file(s))
Commands: 2
  - frontend-component: Scaffold a new component
  - review: Review the current diff for bugs
Agents: 2
  - code-reviewer: Reviews code for quality and best practices
  - security-auditor: Audits authentication and authorization code for vulnerabilities
MCP servers: 4
  - api-server [http] (env/headers values masked)
  - local-tools [stdio] (env/headers values masked)
  - memory [stdio] (env/headers values masked)
  - sse-server [sse] (env/headers values masked)
Hooks: 4
  - postToolUse (edit|write) [command]
  - preToolUse (bash) [command]
  - userPromptSubmit [prompt]
  - sessionStart (startup) [http]
Permissions: allow=3 ask=1 deny=5
Diagnostics: 0
```

With `--json`, values are masked the same way:

```sh
harness-bridge inspect --from claude-code --src test/fixtures/claude-code --json
```

```text
{
  ...
  "mcpServers": [
    ...
    {
      "name": "local-tools",
      ...
      "env": {
        "API_KEY": "***",
        "CACHE_DIR": "***"
      },
      ...
    }
  ],
  ...
}
```

### User-scope conversion

`--scope user` reads user files from `$HOME` (or `--src`) but writes only
under `--out`. This example uses a throwaway fake home so it never touches
your real one:

```sh
export DEMO_HOME=/tmp/hb-demo-home
mkdir -p "$DEMO_HOME/.claude"
printf 'Always run the test suite before committing.\n' > "$DEMO_HOME/.claude/CLAUDE.md"
HOME="$DEMO_HOME" harness-bridge convert --from claude-code --to opencode \
  --scope user --out /tmp/hb-user-out
```

```text
Converting claude-code -> opencode (src: /tmp/hb-demo-home, out: /tmp/hb-user-out, scope: user, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions)

Target opencode:
  write .config/opencode/AGENTS.md (45 bytes)
  wrote .config/opencode/AGENTS.md (created)

Loss report (opencode):
Loss report: 0 diagnostic(s) — errors: 0, warnings: 0, info: 0
  instructions: 0
  rules: 0
  skills: 0
  commands: 0
  agents: 0
  mcp: 0
  hooks: 0
  permissions: 0
```

The file was written to `/tmp/hb-user-out/.config/opencode/AGENTS.md`; your
real `~/.config/opencode/` is untouched.

## Safety & secrets

- **Out-dir confinement:** every write target is validated and confined to
  `--out`. Path traversal (`..`), absolute paths, drive prefixes and NUL bytes
  are rejected; symlink targets and symlink ancestors escaping `--out` are
  refused. Global-only settings become snippets under
  `harness-bridge-out/<target>/` inside `--out`.
- **No silent overwrites:** non-merge files exist → conflict and exit `1`
  unless `--force`. Shared configs are deep-merged key-by-key. A malformed
  existing merge target is a conflict unless `--force`.
- **Secret masking:** MCP `env`/`environment`/`headers`/`http_headers` values
  and secret-looking keys (`api-key`, `token`, `secret`, `password`,
  `authorization`, `credential`) are masked as `***` in `inspect`, `--dry-run`,
  `convert --json` and Markdown reports. Masking covers JSON/JSONC,
  TOML, YAML and Markdown YAML frontmatter previews; binary planned content is
  shown as a byte placeholder/base64 without inspection. `check --diff` masks
  the file on disk too, hides comments that may hold secrets, and prints
  nothing of a file it cannot parse safely. Parse errors never quote the file.
  Arguments and URL parameters with a secret name (`--token x`, `?api_key=x`)
  are masked too, and so are secrets in hook commands, permission rules, scripts
  and prose, when their form gives them away; a password without a digit in plain
  text is not recognized. By default real secret values are copied verbatim into target
  config files; [`--secrets env` or `strip`](#secrets) avoids that. Diagnostics
  never print them.
- **Safe standalone binaries:** release binaries are compiled with Bun's
  working-directory autoloaders disabled
  (`--no-compile-autoload-bunfig`, `--no-compile-autoload-dotenv`,
  `--no-compile-autoload-tsconfig`, `--no-compile-autoload-package-json`), so
  running `harness-bridge` inside an untrusted repository cannot execute a
  `bunfig.toml` preload script or inject `.env` variables. This is covered by
  smoke tests and binary-mode tests (audit O-01).
- **Offline and non-executing:** the CLI makes no network requests (globs/URLs
  in instruction configs are preserved, not fetched), does not execute hook
  scripts or converted artifacts, and has no telemetry.
- **Atomic writes and rollback:** writes are preflighted per target, then each
  file is written to a temporary sibling and renamed into place. If one fails,
  the files already written for that target are rolled back and a `ROLLBACK`
  line reports whether that worked. Targets completed earlier in the same
  command stay written; unrelated files are never modified.

## FAQ

**Why was my item dropped?**
The target harness has no equivalent for it, and the diagnostic explains why.
Check the item in the loss report, convert to a target that supports it, or
recreate it manually. `--dry-run` shows the plan before anything is written.
Nothing is dropped without a diagnostic.

**OpenCode V1 or V2?**
The current stable `opencode-ai@1.19.6` uses the V1 config format, so
`harness-bridge` emits **V1 by default** (`mcp.<name>`, `permission` object,
V1 agent frontmatter). Pass `--opencode-config v2` for V2-capable releases
(`mcp.servers`, ordered `permissions[]`, V2 agent frontmatter). Reading
accepts both dialects, and V2-only constructs that cannot be expressed in V1
are reported with `dropped`/`lossy` diagnostics instead of emitting invalid
config.

**What about chained conversions (`A → B → C`)?**
Prefer direct `A → C`: the intermediate harness `B` can only represent what
its format supports, so structured artifacts get flattened, placeholder
fallbacks become literal text, and approximations accumulate. If you need it,
`--via B` runs both steps in one command and labels every diagnostic with its
step. See [docs/CHAINING.md](docs/CHAINING.md) for the documented differences.

**Windsurf or Devin?**
Windsurf is now Devin Desktop. The `windsurf` adapter reads legacy
`.windsurf/` layouts and current `.devin/` layouts plus `AGENTS.md`, and
always writes the current `.devin/` layout. Legacy `.windsurf/` files are
read-only inputs; legacy Cascade workflows are written as manual-only skills.

**Cursor or Grok Build?**
Cursor's docs are now branded Grok Build. `harness-bridge` has two adapters:
`cursor` for the Cursor Agents Window/IDE layout (`.cursor/rules/*.mdc`,
`.cursor/skills`, `.cursor/agents`, `.cursor/mcp.json`, `.cursor/hooks.json`,
`.cursor/permissions.json`) and `grok` for the Cursor Terminal UI layout
(`.grok/rules/*.md`, `.grok/skills`, `.grok/agents`,
`.grok/config.toml`, `.grok/hooks`). Convert between them directly with
`--from cursor --to grok` or vice versa.

**Is Roo Code still supported?**
Roo Code was archived on 2026-05-15. The `roo-code` adapter remains available
as a source and target, but every plan emits a warning diagnostic noting the
archive; hooks and permissions have no format and are dropped.

**Why aren't hook scripts copied by default?**
Hook commands are kept as command strings, but a script they refer to (for
example `.claude/hooks/lint.sh`) usually needs changes: hook stdin/stdout
contracts and exit codes differ between harnesses. A cross-harness conversion
emits a `lossy` diagnostic for each referenced script. Pass
[`--copy-hook-scripts`](#hook-scripts) to copy them and adjust the paths, then
review them. Targets with no declarative hook
format (for example OpenCode) drop hooks with a diagnostic and never generate
plugin code.

**Does it rewrite my prompts with an LLM?**
No. `harness-bridge` is deterministic syntax/format conversion. It maps
placeholders, frontmatter, paths, tool names, events and config schemas; it
does not rewrite the content of your prompts.

**Why did `convert` exit with code 1?**
Exit `1` means a runtime/IO error, an error-level diagnostic, or a write
conflict (for example an existing non-merge file without `--force`, including
two targets in one command planning the same path), also when `--dry-run` finds
one. Warnings alone exit `0`.
Use `--dry-run` or `--report` to inspect the report. Bad usage exits `2`.

**Are my secrets sent anywhere?**
No. There are no network calls and no telemetry. Secret values are masked in
all terminal, JSON and report output, and copied verbatim only into the target
config files you asked to write under `--out`.

**Can I convert only some artifact kinds?**
Yes: `--kinds instructions,skills` (comma-separated subset of the eight
kinds). Unknown kind names exit `2`.

**Where do global-only settings go?**
For targets with global-only configuration (for example Cline MCP settings or
Zed `context_servers`), `harness-bridge` writes a snippet under
`harness-bridge-out/<target>/` inside `--out` and adds a diagnostic/note, so
it never touches files outside `--out`.

## Testing & quality

- **Unit, round-trip, matrix and golden tests.** The vitest suite covers
  frontmatter, placeholders, tool/event maps, the safe writer (confinement,
  `--force`, JSON/JSONC/TOML/YAML merge, symlink escape), every adapter's
  read/plan, registry invariants, adversarial paths and malformed input,
  idempotence, secret masking across all adapters and CLI outputs, CLI e2e,
  installer tests against a local fake release server, the full 14×14
  conversion matrix (exact-item diagnostic coverage plus field-level checks
  for skills, MCP and hooks), permission rules compared by what both tools
  decide, simulated Windows and macOS behaviour, and chained conversions. Golden manifests
  (`test/golden/snapshots/*.json`) pin the planned file hashes and diagnostics
  for all 196 default source×target pairs plus the OpenCode V2 and Copilot
  legacy-prompt variants (198 target manifests). Normal Node-mode run at
  v0.2.0: **33 test files, 811 passed, 2 skipped (813 tests)**; the 2 skipped
  tests are the binary-mode checks (stripped environment and bunfig/.env
  autoload) that run when `HB_CLI_BIN` points at a compiled binary.
- **Real-harness sandbox.** The disposable `hb-sandbox` Docker image contains
  the real harness CLIs — Claude Code, OpenCode, Codex CLI, Gemini CLI, GitHub
  Copilot CLI, Cline CLI, Kiro CLI, Grok Build (formerly Cursor CLI), Aider
  and Devin CLI — plus the compiled Linux binary. It verifies that converted
  artifacts are actually loaded and interpreted by the real tools (offline
  introspection where supported, plus live model smoke checks against the NaN
  cluster with model **`qwen4-35b-a3b`**, reasoning effort `high`). The test
  runner mounts the repository read-only, runs every live check attempt in a
  fresh isolated child container with only that check's converted project,
  parses transcripts to flag `pass-via-file-read` when a model merely read the
  artifact file, includes negative controls, and reports expected-unsupported
  checks observed as passing as `unexpected-pass`. See
  [sandbox/README.md](sandbox/README.md) (and
  [sandbox/TOOLS.md](sandbox/TOOLS.md) for tool wiring and the latest verified
  per-tool results).

  Latest full run (v0.2.0 converter, 2026-12-18; offline + live + reverse
  round-trip, 3 attempts per live check): **0 failures, 0 unexpected passes,
  63/63 negative controls clean**, 316 passing checks (76 of them for items
  the converter reports as approximated), 58 expected-unsupported (items the
  converter reports as dropped, or tools without NaN live wiring: Gemini CLI,
  Kiro CLI, Devin CLI), 5 soft findings (Cline's global-only MCP config and
  hook scripts, which the loss report already declares), and 12
  `pass-via-file-read` warnings (the model also read the artifact file).
- **Audits.** [docs/AUDIT.md](docs/AUDIT.md) records the first self-audit
  (DeepSeek V4 Flash, 13 findings F-01…F-13); [docs/AUDIT-OPUS.md](docs/AUDIT-OPUS.md)
  records the independent Opus 5.5 audit of the compiled binary (findings
  O-01…O-13, including the binary `bunfig.toml`/`.env` autoload security hole
  fixed in v0.1.1). Most remaining findings landed in v0.2.0; what is still
  open is tracked in
  [docs/ROADMAP.md](docs/ROADMAP.md).

## Development

The supported maintainer workflow needs only **Docker Engine with `buildx`**
(and `git`). Node, npm and Bun run inside containers; GNU `make` is optional.
`sh scripts/docker.sh <command>` is the single pipeline implementation
(resolves the repository root from its own location). There is no
`docker-compose.yml`; the Makefile targets delegate to `scripts/docker.sh`.

| Command | Make equivalent | What it does |
|---|---|---|
| `sh scripts/docker.sh test` | `make test` | Typecheck + full vitest suite in a `node:24-bookworm-slim` container |
| `sh scripts/docker.sh typecheck` | `make typecheck` | `tsc --noEmit` only |
| `sh scripts/docker.sh bins` | `make bins` | Cross-compile all 6 standalone binaries + release archives into `dist/bin/` and verify `SHA256SUMS` |
| `sh scripts/docker.sh test-binary` | `make test-binary` | Full vitest suite against the compiled Linux binary (`HB_CLI_BIN`) |
| `sh scripts/docker.sh smoke` | `make smoke` | Smoke-test the Linux binary in a Node/Bun-free `debian:bookworm-slim` container |
| `sh scripts/docker.sh ci` | `make ci` | `test` + `bins` + `test-binary` + `smoke` (all targets compiled once, prebuilt artifact reused) |
| `sh scripts/docker.sh lock` | `make lock` | Regenerate `bun.lock` in the Bun container |
| `sh scripts/docker.sh pins` | `make pins` | Print current base-image digests and compare with the Dockerfile pins |
| `sh scripts/docker.sh clean` | `make clean` | Remove `dist/bin/` |

`sh scripts/docker.sh ci` is the full local gate: typecheck and vitest on Node
24, cross-compiled binaries (ELF, Mach-O and PE32+) with archives and
`SHA256SUMS`, the full test suite driving the Linux binary, and a smoke test in
a Debian image without Node or Bun. Base images are pinned by digest in
`docker/Dockerfile` ARGs. See [docs/BUILDING.md](docs/BUILDING.md) for the
pipeline internals, archive layout, digest pinning, adding targets and the
release checklist.

Local Node (optional, Node 24 + npm):

```sh
npm ci
npm run typecheck
npm test
npm run build          # tsc -> dist/
npm run docs:notes     # update the generated tables in both READMEs
npm run start -- list  # or: npx tsx src/cli.ts list
```

Run or update the golden manifests:

```sh
npx vitest run test/golden
UPDATE_GOLDEN=1 npx vitest run test/golden   # intentional plan changes only; justify in the commit message
```

Project layout (main paths):

```text
src/                        CLI, public API, IR, placeholders, tools/events, utils, 14 adapters
test/fixtures/<slug>/       realistic sample trees (one per harness)
test/unit/                  adapter, util, CLI, security, installer and regression tests
test/matrix.test.ts         14×14 conversion matrix + field-level assertions
test/roundtrip.test.ts      A -> IR -> A for every adapter
test/golden/                golden manifests for plan output (198 target manifests)
scripts/                    docker.sh, install.sh, build-binaries.sh, smoke/parity scripts
docker/Dockerfile           multi-stage build (Node tests, Bun binaries, smoke)
.github/workflows/          ci.yml (reusable) and release.yml (gated release)
docs/                       ARCHITECTURE.md, ADAPTER_GUIDE.md, BUILDING.md, CHAINING.md,
                            AUDIT.md, AUDIT-OPUS.md, ROADMAP.md, research-final/
sandbox/                    real-harness verification sandbox (see sandbox/README.md)
```

## Contributing

Read [docs/ADAPTER_GUIDE.md](docs/ADAPTER_GUIDE.md) and
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before changing adapters. The
short version:

1. Format details are authoritative in
   [docs/research-final/](docs/research-final) — never invent fields; leave
   unknown fields in `extra` or drop them with a diagnostic.
2. Each adapter lives in `src/adapters/<slug>.ts`, has a fixture in
   `test/fixtures/<slug>/`, and is picked up automatically by the registry,
   round-trip, matrix and golden tests once registered.
3. Every lossy or dropped item/field must produce a diagnostic naming the
   item; `plan()` stays pure (no I/O).
4. Run `npx vitest run` / `sh scripts/docker.sh ci`. Golden snapshots must stay
   byte-identical for refactors; regenerate intentionally with
   `UPDATE_GOLDEN=1 npx vitest run test/golden` and explain why in the commit.
5. Keep the docs (`README.md`, `README.es.md`, `CHANGELOG.md`,
   `docs/ROADMAP.md`) in sync with behaviour.

## Roadmap

See [docs/ROADMAP.md](docs/ROADMAP.md). v0.2.0 landed OpenCode V1-by-default
with the V2 opt-in, per-kind placeholder support, skill `paths`, stricter
matrix/golden tests, single-build CI with gated releases, release archives
with digest-pinned base images, the `scripts/docker.sh` single entrypoint, and
the real-harness sandbox. Remaining work includes new artifact kinds such as
plugins/workflows (X-1/X-2), npm publishing, code signing/notarization, and a
green test suite on Windows and macOS runners (S-4).

## License

MIT — see [LICENSE](LICENSE). Copyright (c) 2026 Ruben Lago Lopez.
