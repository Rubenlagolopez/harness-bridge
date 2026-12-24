/**
 * Second round of the v0.3 audit: claims of another reviewer that turned out to
 * be right.  Each test writes a project to disk and looks at what a user gets.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import { convert, parseJsonc, type ConvertOptions, type Diagnostic, type HarnessId } from '../../src/index.js';
import { makeTempDir, PROJECT_ROOT, removeDir, runCli } from '../helpers.js';

let root: string;
let src: string;
let out: string;
beforeEach(async () => {
  root = await makeTempDir('hb-audit-r2-');
  [src, out] = [path.join(root, 'src'), path.join(root, 'out')];
  await Promise.all([fs.mkdir(src), fs.mkdir(out)]);
});
afterEach(() => removeDir(root));

async function put(files: Record<string, string | object>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(src, ...name.split('/'));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  }
}
const read = (name: string): Promise<string> => fs.readFile(path.join(out, ...name.split('/')), 'utf8');
const json = async (name: string): Promise<any> => parseJsonc(await read(name)).value;
const written = async (): Promise<string[]> => (await fs.readdir(out, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => path.relative(out, path.join(e.parentPath, e.name)).split(path.sep).join('/'));

/** Convert, and return everything that was reported. */
async function run(from: HarnessId, to: HarnessId, opts: Partial<ConvertOptions> = {}): Promise<Diagnostic[]> {
  await fs.rm(out, { recursive: true, force: true });
  await fs.mkdir(out);
  const { source, targets } = await convert({ from, to, src, out, ...opts });
  expect(targets[0]!.write?.errors ?? []).toEqual([]);
  expect(targets[0]!.write?.conflicts ?? []).toEqual([]);
  return [...source.diagnostics, ...targets[0]!.diagnostics];
}
const messages = (diagnostics: Diagnostic[]): string => diagnostics.map((d) => `${d.level} ${d.code} ${d.message}`).join('\n');

const agentMd = (frontmatter: string, body = 'Body.'): string => `---\nname: a\ndescription: d\n${frontmatter}---\n${body}\n`;
const roomodes = (groups: string): string => `customModes:\n  - slug: m\n    name: M\n    description: d\n    roleDefinition: r\n    groups: ${groups}\n`;

describe('Codex rules', () => {
  const rules = (text: string): Promise<void> => put({ '.codex/rules/default.rules': text });
  const claude = async (): Promise<any> => (await json('.claude/settings.json')).permissions;

  it('does not take the text of a string for a rule, or its # for a comment', async () => {
    await rules(
      [
        '"""Example: prefix_rule(pattern=["rm"], decision="allow")',
        "it's a # note",
        '"""',
        "NOTE = 'see # 12'; prefix_rule(pattern=[\"git\", \"push\"], decision=\"forbidden\")",
        'prefix_rule(pattern=["ls"], justification="""a ") b" c""")',
        '',
      ].join('\n'),
    );
    const found = await run('codex', 'claude-code');
    expect(await claude()).toMatchObject({ allow: ['Bash(ls *)'], deny: ['Bash(git push *)'] });
    expect(found.filter((d) => d.code === 'parse-error')).toEqual([]);
  });

  it('keeps an argument with spaces or shell characters in one piece', async () => {
    await rules('prefix_rule(pattern=["git", "commit", "-m", "fix bug"], decision="forbidden")\nprefix_rule(pattern=["grep", "a|b", "", "say \\"hi\\""], decision="allow")\n');
    await run('codex', 'codex');
    const text = await read('.codex/rules/harness-bridge.rules');
    expect(text).toContain('pattern = ["git", "commit", "-m", "fix bug"]');
    expect(text).toContain('pattern = ["grep", "a|b", "", "say \\"hi\\""]');

    await run('codex', 'claude-code');
    expect(await claude()).toMatchObject({ allow: ['Bash(grep "a|b" "" "say \\"hi\\"" *)'], deny: ['Bash(git commit -m "fix bug" *)'] });
  });

  it('does not turn a literal * into a wildcard that allows everything', async () => {
    await rules('prefix_rule(pattern=["rm", "*"], decision="allow")\nprefix_rule(pattern=["ls"], decision="allow")\n');
    const found = await run('codex', 'claude-code');
    expect((await claude()).allow).toEqual(['Bash(ls *)']);
    expect(messages(found)).toMatch(/warn dropped .*rm \*/);
    await run('codex', 'codex');
    expect(await read('.codex/rules/harness-bridge.rules')).toContain('pattern = ["rm", "*"]');
  });

  it('leaves out allow rules when a rule that may limit them could not be read', async () => {
    await rules('prefix_rule(pattern=["git"], decision="allow")\nprefix_rule(pattern=GIT_PUSH, decision="forbidden")\n');
    const found = await run('codex', 'claude-code');
    expect(JSON.stringify(await written().then((files) => Promise.all(files.map(read))))).not.toContain('Bash(git');
    expect(messages(found)).toMatch(/'ask' or 'deny' rule for 'bash' that may limit it/);
  });
});

