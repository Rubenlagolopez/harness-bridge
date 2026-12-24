/** S-2: atomic replacement of files and rollback when a write fails mid-run. */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writePlannedFiles, type PlannedFile } from '../../src/index.js';
import { fixtureDir, listFilesRel, makeTempDir, removeDir, runCli } from '../helpers.js';

type Rename = typeof fs.rename;

/** Called instead of the real rename when set, so tests can fail or race a write. */
const hooks = vi.hoisted(() => ({ rename: undefined as ((from: string, to: string, real: Rename) => Promise<void>) | undefined }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof fs>();
  const rename = (from: string, to: string): Promise<void> =>
    hooks.rename ? hooks.rename(from, to, real.rename) : real.rename(from, to);
  return { ...real, rename };
});

const posix = process.platform !== 'win32';

let out: string;
beforeEach(async () => {
  out = await makeTempDir('hb-atomic-');
});
afterEach(async () => {
  hooks.rename = undefined;
  await removeDir(out);
});

const read = (rel: string): Promise<string> => fs.readFile(path.join(out, rel), 'utf8');
const modeOf = async (rel: string): Promise<number> => (await fs.stat(path.join(out, rel))).mode & 0o777;

/** Every file and directory below `out`, with file contents. */
async function tree(): Promise<Record<string, string>> {
  const entries = await fs.readdir(out, { recursive: true, withFileTypes: true });
  const result: Record<string, string> = {};
  for (const entry of entries) {
    const abs = path.join(entry.parentPath, entry.name);
    result[path.relative(out, abs).split(path.sep).join('/')] = entry.isFile() ? await fs.readFile(abs, 'utf8') : '<dir>';
  }
  return result;
}

function failOn(name: string): void {
  hooks.rename = async (from, to, real) => {
    if (path.basename(to) === name) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    await real(from, to);
  };
}

describe('atomic writes', () => {
  it('writes through an unpredictable sibling and leaves no temporary files', async () => {
    await fs.writeFile(path.join(out, 'a.txt'), 'old');
    const seen: string[] = [];
    hooks.rename = async (from, to, real) => {
      expect(path.dirname(from)).toBe(path.dirname(to));
      seen.push(path.basename(from));
      // Until the rename the old content is still there, complete.
      if (path.basename(to) === 'a.txt') expect(await read('a.txt')).toBe('old');
      await real(from, to);
    };
    const res = await writePlannedFiles(
      out,
      [
        { path: 'a.txt', content: 'new' },
        { path: 'd/b.txt', content: 'b' },
      ],
      { force: true },
    );
    expect(res).toEqual({
      written: [
        { path: 'a.txt', action: 'overwritten' },
        { path: 'd/b.txt', action: 'created' },
      ],
      conflicts: [],
      errors: [],
    });
    expect(new Set(seen).size).toBe(2);
    for (const name of seen) expect(name).toMatch(/^\.hb-[0-9a-f]{24}\.tmp$/);
    expect(await listFilesRel(out)).toEqual(['a.txt', 'd/b.txt']);
  });

  it.runIf(posix)('keeps the mode of an existing file unless the plan sets one', async () => {
    for (const name of ['merge.json', 'force.sh', 'planned.sh']) {
      await fs.writeFile(path.join(out, name), '{}');
      await fs.chmod(path.join(out, name), 0o640);
    }
    const res = await writePlannedFiles(
      out,
      [
        { path: 'merge.json', merge: 'json', content: '{"a":1}' },
        { path: 'force.sh', content: 'x' },
        { path: 'planned.sh', content: '{}', mode: 0o755 },
        { path: 'new.sh', content: 'x', mode: 0o755 },
      ],
      { force: true },
    );
    expect(res.errors).toEqual([]);
    expect(await modeOf('merge.json')).toBe(0o640);
    expect(await modeOf('force.sh')).toBe(0o640);
    expect(await modeOf('planned.sh')).toBe(0o755);
    expect(await modeOf('new.sh')).toBe(0o755);
  });

  it.runIf(posix && process.getuid?.() !== 0)('still refuses to replace a read-only file', async () => {
    await fs.writeFile(path.join(out, 'ro.txt'), 'old', { mode: 0o444 });
    const res = await writePlannedFiles(out, [{ path: 'ro.txt', content: 'new' }], { force: true });
    expect(res.errors).toHaveLength(1);
    expect(await tree()).toEqual({ 'ro.txt': 'old' });
  });
});

