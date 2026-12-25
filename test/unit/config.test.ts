/** W-1: project configuration file, ignore/rename and `init`. */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  chooseStarter,
  check,
  ConfigError,
  convert,
  findConfigFile,
  implementedAdapters,
  loadConfig,
  starterConfig,
  validateConfig,
  type ConvertOptions,
  type RenamableKind,
} from '../../src/index.js';
import { fixtureDir, listFilesRel, makeTempDir, removeDir, runCli } from '../helpers.js';

let dir: string;
beforeEach(async () => {
  dir = await makeTempDir('hb-config-');
});
afterEach(async () => {
  await removeDir(dir);
});

const FILE = '.harness-bridge.json';
const write = (config: unknown, name = FILE): Promise<void> =>
  fs.writeFile(path.join(dir, name), typeof config === 'string' ? config : JSON.stringify(config));
const load = () => loadConfig(path.join(dir, FILE));

describe('validation', () => {
  it('accepts every documented key', () => {
    const config = {
      from: 'claude-code',
      to: ['opencode', 'copilot'],
      kinds: ['skills', 'mcp'],
      scope: 'project',
      src: 'a/../b',
      out: '.',
      options: { copilot: { legacyPrompts: true }, opencode: { configVersion: 2 } },
      ignore: ['./.claude/rules/**', '.claude/skills/x/', 'mcp:internal-*'],
      rename: { skills: { a: 'b', b: 'a' }, mcp: { x: 'y' } },
      secrets: 'env',
      copyHookScripts: true,
    };
    expect(validateConfig(config)).toEqual({
      ...config,
      src: 'b',
      ignore: ['.claude/rules/**', '.claude/skills/x', 'mcp:internal-*'],
    });
    expect(validateConfig({ from: 'auto', to: 'codex' })).toEqual({ from: 'auto', to: ['codex'] });
    expect(validateConfig({})).toEqual({});
  });

  it.each([
    [[], /'config' must be an object/],
    [{ form: 'codex' }, /'form' is not a known key/],
    [{ force: true }, /'force' is not a known key/],
    [{ secrets: 'hide' }, /'secrets' must be one of/],
    [{ copyHookScripts: 'yes' }, /'copyHookScripts' must be true or false/],
    [{ from: 'nope' }, /'from' must be one of/],
    [{ to: [] }, /'to' must be a non-empty list/],
    [{ to: ['codex', 'nope'] }, /'to\[1\]' must be one of/],
    [{ to: 'auto' }, /'to' must be one of/],
    [{ kinds: 'skills' }, /'kinds' must be a non-empty list/],
    [{ kinds: ['skill'] }, /'kinds\[0\]' must be one of/],
    [{ scope: 'global' }, /'scope' must be one of/],
    [{ modelMap: { 'codex:': 'x' } }, /'modelMap.codex:' must name a source model/],
    [{ modelMap: { sonnet: 5 } }, /'modelMap.sonnet' must be a non-empty string/],
    [{ expandImports: 'yes' }, /'expandImports' must be true or false/],
    [{ src: 1 }, /'src' must be a non-empty string/],
    [{ src: '..' }, /'src' must be a relative path inside/],
    [{ out: 'a/../../b' }, /'out' must be a relative path inside/],
    [{ out: '..\\b' }, /'out' must be a relative path inside/],
    [{ out: '/tmp' }, /'out' must be a relative path inside/],
    [{ out: 'C:\\tmp' }, /'out' must be a relative path inside/],
    [{ options: { codex: {} } }, /'options\.codex' is not a known key/],
    [{ options: { copilot: { legacy: true } } }, /'options\.copilot\.legacy' is not a known key/],
    [{ options: { copilot: { legacyPrompts: 'yes' } } }, /'options\.copilot\.legacyPrompts' must be true or false/],
    [{ options: { opencode: { configVersion: 3 } } }, /'options\.opencode\.configVersion' must be one of: 1, 2/],
    [{ ignore: 'x' }, /'ignore' must be a non-empty list/],
    [{ ignore: ['../x'] }, /'ignore\[0\]' must be a relative path inside/],
    [{ ignore: ['a/{b,c}'] }, /'ignore\[0\]' only supports the wildcards/],
    [{ ignore: ['skill:x'] }, /'ignore\[0\] kind' must be one of/],
    [{ ignore: ['permissions:x'] }, /'ignore\[0\]' cannot select permissions/],
    [{ rename: { hooks: { a: 'b' } } }, /'rename\.hooks' is not a known key/],
    [{ rename: { skills: { a: '' } } }, /'rename\.skills\.a' must be a non-empty string/],
    [{ rename: { skills: { a: '../b' } } }, /'rename\.skills\.a' must be a plain name/],
    [{ rename: { skills: { a: 'c', b: 'C' } } }, /'rename\.skills\.b' gives 'b' the same new name as 'a'/],
  ])('rejects %j', (config, message) => {
    expect(() => validateConfig(config)).toThrow(ConfigError);
    expect(() => validateConfig(config)).toThrow(message);
  });

  it('is not fooled by __proto__', () => {
    expect(() => validateConfig(JSON.parse('{"__proto__": {"from": "codex"}}'))).toThrow(/'__proto__' is not a known key/);
  });
});

