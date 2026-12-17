/** TODO: implement Aider adapter (docs/research-final/aider.md). Stub for phase 1. */
import { createStubAdapter } from './stub.js';

export const aiderAdapter = createStubAdapter({
  id: 'aider',
  displayName: 'Aider',
  detectPaths: ['.aider.conf.yml', 'CONVENTIONS.md'],
});

export default aiderAdapter;
