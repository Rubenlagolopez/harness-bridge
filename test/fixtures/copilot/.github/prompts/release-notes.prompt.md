---
description: Generate release notes for a version
argument-hint: "[version]"
agent: agent
model: gpt-5
tools: ['read', 'search']
---

Prepare release notes for ${input:version}. Inspect the diff since the previous tag, summarize user-visible changes, and mention ${selection} when a selection is active.
