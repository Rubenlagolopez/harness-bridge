#!/bin/sh
# install.sh — install the standalone harness-bridge binary from GitHub Releases.
#
# End-user installer. Requires only a POSIX shell plus curl (or wget), tar with
# gzip support, and a SHA-256 tool (sha256sum / shasum / openssl). No Node.js,
# npm, npx or Bun is involved: it downloads the .tar.gz release archive for the
# current OS/arch, verifies it against the release's SHA256SUMS asset, extracts
# the binary, and installs it as "$INSTALL_DIR/harness-bridge".
#
# Usage:
#   sh scripts/install.sh [--version <vX.Y.Z>] [--dir <dir>] [--dry-run] [--help]
#
#   --version <vX.Y.Z>  Release tag to install (default: latest GitHub Release)
#   --dir <dir>         Install directory (default: $HB_INSTALL_DIR or $HOME/.local/bin)
#   --dry-run           Resolve platform/tag and print the plan; touches no network
#   -h, --help          Show usage and exit
#
# Environment overrides (mainly for tests):
#   HB_INSTALL_DIR      Default install directory
#   HB_REPO             GitHub repository slug (default: Rubenlagolopez/harness-bridge)
#   HB_API_URL          Latest-release API endpoint
#   HB_DOWNLOAD_BASE    Release download base URL (assets at <base>/<tag>/<asset>)
#   HB_UNAME_S          Override `uname -s`
#   HB_UNAME_M          Override `uname -m`
set -eu

HB_REPO="${HB_REPO:-Rubenlagolopez/harness-bridge}"
HB_API_URL="${HB_API_URL:-https://api.github.com/repos/$HB_REPO/releases/latest}"
HB_DOWNLOAD_BASE="${HB_DOWNLOAD_BASE:-https://github.com/$HB_REPO/releases/download}"
HB_DOWNLOAD_BASE="${HB_DOWNLOAD_BASE%/}"

BIN_NAME="harness-bridge"
VERSION=""
DRY_RUN=0

usage() {
  cat <<'EOF'
harness-bridge installer

Downloads the standalone harness-bridge release archive for this platform from
GitHub Releases, verifies its SHA-256 checksum against the release's
SHA256SUMS asset, extracts the binary, and installs it. No Node.js, npm, or
Bun is required.

Usage:
  sh install.sh [options]

Options:
  --version <vX.Y.Z>  Release tag to install (default: latest release)
  --dir <dir>         Install directory (default: $HB_INSTALL_DIR or $HOME/.local/bin)
  --dry-run           Resolve platform/tag and print the install plan; downloads nothing
  -h, --help          Show this help and exit

Environment:
  HB_INSTALL_DIR      Default installation directory
  HB_REPO             GitHub repository slug (default: Rubenlagolopez/harness-bridge)
  HB_API_URL          Latest-release API endpoint
  HB_DOWNLOAD_BASE    Release asset download base URL
  HB_UNAME_S          Override `uname -s` (testing)
  HB_UNAME_M          Override `uname -m` (testing)

Supported platforms (release archives):
  Linux   x86_64 (glibc)        harness-bridge-linux-x64.tar.gz
  Linux   aarch64/arm64 (glibc) harness-bridge-linux-arm64.tar.gz
  macOS   arm64                 harness-bridge-darwin-arm64.tar.gz
  macOS   x86_64                harness-bridge-darwin-x64.tar.gz
  Windows x86_64                harness-bridge-windows-x64.zip (manual download)

The installer uses the .tar.gz archives so it works on systems without xz.
The same releases also include .tar.xz archives for Linux/macOS for manual
downloads.

Examples:
  curl -fsSL https://raw.githubusercontent.com/Rubenlagolopez/harness-bridge/main/scripts/install.sh | sh
  sh install.sh --version v0.2.0 --dir "$HOME/bin"
  sh install.sh --dry-run
EOF
}

die() {
  echo "harness-bridge install: error: $*" >&2
  exit 1
}

# ---------------------------------------------------------------------------
# Arguments
# ---------------------------------------------------------------------------
if [ -n "${HB_INSTALL_DIR:-}" ]; then
  INSTALL_DIR="$HB_INSTALL_DIR"
elif [ -n "${HOME:-}" ]; then
  INSTALL_DIR="$HOME/.local/bin"
else
  INSTALL_DIR=""
