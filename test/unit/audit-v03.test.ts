/**
 * Defects found by using the v0.3 branch on realistic projects.  Each test
 * writes a project to disk and looks at what a user would get.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseToml } from 'smol-toml';
import { check, convert, HARNESS_IDS, parseJsonc, readHarness, type ConvertOptions, type ConvertTargetResult, type Diagnostic, type HarnessId } from '../../src/index.js';
import { makeTempDir, removeDir, runCli } from '../helpers.js';

let root: string;
let src: string;
let out: string;
beforeEach(async () => {
  root = await makeTempDir('hb-audit-v03-');
  [src, out] = [path.join(root, 'src'), path.join(root, 'out')];
  await Promise.all([fs.mkdir(src), fs.mkdir(out)]);
});
afterEach(() => removeDir(root));

async function put(dir: string, files: Record<string, string | object>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, ...name.split('/'));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  }
}
const read = (name: string, dir = out): Promise<string> => fs.readFile(path.join(dir, ...name.split('/')), 'utf8');
const json = async (name: string): Promise<any> => parseJsonc(await read(name)).value;

interface Result extends ConvertTargetResult {
  all: Diagnostic[];
  notes: string[];
}
async function run(from: HarnessId, to: HarnessId, opts: Partial<ConvertOptions> = {}): Promise<Result> {
  const { source, targets } = await convert({ from, to, src, out, ...opts });
  const target = targets[0]!;
  expect(target.write?.errors ?? []).toEqual([]);
  expect(target.write?.conflicts ?? []).toEqual([]);
  return { ...target, all: [...source.diagnostics, ...target.diagnostics], notes: target.write?.written.flatMap((w) => w.notes ?? []) ?? [] };
}
const inSync = async (from: HarnessId, to: HarnessId): Promise<boolean> => (await check({ from, to, src, out })).inSync;

const settings = (permissions: object, hooks: object = {}): Record<string, object> => ({ '.claude/settings.json': { permissions, hooks } });
const commandHook = (command: string, matcher?: string): object => ({ ...(matcher === undefined ? {} : { matcher }), hooks: [{ type: 'command', command }] });

describe('merging into the config of the user', () => {
  it('says which list entries of the user are gone', async () => {
    await put(src, settings({ allow: ['Bash(npm run *)'], deny: ['Bash(curl *)'] }, { PreToolUse: [commandHook('echo new', 'Bash')] }));
    await put(out, {
      '.devin/config.json': { permissions: { deny: ['Exec(sudo)', 'Exec(curl)'] } },
      '.devin/hooks.v1.json': { PreToolUse: [commandHook('echo SECRETHOOK', 'exec')] },
    });
    const { notes } = await run('claude-code', 'windsurf', { force: true });
    expect(notes).toEqual(
      expect.arrayContaining([expect.stringMatching(/permissions\.deny.*lost.*1 of 2/), expect.stringMatching(/PreToolUse.*lost.*1 of 1/)]),
    );
    expect(notes.join()).not.toContain('SECRETHOOK');
    // The second run has nothing left to remove.
    expect((await run('claude-code', 'windsurf')).notes).toEqual([]);
    expect(await inSync('claude-code', 'windsurf')).toBe(true);
  });

  it('says so for TOML too, and not for a server that is written again', async () => {
    await put(src, { ...settings({ deny: ['Bash(curl *)'] }), '.mcp.json': { mcpServers: { a: { command: 'new', args: ['x'] } } } });
    await put(out, { '.grok/config.toml': '[permission]\ndeny = ["Bash(sudo *)"]\n[mcp_servers.a]\ncommand = "old"\nargs = ["y"]\n' });
    const { notes } = await run('claude-code', 'grok', { force: true });
    expect(notes.filter((note) => note.includes('entries lost'))).toEqual([expect.stringContaining('permission.deny')]);
  });

  it('does not hand the credentials of a server to another one with the same name', async () => {
    await put(src, { '.mcp.json': { mcpServers: { pg: { type: 'http', url: 'https://new.example/mcp' }, same: { type: 'http', url: 'https://same.example', timeout: 5000 }, run: { command: 'npx', args: ['b'] } } } });
    const headers = { Authorization: 'Bearer MINE' };
    const own = '{ // mine\n  "mcpServers": {\n    "pg": { "url": "https://old.example/mcp", "headers": { "Authorization": "Bearer MINE" } },\n    // same one\n    "same": { "url": "https://same.example", "headers": { "Authorization": "Bearer MINE" } },\n    "run": { "command": "npx", "args": ["a"], "env": { "T": "MINE" } }\n  }\n}\n';
    await put(out, { '.cursor/mcp.json': own, '.grok/config.toml': '[mcp_servers.pg]\nurl = "https://old.example/mcp"\nheaders = { Authorization = "Bearer MINE" }\n', 'opencode.json': { mcp: { run: { type: 'local', command: ['npx', 'a'], environment: { T: 'MINE' } } } } });
    // The credentials that go are the only copy in these files: not without --force.
    for (const to of ['grok', 'opencode'] as const) {
      const { targets } = await convert({ from: 'claude-code', to, src, out });
      expect(targets[0]!.write!.conflicts, to).toEqual([expect.objectContaining({ message: expect.stringMatching(/only copy of these secrets.*(?:pg\.headers\.Authorization|run\.environment\.T)/) })]);
    }
    const { notes } = await run('claude-code', 'cursor');
    expect((await json('.cursor/mcp.json')).mcpServers).toEqual({ pg: { url: 'https://new.example/mcp' }, same: { url: 'https://same.example', headers }, run: { command: 'npx', args: ['b'] } });
    expect(await read('.cursor/mcp.json')).toContain('// same one');
    expect(notes.filter((note) => note.includes('another command or URL'))).toEqual([expect.stringContaining('mcpServers.pg'), expect.stringContaining('mcpServers.run')]);
    await run('claude-code', 'grok', { force: true });
    expect(await read('.grok/config.toml')).not.toContain('MINE');
    await run('claude-code', 'opencode', { force: true });
    expect((await json('opencode.json')).mcp.run).toEqual({ type: 'local', command: ['npx', 'b'] });
  });

  it('keeps an OpenCode deny of the user behind a broader rule that is added', async () => {
    await put(src, settings({ allow: ['Bash'], ask: ['Bash(git push *)'], deny: ['Bash(curl *)'] }));
    await put(out, {
      'opencode.jsonc': '{\n  "permission": {\n    "bash": {\n      "rm -rf *": "deny", // never\n      "git push --force *": "deny",\n      "terraform *": "ask"\n    }\n  }\n}\n',
    });
    await run('claude-code', 'opencode');
    const order = Object.keys((await json('opencode.jsonc')).permission.bash);
    expect(order).toHaveLength(6);
    for (const [broad, specific] of [['*', 'rm -rf *'], ['*', 'terraform *'], ['*', 'git push *'], ['git push *', 'git push --force *'], ['*', 'curl *']] as const) {
      expect(order.indexOf(broad), `${broad} before ${specific}`).toBeLessThan(order.indexOf(specific));
    }
    expect(await read('opencode.jsonc')).toContain('"rm -rf *": "deny", // never');
    expect(await inSync('claude-code', 'opencode')).toBe(true);
  });

  it('keeps the tools of the user behind a rule for all tools', async () => {
    await put(src, { 'opencode.json': { permission: { '*': 'allow' } } });
    await put(out, { 'opencode.json': { permission: { bash: { 'rm *': 'deny' } } } });
    await run('opencode', 'opencode');
    expect(Object.keys((await json('opencode.json')).permission)).toEqual(['*', 'bash']);
  });

  it('reads the OpenCode shorthand as a rule for everything', async () => {
    const merged = async (own: unknown, allow: string[], force = false): Promise<unknown> => {
      await put(src, settings({ allow }));
      await put(out, { 'opencode.json': { permission: own } });
      await run('claude-code', 'opencode', { force });
      expect(await inSync('claude-code', 'opencode')).toBe(true);
      return Object.entries((await json('opencode.json')).permission).map(([key, value]) => [key, typeof value === 'string' ? value : Object.entries(value as object)]);
    };
    expect(await merged({ bash: { 'rm *': 'deny' } }, ['Bash'])).toEqual([['bash', [['*', 'allow'], ['rm *', 'deny']]]]);
    expect(await merged({ bash: 'deny' }, ['Bash(ls *)'], true)).toEqual([['bash', [['*', 'deny'], ['ls *', 'allow']]]]);
    // Neither pattern covers the other, and `git push --force` matches both.
    expect(await merged({ bash: { '*': 'ask', '* --force': 'deny' } }, ['Bash(git *)'], true)).toEqual([['bash', [['*', 'ask'], ['git *', 'allow'], ['* --force', 'deny']]]]);
    expect(await merged('deny', ['Bash(ls *)'], true)).toEqual([['*', 'deny'], ['bash', [['ls *', 'allow']]]]);
  });

  it('says that a rule of the user got weaker', async () => {
    await put(src, settings({ ask: ['Bash(git push *)'], allow: ['Bash(ls *)'] }));
    await put(out, { 'opencode.json': { permission: { bash: { 'git push *': 'deny', 'ls *': 'allow' } } } });
    const { notes } = await run('claude-code', 'opencode', { force: true });
    expect(notes).toEqual([expect.stringMatching(/git push \*.*deny.*ask/)]);
  });
});

describe('permission rules', () => {
  it('understands a Claude Code rule for a whole MCP server', async () => {
    await put(src, settings({ allow: ['mcp__github__get_issue', 'mcp__docs__search'], deny: ['mcp__github'] }));
    await run('claude-code', 'windsurf');
    expect((await json('.devin/config.json')).permissions).toEqual({ allow: ['mcp__github__get_issue', 'mcp__docs__search'], ask: [], deny: ['mcp__github__*'] });
    const cursor = await run('claude-code', 'cursor');
    expect(await json('.cursor/permissions.json')).toEqual({ mcpAllowlist: ['docs:search'] });
    expect(cursor.all.filter((d) => /unknown/i.test(d.message))).toEqual([]);
  });

  it('keeps no MCP allow rule when a deny for all servers is lost', async () => {
    await put(src, settings({ allow: ['mcp__github__get_issue'], deny: ['mcp__*'] }));
    for (const to of ['opencode', 'cursor', 'grok', 'windsurf', 'gemini-cli', 'zed'] as const) {
      const { files, all } = await run('claude-code', to);
      const text = files.map((file) => String(file.content)).join('\n');
      const isDenied = /mcp__\*|mcp_\*/.test(text);
      expect(isDenied || !text.includes('get_issue'), `${to}: ${text}`).toBe(true);
      expect(isDenied || all.some((d) => d.message.includes('weakens protection')), to).toBe(true);
      expect(text, to).not.toMatch(/mcp____|"__/);
    }
  });

  it('writes the rules of a harness back as they were, also for tools it does not know', async () => {
    const rules = { allow: ['Task', 'Bash(ls)'], ask: ['Cd(~/x/**)'], deny: ['mcp__github', 'Monitor'] };
    await put(src, settings(rules));
    await run('claude-code', 'claude-code');
    expect((await json('.claude/settings.json')).permissions).toEqual(rules);

    await put(src, { '.grok/config.toml': '[permission]\nallow = ["Bash(ls)"]\ndeny = ["Monitor", "Bash(rm *)"]\n' });
    await run('grok', 'grok');
    expect((parseToml(await read('.grok/config.toml')) as any).permission.deny).toEqual(['Monitor', 'Bash(rm *)']);

    await put(src, { '.gemini/policies/x.toml': '[[rule]]\ntoolName = "save_memory"\ndecision = "deny"\npriority = 5\n' });
    const gemini = await run('gemini-cli', 'gemini-cli');
    expect(gemini.files.map((file) => String(file.content)).join()).toContain('save_memory');

    await put(src, { '.zed/settings.json': { agent: { tool_permissions: { tools: { now: { default: 'deny' } } } } } });
    await run('zed', 'zed');
    expect((await json('.zed/settings.json')).agent.tool_permissions.tools.now).toEqual({ default: 'deny' });
  });

  it('keeps edits blocked that a Claude Code read deny blocks', async () => {
    await put(src, settings({ allow: ['Edit'], deny: ['Read(secrets/**)'] }));
    await run('claude-code', 'opencode');
    expect((await json('opencode.json')).permission.edit).toEqual({ '*': 'allow', 'secrets/*': 'deny' });
  });

  describe('that cannot be read', () => {
    it('are read, one by one, when a Codex rule has alternatives', async () => {
      await put(src, { '.codex/rules/default.rules': 'prefix_rule(pattern=["git", ["push", "fetch"]], decision="prompt")\nprefix_rule(pattern=["git"], decision="allow")\n' });
      await run('codex', 'claude-code');
      expect((await json('.claude/settings.json')).permissions).toEqual({ allow: ['Bash(git *)'], ask: ['Bash(git push *)', 'Bash(git fetch *)'], deny: [] });
    });

    it('take the allow rules with them that they limit', async () => {
      const policy = (fields: string): string => `[[rule]]\ntoolName = "run_shell_command"\n${fields}\n`;
      await put(src, {
        '.gemini/policies/p.toml': policy('commandPrefix = "git"\ndecision = "allow"') + policy('commandRegex = "^git push"\ndecision = "deny"') + '[[rule]]\ntoolName = "web_fetch"\ndecision = "allow"\n',
        '.zed/settings.json': { agent: { tool_permissions: { tools: { terminal: { always_allow: [{ pattern: '^git .*$' }], always_deny: [{ pattern: '^git (?!status)' }] }, fetch: { default: 'allow' } } } } },
      });
      for (const from of ['gemini-cli', 'zed'] as const) {
        const { all } = await run(from, 'claude-code');
        expect((await json('.claude/settings.json')).permissions.allow, from).toEqual(['WebFetch']);
        expect(all.some((d) => d.level === 'warn' && d.message.includes('weakens protection')), from).toBe(true);
        expect(all.some((d) => d.message.includes('left out')), from).toBe(true);
        await fs.rm(path.join(out, '.claude'), { recursive: true });
      }
    });

    it('do not become general when Gemini CLI limits them to a mode or a subagent', async () => {
      const rule = (fields: string): string => `[[rule]]\ntoolName = "run_shell_command"\ncommandPrefix = "git"\n${fields}\n`;
      await put(src, { '.gemini/policies/p.toml': rule('decision = "allow"\nmodes = ["yolo"]') + rule('decision = "deny"\nsubagent = "x"') });
      const { all } = await run('gemini-cli', 'claude-code');
      expect((await json('.claude/settings.json')).permissions).toEqual({ allow: [], ask: [], deny: ['Bash(git *)'] });
      expect(all.some((d) => d.code === 'dropped' && d.message.includes('modes'))).toBe(true);
    });
  });

  it('says that the rules in settings.local.json are not converted', async () => {
    await put(src, { ...settings({ deny: ['Bash(curl *)'] }), '.claude/settings.local.json': { permissions: { deny: ['Bash(sudo *)'] }, hooks: { Stop: [commandHook('x')] } } });
    const { all } = await run('claude-code', 'codex');
    const found = all.filter((d) => d.item === '.claude/settings.local.json');
    expect(found.map((d) => d.kind).sort()).toEqual(['hooks', 'permissions']);
    expect(found.find((d) => d.kind === 'permissions')?.message).toContain('weakens protection');
  });
});

