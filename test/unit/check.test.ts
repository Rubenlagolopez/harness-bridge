/** W-2: `check` compares what `convert` would write with disk and writes nothing. */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  check,
  comparePlannedFiles,
  convert,
  implementedAdapters,
  type CheckedFile,
  type CheckResult,
  type HarnessId,
  type PlannedFile,
} from '../../src/index.js';
import { fixtureDir, makeTempDir, removeDir, runCli } from '../helpers.js';

const posix = process.platform !== 'win32';

let out: string;
beforeEach(async () => {
  out = await makeTempDir('hb-check-');
});
afterEach(async () => {
  await removeDir(out);
});

const at = (rel: string): string => path.join(out, ...rel.split('/'));
const read = (rel: string): Promise<string> => fs.readFile(at(rel), 'utf8');

async function put(rel: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(at(rel)), { recursive: true });
  await fs.writeFile(at(rel), content);
}

/** Everything that a write could change: type, mode, times and content of every entry. */
async function tree(root = out): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const record = async (abs: string): Promise<void> => {
    const st = await fs.lstat(abs);
    const content = st.isFile() ? await fs.readFile(abs, 'base64') : st.isSymbolicLink() ? await fs.readlink(abs) : '<dir>';
    result[path.relative(root, abs)] = `${st.mode} ${st.ino} ${st.mtimeMs} ${content}`;
  };
  await record(root);
  for (const entry of await fs.readdir(root, { recursive: true })) await record(path.join(root, entry));
  return result;
}

const claude = (to: HarnessId | HarnessId[]) => ({ from: 'claude-code' as const, to, src: fixtureDir('claude-code'), out });
const drifted = (result: CheckResult): CheckedFile[] => result.targets.flatMap((t) => t.files).filter((f) => f.status !== 'in-sync');
const one = async (file: PlannedFile): Promise<CheckedFile> => (await comparePlannedFiles(out, [[file]]))[0]![0]!;

describe('check after convert', () => {
  for (const source of implementedAdapters()) {
    it(`${source.id}: every target is in sync, and check writes nothing`, async () => {
      for (const target of implementedAdapters()) {
        const dir = path.join(out, target.id);
        const opts = { from: source.id, to: target.id, src: fixtureDir(source.id), out: dir };
        const missing = await check({ ...opts, diff: true });
        await expect(fs.access(dir), 'check must not create the output directory').rejects.toThrow();
        const planned = missing.targets[0]!.files;
        expect(planned.every((f) => f.status === 'missing' && f.diff !== undefined)).toBe(true);
        expect(missing.inSync).toBe(planned.length === 0);

        const written = await convert(opts);
        expect(written.targets[0]!.write).toMatchObject({ conflicts: [], errors: [] });
        // Checked paths are the written paths.
        expect(planned.map((f) => f.path)).toEqual(written.targets[0]!.write!.written.map((w) => w.path));
        const before = await tree();
        const result = await check({ ...opts, diff: true });
        expect(drifted(result), `${source.id} -> ${target.id}`).toEqual([]);
        expect(result.inSync).toBe(true);
        expect(await tree()).toEqual(before);
      }
    }, 60_000);
  }
});

