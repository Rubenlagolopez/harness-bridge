/** C-6: `--via` runs A -> B -> C in one command and says which step lost what. */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ARTIFACT_KINDS,
  check,
  ConfigError,
  convert,
  getAdapter,
  implementedAdapters,
  type ConvertOptions,
  type Diagnostic,
  type HarnessId,
} from '../../src/index.js';
import { withTempTree } from '../../src/util/temp-tree.js';
import { ALL, fixtureDir, listFilesRel, makeTempDir, PROJECT_ROOT, readFixture, removeDir, runCli, writePlan } from '../helpers.js';
import { prepareSecretFixture, SENTINELS } from '../secret-fixtures.js';

const posix = process.platform !== 'win32';

let dir: string;
let out: string;
let tmp: string;
beforeEach(async () => {
  dir = await makeTempDir('hb-via-');
  [out, tmp] = [path.join(dir, 'out'), path.join(dir, 'tmp')];
  await fs.mkdir(tmp);
  // The second one is for Windows.
  for (const name of ['TMPDIR', 'TEMP']) vi.stubEnv(name, tmp);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await removeDir(dir);
});

const leftovers = async (): Promise<string[]> => (await fs.readdir(tmp)).filter((name) => name.startsWith('harness-bridge-'));
const claude = (via: HarnessId[], to: HarnessId | HarnessId[], more: Partial<ConvertOptions> = {}): ConvertOptions => ({
  from: 'claude-code', via, to, src: fixtureDir('claude-code'), out, ...more,
});
const stages = (diagnostics: Diagnostic[]): (string | undefined)[] => [...new Set(diagnostics.map((d) => d.stage))];

