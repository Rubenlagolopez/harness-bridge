import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { convert, type Diagnostic, type HarnessId, type Scope } from '../../src/index.js';
import { makeTempDir, removeDir, runCli } from '../helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

async function project(files: Record<string, string | Uint8Array>): Promise<string> {
  const dir = await fs.realpath(await makeTempDir());
  dirs.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await fs.writeFile(path.join(dir, rel), text);
  }
  return dir;
}

interface Expanded {
  text: string;
  diagnostics: Diagnostic[];
  /** Messages of imports that were not expanded. */
  refused: string[];
}

async function expand(
  src: string,
  opts: { from?: HarnessId; to?: HarnessId; scope?: Scope; expandImports?: boolean } = {},
): Promise<Expanded> {
  const { from = 'claude-code', to = 'codex', scope, expandImports = true } = opts;
  const result = await convert({ from, to, src, scope, kinds: ['instructions'], dryRun: true, expandImports });
  const target = result.targets[0]!;
  const diagnostics = target.diagnostics.filter((d) => d.field === 'imports');
  return {
    text: target.files.map((f) => String(f.content)).join('\n'),
    diagnostics,
    refused: diagnostics.filter((d) => d.code === 'lossy').map((d) => d.message),
  };
}

describe('--expand-imports (C-2)', () => {
  const files = {
    'CLAUDE.md': '@AGENTS.md\n\n## Claude\n\n- Docs: @docs/architecture.md, please\n- End\n',
    'AGENTS.md': '# Shared\n\nBe kind.\n',
    'docs/architecture.md': '# Architecture\n\nLayers.\n',
  };

  it('changes nothing without the option', async () => {
    const { text, diagnostics } = await expand(await project(files), { expandImports: false });
    expect(text).toBe(files['CLAUDE.md']);
    expect(diagnostics).toEqual([]);
  });

  it('inlines each file and reports it as approximated', async () => {
    const { text, diagnostics } = await expand(await project(files));
    expect(text).toBe(
      '# Shared\n\nBe kind.\n\n## Claude\n\n- Docs: docs/architecture.md, please\n\n# Architecture\n\nLayers.\n\n- End\n',
    );
    expect(diagnostics.map((d) => [d.level, d.code, d.item])).toEqual([
      ['warn', 'approximated', 'claude-md'],
      ['warn', 'approximated', 'claude-md'],
    ]);
    expect(diagnostics[1]?.message).toContain('docs/architecture.md');
  });

  it('keeps imports for targets that have them and for the source harness', async () => {
    const src = await project(files);
    for (const to of ['claude-code', 'gemini-cli'] as const) {
      const { text, diagnostics } = await expand(src, { to });
      expect(text).toBe(files['CLAUDE.md']);
      expect(diagnostics).toEqual([]);
    }
  });

  it('gives each target of one run its own text', async () => {
    const src = await project(files);
    const result = await convert({ from: 'claude-code', to: ['codex', 'claude-code'], src, dryRun: true, expandImports: true });
    expect(String(result.targets[0]?.files[0]?.content)).toContain('Be kind.');
    expect(String(result.targets[1]?.files[0]?.content)).toBe(files['CLAUDE.md']);
    expect(result.source.instructions[0]?.body).toBe(files['CLAUDE.md']);
  });

  it('resolves paths relative to the importing file', async () => {
    const { text, refused } = await expand(
      await project({
        'pkg/CLAUDE.md': '@docs/a.md\n',
        'pkg/docs/a.md': '@b.md\n@../../top.md\n',
        'pkg/docs/b.md': 'BBB\n',
        'top.md': 'TOP\n',
        'docs/a.md': 'WRONG\n',
      }),
    );
    expect(text).toBe('BBB\n\nTOP\n');
    expect(refused).toEqual([]);
  });

  it('reads Gemini CLI and Copilot imports, but no other harness', async () => {
    const src = await project({
      'GEMINI.md': '@./a.md\n',
      '.github/copilot-instructions.md': '@../a.md\n@~/a.md\n',
      'AGENTS.md': '@a.md\n',
      'a.md': 'AAA\n',
    });
    expect((await expand(src, { from: 'gemini-cli' })).text).toBe('AAA\n');
    const copilot = await expand(src, { from: 'copilot' });
    expect(copilot.text).toContain('AAA\n\n@~/a.md');
    expect(copilot.refused.join()).toContain('relative paths only');
    expect((await expand(src, { from: 'agents-md' })).text).toBe('@a.md\n');
  });

  it('ignores code spans, code blocks, comments, quotes, mails and mentions', async () => {
    const body = [
      'Use `@a.md` or ``x ` @a.md`` or `multi',
      'line @a.md` and me@a.md, @"a.md", @alice, @ and @...',
      '```md',
      '@a.md',
      '```',
      '- ~~~',
      '  @a.md',
      '  ~~~',
      '> ````',
      '> @a.md',
      '> ```',
      '> ````',
      '<!-- @a.md',
      '@a.md -->',
      '',
    ].join('\n');
    const { text, diagnostics } = await expand(await project({ 'CLAUDE.md': body, 'a.md': 'AAA\n' }));
    expect(text).toBe(body);
    expect(diagnostics).toEqual([]);
  });

  it('still expands after code and stray backticks', async () => {
    const { text } = await expand(
      await project({ 'CLAUDE.md': '```js``` x\n@a.md\n\na stray ` here\n\n@a.md\n', 'a.md': 'AAA' }),
    );
    expect(text).toBe('```js``` x\n\nAAA\n\na stray ` here\n\nAAA\n');
  });

  it('supports escaped spaces and extensionless files', async () => {
    const { text } = await expand(await project({ 'CLAUDE.md': '@my\\ notes.md\n\n@README\n', 'my notes.md': 'N', README: 'R' }));
    expect(text).toBe('N\n\nR\n');
  });

  it('closes a code block that an imported file leaves open', async () => {
    const { text } = await expand(await project({ 'CLAUDE.md': '@a.md\nafter\n', 'a.md': '~~~~sh\nls\n' }));
    expect(text).toBe('~~~~sh\nls\n~~~~\n\nafter\n');
  });

  it('reports missing files and keeps the text', async () => {
    const { text, refused } = await expand(await project({ 'CLAUDE.md': 'See @docs/none.md.\n' }));
    expect(text).toBe('See @docs/none.md.\n');
    expect(refused).toEqual(["Import '@docs/none.md' in CLAUDE.md not expanded: file not found; left as text"]);
  });

  it('detects cycles, also through symlinks', async () => {
    const src = await project({ 'CLAUDE.md': 'top\n@a.md\n', 'a.md': 'A\n@b.md\n', 'b.md': 'B\n@a.md\n@link.md\n@CLAUDE.md\n' });
    await fs.symlink('a.md', path.join(src, 'link.md'));
    const { text, refused } = await expand(src);
    expect(text).toBe('top\n\nA\n\nB\n@a.md\n@link.md\n@CLAUDE.md\n');
    expect(refused).toHaveLength(3);
    expect(refused.every((m) => m.includes('cycle'))).toBe(true);
  });

  it.each([
    ['claude-code', 'CLAUDE.md', 4],
    ['gemini-cli', 'GEMINI.md', 5],
  ] as const)('%s: stops at the documented depth', async (from, file, depth) => {
    const chain: Record<string, string> = { [file]: '@f1.md\n' };
    for (let i = 1; i <= 7; i += 1) chain[`f${i}.md`] = `L${i}\n@f${i + 1}.md\n`;
    const { text, refused } = await expand(await project(chain), { from });
    expect(text).toContain(`L${depth}\n@f${depth + 1}.md`);
    expect(refused).toHaveLength(1);
    expect(refused[0]).toContain(`deeper than ${depth} levels`);
  });

  it('limits the number of files when imports multiply', async () => {
    const wide = (next: string): string => `${`@${next}\n`.repeat(30)}`;
    const { refused, diagnostics } = await expand(
      await project({ 'CLAUDE.md': wide('a.md'), 'a.md': wide('b.md'), 'b.md': wide('c.md'), 'c.md': wide('d.md'), 'd.md': 'D' }),
    );
    expect(refused.length).toBeGreaterThan(0);
    expect(refused.every((m) => m.includes('more than 100 files'))).toBe(true);
    expect(diagnostics.length).toBeLessThan(20);
  });

  it('limits the total size', async () => {
    const half = 'x'.repeat(600 * 1024);
    const { text, refused } = await expand(await project({ 'CLAUDE.md': '@a.md\n@b.md\n', 'a.md': half, 'b.md': half }));
    expect(text).toContain('\n@b.md');
    expect(refused.join()).toContain('1024 KiB');
  });

  it('stays fast on hostile Markdown', async () => {
    const hostile = [
      '`'.repeat(50_000),
      '` '.repeat(50_000),
      Array.from({ length: 300 }, (_, i) => '`'.repeat(i + 1)).join(' '),
      '> '.repeat(50_000),
      '<!-- '.repeat(50_000),
      '- '.repeat(50_000),
    ].join('\n\n');
    const src = await project({ 'CLAUDE.md': hostile });
    const start = Date.now();
    await expand(src);
    expect(Date.now() - start).toBeLessThan(5000);
  });
});

