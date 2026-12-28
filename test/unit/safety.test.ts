import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { check, convert, type ConvertOptions } from '../../src/index.js';
import { losesPolicy, overridesPolicy, permissionLoss } from '../../src/util/permission-loss.js';
import { listFilesRel, makeTempDir, removeDir, runCli } from '../helpers.js';

let root: string;
let src: string;
let out: string;
beforeEach(async () => {
  root = await makeTempDir('hb-safety-');
  [src, out] = [path.join(root, 'src'), path.join(root, 'out')];
  await Promise.all([fs.mkdir(src), fs.mkdir(out)]);
});
afterEach(() => removeDir(root));

async function put(dir: string, name: string, value: string | object): Promise<void> {
  const file = path.join(dir, name);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
}
const read = (dir: string, name: string) => fs.readFile(path.join(dir, name), 'utf8');

describe('existing restrictions', () => {
  const settings = '.claude/settings.json';
  it('requires force and reports the loss in convert, preview and check', async () => {
    await put(src, 'opencode.json', { permission: { bash: { 'git status': 'allow' } } });
    const permissions = { deny: ['Bash(sudo *)', 'Read(.env)'], ask: ['Write'] };
    await put(out, settings, { permissions });
    const opts: ConvertOptions = { src, out, from: 'opencode', to: 'claude-code' };
    const normal = await convert(opts);
    expect(normal.targets[0]!.write?.conflicts[0]?.message).toContain('--force');
    const preview = await convert({ ...opts, dryRun: true });
    expect(preview.targets[0]!.preview?.[0]?.needsForce).toContain('--force');
    const checked = await check(opts);
    expect(checked.inSync).toBe(false);
    expect(JSON.parse(await read(out, settings)).permissions).toEqual(permissions);
    const forced = await convert({ ...opts, force: true });
    expect(JSON.parse(await read(out, settings)).permissions.deny).toEqual([]);
    for (const result of [normal, preview, checked, forced]) {
      expect(result.targets[0]!.diagnostics).toContainEqual(expect.objectContaining({
        kind: 'permissions', code: 'lossy', message: expect.stringMatching(/restriction.*permissions\.ask.*permissions\.deny.*--force/),
      }));
    }
    expect((await check(opts)).inSync).toBe(true);
  });

  it.each([
    ['claude-code', settings, { permissions: { deny: ['Read', 'Write'] } }, { deny: ['Read'] }],
    ['windsurf', '.devin/config.json', { permissions: { ask: ['Exec(git push)'] } }, { deny: ['Bash(rm *)'] }],
    ['grok', '.grok/config.toml', '[permission]\nask = ["Bash"]', { ask: ['Read'] }],
    ['zed', '.zed/settings.json', { agent: { tool_permissions: { default: 'deny' } } }, { allow: ['Bash'] }],
    ['opencode', 'opencode.jsonc', { permission: { bash: 'deny' } }, { allow: ['Bash'] }],
    ['opencode', 'opencode.json', { permission: { bash: { 'git push *': 'deny' } } }, { ask: ['Bash(git push *)'] }],
    ['codex', '.codex/rules/harness-bridge.rules', 'prefix_rule(pattern=["rm"], decision="forbidden")', { deny: ['Bash(git *)'] }],
    ['gemini-cli', '.gemini/policies/harness-bridge.toml', '[[rule]]\ntoolName="read_file"\ndecision="deny"', { deny: ['Bash'] }],
  ] as const)('protects %s restrictions in %s', async (to, file, own, permissions) => {
    await put(src, settings, { permissions });
    await put(out, file, own);
    const before = await read(out, file);
    const opts: ConvertOptions = { src, out, from: 'claude-code', to, kinds: ['permissions'] };
    const target = (await convert(opts)).targets[0]!;
    expect(target.diagnostics).toContainEqual(expect.objectContaining({ kind: 'permissions', message: expect.stringMatching(/restriction.*--force/) }));
    expect(target.write?.conflicts).toHaveLength(1);
    expect(await read(out, file)).toBe(before);
  });

  it('checks lower precedence OpenCode settings and Gemini policy priorities', async () => {
    await put(src, settings, { permissions: { allow: ['Bash'] } });
    await put(out, 'opencode.json', { permission: { bash: 'deny' } });
    await put(out, 'opencode.jsonc', {});
    await put(out, '.gemini/policies/mine.toml', '[[rule]]\ntoolName="run_shell_command"\ncommandPrefix="rm"\ndecision="deny"\npriority=1');
    const result = await convert({ src, out, from: 'claude-code', to: ['opencode', 'gemini-cli'] });
    expect(result.targets.map((t) => t.write?.conflicts.length)).toEqual([1, 1]);
  });

  it('detects an OpenCode V2 restriction overridden by order alone', async () => {
    const permissions = [{ action: 'shell', resource: 'git *', effect: 'deny' }, { action: 'shell', resource: '*', effect: 'allow' }];
    await put(src, 'opencode.json', { permissions });
    await put(out, 'opencode.json', { permissions: [...permissions].reverse() });
    const opts: ConvertOptions = { src, out, from: 'opencode', to: 'opencode', options: { opencode: { configVersion: 2 } } };
    expect((await convert(opts)).targets[0]!.write?.conflicts).toHaveLength(1);
    expect((await check(opts)).inSync).toBe(false);
  });

  it.each([
    ['opencode', 'opencode.json', { permission: { bash: { '*': 'ask', 'git status': 'allow' } } }, 'npm test'],
    ['opencode', 'opencode.json', { permission: { bash: { 'npm *': 'ask', '*': 'allow' }, edit: 'deny' } }, 'npm test'], // that ask never applied
    ['zed', '.zed/settings.json', { agent: { tool_permissions: { default: 'confirm', tools: { terminal: { always_deny: [{ pattern: 'rm' }] } } } } }, 'npm test'],
    ['gemini-cli', '.gemini/policies/mine.toml', '[[rule]]\ntoolName="run_shell_command"\ncommandPrefix="rm"\ndecision="deny"\npriority=1', undefined],
  ] as const)('adds an allowed command to %s without force', async (to, file, own, text) => {
    await put(src, 'CLAUDE.md', 'instructions');
    await put(src, settings, { permissions: { allow: ['Bash(npm test)', 'Bash(npm run *)'] } });
    await put(out, file, own);
    const target = (await convert({ src, out, from: 'claude-code', to })).targets[0]!;
    expect(target.write?.conflicts).toEqual([]);
    expect(target.write?.written.length).toBeGreaterThan(1);
    if (text) expect(await read(out, file)).toContain(text);
  });

  it.each(['codex', 'gemini-cli'] as const)('does not call a stricter %s policy a loss', async (to) => {
    const opts: ConvertOptions = { src, out, from: 'claude-code', to };
    await put(src, settings, { permissions: { deny: ['Bash(git push *)'] } });
    await convert(opts);
    const messages = async (deny: string[]) => {
      await put(src, settings, { permissions: { deny } });
      return JSON.stringify((await convert(opts)).targets[0]);
    };
    expect(await messages(['Bash(git push *)', 'Bash(sudo *)'])).not.toContain('existing restrictions');
    expect(await messages(['Bash(git *)', 'Bash(sudo *)'])).not.toContain('existing restrictions');
    expect(await messages(['Bash(git push origin *)', 'Bash(sudo *)'])).toContain('existing restrictions');
    expect(await messages(['Bash(sudo *)'])).toContain('existing restrictions');
  });

  const claude = (permissions: object) => ({ permissions });
  const zed = (terminal: object) => ({ agent: { tool_permissions: { tools: { terminal } } } });
  const opencode = (...rules: [action: string, resource: string, effect: string][]) =>
    ({ permissions: rules.map(([action, resource, effect]) => ({ action, resource, effect })) });
  it.each([
    ['the other name of the default mode', settings, claude({ defaultMode: 'manual' }), claude({ defaultMode: 'default' })],
    ['a wider rule', settings, claude({ deny: ['Bash(git push *)', 'Bash(git pull:*)', 'Bash(rm)'], ask: ['Read(src/**)'] }), claude({ deny: ['Bash(git *)', 'Bash(rm *)'], ask: ['Read'] })],
    ['a wider and stricter rule', settings, claude({ ask: ['Bash(git push *)', 'Write(src/**)'] }), claude({ deny: ['Bash(git *)', 'Write'] })],
    ['a wider rule of Devin', '.devin/config.json', claude({ deny: ['Exec(git push)'] }), claude({ deny: ['Exec(git)'] })],
    ['a whole tool in the other spelling of Devin', '.devin/config.json', claude({ deny: ['Read(.env)', 'Exec(git push)'] }), claude({ deny: ['read', 'exec'] })],
    ['a stricter sandbox', '.codex/config.toml', { sandbox_mode: 'danger-full-access', approval_policy: 'on-request' }, { sandbox_mode: 'read-only', approval_policy: 'untrusted' }],
    ['a question where Zed denies the rest', '.zed/settings.json', zed({ default: 'deny', always_confirm: [{ pattern: 'rm' }] }), zed({ default: 'deny', always_confirm: [{ pattern: 'ls' }] })],
    ['another name of an action', 'opencode.json', opencode(['write', 'src/**', 'deny'], ['subagent', '*', 'ask']), opencode(['edit', 'src/**', 'deny'], ['task', '*', 'ask'])],
    ['another order of the keys', 'opencode.json', { permissions: [{ effect: 'deny', resource: 'rm *', action: 'shell' }] }, opencode(['shell', 'rm *', 'deny'])],
    ['a rule that a later one repeats', 'opencode.json', opencode(['shell', 'rm *', 'deny'], ['shell', '*', 'deny']), opencode(['shell', '*', 'deny'])],
    ['a wider OpenCode rule', 'opencode.json', opencode(['shell', 'git push *', 'ask']), opencode(['shell', 'git *', 'deny'], ['shell', 'npm *', 'allow'])],
  ])('does not call %s a loss', (_, file, before, after) => {
    expect(permissionLoss(file, before, after)).toBeUndefined();
  });

  it.each([
    ['a looser mode', settings, claude({ defaultMode: 'manual' }), claude({ defaultMode: 'acceptEdits' })],
    ['an unknown mode', settings, claude({ defaultMode: 'default' }), claude({ defaultMode: 'new' })],
    ['a narrower rule', settings, claude({ deny: ['Bash(git *)'] }), claude({ deny: ['Bash(git push *)'] })],
    ['a rule for whole words only', settings, claude({ deny: ['Bash(git*)'] }), claude({ deny: ['Bash(git *)'] })],
    ['a rule with a star in the middle', settings, claude({ deny: ['Bash(npm run test)'] }), claude({ deny: ['Bash(npm * test *)'] })],
    ['a rule with a question mark, which is no wildcard', settings, claude({ deny: ['Bash(ls a)'] }), claude({ deny: ['Bash(ls ?)'] })],
    ['the start of a word in Devin', '.devin/config.json', claude({ deny: ['Exec(github)'] }), claude({ deny: ['Exec(git)'] })],
    ['a wider but weaker rule', settings, claude({ deny: ['Bash(git push *)'] }), claude({ ask: ['Bash'] })],
    ['a switch that goes off', settings, claude({ blockReadsOutsideWorkingDirectories: true }), claude({ blockReadsOutsideWorkingDirectories: false })],
    ['a mode that comes back', settings, claude({ disableBypassPermissionsMode: 'disable' }), claude({})],
    ['a switch of Gemini that goes off', '.gemini/settings.json', { security: { disableYoloMode: true } }, { security: { disableYoloMode: false } }],
    ['one more tool in Gemini', '.gemini/settings.json', { tools: { core: ['read_file'] } }, { tools: { core: ['read_file', 'run_shell_command'] } }],
    ['a looser sandbox', '.codex/config.toml', { sandbox_mode: 'read-only' }, { sandbox_mode: 'workspace-write' }],
    ['a question instead of a firm no', '.codex/config.toml', { approval_policy: 'never' }, { approval_policy: 'on-request' }],
    ['a command that Zed allows by name', '.zed/settings.json', zed({ default: 'deny', always_confirm: [{ pattern: 'rm' }] }), zed({ default: 'deny', always_allow: [{ pattern: 'rm' }] })],
    ['a rule of another tool', settings, claude({ deny: ['Read(.env)'] }), claude({ deny: ['Write'] })],
    ['a path pattern, in which a star stops at a folder', settings, claude({ deny: ['Read(/src/a/*.ts)'] }), claude({ deny: ['Read(/src/*.ts)'] })],
    ['a wider OpenCode rule with a hole', 'opencode.json', opencode(['shell', 'git push *', 'deny']), opencode(['shell', 'git *', 'deny'], ['shell', 'git push *', 'allow'])],
    ['a later rule under another name', 'opencode.json', opencode(['edit', 'src/**', 'deny']), opencode(['edit', 'src/**', 'deny'], ['write', '*', 'allow'])],
  ])('calls %s a loss', (_, file, before, after) => {
    expect(permissionLoss(file, before, after)).toBeDefined();
  });

  it('compares Gemini rules by what they match and by their priority', () => {
    const rule = (toolName: string, decision: string, priority: number, commandPrefix?: string) => ({ toolName, decision, priority, ...(commandPrefix && { commandPrefix }) });
    const toml = (...rules: object[]) => rules.map((r) => '[[rule]]\n' + Object.entries(r).map(([key, value]) => `${key} = ${JSON.stringify(value)}\n`).join('')).join('');
    const loses = (before: string, after: string) => losesPolicy('.gemini/policies/harness-bridge.toml', before, after);
    const npm = toml(rule('run_shell_command', 'deny', 300, 'npm test'));
    expect(loses(npm, toml(rule('run_shell_command', 'deny', 300, 'npm')))).toBe(false);
    expect(loses(npm, toml(rule('run_shell_command', 'deny', 30), rule('run_shell_command', 'allow', 100, 'npm')))).toBe(true);
    const mine = { rule: [{ ...rule('run_shell_command', 'deny', 1, 'rm'), denyMessage: 'no' }] };
    expect(overridesPolicy(mine, { rule: [rule('read_file', 'allow', 100)] })).toBe(false);
    expect(overridesPolicy(mine, { rule: [rule('run_shell_command', 'allow', 100, 'npm')] })).toBe(false);
    expect(overridesPolicy(mine, { rule: [rule('run_shell_command', 'allow', 100)] })).toBe(true);
  });

  it('compares Codex rules by what they match', () => {
    const rule = (pattern: unknown[], decision: string, why = 'x') => `prefix_rule(\n    pattern = ${JSON.stringify(pattern)},\n    decision = "${decision}",\n    justification = "${why}",\n)\n`;
    const loses = (before: string, after: string) => losesPolicy('.codex/rules/harness-bridge.rules', before, after);
    const rm = rule(['rm'], 'forbidden');
    const push = rule(['git', 'push'], 'prompt');
    expect(loses(push + rm, rule(['git'], 'forbidden', 'other (words)') + rm)).toBe(false);
    expect(loses(rm + rule(['ls'], 'allow'), rm)).toBe(false);
    expect(loses(rule(['git'], 'forbidden'), rule(['git', 'push'], 'forbidden'))).toBe(true);
    expect(loses(rm, rule(['rm'], 'prompt'))).toBe(true);
    expect(loses(rule(['python', '-c', 'print(1)'], 'forbidden') + rm, rm)).toBe(true);
    expect(loses(rule(['a b'], 'forbidden'), rule(['ab'], 'forbidden'))).toBe(true);
    expect(loses(rule(['git', ['push', 'pull']], 'forbidden'), rule(['git', ['push']], 'forbidden'))).toBe(true);
    expect(loses('prefix_rule(pattern=["rm"], decision="forbidden"', rm)).toBe(true); // it cannot be read
  });
});

