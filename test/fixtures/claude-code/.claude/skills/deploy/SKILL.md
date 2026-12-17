---
name: deploy
description: Deploy the service to a target environment. Use when the user asks to deploy or roll back a release.
argument-hint: "[environment]"
disable-model-invocation: true
allowed-tools: Bash(git status) Bash(npm run build) Read
context: fork
agent: general-purpose
license: Apache-2.0
compatibility: Requires Node 24 and network access to the deploy API
metadata:
  owner: platform-team
  version: "1.2"
---

# Deploy workflow

Deploy $ARGUMENTS to the requested environment.

1. Check the working tree with $0 (arguments: $ARGUMENTS[0]).
2. Inspect the current status:

   !`git status --short`

3. Follow the checklist in @references/runbook.md.
4. Run `bash scripts/deploy.sh`.
