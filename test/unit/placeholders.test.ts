import { describe, expect, it } from 'vitest';
import {
  agentsMdPlaceholders,
  claudeCodePlaceholders,
  findCanonicalPlaceholders,
  getPlaceholderCodec,
  openCodePlaceholders,
  openCodeSkillPlaceholders,
  placeholderFallback,
  replaceCanonicalPlaceholders,
} from '../../src/ir/placeholders.js';
import { HARNESS_IDS } from '../../src/ir/types.js';
import '../../src/index.js';

describe('canonical placeholder helpers', () => {
  it('finds and replaces all canonical token kinds', () => {
    const text = 'A {{ARGS}} B {{ARG:2}} C {{SHELL:git status}} D {{FILE:src/a.ts}} E {{INPUT:name}} F';
    const found = findCanonicalPlaceholders(text);
    expect(found.map((m) => m.token.type)).toEqual(['args', 'arg', 'shell', 'file', 'input']);
    const out = replaceCanonicalPlaceholders(text, (t) => `<${t.type}>`);
    expect(out).toBe('A <args> B <arg> C <shell> D <file> E <input> F');
  });

  it('renders readable fallbacks', () => {
    expect(placeholderFallback({ type: 'args', raw: '{{ARGS}}' })).toBe("the user's arguments");
    expect(placeholderFallback({ type: 'arg', index: 3, raw: '{{ARG:3}}' })).toBe('argument 3');
    expect(placeholderFallback({ type: 'shell', command: 'ls', raw: '' })).toBe('the output of `ls`');
    expect(placeholderFallback({ type: 'file', path: 'a/b.ts', raw: '' })).toBe('the contents of `a/b.ts`');
    expect(placeholderFallback({ type: 'input', name: 'title', raw: '' })).toBe('the title input');
  });
});

describe('Claude Code placeholders', () => {
  it('normalizes $ARGUMENTS, 0-based $N and $ARGUMENTS[N] (canonical is 1-based)', () => {
    expect(claudeCodePlaceholders.toCanonical('Run $ARGUMENTS then $0 and $1 and $ARGUMENTS[2].')).toBe(
      'Run {{ARGS}} then {{ARG:1}} and {{ARG:2}} and {{ARG:3}}.',
    );
  });

  it('normalizes inline shell injection and fenced shell blocks', () => {
    const inline = 'Status:\n\n!`git status --short`\n';
    expect(claudeCodePlaceholders.toCanonical(inline)).toBe('Status:\n\n{{SHELL:git status --short}}\n');
    const block = 'Before\n```!\nls -la\necho done\n```\nAfter';
    expect(claudeCodePlaceholders.toCanonical(block)).toBe('Before\n{{SHELL:ls -la\necho done}}\nAfter');
  });

  it('normalizes @file references and keeps trailing punctuation', () => {
    expect(claudeCodePlaceholders.toCanonical('Read @src/index.ts. Also @~/.claude/x.md, and mail me@example.com.')).toBe(
      'Read {{FILE:src/index.ts}}. Also {{FILE:~/.claude/x.md}}, and mail me@example.com.',
    );
  });

  it('does not rewrite placeholders inside fenced code blocks', () => {
    const text = 'Use $ARGUMENTS here\n```md\nUse $ARGUMENTS and $0 here\n!`not-a-shell-block`\n```\nafter $1';
    const conv = claudeCodePlaceholders.toCanonical(text);
    expect(conv).toContain('Use {{ARGS}} here');
    expect(conv).toContain('Use $ARGUMENTS and $0 here');
    expect(conv).toContain('!`not-a-shell-block`');
    expect(conv).toContain('after {{ARG:2}}');
  });

  it('leaves escaped placeholders literal', () => {
    expect(claudeCodePlaceholders.toCanonical('Price is \\$1.00 and \\$ARGUMENTS.')).toBe('Price is \\$1.00 and \\$ARGUMENTS.');
  });

  it('renders canonical tokens back to Claude syntax', () => {
    const r = claudeCodePlaceholders.fromCanonical(
      'Deploy {{ARGS}} to {{ARG:1}}. Files: {{FILE:src/a.ts}}. Data: {{SHELL:git diff HEAD}}',
    );
    expect(r.text).toBe('Deploy $ARGUMENTS to $ARGUMENTS[0]. Files: @src/a.ts. Data: !`git diff HEAD`');
    expect(r.diagnostics).toEqual([]);
  });

  it('reports a lossy diagnostic for named input placeholders', () => {
    const r = claudeCodePlaceholders.fromCanonical('Title: {{INPUT:title}}');
    expect(r.text).toBe('Title: the title input');
    expect(r.diagnostics).toHaveLength(1);
    expect(r.diagnostics[0]?.code).toBe('lossy');
  });

  it('round-trips normal text via toCanonical/fromCanonical', () => {
    const text = 'Deploy $ARGUMENTS with $ARGUMENTS[0]\n\n!`git status`\n\nRead @docs/a.md.';
    const back = claudeCodePlaceholders.fromCanonical(claudeCodePlaceholders.toCanonical(text));
    expect(back.text).toBe(text);
    expect(back.diagnostics).toEqual([]);
  });
});

