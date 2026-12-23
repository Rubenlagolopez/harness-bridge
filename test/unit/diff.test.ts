/** W-2: the unified diff and the masking of both sides of it. */
import { describe, expect, it } from 'vitest';
import { diffComparison, unifiedDiff } from '../../src/util/diff.js';
import { maskPair, withoutSourceText } from '../../src/util/mask.js';
import type { FileComparison } from '../../src/index.js';

const diff = (a: string, b: string): string => unifiedDiff(a, b, 'a/f', 'b/f');

/** Apply a unified diff strictly: every context and removed line must match. */
function applyDiff(before: string, patch: string): string {
  const source = before.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const out: string[] = [];
  let position = 0;
  const lines = patch.split('\n').slice(2, -1);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@$/.exec(line);
    if (header) {
      const start = header[2] === '0' ? Number(header[1]) : Number(header[1]) - 1;
      while (position < start) out.push(source[position++]!);
      const newStart = header[4] === '0' ? Number(header[3]) : Number(header[3]) - 1;
      expect(out.length).toBe(newStart);
      continue;
    }
    const noNewline = lines[i + 1] === '\\ No newline at end of file';
    const text = line.slice(1) + (noNewline ? '' : '\n');
    if (line[0] !== '+') expect(source[position++]).toBe(text);
    if (line[0] !== '-') out.push(text);
    if (noNewline) i += 1;
  }
  return [...out, ...source.slice(position)].join('');
}

function longestCommonSubsequence(a: string[], b: string[]): number {
  let row = new Array<number>(b.length + 1).fill(0);
  for (const x of a) {
    const next = [0];
    b.forEach((y, j) => next.push(x === y ? row[j]! + 1 : Math.max(row[j + 1]!, next[j]!)));
    row = next;
  }
  return row[b.length]!;
}

describe('unifiedDiff', () => {
  it('prints hunks with context like diff -u', () => {
    const before = ['1', '2', '3', '4', '5', '6', '7', '8', '9', ''].join('\n');
    expect(diff(before, before.replace('5', 'five'))).toBe(
      '--- a/f\n+++ b/f\n@@ -2,7 +2,7 @@\n 2\n 3\n 4\n-5\n+five\n 6\n 7\n 8\n',
    );
    expect(diff(before, before)).toBe('');
  });

  it('separates distant changes and joins close ones', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `l${i}\n`);
    const change = (...at: number[]): string => lines.map((l, i) => (at.includes(i) ? `x${i}\n` : l)).join('');
    expect(diff(lines.join(''), change(5, 12)).match(/^@@/gm)).toHaveLength(1);
    expect(diff(lines.join(''), change(5, 13)).match(/^@@/gm)).toHaveLength(2);
  });

  it('handles created, emptied and unterminated files', () => {
    expect(diff('', 'a\n')).toBe('--- a/f\n+++ b/f\n@@ -0,0 +1 @@\n+a\n');
    expect(diff('a\nb\n', '')).toBe('--- a/f\n+++ b/f\n@@ -1,2 +0,0 @@\n-a\n-b\n');
    expect(diff('a', 'a\n')).toBe('--- a/f\n+++ b/f\n@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+a\n');
    expect(diff('a\nb', 'c\nb')).toBe('--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n-a\n+c\n b\n\\ No newline at end of file\n');
  });

  it('is minimal and applies cleanly for random inputs', () => {
    // Deterministic generator, so a failure can be reproduced.
    let seed = 42;
    const random = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const randomLines = (): string[] => Array.from({ length: random(14) }, () => 'abcd'[random(4)]!);
    for (let i = 0; i < 1500; i += 1) {
      const [a, b] = [randomLines(), randomLines()];
      const [before, after] = [a, b].map((l) => l.join('\n') + (l.length > 0 && random(3) > 0 ? '\n' : '')) as [string, string];
      const patch = diff(before, after);
      if (patch === '') {
        expect(after).toBe(before);
        continue;
      }
      expect(applyDiff(before, patch)).toBe(after);
      if (before.endsWith('\n') && after.endsWith('\n')) {
        const edits = patch.split('\n').slice(2).filter((l) => /^[+-]/.test(l)).length;
        expect(edits).toBe(a.length + b.length - 2 * longestCommonSubsequence(a, b));
      }
    }
  });

  it('stays bounded for huge, completely different files', () => {
    const make = (prefix: string): string => Array.from({ length: 50_000 }, (_, i) => `${prefix}${i}\n`).join('');
    const patch = diff(make('a'), make('b'));
    expect(patch.split('\n').length).toBeLessThan(2100);
    expect(patch).toMatch(/\.\.\. diff cut: \d+ more line\(s\)\n$/);
  });
});

