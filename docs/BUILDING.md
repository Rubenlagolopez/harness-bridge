# Building harness-bridge

Maintainer guide for the Docker-only build pipeline, the standalone binaries
and release archives produced with Bun, and the release process.

The host needs only **Docker Engine with buildx** (plus `git`). Node, npm and
Bun never run on the host: the Node stages run inside `node:24-bookworm-slim`,
the binary build stages run inside `oven/bun:1.4.5-debian`, and the Linux smoke
test runs inside a Node-free, Bun-free `debian:bookworm-slim`.

GNU `make` is optional. `scripts/docker.sh` is the single implementation of the
pipeline (`sh scripts/docker.sh <command>`); the Makefile targets are one-line
delegates to it. The script resolves the repository root from its own location
and works from any working directory.

---

## 1. Pipeline overview

```
docker/Dockerfile (multi-stage, BuildKit)

  node-deps ──► source ──► typecheck   node:24-bookworm-slim   tsc --noEmit
                 │
                 ├──────► test        node:24-bookworm-slim   typecheck + vitest
                 │
                 └──────► test-binary node:24-bookworm-slim   vitest with HB_CLI_BIN=<compiled Linux binary>

  bun-deps (oven/bun:1.4.5-debian)
    apt-get install zip xz-utils
    bun install --frozen-lockfile --production
      ├──► build        TARGETS=<all 6>    ──► /out (raw binaries + archives + SHA256SUMS)
      │        └──► export (scratch)       COPY --from=build /out /   (buildx --output)
      └──► build-linux  TARGETS=linux-x64  ──► /out (raw Linux binary + archive)
               └──► bins (alias stage)
                      ├──► test-binary  COPY /out/harness-bridge-linux-x64 ...
                      └──► smoke        COPY /out/harness-bridge-linux-x64 ...
```

`test-binary` and `smoke` copy the Linux binary from an alias stage named
`bins`. By default `bins` is `build-linux` (`/out/harness-bridge-linux-x64`),
so standalone `docker buildx build --target test-binary|smoke .` compiles only
`linux-x64`. CI and `sh scripts/docker.sh ci` override the source with the
already-built `dist/bin` artifact through a BuildKit named context:

```sh
docker buildx build -f docker/Dockerfile --target test-binary \
  --build-context "linux-bins=$PWD/dist/bin" \
  --build-arg BINS_SOURCE=linux-bins \
  --build-arg BINS_PREFIX=/ .
```

That avoids recompiling any target inside `test-binary`/`smoke`; all 6 targets
are cross-compiled only once per CI run, in the `bins` job.

| Stage | Base image | What it does |
|---|---|---|
| `node-deps` | `node:24-bookworm-slim` | Installs `curl` (needed by the `install.sh` end-to-end tests) and runs `npm ci --no-audit --no-fund` with a BuildKit cache mount for `/root/.npm`; hands `/src` to user `node`. |
| `source` | `node-deps` | Copies the repository context (dependencies, `dist`, `.git`, docs research trees excluded by `.dockerignore`). |
| `typecheck` | `node:24-bookworm-slim` | Runs `npm run typecheck` (`tsc --noEmit`) as user `node`. |
| `test` | `node:24-bookworm-slim` | Runs `npm run typecheck && npm test` (full vitest suite) as user `node`. |
| `bun-deps` | `oven/bun:1.4.5-debian` | Installs `zip` and `xz-utils`, then `bun install --frozen-lockfile --production`; copies `src`, `tsconfig.json` and `scripts/build-binaries.sh`. |
| `build` | `oven/bun:1.4.5-debian` | Runs `scripts/build-binaries.sh` for `TARGETS` (build-arg, default all 6) into `/out`: raw binaries, `.tar.gz`/`.tar.xz`/`.zip` archives and `SHA256SUMS`. |
| `build-linux` | `oven/bun:1.4.5-debian` | Same, with `TARGETS=linux-x64` only; used by standalone `test-binary`/`smoke`. |
| `bins` | `build-linux` or named context | Alias stage consumed by `test-binary` and `smoke`; CI/docker.sh point it at the prebuilt `dist/bin`. |
| `test-binary` | `node:24-bookworm-slim` | Copies `harness-bridge-linux-x64` from `bins` to `/usr/local/bin/harness-bridge` and runs the full vitest suite with `HB_CLI_BIN`. |
| `smoke` | `debian:bookworm-slim` | No Node, no Bun: copies the Linux binary from `bins`, `package.json`, `scripts/smoke-binary.sh` and `test/fixtures` and runs the smoke script as `nobody`. |
| `export` | `scratch` | `COPY --from=build /out /`; consumed by `buildx --output type=local,dest=dist/bin`. |