describe('loading', () => {
  it('reads JSON with comments and resolves paths against the file', async () => {
    await write('\uFEFF// c\n{ "src": "in", "out": "sub/out", }\n');
    expect(await load()).toEqual({
      file: path.join(dir, FILE),
      config: { src: path.join(dir, 'in'), out: path.join(dir, 'sub', 'out') },
    });
  });

  it('names the file in every error', async () => {
    await expect(load()).rejects.toThrow(/Invalid config .*\.harness-bridge\.json: file not found/);
    await write('{ "from": ');
    await expect(load()).rejects.toThrow(/\.harness-bridge\.json: not valid JSON/);
    await write('{ "from": 1 }');
    await expect(load()).rejects.toThrow(/\.harness-bridge\.json: 'from' must be one of/);
  });

  it.runIf(process.platform !== 'win32')('refuses paths that leave the project through a symlink', async () => {
    const outside = await makeTempDir('hb-outside-');
    try {
      await fs.symlink(outside, path.join(dir, 'link'));
      for (const key of ['src', 'out']) {
        await write({ [key]: 'link/new' });
        await expect(load()).rejects.toThrow(new RegExp(`'${key}' leaves the directory`));
      }
    } finally {
      await removeDir(outside);
    }
  });

  it('finds one file and refuses two', async () => {
    expect(await findConfigFile(dir)).toBeUndefined();
    await write({}, '.harness-bridge.jsonc');
    expect(await findConfigFile(dir)).toBe(path.join(dir, '.harness-bridge.jsonc'));
    await write({});
    await expect(findConfigFile(dir)).rejects.toThrow(/Both .* exist/);
  });
});