describe('drift', () => {
  it('reports an edited non-merge file as drift, not as a conflict', async () => {
    await convert(claude('opencode'));
    await fs.appendFile(at('AGENTS.md'), 'edited\n');
    await fs.rm(at('.opencode/commands/review.md'));
    const result = await check({ ...claude('opencode'), diff: true });
    expect(result.inSync).toBe(false);
    expect(drifted(result)).toMatchObject([
      { path: 'AGENTS.md', status: 'changed' },
      { path: '.opencode/commands/review.md', status: 'missing' },
    ]);
    expect(drifted(result)[0]).not.toHaveProperty('message');
    expect(drifted(result)[0]!.diff).toMatch(/^--- a\/AGENTS\.md\n\+\+\+ b\/AGENTS\.md\n@@ .* @@\n[\s\S]*^-edited$/m);
    expect(drifted(result)[1]!.diff).toMatch(/^--- \/dev\/null\n/);
  });

  it('a shared config is in sync while merging into it changes nothing', async () => {
    const file: PlannedFile = { path: 'c.json', merge: 'json', content: '{"a":{"b":1}}' };
    await put('c.json', '{\n  // mine\n  "a": { "b": 1, "own": true }, "other": 2 }\n');
    expect((await one(file)).status).toBe('in-sync');
    await put('c.json', '{ "a": { "b": 2 }, "other": 2 }\n');
    const changed = await one(file);
    expect(changed).toMatchObject({ status: 'changed' });
    expect(Buffer.from(changed.after!).toString()).toBe('{ "a": { "b": 1 }, "other": 2 }\n');
  });

  it('checks the existing opencode.jsonc instead of opencode.json', async () => {
    await put('opencode.jsonc', '{\n  // mine\n  "theme": "x",\n}\n');
    const before = await check(claude('opencode'));
    expect(before.targets[0]!.files.at(-1)).toMatchObject({ path: 'opencode.jsonc', plannedPath: 'opencode.json', status: 'changed' });
    await convert(claude('opencode'));
    expect((await check(claude('opencode'))).inSync).toBe(true);
    await expect(read('opencode.json')).rejects.toThrow();
  });

  it('reports a shared config that cannot be merged, without quoting it', async () => {
    for (const [merge, name] of [['json', 'c.json'], ['toml', 'c.toml'], ['yaml', 'c.yml']] as const) {
      await put(name, 'a: [ = {\nAPI_KEY = hb-sentinel-broken\n');
      const file = await one({ path: name, merge, content: merge === 'toml' ? 'a = 1' : '{"a": 1}' });
      expect(file).toMatchObject({ status: 'changed', message: expect.stringMatching(/cannot be merged/) });
      expect(file.message).not.toContain('sentinel');
    }
  });

  it.runIf(posix)('a wrong executable bit is drift; other mode bits are not', async () => {
    const file: PlannedFile = { path: 'hook.sh', content: 'x\n', mode: 0o755 };
    await put('hook.sh', 'x\n');
    await fs.chmod(at('hook.sh'), 0o644);
    expect(await one(file)).toMatchObject({ status: 'changed', message: 'the file should be executable' });
    for (const mode of [0o755, 0o775, 0o700]) {
      await fs.chmod(at('hook.sh'), mode);
      expect((await one(file)).status).toBe('in-sync');
    }
    // Without a planned mode convert keeps whatever is there.
    expect((await one({ path: 'hook.sh', content: 'x\n' })).status).toBe('in-sync');
  });

  it.runIf(posix)('files convert cannot write are blocked, even with the right content', async () => {
    const outside = await makeTempDir('hb-outside-');
    try {
      await fs.writeFile(path.join(outside, 'f'), 'x');
      await fs.symlink(path.join(outside, 'f'), at('link'));
      await fs.symlink(outside, at('dir'));
      await fs.mkdir(at('folder'));
      await put('plain', 'x');
      for (const [name, message] of [
        ['link', /symlink/],
        ['dir/f', /symlink/],
        ['folder', /directory/],
        ['plain/child', /ENOTDIR/],
      ] as const) {
        expect(await one({ path: name, content: 'x' })).toMatchObject({ status: 'blocked', message: expect.stringMatching(message) });
      }
      const invalid = await one({ path: 'new.json', merge: 'json', content: '{' });
      expect(invalid).toMatchObject({ status: 'blocked', message: expect.stringMatching(/planned JSON is invalid/) });
    } finally {
      await removeDir(outside);
    }
  });

  it('rejects unsafe plans like convert does', async () => {
    await expect(comparePlannedFiles(out, [[{ path: '../x', content: '' }]])).rejects.toThrow(/escaping/);
    await expect(comparePlannedFiles(out, [[{ path: 'x', content: '' }, { path: 'x', content: '' }]])).rejects.toThrow(/Duplicate/);
  });
});

describe('several targets that share paths', () => {
  it('compares a shared path with what the last target leaves there', async () => {
    const plans: PlannedFile[][] = [
      [{ path: 'A.md', content: 'first\n' }, { path: 'c.json', merge: 'json', content: '{"k":1,"one":1}' }],
      [{ path: 'A.md', content: 'second\n' }, { path: 'c.json', merge: 'json', content: '{"k":2,"two":2}' }],
    ];
    await put('A.md', 'second\n');
    await put('c.json', '{"k":2,"one":1,"two":2}');
    const same = await comparePlannedFiles(out, plans);
    expect(same.flat().map((f) => f.status)).toEqual(['in-sync', 'in-sync', 'in-sync', 'in-sync']);
    expect(same[0]![0]!.notes?.join()).toMatch(/later target also writes/);

    await put('A.md', 'first\n');
    const changed = await comparePlannedFiles(out, plans);
    expect(changed.map((files) => files[0]!.status)).toEqual(['changed', 'changed']);
    expect(changed.map((files) => files[0]!.after !== undefined)).toEqual([false, true]);
  });

  it('is in sync after convert --force to all of them', async () => {
    const all = implementedAdapters().map((a) => a.id).filter((id) => id !== 'claude-code');
    const written = await convert({ ...claude(all), force: true });
    expect(written.targets.flatMap((t) => [...t.write!.conflicts, ...t.write!.errors])).toEqual([]);
    expect(drifted(await check(claude(all)))).toEqual([]);
  });
});