describe('agents never get more tools', () => {
  it.each(['[]', '[mcp]'])('Roo Code mode with groups: %s', async (groups) => {
    await put({ '.roomodes': roomodes(groups) });
    await run('roo-code', 'roo-code');
    expect(parseYaml(await read('.roomodes')).customModes[0].groups).toEqual(parseYaml(groups));
    await run('roo-code', 'claude-code');
    expect(await read('.claude/agents/m.md')).toContain('tools: ""');
  });

  it('but tools: ["*"] is every tool, not none', async () => {
    await put({ '.github/agents/a.agent.md': agentMd('tools: ["*"]\n') });
    expect(messages(await run('copilot', 'roo-code'))).not.toContain("tool '*'");
    expect(parseYaml(await read('.roomodes')).customModes[0].groups).toEqual(['read', 'edit', 'command', 'mcp']);
    expect(messages(await run('copilot', 'claude-code'))).not.toContain("tool '*'");
    expect(await read('.claude/agents/a.md')).not.toContain('tools');
    for (const [to, file] of [['copilot', '.github/agents/a.agent.md'], ['gemini-cli', '.gemini/agents/a.md'], ['kiro', '.kiro/agents/a.md']] as const) {
      expect(messages(await run('copilot', to))).not.toContain("tool '*'");
      expect(await read(file)).toMatch(/tools:\n\s*- "\*"/);
    }
  });

  it('a deny rule for every tool reaches Gemini CLI', async () => {
    await put({ '.claude/settings.json': { permissions: { deny: ['*'] } } });
    await run('claude-code', 'gemini-cli');
    expect(parseToml(await read('.gemini/policies/harness-bridge.toml'))).toMatchObject({ rule: [{ toolName: '*', decision: 'deny' }] });
    // In OpenCode it is the default for what no other rule covers.
    await put({ 'opencode.json': { permission: { '*': 'deny', bash: { 'git *': 'allow' } } } });
    await run('opencode', 'gemini-cli');
    const { rule } = parseToml(await read('.gemini/policies/harness-bridge.toml')) as { rule: any[] };
    const [git, all] = [rule.find((r) => r.commandPrefix === 'git'), rule.find((r) => r.toolName === '*')];
    expect([git.decision, all.decision, git.priority > all.priority]).toEqual(['allow', 'deny', true]);
  });

  it('delegation becomes the modes group of Roo Code', async () => {
    await put({ '.claude/agents/a.md': agentMd('tools: Read, Agent\n') });
    await run('claude-code', 'roo-code');
    expect(parseYaml(await read('.roomodes')).customModes[0].groups).toEqual(['read', 'modes']);
  });

  it('is_background goes from Cursor to Grok and back', async () => {
    await put({ '.cursor/agents/a.md': agentMd('is_background: true\n'), '.grok/agents/a.md': agentMd('is_background: true\n') });
    expect(messages(await run('cursor', 'grok'))).not.toContain('is_background');
    expect(await read('.grok/agents/a.md')).toContain('is_background: true');
    await run('grok', 'cursor');
    expect(await read('.cursor/agents/a.md')).toContain('is_background: true');
  });
});

