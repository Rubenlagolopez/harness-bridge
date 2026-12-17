# API package instructions

- Validate every request body before it reaches the service layer.
- Keep route handlers thin; put business logic in `src/services/`.