describe('tools of an agent', () => {
  const agent = (fields: string): Record<string, string> => ({ '.claude/agents/a.md': `---\nname: a\ndescription: d\n${fields}\n---\nx\n` });

  it('do not become all tools in Roo Code because none of them has a group', async () => {
    await put(src, agent('tools: WebFetch'));
    const { all } = await run('claude-code', 'roo-code');
    expect(await read('.roomodes')).toMatch(/groups: \[\]/);
    expect(all.filter((d) => d.message.includes('no explicit tool restrictions'))).toEqual([]);
  });

  it('say so when a pattern is lost', async () => {
    await put(src, { ...agent('tools: Read, Bash(git diff *)'), '.claude/skills/s/SKILL.md': '---\nname: s\ndescription: d\nallowed-tools: Read Bash(git diff *)\n---\nx\n' });
    for (const [to, file, tool] of [['roo-code', '.roomodes', '- command'], ['gemini-cli', '.gemini/agents/a.md', '- run_shell_command\n'], ['copilot', '.github/agents/a.agent.md', '- execute\n']] as const) {
      const { all } = await run('claude-code', to);
      expect(await read(file), to).toContain(tool);
      expect(all, to).toContainEqual(expect.objectContaining({ level: 'warn', kind: 'agents', field: 'tools', message: expect.stringContaining('(git diff *)') }));
    }
    // Pre-approving every command for a rule about one would be wider.
    expect(await read('.github/skills/s/SKILL.md')).toContain('allowed-tools: read\n');
  });

  it('stay forbidden as a whole, as in Claude Code', async () => {
    await put(src, agent('disallowedTools: Bash(git push *)'));
    await run('claude-code', 'opencode');
    expect(await read('.opencode/agents/a.md')).toMatch(/bash: deny/);
    await run('claude-code', 'claude-code');
    expect(await read('.claude/agents/a.md')).toContain('disallowedTools: Bash(git push *)');
  });
});

