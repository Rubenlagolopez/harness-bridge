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
- **Intermediate diagnostics are not carried into the next conversion.** Each
  CLI run prints only its own source-read + plan diagnostics. When chaining,
  keep the reports from every step to see where an item was lost or changed.
- **Same-harness steps are safe.** If `B` supports the artifact natively it
  round-trips (including extras), so `A -> B -> A` keeps everything `A -> B`
  could express.

Recommendation: convert directly from the original source to the final target
whenever possible; use an intermediate harness only when you need its format
and review each step's loss report.