describe('rollback', () => {
  const plan: PlannedFile[] = [
    { path: 'conf.json', merge: 'json', content: '{"b":2}' },
    { path: 'same.json', merge: 'json', content: '{"a":1}' },
    { path: 'new/deep/file.txt', content: 'n' },
    { path: 'kept/file.txt', content: 'n' },
    { path: 'last.txt', content: 'l' },
    { path: 'never.txt', content: 'x' },
  ];
  const original = '{\n  "a": 1 // c\n}\n';

  beforeEach(async () => {
    await fs.writeFile(path.join(out, 'conf.json'), original);
    await fs.writeFile(path.join(out, 'same.json'), '{"a":1}');
    await fs.mkdir(path.join(out, 'kept'));
  });

  it('restores changed files, removes created files and directories, and reports it', async () => {
    if (posix) await fs.chmod(path.join(out, 'conf.json'), 0o600);
    const before = await tree();
    failOn('last.txt');
    const res = await writePlannedFiles(out, plan);
    expect(res.errors).toEqual([{ path: 'last.txt', message: 'ENOSPC: no space left on device' }]);
    expect(res.written).toEqual([]);
    expect(res.rollback).toEqual({
      ok: true,
      restored: ['conf.json'],
      removed: ['kept/file.txt', 'new/deep/file.txt'],
      problems: [],
    });
    expect(await tree()).toEqual(before);
    if (posix) expect(await modeOf('conf.json')).toBe(0o600);
  });

  it('reports a rollback that did not work and lists the file as still written', async () => {
    let confWrites = 0;
    hooks.rename = async (from, to, real) => {
      const name = path.basename(to);
      if (name === 'last.txt' || (name === 'conf.json' && ++confWrites === 2)) throw new Error('disk gone');
      await real(from, to);
    };
    const res = await writePlannedFiles(out, plan);
    expect(res.rollback).toMatchObject({ ok: false, restored: [], problems: [{ path: 'conf.json', message: 'disk gone' }] });
    expect(res.written).toEqual([{ path: 'conf.json', action: 'merged' }]);
    expect(await tree()).toEqual({
      'conf.json': '{\n  "a": 1, // c\n  "b": 2\n}\n',
      'same.json': '{"a":1}',
      kept: '<dir>',
    });
  });

  it('rolls back a real failure without mocks: a planned file used as a directory', async () => {
    const before = await tree();
    const res = await writePlannedFiles(out, [
      { path: 'conf.json', merge: 'json', content: '{"b":2}' },
      { path: 'x', content: 'file' },
      { path: 'x/y.txt', content: 'needs a directory' },
    ]);
    expect(res.errors).toMatchObject([{ path: 'x/y.txt' }]);
    expect(res.rollback?.ok).toBe(true);
    expect(await tree()).toEqual(before);
  });

  it('is reported by the CLI, --report and the exit code', async () => {
    const outside = await makeTempDir('hb-outside-');
    try {
      await fs.symlink(outside, path.join(out, '.codex'));
      const report = path.join(outside, 'report.md');
      const res = runCli(
        ['convert', '--from', 'claude-code', '--to', 'codex', '--src', fixtureDir('claude-code'), '--out', out].concat('--report', report),
      );
      expect(res.status).toBe(1);
      expect(res.stdout).toMatch(/ERROR \.codex\/.*symlink/);
      expect(res.stdout).toMatch(/ROLLBACK complete: .* no change from this target was kept/);
      expect(res.stdout).not.toContain('  wrote ');
      expect(await fs.readFile(report, 'utf8')).toMatch(/- ROLLBACK complete/);
      expect(await listFilesRel(outside)).toEqual(['report.md']);
      expect(await fs.readdir(out)).toContain('.codex');
      expect(await fs.readFile(path.join(out, 'conf.json'), 'utf8')).toBe(original);
      expect((await fs.readdir(out)).sort()).toEqual(['.codex', 'conf.json', 'kept', 'same.json']);
    } finally {
      await removeDir(outside);
    }
  });

  it('removes the output directory itself when this run created it, but no directory in use', async () => {
    const nested = path.join(out, 'fresh', 'out');
    failOn('b.txt');
    const files = [
      { path: 'a.txt', content: 'a' },
      { path: 'b.txt', content: 'b' },
    ];
    expect((await writePlannedFiles(nested, files)).rollback?.ok).toBe(true);
    await expect(fs.access(path.join(out, 'fresh'))).rejects.toThrow();

    hooks.rename = async (from, to, real) => {
      if (path.basename(to) === 'b.txt') {
        await fs.writeFile(path.join(nested, 'foreign.txt'), 'not ours');
        throw new Error('fail');
      }
      await real(from, to);
    };
    expect((await writePlannedFiles(nested, files)).rollback?.ok).toBe(true);
    expect(await listFilesRel(nested)).toEqual(['foreign.txt']);
  });
});

describe('changes between the check and the write', () => {
  const plan: PlannedFile[] = [
    { path: 'first.txt', content: '1' },
    { path: 'second.json', merge: 'json', content: '{"b":2}' },
  ];

  /** Run `change` after the preflight, while the first file is being written. */
  function raceWith(change: () => Promise<void>): void {
    hooks.rename = async (from, to, real) => {
      if (path.basename(to) === 'first.txt') await change();
      await real(from, to);
    };
  }

  it('does not overwrite a file edited or created meanwhile', async () => {
    const second = path.join(out, 'second.json');
    raceWith(() => fs.writeFile(second, '{"user":1}'));
    const appeared = await writePlannedFiles(out, plan);
    expect(appeared.errors[0]?.message).toMatch(/appeared during the run/);
    expect(await tree()).toEqual({ 'second.json': '{"user":1}' });

    raceWith(() => fs.writeFile(second, '{"user":2}'));
    const changed = await writePlannedFiles(out, plan);
    expect(changed.errors[0]?.message).toMatch(/changed during the run/);
    expect(await tree()).toEqual({ 'second.json': '{"user":2}' });
  });

  it('does not write through a symlink put in place meanwhile', async () => {
    const outside = await makeTempDir('hb-outside-');
    try {
      await fs.writeFile(path.join(outside, 'secret'), 'untouched');
      raceWith(() => fs.symlink(path.join(outside, 'secret'), path.join(out, 'second.json')));
      const target = await writePlannedFiles(out, plan);
      expect(target.errors[0]?.message).toMatch(/symlink/);
      expect(await fs.readFile(path.join(outside, 'secret'), 'utf8')).toBe('untouched');
      await fs.rm(path.join(out, 'second.json'));

      raceWith(() => fs.symlink(outside, path.join(out, 'dir')));
      const parent = await writePlannedFiles(out, [plan[0]!, { path: 'dir/evil.txt', content: 'x' }]);
      expect(parent.errors[0]?.message).toMatch(/symlink/);
      expect(parent.rollback?.ok).toBe(true);
      expect(await listFilesRel(outside)).toEqual(['secret']);
    } finally {
      await removeDir(outside);
    }
  });
});
