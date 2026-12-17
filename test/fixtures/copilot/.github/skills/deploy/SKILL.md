---
name: deploy
description: Deploy the service to a target environment. Use when the user asks to deploy or roll back a release.
argument-hint: "[environment]"
user-invocable: true
context: fork
disable-model-invocation: true
allowed-tools: shell read
license: Apache-2.0
---

# Deploy workflow

Deploy the service to the requested environment.

1. Check the working tree with `git status --short`.
2. Follow the checklist in `references/runbook.md`.
3. Run `bash scripts/deploy.sh`.
