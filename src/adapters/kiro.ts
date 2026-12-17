/** TODO: implement Kiro adapter (docs/research-final/kiro.md). Stub for phase 1. */
import { createStubAdapter } from './stub.js';

export const kiroAdapter = createStubAdapter({
  id: 'kiro',
  displayName: 'Kiro',
  detectPaths: ['.kiro'],
});

export default kiroAdapter;
