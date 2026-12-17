---
description: Reviews changes for correctness and regressions
mode: subagent
model: anthropic/claude-sonnet-5-5#high
permissions:
  - action: edit
    resource: "*"
    effect: deny
  - action: shell
    resource: "*"
    effect: deny
steps: 6
hidden: false
color: "#00aaff"
---

Review the current changes. List findings in severity order with file and line references.
