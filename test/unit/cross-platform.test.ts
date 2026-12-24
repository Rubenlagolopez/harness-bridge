/**
 * Roadmap S-4: what differs on Windows and macOS, simulated so that it is also
 * tested on Linux.  The real systems run the whole suite in CI.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { check, comparePlannedFiles, convert, getAdapter, HARNESS_IDS, resolveOutputPath, writePlannedFiles, type HarnessId } from '../../src/index.js';
import { windowsNameProblem } from '../../src/util/portable-names.js';
import { ALL, fixtureDir, listFilesRel, makeTempDir, removeDir } from '../helpers.js';

/** Below a folder with this name, file names are case-insensitive. */
const FOLD = `${path.sep}case-insensitive${path.sep}`;

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof fs>();
  const fold = (arg: unknown): unknown => {
    const at = typeof arg === 'string' ? arg.indexOf(FOLD) : -1;
    return at < 0 ? arg : (arg as string).slice(0, at + FOLD.length) + (arg as string).slice(at + FOLD.length).toLowerCase();
  };
  const wrapped = Object.entries(real).map(([name, value]) => [
    name,
    typeof value === 'function' ? (...args: unknown[]) => (value as (...a: unknown[]) => unknown)(...args.map(fold)) : value,
  ]);
  return Object.fromEntries(wrapped) as typeof fs;
});

const platform = process.platform;
const pretend = (name: NodeJS.Platform): void => void Object.defineProperty(process, 'platform', { value: name });

let dir: string;
beforeEach(async () => {
  dir = await makeTempDir('hb-platform-');
});
afterEach(async () => {
  pretend(platform);
  await removeDir(dir);
});
const read = (rel: string): Promise<string> => fs.readFile(path.join(dir, ...rel.split('/')), 'utf8');

describe('paths', () => {
  it('accept a root folder as output directory', () => {
    expect(resolveOutputPath('/', 'a/b.md')).toBe(path.resolve('/', 'a', 'b.md'));
    expect(() => resolveOutputPath('/', '../a')).toThrow(/escaping/);
  });

  it('are confined with Windows path rules too', async () => {
    vi.resetModules();
    vi.doMock('node:path', () => ({ ...path.win32, default: path.win32 }));
    try {
      const { resolveOutputPath: onWindows } = await import('../../src/util/fs.js');
      expect(onWindows('C:\\out', '.claude/skills/a/SKILL.md')).toBe('C:\\out\\.claude\\skills\\a\\SKILL.md');
      expect(onWindows('D:\\', 'AGENTS.md')).toBe('D:\\AGENTS.md');
      for (const bad of ['..\\x', 'a\\..\\..\\x', 'C:\\x', 'C:/x', '\\x', '\\\\server\\share\\x', 'D:x']) expect(() => onWindows('C:\\out', bad), bad).toThrow(/Refusing/);
    } finally {
      vi.doUnmock('node:path');
      vi.resetModules();
    }
  });

  it('are planned with / by every adapter', async () => {
    for (const from of HARNESS_IDS) {
      const source = await getAdapter(from).read(fixtureDir(from), { scope: 'project', kinds: ALL });
      for (const to of HARNESS_IDS) {
        for (const { path: file } of getAdapter(to).plan(source, { kinds: ALL }).files) {
          expect(file, `${from} -> ${to}`).not.toMatch(/\\|^\/|^[A-Za-z]:/);
          expect(windowsNameProblem(file), `${from} -> ${to}`).toBeUndefined();
        }
      }
    }
  });
});