describe.skipIf(process.platform === 'win32')('source confinement', () => {
  it('refuses outside files and linked folders but follows in-tree instructions', async () => {
    await put(root, 'outside.txt', 'outside-content');
    await put(root, 'elsewhere/rules/a.md', 'outside-rule');
    await put(root, 'elsewhere/settings.json', { permissions: { allow: ['Bash'] } });
    await fs.symlink('../outside.txt', path.join(src, 'CLAUDE.md'));
    await fs.symlink('../elsewhere', path.join(src, '.claude'), 'dir');
    const opts: ConvertOptions = { src, out, from: 'claude-code', to: 'cursor' };
    for (const run of [check, convert]) {
      const result = await run(opts);
      expect(JSON.stringify(result)).not.toContain('outside-content');
      expect(result.source.permissions).toBeUndefined();
      expect(result.source.rules).toEqual([]);
      expect(result.source.diagnostics).toContainEqual(expect.objectContaining({ item: 'CLAUDE.md', code: 'dropped' }));
    }
    await fs.unlink(path.join(src, 'CLAUDE.md'));
    await put(src, 'AGENTS.md', 'internal');
    await fs.symlink('AGENTS.md', path.join(src, 'CLAUDE.md'));
    await convert({ ...opts, force: true });
    expect(await read(out, 'AGENTS.md')).toContain('internal');
  });

  it('refuses links to sensitive names inside the source', async () => {
    await put(src, 'credentials.txt', 'private-content');
    await fs.symlink('credentials.txt', path.join(src, 'CLAUDE.md'));
    const result = await convert({ src, out, from: 'claude-code', to: 'cursor' });
    expect(result.source.instructions).toEqual([]);
    expect(result.source.diagnostics[0]?.message).toContain('secrets');
  });
});

