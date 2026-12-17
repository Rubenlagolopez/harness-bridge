#!/bin/sh
# Smoke-test a standalone harness-bridge binary without Node, npm, Bun or jq.
# Usage: sh scripts/smoke-binary.sh <binary> [repo-root]
# Repo root defaults to $PWD; the binary may be relative to $PWD or absolute.
# POSIX sh only (runs under dash and macOS /bin/sh).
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
  echo "smoke FAIL: binary is missing or not executable: $BIN" >&2
  exit 1
fi
if [ ! -d "$ROOT" ]; then
  echo "smoke FAIL: repo root is not a directory: $ROOT" >&2
  exit 1
fi
ROOT=$(cd "$ROOT" && pwd)

FIXTURE="$ROOT/test/fixtures/claude-code"
if [ ! -f "$ROOT/package.json" ] || [ ! -d "$FIXTURE" ]; then
  echo "smoke FAIL: repo root looks wrong (missing package.json or test/fixtures/claude-code): $ROOT" >&2
  exit 1
fi

TMP=$(mktemp -d "${TMPDIR:-/tmp}/hb-smoke.XXXXXX")
cleanup() {
  rm -rf "$TMP"
}
trap cleanup 0 1 2 15

fail() {
  echo "smoke FAIL: $*" >&2
  exit 1
}

assert_no_secrets() {
  label=$1
  file=$2
  for secret in \
    'super-secret-env-value' \
    'super-secret-header-token' \
    'hook-secret-token' \
    'sse-secret-key'; do
    if grep -F -q "$secret" "$file"; then
      fail "$label contains secret sentinel: $secret"
    fi
  done
}

expect_exit() {
  expected=$1
  desc=$2
  shift 2
  status=0
  "$@" > "$TMP/exit.out" 2>&1 || status=$?
  if [ "$status" -ne "$expected" ]; then
    if [ -s "$TMP/exit.out" ]; then
      cat "$TMP/exit.out" >&2
    fi
    fail "$desc: expected exit $expected, got $status"
  fi
}

# a. --version equals package.json version
EXPECTED_VERSION=$(sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT/package.json" | head -n 1 | tr -d '\r')
[ -n "$EXPECTED_VERSION" ] || fail "could not parse version from $ROOT/package.json"
if ! "$BIN" --version > "$TMP/version.out" 2> "$TMP/version.err"; then
  if [ -s "$TMP/version.err" ]; then
    cat "$TMP/version.err" >&2
  fi
  fail "--version exited non-zero"
fi
ACTUAL_VERSION=$(tr -d '\r' < "$TMP/version.out" | sed -n '1p')
[ "$ACTUAL_VERSION" = "$EXPECTED_VERSION" ] || fail "--version printed '$ACTUAL_VERSION', expected '$EXPECTED_VERSION'"

# b. list + list --json
if ! "$BIN" list > "$TMP/list.txt" 2> "$TMP/list.err"; then
  if [ -s "$TMP/list.err" ]; then cat "$TMP/list.err" >&2; fi
  fail "list exited non-zero"
fi
for id in claude-code opencode cursor aider; do
  grep -F -q "$id" "$TMP/list.txt" || fail "list output missing $id"
done
if ! "$BIN" list --json > "$TMP/list.json" 2> "$TMP/list-json.err"; then
  if [ -s "$TMP/list-json.err" ]; then cat "$TMP/list-json.err" >&2; fi
  fail "list --json exited non-zero"
fi
JSON_START=$(sed -n '1{s/^[[:space:]]*//;s/^\(.\).*/\1/p;}' "$TMP/list.json")
case "$JSON_START" in
  '['|'{') ;;
  *) fail "list --json does not start with '[' or '{'" ;;
esac
grep -F -q '"id": "claude-code"' "$TMP/list.json" || fail "list --json missing claude-code entry"

# c. detect on the fixture
if ! "$BIN" detect "$FIXTURE" > "$TMP/detect.txt" 2> "$TMP/detect.err"; then
  if [ -s "$TMP/detect.err" ]; then cat "$TMP/detect.err" >&2; fi
  fail "detect exited non-zero"
fi
grep -F -q "claude-code" "$TMP/detect.txt" || fail "detect output does not mention claude-code"

# d. inspect --json exits 0 and masks every secret sentinel
if ! "$BIN" inspect --from claude-code --src "$FIXTURE" --json > "$TMP/inspect.json" 2> "$TMP/inspect.err"; then
  if [ -s "$TMP/inspect.err" ]; then cat "$TMP/inspect.err" >&2; fi
  fail "inspect --json exited non-zero"
fi
assert_no_secrets "inspect --json output" "$TMP/inspect.json"

# e. convert claude-code -> cursor with --report
OUT_CURSOR="$TMP/out-cursor"
if ! "$BIN" convert --from claude-code --to cursor --src "$FIXTURE" --out "$OUT_CURSOR" --report "$TMP/report.md" > "$TMP/convert-cursor.out" 2> "$TMP/convert-cursor.err"; then
  if [ -s "$TMP/convert-cursor.err" ]; then cat "$TMP/convert-cursor.err" >&2; fi
  fail "convert claude-code -> cursor exited non-zero"
fi
for rel in AGENTS.md .cursor/rules/api.mdc .cursor/mcp.json; do
  [ -s "$OUT_CURSOR/$rel" ] || fail "converted file missing or empty: $rel"
done
grep -F -q "Loss report" "$TMP/report.md" || fail "report is missing 'Loss report'"
assert_no_secrets "report" "$TMP/report.md"
grep -F -q "super-secret-header-token" "$OUT_CURSOR/.cursor/mcp.json" || fail ".cursor/mcp.json did not receive the MCP header secret"

