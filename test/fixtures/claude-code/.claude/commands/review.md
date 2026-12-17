---
description: Review the current diff for bugs
argument-hint: "[focus]"
allowed-tools: Bash(git diff *) Read Grep
disable-model-invocation: true
model: sonnet
---

Review $ARGUMENTS with focus on $ARGUMENTS[0].

Run the diff first:

!`git diff --stat`

Inspect @src/index.ts if it changed.