it.each(['env', 'strip'] as const)('removes literal defaults with --secrets %s', async (secrets) => {
  const env = {
    TOKEN: '${env:API_KEY:-sk-example123456}',
    HOME: '{env:HOME:-sk-example123456}',
    TZ: '${TZ:-sk-example123456}',
    OTHER: '${NODE_ENV:-sk-example123456}',
    DEBUG: '${DEBUG:-true}',
    PATH: '${PATH:-${HOME}/bin}',
    LANG: '${LANG:-${A:-${B:-sk-example123456}}}',
    TMP: '${TMP:-sk-example{123456}',
    SHELL: '${SHELL:-${LOGIN_SHELL}}',
    PROGRAMS: '${env:ProgramFiles(x86)}',
  };
  await put(src, '.mcp.json', { mcpServers: { s: { command: 'x', env } } });
  const opts: ConvertOptions = { src, out, from: 'claude-code', to: 'claude-code', secrets };
  const result = await convert(opts);
  const text = await read(out, '.mcp.json');
  expect(text).not.toContain('sk-example');
  expect(JSON.parse(text).mcpServers.s.env).toEqual({
    TOKEN: '${env:API_KEY}', HOME: '{env:HOME}', TZ: '${TZ}', OTHER: '${NODE_ENV}', DEBUG: env.DEBUG,
    PATH: '${PATH}', LANG: '${LANG}', TMP: '${TMP}', SHELL: env.SHELL, PROGRAMS: env.PROGRAMS,
  });
  expect(result.targets[0]!.diagnostics.some((d) => d.message.includes('literal default'))).toBe(true);
  expect((await check(opts)).inSync).toBe(true);
  const same = await convert({ ...opts, out: src });
  expect(same.targets[0]!.write?.conflicts[0]?.message).toContain('only copy');
});