describe('ignore and rename', () => {
  const run = (overrides: Partial<ConvertOptions>) =>
    convert({ from: 'claude-code', to: 'opencode', src: fixtureDir('claude-code'), out: dir, dryRun: true, ...overrides });

  it('leaves out matching artifacts and reports each one as info', async () => {
    const { source, targets, warnings } = await run({
      ignore: ['.claude/rules/nested', '.claude/commands/**/component.md', 'mcp:*-server', 'hooks:session*'],
    });
    expect(warnings).toBeUndefined();
    expect(source.rules.map((r) => r.name)).toEqual(['api', 'style', 'testing']);
    expect(source.commands.map((c) => c.name)).toEqual(['review']);
    expect(source.mcpServers.map((m) => m.name)).toEqual(['local-tools', 'memory']);
    const infos = source.diagnostics.filter((d) => d.level === 'info');
    expect(infos.map((d) => `${d.code} ${d.kind} ${d.item}`)).toEqual([
      'dropped rules nested-security',
      'dropped commands frontend-component',
      'dropped mcp api-server',
      'dropped mcp sse-server',
      'dropped hooks sessionStart',
    ]);
    expect(infos[0]!.message).toBe("Left out by the ignore pattern '.claude/rules/nested' (.claude/rules/nested/security.md)");
    expect(targets[0]!.files.map((f) => f.path)).not.toContain('.opencode/commands/frontend-component.md');
  });

  it('* stays inside a path segment', async () => {
    const { source } = await run({ ignore: ['.claude/rules/*.md'] });
    expect(source.rules.map((r) => r.name)).toEqual(['nested-security']);
  });

  it('warns about entries that match nothing, but not about kinds that were not read', async () => {
    const overrides = { ignore: ['nope/**', 'skills:nope'], rename: { agents: { nope: 'x' } } };
    expect((await run(overrides)).warnings).toEqual([
      "ignore pattern 'nope/**' matched nothing",
      "ignore pattern 'skills:nope' matched nothing",
      "rename.agents: there is no 'nope' to rename",
    ]);
    expect((await run({ ...overrides, kinds: ['mcp'] })).warnings).toBeUndefined();
  });

  it('renames items and follows them into references', async () => {
    const { source, targets } = await run({
      to: 'claude-code',
      rename: { mcp: { 'api-server': 'backend' }, skills: { deploy: 'ship' } },
    });
    expect(source.permissions?.allow).toContain('mcp:backend:*');
    expect(source.permissions?.allow).not.toContain('mcp:api-server:*');
    const settings = targets[0]!.files.find((f) => f.path === '.claude/settings.json')!.content as string;
    expect(settings).toContain('mcp__backend__');
    expect(settings).not.toContain('mcp__api-server');
    const paths = targets[0]!.files.map((f) => f.path);
    expect(paths).toContain('.claude/skills/ship/scripts/deploy.sh');
    expect(paths.filter((p) => p.startsWith('.claude/skills/deploy/'))).toEqual([]);
  });

  it('updates the agent of a command', async () => {
    const { source } = await run({ from: 'opencode', src: fixtureDir('opencode'), rename: { agents: { planner: 'architect' }, commands: {} } });
    expect(source.agents.map((a) => a.name)).toContain('architect');
    const other = await run({ from: 'opencode', src: fixtureDir('opencode'), rename: { agents: { plan: 'design' } } });
    // 'plan' is a built-in agent: nothing is renamed, but the reference follows the map.
    expect(other.warnings).toEqual(["rename.agents: there is no 'plan' to rename"]);
  });

  it('can swap two names, and refuses a collision', async () => {
    const swapped = await run({ rename: { rules: { api: 'style', style: 'api' } } });
    expect(swapped.source.rules.map((r) => r.name)).toEqual(['style', 'nested-security', 'api', 'testing']);
    const collision = run({ rename: { rules: { api: 'Style' } } });
    await expect(collision).rejects.toThrow(ConfigError);
    await expect(collision).rejects.toThrow(/'rename\.rules\.api' collides: 'api' and 'style'/);
    // Leaving the other one out resolves it.
    await run({ rename: { rules: { api: 'style' } }, ignore: ['rules:style'] });
  });

  it('a new name reaches the files of every harness, also when converting to itself', async () => {
    for (const adapter of implementedAdapters()) {
      const opts: ConvertOptions = { from: adapter.id, to: adapter.id, src: fixtureDir(adapter.id), out: dir, dryRun: true };
      const { source } = await convert(opts);
      const items: Record<RenamableKind, { name: string }[]> = {
        rules: source.rules,
        skills: source.skills,
        commands: source.commands,
        agents: source.agents,
        mcp: source.mcpServers,
      };
      for (const [kind, list] of Object.entries(items)) {
        for (const { name } of list) {
          const renamed = await convert({ ...opts, rename: { [kind]: { [name]: 'zz-new-name' } } });
          const files = renamed.targets[0]!.files;
          const text = files.map((f) => `${f.path}\n${typeof f.content === 'string' ? f.content : ''}`).join('\n');
          expect(text, `${adapter.id} ${kind} ${name}`).toContain('zz-new-name');
        }
      }
    }
  }, 60_000);

  it('check applies them too', async () => {
    const opts: ConvertOptions = { from: 'claude-code', to: 'codex', src: fixtureDir('claude-code'), out: dir, ignore: ['mcp:memory'], rename: { skills: { deploy: 'ship' } } };
    await convert(opts);
    expect((await check(opts)).inSync).toBe(true);
    expect((await check({ ...opts, rename: {} })).inSync).toBe(false);
  });
});