describe('convert with via', () => {
  it('writes the same files as two separate conversions, for every harness in between', async () => {
    const source = await readFixture('claude-code');
    for (const { id } of implementedAdapters()) {
      if (id === 'claude-code') continue;
      const middle = path.join(dir, `middle-${id}`);
      await writePlan(middle, getAdapter(id).plan(source, { kinds: ALL }).files);
      const bundle = await getAdapter(id).read(middle, { scope: 'project', kinds: ALL });
      const to = id === 'opencode' ? 'cursor' : 'opencode';
      const expected = getAdapter(to).plan(bundle, { kinds: ALL });

      const { targets, via, source: read } = await convert(claude([id], to, { dryRun: true }));
      expect(via).toEqual([id]);
      expect(targets[0]!.files, `via ${id}`).toEqual(expected.files);
      // The source is reported as it was read, and every loss names its step.
      expect(read.source).toBe('claude-code');
      expect(stages(targets[0]!.diagnostics).filter((s) => s !== `claude-code -> ${id}` && s !== `${id} -> ${to}`), `via ${id}`).toEqual([]);
      const last = targets[0]!.diagnostics.filter((d) => d.stage === `${id} -> ${to}`);
      expect(last.map(({ stage, ...d }) => d)).toEqual(expected.diagnostics);
    }
    expect(await leftovers()).toEqual([]);
  });

  it('warns about kinds that do not come out of a step as what they were', async () => {
    const { targets } = await convert(claude(['aider'], 'opencode', { dryRun: true }));
    const flat = targets[0]!.diagnostics.filter((d) => d.message.startsWith('None of the'));
    expect(flat.map((d) => d.kind)).toEqual(ARTIFACT_KINDS.filter((kind) => kind !== 'instructions'));
    expect(flat.every((d) => d.level === 'warn' && d.stage === 'claude-code -> aider')).toBe(true);
    const cursor = await convert(claude(['cursor'], 'opencode', { dryRun: true }));
    expect(cursor.targets[0]!.diagnostics.filter((d) => d.message.startsWith('None of the')).map((d) => d.kind)).toEqual(['commands']);
  });

  it('takes several steps, and several targets', async () => {
    const { targets } = await convert(claude(['cursor', 'grok'], ['opencode', 'codex'], { dryRun: true }));
    expect(targets.map((t) => stages(t.diagnostics))).toEqual([
      ['claude-code -> cursor', 'cursor -> grok', 'grok -> opencode'],
      ['claude-code -> cursor', 'cursor -> grok', 'grok -> codex'],
    ]);
    // Going back to the source harness is fine: A -> B -> A shows what B can hold.
    expect((await convert(claude(['cursor'], 'claude-code', { dryRun: true }))).targets[0]!.files.length).toBeGreaterThan(5);
  });

  it('is the same for check', async () => {
    const written = await convert(claude(['cursor'], 'opencode'));
    expect(written.targets[0]!.write).toMatchObject({ conflicts: [], errors: [] });
    const checked = await check(claude(['cursor'], 'opencode'));
    expect(checked).toMatchObject({ inSync: true, via: ['cursor'] });
    expect(checked.targets[0]!.diagnostics).toEqual(written.targets[0]!.diagnostics);
    expect((await check(claude([], 'opencode'))).inSync).toBe(false);
  });

  it('only sends the wanted kinds through, also when a step turns them into another kind', async () => {
    const { targets } = await convert(claude(['aider'], 'opencode', { kinds: ['skills'], dryRun: true }));
    expect(targets[0]!.files.map((f) => f.path)).toEqual(['AGENTS.md']);
    expect(targets[0]!.files[0]!.content).toContain('Deploy');
    expect(targets[0]!.files[0]!.content).not.toContain('Use 2-space indentation');
  });

  it('applies a model map once, and entries for a harness in between at its step', async () => {
    const src = path.join(dir, 'src');
    await fs.mkdir(path.join(src, '.claude', 'agents'), { recursive: true });
    await fs.writeFile(path.join(src, '.claude', 'agents', 'a.md'), '---\nname: a\ndescription: b\nmodel: one\n---\nBody\n');
    const modelOf = async (modelMap: Record<string, string>): Promise<unknown> => {
      const { targets } = await convert({ from: 'claude-code', via: ['cursor'], to: 'kiro', src, out, modelMap, dryRun: true });
      return /^model: (.*)$/m.exec(String(targets[0]!.files[0]!.content))?.[1];
    };
    expect(await modelOf({ one: 'two', two: 'three' })).toBe('two');
    expect(await modelOf({ 'cursor:one': 'two', two: 'three' })).toBe('three');
    expect(await modelOf({ 'kiro:one': 'four', one: 'two' })).toBe('four');
  });

  it('keeps the user scope', async () => {
    const home = path.join(dir, 'home');
    await fs.mkdir(path.join(home, '.claude', 'skills', 'a'), { recursive: true });
    await fs.writeFile(path.join(home, '.claude', 'CLAUDE.md'), 'Be brief.\n');
    await fs.writeFile(path.join(home, '.claude', 'skills', 'a', 'SKILL.md'), '---\nname: a\ndescription: b\n---\nBody\n');
    const opts: ConvertOptions = { from: 'claude-code', to: 'opencode', src: home, out, scope: 'user', dryRun: true };
    const paths = async (via: HarnessId[]): Promise<string[]> => (await convert({ ...opts, via })).targets[0]!.files.map((f) => f.path);
    expect(await paths(['copilot'])).toEqual(['.config/opencode/AGENTS.md', '.config/opencode/skills/a/SKILL.md']);
    expect(await paths(['copilot'])).toEqual(await paths([]));
  });

  it('refuses steps that do nothing and unknown harnesses, before writing anything', async () => {
    await expect(convert(claude(['claude-code'], 'opencode'))).rejects.toThrow(ConfigError);
    await expect(convert(claude(['cursor'], ['opencode', 'cursor']))).rejects.toThrow("'claude-code -> cursor -> cursor' converts 'cursor' to itself");
    await expect(check(claude(['cursor', 'cursor'], 'opencode'))).rejects.toThrow(ConfigError);
    await expect(convert(claude(['nope' as HarnessId], 'opencode'))).rejects.toThrow("Unknown harness id 'nope'");
    await expect(fs.access(out)).rejects.toThrow();
  });
});

