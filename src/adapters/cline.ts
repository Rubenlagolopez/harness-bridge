/** TODO: implement Cline adapter (docs/research-final/cline.md). Stub for phase 1. */
import { createStubAdapter } from './stub.js';

export const clineAdapter = createStubAdapter({
  id: 'cline',
  displayName: 'Cline',
  detectPaths: ['.clinerules', '.cline'],
});

export default clineAdapter;
