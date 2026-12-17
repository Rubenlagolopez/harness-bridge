import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { stringify as stringifyToml } from 'smol-toml';
import {
  claudeCodePlaceholders,
  openCodePlaceholders,
  type HarnessId,
} from '../../src/index.js';
import { codexPromptPlaceholders } from '../../src/adapters/codex.js';
import { copilotPromptPlaceholders } from '../../src/adapters/copilot.js';
import { geminiCliPlaceholders } from '../../src/adapters/gemini-cli.js';
import { kiroPlaceholders } from '../../src/adapters/kiro.js';
import { getAdapter } from '../../src/index.js';
import { makeTempDir, removeDir } from '../helpers.js';

describe('placeholder adversarial edge cases', () => {
  it('preserves tokens inside fenced code blocks for markdown codecs (gemini substitutes live)', () => {
    const claudeText = 'A $ARGUMENTS B $0\n```md\n$ARGUMENTS $0 !`cmd`\n```\nC $1';
    const claude = claudeCodePlaceholders.toCanonical(claudeText);
    expect(claude).toContain('A {{ARGS}} B {{ARG:1}}');
    expect(claude).toContain('```md\n$ARGUMENTS $0 !`cmd`\n```');
    expect(claude).toContain('C {{ARG:2}}');

    const ocText = 'A $ARGUMENTS B $1\n```md\n$ARGUMENTS $1 !`cmd`\n```\nC $2';
    const oc = openCodePlaceholders.toCanonical(ocText);
    expect(oc).toContain('A {{ARGS}} B {{ARG:1}}');
    expect(oc).toContain('```md\n$ARGUMENTS $1 !`cmd`\n```');
    expect(oc).toContain('C {{ARG:2}}');

    const kiroText = 'A $ARGUMENTS ${1}\n```\n$ARGUMENTS ${1} ${@}\n```\nB ${2}';
    const kiro = kiroPlaceholders.toCanonical(kiroText);
    expect(kiro).toContain('A {{ARGS}} {{ARG:1}}');
    expect(kiro).toContain('```\n$ARGUMENTS ${1} ${@}\n```');
    expect(kiro).toContain('B {{ARG:2}}');

    const codexText = 'A $ARGUMENTS $1\n```\n$ARGUMENTS $1 $TOPIC\n```\nB $TOPIC';
    const codex = codexPromptPlaceholders.toCanonical(codexText);
    expect(codex).toContain('A {{ARGS}} {{ARG:1}}');
    expect(codex).toContain('```\n$ARGUMENTS $1 $TOPIC\n```');
    expect(codex).toContain('B {{INPUT:TOPIC}}');

    const copilotText = 'A ${input:topic}\n```\n${input:topic}\n```\nB ${input:env}';
    const copilot = copilotPromptPlaceholders.toCanonical(copilotText);
    expect(copilot).toContain('A {{INPUT:topic}}');
    expect(copilot).toContain('```\n${input:topic}\n```');
    expect(copilot).toContain('B {{INPUT:env}}');

    // Gemini CLI runs !{...} / @{...} / {{args}} substitution even inside fences.
    const geminiText = 'A {{args}}\n```diff\n!{git diff --staged}\n```\nB @{plan.md}';
    const gemini = geminiCliPlaceholders.toCanonical(geminiText);
    expect(gemini).toContain('A {{ARGS}}');
    expect(gemini).toContain('```diff\n{{SHELL:git diff --staged}}\n```');
    expect(gemini).toContain('B {{FILE:plan.md}}');
  });

  it('converts live placeholders inside inline code spans consistently', () => {
    expect(claudeCodePlaceholders.toCanonical('Use `$ARGUMENTS` and `$0`')).toBe(
      'Use `{{ARGS}}` and `{{ARG:1}}`',
    );
    expect(openCodePlaceholders.toCanonical('Use `$ARGUMENTS` and `$1`')).toBe(
      'Use `{{ARGS}}` and `{{ARG:1}}`',
    );
    expect(kiroPlaceholders.toCanonical('Use `$ARGUMENTS` and `${1}`')).toBe(
      'Use `{{ARGS}}` and `{{ARG:1}}`',
    );
    expect(geminiCliPlaceholders.toCanonical('Use `{{args}}`')).toBe('Use `{{ARGS}}`');
    expect(copilotPromptPlaceholders.toCanonical('Use `${input:topic}`')).toBe('Use `{{INPUT:topic}}`');
  });

  it('handles adjacent tokens correctly', () => {
    expect(claudeCodePlaceholders.toCanonical('$ARGUMENTS$ARGUMENTS $0$1 $ARGUMENTS[0]$ARGUMENTS[1]')).toBe(
      '{{ARGS}}{{ARGS}} {{ARG:1}}{{ARG:2}} {{ARG:1}}{{ARG:2}}',
    );
    expect(openCodePlaceholders.toCanonical('$ARGUMENTS$ARGUMENTS $1$2')).toBe(
      '{{ARGS}}{{ARGS}} {{ARG:1}}{{ARG:2}}',
    );
    expect(kiroPlaceholders.toCanonical('${1}${2}$ARGUMENTS$ARGUMENTS ${@}${@}')).toBe(
      '{{ARG:1}}{{ARG:2}}{{ARGS}}{{ARGS}} {{ARGS}}{{ARGS}}',
    );
    expect(codexPromptPlaceholders.toCanonical('$ARGUMENTS$ARGUMENTS $1$2 $TOPIC$OTHER')).toBe(
      '{{ARGS}}{{ARGS}} {{ARG:1}}{{ARG:2}} {{INPUT:TOPIC}}{{INPUT:OTHER}}',
    );
    expect(geminiCliPlaceholders.toCanonical('{{args}}{{args}} !{a}!{b}')).toBe(
      '{{ARGS}}{{ARGS}} {{SHELL:a}}{{SHELL:b}}',
    );
    expect(copilotPromptPlaceholders.toCanonical('${input:a}${input:b}')).toBe('{{INPUT:a}}{{INPUT:b}}');
  });

  it('does not rewrite placeholder-looking tokens inside words', () => {
    expect(claudeCodePlaceholders.toCanonical('foo$ARGUMENTS bar$1 baz$0 $ARGUMENTSsuffix')).toBe(
      'foo$ARGUMENTS bar$1 baz$0 $ARGUMENTSsuffix',
    );
    expect(openCodePlaceholders.toCanonical('foo$ARGUMENTS bar$1 $1suffix')).toBe(
      'foo$ARGUMENTS bar$1 $1suffix',
    );
    expect(kiroPlaceholders.toCanonical('foo$ARGUMENTS bar${1}')).toBe(
      'foo$ARGUMENTS bar${1}',
    );
    // Braces delimit Kiro positional tokens, so text after the closing brace is fine.
    expect(kiroPlaceholders.toCanonical('${1}suffix')).toBe('{{ARG:1}}suffix');
    expect(codexPromptPlaceholders.toCanonical('foo$ARGUMENTS bar$1 baz$TOPIC')).toBe(
      'foo$ARGUMENTS bar$1 baz$TOPIC',
    );
    expect(geminiCliPlaceholders.toCanonical('foo{{args}}bar')).toBe('foo{{args}}bar');
  });

  it('preserves escaped forms and even-backslash unescapes', () => {
    expect(claudeCodePlaceholders.toCanonical('\\$ARGUMENTS \\$1 \\$ARGUMENTS[0]')).toBe(
      '\\$ARGUMENTS \\$1 \\$ARGUMENTS[0]',
    );
    expect(claudeCodePlaceholders.toCanonical('\\\\$ARGUMENTS')).toBe('\\\\{{ARGS}}');
    expect(openCodePlaceholders.toCanonical('\\$ARGUMENTS \\$1')).toBe('\\$ARGUMENTS \\$1');
    expect(kiroPlaceholders.toCanonical('\\$ARGUMENTS \\${1} \\${@}')).toBe(
      '\\$ARGUMENTS \\${1} \\${@}',
    );
    expect(codexPromptPlaceholders.toCanonical('$$ARGUMENTS $$1 $$TOPIC')).toBe(
      '$ARGUMENTS $1 $TOPIC',
    );
    expect(geminiCliPlaceholders.toCanonical('\\{{args}}')).toBe('\\{{args}}');
    expect(copilotPromptPlaceholders.toCanonical('\\${input:topic}')).toBe('\\${input:topic}');
  });

  it('does not mangle placeholders inside inline shell commands', () => {
    expect(claudeCodePlaceholders.toCanonical('Run !`echo $1 $ARGUMENTS @plan.md` now')).toBe(
      'Run {{SHELL:echo $1 $ARGUMENTS @plan.md}} now',
    );
    expect(openCodePlaceholders.toCanonical('Run !`echo $1 $ARGUMENTS` now')).toBe(
      'Run {{SHELL:echo $1 $ARGUMENTS}} now',
    );
    expect(
      claudeCodePlaceholders.toCanonical('Before\n```!\necho $ARGUMENTS $0\n```\nAfter $ARGUMENTS'),
    ).toBe('Before\n{{SHELL:echo $ARGUMENTS $0}}\nAfter {{ARGS}}');
  });
});

