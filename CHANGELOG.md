# Changelog

All notable changes to this project are documented in this file. The format is
based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