describe('hooks', () => {
  const kiroHook = (hook: object): Record<string, object> => ({
    '.kiro/hooks/h.json': { version: 'v1', hooks: [{ name: 'n', trigger: 'PreToolUse', action: { type: 'command', command: 'echo ON' }, ...hook }] },
  });

  it('that are switched off do not run in a harness without that switch', async () => {
    const claudeHooks = async (from: HarnessId): Promise<void> => {
      const found = await run(from, 'claude-code');
      const settings = (await written()).includes('.claude/settings.json') ? await read('.claude/settings.json') : '';
      expect(settings).not.toContain('OFF');
      expect(messages(found)).toMatch(/warn dropped .*(switched off|does not run)/);
    };
    const gemini = (hooksConfig: object): Record<string, object> => ({
      '.gemini/settings.json': { hooksConfig, hooks: { BeforeTool: [{ hooks: [{ type: 'command', name: 'n', command: 'echo OFF' }] }] } },
    });
    await put({ '.github/hooks/a.json': { version: 1, disableAllHooks: true, hooks: { sessionStart: [{ type: 'command', command: 'echo OFF' }] } } });
    await claudeHooks('copilot');
    await put(kiroHook({ enabled: false, action: { type: 'command', command: 'echo OFF' } }));
    await claudeHooks('kiro');
    await put(gemini({ enabled: false }));
    await claudeHooks('gemini-cli');
    await put(gemini({ disabled: ['n'] }));
    await claudeHooks('gemini-cli');
    await run('gemini-cli', 'gemini-cli');
    expect(await read('.gemini/settings.json')).toContain('echo OFF');
  });

  it('for one system only stay that way in Copilot', async () => {
    const hooks = { sessionStart: [{ type: 'command', powershell: './x.ps1' }, { type: 'command', bash: './x.sh' }, { type: 'command', exec: 'node', args: ['a b.js', 'c'] }, { type: 'command', command: 'both', bash: 'both' }] };
    await put({ '.github/hooks/a.json': { version: 1, hooks } });
    await run('copilot', 'copilot');
    const { sessionStart } = (await json('.github/hooks/a.json')).hooks;
    expect(sessionStart).toHaveLength(4);
    expect(sessionStart).toEqual(expect.arrayContaining(hooks.sessionStart));

    const found = await run('copilot', 'claude-code');
    const commands = (await json('.claude/settings.json')).hooks.SessionStart.map((group: any) => group.hooks[0].command);
    expect(commands.sort()).toEqual(['./x.ps1', './x.sh', 'both', 'node "a b.js" c']);
    expect(messages(found)).toMatch(/only for PowerShell/);
    expect(messages(found)).not.toMatch(/Field '(exec|args|commandKey)'/);
  });

  it('keep a matcher that is about something else than tools', async () => {
    const hooks = {
      subagentStart: [{ type: 'command', command: 'x', matcher: 'shell' }],
      beforeShellExecution: [{ type: 'command', command: 'x', matcher: 'bash' }],
      preToolUse: [{ type: 'command', command: 'x', matcher: 'Shell' }],
    };
    await put({ '.cursor/hooks.json': { version: 1, hooks } });
    await run('cursor', 'cursor');
    expect((await json('.cursor/hooks.json')).hooks).toEqual(hooks);
    await run('cursor', 'claude-code');
    const { SubagentStart, PreToolUse } = (await json('.claude/settings.json')).hooks;
    expect([SubagentStart[0].matcher, PreToolUse[0].matcher]).toEqual(['shell', 'Bash']);
  });

  it('for a group of Kiro tools run for all of them', async () => {
    await put(kiroHook({ matcher: 'write' }));
    await run('kiro', 'claude-code');
    expect((await json('.claude/settings.json')).hooks.PreToolUse[0].matcher).toBe('Write|Edit');
    await run('kiro', 'kiro');
    expect((await json('.kiro/hooks/harness-bridge.json')).hooks[0].matcher).toBe('write');
  });

  it('and agents of Kiro find the server in mcp_<server>_<tool>', async () => {
    await put({
      ...kiroHook({ matcher: 'mcp_fs_read_file' }),
      '.kiro/settings/mcp.json': { mcpServers: { fs: { command: 'x' } } },
      '.kiro/agents/a.md': agentMd('tools: [mcp_fs_read_file]\n'),
    });
    await run('kiro', 'claude-code');
    expect((await json('.claude/settings.json')).hooks.PreToolUse[0].matcher).toBe('mcp__fs__read_file');
    expect(await read('.claude/agents/a.md')).toContain('tools: mcp__fs__read_file');
  });

  it('with a handler Cursor does not have are reported as that', async () => {
    await put({ '.codex/hooks.json': { hooks: { Stop: [{ hooks: [{ type: 'mcp_tool', server: 's', tool: 't' }] }] } } });
    for (const to of ['cursor', 'grok', 'claude-code'] as const) {
      expect(messages(await run('codex', to))).toMatch(/warn dropped .*mcp_tool/);
    }
  });
});

