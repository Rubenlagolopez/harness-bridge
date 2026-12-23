/**
 * What the research documents about the files of every harness.
 *
 * Everything in this folder comes from `docs/research-final/`, and each rule
 * names the line it comes from; `test/unit/validate.test.ts` checks that the
 * line mentions the key.  Files without a schema (instructions, Starlark
 * `.rules`, hook scripts, workflows) have no rule.
 */

import type { HarnessId } from '../../ir/types.js';
import type { FileRule } from '../schema.js';
import { aiderFiles } from './aider.js';
import { claudeCodeFiles } from './claude-code.js';
import { clineFiles } from './cline.js';
import { codexFiles } from './codex.js';
import { copilotFiles } from './copilot.js';
import { cursorFiles, grokFiles } from './cursor.js';
import { geminiCliFiles } from './gemini-cli.js';
import { kiroFiles } from './kiro.js';
import { opencodeFiles } from './opencode.js';
import { rooCodeFiles } from './roo-code.js';
import { agentsMdFiles } from './standards.js';
import { windsurfFiles } from './windsurf.js';
import { zedFiles } from './zed.js';

export const FILE_RULES: Record<HarnessId, readonly FileRule[]> = {
  'claude-code': claudeCodeFiles,
  opencode: opencodeFiles,
  codex: codexFiles,
  'gemini-cli': geminiCliFiles,
  copilot: copilotFiles,
  cursor: cursorFiles,
  grok: grokFiles,
  windsurf: windsurfFiles,
  cline: clineFiles,
  kiro: kiroFiles,
  'roo-code': rooCodeFiles,
  zed: zedFiles,
  aider: aiderFiles,
  'agents-md': agentsMdFiles,
};