describe('CLI', () => {
  beforeEach(async () => {
    await fs.cp(fixtureDir('claude-code'), dir, { recursive: true });
  });
  const run = (...args: string[]) => runCli(args, { cwd: dir });

  it('convert and check need no flags, and say which file they used', async () => {
    await write({ from: 'claude-code', to: 'copilot', out: 'gen', kinds: ['commands'], options: { copilot: { legacyPrompts: true } }, rename: { commands: { review: 'inspect' } } });
    // Windows may print the short form of the same folder (`RUNNER~1`), so compare what the path leads to.
    const real = await fs.realpath(path.join(dir, FILE));
    const usedConfig = (text: string) => fs.realpath(/^Using config (.+?)\r?$/m.exec(text)?.[1] ?? '').catch(() => undefined);
    const converted = run('convert', '--report', 'r.md');
    expect(converted.status, converted.stderr).toBe(0);
    expect(await usedConfig(converted.stdout)).toBe(real);
    expect(await listFilesRel(path.join(dir, 'gen'))).toEqual([
      '.github/prompts/frontend-component.prompt.md',
      '.github/prompts/inspect.prompt.md',
    ]);
    expect(await fs.readFile(path.join(dir, 'r.md'), 'utf8')).toContain('- Config: `');

    const checked = run('check', '--json');
    expect(checked.status, checked.stderr).toBe(0);
    expect(await usedConfig(checked.stderr)).toBe(real);
    expect(JSON.parse(checked.stdout)).toMatchObject({ inSync: true, config: expect.stringContaining(FILE) });

    // Flags win over the file; flags and file combine.
    const flags = run('convert', '--dry-run', '--json', '--to', 'opencode,copilot', '--kinds', 'skills,commands', '--no-legacy-prompts', '--out', 'other');
    const data = JSON.parse(flags.stdout);
    expect(data).toMatchObject({ to: ['opencode', 'copilot'], out: 'other' });
    const paths = data.targets[1].files.map((f: { path: string }) => f.path);
    expect(paths).toContain('.github/skills/inspect/SKILL.md');
    expect(paths).toContain('.github/skills/deploy/SKILL.md');
  }, 60_000);

  it('--no-config ignores the file and --config picks another one', async () => {
    await write('{ broken');
    expect(run('convert', '--dry-run').status).toBe(2);
    const without = run('convert', '--no-config', '--from', 'claude-code', '--to', 'codex', '--dry-run');
    expect(without.status, without.stderr).toBe(0);
    expect(without.stdout).not.toContain('Using config');
    expect(run('convert', '--no-config', '--dry-run').status).toBe(2);

    await fs.mkdir(path.join(dir, 'conf'));
    await write({ from: 'claude-code', to: 'codex', src: '.' }, 'conf/my.json');
    await fs.writeFile(path.join(dir, 'conf', 'CLAUDE.md'), 'Only this\n');
    const other = run('convert', '--config', 'conf/my.json', '--dry-run', '--json');
    expect(other.status, other.stderr).toBe(0);
    expect(JSON.parse(other.stdout).targets[0].files.map((f: { path: string }) => f.path)).toEqual(['AGENTS.md']);
    expect(run('convert', '--config', 'missing.json').status).toBe(2);
  }, 60_000);

  it('a config cannot make the tool read the home directory by itself', async () => {
    const home = path.join(dir, 'home');
    await fs.mkdir(path.join(home, '.claude'), { recursive: true });
    await fs.writeFile(path.join(home, '.claude', 'CLAUDE.md'), 'PRIVATE-HOME-TEXT\n');
    await write({ from: 'claude-code', to: 'agents-md', scope: 'user' });
    const env = { HOME: home, USERPROFILE: home };
    for (const command of ['convert', 'check']) {
      const refused = runCli([command], { cwd: dir, env });
      expect(refused.status).toBe(2);
      expect(refused.stderr).toContain('--scope user');
      expect(refused.stdout).not.toContain('PRIVATE-HOME-TEXT');
    }
    const allowed = runCli(['convert', '--dry-run', '--scope', 'user'], { cwd: dir, env });
    expect(allowed.status, allowed.stderr).toBe(0);
    expect(allowed.stdout).toContain('PRIVATE-HOME-TEXT');
    // A source inside the project is not the home directory.
    expect(runCli(['convert', '--dry-run', '--src', 'home'], { cwd: dir, env }).status).toBe(0);
  }, 60_000);

  it('modelMap and expandImports work from the file, from flags and in check', async () => {
    await fs.mkdir(path.join(dir, '.claude', 'agents'), { recursive: true });
    await fs.writeFile(path.join(dir, 'CLAUDE.md'), '@docs/rules.md\n');
    await fs.mkdir(path.join(dir, 'docs'));
    await fs.writeFile(path.join(dir, 'docs', 'rules.md'), 'IMPORTED-RULE\n');
    const agent = (name: string, model: string) =>
      fs.writeFile(path.join(dir, '.claude', 'agents', `${name}.md`), `---\nname: ${name}\ndescription: d\nmodel: ${model}\n---\nBody\n`);
    await agent('one', 'sonnet');
    await agent('two', 'opus');
    const settings = { from: 'claude-code', to: 'opencode', out: 'out' };
    await write({ ...settings, modelMap: { sonnet: 'x/from-file', opus: 'x/file-opus' }, expandImports: true });

    expect(run('convert', '--model-map', 'opus=x/from-flag').status).toBe(0);
    const files = await listFilesRel(path.join(dir, 'out'));
    const all = (await Promise.all(files.map((f) => fs.readFile(path.join(dir, 'out', f), 'utf8')))).join('\n');
    for (const text of ['x/from-file', 'x/from-flag', 'IMPORTED-RULE']) expect(all).toContain(text);
    expect(all).not.toContain('x/file-opus');

    expect(run('check', '--model-map', 'opus=x/from-flag').status).toBe(0);
    expect(run('check').status).toBe(1); // another model
    const drift = run('check', '--model-map', 'opus=x/from-flag', '--no-expand-imports', '--diff');
    expect(drift.status).toBe(1);
    expect(drift.stdout).toContain('-IMPORTED-RULE');
  }, 60_000);

  it('config problems are usage errors that name the key', async () => {
    await write({ from: 'claude-code', to: 'codex', out: '../x' });
    const outside = run('convert');
    expect(outside.status).toBe(2);
    expect(outside.stderr).toMatch(/Error: Invalid config .*: 'out' must be a relative path/);

    await write({ from: 'claude-code', to: 'codex', rename: { rules: { api: 'style' } } });
    const collision = run('check');
    expect(collision.status).toBe(2);
    expect(collision.stderr).toContain('collides');

    await write({ from: 'claude-code', to: 'codex', ignore: ['nope'] });
    expect(run('convert', '--dry-run').stdout).toContain("WARNING config: ignore pattern 'nope' matched nothing");

    await write({}, '.harness-bridge.jsonc');
    const both = run('convert', '--from', 'claude-code', '--to', 'codex');
    expect(both.status).toBe(2);
    expect(both.stderr).toMatch(/Both .* exist/);
  }, 60_000);
});