describe('secrets in check output', () => {
  const DISK = 'hb-sentinel-on-disk-1';
  const SOURCE = 'hb-sentinel-in-source-2';

  /** Claude Code project with secrets in MCP env and headers. */
  async function source(): Promise<string> {
    const src = path.join(out, 'src');
    await fs.cp(fixtureDir('claude-code'), src, { recursive: true });
    const file = path.join(src, '.mcp.json');
    const config = JSON.parse(await fs.readFile(file, 'utf8'));
    config.mcpServers['local-tools'].env.API_KEY = SOURCE;
    config.mcpServers['api-server'].headers.Authorization = `Bearer ${SOURCE}`;
    await fs.writeFile(file, JSON.stringify(config));
    return src;
  }

  it('hides them in every target format, also when nothing else differs', async () => {
    const src = await source();
    let compared = 0;
    for (const target of implementedAdapters()) {
      const dir = path.join(out, target.id);
      const opts = { from: 'claude-code' as const, to: target.id, src, out: dir, diff: true };
      const fresh = JSON.stringify((await check(opts)).targets);
      expect(fresh, target.id).not.toContain('sentinel');
      await convert(opts);
      // Same files with another secret.
      for (const file of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
        if (!file.isFile()) continue;
        const abs = path.join(file.parentPath, file.name);
        const text = await fs.readFile(abs, 'utf8');
        if (text.includes(SOURCE)) await fs.writeFile(abs, text.replaceAll(SOURCE, DISK));
      }
      const result = await check(opts);
      expect(JSON.stringify(result.targets), target.id).not.toContain('sentinel');
      for (const file of drifted(result)) {
        expect(file.diff, `${target.id} ${file.path}`).toMatch(/^Masked value differs in .*(API_KEY|Authorization)/m);
        compared += 1;
      }
    }
    expect(compared).toBeGreaterThan(8);
  }, 60_000);

  it('hides them in text, --json and --report, for commented, broken and malformed files too', async () => {
    const src = await source();
    const dir = path.join(out, 'target');
    const report = path.join(out, 'report.md');
    const disk: [HarnessId, string, string][] = [
      ['opencode', 'opencode.jsonc', `{\n  // "API_KEY": "${DISK}"\n  "mcp": { "local-tools": { "environment": { "API_KEY": "${DISK}" } } },\n}\n`],
      ['opencode', 'opencode.jsonc', `{ "mcp": { "x": { "environment": { "API_KEY": "${DISK}" `],
      ['codex', '.codex/config.toml', `# token ${DISK}\n[mcp_servers.local-tools.env]\nAPI_KEY = "${DISK}"\n`],
      ['codex', '.codex/config.toml', `[mcp_servers.local-tools.env]\nAPI_KEY = ${DISK}\n`],
      ['copilot', '.github/skills/deploy/SKILL.md', `---\napi-key: ${DISK}\nenv: {A: ${DISK}}\n---\nBody\n`],
      ['copilot', '.github/skills/deploy/SKILL.md', `---\napi-key: [${DISK}\n---\nBody\n`],
      ['aider', '.aider.conf.yml', `# key ${DISK}\napi-key: ${DISK}\n`],
      ['aider', '.aider.conf.yml', `api-key: [${DISK}\n`],
    ];
    for (const [to, file, content] of disk) {
      await fs.rm(dir, { recursive: true, force: true });
      await put(`target/${file}`, content);
      const args = ['check', '--from', 'claude-code', '--to', to, '--src', src, '--out', dir, '--diff'];
      const text = runCli([...args, '--report', report]);
      const json = runCli([...args, '--json']);
      expect(text.status, text.stderr).toBe(1);
      expect(json.status, json.stderr).toBe(1);
      const status = JSON.parse(json.stdout).targets[0].files.find((f: CheckedFile) => f.path === file)?.status;
      // Convert keeps the unrelated aider keys, so only the added `read:` differs there.
      expect(status, `${to} ${file}`).toBe('changed');
      for (const output of [text.stdout, text.stderr, json.stdout, json.stderr, await fs.readFile(report, 'utf8')]) {
        expect(output, `${to} ${file}: ${content}`).not.toContain('sentinel');
      }
      // The conflict message of convert must not quote the broken file either.
      const converted = runCli(['convert', ...args.slice(1, -1)]);
      expect(converted.stdout + converted.stderr).not.toContain('sentinel');
    }
  }, 120_000);

  it('does not quote malformed source files in diagnostics', async () => {
    const files: [HarnessId, string, string][] = [
      ['codex', '.codex/config.toml', `[mcp_servers.x.env]\nAPI_KEY = ${SOURCE}\n`],
      ['aider', '.aider.conf.yml', `api-key: [${SOURCE}\nread: x\n`],
      ['roo-code', '.roomodes', `customModes: [${SOURCE}\nx: y\n`],
      ['claude-code', '.mcp.json', `{"mcpServers": {"x": {"env": {"API_KEY": ${SOURCE}}}}}`],
      ['copilot', '.github/hooks/h.json', `{"API_KEY": ${SOURCE}}`],
      ['claude-code', '.claude/skills/a/SKILL.md', `---\nname: a\napi-key: "a" ${SOURCE}\n---\nBody\n`],
    ];
    for (const [from, file, content] of files) {
      await fs.rm(out, { recursive: true, force: true });
      await put(file, content);
      const result = await check({ from, to: 'opencode', src: out, out });
      expect(result.source.diagnostics.some((d) => d.code === 'parse-error'), `${from} ${file}`).toBe(true);
      expect(JSON.stringify(result.source.diagnostics), `${from} ${file}`).not.toContain('sentinel');
    }
  });
});