### Base images and digest pinning

The Dockerfile pins each base image by tag and multi-arch index digest in its
global `ARG` defaults (recorded 2026-12-18):

| ARG | Pinned default | Index digest |
|---|---|---|
| `BUN_IMAGE` | `oven/bun:1.4.5-debian@sha256:3dddea58e1f8f2240eca906b023fedb944f9a8352515a35309fd0c879fe00aaa` | `sha256:3dddea58e1f8f2240eca906b023fedb944f9a8352515a35309fd0c879fe00aaa` |
| `NODE_IMAGE` | `node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8` | `sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8` |
| `DEBIAN_IMAGE` | `debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e` | `sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e` |

To check whether the tags moved or to refresh the pins:

```sh
sh scripts/docker.sh pins   # or: make pins
```

`pins` reads the three `ARG` defaults from `docker/Dockerfile`, strips any
existing `@sha256:...`, runs `docker buildx imagetools inspect <tag>` for each,
prints the current index digest, and reports `up to date` or
`UPDATE NEEDED -> <tag>@<digest>`. It needs network access to the registry and
exits non-zero if an inspection fails.

To update, copy the reported `current` digests into the matching `ARG` defaults
in `docker/Dockerfile` (and the comments at the top). For a one-off build you
can override them with `--build-arg BUN_IMAGE=oven/bun:1.4.5-debian@sha256:...`
(same for `NODE_IMAGE` / `DEBIAN_IMAGE`). `scripts/docker.sh lock` reads the
`BUN_IMAGE` default from the Dockerfile; set `BUN_IMAGE=...` in the environment
to override it for a single run.

---

## 2. Commands