describe('init', () => {
  it('writes a valid starter for every choice', async () => {
    const ids = implementedAdapters().map((a) => a.id);
    for (const from of ids) {
      for (const to of [[], ids.filter((id) => id !== from)]) {
        await write(starterConfig({ from, to }));
        expect((await load()).config).toEqual({ from, ...(to.length > 0 ? { to } : {}) });
      }
    }
    // The commented examples are valid settings too.
    const uncommented = starterConfig({ from: 'auto', to: [] }).replace(/^ {2}\/\/ (?=")/gm, '  ');
    await write(uncommented);
    expect(Object.keys((await load()).config).sort()).toEqual(
      ['copyHookScripts', 'expandImports', 'from', 'ignore', 'kinds', 'modelMap', 'options', 'out', 'rename', 'scope', 'secrets', 'src', 'to'],
    );
  });

  it('guesses the direction from the detected harnesses', () => {
    expect(chooseStarter([])).toEqual({ from: 'auto', to: [] });
    expect(chooseStarter(['agents-md'])).toEqual({ from: 'agents-md', to: [] });
    expect(chooseStarter(['claude-code', 'opencode', 'agents-md'])).toEqual({ from: 'claude-code', to: ['opencode'] });
  });

  it('detects, writes, never overwrites without --force, and the result works', async () => {
    await fs.cp(fixtureDir('claude-code'), dir, { recursive: true });
    const run = (...args: string[]) => runCli(args, { cwd: dir });
    const first = run('init', '--to', 'opencode');
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain('Detected: claude-code');
    const file = path.join(dir, '.harness-bridge.jsonc');
    const text = await fs.readFile(file, 'utf8');
    expect(run('convert', '--dry-run').stdout).toContain('Converting claude-code -> opencode');

    const again = run('init', '--to', 'codex');
    expect(again.status).toBe(1);
    expect(again.stderr).toMatch(/already exists; use --force/);
    expect(await fs.readFile(file, 'utf8')).toBe(text);
    expect(run('init', '--to', 'codex', '--force').status).toBe(0);
    expect(await fs.readFile(file, 'utf8')).toContain('"to": ["codex"]');

    // An existing .json is the one that counts: no second file next to it.
    await fs.rename(file, path.join(dir, FILE));
    expect(run('init').status).toBe(1);
    expect(run('init', '--force').status).toBe(0);
    await expect(fs.access(file)).rejects.toThrow();

    expect(run('init', 'missing').status).toBe(1);
    expect(run('init', '--to', 'nope', '--force').status).toBe(2);
  }, 60_000);
});