describe('file names Windows does not have', () => {
  it('are recognised', () => {
    for (const bad of ['aux.md', 'CON', 'a/nul.txt/b', 'com1', 'LPT9.x.md', 'com¹', 'prn .md', 'a:b', 'what?.md', 'a*b', '"a"', 'a|b', '<a>', 'a.', 'dir /b', 'a\u0001b']) {
      expect(windowsNameProblem(bad), bad).toBeDefined();
    }
    for (const good of ['auxiliary.md', '.claude/skills/console/SKILL.md', 'com10', 'com', 'a.b.c', '.x', 'my aux.md', 'ünï côdé.md', './a']) {
      expect(windowsNameProblem(good), good).toBeUndefined();
    }
  });

  const plan = [{ path: '.claude/commands/aux.md', content: 'x\n' }, { path: 'ok.md', content: 'ok\n' }];

  it('give a note elsewhere', async () => {
    pretend('linux');
    const { written } = await writePlannedFiles(dir, plan);
    expect(written[0]!.notes).toEqual(["'aux.md' is a reserved name on Windows, so the project cannot be checked out there"]);
    expect(written[1]).not.toHaveProperty('notes');
    expect((await comparePlannedFiles(dir, [plan]))[0]![0]).toMatchObject({ status: 'in-sync', notes: written[0]!.notes });
  });

  it('are refused on Windows before anything is written', async () => {
    pretend('win32');
    const result = await writePlannedFiles(dir, plan, { force: true });
    expect(result.errors).toEqual([{ path: '.claude/commands/aux.md', message: "'aux.md' is a reserved name on Windows; rename the item in the source" }]);
    expect(await listFilesRel(dir)).toEqual([]);
    expect((await comparePlannedFiles(dir, [plan]))[0]![0]).toMatchObject({ status: 'blocked' });
  });
});

describe('names that only differ in case', () => {
  const plan = [{ path: 'docs/Guide.md', content: 'one\n' }, { path: 'docs/guide.md', content: 'two\n' }];

  it('are two files with a note where the file system can tell them apart', async () => {
    // The names of this test's own folder must not be folded, so this only means something on such a file system.
    await fs.writeFile(path.join(dir, 'probe'), '');
    if (await fs.access(path.join(dir, 'PROBE')).then(() => true, () => false)) return;
    const { written, errors } = await writePlannedFiles(dir, plan);
    expect(errors).toEqual([]);
    expect(written[1]!.notes).toEqual(['differs from docs/Guide.md only in upper and lower case; on macOS and Windows both are one file']);
    expect([await read('docs/Guide.md'), await read('docs/guide.md')]).toEqual(['one\n', 'two\n']);
  });

  it('never overwrite each other where it cannot', async () => {
    const out = path.join(dir, 'case-insensitive', 'out');
    await fs.mkdir(path.dirname(out));
    for (const existing of [false, true]) {
      if (existing) {
        await fs.mkdir(path.join(out, 'docs'), { recursive: true });
        await fs.writeFile(path.join(out, 'docs', 'guide.md'), 'mine\n');
      }
      const { written, errors, rollback } = await writePlannedFiles(out, plan, { force: true });
      expect(written).toEqual([]);
      expect(errors).toEqual([{ path: 'docs/guide.md', message: expect.stringMatching(/^docs\/Guide\.md is the same file here/) }]);
      expect(rollback).toMatchObject({ ok: true });
      expect(await listFilesRel(path.join(dir, 'case-insensitive'))).toEqual(existing ? ['out/docs/guide.md'] : []);
      if (existing) expect(await fs.readFile(path.join(out, 'docs', 'guide.md'), 'utf8')).toBe('mine\n');
    }
  });
});

