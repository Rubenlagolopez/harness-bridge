/** C-4: `--copy-hook-scripts`. */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { check, convert, HARNESS_IDS, type ConvertOptions, type HarnessId } from '../../src/index.js';
import { fixtureDir, listFilesRel, makeTempDir, removeDir, runCli } from '../helpers.js';

let dir: string;
let src: string;
let out: string;
beforeEach(async () => {
  dir = await makeTempDir('hb-scripts-');
  src = path.join(dir, 'src');
  out = path.join(dir, 'out');
  await fs.mkdir(src);
});
afterEach(async () => {
  await removeDir(dir);
});

async function put(rel: string, content: string | Uint8Array = '#!/bin/sh\necho ok\n', mode = 0o755): Promise<void> {
  const file = path.join(src, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  await fs.chmod(file, mode);
}

/** A Claude Code project with one PreToolUse hook per command. */
async function claudeHooks(...handlers: (string | object)[]): Promise<void> {
  const hooks = handlers.map((handler) => (typeof handler === 'string' ? { type: 'command', command: handler } : { type: 'command', ...handler }));
  await put('.claude/settings.json', JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks }] } }), 0o644);
}

async function run(to: HarnessId = 'cursor', opts: Partial<ConvertOptions> = {}) {
  const result = await convert({ from: 'claude-code', to, src, out, kinds: ['hooks'], copyHookScripts: true, ...opts });
  const target = result.targets[0]!;
  const messages = target.diagnostics.map((d) => d.message);
  return { ...target, result, messages, scripts: target.files.filter((f) => !f.merge), text: target.files.map((f) => String(f.content)).join('\n') };
}

const cursorCommands = async (): Promise<string[]> =>
  JSON.parse(await fs.readFile(path.join(out, '.cursor/hooks.json'), 'utf8')).hooks.preToolUse.map((hook: { command: string }) => hook.command);