describe('secrets in a chain', () => {
  const leaks = (text: string): string[] => SENTINELS.filter((secret) => text.includes(secret));

  it('are written by copy only, whatever harness is in between', async () => {
    const copied = new Set<HarnessId>();
    for (const from of ['claude-code', 'codex', 'opencode', 'kiro'] as const) {
      const src = await prepareSecretFixture(from);
      try {
        for (const { id } of implementedAdapters()) {
          if (id === from) continue;
          const to = (['cursor', 'copilot', 'codex', 'zed'] as const).filter((target) => target !== id);
          for (const secrets of ['copy', 'env', 'strip'] as const) {
            const label = `${from} -> ${id} (${secrets})`;
            const { targets } = await convert({ from, via: [id], to: [...to], src, out, secrets, dryRun: true });
            for (const target of targets) {
              const files = target.files.map((f) => String(f.content)).join('\n');
              if (secrets !== 'copy') expect(leaks(files), `${label} -> ${target.id} files`).toEqual([]);
              else if (leaks(files).length > 0) copied.add(id);
              expect(leaks(JSON.stringify([target.diagnostics, target.variables, target.preview, target.validation])), label).toEqual([]);
              for (const { name } of target.variables ?? []) expect(files, `${label}: ${name}`).toContain(name);
              // Only the last step decides, so only that one talks about it.
              const about = target.diagnostics.filter((d) => /replaced by environment variables|values left out/.test(d.message));
              expect(stages(about).every((stage) => stage === `${id} -> ${target.id}`), label).toBe(true);
              if (secrets === 'copy') expect(about).toEqual([]);
            }
          }
        }
      } finally {
        await removeDir(src);
      }
    }
    // The check above would prove nothing if no secret came through at all.
    expect(copied.size).toBeGreaterThan(8);
    expect(await leftovers()).toEqual([]);
  }, 120_000);

  it.each(['copy', 'env', 'strip'] as const)('do not show up in any output with --secrets %s', async (secrets) => {
    const src = await prepareSecretFixture('claude-code');
    try {
      const report = path.join(dir, 'report.md');
      const args = ['--from', 'claude-code', '--via', 'kiro', '--to', 'cursor', '--src', src, '--out', out, '--secrets', secrets, '--no-config'];
      const dry = runCli(['convert', ...args, '--dry-run', '--report', report]);
      const json = runCli(['convert', ...args, '--json']);
      expect([dry.status, json.status], dry.stderr + json.stderr).toEqual([0, 0]);
      const config = await fs.readFile(path.join(out, '.cursor', 'mcp.json'), 'utf8');
      expect(leaks(config).length > 0).toBe(secrets === 'copy');
      expect(config.includes('${env:API_KEY}')).toBe(secrets === 'env');
      await fs.rm(path.join(out, '.cursor', 'mcp.json'));
      const diff = runCli(['check', ...args, '--diff']);
      expect(diff.status).toBe(1);

      const markdown = await fs.readFile(report, 'utf8');
      const texts = [dry.stdout, dry.stderr, json.stdout, json.stderr, diff.stdout, diff.stderr, markdown];
      expect(leaks(texts.join('\n'))).toEqual([]);
      for (const text of [dry.stdout, diff.stdout, markdown]) expect(/^API_KEY=$/m.test(text)).toBe(secrets === 'env');
      const variables = (JSON.parse(json.stdout) as { targets: { variables?: { name: string }[] }[] }).targets[0]!.variables ?? [];
      expect(variables.some((v) => v.name === 'API_KEY')).toBe(secrets === 'env');
      expect(await leftovers()).toEqual([]);
    } finally {
      await removeDir(src);
    }
  });

  it('cannot be combined with copying hook scripts', async () => {
    const both = claude(['cursor'], 'opencode', { copyHookScripts: true });
    await expect(convert(both)).rejects.toThrow(ConfigError);
    await expect(check(both)).rejects.toThrow('hook scripts cannot be copied in a chain');
    const args = ['--from', 'claude-code', '--via', 'cursor', '--to', 'codex', '--src', fixtureDir('claude-code'), '--out', out];
    const flag = runCli(['convert', ...args, '--copy-hook-scripts']);
    expect(flag).toMatchObject({ status: 2, stderr: expect.stringContaining('--no-copy-hook-scripts') });
    await expect(fs.access(out)).rejects.toThrow();

    // The config file asks for the scripts, so the message has to name a way out that works.
    const config = path.join(dir, '.harness-bridge.json');
    await fs.writeFile(config, '{ "copyHookScripts": true }');
    expect(runCli(['convert', ...args, '--config', config]).status).toBe(2);
    expect(runCli(['convert', ...args, '--config', config, '--no-copy-hook-scripts']).status).toBe(0);
    expect(await leftovers()).toEqual([]);
  });

  it('report the hook scripts once, at the first step', async () => {
    const { targets } = await convert(claude(['cursor', 'grok'], 'codex', { dryRun: true }));
    const scripts = targets[0]!.diagnostics.filter((d) => d.message.includes('.claude/hooks/lint.sh'));
    expect(scripts.length).toBeGreaterThan(0);
    expect(stages(scripts)).toEqual(['claude-code -> cursor']);
  });
});

