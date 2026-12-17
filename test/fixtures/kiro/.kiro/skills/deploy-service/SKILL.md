---
name: deploy-service
description: Deploy a service to the requested environment using the release pipeline.
license: Apache-2.0
compatibility: Requires pnpm and access to the deployment CLI
metadata:
  owner: platform-team
  version: "1.0"
---

# Deploy Service

Deploy $ARGUMENTS to the ${1} environment.

```bash
# Literal placeholder example in a code block: $ARGUMENTS and ${1}
echo "deploy $ARGUMENTS"
```
