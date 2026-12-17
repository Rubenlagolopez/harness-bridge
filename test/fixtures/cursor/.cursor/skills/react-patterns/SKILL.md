---
name: react-patterns
description: Conventions for writing React components in this codebase.
paths:
  - "**/*.tsx"
  - "packages/ui/**/*.ts"
icon: code
color: blue
metadata:
  owner: ui-team
  version: "1.0"
---

# React component patterns

- Prefer function components with hooks.
- Keep state close to where it is used.
- Extract reusable logic into `hooks/`.
