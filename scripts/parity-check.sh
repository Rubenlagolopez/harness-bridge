#!/bin/sh
# Parity check: convert the claude-code fixture to every target with both the
# Node/tsx CLI and a standalone binary; target trees and reports must match.
# Usage: sh scripts/parity-check.sh <binary> [repo-root]
# Repo root defaults to $PWD; the binary may be relative to $PWD or absolute.
set -eu

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "usage: $0 <binary> [repo-root]" >&2
  exit 2
fi

BIN=$1
ROOT=${2:-$PWD}

case "$BIN" in
  /*) ;;
  *) BIN="$(pwd)/$BIN" ;;
esac

if [ ! -x "$BIN" ]; then
  echo "parity FAIL: binary is missing or not executable: $BIN" >&2
  exit 1
fi
if [ ! -d "$ROOT" ]; then
  echo "parity FAIL: repo root is not a directory: $ROOT" >&2
  exit 1
fi
ROOT=$(cd "$ROOT" && pwd)
FIXTURE="$ROOT/test/fixtures/claude-code"
if [ ! -d "$FIXTURE" ] || [ ! -f "$ROOT/src/cli.ts" ]; then
  echo "parity FAIL: repo root looks wrong (missing src/cli.ts or test/fixtures/claude-code): $ROOT" >&2
  exit 1
fi

TMP=$(mktemp -d "${TMPDIR:-/tmp}/hb-parity.XXXXXX")
cleanup() {
  rm -rf "$TMP"
}
trap cleanup 0 1 2 15

if ! "$BIN" list --json > "$TMP/list.json" 2> "$TMP/list.err"; then
  if [ -s "$TMP/list.err" ]; then cat "$TMP/list.err" >&2; fi
  echo "parity FAIL: could not run '$BIN list --json'" >&2
  exit 1
fi

TARGETS=$(sed -n 's/^[[:space:]]*"id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$TMP/list.json" | tr -d '\r')
if [ -z "$TARGETS" ]; then
  echo "parity FAIL: could not extract target ids from list --json" >&2
  exit 1
fi

# Identical relative layouts so reports containing "Source:" / "Output:" match.
mkdir -p "$TMP/node/proj" "$TMP/bin/proj"
cp -R "$FIXTURE" "$TMP/node/proj/src"
cp -R "$FIXTURE" "$TMP/bin/proj/src"

TARGET_COUNT=0
FAILED=0

for target in $TARGETS; do
  TARGET_COUNT=$((TARGET_COUNT + 1))

  node_status=0
  (
    cd "$TMP/node/proj" &&
      npx --prefix "$ROOT" --no-install tsx "$ROOT/src/cli.ts" convert \
        --from claude-code --to "$target" --src src --out "out-$target" --report "report-$target.md"
  ) > "$TMP/node-$target.stdout" 2> "$TMP/node-$target.stderr" || node_status=$?

  bin_status=0
  (
    cd "$TMP/bin/proj" &&
      "$BIN" convert --from claude-code --to "$target" --src src --out "out-$target" --report "report-$target.md"
  ) > "$TMP/bin-$target.stdout" 2> "$TMP/bin-$target.stderr" || bin_status=$?

  msg=""
  if [ "$node_status" -ne 0 ] || [ "$bin_status" -ne 0 ]; then
    msg="conversion failed (node exit $node_status, bin exit $bin_status)"
  elif ! diff -r "$TMP/node/proj/out-$target" "$TMP/bin/proj/out-$target" > "$TMP/diff-$target.txt" 2>&1; then
    msg="output tree differs"
  elif ! diff "$TMP/node/proj/report-$target.md" "$TMP/bin/proj/report-$target.md" > "$TMP/rdiff-$target.txt" 2>&1; then
    msg="markdown report differs"
  fi

  if [ -z "$msg" ]; then
    echo "OK   $target"
  else
    FAILED=1
    echo "DIFF $target: $msg"
    if [ -s "$TMP/node-$target.stderr" ]; then
      echo "  node stderr:"
      sed -n '1,20p' "$TMP/node-$target.stderr"
    fi
    if [ -s "$TMP/bin-$target.stderr" ]; then
      echo "  bin stderr:"
      sed -n '1,20p' "$TMP/bin-$target.stderr"
    fi
    if [ -f "$TMP/diff-$target.txt" ]; then
      sed -n '1,40p' "$TMP/diff-$target.txt"
    fi
    if [ -f "$TMP/rdiff-$target.txt" ]; then
      sed -n '1,40p' "$TMP/rdiff-$target.txt"
    fi
  fi
done

if [ "$FAILED" -ne 0 ]; then
  echo "parity FAIL: differences found across $TARGET_COUNT target(s)" >&2
  exit 1
fi

echo "parity OK: $TARGET_COUNT targets identical (binary vs tsx)"