describe('copying', () => {
  it.each<[HarnessId, string, string]>([
    ['cursor', '.cursor/hooks/', '.cursor/hooks/lint.sh'],
    ['copilot', '.github/hooks/scripts/', '.github/hooks/scripts/lint.sh'],
    ['codex', '.codex/hooks/', '"$(git rev-parse --show-toplevel)/.codex/hooks/lint.sh"'],
    ['gemini-cli', '.gemini/hooks/', '"$GEMINI_PROJECT_DIR/.gemini/hooks/lint.sh"'],
    ['grok', '.grok/hooks/scripts/', '"$GROK_WORKSPACE_ROOT/.grok/hooks/scripts/lint.sh"'],
    ['windsurf', '.devin/hooks/', '"$DEVIN_PROJECT_DIR/.devin/hooks/lint.sh"'],
    ['kiro', '.kiro/hooks/scripts/', '.kiro/hooks/scripts/lint.sh'],
    ['cline', '.cline/hooks/scripts/', '.cline/hooks/scripts/lint.sh'],
  ])('converts the fixture to %s', async (to, folder, command) => {
    const fixture = fixtureDir('claude-code');
    await fs.cp(fixture, src, { recursive: true });
    for (const name of ['lint.sh', 'block-rm.sh']) await fs.chmod(path.join(src, '.claude/hooks', name), 0o755);
    const { messages, text } = await run(to);
    for (const name of ['lint.sh', 'block-rm.sh']) {
      const copy = path.join(out, folder, name);
      expect(await fs.readFile(copy)).toEqual(await fs.readFile(path.join(fixture, '.claude/hooks', name)));
      if (process.platform !== 'win32') expect((await fs.stat(copy)).mode & 0o777).toBe(0o755);
      expect(messages.filter((m) => m.includes(`'.claude/hooks/${name}' copied to '${folder}${name}'`) && m.includes('exit codes'))).toHaveLength(1);
    }
    expect(text).toContain(to === 'cline' ? command : JSON.stringify(command).slice(1, -1));
    expect(text).not.toContain('.claude/hooks');
    // The converted tree reads back with the new paths.
    const again = await convert({ from: to, to, src: out, out: path.join(dir, 'again'), kinds: ['hooks'] });
    expect(again.source.hooks.length).toBeGreaterThan(0);
  });

  it('rewrites only the script path and keeps the rest of the command', async () => {
    await put('.claude/hooks/a.sh');
    await put('scripts/my check.py', 'print(1)\n', 0o644);
    await put('.claude/hooks/b.js', 'console.log(1)\n', 0o644);
    await claudeHooks(
      '.claude/hooks/a.sh --fix "a  b" && echo \'.claude/hooks/a.sh\' > .claude/hooks/a.sh',
      'FOO=1 python3 -u "scripts/my check.py" | tee log',
      'node "$CLAUDE_PROJECT_DIR"/.claude/hooks/b.js $X',
      '"${CLAUDE_PROJECT_DIR}/.claude/hooks/a.sh"',
      './.claude/hooks/a.sh; bash .claude/hooks/a.sh',
      { command: '${CLAUDE_PROJECT_DIR}/scripts/my check.py', args: [] },
    );
    await run();
    expect(await cursorCommands()).toEqual([
      '.cursor/hooks/a.sh --fix "a  b" && echo \'.claude/hooks/a.sh\' > .claude/hooks/a.sh',
      'FOO=1 python3 -u .cursor/hooks/my_check.py | tee log',
      'node .cursor/hooks/b.js $X',
      '.cursor/hooks/a.sh',
      '.cursor/hooks/a.sh; bash .cursor/hooks/a.sh',
      '.cursor/hooks/my_check.py',
    ]);
    if (process.platform !== 'win32') expect((await fs.stat(path.join(out, '.cursor/hooks/b.js'))).mode & 0o111).toBe(0);
  });

  it.each<[HarnessId, string, object | string, string]>([
    ['codex', '.codex/hooks.json', { hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'python3 "$(git rev-parse --show-toplevel)/.codex/hooks/x.py"' }] }] } }, '.codex/hooks/x.py'],
    ['gemini-cli', '.gemini/settings.json', { hooks: { BeforeTool: [{ hooks: [{ type: 'command', command: '$GEMINI_PROJECT_DIR/.gemini/hooks/x.py' }] }] } }, '.gemini/hooks/x.py'],
    ['windsurf', '.devin/hooks.v1.json', { PreToolUse: [{ hooks: [{ type: 'command', command: '"$DEVIN_PROJECT_DIR"/scripts/x.py' }] }] }, 'scripts/x.py'],
    ['cursor', '.cursor/hooks.json', { version: 1, hooks: { preToolUse: [{ command: './scripts/x.py' }] } }, 'scripts/x.py'],
  ])('understands the project directory of %s', async (from, file, content, script) => {
    await put(file, JSON.stringify(content), 0o644);
    await put(script);
    const { text } = await run('claude-code', { from });
    expect(text).toContain('\\"${CLAUDE_PROJECT_DIR}/.claude/hooks/x.py\\"');
    expect(await listFilesRel(out)).toContain('.claude/hooks/x.py');
  });

  it('shares identical scripts and separates different ones with the same name', async () => {
    await put('a/check.sh', '#!/bin/sh\necho 1\n');
    await put('b/check.sh', '#!/bin/sh\necho 2\n');
    await put('c/check.sh', '#!/bin/sh\necho 2\n');
    await put('d/Check.sh', '#!/bin/sh\necho 3\n');
    const order = ['a/check.sh', 'b/check.sh', 'c/check.sh', 'd/Check.sh'];
    await claudeHooks(...order);
    const first = await run();
    const commands = await cursorCommands();
    expect(commands[1]).toBe(commands[2]);
    expect(new Set(commands.map((c) => c.toLowerCase())).size).toBe(3);
    expect(first.scripts).toHaveLength(3);
    // Upper case sorts first, but the result never depends on the hook order.
    await claudeHooks(...order.reverse());
    const second = await run('cursor', { force: true });
    expect((await cursorCommands()).reverse()).toEqual(commands);
    expect(second.scripts.map((f) => f.path).sort()).toEqual(first.scripts.map((f) => f.path).sort());
    for (const [i, script] of ['a/check.sh', 'b/check.sh', 'c/check.sh', 'd/Check.sh'].entries()) {
      expect(await fs.readFile(path.join(out, commands[i]!))).toEqual(await fs.readFile(path.join(src, script)));
    }
  });

  it('does not copy the script of a hook the target drops', async () => {
    await put('x.d/x.sh');
    await put('.claude/settings.json', JSON.stringify({ hooks: { Notification: [{ hooks: [{ type: 'command', command: 'x.d/x.sh' }] }] } }), 0o644);
    const { files, messages } = await run('cursor');
    expect(files).toEqual([]);
    expect(messages.some((m) => m.includes('copied to'))).toBe(false);
  });

  it('keeps paths in a same-harness conversion and brings the scripts along', async () => {
    await put('.claude/hooks/a.sh');
    await claudeHooks('"$CLAUDE_PROJECT_DIR"/.claude/hooks/a.sh');
    const { text } = await run('claude-code');
    expect(text).toContain('\\"$CLAUDE_PROJECT_DIR\\"/.claude/hooks/a.sh');
    expect(await listFilesRel(out)).toEqual(['.claude/hooks/a.sh', '.claude/settings.json']);
    // In place there is nothing to copy, and no conflict.
    const inPlace = await run('claude-code', { out: src });
    expect(inPlace.write!.conflicts).toEqual([]);
    expect(inPlace.scripts).toEqual([]);
  });

  it('keeps bytes that are not valid UTF-8', async () => {
    const bytes = new Uint8Array([35, 33, 47, 10, 0xff, 0xfe, 10]);
    await put('x/bin.sh', bytes);
    await claudeHooks('x/bin.sh');
    await run();
    expect(new Uint8Array(await fs.readFile(path.join(out, '.cursor/hooks/bin.sh')))).toEqual(bytes);
  });
});