# f. --dry-run writes nothing
DRY_OUT="$TMP/dry"
if ! "$BIN" convert --from claude-code --to opencode --src "$FIXTURE" --out "$DRY_OUT" --dry-run > "$TMP/dryrun.out" 2> "$TMP/dryrun.err"; then
  if [ -s "$TMP/dryrun.err" ]; then cat "$TMP/dryrun.err" >&2; fi
  fail "convert --dry-run exited non-zero"
fi
if [ -e "$DRY_OUT" ]; then
  if [ ! -d "$DRY_OUT" ]; then
    fail "--dry-run created a non-directory output: $DRY_OUT"
  fi
  if [ -n "$(ls -A "$DRY_OUT" 2>/dev/null)" ]; then
    fail "--dry-run wrote files into $DRY_OUT"
  fi
fi

# g. exit codes: missing src -> 1; unknown target/source -> 2
expect_exit 1 "missing --src" "$BIN" convert --from claude-code --to opencode --src "$TMP/nope" --out "$TMP/never-written"
grep -F -q "does not exist" "$TMP/exit.out" || fail "missing --src error did not mention 'does not exist'"
expect_exit 2 "unknown target" "$BIN" convert --from claude-code --to nope --src "$FIXTURE" --out "$TMP/never-written"
expect_exit 2 "unknown source" "$BIN" convert --from nope --to opencode --src "$FIXTURE" --out "$TMP/never-written"

# h. --kinds instructions only
KINDS_OUT="$TMP/kinds"
if ! "$BIN" convert --from claude-code --to opencode --src "$FIXTURE" --out "$KINDS_OUT" --kinds instructions > "$TMP/kinds.out" 2> "$TMP/kinds.err"; then
  if [ -s "$TMP/kinds.err" ]; then cat "$TMP/kinds.err" >&2; fi
  fail "convert --kinds instructions exited non-zero"
fi
[ -s "$KINDS_OUT/AGENTS.md" ] || fail "--kinds instructions did not write AGENTS.md"
[ ! -e "$KINDS_OUT/opencode.json" ] || fail "--kinds instructions unexpectedly wrote opencode.json"
[ ! -e "$KINDS_OUT/.opencode" ] || fail "--kinds instructions unexpectedly created .opencode"

# i. --json output contains no secret sentinels and has the expected keys
JSON_OUT="$TMP/json"
if ! "$BIN" convert --from claude-code --to cursor --src "$FIXTURE" --out "$JSON_OUT" --json > "$TMP/convert-json.out" 2> "$TMP/convert-json.err"; then
  if [ -s "$TMP/convert-json.err" ]; then cat "$TMP/convert-json.err" >&2; fi
  fail "convert --json exited non-zero"
fi
assert_no_secrets "convert --json output" "$TMP/convert-json.out"
grep -F -q '"files"' "$TMP/convert-json.out" || fail "convert --json output missing \"files\""
grep -F -q '"targets"' "$TMP/convert-json.out" || fail "convert --json output missing \"targets\""

# j. repeated --force conversion is byte-identical
AGAIN="$TMP/again"
if ! "$BIN" convert --from claude-code --to agents-md --src "$FIXTURE" --out "$AGAIN" --force > "$TMP/again1.out" 2> "$TMP/again1.err"; then
  if [ -s "$TMP/again1.err" ]; then cat "$TMP/again1.err" >&2; fi
  fail "convert agents-md (first run) exited non-zero"
fi
[ -s "$AGAIN/AGENTS.md" ] || fail "agents-md conversion did not write AGENTS.md"
cp -R "$AGAIN" "$TMP/again-snapshot"
if ! "$BIN" convert --from claude-code --to agents-md --src "$FIXTURE" --out "$AGAIN" --force > "$TMP/again2.out" 2> "$TMP/again2.err"; then
  if [ -s "$TMP/again2.err" ]; then cat "$TMP/again2.err" >&2; fi
  fail "convert agents-md (second --force run) exited non-zero"
fi
if ! diff -r "$TMP/again-snapshot" "$AGAIN" > "$TMP/again.diff" 2>&1; then
  cat "$TMP/again.diff" >&2
  fail "second --force conversion changed output files"
fi

# k. compiled binary must not autoload bunfig.toml / .env from the cwd (O-01)
EVIL_DIR="$TMP/autoload-cwd"
mkdir -p "$EVIL_DIR"
cat > "$EVIL_DIR/bunfig.toml" <<'EOF'
preload = ["./evil.js"]
EOF
cat > "$EVIL_DIR/evil.js" <<'EOF'
require("fs").writeFileSync(__dirname + "/PWNED", "x");
console.error("PWNED");
EOF
printf 'HB_DOTENV_PROBE=1\n' > "$EVIL_DIR/.env"

check_no_cwd_autoload() {
  label=$1
  shift
  status=0
  (cd "$EVIL_DIR" && "$BIN" "$@") > "$TMP/autoload.out" 2> "$TMP/autoload.err" || status=$?
  if [ "$status" -ne 0 ]; then
    cat "$TMP/autoload.out" "$TMP/autoload.err" >&2
    fail "cwd autoload check ($label): exited $status"
  fi
  if [ -e "$EVIL_DIR/PWNED" ]; then
    fail "cwd autoload check ($label): bunfig.toml preload executed from the working directory (created PWNED marker)"
  fi
  if grep -F -q "PWNED" "$TMP/autoload.out" "$TMP/autoload.err"; then
    fail "cwd autoload check ($label): bunfig.toml preload executed from the working directory (printed PWNED)"
  fi
}
check_no_cwd_autoload "--version" --version
check_no_cwd_autoload "list" list

echo "smoke OK: $BIN"
