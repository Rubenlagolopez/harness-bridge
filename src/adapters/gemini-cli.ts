/** TODO: implement Gemini CLI adapter (docs/research-final/gemini-cli.md). Stub for phase 1. */
import { createStubAdapter } from './stub.js';

export const geminiCliAdapter = createStubAdapter({
  id: 'gemini-cli',
  displayName: 'Gemini CLI',
  detectPaths: ['GEMINI.md', '.gemini'],
});

export default geminiCliAdapter;