describe('check CLI', () => {
  const args = ['--from', 'claude-code', '--to', 'opencode', '--src', fixtureDir('claude-code')];

  it('exits 0 in sync, 1 on drift, 2 on bad usage, and writes nothing', async () => {
    const run = (...extra: string[]) => runCli(['check', ...args, '--out', out, ...extra]);
    expect(runCli(['convert', ...args, '--out', out]).status).toBe(0);
    const before = await tree();
    const same = run('--diff');
    expect(same.status, same.stderr).toBe(0);
    expect(same.stdout).toContain('Checking claude-code -> opencode');
    expect(same.stdout).toContain('Loss report (opencode):');
    expect(same.stdout).toMatch(/Result: in sync: 13 file\(s\) checked/);
    expect(await tree()).toEqual(before);

    await fs.appendFile(at('AGENTS.md'), 'edited\n');
    const edited = await tree();
    const drift = run();
    expect(drift.status).toBe(1);
    expect(drift.stdout).toContain('  CHANGED AGENTS.md\n');
    expect(drift.stdout).not.toContain('-edited');
    expect(drift.stdout).not.toMatch(/conflict|--force/i);
    expect(drift.stdout).toMatch(/Result: drift: 1 of 13/);
    expect(run('--diff').stdout).toContain('-edited');
    expect(await tree()).toEqual(edited);

    expect(run('--to', 'nope').status).toBe(2);
    expect(run('--dry-run').status).toBe(2);
    expect(runCli(['check', '--from', 'claude-code']).status).toBe(2);
    expect(run('--src', path.join(out, 'missing')).status).toBe(1);
  }, 60_000);

  it('has --json and --report with the status, diff and loss report', async () => {
    const report = path.join(out, 'report.md');
    const res = runCli(['check', ...args, '--out', path.join(out, 'x'), '--diff', '--json', '--report', report]);
    expect(res.status, res.stderr).toBe(1);
    const data = JSON.parse(res.stdout);
    expect(data).toMatchObject({ from: 'claude-code', to: ['opencode'], inSync: false });
    expect(data.targets[0].files[0]).toMatchObject({ path: 'AGENTS.md', status: 'missing', diff: expect.stringContaining('/dev/null') });
    expect(data.targets[0].diagnostics.length).toBeGreaterThan(0);
    const text = await fs.readFile(report, 'utf8');
    expect(text).toContain('- Mode: check (nothing written)');
    expect(text).toContain('- missing `AGENTS.md`');
    expect(text).toContain('## Loss report by kind');
    expect(await fs.readdir(out)).toEqual(['report.md']);
  });
});

describe('convert --dry-run', () => {
  it('shows the file it would really write', async () => {
    await put('opencode.jsonc', '{}\n');
    const args = ['convert', '--from', 'claude-code', '--to', 'opencode', '--src', fixtureDir('claude-code'), '--out', out, '--dry-run'];
    const before = await tree();
    const text = runCli(args);
    expect(text.status, text.stderr).toBe(0);
    expect(text.stdout).toContain('plan opencode.jsonc [merge json]');
    expect(text.stdout).toMatch(/NOTE opencode\.jsonc: merged into the existing opencode\.jsonc/);
    const json = JSON.parse(runCli([...args, '--json']).stdout);
    expect(json.targets[0].files.at(-1)).toMatchObject({ path: 'opencode.jsonc', plannedPath: 'opencode.json' });
    expect(await tree()).toEqual(before);
  });
});
