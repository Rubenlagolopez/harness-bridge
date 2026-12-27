import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { check, convert, type ConvertOptions } from '../../src/index.js';
import { makeTempDir, removeDir } from '../helpers.js';

const failure = vi.hoisted(() => ({ dir: '' }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof fs>();
  return {
    ...real,
    async readdir(dir: string, opts: { withFileTypes: true }) {
      if (dir === failure.dir) throw Object.assign(new Error('cannot enumerate'), { code: 'EIO' });
      return real.readdir(dir, opts);
    },
  };
});

let root: string;
afterEach(() => removeDir(root));

it.each([
  ['claude-code', '.claude/rules/nested', 'rule.md'],
  ['agents-md', 'packages/nested', 'AGENTS.md'],
  ['roo-code', '.roo', 'rule.md'],
  ['zed', '.agents/skills', 'SKILL.md'],
] as const)('stops convert and check when %s cannot list %s', async (from, folder, file) => {
  root = await fs.realpath(await makeTempDir());
  const src = path.join(root, 'src');
  const out = path.join(root, 'out');
  failure.dir = path.join(src, folder);
  await fs.mkdir(failure.dir, { recursive: true });
  await fs.writeFile(path.join(failure.dir, file), 'must survive');
  await fs.writeFile(path.join(src, 'AGENTS.md'), 'readable');
  const opts: ConvertOptions = { from, to: 'cursor', src, out };
  for (const run of [check, convert]) {
    await expect(run(opts)).rejects.toThrow(folder);
    await expect(fs.stat(out)).rejects.toMatchObject({ code: 'ENOENT' });
  }
});