describe('CRLF', () => {
  /** A copy of a tree as Git on Windows checks it out. */
  async function checkOut(from: string, to: string): Promise<void> {
    for (const rel of await listFilesRel(from)) {
      const bytes = await fs.readFile(path.join(from, ...rel.split('/')));
      const target = path.join(to, ...rel.split('/'));
      await fs.mkdir(path.dirname(target), { recursive: true });
      const isText = !bytes.includes(0) && Buffer.from(bytes.toString('utf8')).equals(bytes);
      await fs.writeFile(target, isText ? bytes.toString('utf8').replace(/\r?\n/g, '\r\n') : bytes);
    }
  }
  const lf = (content: string | Uint8Array): string => Buffer.from(content).toString('latin1').replaceAll('\r\n', '\n');

  it.each([...HARNESS_IDS])('in the source of %s changes nothing but line endings', async (from) => {
    await checkOut(fixtureDir(from), dir);
    const [unix, windows] = await Promise.all([fixtureDir(from), dir].map((root) => getAdapter(from).read(root, { scope: 'project', kinds: ALL })));
    for (const to of HARNESS_IDS) {
      const [expected, actual] = [unix!, windows!].map((source) => {
        const { files, diagnostics } = getAdapter(to).plan(source, { kinds: ALL });
        return { files: files.map((file) => ({ path: file.path, mode: file.mode, merge: file.merge, content: lf(file.content) })), diagnostics: diagnostics.map((d) => lf(JSON.stringify(d).replaceAll('\\r\\n', '\\n'))) };
      });
      expect(actual, `${from} -> ${to}`).toEqual(expected);
    }
  });

  it('in the output is no drift, and a second conversion changes nothing', async () => {
    const [src, plain, out] = ['src', 'plain', 'out'].map((name) => path.join(dir, name)) as [string, string, string];
    await checkOut(fixtureDir('gemini-cli'), src);
    for (const to of ['cursor', 'opencode', 'codex', 'aider', 'claude-code'] as HarnessId[]) {
      const opts = { from: 'gemini-cli' as const, src, to };
      await convert({ ...opts, src: fixtureDir('gemini-cli'), out: path.join(plain, to) });
      await checkOut(path.join(plain, to), path.join(out, to));
      const contents = async (): Promise<string[]> =>
        Promise.all((await listFilesRel(path.join(out, to))).map(async (rel) => `${rel}\n${await fs.readFile(path.join(out, to, rel), 'latin1')}`));
      const before = await contents();
      const checked = await check({ ...opts, out: path.join(out, to) });
      expect(checked.targets[0]!.files.filter((file) => file.status !== 'in-sync'), to).toEqual([]);
      const again = await convert({ ...opts, out: path.join(out, to), force: true });
      expect(again.targets[0]!.write!.errors).toEqual([]);
      expect(await contents()).toEqual(before);
    }
  });

  it('of an existing text is kept, but never given to a script', async () => {
    for (const name of ['a.md', 'hook.sh']) await fs.writeFile(path.join(dir, name), 'old\r\ntext\r\n');
    const files = [{ path: 'a.md', content: 'new\ntext\n' }, { path: 'hook.sh', content: 'old\ntext\n', mode: 0o755 }];
    await writePlannedFiles(dir, files, { force: true });
    expect(await read('a.md')).toBe('new\r\ntext\r\n');
    expect(await read('hook.sh')).toBe('old\ntext\n');
    expect((await comparePlannedFiles(dir, [files]))[0]!.map((file) => file.status)).toEqual(['in-sync', 'in-sync']);
  });
});

describe('user settings on Windows', () => {
  it('that are not where harness-bridge looks give a warning', async () => {
    const found = async (scope: 'user' | 'project'): Promise<unknown[]> =>
      (await getAdapter('zed').read(dir, { scope, kinds: ALL })).diagnostics.filter((d) => d.message.includes('%APPDATA%\\Zed'));
    pretend('win32');
    expect(await found('user')).toHaveLength(1);
    expect(await found('project')).toEqual([]);
    const source = await getAdapter('claude-code').read(fixtureDir('claude-code'), { scope: 'project', kinds: ALL });
    const user = { ...source, instructions: source.instructions.map((item) => ({ ...item, scope: 'user' as const })) };
    const { files, diagnostics } = getAdapter('windsurf').plan(user, { kinds: ['instructions'] });
    expect(files.map((file) => file.path)).toContain('.config/devin/AGENTS.md');
    expect(diagnostics.filter((d) => d.message.includes('%APPDATA%\\devin'))).toHaveLength(1);
    pretend('linux');
    expect(await found('user')).toEqual([]);
  });
});
