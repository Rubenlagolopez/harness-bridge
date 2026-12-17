/** TODO: implement Roo Code adapter (docs/research-final/roo-code.md). Stub for phase 1. */
import { createStubAdapter } from './stub.js';

export const rooCodeAdapter = createStubAdapter({
  id: 'roo-code',
  displayName: 'Roo Code (archived)',
  detectPaths: ['.roo', '.roomodes'],
});

export default rooCodeAdapter;