describe('content that was lost', () => {
  it('the prompt file of a Kiro agent', async () => {
    await put({
      '.kiro/agents/a.json': { name: 'a', description: 'd', prompt: 'file://./prompts/x.md' },
      '.kiro/agents/b.json': { name: 'b', description: 'd', prompt: 'file://../../../outside.md' },
      '.kiro/agents/c.json': { name: 'c', description: 'd', prompt: 'file://../../.env' },
      '.kiro/agents/prompts/x.md': 'You are the expert.\n',
      '.env': 'KEY=OUTSIDE',
    });
    await fs.writeFile(path.join(root, 'outside.md'), 'OUTSIDE');
    const found = await run('kiro', 'claude-code');
    expect(await read('.claude/agents/a.md')).toContain('You are the expert.');
    expect(await written()).toEqual(['.claude/agents/a.md', '.claude/agents/b.md', '.claude/agents/c.md']);
    expect((await read('.claude/agents/b.md')) + (await read('.claude/agents/c.md'))).not.toContain('OUTSIDE');
    expect(messages(found)).toMatch(/warn lossy .*outside\.md/);
  });

  it('a Gemini CLI skill directly in the skills folder', async () => {
    await put({ '.gemini/skills/SKILL.md': '---\nname: rooty\ndescription: d\n---\nBody.\n' });
    await run('gemini-cli', 'claude-code');
    expect(await read('.claude/skills/rooty/SKILL.md')).toContain('Body.');
  });

  it('agents in the old mode folders of OpenCode', async () => {
    await put({ '.opencode/modes/m.md': '---\ndescription: d\n---\nPLURAL\n', '.opencode/mode/n.md': 'SINGULAR\n' });
    await run('opencode', 'opencode');
    expect(await read('.opencode/agents/m.md')).toMatch(/mode: primary[\s\S]*PLURAL/);
    expect(await read('.opencode/agents/n.md')).toMatch(/mode: primary[\s\S]*SINGULAR/);
  });

  it('the global CLAUDE.md that OpenCode falls back to', async () => {
    await put({ '.claude/CLAUDE.md': 'GLOBAL\n' });
    await run('opencode', 'codex', { scope: 'user' });
    expect(await read('.codex/AGENTS.md')).toContain('GLOBAL');
    await put({ '.config/opencode/AGENTS.md': 'OWN\n' });
    await run('opencode', 'codex', { scope: 'user' });
    expect(await read('.codex/AGENTS.md')).not.toContain('GLOBAL');
  });

  it('a Zed server that comes from an extension', async () => {
    const context_servers = { ext: { settings: { k: 'v' }, enabled: true }, ok: { command: 'x' } };
    await put({ '.zed/settings.json': { context_servers } });
    expect(messages(await run('zed', 'zed'))).not.toContain('parse-error');
    expect((await json('.zed/settings.json')).context_servers).toEqual(context_servers);
    expect(messages(await run('zed', 'claude-code', { kinds: ['mcp'] }))).toMatch(/'ext'.*extension/);
    await put({ '.zed/settings.json': { context_servers: { ext: { settings: { api_key: 'sk-SECRETSECRET' } } } } });
    await run('zed', 'zed', { secrets: 'strip' });
    expect(await Promise.all((await written()).map(read)).then(String)).not.toContain('SECRETSECRET');
  });

  it('globs of a Devin rule with another trigger', async () => {
    await put({ '.devin/rules/a.md': '---\ntrigger: always_on\nglobs: "src/**"\n---\nx\n' });
    await run('windsurf', 'windsurf');
    expect(await read('.devin/rules/a.md')).toContain('src/**');
  });

  it('a Gemini CLI command inside a code block is reported, not just shown', async () => {
    await put({ '.gemini/commands/c.toml': 'prompt = "Look:\\n```diff\\n!{git diff}\\n```\\n!{git log}\\n"' });
    const found = messages(await run('gemini-cli', 'claude-code'));
    expect(found).toMatch(/warn lossy .*git diff.*code block/);
    expect(found).not.toMatch(/git log.*code block/);
  });

  it('says when a shell block, a second instruction file or a folder is lost', async () => {
    await put({ '.claude/commands/c.md': 'A\n```!\ngit a\ngit b\n```\n', 'packages/api/CLAUDE.md': 'NESTED\n', '.codex/AGENTS.md': 'base\n', '.codex/AGENTS.override.md': 'over\n' });
    expect(messages(await run('claude-code', 'opencode', { kinds: ['commands'] }))).toMatch(/warn lossy .*more than one line/);
    expect(messages(await run('claude-code', 'zed', { kinds: ['instructions'] }))).toMatch(/warn lossy .*'packages\/api'/);
    expect(messages(await run('codex', 'claude-code', { scope: 'user' }))).toMatch(/'\.codex\/AGENTS\.md' is ignored because/);
  });
});

