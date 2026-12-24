#!/bin/sh
# Build standalone harness-bridge binaries for every release target and
# package release archives.
#
# Runs inside the `build` / `build-linux` stages of docker/Dockerfile (or any
# Linux/macOS environment with Bun, the production dependencies installed, and
# tar/gzip plus zip for Windows targets and optionally xz).
#
# Output (in OUT_DIR):
#   harness-bridge-<target>          raw Unix binaries (kept for tests/smoke)
#   harness-bridge-<target>.tar.gz   release archive containing `harness-bridge`
#   harness-bridge-<target>.tar.xz   same, xz-compressed (when xz is available)
#   harness-bridge-windows-x64.exe   raw Windows binary (kept for tests/smoke)
#   harness-bridge-windows-x64.zip   release archive containing `harness-bridge.exe`
#   SHA256SUMS                       checksums of the release archives only
#
# Environment overrides:
#   TARGETS  space-separated list of Bun compile targets (without the "bun-" prefix)
#   OUT_DIR  output directory (default: /out)
#   VERSION  version to embed (default: read from package.json)
set -eu

# Always run from the repository root so relative paths are stable.
cd "$(dirname "$0")/.."

OUT_DIR="${OUT_DIR:-/out}"
DEFAULT_TARGETS="linux-x64 linux-arm64 darwin-x64 darwin-arm64 windows-x64 linux-x64-baseline"
TARGETS="${TARGETS:-$DEFAULT_TARGETS}"

if [ -z "${VERSION:-}" ]; then
  VERSION=$(sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' package.json | head -n 1)
fi
if [ -z "$VERSION" ]; then
  echo "build-binaries: could not read \"version\" from package.json" >&2
  exit 1
fi

# Packaging tools. tar+gzip cover every Unix archive; zip is only needed for
# Windows targets; xz is optional (skipped with a warning when absent).
for tool in tar gzip; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "build-binaries: '$tool' is required to package release archives" >&2
    exit 1
  fi
done
case " $TARGETS " in
  *" windows-"*)
    if ! command -v zip >/dev/null 2>&1; then
      echo "build-binaries: 'zip' is required to package Windows release archives" >&2
      exit 1
    fi
    ;;
esac
HAVE_XZ=0
if command -v xz >/dev/null 2>&1; then
  HAVE_XZ=1
else
  echo "build-binaries: note: xz not found; skipping .tar.xz archives" >&2
fi

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1"
  else
    shasum -a 256 "$1"
  fi
}

human_size() {
  bytes=$(wc -c < "$1" | tr -d ' ')
  mib=$(awk -v b="$bytes" 'BEGIN { printf "%.1f", b / 1048576 }')
  printf '%s MiB (%s bytes)' "$mib" "$bytes"
}

mkdir -p "$OUT_DIR"
OUT_DIR=$(cd "$OUT_DIR" && pwd) # zip runs in another folder
# Drop binaries/archives from earlier builds so SHA256SUMS only lists this run's output.
rm -f "$OUT_DIR"/harness-bridge-* "$OUT_DIR/SHA256SUMS"

STAGE_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/harness-bridge-pkg.XXXXXX")
ARCHIVES_LIST="$STAGE_ROOT/archives.txt"
: > "$ARCHIVES_LIST"
cleanup() {
  rm -rf "$STAGE_ROOT"
}
trap cleanup 0 1 2 15

echo "Building harness-bridge v$VERSION -> $OUT_DIR"
for target in $TARGETS; do
  case "$target" in
    windows-*)
      out="$OUT_DIR/harness-bridge-$target.exe"
      inner="harness-bridge.exe"
      is_windows=1
      ;;
    *)
      out="$OUT_DIR/harness-bridge-$target"
      inner="harness-bridge"
      is_windows=0
      ;;
  esac

  echo "  compiling bun-$target -> $out"
  # Security (O-01): never let the compiled binary load config or code from
  # the user's current working directory. Bun normally autoloads bunfig.toml
  # (including `preload` scripts) and .env from cwd, which would let an
  # untrusted repository execute code as soon as harness-bridge runs in it.
  # tsconfig.json and package.json autoloading are off by default; pass the
  # flags explicitly so all four stay disabled if Bun's defaults change.
  bun build --compile --minify \
    --no-compile-autoload-bunfig \
    --no-compile-autoload-dotenv \
    --no-compile-autoload-tsconfig \
    --no-compile-autoload-package-json \
    --target="bun-$target" \
    --define "__HB_VERSION__=\"$VERSION\"" \
    --outfile="$out" \
    src/cli.ts

  bytes=$(wc -c < "$out" | tr -d ' ')
  mib=$(awk -v b="$bytes" 'BEGIN { printf "%.1f", b / 1048576 }')
  echo "    ${out##*/}: ${mib} MiB (${bytes} bytes)"

  # Stage the binary under its user-facing name for the release archive.
  stage="$STAGE_ROOT/$target"
  mkdir -p "$stage"
  cp "$out" "$stage/$inner"
  chmod 0755 "$stage/$inner"

  if [ "$is_windows" = 1 ]; then
    archive="$OUT_DIR/harness-bridge-$target.zip"
    rm -f "$archive"
    ( cd "$stage" && zip -q -9 "$archive" "$inner" )
    printf '%s\n' "${archive##*/}" >> "$ARCHIVES_LIST"
    echo "    archive ${archive##*/}: $(human_size "$archive")"
  else
    archive_gz="$OUT_DIR/harness-bridge-$target.tar.gz"
    ( cd "$stage" && tar -cf - "$inner" ) | gzip -9 -n > "$archive_gz"
    printf '%s\n' "${archive_gz##*/}" >> "$ARCHIVES_LIST"
    echo "    archive ${archive_gz##*/}: $(human_size "$archive_gz")"

    if [ "$HAVE_XZ" = 1 ]; then
      archive_xz="$OUT_DIR/harness-bridge-$target.tar.xz"
      ( cd "$stage" && tar -cf - "$inner" ) | xz -6 -T0 -c > "$archive_xz"
      printf '%s\n' "${archive_xz##*/}" >> "$ARCHIVES_LIST"
      echo "    archive ${archive_xz##*/}: $(human_size "$archive_xz")"
    fi
  fi
  rm -rf "$stage"
done

sort "$ARCHIVES_LIST" > "$STAGE_ROOT/archives.sorted"
(
  cd "$OUT_DIR"
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    sha256_file "$name"
  done < "$STAGE_ROOT/archives.sorted" > SHA256SUMS
)

echo "Wrote $OUT_DIR/SHA256SUMS:"
cat "$OUT_DIR/SHA256SUMS"
