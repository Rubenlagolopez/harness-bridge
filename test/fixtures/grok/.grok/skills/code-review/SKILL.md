---
name: code-review
description: Review changes for correctness and regressions.
when-to-use: When the user asks for a code review or before committing.
paths: "src/**/*.ts, src/**/*.tsx"
allowed-tools:
  - Bash(git diff *)
  - Read
disable-model-invocation: false
license: MIT
compatibility: Requires git
metadata:
  owner: quality-team
---

# Code review

1. Inspect the diff for correctness and regressions.
2. Check that new behavior has tests.
3. Report findings with file and line references.
