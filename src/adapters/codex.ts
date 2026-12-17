/** TODO: implement Codex adapter (docs/research-final/codex.md). Stub for phase 1. */
import { createStubAdapter } from './stub.js';

export const codexAdapter = createStubAdapter({
  id: 'codex',
  displayName: 'Codex',
  detectPaths: ['.codex'],
});

export default codexAdapter;
