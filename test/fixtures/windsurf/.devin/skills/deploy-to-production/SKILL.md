---
name: deploy-to-production
description: Guides the deployment process to production with safety checks
argument-hint: "[environment]"
allowed-tools:
  - read
  - exec
  - mcp__github__create_issue
triggers: [user, model]
---

## Pre-deployment Checklist
1. Run all tests
2. Check for uncommitted changes
3. Verify environment variables

See [deployment-checklist.md](deployment-checklist.md) for the full checklist.