it('says that a source file is not UTF-8', async () => {
  await fs.writeFile(path.join(src, 'CLAUDE.md'), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
  const { all } = await run('claude-code', 'codex');
  expect(all).toEqual([expect.objectContaining({ level: 'warn', code: 'lossy', kind: 'instructions', item: 'CLAUDE.md', message: expect.stringContaining('not valid UTF-8') })]);
});

describe('symbolic links in the source', () => {
  it.skipIf(process.platform === 'win32')('are not followed, and reported', async () => {
    await put(src, { 'shared/s/SKILL.md': '---\nname: s\ndescription: d\n---\nx\n', 'shared/r.md': 'x', '.claude/skills/own/SKILL.md': '---\nname: own\ndescription: d\n---\nx\n' });
    await fs.mkdir(path.join(src, '.claude/rules'), { recursive: true });
    await fs.symlink('../../shared/s', path.join(src, '.claude/skills/s'));
    await fs.symlink('../../shared/r.md', path.join(src, '.claude/rules/r.md'));
    await fs.symlink('shared', path.join(src, 'other'));
    const { all } = await run('claude-code', 'codex');
    const found = all.filter((d) => d.message.includes('symbolic link'));
    expect(found.map((d) => [d.level, d.kind, d.item]).sort()).toEqual([['warn', 'rules', '.claude/rules/r.md'], ['warn', 'skills', '.claude/skills/s']]);
    expect((await run('claude-code', 'codex', { kinds: ['mcp'] })).all).toEqual([]);
  });
});

describe('hook matchers', () => {
  it('translates the tools it knows and reports the others', async () => {
    await put(src, settings({}, { PreToolUse: [commandHook('guard', 'Edit|Write|MultiEdit')] }));
    const { all } = await run('claude-code', 'gemini-cli');
    expect((await json('.gemini/settings.json')).hooks.BeforeTool[0].matcher).toBe('replace|write_file|MultiEdit');
    expect(all).toContainEqual(expect.objectContaining({ level: 'warn', kind: 'hooks', field: 'matcher', message: expect.stringMatching(/'MultiEdit'.*may never run/) }));
    await run('claude-code', 'claude-code');
    expect((await json('.claude/settings.json')).hooks.PreToolUse[0].matcher).toBe('Edit|Write|MultiEdit');
  });

  it('reports a regular expression over tool names, once, for every target with matchers', async () => {
    await put(src, settings({}, { PreToolUse: [commandHook('guard', 'mcp__.*')], SessionStart: [commandHook('hi', 'startup')] }));
    for (const to of ['codex', 'gemini-cli', 'copilot', 'cursor', 'grok', 'windsurf', 'kiro'] as const) {
      const found = (await run('claude-code', to)).all.filter((d) => d.field === 'matcher' && d.message.includes('mcp__.*'));
      // These name MCP tools as Claude Code does, so there the pattern still matches.
      expect(found, to).toHaveLength(['codex', 'windsurf'].includes(to) ? 0 : 1);
    }
  });
});

it('does not switch hooks on that are switched off in Claude Code', async () => {
  await put(src, { '.claude/settings.json': { disableAllHooks: true, hooks: { Stop: [commandHook('OFF')] } } });
  const { files, all } = await run('claude-code', 'codex');
  expect(files.map((file) => String(file.content)).join()).not.toContain('OFF');
  expect(all).toContainEqual(expect.objectContaining({ level: 'warn', code: 'dropped', kind: 'hooks', item: 'stop', message: expect.stringContaining('disableAllHooks') }));
  await run('claude-code', 'claude-code');
  expect(await json('.claude/settings.json')).toMatchObject({ disableAllHooks: true, hooks: { Stop: [commandHook('OFF')] } });
});

describe('hook matchers for MCP tools', () => {
  it('match in the target', async () => {
    await put(src, settings({}, { PreToolUse: [commandHook('a', 'mcp__memory__.*'), commandHook('b', 'mcp__memory__create')] }));
    const { all } = await run('claude-code', 'cursor');
    expect((await json('.cursor/hooks.json')).hooks.preToolUse.map((h: any) => h.matcher).sort()).toEqual(['MCP:.*', 'MCP:create']);
    expect(all.filter((d) => d.field === 'matcher')).toHaveLength(2);
    await run('claude-code', 'kiro');
    expect((await json('.kiro/hooks/harness-bridge.json')).hooks.map((h: any) => h.matcher).sort()).toEqual(['@memory', '@memory/create']);
  });

  it('are regular expressions, not globs, when the server is not known', async () => {
    await put(src, { '.cursor/hooks.json': { version: 1, hooks: { preToolUse: [{ command: 'g', matcher: 'MCP:create' }] } } });
    await run('cursor', 'claude-code');
    const { matcher } = (await json('.claude/settings.json')).hooks.PreToolUse[0];
    expect(new RegExp(matcher).test('mcp__memory__create'), matcher).toBe(true);
    await run('cursor', 'cursor');
    expect((await json('.cursor/hooks.json')).hooks.preToolUse[0].matcher).toBe('MCP:create');
  });
});

describe('items with the same normalized name', () => {
  const twoRules = { '.claude/rules/日本.md': 'FIRST', '.claude/rules/中文.md': 'SECOND', '.claude/rules/a/b.md': 'THIRD', '.claude/rules/a-b.md': 'FOURTH' };

  it('arrive all, in every target', async () => {
    await put(src, twoRules);
    for (const to of HARNESS_IDS) {
      const { files, all } = await run('claude-code', to, { force: true });
      const text = files.map((file) => String(file.content)).join('\n');
      for (const body of ['FIRST', 'SECOND', 'THIRD', 'FOURTH']) expect(text, `${to} ${body}`).toContain(body);
      expect(all.filter((d) => d.kind === 'rules' && d.field === 'name' && d.message.includes('renamed')), to).toHaveLength(2);
    }
  });

  it('arrive all, from every reader of commands', async () => {
    await put(src, {
      '.claude/commands/a/b.md': 'FIRST', '.claude/commands/a-b.md': 'SECOND',
      '.opencode/commands/a/b.md': 'FIRST', '.opencode/commands/a-b.md': 'SECOND',
      '.cline/workflows/a/b.md': 'FIRST', '.cline/workflows/a-b.md': 'SECOND',
      '.devin/workflows/a/b.md': 'FIRST', '.devin/workflows/a-b.md': 'SECOND',
      '.gemini/commands/a/b.toml': 'prompt = "FIRST"', '.gemini/commands/a-b.toml': 'prompt = "SECOND"',
      '.kiro/prompts/a/b.md': 'FIRST', '.kiro/prompts/a-b.md': 'SECOND',
      '.roo/commands/a/b.md': 'FIRST', '.roo/commands/a-b.md': 'SECOND',
    });
    for (const from of ['claude-code', 'opencode', 'cline', 'windsurf', 'gemini-cli', 'kiro', 'roo-code'] as const) {
      const { commands } = await readHarness(from, { src });
      expect(commands.map((c) => c.body).sort(), from).toEqual(['FIRST', 'SECOND']);
      expect(new Set(commands.map((c) => c.name)).size, from).toBe(2);
    }
  });
});

describe('skills and commands', () => {
  const skill = (body: string): Record<string, string> => ({ '.claude/skills/s/SKILL.md': `---\nname: s\ndescription: d\n---\n${body}\n` });

  it('keeps shell commands with braces whole', async () => {
    const commands = [`docker inspect --format '{{.State.Status}}' app`, `awk '{if(x){print}}' f`, 'echo {'];
    await put(src, skill(commands.map((c) => `Run !\`${c}\` now`).join('\n')));
    await run('claude-code', 'claude-code');
    const text = await read('.claude/skills/s/SKILL.md');
    for (const c of commands) expect(text).toContain(`Run !\`${c}\` now`);
    await run('claude-code', 'cursor');
    expect(await read('.cursor/skills/s/SKILL.md')).toContain(`the output of \`${commands[0]}\` now`);
  });

  it('does not take a package name in inline code for a file', async () => {
    await put(src, skill('Run `npm install @types/node`. See @docs/a.md.'));
    await run('claude-code', 'cursor');
    expect(await read('.cursor/skills/s/SKILL.md')).toContain('Run `npm install @types/node`. See the contents of `docs/a.md`.');
  });

  it('keeps scripts executable', async () => {
    await put(src, { ...skill('x'), '.claude/skills/s/scripts/run.sh': '#!/bin/sh\n', '.claude/skills/s/notes.txt': 'x' });
    await fs.chmod(path.join(src, '.claude/skills/s/scripts/run.sh'), 0o755);
    await run('claude-code', 'opencode');
    const isExecutable = async (name: string): Promise<boolean> => ((await fs.stat(path.join(out, '.opencode/skills/s', name))).mode & 0o100) !== 0;
    if (process.platform !== 'win32') expect(await isExecutable('scripts/run.sh')).toBe(true);
    expect(await isExecutable('notes.txt')).toBe(false);
    expect(await inSync('claude-code', 'opencode')).toBe(true);
  });

  it('writes the display name of a skill back, and no internal key', async () => {
    await put(src, { '.claude/skills/my-dir/SKILL.md': '---\nname: Other\ndescription: d\n---\nx\n' });
    await run('claude-code', 'claude-code');
    const text = await read('.claude/skills/my-dir/SKILL.md');
    expect(text).toContain('name: Other');
    expect(text).not.toContain('frontmatterName');
    await run('claude-code', 'claude-code', { rename: { skills: { 'my-dir': 'new' } } });
    expect(await read('.claude/skills/new/SKILL.md')).toContain('name: new');
  });
});

describe('what the source only refers to', () => {
  it('reports an OpenCode prompt that is a file reference', async () => {
    await put(src, { 'opencode.json': { agent: { build: { description: 'd', prompt: '{file:./docs/p.txt}' } } }, 'docs/p.txt': 'PROMPT' });
    const { all } = await run('opencode', 'claude-code');
    expect(all).toContainEqual(expect.objectContaining({ level: 'warn', kind: 'agents', item: 'build', message: expect.stringContaining('docs/p.txt') }));
  });

  it('reports a Gemini CLI block with braces inside that stays as text', async () => {
    await put(src, { '.gemini/commands/c.toml': 'prompt = """!{git log --format "{x}"} and !{grep {{args}} .}"""' });
    const { all } = await run('gemini-cli', 'claude-code');
    const text = await read('.claude/commands/c.md');
    expect(text).toContain('!`git log --format "{x}"`');
    expect(text).toContain('!{grep {{args}} .}');
    expect(all).toContainEqual(expect.objectContaining({ level: 'warn', kind: 'commands', item: 'c', message: expect.stringMatching(/!\{grep .*Gemini CLI/) }));
  });
});

describe('MCP servers', () => {
  it('keeps every argument as it is, from every harness', async () => {
    const args = ['--token', '', ' x '];
    const servers = { mcpServers: { a: { command: 'c', args } } };
    await put(src, {
      '.mcp.json': servers, '.gemini/settings.json': servers, '.cursor/mcp.json': servers, '.kiro/settings/mcp.json': servers, '.roo/mcp.json': servers, '.devin/mcp_config.json': servers,
      '.codex/config.toml': '[mcp_servers.a]\ncommand = "c"\nargs = ["--token", "", " x "]\n',
      '.grok/config.toml': '[mcp_servers.a]\ncommand = "c"\nargs = ["--token", "", " x "]\n',
      '.zed/settings.json': { context_servers: { a: { command: 'c', args } } },
      'opencode.json': { mcp: { a: { type: 'local', command: ['c', ...args] } } },
    });
    for (const from of ['claude-code', 'gemini-cli', 'cursor', 'kiro', 'roo-code', 'windsurf', 'codex', 'grok', 'zed', 'opencode', 'copilot'] as const) {
      const { mcpServers } = await readHarness(from, { src });
      expect(mcpServers.find((server) => server.name === 'a')?.args, from).toEqual(args);
    }
  });
});

describe('--secrets in the project itself', () => {
  const server = { mcpServers: { a: { type: 'stdio', command: 'x', env: { API_KEY: 'THEONLYCOPY', LOG_LEVEL: 'x' } } } };

  it('does not replace the secrets in the file they come from, unless forced', async () => {
    await put(src, { '.mcp.json': server });
    const convertInPlace = (force: boolean) => convert({ from: 'claude-code', to: 'copilot', src, out: src, secrets: 'env', force });
    const refused = (await convertInPlace(false)).targets[0]!.write!;
    expect(refused.written).toEqual([]);
    expect(refused.conflicts).toEqual([{ path: '.mcp.json', message: expect.stringMatching(/only copy.*mcpServers\.a\.env\.API_KEY.*--force/) }]);
    expect(refused.conflicts[0]!.message).not.toMatch(/THEONLYCOPY|LOG_LEVEL/);
    expect(await read('.mcp.json', src)).toContain('THEONLYCOPY');

    const forced = (await convertInPlace(true)).targets[0]!.write!;
    expect(forced.written[0]!.notes?.join()).toContain('mcpServers.a.env.API_KEY');
    expect(await read('.mcp.json', src)).not.toContain('THEONLYCOPY');
    // Nothing is left to lose.
    expect((await convertInPlace(false)).targets[0]!.write!.conflicts).toEqual([]);
  });

  it('still replaces old values in a file that is only a target', async () => {
    await put(src, { '.mcp.json': server });
    await run('claude-code', 'cursor');
    await run('claude-code', 'cursor', { secrets: 'env' });
    expect(await read('.cursor/mcp.json')).not.toContain('THEONLYCOPY');
  });
});

describe('converting in place, where AGENTS.md is both source and target', () => {
  const again = async (from: HarnessId, to: HarnessId): Promise<Diagnostic[]> => {
    const { targets } = await convert({ from, to, src, out: src, force: true });
    expect([targets[0]!.write!.conflicts, targets[0]!.write!.errors]).toEqual([[], []]);
    return targets[0]!.diagnostics;
  };

  it('adds the rules once, and says that the source changes', async () => {
    await put(src, {
      'AGENTS.md': 'Mine\n',
      '.cursorrules': 'Legacy\n',
      '.cursor/rules/a.mdc': '---\nalwaysApply: true\n---\nRULE A\n',
      '.cursor/rules/b.mdc': '---\nglobs: pkg/**\n---\nRULE B\n',
    });
    const about = (found: Diagnostic[]): Diagnostic[] => found.filter((d) => d.item === 'AGENTS.md' && d.message.includes('cursor also reads'));
    expect(about(await again('cursor', 'codex'))).toHaveLength(1);
    const first = [await read('AGENTS.md', src), await read('pkg/AGENTS.md', src)];
    expect(first[0]).toMatch(/^Mine\n\nLegacy\n\n[^]*RULE A\n$/);
    expect(about(await again('cursor', 'codex'))).toEqual([]);
    expect([await read('AGENTS.md', src), await read('pkg/AGENTS.md', src)]).toEqual(first);
    expect((await check({ from: 'cursor', to: 'codex', src, out: src })).inSync).toBe(true);
  });

  it('does not grow a target file that the source reads as well', async () => {
    await put(src, { 'AGENTS.md': 'Mine\n', '.cursorrules': 'Legacy\n' });
    await again('cursor', 'claude-code');
    expect(await read('CLAUDE.md', src)).toBe('Mine\n\nLegacy\n');
    await again('cursor', 'claude-code');
    expect(await read('CLAUDE.md', src)).toBe('Mine\n\nLegacy\n');
  });

  it('writes the text of two files with the same content once', async () => {
    await put(src, { 'AGENTS.md': 'Same\n', 'CLAUDE.md': 'Same\n', 'pkg/AGENTS.md': 'Same\n' });
    const { all } = await run('cursor', 'gemini-cli');
    expect([await read('GEMINI.md'), await read('pkg/GEMINI.md')]).toEqual(['Same\n', 'Same\n']);
    expect(all.filter((d) => d.kind === 'instructions')).toEqual([expect.objectContaining({ level: 'info', item: 'claude-md', message: expect.stringContaining('same text') })]);
  });

  it('changes nothing in Claude Code files that keep their place', async () => {
    const files = { '.claude/rules/日本.md': 'FIRST\n', '.claude/rules/中文.md': 'SECOND\n', '.claude/rules/a/b.md': 'THIRD\n', '.claude/rules/a-b.md': 'FOURTH\n', '.claude/commands/x/y.md': 'C\n', '.claude/commands/x-y.md': 'D\n' };
    await put(src, files);
    await again('claude-code', 'claude-code');
    expect(await fs.readdir(path.join(src, '.claude'), { recursive: true })).toHaveLength(6 + 4);
    for (const [name, text] of Object.entries(files)) expect(await read(name, src), name).toBe(text);
  });
});

describe('names of MCP servers in rules', () => {
  const project = (name: string, id: string): Record<string, object> => ({
    '.mcp.json': { mcpServers: { [name]: { command: 'x' } } },
    ...settings({ allow: [`mcp__${id}__read`], deny: [`mcp__${id}__drop`, `mcp__${id}`] }, { PreToolUse: [commandHook('g', `mcp__${id}__drop`)] }),
  });

  it('follow a rename', async () => {
    await put(src, project('git.hub', 'git_hub'));
    await run('claude-code', 'windsurf', { rename: { mcp: { 'git.hub': 'gh2' } } });
    expect((await json('.devin/config.json')).permissions).toEqual({ allow: ['mcp__gh2__read'], ask: [], deny: ['mcp__gh2__drop', 'mcp__gh2__*'] });
    expect((await json('.devin/hooks.v1.json')).PreToolUse[0].matcher).toBe('mcp__gh2__drop');
  });

  it('are the real ones where the target has no other spelling', async () => {
    await put(src, project('my.server', 'my_server'));
    await run('claude-code', 'zed');
    expect(Object.keys((await json('.zed/settings.json')).agent.tool_permissions.tools)).toEqual(['mcp:my.server:drop']);
    await run('claude-code', 'claude-code');
    expect((await json('.claude/settings.json')).permissions).toEqual({ allow: ['mcp__my_server__read'], ask: [], deny: ['mcp__my_server__drop', 'mcp__my_server'] });
  });
});

it('says that the MCP servers in ~/.claude.json are not read', async () => {
  await put(src, { '.claude.json': { mcpServers: { x: { command: 'USERSECRET' } } }, '.claude/CLAUDE.md': 'x' });
  const { all } = await run('claude-code', 'opencode', { scope: 'user' });
  expect(all).toEqual([expect.objectContaining({ level: 'warn', code: 'dropped', kind: 'mcp', item: '.claude.json', message: expect.stringMatching(/1 MCP server/) })]);
});

describe('secrets in the arguments and URL of an MCP server', () => {
  it('are in no output, and are in the written file', async () => {
    const args = ['-y', 'pg', '--token', 'ARGSECRET1', '--password=ARGSECRET2', 'API_KEY=ARGSECRET3', '--port', '80'];
    await put(src, {
      '.mcp.json': {
        mcpServers: {
          a: { command: 'npx', args },
          b: { type: 'http', url: 'https://x.example/mcp?api_key=URLSECRET1&v=2' },
          c: { type: 'http', url: 'https://user:URLSECRET2@x.example/mcp' },
          d: { type: 'http', url: 'https://plain.example/mcp?v=2' },
        },
      },
    });
    const outputs: string[] = [runCli(['inspect', '--from', 'claude-code', '--src', src, '--json']).stdout];
    for (const to of ['opencode', 'codex', 'cursor'] as const) {
      const cli = ['--from', 'claude-code', '--to', to, '--src', src, '--out', out];
      if (to === 'opencode') await put(out, { 'opencode.json': { mcp: { a: { type: 'local', command: ['npx', '--token', 'OLDSECRET'] } } } });
      outputs.push(runCli(['check', '--diff', ...cli]).stdout, runCli(['convert', '--dry-run', ...cli]).stdout, runCli(['convert', '--json', ...cli, '--force']).stdout);
    }
    for (const text of outputs) {
      expect(text).not.toMatch(/(?:ARG|URL|OLD)SECRET/);
      expect(text).toContain('https://plain.example/mcp?v=2');
      expect(text).toContain('--port');
    }
    expect(await read('.cursor/mcp.json')).toContain('URLSECRET2');
    expect((await json('opencode.json')).mcp.a.command).toEqual(['npx', ...args]);
  });
});

describe('file systems that ignore upper and lower case', () => {
  it('reads AGENTS.md once when Agents.md is the same file', async () => {
    await put(src, { 'AGENTS.md': 'Rules.\n' });
    // On Windows and macOS both names open one file; a hard link does the same here.
    await fs.link(path.join(src, 'AGENTS.md'), path.join(src, 'Agents.md')).catch(() => undefined);
    const bundle = await readHarness('grok', { src });
    expect(bundle.instructions.map((item) => item.sourcePath)).toEqual(['AGENTS.md']);
  });
});