describe('OpenCode placeholders', () => {
  it('normalizes 1-based $N, $ARGUMENTS and shell blocks, but leaves @path literal', () => {
    const text = 'Compare $1 with $2 of $ARGUMENTS.\n\n!`git diff`\n\nSee @src/a.ts.';
    expect(openCodePlaceholders.toCanonical(text)).toBe(
      'Compare {{ARG:1}} with {{ARG:2}} of {{ARGS}}.\n\n{{SHELL:git diff}}\n\nSee @src/a.ts.',
    );
  });

  it('renders back to OpenCode syntax and falls back for FILE/INPUT with diagnostics', () => {
    const r = openCodePlaceholders.fromCanonical('Run {{ARGS}} at {{ARG:2}}, {{SHELL:ls}}, {{FILE:a.ts}}, {{INPUT:q}}');
    expect(r.text).toBe('Run $ARGUMENTS at $2, !`ls`, the contents of `a.ts`, the q input');
    expect(r.diagnostics.map((d) => d.code)).toEqual(['lossy', 'lossy']);
  });

  it('round-trips OpenCode templates', () => {
    const text = 'Compare $1 with $2 and $ARGUMENTS.\n\n!`git diff --stat`';
    const back = openCodePlaceholders.fromCanonical(openCodePlaceholders.toCanonical(text));
    expect(back.text).toBe(text);
    expect(back.diagnostics).toEqual([]);
  });
});

describe('agents-md placeholders', () => {
  it('keeps literal text as-is when reading', () => {
    expect(agentsMdPlaceholders.toCanonical('Use $ARGUMENTS and {{ARGS}} literally')).toBe(
      'Use $ARGUMENTS and {{ARGS}} literally',
    );
  });

  it('replaces canonical tokens with readable fallbacks and emits lossy diagnostics', () => {
    const r = agentsMdPlaceholders.fromCanonical('Deploy {{ARGS}} ({{ARG:1}}) with {{SHELL:git status}} from {{FILE:plan.md}} for {{INPUT:env}}');
    expect(r.text).toBe(
      "Deploy the user's arguments (argument 1) with the output of `git status` from the contents of `plan.md` for the env input",
    );
    expect(r.diagnostics).toHaveLength(5);
    expect(r.diagnostics.every((d) => d.code === 'lossy')).toBe(true);
  });

  it('returns unchanged text with no diagnostics when no canonical tokens exist', () => {
    const r = agentsMdPlaceholders.fromCanonical('Plain body');
    expect(r.text).toBe('Plain body');
    expect(r.diagnostics).toEqual([]);
  });
});


describe('placeholder kind support declarations (O-02/O-03)', () => {
  it('every adapter codec declares which token types skills and commands support', () => {
    for (const id of HARNESS_IDS) {
      const codec = getPlaceholderCodec(id);
      expect(codec, `missing placeholder codec for ${id}`).toBeDefined();
      expect(Array.isArray(codec!.supports.skills), id).toBe(true);
      expect(Array.isArray(codec!.supports.commands), id).toBe(true);
    }
  });

  it('OpenCode skills support no placeholders; commands support args/arg/shell', () => {
    expect(openCodePlaceholders.supports.skills).toEqual([]);
    expect(openCodePlaceholders.supports.commands).toEqual(['args', 'arg', 'shell']);
    expect(openCodeSkillPlaceholders.supports).toEqual({ skills: [], commands: [] });
    const r = openCodeSkillPlaceholders.fromCanonical(
      'Use {{ARGS}} {{ARG:1}} {{SHELL:ls}} {{FILE:a.md}} {{INPUT:x}}',
    );
    expect(r.text).toBe(
      "Use the user's arguments argument 1 the output of `ls` the contents of `a.md` the x input",
    );
    expect(r.diagnostics).toHaveLength(5);
    expect(r.diagnostics.every((d) => d.code === 'lossy')).toBe(true);
  });

  it('Kiro declares args/arg support for skills and commands', () => {
    const kiro = getPlaceholderCodec('kiro')!;
    expect(kiro.supports.skills).toEqual(['args', 'arg']);
    expect(kiro.supports.commands).toEqual(['args', 'arg']);
  });
});