describe('diffComparison', () => {
  const file = (before: string | Uint8Array | undefined, after: string | Uint8Array, path = 'f.md'): FileComparison => ({
    path,
    status: before === undefined ? 'missing' : 'changed',
    ...(before === undefined ? {} : { before: Buffer.from(before) }),
    after: Buffer.from(after),
  });

  it('only names binary and huge files', () => {
    expect(diffComparison(file(new Uint8Array([0, 1]), 'x'))).toBe('Binary files a/f.md and b/f.md differ\n');
    expect(diffComparison(file(undefined, new Uint8Array([0xff, 0xfe])))).toBe('Binary files /dev/null and b/f.md differ\n');
    expect(diffComparison(file('a', 'b'.repeat(3 * 1024 * 1024)))).toBe('Files a/f.md and b/f.md differ (too large to show)\n');
  });

  it('says when only line endings differ', () => {
    expect(diffComparison(file('a\r\nb\r\n', 'a\nb\n'))).toContain('differ only in line endings');
  });

  it('has no text when the content is equal', () => {
    expect(diffComparison(file('a\n', 'a\n'))).toBeUndefined();
  });
});

describe('maskPair', () => {
  const OLD = 'old-sentinel-value-1';
  const NEW = 'new-sentinel-value-2';

  const formats: [name: string, file: string, make: (secret: string) => string, key: string][] = [
    ['JSON', 'a.json', (s) => `{\n  "a": 1,\n  "x": { "env": { "PLAIN": "${s}" } }\n}\n`, 'x.env.PLAIN'],
    ['JSONC with comments', 'a.jsonc', (s) => `{\n  // note\n  "headers": { "X": "${s}", },\n}\n`, 'headers.X'],
    ['env lists', 'a.json', (s) => `{ "env": ["PLAIN=${s}"] }`, 'env.0'],
    ['nested env', 'a.json', (s) => `{ "env": { "a": { "b": "${s}" } } }`, 'env.a.b'],
    ['TOML', 'a.toml', (s) => `# note\n[mcp.x]\nenv = { PLAIN = "${s}" }\n`, 'mcp.x.env.PLAIN'],
    ['YAML', 'a.yml', (s) => `# note\nx:\n  env:\n    PLAIN: ${s} # c\n`, 'x.env.PLAIN'],
    ['YAML block scalars', 'a.yml', (s) => `env:\n  PLAIN: | # c\n    first\n    ${s}\nz: 1\n`, 'env.PLAIN'],
    ['YAML aliases', 'a.yml', (s) => `base: &b\n  PLAIN: ${s}\nenv: *b\n`, 'env.PLAIN'],
    ['multi-document YAML', 'a.yaml', (s) => `a: 1\n---\nenv: {PLAIN: ${s}}\n`, 'env.PLAIN'],
    ['frontmatter', 'a.md', (s) => `---\nenv:\n  PLAIN: ${s}\n---\nBody\n`, 'env.PLAIN'],
    ['secret-looking keys', 'a.json', (s) => `{ "my-api-key": "${s}" }`, 'my-api-key'],
    ['scripts', 'a.sh', (s) => `export MY_TOKEN="${s}"\n`, 'TOKEN'],
    ['dotenv files', '.env.local', (s) => `PLAIN=${s}\n`, 'PLAIN'],
  ];
  it.each(formats)('hides values on both sides and names the key: %s', (_name, file, make, key) => {
    const masked = maskPair(file, undefined, make(OLD), make(NEW))!;
    expect(masked.before + masked.after).not.toMatch(/sentinel/);
    expect(masked.before).toContain('***');
    expect(masked.before).toBe(masked.after);
    expect(masked.changedSecrets).toEqual([key]);
  });

  it('keeps the layout of JSON and YAML around the masked values', () => {
    const json = `{\n    "a": [1,2], // keep\n    "env": {"K": "${OLD}"}\n}`;
    expect(maskPair('a.json', undefined, json, json)!.before).toBe(json.replace(OLD, '***'));
    const yaml = `a:   [1,2] # keep\nenv:\n  K:   "${OLD}"\n`;
    expect(maskPair('a.yml', undefined, yaml, yaml)!.before).toBe(yaml.replace(`"${OLD}"`, '***'));
  });

  it('hides comments when one mentions a secret, and secrets repeated elsewhere', () => {
    const json = `{\n  // "env": {\n  //   "URL": "commented-sentinel"\n  // }\n  /* b */ "args": ["${OLD}"], "env": { "K": "${OLD}" }\n}\n`;
    const yaml = `# env:\n#   URL: commented-sentinel\nargs: [${OLD}]\nenv: {K: ${OLD}}\n`;
    for (const [file, text] of [['a.json', json], ['a.yml', yaml]] as const) {
      const masked = maskPair(file, undefined, text, text)!;
      expect(masked.before).not.toMatch(/sentinel/);
    }
  });

  it('shows permission decisions under secret-looking patterns', () => {
    const text = '{ "read": { "secrets/**": "deny" } }';
    expect(maskPair('a.json', undefined, text, text)!.before).toBe(text);
  });

  it('refuses text it cannot parse when it may hold secrets, and shows it otherwise', () => {
    for (const file of ['a.json', 'a.toml', 'a.yml']) {
      expect(maskPair(file, undefined, `{ [ "env": { "K": "${OLD}"`, '')).toBeUndefined();
      expect(maskPair(file, undefined, '{ [ broken', '')!.before).toBe('{ [ broken');
    }
    expect(maskPair('a.md', undefined, `---\nenv: [${OLD}\n---\nBody\n`, '')).toBeUndefined();
    expect(maskPair('a.md', undefined, `---\nenv: ${OLD}\nnever closed\n`, '')).toBeUndefined();
    expect(maskPair('a.mdc', undefined, '---\nglobs: **/*.ts\n---\nBody\n', '')!.before).toContain('globs: **/*.ts');
  });

  it('survives recursive YAML aliases', () => {
    expect(maskPair('a.yml', undefined, `env: &e\n  self: *e\n  K: ${OLD}\n`, '')?.before ?? '').not.toMatch(/sentinel/);
  });
});

describe('withoutSourceText', () => {
  it('keeps the reason and position and drops the quoted source', () => {
    const cases: [string, string][] = [
      ['Invalid TOML document: invalid value\n\n1:  api_key = sk-1\n    ^\n2:  b = 2\n', 'Invalid TOML document: invalid value'],
      ['f is not valid YAML: Bad thing at line 2, column 1:\n\nkey: sk-1\nfoo\n^^^\n', 'f is not valid YAML: Bad thing at line 2, column 1'],
      ['Unexpected token \'s\', ..."KEY": sk-1 }" is not valid JSON', 'Unexpected token: not valid JSON'],
      ['JSON Parse error: Unexpected identifier "sk"', 'JSON Parse error: Unexpected identifier'],
      ['Unexpected scalar token in YAML stream: "sk-1" at line 1, column 2', 'Unexpected scalar token in YAML stream at line 1, column 2'],
      ['ENOENT: no such file', 'ENOENT: no such file'],
    ];
    for (const [input, expected] of cases) expect(withoutSourceText(input)).toBe(expected);
  });
});
