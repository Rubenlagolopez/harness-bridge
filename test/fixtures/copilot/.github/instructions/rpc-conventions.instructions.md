---
description: RPC service conventions and patterns for the backend
---
# RPC services

- Define each service in its own file under `src/services/`.
- Always validate inputs at the service boundary before passing data to internal functions.
- Return structured error objects with a `code` and `message` field, never throw raw strings.