describe('--expand-imports reads nothing it should not (C-2)', () => {
  const SECRET = 'TOP-SECRET-VALUE';

  it('refuses paths outside the source directory', async () => {
    const outside = await project({ 'x.md': SECRET });
    const rel = `../${path.basename(outside)}/x.md`;
    const src = await project({ 'CLAUDE.md': `@${rel}\n@${outside}/x.md\n@~/x.md\n@/etc/hostname\n@docs/../../x.md\n` });
    const { text, refused } = await expand(src);
    expect(text).not.toContain(SECRET);
    expect(refused).toHaveLength(5);
    expect(refused.every((m) => m.includes('outside the source directory'))).toBe(true);
  });

  it('refuses a sibling directory with the same prefix', async () => {
    const src = await project({ 'CLAUDE.md': '' });
    const sibling = `${src}-evil`;
    dirs.push(sibling);
    await fs.mkdir(sibling);
    await fs.writeFile(path.join(sibling, 'x.md'), SECRET);
    await fs.writeFile(path.join(src, 'CLAUDE.md'), `@../${path.basename(sibling)}/x.md\n`);
    expect((await expand(src)).text).not.toContain(SECRET);
  });

  it('refuses symlinks that leave the source directory or point at secrets', async () => {
    const outside = await project({ 'x.md': SECRET, 'dir/y.md': SECRET });
    const src = await project({ 'CLAUDE.md': '@file.md\n@dir/y.md\n@notes.md\n', '.env': SECRET });
    await fs.symlink(path.join(outside, 'x.md'), path.join(src, 'file.md'));
    await fs.symlink(path.join(outside, 'dir'), path.join(src, 'dir'));
    await fs.symlink('.env', path.join(src, 'notes.md'));
    const { text, refused } = await expand(src);
    expect(text).not.toContain(SECRET);
    expect(refused.map((m) => /symlink|secrets/.exec(m)?.[0])).toEqual(['symlink', 'symlink', 'secrets']);
  });

  it('refuses files that may hold secrets, by name and by content', async () => {
    const names = [
      '.env', '.env.local', 'prod.env', '.ENV', 'server.pem', 'tls.key', 'id_rsa', 'id_ed25519.pub', '.npmrc', '.netrc',
      'credentials.json', 'secrets.yaml', '.aws/config', '.ssh/config', 'secrets/notes.md', '.git/config', '.mcp.json',
      '.claude/settings.local.json', 'prod.tfvars',
    ];
    const files: Record<string, string> = Object.fromEntries(names.map((n) => [n, SECRET]));
    files['key.md'] = `-----BEGIN OPENSSH PRIVATE KEY-----\n${SECRET}\n`;
    files['CLAUDE.md'] = `${[...names, 'key.md'].map((n) => `@${n}`).join('\n')}\n`;
    const { text, diagnostics, refused } = await expand(await project(files));
    expect(text).toBe(files['CLAUDE.md']);
    expect(refused).toHaveLength(names.length + 1);
    expect(refused.every((m) => m.includes('may hold secrets'))).toBe(true);
    expect(JSON.stringify(diagnostics)).not.toContain(SECRET);
  });

  it('still inlines documents about secrets', async () => {
    const { text } = await expand(await project({ 'CLAUDE.md': '@docs/secrets.md\n', 'docs/secrets.md': 'Rotate monthly.' }));
    expect(text).toBe('Rotate monthly.\n');
  });

  it('refuses directories, binary files and FIFOs', async () => {
    const src = await project({
      'CLAUDE.md': '@docs/\n@bin.md\n@latin.md\n@pipe.md\n',
      'docs/a.md': 'x',
      'bin.md': 'a\0b',
      'latin.md': new Uint8Array([0x61, 0xff, 0x62]),
    });
    if (process.platform !== 'win32') execFileSync('mkfifo', [path.join(src, 'pipe.md')]);
    const { text, refused } = await expand(src);
    expect(text).toBe('@docs/\n@bin.md\n@latin.md\n@pipe.md\n');
    expect(refused).toHaveLength(4);
  });

  it('resolves ~ against the source directory in user scope', async () => {
    const src = await project({ '.claude/CLAUDE.md': '@~/notes.md\n@../../x.md\n', 'notes.md': 'NOTES' });
    const { text, refused } = await expand(src, { scope: 'user' });
    expect(text).toBe('NOTES\n\n@../../x.md\n');
    expect(refused).toHaveLength(1);
  });
});

describe('--expand-imports on the command line (C-2)', () => {
  it('is off by default and works as a flag', async () => {
    const src = await project({ 'CLAUDE.md': '@a.md\n', 'a.md': 'INLINED\n' });
    const args = ['convert', '--from', 'claude-code', '--to', 'codex', '--src', src, '--dry-run'];
    expect(runCli(args).stdout).not.toContain('INLINED');
    const res = runCli([...args, '--expand-imports']);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('INLINED');
    expect(res.stdout).toContain('warn/approximated [claude-md · imports]');
  });
});
