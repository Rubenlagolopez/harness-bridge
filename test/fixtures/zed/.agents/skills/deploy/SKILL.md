---
name: deploy
description: Deploy the current branch to production.
disable-model-invocation: true
---

# Deploy

1. Verify the branch is clean and tests pass.
2. Tag the release and push the tag.
3. Run `scripts/deploy.sh`.