it('takes another default of a reference as an update, and none as a loss', async () => {
  const server = (key: string) => ({ mcpServers: { s: { command: 'x', env: { API_KEY: key } } } });
  await put(out, '.mcp.json', server('${API_KEY:-old-default-1}'));
  const opts: ConvertOptions = { src, out, from: 'claude-code', to: 'claude-code' };
  await put(src, '.mcp.json', server('${API_KEY}'));
  expect((await convert(opts)).targets[0]!.write?.conflicts[0]?.message).toContain('only copy');
  await put(src, '.mcp.json', server('${API_KEY:-new-default-2}'));
  expect((await convert(opts)).targets[0]!.write?.conflicts).toEqual([]);
  expect(await read(out, '.mcp.json')).toContain('new-default-2');
});

it('ignores just the nested output after two real conversions and a check', async () => {
  await put(src, 'AGENTS.md', 'root');
  await put(src, 'other/converted/AGENTS.md', 'keep');
  const nested = path.join(src, 'converted');
  const opts: ConvertOptions = { src, out: nested, from: 'agents-md', to: 'cursor', force: true };
  await convert(opts);
  const files = await listFilesRel(nested);
  expect(files).toEqual(['AGENTS.md', 'other/converted/AGENTS.md']);
  await convert(opts);
  expect(await listFilesRel(nested)).toEqual(files);
  expect((await check(opts)).inSync).toBe(true);
});