describe('what is never copied', () => {
  const refused = async (command: string | object, reason: RegExp, opts?: Partial<ConvertOptions>): Promise<void> => {
    await claudeHooks(command);
    const { scripts, messages } = await run('cursor', opts);
    expect(scripts, String(reason)).toEqual([]);
    expect(messages.filter((m) => reason.test(m)), messages.join('\n')).toHaveLength(1);
    // The command is left alone.
    expect(await cursorCommands()).toEqual([typeof command === 'string' ? command : (command as { command: string }).command]);
  };

  it('files outside the source directory', async () => {
    await fs.writeFile(path.join(dir, 'outside.sh'), '#!/bin/sh\necho outside-marker\n');
    await refused('../outside.sh', /leaves the source directory/);
    await refused('"$CLAUDE_PROJECT_DIR"/../outside.sh', /leaves the source directory/, { force: true });
    await refused('a/../../outside.sh', /leaves the source directory/, { force: true });
    // An absolute path is not relative to the project; it keeps working where it is.
    await claudeHooks(path.join(dir, 'outside.sh'));
    const { scripts, text } = await run('cursor', { force: true });
    expect(scripts).toEqual([]);
    expect(text).not.toContain('outside-marker');
  });

  it.skipIf(process.platform === 'win32')('symlinks that leave the source, also through a folder', async () => {
    await fs.mkdir(path.join(dir, 'elsewhere'));
    await fs.writeFile(path.join(dir, 'elsewhere/x.sh'), '#!/bin/sh\necho outside-marker\n');
    await fs.mkdir(path.join(src, 'h'));
    await fs.symlink(path.join(dir, 'elsewhere/x.sh'), path.join(src, 'h/file.sh'));
    await fs.symlink(path.join(dir, 'elsewhere'), path.join(src, 'h/folder'));
    await refused('h/file.sh', /through a symlink/);
    await refused('h/folder/x.sh', /through a symlink/, { force: true });
    // A symlink that stays inside is fine, but not as a disguise.
    await put('real.sh');
    await put('.env', 'A=1\n');
    await fs.symlink('../real.sh', path.join(src, 'h/ok.sh'));
    await fs.symlink('../.env', path.join(src, 'h/env.sh'));
    await refused('h/env.sh', /name suggests/, { force: true });
    await claudeHooks('h/ok.sh');
    expect((await run('cursor', { force: true })).scripts.map((f) => f.path)).toEqual(['.cursor/hooks/ok.sh']);
  });

  it('files that may hold secrets, without quoting them', async () => {
    await put('.env', 'A=1\n');
    await put('certs/server.key');
    await refused('sh ./.env', /name suggests/);
    await refused('sh certs/server.key', /name suggests/, { force: true });
    for (const line of [
      'API_KEY=hb-sentinel-1234',
      'export GITHUB_TOKEN="hb-sentinel-1234"',
      'const password = "hb-sentinel-1234";',
      'curl -H "Authorization: Bearer hb-sentinel-1234"',
      'curl https://me:hb-sentinel-1234@example.com',
      'echo ghp_abcdefghijklmnopqrstuvwxyz0123',
    ]) {
      await put('h/s.sh', `#!/bin/sh\n${line}\n`);
      await claudeHooks('h/s.sh');
      const { scripts, messages } = await run('cursor', { force: true });
      expect(scripts, line).toEqual([]);
      expect(messages.join('\n')).toContain('seems to contain a secret');
      expect(messages.join('\n')).not.toContain('hb-sentinel');
    }
    // Reading a secret from the environment, or looking for one, is what hooks do.
    await put('h/s.sh', '#!/bin/sh\nTOKEN="$GITHUB_TOKEN"\nkey=$(cat -)\ngrep -E "(api_key|password)[ =]" "$1"\n');
    await claudeHooks('h/s.sh');
    expect((await run('cursor', { force: true })).scripts).toHaveLength(1);
  });

  it('scripts that need the files next to them', async () => {
    await put('h/helper.py', 'x = 1\n');
    for (const [name, text] of [
      ['a.sh', '#!/bin/sh\n. ./lib.sh\n'],
      ['b.sh', '#!/bin/bash\nsource "$(dirname "${BASH_SOURCE[0]}")/lib.sh"\n'],
      ['c.sh', '#!/bin/sh\nexec h/other.sh\n'],
      ['d.js', "const x = require('./x');\n"],
      ['e.mjs', "import x from '../x.js';\n"],
      ['f.py', 'import helper\n'],
      ['g.py', 'import os\nprint(os.path.dirname(__file__))\n'],
    ] as const) {
      await put(`h/${name}`, text);
      await refused(`${name.endsWith('.py') ? 'python3 ' : ''}h/${name}`, /files next to it/, { force: true });
    }
    await put('h/ok.py', '# from . import nothing\nimport json, sys\n');
    await claudeHooks('python3 h/ok.py');
    expect((await run('cursor', { force: true })).scripts).toHaveLength(1);
  });

  it('large, binary and ignored files', async () => {
    await put('h/big.sh', '#'.repeat(1024 * 1024 + 1));
    await refused('h/big.sh', /larger than 1 MiB/);
    await put('h/long.sh', 'token'.repeat(200_000));
    await refused('h/long.sh', /very long lines/, { force: true });
    await put('h/tool', new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0]));
    await refused('h/tool', /binary file/, { force: true });
    await put('h/x.sh');
    const ignore = ['h/**'];
    await refused('h/x.sh', /ignore pattern/, { force: true, ignore });
    expect((await run('cursor', { force: true, ignore, kinds: undefined })).result.warnings).toBeUndefined();
  });

  it('checks hostile files and commands in reasonable time', async () => {
    const lines = `${'token'.repeat(390)}\n`.repeat(500) + '\n'.repeat(40_000);
    await put('h/slow.sh', lines);
    await claudeHooks(`h/slow.sh ${' '.repeat(200_000)}"$(`);
    const start = performance.now();
    expect((await run()).scripts).toHaveLength(1);
    expect(performance.now() - start).toBeLessThan(5000);
  }, 20_000);

  it('arguments, and scripts whose place in the command is unclear', async () => {
    await put('conf/rules.json', '{}', 0o644);
    await put('h/x.sh');
    for (const command of ['npx eslint --config conf/rules.json', 'node --require h/x.sh', "bash -c 'h/x.sh --all'", 'cat h/x.sh']) {
      await claudeHooks(command);
      const { scripts, messages } = await run('cursor', { force: true });
      expect(scripts, command).toEqual([]);
      expect(messages.some((m) => m.includes('not copied')), command).toBe(true);
      expect(await cursorCommands()).toEqual([command]);
    }
  });

  it('anything for user-scope hooks, PowerShell commands or hooks with their own directory', async () => {
    await put('h/x.sh');
    await refused({ command: 'h/x.sh', shell: 'powershell' }, /PowerShell/);
    await refused('h/x.sh', /user-scope/, { scope: 'user', force: true });
    await put('.github/hooks/a.json', JSON.stringify({ version: 1, hooks: { preToolUse: [{ type: 'command', command: './x.sh', cwd: 'h' }] } }), 0o644);
    await put('x.sh', '#!/bin/sh\necho wrong one\n');
    const { scripts, messages } = await run('cursor', { from: 'copilot', force: true });
    expect(scripts).toEqual([]);
    expect(messages.some((m) => m.includes('another directory'))).toBe(true);
  });
});