// ---------------------------------------------------------------------------
// Cross-harness command placeholder semantics
// ---------------------------------------------------------------------------

type TokenKind = 'args' | 'arg' | 'shell' | 'file' | 'input';

const HARNESS_TOKENS: Record<string, TokenKind[]> = {
  'claude-code': ['args', 'arg', 'shell', 'file'],
  opencode: ['args', 'arg', 'shell'],
  'gemini-cli': ['args', 'shell', 'file'],
  kiro: ['args', 'arg'],
  copilot: ['input'],
};

const CANONICAL_TOKENS: Record<TokenKind, string> = {
  args: '{{ARGS}}',
  arg: '{{ARG:1}}',
  shell: '{{SHELL:git status}}',
  file: '{{FILE:plan.md}}',
  input: '{{INPUT:topic}}',
};

const SOURCE_BODY: Record<string, string> = {
  'claude-code':
    'Args: $ARGUMENTS; pos: $0/$1; shell: !`git status`; file: @plan.md\n\n```\nliteral $ARGUMENTS $0\n```\n',
  opencode: 'Args: $ARGUMENTS; pos: $1/$2; shell: !`git status`\n\n```\nliteral $ARGUMENTS $1\n```\n',
  'gemini-cli': 'Args: {{args}}; shell: !{git status}; file: @{plan.md}\n\n```\nliteral $ARGUMENTS $1\n```\n',
  kiro: 'Args: $ARGUMENTS; pos: ${1}/${2}\n\n```\nliteral $ARGUMENTS ${1}\n```\n',
  copilot: 'Input: ${input:topic}\n\n```\nliteral ${input:topic}\n```\n',
};