fi

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      [ "$#" -ge 2 ] || die "--version requires a value (e.g. --version v0.2.0)"
      VERSION="$2"
      shift 2
      ;;
    --version=*)
      VERSION="${1#*=}"
      shift
      ;;
    --dir)
      [ "$#" -ge 2 ] || die "--dir requires a value"
      INSTALL_DIR="$2"
      shift 2
      ;;
    --dir=*)
      INSTALL_DIR="${1#*=}"
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "harness-bridge install: error: unknown option: $1" >&2
      echo "" >&2
      usage >&2
      exit 2
      ;;
  esac
done

[ -n "$INSTALL_DIR" ] || die "could not determine install directory (HOME is unset); pass --dir <dir>"

case "$VERSION" in
  '') ;;
  v*) ;;
  *) VERSION="v$VERSION" ;;
esac
if [ -n "$VERSION" ]; then
  case "$VERSION" in
    *[!A-Za-z0-9._-]*) die "invalid version tag: $VERSION" ;;
  esac
fi

# ---------------------------------------------------------------------------
# Platform detection
# ---------------------------------------------------------------------------
UNAME_S="${HB_UNAME_S:-$(uname -s 2>/dev/null || echo unknown)}"
UNAME_M="${HB_UNAME_M:-$(uname -m 2>/dev/null || echo unknown)}"
PLATFORM=""

case "$UNAME_S" in
  Linux)
    if [ -f /etc/alpine-release ]; then
      echo "harness-bridge install: error: Alpine/musl Linux is not supported; the release binaries require glibc." >&2
      echo "Use a glibc-based distribution (Ubuntu, Debian, Fedora, ...) or run harness-bridge with Docker/Node instead." >&2
      exit 1
    fi
    case "$UNAME_M" in
      x86_64|amd64) PLATFORM="linux-x64" ;;
      aarch64|arm64) PLATFORM="linux-arm64" ;;
    esac
    ;;
  Darwin)
    case "$UNAME_M" in
      arm64|aarch64) PLATFORM="darwin-arm64" ;;
      x86_64|amd64) PLATFORM="darwin-x64" ;;
    esac
    ;;
  MINGW*|MSYS*|CYGWIN*|Windows_NT)
    cat >&2 <<EOF
harness-bridge install: error: this POSIX shell installer does not support Windows ($UNAME_S).
Download the Windows archive manually from the release page instead:
  https://github.com/$HB_REPO/releases/latest
Asset: harness-bridge-windows-x64.zip (contains harness-bridge.exe)
(A PowerShell installer for Windows is planned.)
EOF
    exit 1
    ;;
esac

if [ -z "$PLATFORM" ]; then
  cat >&2 <<EOF
harness-bridge install: error: unsupported platform: $UNAME_S/$UNAME_M
Supported platforms:
  Linux   x86_64 (glibc)         harness-bridge-linux-x64.tar.gz
  Linux   aarch64/arm64 (glibc)  harness-bridge-linux-arm64.tar.gz
  macOS   arm64                  harness-bridge-darwin-arm64.tar.gz
  macOS   x86_64                 harness-bridge-darwin-x64.tar.gz
  Windows x86_64                 harness-bridge-windows-x64.zip (manual download)
EOF
  exit 1
fi

ASSET="harness-bridge-$PLATFORM.tar.gz"
[ "$INSTALL_DIR" = / ] || INSTALL_DIR=${INSTALL_DIR%/} # or the PATH check below fails
DEST="$INSTALL_DIR/$BIN_NAME"

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
fetch_stdout() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO- "$1"
  else
    die "curl or wget is required to download release assets"
  fi
}

fetch_to_file() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$1" -o "$2"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO- "$1" > "$2"
  else
    die "curl or wget is required to download release assets"
  fi
}

# ---------------------------------------------------------------------------
# Resolve release tag (skipped in dry-run unless --version was given)
# ---------------------------------------------------------------------------
TAG="$VERSION"
TAG_IS_PLACEHOLDER=0