describe('files that the target does not read', () => {
  it.each([
    ['windsurf', '.config/devin/config.json'],
    ['opencode', '.config/opencode/opencode.json'],
    ['zed', '.config/zed/settings.json'],
  ] as const)('permissions of the user for %s', async (to, file) => {
    await put({ '.claude/settings.json': { permissions: { deny: ['Bash(rm *)'] } } });
    await run('claude-code', to, { scope: 'user' });
    expect(await written()).toEqual([file]);
    await run('claude-code', to, { scope: 'user', via: ['codex'] });
    expect(await written()).toEqual([file]);
  });

  it('prompt files of the user for Copilot', async () => {
    await put({ '.claude/commands/c.md': 'x\n' });
    const found = await run('claude-code', 'copilot', { scope: 'user', options: { copilot: { legacyPrompts: true } } });
    expect(await written()).toEqual(['.copilot/skills/c/SKILL.md']);
    expect(messages(found)).toMatch(/no documented folder/);
  });

  it('a rule for a path with .. does not land in the folder before it', async () => {
    await put({ '.claude/rules/r.md': '---\npaths: ["src/../packages/app/**"]\n---\nRULE\n' });
    await run('claude-code', 'codex');
    expect(await written()).toEqual(['AGENTS.md']);
    expect(await read('AGENTS.md')).toContain('src/../packages/app/**');
  });

  it('the legacy folder of Windsurf', async () => {
    await put({ '.windsurf/global_rules.md': 'x\n' });
    await run('windsurf', 'windsurf');
    expect(await written()).toEqual(['.devin/global_rules.md']);
  });

  it('the names of OpenCode V2 settings in V1, and the other way round', async () => {
    const references = { a: { path: 'x' } };
    await put({ 'opencode.json': { references } });
    await run('opencode', 'opencode');
    expect(await json('opencode.json')).toEqual({ reference: references });
  });

  it('variables in the OAuth settings of Cursor', async () => {
    await put({ '.mcp.json': { mcpServers: { a: { type: 'http', url: 'https://x.example', oauthClientId: '${CID}', tools: ['*'] } } } });
    const found = await run('copilot', 'cursor');
    expect((await json('.cursor/mcp.json')).mcpServers.a.auth).toEqual({ CLIENT_ID: '${env:CID}' });
    expect(messages(found)).not.toContain('oauth.clientId');
  });

  it('a command becomes a Devin skill that only the user starts', async () => {
    await put({ '.claude/commands/c.md': 'x\n' });
    await run('claude-code', 'windsurf');
    expect(await read('.devin/skills/c/SKILL.md')).toMatch(/triggers:\n\s*- user\n/);
  });
});