it.skipIf(process.platform === 'win32')('excludes the real output tree through aliases and keeps in-place reads', async () => {
  await put(src, 'AGENTS.md', 'root');
  await put(src, 'nested/AGENTS.md', 'nested');
  const alias = path.join(root, 'alias');
  await fs.symlink(src, alias, 'dir');
  const opts: ConvertOptions = { src, out: path.join(alias, 'nested'), from: 'agents-md', to: 'cursor', dryRun: true };
  expect((await convert(opts)).source.instructions).toHaveLength(1);
  expect((await convert({ ...opts, out: alias })).source.instructions).toHaveLength(2);
});

describe('report paths', () => {
  it.each(['check', 'dry-run', 'convert'])('refuses source, config and output collisions before %s writes', async (mode) => {
    await put(src, 'AGENTS.md', 'original');
    await put(root, 'project.json', {});
    const args = [mode === 'check' ? 'check' : 'convert', '--from', 'agents-md', '--to', 'cursor', '--src', src, '--out', out, '--config', path.join(root, 'project.json')];
    if (mode === 'dry-run') args.push('--dry-run');
    for (const file of ['src/AGENTS.md', 'project.json', 'out/AGENTS.md']) {
      const result = runCli([...args, '--report', path.join(root, file)]);
      expect(result.stderr).toContain('--report');
      expect(result.status).toBe(2);
      expect(await read(src, 'AGENTS.md')).toBe('original');
      expect(await read(root, 'project.json')).toBe('{}');
      expect(await listFilesRel(out)).toEqual([]);
    }
  });

  it('protects the alternative merge destination and allows repeated dedicated reports', async () => {
    await put(src, '.claude/settings.json', { permissions: { deny: ['Bash'] } });
    await put(out, 'opencode.jsonc', '{}');
    const args = ['convert', '--from', 'claude-code', '--to', 'opencode', '--src', src, '--out', out, '--report'];
    expect(runCli([...args, path.join(out, 'opencode.jsonc')]).status).toBe(2);
    expect(await read(out, 'opencode.jsonc')).toBe('{}');
    for (let i = 0; i < 2; i++) expect(runCli([...args, path.join(out, 'report.md')]).status).toBe(0);
    expect(await read(out, 'report.md')).toContain('# harness-bridge conversion report');
  });

  it('refuses names that would be read as configuration later, and a file as a folder', async () => {
    await put(src, '.claude/settings.json', { permissions: { deny: ['Bash'] } });
    await put(root, 'notes.txt', 'mine');
    const args = ['convert', '--from', 'claude-code', '--to', 'opencode', '--src', src, '--out', out, '--report'];
    for (const file of ['out/opencode.jsonc', '.harness-bridge.json', '.harness-bridge.jsonc', 'notes.txt/report.md', 'notes.txt/new/report.md']) {
      const result = runCli([...args, path.join(root, file)]);
      expect(result.stderr, file).toContain('--report');
      expect(result.status, file).toBe(2);
      expect(await listFilesRel(out)).toEqual([]);
    }
    expect(await read(root, 'notes.txt')).toBe('mine');
  });

  it.skipIf(process.platform === 'win32')('protects linked inputs and future outputs through parent aliases', async () => {
    await put(src, 'CLAUDE.md', '@docs/info.md');
    await put(src, 'docs/info.md', 'imported');
    await fs.link(path.join(src, 'CLAUDE.md'), path.join(root, 'hard'));
    await fs.symlink(src, path.join(root, 'alias'), 'dir');
    await fs.symlink(out, path.join(root, 'dest'), 'dir');
    const args = ['convert', '--from', 'claude-code', '--to', 'cursor', '--expand-imports', '--src', src, '--out', out, '--report'];
    for (const file of ['alias/docs/info.md', 'hard', 'dest/AGENTS.md']) {
      expect(runCli([...args, path.join(root, file)]).status, file).toBe(2);
      expect(await listFilesRel(out)).toEqual([]);
    }
  });
});