if [ -z "$TAG" ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    TAG="<tag>"
    TAG_IS_PLACEHOLDER=1
  else
    API_JSON=$(fetch_stdout "$HB_API_URL") || die "failed to fetch latest release metadata from $HB_API_URL"
    TAG=$(printf '%s\n' "$API_JSON" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
    [ -n "$TAG" ] || die "could not determine latest release tag from $HB_API_URL (pass --version vX.Y.Z)"
    case "$TAG" in
      *[!A-Za-z0-9._-]*) die "release API returned an invalid tag: $TAG" ;;
    esac
  fi
fi

RELEASE_BASE="$HB_DOWNLOAD_BASE/$TAG"
ASSET_URL="$RELEASE_BASE/$ASSET"
SUMS_URL="$RELEASE_BASE/SHA256SUMS"

# ---------------------------------------------------------------------------
# Dry run: print the plan and exit without touching the network
# ---------------------------------------------------------------------------
if [ "$DRY_RUN" -eq 1 ]; then
  echo "harness-bridge installer (dry run)"
  echo "  platform:    $PLATFORM"
  if [ "$TAG_IS_PLACEHOLDER" -eq 1 ]; then
    echo "  version:     latest (tag resolved from $HB_API_URL at install time)"
  else
    echo "  version:     $TAG"
  fi
  echo "  asset:       $ASSET"
  echo "  url:         $ASSET_URL"
  echo "  checksums:   $SUMS_URL"
  echo "  install dir: $INSTALL_DIR"
  echo "  binary:      $DEST"
  echo "Dry run: no files were downloaded or installed."
  exit 0
fi

# ---------------------------------------------------------------------------
# Download, verify, extract, install
# ---------------------------------------------------------------------------
command -v curl >/dev/null 2>&1 || command -v wget >/dev/null 2>&1 \
  || die "curl or wget is required to download release assets"
command -v tar >/dev/null 2>&1 \
  || die "tar is required to extract $ASSET"

TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/harness-bridge-install.XXXXXX")
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup 0 1 2 15

echo "Downloading harness-bridge $TAG ($ASSET)..."
fetch_to_file "$ASSET_URL" "$TMP_DIR/$ASSET" || die "failed to download $ASSET_URL"
fetch_to_file "$SUMS_URL" "$TMP_DIR/SHA256SUMS" || die "failed to download $SUMS_URL"

CHECK_LINE=$(awk -v f="$ASSET" '{ name=$2; sub(/^\*/, "", name); if (name == f) { print; exit } }' "$TMP_DIR/SHA256SUMS")
[ -n "$CHECK_LINE" ] || die "no checksum entry for $ASSET in SHA256SUMS"

if command -v sha256sum >/dev/null 2>&1; then
  ( cd "$TMP_DIR" && printf '%s\n' "$CHECK_LINE" | sha256sum -c - >/dev/null ) \
    || die "SHA-256 checksum verification failed for $ASSET"
elif command -v shasum >/dev/null 2>&1; then
  ( cd "$TMP_DIR" && printf '%s\n' "$CHECK_LINE" | shasum -a 256 -c - >/dev/null ) \
    || die "SHA-256 checksum verification failed for $ASSET"
elif command -v openssl >/dev/null 2>&1; then
  ACTUAL_HASH=$(openssl dgst -sha256 "$TMP_DIR/$ASSET" | awk '{print $NF}')
  EXPECTED_HASH=$(printf '%s\n' "$CHECK_LINE" | awk '{print $1}')
  [ "$ACTUAL_HASH" = "$EXPECTED_HASH" ] || die "SHA-256 checksum verification failed for $ASSET"
else
  die "no SHA-256 verification tool found (need sha256sum, shasum, or openssl)"
fi

EXTRACT_DIR="$TMP_DIR/extract"
mkdir -p "$EXTRACT_DIR"
tar -xzf "$TMP_DIR/$ASSET" -C "$EXTRACT_DIR" || die "failed to extract $ASSET"
EXTRACTED="$EXTRACT_DIR/$BIN_NAME"
[ -f "$EXTRACTED" ] || die "archive $ASSET did not contain $BIN_NAME"
chmod +x "$EXTRACTED"

mkdir -p "$INSTALL_DIR" || die "failed to create install directory: $INSTALL_DIR"
if command -v install >/dev/null 2>&1; then
  install -m 0755 "$EXTRACTED" "$DEST" || die "failed to install binary to $DEST"
else
  cp "$EXTRACTED" "$DEST" || die "failed to copy binary to $DEST"
  chmod 0755 "$DEST" || die "failed to mark $DEST executable"
fi

if INSTALLED_VERSION=$("$DEST" --version 2>/dev/null); then
  echo "Installed harness-bridge $INSTALLED_VERSION to $DEST"
else
  echo "Installed harness-bridge to $DEST (could not run '$DEST --version' to confirm the installed version)"
fi

case ":${PATH:-}:" in
  *":$INSTALL_DIR:"*) ;;
  *)
    echo ""
    echo "Note: $INSTALL_DIR is not on your PATH. To run '$BIN_NAME' from any shell:"
    echo "  export PATH=\"$INSTALL_DIR:\$PATH\""
    ;;
esac