const FENCE_LITERAL: Record<string, string> = {
  'claude-code': 'literal $ARGUMENTS $0',
  opencode: 'literal $ARGUMENTS $1',
  'gemini-cli': 'literal $ARGUMENTS $1',
  kiro: 'literal $ARGUMENTS ${1}',
  copilot: 'literal ${input:topic}',
};

async function writeSourceCommand(root: string, id: string): Promise<void> {
  const body = SOURCE_BODY[id]!;
  if (id === 'claude-code') {
    const p = path.join(root, '.claude', 'commands', 'check.md');
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, `---\ndescription: Check\n---\n\n${body}`);
  } else if (id === 'opencode') {
    const p = path.join(root, '.opencode', 'commands', 'check.md');
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, `---\ndescription: Check\n---\n\n${body}`);
  } else if (id === 'gemini-cli') {
    const p = path.join(root, '.gemini', 'commands', 'check.toml');
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(
      p,
      stringifyToml({ description: 'Check', prompt: body.trim() }) + '\n',
    );
  } else if (id === 'kiro') {
    const p = path.join(root, '.kiro', 'prompts', 'check.md');
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, body);
  } else if (id === 'copilot') {
    const p = path.join(root, '.github', 'prompts', 'check.prompt.md');
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, `---\ndescription: Check\n---\n\n${body}`);
  }
}