describe('disabled MCP servers', () => {
  it.each(['settings.json', 'settings.local.json'])('honours Claude %s when checking a manual disable', async (file) => {
    await put(src, 'opencode.json', { mcp: { docs: { type: 'local', command: ['x'], enabled: false } } });
    await put(out, '.mcp.json', { mcpServers: { docs: { command: 'x' } } });
    const opts: ConvertOptions = { src, out, from: 'opencode', to: 'claude-code', kinds: ['mcp'] };
    expect((await check(opts)).inSync).toBe(false);
    await put(out, '.claude/' + file, { disabledMcpjsonServers: ['docs'] });
    expect((await check(opts)).inSync).toBe(true);
    expect((await convert(opts)).targets[0]!.diagnostics.some((d) => d.message.includes('still has it switched on'))).toBe(false);
  });

  async function disabledSource(): Promise<void> {
    await put(src, '.mcp.json', { mcpServers: { docs: { command: 'x' } } });
    await put(src, '.claude/settings.json', { disabledMcpjsonServers: ['docs'] });
  }

  it.each(['codex', 'opencode', 'windsurf', 'kiro', 'cline', 'roo-code', 'zed'] as const)('uses the disable switch planned for %s', async (to) => {
    const opts: ConvertOptions = { src, out, from: 'claude-code', to, kinds: ['mcp'], force: to === 'cline' };
    await put(src, '.mcp.json', { mcpServers: { docs: { command: 'x' } } });
    await convert(opts);
    await disabledSource();
    const before = await check(opts);
    expect(before.inSync).toBe(false);
    expect(before.targets[0]!.isLeftEnabled).toBeUndefined();
    const result = await convert(opts);
    expect(result.targets[0]!.diagnostics.some((d) => d.message.includes('still has it switched on'))).toBe(false);
    expect((await check(opts)).inSync).toBe(true);
  });

  it('finds an enabled OpenCode V2 server in JSONC even when a V1 entry is disabled', async () => {
    await disabledSource();
    const docs = { type: 'local', command: ['x'] };
    await put(out, 'opencode.jsonc', { mcp: { servers: { docs } } });
    const opts: ConvertOptions = { src, out, from: 'claude-code', to: 'opencode', kinds: ['mcp'] };
    const result = await convert(opts);
    expect(result.targets[0]!.diagnostics.some((d) => d.message.includes('opencode.jsonc still has it switched on'))).toBe(true);
    expect((await check(opts)).inSync).toBe(false);
    const v2 = { ...opts, options: { opencode: { configVersion: 2 } } };
    expect((await check(v2)).targets[0]!.isLeftEnabled).toBeUndefined();
    await convert(v2);
    expect((await check(v2)).inSync).toBe(true);
  });
});
