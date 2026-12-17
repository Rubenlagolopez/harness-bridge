/** TODO: implement GitHub Copilot adapter (docs/research-final/github-copilot.md). Stub for phase 1. */
import { createStubAdapter } from './stub.js';

export const copilotAdapter = createStubAdapter({
  id: 'copilot',
  displayName: 'GitHub Copilot',
  detectPaths: [
    '.github/copilot-instructions.md',
    '.github/instructions',
    '.github/prompts',
    '.github/agents',
    '.github/skills',
    '.github/hooks',
  ],
});

export default copilotAdapter;
