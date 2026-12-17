# Building harness-bridge

Maintainer guide for the Docker-only build pipeline, the standalone binaries
produced with Bun, and the release process.

The host needs only **Docker Engine with buildx** (plus `git`). Node, npm and
Bun never run on the host: the Node stages run inside `node:24-bookworm-slim`,
the binary build stage runs inside `oven/bun:1.4.5-debian`, and the Linux smoke
test runs inside a Node-free, Bun-free `debian:bookworm-slim`.

GNU `make` is optional. Every Makefile target has a no-make equivalent in
`scripts/docker.sh` (`sh scripts/docker.sh <command>`), which resolves the
repository root from its own location and works from any working directory.

---

## 1. Pipeline overview

```
docker/Dockerfile (multi-stage, BuildKit)

  node-deps ──► source ──► typecheck   node:24-bookworm-slim   tsc --noEmit
                 │
                 ├──────► test        node:24-bookworm-slim   typecheck + vitest
                 │
                 └──────► test-binary node:24-bookworm-slim   vitest with HB_CLI_BIN=<compiled Linux binary>

  build  (oven/bun:1.4.5-debian)
    bun install --frozen-lockfile --production
    scripts/build-binaries.sh ──► /out/harness-bridge-<target>[.exe] + SHA256SUMS

  smoke  (debian:bookworm-slim)  copy Linux binary + fixtures → scripts/smoke-binary.sh
  export (scratch)               COPY --from=build /out /   (used by buildx --output)
```

| Stage | Base image | What it does |
|---|---|---|
| `node-deps` | `node:24-bookworm-slim` | `npm ci --no-audit --no-fund` with a BuildKit cache mount for `/root/.npm`; hands `/src` to user `node`. |
| `source` | `node-deps` | Copies the repository context (dependencies, `dist`, `.git`, docs research trees excluded by `.dockerignore`). |
| `typecheck` | `node:24-bookworm-slim` | Runs `npm run typecheck` (`tsc --noEmit`) as user `node`. |
| `test` | `node:24-bookworm-slim` | Runs `npm run typecheck && npm test` (full vitest suite) as user `node`. |
| `build` | `oven/bun:1.4.5-debian` | `bun install --frozen-lockfile --production`, then `scripts/build-binaries.sh` cross-compiles all targets into `/out` and writes `/out/SHA256SUMS`. |
| `test-binary` | `node:24-bookworm-slim` | Copies the compiled `harness-bridge-linux-x64` to `/usr/local/bin/harness-bridge` and runs the full vitest suite with `HB_CLI_BIN=/usr/local/bin/harness-bridge`. |
| `smoke` | `debian:bookworm-slim` | No Node, no Bun: copies the Linux binary, `package.json`, `scripts/smoke-binary.sh` and `test/fixtures` and runs the smoke script as `nobody`. |
| `export` | `scratch` | `COPY --from=build /out /`; consumed by `buildx --output type=local,dest=dist/bin`. |

### Base images and digest pinning

The Dockerfile defines global `ARG`s for the three base images:

| ARG | Default | Index digest recorded 2026-12-17 |
|---|---|---|
| `BUN_IMAGE` | `oven/bun:1.4.5-debian` | `sha256:3dddea58e1f8f2240eca906b023fedb944f9a8352515a35309fd0c879fe00aaa` |
| `NODE_IMAGE` | `node:24-bookworm-slim` | `sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8` |
| `DEBIAN_IMAGE` | `debian:bookworm-slim` | `sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e` |

> The defaults currently name tags; the digests above are recorded in the
> `docker/Dockerfile` comments. For reproducible builds, pin the digest.

To bump or pin an image:

```sh
docker buildx imagetools inspect oven/bun:1.4.5-debian
docker buildx imagetools inspect node:24-bookworm-slim
docker buildx imagetools inspect debian:bookworm-slim
```

Copy the `Digest: sha256:...` line from each result, then either:

1. append `@sha256:<digest>` to the matching `ARG` default in
   `docker/Dockerfile` (and update the recorded-digest comments), or
2. pass it for a single invocation of the raw build step:
   `docker buildx build --build-arg BUN_IMAGE=oven/bun:1.4.5-debian@sha256:<digest> ...`.

Note: `BUN_IMAGE` in `Makefile` / `scripts/docker.sh` is used by the `lock`
target; it is not automatically forwarded as a `--build-arg`. Edit the
Dockerfile ARG defaults (or use raw `docker buildx build --build-arg ...`) to
pin the build stages.

---

## 2. Commands

| `scripts/docker.sh` | `make` | Raw Docker command | Purpose |
|---|---|---|---|
| `help` | `make help` | — | Show available commands. |
| `test` | `make test` | `docker buildx build -f docker/Dockerfile --target test .` | Typecheck + full vitest suite in a Node 24 container. |
| `typecheck` | `make typecheck` | `docker buildx build -f docker/Dockerfile --target typecheck .` | `tsc --noEmit` only. |
| `bins` | `make bins` | `rm -rf dist/bin && docker buildx build -f docker/Dockerfile --target export --output type=local,dest=dist/bin . && (cd dist/bin && sha256sum -c SHA256SUMS)` | Cross-compile 6 binaries into `dist/bin/` and verify `SHA256SUMS`. |
| `test-binary` | `make test-binary` | `docker buildx build -f docker/Dockerfile --target test-binary .` | Full vitest suite driving the compiled Linux binary via `HB_CLI_BIN`. |
| `smoke` | `make smoke` | `docker buildx build -f docker/Dockerfile --target smoke .` | Smoke-test the Linux binary in a Node/Bun-free Debian container. |
| `ci` | `make ci` | Run `test`, `bins`, `test-binary`, `smoke`, then verify checksums again. | Full local gate. |
| `clean` | `make clean` | `rm -rf dist/bin` | Remove generated binary artifacts. |
| `lock` | `make lock` | See [Lockfiles](#5-lockfiles). | Regenerate `bun.lock` in the Bun container, host-owned. |

`sh scripts/docker.sh` with no argument prints help. `-h` / `--help` are aliases
for `help`; unknown commands exit with status 2. `scripts/docker.sh` accepts
`DOCKER` (default `docker`) and `BUN_IMAGE` (default `oven/bun:1.4.5-debian`)
from the environment.

`bins` verification uses `sha256sum -c SHA256SUMS`; on hosts without
`sha256sum` (e.g. stock macOS) it falls back to `shasum -a 256 -c`; if neither
tool exists it prints a skip message instead of failing.

### Docker Compose alternative

`docker-compose.yml` maps the same stages to services. Each stage performs its
check during the image build:

```sh
docker compose build typecheck
docker compose build test
docker compose build test-binary
docker compose build smoke
```

Compose has no equivalent of buildx `--output type=local`, so use `bins`
(`make bins` or `sh scripts/docker.sh bins`) to emit host-owned files into
`dist/bin/`. `docker compose build bins` only stores the artifact-only `export`
stage locally as the image `harness-bridge-bins:local` (it cannot be run).

---

## 3. Binaries and checksums

`make bins` / `sh scripts/docker.sh bins`:

1. removes `dist/bin/`,
2. runs `docker buildx build -f docker/Dockerfile --target export --output type=local,dest=dist/bin .`,
3. verifies `(cd dist/bin && sha256sum -c SHA256SUMS)`.

The local exporter writes the files as the host user (no root-owned files).
The output contains six binaries plus `SHA256SUMS` (formatted for
`sha256sum -c`):

| File | Format | Size recorded 2026-12-17 |
|---|---|---|
| `harness-bridge-linux-x64` | ELF x86-64 (glibc) | 104.7 MiB (109,791,408 bytes) |
| `harness-bridge-linux-x64-baseline` | ELF x86-64 (glibc, no AVX2) | 104.7 MiB (109,791,408 bytes) |
| `harness-bridge-linux-arm64` | ELF arm64 (glibc) | 104.7 MiB (109,825,016 bytes) |
| `harness-bridge-darwin-arm64` | Mach-O arm64 | 85.6 MiB (89,737,986 bytes) |
| `harness-bridge-darwin-x64` | Mach-O x86-64 | 94.2 MiB (98,824,496 bytes) |
| `harness-bridge-windows-x64.exe` | PE32+ x86-64 | 110.6 MiB (115,951,616 bytes) |

The baseline and standard Linux x64 files have the same byte size but
different SHA-256 hashes and runtimes: `linux-x64-baseline` targets x86-64 CPUs
without AVX2. Total output is about 634 MB (605 MiB).

`scripts/build-binaries.sh` runs inside the Bun stage. It supports environment
overrides:

| Variable | Default | Meaning |
|---|---|---|
| `TARGETS` | `linux-x64 linux-arm64 darwin-x64 darwin-arm64 windows-x64 linux-x64-baseline` | Space-separated Bun compile targets (without the `bun-` prefix). |
| `OUT_DIR` | `/out` | Output directory. |
| `VERSION` | parsed from `package.json` | Version embedded via `--define __HB_VERSION__`. |

Linux binaries require glibc (tested in Debian bookworm; documented requirement
glibc 2.28+); Alpine/musl is not supported.

### Security defaults

Bun-compiled executables autoload `bunfig.toml` (including `preload` scripts)
and `.env` files from the **current working directory** by default. Because
`harness-bridge` is meant to be run inside untrusted repositories, that would
let a repository execute arbitrary code or inject environment variables on
startup, even for `--version` (audit O-01). `scripts/build-binaries.sh`
therefore always passes:

- `--no-compile-autoload-bunfig`
- `--no-compile-autoload-dotenv`
- `--no-compile-autoload-tsconfig`
- `--no-compile-autoload-package-json`

The last two are already off by default in Bun; they are passed explicitly so
all four stay disabled if defaults change. Do not remove these flags without
keeping the cwd-autoload regression checks in `scripts/smoke-binary.sh`,
`scripts/smoke-binary.ps1` and `test/unit/binary.test.ts` (binary mode).

---

## 4. Version embedding

`src/version.ts` resolves the CLI version in two ways:

1. If the global `__HB_VERSION__` string is defined (standalone binaries), use
   it.
2. Otherwise (tsx, vitest, `tsc` output), read `package.json` via
   `createRequire(import.meta.url)('../package.json')`.

`scripts/build-binaries.sh` reads `version` from `package.json` and passes
`--define "__HB_VERSION__=\"$VERSION\""` to `bun build --compile --minify`.
`src/cli.ts` registers `.version(VERSION, '-V, --version')`.

To test version injection without touching `package.json`:

```sh
# Inside a Bun environment (or the Bun container):
bun build --compile --minify --target=bun-linux-x64 \
  --define '__HB_VERSION__="9.9.9"' \
  --outfile=/tmp/harness-bridge-9.9.9 src/cli.ts
/tmp/harness-bridge-9.9.9 --version   # prints 9.9.9
```

The build script also honors `VERSION=9.9.9 OUT_DIR=/tmp/hb-out sh
scripts/build-binaries.sh`. The smoke tests (Linux and Windows) assert that
`--version` equals `package.json`'s `version`, so a release build must keep the
two in sync.

---

## 5. Lockfiles

Two lockfiles are committed and serve different stages:

| Lockfile | Used by | Regenerate with |
|---|---|---|
| `package-lock.json` | `node-deps` → `typecheck` / `test` / `test-binary` (`npm ci`) and local Node development | `npm install` / `npm install --package-lock-only` with Node 24 and npm (local Node path) |
| `bun.lock` | `build` stage (`bun install --frozen-lockfile --production`) | `sh scripts/docker.sh lock` or `make lock` |

`lock` mirrors the Makefile target:

```sh
rm -rf .tmp-lock && mkdir -p .tmp-lock
cp package.json package-lock.json .tmp-lock/
docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$PWD/.tmp-lock":/src -w /src oven/bun:1.4.5-debian bun install
cp .tmp-lock/bun.lock bun.lock
rm -rf .tmp-lock
```

It never touches the host `node_modules`; the scratch directory lives at the
repository root and is removed afterwards (including on failure in
`scripts/docker.sh`). The build stage uses `--frozen-lockfile`, so the Docker
build fails if `bun.lock` is out of date with `package.json`. Update both
lockfiles when dependencies change.

`bun.lock` has no package-version field and is unaffected by version bumps.
`package-lock.json` records the root version (`version` and
`packages[""].version`), so update it alongside `package.json` (for example with
`npm version --no-git-tag-version X.Y.Z` on a Node-equipped machine, or edit
and re-run `npm install --package-lock-only`).

---

## 6. Binary-mode tests and smoke/parity scripts

`test/helpers.ts::runCli` spawns the CLI normally through `node_modules/.bin/tsx`,
but when `HB_CLI_BIN` is set it spawns that binary instead (relative paths are
resolved against the repository root). This lets the entire suite — CLI e2e,
secret masking, adversarial paths, merge safety, audit regressions — run
against the compiled executable.

| Script | Command | What it covers |
|---|---|---|
| `test:binary` | `npm run test:binary` → `HB_CLI_BIN=dist/bin/harness-bridge-linux-x64 vitest run` | Full vitest suite in binary mode. In Docker, the `test-binary` stage uses `HB_CLI_BIN=/usr/local/bin/harness-bridge`. |
| `smoke:binary` | `npm run smoke:binary` → `sh scripts/smoke-binary.sh dist/bin/harness-bridge-linux-x64` | Vendor-free POSIX smoke test (`scripts/smoke-binary.sh <binary> [repo-root]`): `--version`, `list` / `list --json`, `detect`, `inspect --json` secret masking, `convert` + `--report`, `--dry-run` writes nothing, exit codes 1/2, `--kinds`, `--json` keys, `--force` idempotence. |
| Windows smoke | `powershell -ExecutionPolicy Bypass -File scripts\smoke-binary.ps1 -Binary <path> [-RepoRoot <path>]` | PowerShell 5+ mirror of the core checks (version, list, detect, convert + report + secrets, exit codes). Exercised by CI on `windows-latest`. |
| `parity` | `npm run parity` → `sh scripts/parity-check.sh dist/bin/harness-bridge-linux-x64` | Converts `test/fixtures/claude-code` to every target with both tsx (local Node) and the binary, then diffs output trees and Markdown reports. Requires local `node_modules` and a built Linux binary. |

The smoke scripts take the binary path and an optional repo root (defaults to
`$PWD`); they use only POSIX `sh`, `grep`, `sed`, `awk`, `diff` (the Windows
script uses PowerShell only). Neither requires Node, Bun, npm or jq.

To run one of these checks against a freshly built binary locally:

```sh
sh scripts/docker.sh bins
sh scripts/smoke-binary.sh dist/bin/harness-bridge-linux-x64 .
# local Node only:
npm run test:binary
npm run parity
```

---

## 7. Adding or removing cross-compile targets

1. Edit `DEFAULT_TARGETS` in `scripts/build-binaries.sh` (space-separated Bun
   target names without the `bun-` prefix, e.g. `linux-x64 darwin-arm64`).
   Output naming is `harness-bridge-<target>`, with `.exe` appended for
   `windows-*` targets.
2. Keep the update consistent elsewhere:
   - `Makefile`, `scripts/docker.sh` and `docker-compose.yml` delegate to
     `build-binaries.sh` and need no per-target edits;
   - `README.md` download table and platform notes;
   - `scripts/install.sh` platform-to-asset mapping (`ASSET=harness-bridge-$PLATFORM`) if a new OS/architecture is added;
   - `.github/workflows/ci.yml` `smoke-native` matrix and
     `.github/workflows/release.yml` `gh release create` asset list;
   - `docs/BUILDING.md` above.
3. Verify locally with `sh scripts/docker.sh bins` (checks `SHA256SUMS`) and
   `sh scripts/docker.sh smoke` for the Linux target. Cross-compiled
   macOS/Windows binaries cannot be executed on a Linux host; native CI jobs
   are the gate for those.

`bun build --compile` downloads the target Bun runtime on first use; the
BuildKit cache mount on `/root/.bun/install/cache` keeps downloaded runtimes
across rebuilds.

---

## 8. CI and release workflows

Both workflows require the repository to be pushed to GitHub with Actions
enabled. **This repository currently has no git remote configured**, so neither
workflow has run yet; the local Docker pipeline is the verification available
today.

### `.github/workflows/ci.yml`

Triggers on pushes to `main`, pull requests and `workflow_dispatch`;
`permissions: contents: read`; cancels superseded runs per ref.

| Job | Runner | What it does |
|---|---|---|
| `test` | `ubuntu-latest` | Docker target `test` (typecheck + vitest). |
| `bins` | `ubuntu-latest` | Needs `test`: Docker target `export` → `dist/bin/`, verifies `SHA256SUMS`, prints `ls -la` and `file`, uploads artifact `harness-bridge-binaries`. |
| `test-binary` | `ubuntu-latest` | Needs `test`: Docker target `test-binary` (full suite with `HB_CLI_BIN`). |
| `smoke-linux` | `ubuntu-latest` | Needs `test`: Docker target `smoke` (Node/Bun-free Debian). |
| `smoke-native` | matrix | Needs `bins`: downloads the artifact and runs `scripts/smoke-binary.sh` (Unix) or `scripts/smoke-binary.ps1` (Windows) against the native binary. Matrix: `ubuntu-latest` / `harness-bridge-linux-x64` (required), `ubuntu-24.04-arm` / `harness-bridge-linux-arm64` (optional, `continue-on-error`), `macos-latest` / `harness-bridge-darwin-arm64` (required), `macos-15-intel` / `harness-bridge-darwin-x64` (optional), `windows-latest` / `harness-bridge-windows-x64.exe` (required, PowerShell). |

> The Linux-side jobs in `ci.yml` invoke `docker buildx build -f docker/Dockerfile --target ... .`
> directly (the Dockerfile lives at `docker/Dockerfile`, so `-f` is required —
> the Makefile, `scripts/docker.sh` and the workflow all pass it).

### `.github/workflows/release.yml`

Triggers on tags matching `v*` and via `workflow_dispatch` with a required
`tag` input; `permissions: contents: write`.

1. Checks out the tag (`fetch-depth: 0`).
2. Verifies the tag equals `v` + `package.json` `version` (fails otherwise).
3. Runs `make ci` (test, binaries with checksums, binary-mode tests, smoke).
4. Re-verifies `SHA256SUMS` and inspects the binary formats.
5. Creates a GitHub Release with `gh release create "$TAG" ... --generate-notes --verify-tag`
   attaching the six binaries, `SHA256SUMS`, and `scripts/install.sh`.

Not included yet: npm publish, code signing/notarization, provenance/SBOM,
GHCR image publishing, Homebrew/Scoop manifests.

---

## 9. Release checklist

1. **Bump the version** in `package.json` (`X.Y.Z`). Update
   `package-lock.json`'s root version to match (`npm version --no-git-tag-version
   X.Y.Z` with local Node updates both). `bun.lock` has no version field and is
   unaffected as long as dependencies did not change; if they did, run
   `sh scripts/docker.sh lock` and commit the result.
2. **Update `CHANGELOG.md`**: move `Unreleased` entries under
   `## [X.Y.Z] - YYYY-MM-DD`.
3. **Run the full gate locally**: `sh scripts/docker.sh ci` (or `make ci`).
4. **Commit** the changes, then create the tag `vX.Y.Z` (matching
   `package.json`, e.g. `git tag v0.1.0`).
5. **Push** the commit and tag to GitHub (once a remote exists). The tag push
   triggers `release.yml`.
6. **Verify the release**: check that the release has all six binaries,
   `SHA256SUMS` and `install.sh`; download a binary and verify
   `sha256sum -c SHA256SUMS`; run `sh install.sh --version vX.Y.Z --dry-run`
   and an actual install, then `harness-bridge --version`.
7. If the published repository slug is not `harness-bridge/harness-bridge`,
   update the default `HB_REPO` in `scripts/install.sh` and the README URLs
   (the installer currently uses `harness-bridge/harness-bridge` as a
   placeholder).

---

## 10. Troubleshooting

- **`make: command not found`**: use `scripts/docker.sh` — it mirrors every
  Makefile target and needs only `sh` and Docker (`sh scripts/docker.sh help`).
- **First build is slow**: the first run pulls the base images and downloads
  network dependencies; cross-compiling also downloads each target Bun runtime.
  The BuildKit cache mounts (`/root/.npm`, `/root/.bun/install/cache`) keep
  those downloads between builds, so later runs are much faster. An initial
  network connection is required.
- **BuildKit cache hides a rerun**: unchanged inputs show `CACHED` stages and
  the smoke/test step will not execute again. Force a rebuild with the raw
  command, e.g. `docker buildx build --no-cache -f docker/Dockerfile --target
  test .`.
- **`bun install --frozen-lockfile` fails**: `bun.lock` is out of sync with
  `package.json`; run `sh scripts/docker.sh lock` and commit `bun.lock`.
- **`npm ci` fails**: `package-lock.json` is out of sync with `package.json`;
  regenerate it with Node 24/npm.
- **Alpine/musl**: the Linux binaries are linked against glibc and do not run
  on Alpine. Use a glibc-based distro/container (the smoke stage uses
  `debian:bookworm-slim`) or build from source.
- **Checksum verification fails or is skipped locally**: verify
  `dist/bin/SHA256SUMS` exists. Linux `sha256sum` is preferred; macOS uses
  `shasum -a 256 -c`; if neither exists `scripts/docker.sh` prints a skip
  message.
- **Root-owned files**: `buildx --output type=local` writes files as the host
  user, and `lock` runs as `--user "$(id -u):$(id -g)"` and copies only
  `bun.lock`. Check with `find dist/bin ! -user "$(id -u)"` (should be empty).
  Avoid bind-mounting output directories into root containers.
- **Docker permission errors / daemon unavailable**: ensure Docker Engine is
  running and your user can talk to the daemon (`docker version`,
  `docker buildx version`); add your user to the `docker` group or run with
  appropriate privileges.
- **Prefer Compose**: `docker compose build test|typecheck|test-binary|smoke`
  runs the same stages; use `bins` for artifact export.

---

## 11. Relationship to the roadmap

This pipeline delivers the binary-distribution parts of `docs/ROADMAP.md`:

- **R-1 — Publishable package**: standalone binaries for 6 targets built with
  Bun inside Docker, `SHA256SUMS`, `scripts/install.sh`, `CHANGELOG.md` and the
  tag-driven release workflow. Remaining: npm publish, code
  signing/notarization, GHCR image, Homebrew/Scoop manifests, provenance/SBOM,
  and the first real GitHub Release after pushing the repo.
- **R-2 — CI**: Docker-based GitHub Actions for typecheck/tests, binary build,
  binary-mode tests, Node-free smoke and native Ubuntu/macOS/Windows smoke.
  Remaining: the first actual CI run after pushing to GitHub, coverage report
  thresholds, and (R-3) lint/format enforcement.

See `docs/ROADMAP.md` for the full list.