describe('cross-harness placeholder semantics (claude-code/opencode/gemini-cli/kiro/copilot)', () => {
  const ids: HarnessId[] = ['claude-code', 'opencode', 'gemini-cli', 'kiro', 'copilot'];
  for (const sourceId of ids) {
    for (const targetId of ids) {
      it(`${sourceId} -> ${targetId}: supported tokens preserved, unsupported tokens diagnosed, fence literal kept`, async () => {
        const src = await makeTempDir(`hb-ph-src-${sourceId}-`);
        const out = await makeTempDir(`hb-ph-out-${sourceId}-${targetId}-`);
        try {
          await writeSourceCommand(src, sourceId);
          const sourceBundle = await getAdapter(sourceId).read(src, { scope: 'project', kinds: ['commands'] });
          const sourceCmd = sourceBundle.commands.find((c) => c.name === 'check');
          expect(sourceCmd, `${sourceId} command not read`).toBeDefined();
          for (const kind of HARNESS_TOKENS[sourceId]!) {
            expect(sourceCmd!.body, `${sourceId} missing canonical ${kind}`).toContain(CANONICAL_TOKENS[kind]);
          }
          expect(sourceCmd!.body).toContain(FENCE_LITERAL[sourceId]!);

          const options = targetId === 'copilot' ? { copilot: { legacyPrompts: true } } : undefined;
          const plan = getAdapter(targetId).plan(sourceBundle, { kinds: ['commands'], options });
          expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
          const fsmod = await import('node:fs/promises');
          const { writePlannedFiles } = await import('../../src/index.js');
          const res = await writePlannedFiles(out, plan.files, { force: true });
          expect(res.errors).toEqual([]);

          const targetBundle = await getAdapter(targetId).read(out, { scope: 'project', kinds: ['commands'] });
          const targetCmd = targetBundle.commands.find((c) => c.name === 'check');
          expect(targetCmd, `${targetId} command not re-read`).toBeDefined();
          expect(targetCmd!.body).toContain(FENCE_LITERAL[sourceId]!);

          const sourceTokens = HARNESS_TOKENS[sourceId]!;
          const targetTokens = HARNESS_TOKENS[targetId]!;
          const shared = sourceTokens.filter((t) => targetTokens.includes(t));
          const lost = sourceTokens.filter((t) => !targetTokens.includes(t));
          for (const kind of shared) {
            expect(targetCmd!.body, `${sourceId}->${targetId} lost canonical ${kind}`).toContain(
              CANONICAL_TOKENS[kind],
            );
          }
          for (const kind of lost) {
            // Unsupported tokens are replaced with readable fallbacks, not left as native source
            // syntax or silently dropped as canonical tokens.
            expect(targetCmd!.body, `${sourceId}->${targetId} kept canonical ${kind}`).not.toContain(
              CANONICAL_TOKENS[kind],
            );
          }
          if (lost.length > 0) {
            expect(
              plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'commands' && d.item === 'check'),
              `${sourceId}->${targetId} missing lossy command diagnostic: ${JSON.stringify(plan.diagnostics)}`,
            ).toBe(true);
          }
          await fsmod.access(path.join(out));
        } finally {
          await removeDir(src);
          await removeDir(out);
        }
      });
    }
  }
});
