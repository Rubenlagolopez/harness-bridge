# Chained conversions (`A -> B -> C`) vs direct (`A -> C`)

harness-bridge converts every source through the canonical IR and writes only
what the target can express. A chained conversion runs two separate
conversions (`A -> B`, then `B -> C`), so the second step only sees what the
intermediate harness `B` could represent on disk. Losses compound and cannot be
recovered by a later step.

The chained-conversion test suite (`test/unit/chained.test.ts`) runs every
`claude-code -> B -> C` pair for all 14 adapters to verify that no pair crashes,
all planned JSON/TOML/YAML/Markdown files parse, and target re-reads are free of
parse errors.

## `--via`: both steps in one command

```sh
harness-bridge convert --from claude-code --via cursor --to opencode --dry-run
```

`--via` works in `convert` and `check`, can be repeated or take a list
(`--via cursor,grok`), and gives the same files as separate conversions. What it
adds:

- Every diagnostic carries its step: `warn/lossy (claude-code -> cursor) [...]`
  in text and Markdown, `stage` in JSON.
- A warning per artifact kind that does not come out of a step as that kind,
  for example everything but instructions with `--via aider`.
- Plain `--model-map` entries apply once, in the last step; `cursor:sonnet=...`
  applies when Cursor is in between.
- The files in between exist only in a private temporary directory (mode 0700)
  that is removed at the end, after an error and on Ctrl-C or `SIGTERM`. They
  can hold your secrets, and a process that is killed with `SIGKILL` cannot
  remove them.

A chain that converts a harness to itself (`A -> A -> B`) is a usage error.
`A -> B -> A` is allowed: it shows what survives in `B`.

## Observed differences (documented, not bugs)

- **Structured artifacts flattened by an intermediate harness stay flat.**
  Example: `claude-code -> aider -> opencode`. Aider has no native rules,
  skills, commands, agents, MCP, hooks or permissions, so it appends skills/
  commands/rules to `CONVENTIONS.md` as always-on sections and drops the rest
  (with diagnostics at the Aider step). OpenCode then reads just instruction
  files, so skills/commands/agents/MCP cannot reappear. Direct
  `claude-code -> opencode` keeps those structured artifacts.
- **Lossy placeholder fallbacks become literal text.** If `B` does not support
  a canonical placeholder (for example `{{FILE:...}}` in OpenCode/Kiro/Copilot
  skills), it is replaced with readable prose such as
  "the contents of `plan.md`". A later step cannot recognise that prose as a
  placeholder; direct `A -> C` can still map the original token if `C` supports
  it.
- **Approximations accumulate.** Rules converted to instruction sections by
  `B` are read as instructions by `C` (not rules). Commands converted to
  manual-only skills by `B` remain skills. Permissions approximated into
  another rule dialect may map differently again in `C`.
- **Separate runs do not know about each other.** Each CLI run prints only its
  own source-read + plan diagnostics. Use `--via`, or keep the reports from
  every step, to see where an item was lost or changed.
- **Same-harness steps are safe.** If `B` supports the artifact natively it
  round-trips (including extras), so `A -> B -> A` keeps everything `A -> B`
  could express.

Recommendation: convert directly from the original source to the final target
whenever possible; use an intermediate harness only when you need its format
and review each step's loss report.
