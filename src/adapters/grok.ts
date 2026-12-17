/** TODO: implement Grok (Cursor Terminal UI) adapter (docs/research-final/cursor.md). Stub for phase 1. */
import { createStubAdapter } from './stub.js';

export const grokAdapter = createStubAdapter({
  id: 'grok',
  displayName: 'Grok (Cursor Terminal UI)',
  detectPaths: ['.grok'],
});

export default grokAdapter;
