/** TODO: implement Windsurf/Devin adapter (docs/research-final/windsurf.md). Stub for phase 1. */
import { createStubAdapter } from './stub.js';

export const windsurfAdapter = createStubAdapter({
  id: 'windsurf',
  displayName: 'Windsurf / Devin Desktop',
  detectPaths: ['.devin', '.windsurf', '.windsurfrules'],
});

export default windsurfAdapter;
