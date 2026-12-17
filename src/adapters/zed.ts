/** TODO: implement Zed adapter (docs/research-final/zed.md). Stub for phase 1. */
import { createStubAdapter } from './stub.js';

export const zedAdapter = createStubAdapter({
  id: 'zed',
  displayName: 'Zed',
  detectPaths: ['.zed', '.rules'],
});

export default zedAdapter;
