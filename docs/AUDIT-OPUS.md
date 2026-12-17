# Independent audit (Opus) of the DeepSeek-built harness-bridge

- **Date:** 2026-12-17
- **Revision audited:** `3a9c408` (clean tree)
- **Auditor:** Claude Opus 5.5. This is the independent review that the earlier
  Opus subagent couldn't finish because of a usage limit. `docs/AUDIT.md` was
  written by the same model family that built the code.
- **Method:** I probed the compiled binary directly, re-read selected code
  paths, converted the fixtures to every target, checked research claims
  against the live docs, and measured performance, size and the pipeline. I
  did not re-read all 19.9k adapter lines line by line.

## Verdict

The DeepSeek work is good overall:
- The research is accurate.
- The architecture is sound and the code is strictly typed.
- The test suite is large and mostly meaningful: 779 tests.
- The Docker/Bun pipeline works end to end.

But I found **one critical security hole** in the shipped binary and **one
silent-loss bug** that contradicts the earlier audit's "no silent loss found"
claim. Maintainability is the main optimization target: the adapters
copy-paste the same helpers more than ten times each. Runtime performance is
not a concern.

## Findings

| ID | Sev | Area | Finding | Evidence |
|---|---|---|---|---|
| O-01 | **Critical** | Binary security | Compiled binaries auto-load `bunfig.toml` and `.env` from the **current working directory**. A repo containing `bunfig.toml` with `preload = ["./evil.js"]` gets its own code executed as soon as a user runs `harness-bridge` inside it (even `--version`). The tool is designed to be run inside other people's repos. | Repro in `/tmp/claude-1001/bunfig-test`: the binary printed `PWNED: preload executed from untrusted repo`. Rebuilt with `--no-compile-autoload-bunfig --no-compile-autoload-dotenv`: no execution. `scripts/build-binaries.sh` passes neither flag. |
| O-02 | High | Conversion | **Silent semantic loss:** Claude Code → OpenCode **skills** keep `$ARGUMENTS`, `$1` and `` !`cmd` `` literally, with no diagnostic. OpenCode only expands these in *commands*, not in skills (`docs/research-final/opencode.md:883`). The skill looks valid but behaves differently. The matrix test can't catch this because it only checks that items are present. | `convert --from claude-code --to opencode --kinds skills`: 3 literal placeholder lines in `deploy/SKILL.md` and only 1 placeholder diagnostic (the `@file` one). Every other target either converts or diagnoses all tokens. |
| O-03 | Medium | Conversion | Kiro skills: 2 placeholder lines are kept with only partial diagnostics. Research says skill substitution is **Kiro CLI-only**, so the IDE gets the literal tokens; this needs at least a "CLI-only" lossy note. | same probe: `kiro: literal-placeholder-lines=2 placeholder-diags=3` |
| O-04 | High | Conversion | Earlier audit item F-01 (skill `paths` missing from the shared IR) is **still open**. It is the only high-severity item from that audit not yet addressed. | `src/ir/types.ts` `Skill` has no `paths` |
| O-05 | Medium | CI | Every CI job rebuilds the Bun `build` stage from scratch on its own runner, so all 6 targets are cross-compiled **3 times** (`bins`, `test-binary`, `smoke-linux`). There is no cross-runner build cache, and BuildKit cache mounts don't persist across runners. | `.github/workflows/ci.yml`: no `cache-from/cache-to`; the `test-binary`/`smoke` stages `COPY --from=build`, which builds every target |
| O-06 | Medium | Release | `release.yml` publishes the macOS and Windows binaries **without the native smoke checks** that `ci.yml` has. It runs `make ci` on Linux only, so a broken Darwin or Windows binary could ship. | `release.yml`: single ubuntu job |
| O-07 | Medium | Distribution | Release assets are uncompressed (90–116 MB each). xz compresses the Linux binary from 109.8 MB to **39.2 MB (−64%)**, and gzip -9 to 51.3 MB. | measured |
| O-08 | Medium | Maintainability | Helpers are copy-pasted into each adapter instead of shared from `common.ts`: `filesMapPut` ×14, `safeRelFile` ×13, `copyPlainObject` ×13, `firstNonEmptyLine` ×9, `readSkills` ×13, `readMcp` ×10, `readCommands` ×9. `safeRelFile` is security-relevant, and 13 copies can drift apart (spot-checked copies are identical today). Adapters are 1.0–1.77k lines each. | `grep -rhoE "function [a-zA-Z]+" src/adapters` |
| O-09 | Low | Tooling | There are three parallel entry points that can drift apart: `Makefile`, `scripts/docker.sh` and `docker-compose.yml`. | the files |
| O-10 | Low | Supply chain | Image digests are recorded only in comments; the `ARG`s pin tags only. | `docker/Dockerfile:22-29` |
| O-11 | Low | Test coverage | `scripts/smoke-binary.ps1` has never been executed. It could be run locally with the `mcr.microsoft.com/powershell` image against the Linux binary before relying on Windows CI. | earlier subagent report |
| O-12 | Low | Tests | Two smaller test issues: `matrix.test.ts` defines the hook matcher predicate twice (`hookMatchesFor` and an inline copy), and `diagCovers` uses substring matching (earlier audit item F-12, still open). | `test/matrix.test.ts:32-40, 88-93` |
| O-13 | Info | Docs accuracy | `docs/AUDIT.md` names its auditor as "DeepSeek V4.1 Flash", but the subagents ran on `nan/deepseek-v4-flash` (V4, not 4.1). | `docs/AUDIT.md` header |

## What I confirmed as correct

- **Research:** the claims I spot-checked against the live docs are correct:
  - Gemini CLI `.gemini/agents/*.md`, plus `.gemini/skills` with the `.agents/skills` alias;
  - Copilot CLI `.mcp.json`, `.github/mcp.json` and `~/.copilot/mcp-config.json`;
  - plus everything `docs/AUDIT.md` re-checked (Claude `$0` indexing, the OpenCode V2 schema, Copilot hook semantics, Codex agents and hooks, Cursor/Grok, Roo archived, Windsurf → Devin).
- **Performance is not a bottleneck:**

  | Measurement | Result |
  |---|---|
  | Binary startup | ~10–20 ms, 37 MB RSS |
  | Converting one fixture to 5 targets | 50 ms, 64 MB RSS |
  | Full test suite | ~14 s |
  | Bun `--bytecode` | +3.6 MB, no measurable startup gain, so **not recommended** |

- **Pipeline:** `sh scripts/docker.sh ci` is green; outputs from `tsx` and the binary are identical for all 14 targets; writes are confined to `--out`, with no root-owned files.

## Assessment of the DeepSeek process

- **Strengths:**
  - The two-model research with a reconciliation step held up well.
  - Fixtures are realistic, and the adversarial, idempotence and secret tests are substantive.
  - The earlier self-audit found and fixed real bugs.
- **Weaknesses:**
  - Its checks confirm that items are present in the output, not that they still mean the same thing (O-02).
  - The pipeline phase didn't threat-model the runtime it chose (O-01).
  - Shared code was not refactored as adapters were added in parallel (O-08).
  - The reconciliation and the self-audit were done by the same model family that did the research.

The optimization plan is in `/home/docker/.opencode/plan/harness-bridge/01-optimization-plan.md`.