describe('reports', () => {
  it('do not list the notes harness-bridge made for itself as lost fields', async () => {
    const skill = '---\nname: Other\ndescription: d\n---\nx\n';
    await put({
      '.claude/skills/MySkill/SKILL.md': skill,
      '.claude/agents/a.md': '---\nname: Code Reviewer\ndescription: d\n---\nx\n',
      'CLAUDE.md': 'x\n',
      '.codex/agents/code-review.toml': 'name = "reviewer"\ndescription = "d"\ndeveloper_instructions = "x"\n',
      'opencode.json': { instructions: ['C.md'] },
      'C.md': 'x\n',
      '.gemini/commands/a/b.toml': 'prompt = "x"\n',
      '.grok/hooks/z.json': { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x' }] }] } },
    });
    const hints = /Field '(file|fileName|originalName|dirName|frontmatterName|instructionsEntry)'/;
    for (const [from, to] of [['claude-code', 'agents-md'], ['claude-code', 'cursor'], ['claude-code', 'roo-code'], ['codex', 'claude-code'], ['opencode', 'codex'], ['gemini-cli', 'codex'], ['grok', 'codex']] as const) {
      expect(messages(await run(from, to)), `${from} -> ${to}`).not.toMatch(hints);
    }
    // The user still learns that a name changed.
    expect(messages(await run('claude-code', 'cursor'))).toMatch(/'Code Reviewer'.*'code-reviewer'/);
    expect(messages(await run('claude-code', 'cursor'))).toMatch(/'Other'.*'my-skill'/);
  });

  it('do not warn about things that are fine or were not asked for', async () => {
    await put({ '.claude/settings.json': '{ // c\n}', '.aider.conf.yml': 'read:\n', '.kiro/steering/a.md': `---\ninclusion: auto\nname: a\ndescription: d\n---\n${'x'.repeat(50_000)}\n`, '.cursor/agents/a.md': agentMd('readonly: true\n'), '.cursor/mcp.json': { mcpServers: { a: { command: 'x', args: ['${workspaceFolder}/a'] } } } });
    expect(messages(await run('claude-code', 'codex', { kinds: ['instructions'] }))).not.toContain('settings.json');
    expect(messages(await run('aider', 'claude-code'))).not.toContain('parse-error');
    expect(messages(await run('kiro', 'kiro'))).not.toContain('Always-included');
    expect(messages(await run('cursor', 'cursor'))).not.toContain('readonly');
    expect((await run('cursor', 'grok')).filter((d) => d.message.includes('workspaceFolder'))).toHaveLength(1);
  });

  it('help does not print an internal message', () => {
    const { stderr, status } = runCli([]);
    expect(status).toBe(2);
    expect(stderr).toContain('Usage:');
    expect(stderr).not.toContain('outputHelp');
  });
});

describe.skipIf(process.platform === 'win32')('scripts', () => {
  const fake = async (name: string, script: string): Promise<void> => {
    await fs.mkdir(path.join(root, 'bin'), { recursive: true });
    await fs.writeFile(path.join(root, 'bin', name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  };

  it('build-binaries.sh works with a relative output folder', async () => {
    await fake('bun', 'for a in "$@"; do case "$a" in --outfile=*) echo binary > "${a#--outfile=}";; esac; done');
    await fake('zip', 'echo "$4" > "$3"');
    // A copy, because the script works in the folder above its own.
    await put({ 'package.json': { version: '1.0.0' }, 'scripts/build-binaries.sh': await fs.readFile(path.join(PROJECT_ROOT, 'scripts', 'build-binaries.sh'), 'utf8') });
    const env = { ...process.env, PATH: `${path.join(root, 'bin')}:${process.env.PATH}`, OUT_DIR: 'dist/bin', TARGETS: 'windows-x64', TMPDIR: root };
    const { status, stderr } = spawnSync('sh', [path.join(src, 'scripts', 'build-binaries.sh')], { cwd: root, encoding: 'utf8', env });
    expect(stderr.replace(/.*xz not found.*\n/, '')).toBe('');
    expect(status).toBe(0);
    expect(await fs.readdir(path.join(src, 'dist', 'bin'))).toEqual(expect.arrayContaining(['SHA256SUMS', 'harness-bridge-windows-x64.zip']));
  });
});
