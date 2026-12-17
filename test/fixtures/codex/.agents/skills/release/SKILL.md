---
name: release
description: Prepare release notes and publish a version. Use when cutting a tagged release.
---

# Release workflow

1. Run `scripts/changelog.sh` to collect merged changes.
2. Follow the checklist in `references/policy.md`.
3. Publish the release only after CI is green.