| `scripts/docker.sh` | `make` | Raw Docker command | Purpose |
|---|---|---|---|
| `help` | `make help` | — | Show available commands. |
| `test` | `make test` | `docker buildx build -f docker/Dockerfile --target test .` | Typecheck + full vitest suite in a Node 24 container. |
| `typecheck` | `make typecheck` | `docker buildx build -f docker/Dockerfile --target typecheck .` | `tsc --noEmit` only. |
| `bins` | `make bins` | `rm -rf dist/bin && docker buildx build -f docker/Dockerfile --target export --output type=local,dest=dist/bin . && (cd dist/bin && sha256sum -c SHA256SUMS)` | Cross-compile all 6 binaries and package archives into `dist/bin/`; verify `SHA256SUMS`. |
| `test-binary` | `make test-binary` | `docker buildx build -f docker/Dockerfile --target test-binary .` | Full vitest suite driving a freshly compiled Linux binary via `HB_CLI_BIN` (compiles `linux-x64` only). |
| `smoke` | `make smoke` | `docker buildx build -f docker/Dockerfile --target smoke .` | Smoke-test a freshly compiled Linux binary in a Node/Bun-free Debian container (compiles `linux-x64` only). |
| `ci` | `make ci` | Runs `test`, `bins`, then `test-binary` and `smoke` reusing the `dist/bin` artifact via `--build-context`, then verifies checksums again. | Full local gate; all 6 targets are compiled once. |
| `clean` | `make clean` | `rm -rf dist/bin` | Remove generated binary/archive artifacts. |
| `lock` | `make lock` | See [Lockfiles](#5-lockfiles). | Regenerate `bun.lock` in the Bun container, host-owned. |
| `pins` | `make pins` | See [Base images and digest pinning](#base-images-and-digest-pinning). | Print current base-image digests and compare with Dockerfile pins. |

`sh scripts/docker.sh` with no argument prints help. `-h` / `--help` are aliases
for `help`; unknown commands exit with status 2. `scripts/docker.sh` accepts
`DOCKER` (default `docker`) and `BUN_IMAGE` (default: the `BUN_IMAGE` ARG in
`docker/Dockerfile`) from the environment. The Makefile exports `DOCKER` and
delegates every target to `scripts/docker.sh`, including `help` and `pins`.

The former `docker-compose.yml` was removed (audit O-09): `scripts/docker.sh`
is the single pipeline implementation and the Makefile delegates to it. Use
`sh scripts/docker.sh bins` (or `make bins`) to emit host-owned files into
`dist/bin/`.

`bins` verification uses `sha256sum -c SHA256SUMS`; on hosts without
`sha256sum` (e.g. stock macOS) it falls back to `shasum -a 256 -c`; if neither
tool exists it prints a skip message instead of failing.

---

## 3. Binaries, archives and checksums

`sh scripts/docker.sh bins` (or `make bins`):

1. removes `dist/bin/`,
2. runs `docker buildx build -f docker/Dockerfile --target export --output type=local,dest=dist/bin .`,
3. verifies `(cd dist/bin && sha256sum -c SHA256SUMS)`,
4. asserts the raw `dist/bin/harness-bridge-linux-x64` exists for local binary tests.

The local exporter writes the files as the host user (no root-owned files).
`dist/bin/` contains both raw binaries (kept for `test-binary`, `smoke`,
`npm run parity`, CI's native smoke and the uploaded CI artifact) and release
archives (the published release assets).

### Raw binaries

These keep the original per-target names and are **not** published as GitHub
Release assets (they are in the CI artifact for tests/smoke):

| File | Format | Size recorded 2026-12-18 |
|---|---|---|
| `harness-bridge-linux-x64` | ELF x86-64 (glibc) | 104.7 MiB (109,811,888 bytes) |
| `harness-bridge-linux-x64-baseline` | ELF x86-64 (glibc, no AVX2) | 104.7 MiB (109,811,888 bytes) |
| `harness-bridge-linux-arm64` | ELF arm64 (glibc) | 104.8 MiB (109,890,552 bytes) |
| `harness-bridge-darwin-arm64` | Mach-O arm64 | 85.6 MiB (89,754,498 bytes) |
| `harness-bridge-darwin-x64` | Mach-O x86-64 | 94.3 MiB (98,840,880 bytes) |
| `harness-bridge-windows-x64.exe` | PE32+ x86-64 | 110.6 MiB (115,971,584 bytes) |

The baseline and standard Linux x64 files have the same byte size but
different SHA-256 hashes and runtimes: `linux-x64-baseline` targets x86-64 CPUs
without AVX2.

### Release archives

`scripts/build-binaries.sh` packages each Unix binary into a `.tar.gz` and a
`.tar.xz` containing a single executable named `harness-bridge` at the archive
root, and the Windows binary into a `.zip` containing `harness-bridge.exe`.
Sizes recorded 2026-12-18:

| Target | `.tar.gz` | `.tar.xz` | `.zip` |
|---|---|---|---|
| `linux-x64` | 49.0 MiB (51,330,978) | 37.4 MiB (39,186,596) | — |
| `linux-x64-baseline` | 49.0 MiB (51,331,078) | 37.4 MiB (39,186,704) | — |
| `linux-arm64` | 48.9 MiB (51,218,921) | 34.4 MiB (36,045,244) | — |
| `darwin-x64` | 41.5 MiB (43,478,255) | 30.4 MiB (31,917,112) | — |
| `darwin-arm64` | 38.6 MiB (40,451,803) | 25.6 MiB (26,842,212) | — |
| `windows-x64` | — | — | 51.9 MiB (54,384,549) |

Sizes are from the 2026-12-18 build; they vary slightly with source changes
and compression settings.

**Format decision:** both `.tar.gz` and `.tar.xz` are published for Unix
targets. `scripts/install.sh` always downloads the `.tar.gz` archive because
`tar -xzf` only needs gzip, which is present on macOS and on minimal Linux
systems without `xz`; `.tar.xz` is an optional smaller manual download for
users who have `xz`. The Windows `.zip` is a manual download (the POSIX
installer does not support Windows).

`SHA256SUMS` lists the 11 release archives only (formatted for
`sha256sum -c`, with a `shasum -a 256` fallback when the builder lacks
`sha256sum`). Raw binaries in `dist/bin/` are intentionally not listed: they
are local/CI test inputs, not release assets, so a user who downloads the
release assets and runs `sha256sum -c SHA256SUMS` sees only files that exist in
the release.

`scripts/build-binaries.sh` runs inside the Bun stages. It supports environment
overrides:

| Variable | Default | Meaning |
|---|---|---|
| `TARGETS` | `linux-x64 linux-arm64 darwin-x64 darwin-arm64 windows-x64 linux-x64-baseline` | Space-separated Bun compile targets (without the `bun-` prefix). |
| `OUT_DIR` | `/out` | Output directory. |
| `VERSION` | parsed from `package.json` | Version embedded via `--define __HB_VERSION__`. |

Packaging requires `tar` and `gzip`; Windows targets also require `zip`;
`.tar.xz` archives are produced when `xz` is available (the Bun image installs
`zip` and `xz-utils`, and on a host without `xz` the script prints a note and
skips `.tar.xz`). The `build` stage accepts `--build-arg TARGETS="linux-x64 ..."`
to override the target list. Linux binaries require glibc (tested in Debian
bookworm; documented requirement glibc 2.28+); Alpine/musl is not supported.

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
| `bun.lock` | `bun-deps` → `build` / `build-linux` (`bun install --frozen-lockfile --production`) | `sh scripts/docker.sh lock` or `make lock` |

`lock` runs `scripts/docker.sh lock`:

```sh
rm -rf .tmp-lock && mkdir -p .tmp-lock
cp package.json package-lock.json .tmp-lock/
docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$PWD/.tmp-lock":/src -w /src \
  oven/bun:1.4.5-debian@sha256:3dddea58e1f8f2240eca906b023fedb944f9a8352515a35309fd0c879fe00aaa bun install
cp .tmp-lock/bun.lock bun.lock
rm -rf .tmp-lock
```

(`BUN_IMAGE` comes from the Dockerfile `ARG` default; override it in the
environment if needed.) It never touches the host `node_modules`; the scratch
directory lives at the repository root and is removed afterwards (including on
failure in `scripts/docker.sh`). The build stages use `--frozen-lockfile`, so
the Docker build fails if `bun.lock` is out of date with `package.json`. Update
both lockfiles when dependencies change.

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

`test/unit/install-script.test.ts` exercises `scripts/install.sh` against a
local in-process HTTP server serving a fake release directory (archives +
`SHA256SUMS`), including a successful install, latest-tag resolution, tamper
rejection and a missing checksum entry. It runs in the Node stages; `node-deps`
installs `curl` because the slim Node image ships neither `curl` nor `wget`.
The installer itself needs `tar`/`gzip` (present in the Node image and on
normal Linux/macOS systems) and never needs `xz`.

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
   Output naming is `harness-bridge-<target>` raw (`.exe` for `windows-*`), and
   archives are `harness-bridge-<target>.tar.gz` / `.tar.xz` (Unix) or
   `harness-bridge-<target>.zip` (Windows, containing `harness-bridge.exe`).
2. Keep the update consistent elsewhere:
   - `Makefile` and `scripts/docker.sh` delegate to `build-binaries.sh` and need
     no per-target edits;
   - `README.md` download table and platform notes;
   - `scripts/install.sh` platform-to-archive mapping
     (`ASSET="harness-bridge-$PLATFORM.tar.gz"`) and the Windows `.zip` asset
     name if a new OS/architecture is added;
   - `.github/workflows/ci.yml` `smoke-native` matrix (raw binary names in the
     artifact);
   - `.github/workflows/release.yml` "Verify release archive set" list and
     `gh release create` asset list;
   - `docs/BUILDING.md` above.
3. Verify locally with `sh scripts/docker.sh bins` (checks `SHA256SUMS` and
   archive contents) and `sh scripts/docker.sh smoke` for the Linux target.
   Cross-compiled macOS/Windows binaries cannot be executed on a Linux host;
   native CI jobs are the gate for those.

`bun build --compile` downloads the target Bun runtime on first use; the
BuildKit cache mount on `/root/.bun/install/cache` keeps downloaded runtimes
across rebuilds.

---

## 8. CI and release workflows

Both workflows require the repository to be pushed to GitHub with Actions
enabled. This worktree has no git remote configured, so the workflows have not
run on GitHub yet; local verification is `actionlint` plus
`sh scripts/docker.sh ci`. The workflows assume the published repository slug
`Rubenlagolopez/harness-bridge`.

### `.github/workflows/ci.yml`

Triggers on pushes to `main`, pull requests, `workflow_dispatch`, and
`workflow_call` (called by `release.yml`, with an optional `ref` input so a
manual release dispatch can build the tag rather than the branch ref).
`permissions: contents: read`; cancels superseded branch/PR runs per ref but
does **not** cancel tag builds or manual (`workflow_dispatch`) release
dispatches.

| Job | Runner | What it does |
|---|---|---|
| `test` | `ubuntu-latest` | Docker target `test` (typecheck + vitest, including the install.sh e2e tests). |
| `bins` | `ubuntu-latest` | Needs `test`. Docker target `export` → `dist/bin/` (raw binaries, `.tar.gz`/`.tar.xz`/`.zip` archives, `SHA256SUMS`), verifies `SHA256SUMS`, prints `ls -la` and `file`, and uploads artifact `harness-bridge-binaries` containing `dist/bin/*`. This is the only place all 6 targets are cross-compiled. |
| `test-binary` | `ubuntu-latest` | Needs `bins`. Downloads `harness-bridge-binaries` to `dist/bin` and runs Docker target `test-binary` with `--build-context linux-bins=$PWD/dist/bin --build-arg BINS_SOURCE=linux-bins --build-arg BINS_PREFIX=/` (no cross-compile). |
| `smoke-linux` | `ubuntu-latest` | Needs `bins`. Downloads the same artifact and runs Docker target `smoke` with the same named build context (no cross-compile; Node/Bun-free Debian). |
| `smoke-native` | matrix | Needs `bins`. Downloads the artifact and runs `scripts/smoke-binary.sh` (Unix) or `scripts/smoke-binary.ps1` (Windows) against the raw native binary. Matrix: `ubuntu-latest` / `harness-bridge-linux-x64` (required), `ubuntu-24.04-arm` / `harness-bridge-linux-arm64` (optional, `continue-on-error`), `macos-latest` / `harness-bridge-darwin-arm64` (required), `macos-15-intel` / `harness-bridge-darwin-x64` (optional), `windows-latest` / `harness-bridge-windows-x64.exe` (required, PowerShell). |

> The Linux-side jobs invoke `docker buildx build -f docker/Dockerfile --target ... .`
> directly (the Dockerfile lives at `docker/Dockerfile`, so `-f` is required —
> the Makefile, `scripts/docker.sh` and the workflow all pass it).

### `.github/workflows/release.yml`

Triggers on tags matching `v*` and via `workflow_dispatch` with a required
`tag` input; `permissions: contents: write, actions: read`.

1. `verify` job: checks out the tag (`fetch-depth: 0`) and verifies the tag
   equals `v` + `package.json` `version` (fails otherwise).
2. `ci` job: calls the reusable workflow
   (`uses: ./.github/workflows/ci.yml` with `ref: ${{ inputs.tag || github.ref }}`),
   so the full CI gate runs first: Docker tests, the single 6-target
   cross-compile producing `harness-bridge-binaries`, binary-mode tests,
   Node-free Linux smoke and the native smoke matrix (required entries:
   Linux x64, macOS arm64, Windows x64). The release job cannot start unless
   this succeeds.
3. `release` job: checks out the tag, downloads the same
   `harness-bridge-binaries` artifact from the CI run (no rebuild), verifies
   `SHA256SUMS`, checks that all 11 archives + `SHA256SUMS` are present, and
   runs `gh release create "$TAG" ... --generate-notes --verify-tag`
   attaching:
   - the 5 Unix `.tar.gz` archives and 5 `.tar.xz` archives,
   - `harness-bridge-windows-x64.zip`,
   - `SHA256SUMS`,
   - `scripts/install.sh`.

GNU make is not required in either workflow (the workflows call `docker`/`gh`
directly; local `make` targets just delegate to `scripts/docker.sh`). The
`scripts/install.sh` default `HB_REPO` is already
`Rubenlagolopez/harness-bridge`.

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
3. **Run the full gate locally**: `sh scripts/docker.sh ci` (or `make ci`),
   optionally check base-image pins with `sh scripts/docker.sh pins`.
4. **Commit** the changes, then create the tag `vX.Y.Z` (matching
   `package.json`, e.g. `git tag v0.1.0`).
5. **Push** the commit and tag to GitHub (once a remote exists). The tag push
   triggers `release.yml`: tag verification → reusable CI (including native
   smoke) → GitHub Release publishing from the CI artifact.
6. **Verify the release**: check that the release has the 10 Unix archives,
   `harness-bridge-windows-x64.zip`, `SHA256SUMS` and `install.sh`; download an
   archive and verify `sha256sum -c SHA256SUMS`; extract it and check
   `harness-bridge --version`; run `sh install.sh --version vX.Y.Z --dry-run`
   and an actual install into a temporary directory, then `harness-bridge
   --version`.

---

## 10. Troubleshooting

- **`make: command not found`**: use `scripts/docker.sh` — the Makefile only
  delegates to it and needs only `sh` and Docker (`sh scripts/docker.sh help`).
- **First build is slow**: the first run pulls the base images, installs
  `curl`/`zip`/`xz-utils`, downloads network dependencies and cross-compiles
  each target; creating archives adds gzip/xz compression time. The BuildKit
  cache mounts (`/root/.npm`, `/root/.bun/install/cache`) keep dependency and
  target-runtime downloads between builds, so later runs are much faster. An
  initial network connection is required.
- **BuildKit cache hides a rerun**: unchanged inputs show `CACHED` stages and
  the smoke/test step will not execute again. Force a rebuild with the raw
  command, e.g. `docker buildx build --no-cache -f docker/Dockerfile --target
  test .`.
- **`bun install --frozen-lockfile` fails**: `bun.lock` is out of sync with
  `package.json`; run `sh scripts/docker.sh lock` and commit `bun.lock`.
- **`npm ci` fails**: `package-lock.json` is out of sync with `package.json`;
  regenerate it with Node 24/npm.
- **`pins` fails**: `docker buildx imagetools inspect` needs network access to
  Docker Hub and the registry; check connectivity and that the tag still
  exists. If it reports `UPDATE NEEDED`, update the Dockerfile `ARG` defaults
  to the printed `tag@digest`.
- **Alpine/musl**: the Linux binaries are linked against glibc and do not run
  on Alpine. Use a glibc-based distro/container (the smoke stage uses
  `debian:bookworm-slim`) or build from source.
- **Checksum verification fails or is skipped locally**: verify
  `dist/bin/SHA256SUMS` exists and lists the release archives. Linux
  `sha256sum` is preferred; macOS uses `shasum -a 256 -c`; if neither exists
  `scripts/docker.sh` prints a skip message. The installer defaults to the
  `.tar.gz` archive, so it does not need `xz`; use `.tar.xz` only manually
  where `xz` is installed.
- **Root-owned files**: `buildx --output type=local` writes files as the host
  user, and `lock` runs as `--user "$(id -u):$(id -g)"` and copies only
  `bun.lock`. Check with `find dist/bin ! -user "$(id -u)"` (should be empty).
  Avoid bind-mounting output directories into root containers.
- **Docker permission errors / daemon unavailable**: ensure Docker Engine is
  running and your user can talk to the daemon (`docker version`,
  `docker buildx version`); add your user to the `docker` group or run with
  appropriate privileges.

---

## 11. Relationship to the roadmap

This pipeline delivers the binary-distribution parts of `docs/ROADMAP.md`:

- **R-1 — Publishable package**: standalone binaries for 6 targets built with
  Bun inside Docker, `.tar.gz`/`.tar.xz`/`.zip` release archives, `SHA256SUMS`,
  `scripts/install.sh` (downloads, verifies and extracts the archive),
  `CHANGELOG.md` and the tag-driven release workflow that calls reusable CI
  (including native smoke) and publishes the CI-built artifact. Remaining:
  npm publish, code signing/notarization, GHCR image, Homebrew/Scoop manifests,
  provenance/SBOM, and the first real GitHub Release after pushing the repo.
- **R-2 — CI**: Docker-based GitHub Actions for typecheck/tests, single
  cross-compile of all 6 targets, binary-mode tests, Node-free smoke and native
  Ubuntu/macOS/Windows smoke, reusable via `workflow_call`. Remaining: the
  first actual CI run after pushing to GitHub, coverage report thresholds, and
  (R-3) lint/format enforcement.

See `docs/ROADMAP.md` for the full list.
