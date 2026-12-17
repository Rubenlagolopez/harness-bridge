#!/bin/sh
# Build standalone harness-bridge binaries for every release target.
#
# Runs inside the `build` stage of docker/Dockerfile (or any Linux/macOS
# environment with Bun and the production dependencies installed).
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

mkdir -p "$OUT_DIR"
# Drop binaries from earlier builds so SHA256SUMS only lists this run's output.
rm -f "$OUT_DIR"/harness-bridge-*

echo "Building harness-bridge v$VERSION -> $OUT_DIR"
for target in $TARGETS; do
  case "$target" in
    windows-*) out="$OUT_DIR/harness-bridge-$target.exe" ;;
    *) out="$OUT_DIR/harness-bridge-$target" ;;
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
  echo "    $(basename "$out"): ${mib} MiB (${bytes} bytes)"
done

(
  cd "$OUT_DIR"
  sha256sum harness-bridge-* > SHA256SUMS
)

echo "Wrote $OUT_DIR/SHA256SUMS:"
cat "$OUT_DIR/SHA256SUMS"