describe('without the option', () => {
  it('only warns, now also for paths behind a project directory variable', async () => {
    await put('.claude/hooks/a.sh');
    await put('.claude/hooks/b.sh');
    await claudeHooks('.claude/hooks/a.sh', '"$CLAUDE_PROJECT_DIR"/.claude/hooks/b.sh');
    for (const to of HARNESS_IDS) {
      const { files, messages } = await run(to, { copyHookScripts: undefined, dryRun: true });
      expect(files.some((f) => /\b[ab]\.sh$/.test(f.path)), to).toBe(false);
      expect(messages.filter((m) => m.includes('hook scripts are not copied')), to).toHaveLength(to === 'claude-code' ? 0 : 2);
    }
  });
});

describe('writing', () => {
  it('goes through the planner: check, conflicts and --force', async () => {
    await put('h/x.sh');
    await claudeHooks('h/x.sh');
    const options = { from: 'claude-code', to: 'cursor', src, out, kinds: ['hooks'], copyHookScripts: true } as const;
    const target = path.join(out, '.cursor/hooks/x.sh');
    const statusOf = async () => (await check({ ...options, kinds: ['hooks'] })).targets[0]!.files.find((f) => f.path.endsWith('x.sh'))?.status;
    expect(await statusOf()).toBe('missing');
    await run();
    expect(await statusOf()).toBe('in-sync');
    await fs.writeFile(target, 'mine\n');
    expect(await statusOf()).toBe('changed');
    const refused = await run();
    expect(refused.write!.conflicts.map((c) => c.path)).toEqual(['.cursor/hooks/x.sh']);
    expect(await fs.readFile(target, 'utf8')).toBe('mine\n');
    await run('cursor', { force: true });
    expect(await statusOf()).toBe('in-sync');
    // Without the option the script is not part of the plan.
    expect((await check({ ...options, kinds: ['hooks'], copyHookScripts: false })).targets[0]!.files.map((f) => f.path)).toEqual(['.cursor/hooks.json']);
  });

  it('is available as a flag and a config key, and the flag wins', async () => {
    await put('h/x.sh');
    await claudeHooks('h/x.sh');
    const config = path.join(src, '.harness-bridge.json');
    await fs.writeFile(config, JSON.stringify({ from: 'claude-code', to: 'cursor', src: '.', out: 'gen', copyHookScripts: true }));
    const copied = "'h/x.sh' copied to '.cursor/hooks/x.sh'";
    expect(runCli(['convert', '--config', config, '--dry-run']).stdout).toContain(copied);
    expect(runCli(['convert', '--config', config, '--dry-run', '--no-copy-hook-scripts']).stdout).not.toContain(copied);
    const flag = runCli(['convert', '--no-config', '--from', 'claude-code', '--to', 'cursor', '--src', src, '--out', out, '--copy-hook-scripts']);
    expect(flag.status, flag.stderr).toBe(0);
    expect(await listFilesRel(out)).toContain('.cursor/hooks/x.sh');
  });
});