describe('the temporary directory', () => {
  it('is private and removed, also when a step fails', async () => {
    const read = getAdapter('cursor').read;
    let seen = '';
    const spy = vi.spyOn(getAdapter('cursor'), 'read').mockImplementation(async (root, opts) => {
      seen = root;
      if (posix) expect((await fs.stat(root)).mode & 0o777).toBe(0o700);
      expect(await fs.readFile(path.join(root, '.cursor', 'mcp.json'), 'utf8')).toContain('super-secret');
      return read(root, opts);
    });
    const result = await convert(claude(['cursor'], 'opencode', { dryRun: true }));
    expect(path.dirname(seen)).toBe(tmp);
    expect(await leftovers()).toEqual([]);
    expect(JSON.stringify(result.targets[0]!.diagnostics)).not.toContain(path.basename(seen));

    spy.mockRejectedValue(new Error('cannot read'));
    await expect(convert(claude(['cursor'], 'opencode'))).rejects.toThrow('cannot read');
    expect(await leftovers()).toEqual([]);
  });

  it('leaves no signal handlers behind', async () => {
    const count = (): number => process.listenerCount('SIGINT') + process.listenerCount('exit');
    const before = count();
    await withTempTree(async () => withTempTree(async () => expect(count()).toBe(before + 2)));
    expect(count()).toBe(before);
  });

  it.runIf(posix).each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)('is removed when the process gets a %s', async (signal) => {
    const script = path.join(dir, 'hold.mts');
    const module = path.join(PROJECT_ROOT, 'src', 'util', 'temp-tree.ts');
    await fs.writeFile(
      script,
      `import { writeFileSync } from 'node:fs';
       import { withTempTree } from ${JSON.stringify(module)};
       void withTempTree(async (dir) => {
         writeFileSync(dir + '/secret', 'x');
         console.log('ready');
         await new Promise((resolve) => setTimeout(resolve, 30_000));
       });`,
    );
    const child = spawn(process.execPath, ['--import', 'tsx', script], { cwd: PROJECT_ROOT, env: { ...process.env, TMPDIR: tmp } });
    const ended = new Promise<NodeJS.Signals | null>((resolve) => child.on('exit', (_code, by) => resolve(by)));
    await new Promise((resolve) => child.stdout.once('data', resolve));
    expect(await leftovers()).toHaveLength(1);
    child.kill(signal);
    expect(await ended).toBe(signal);
    expect(await leftovers()).toEqual([]);
  });
});

describe('--via CLI', () => {
  const args = ['--from', 'claude-code', '--to', 'opencode', '--src', fixtureDir('claude-code')];

  it('labels every diagnostic in the text, JSON and Markdown output, without secrets', async () => {
    const report = path.join(dir, 'report.md');
    const text = runCli(['convert', ...args, '--via', 'cursor,grok', '--out', out, '--report', report]);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain('Converting claude-code -> cursor -> grok -> opencode (');
    const lines = text.stdout.split('\n').filter((line) => /^ {4}- (info|warn)\//.test(line));
    expect(lines.length).toBeGreaterThan(20);
    expect(lines.filter((line) => !/^ {4}- \w+\/[\w-]+ \((claude-code -> cursor|cursor -> grok|grok -> opencode)\)/.test(line))).toEqual([]);
    const markdown = await fs.readFile(report, 'utf8');
    expect(markdown).toContain('- Via: `cursor`, `grok`');
    expect(markdown).toContain('(cursor -> grok)');

    const json = runCli(['check', ...args, '--via', 'cursor', '--via', 'grok', '--out', out, '--json']);
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({ from: 'claude-code', via: ['cursor', 'grok'], inSync: true });
    expect(text.stdout + markdown + json.stdout).not.toContain('super-secret');
    expect(await listFilesRel(out)).toContain('opencode.json');
    expect(await leftovers()).toEqual([]);
  });

  it('exits 2 for chains that make no sense', () => {
    for (const via of ['claude-code', 'opencode', 'cursor,cursor', 'nope', ',']) {
      const { status, stderr } = runCli(['convert', ...args, '--via', via, '--out', out]);
      expect(status, via).toBe(2);
      expect(stderr, via).not.toBe('');
    }
  });
});
