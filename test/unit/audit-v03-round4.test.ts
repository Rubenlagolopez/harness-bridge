/**
 * Defects of the fourth review of the v0.3 branch.  The random tests
 * (`secret-fuzz`, `permission-fuzz`) cover the classes; these are the cases
 * that were reported, and what the random tests cannot see.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseToml } from 'smol-toml';
import { check, convert, explain, HARNESS_IDS, parseJsonc, validateContent, type ConvertOptions, type ConvertTargetResult, type Diagnostic, type HarnessId } from '../../src/index.js';
import { diffComparison } from '../../src/util/diff.js';
import { maskPair, redactText } from '../../src/util/mask.js';
import { withEol } from '../../src/util/merge.js';
import { leftoverSecrets } from '../../src/util/secret-values.js';
import { listFilesRel, makeTempDir, removeDir, runCli } from '../helpers.js';

let root: string;
let src: string;
let out: string;
beforeEach(async () => {
  root = await makeTempDir('hb-audit-v03-r4-');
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
const json = async (name: string, dir = out): Promise<any> => parseJsonc((await read(name, dir)).replace(/^\uFEFF/, '')).value;

interface Result extends ConvertTargetResult {
  all: Diagnostic[];
  messages: string;
  conflicts: string;
}
async function run(from: HarnessId, to: HarnessId, opts: Partial<ConvertOptions> = {}): Promise<Result> {
  const { source, targets } = await convert({ from, to, src, out, ...opts });
  const target = targets[0]!;
  const all = [...source.diagnostics, ...target.diagnostics];
  return { ...target, all, messages: all.map((d) => d.message).join('\n'), conflicts: (target.write?.conflicts ?? []).map((c) => `${c.path}: ${c.message}`).join('\n') };
}
const inSync = async (from: HarnessId, to: HarnessId, opts: object = {}): Promise<boolean> => (await check({ from, to, src, out, ...opts })).inSync;

const settings = (permissions: object, hooks: object = {}): Record<string, object> => ({ '.claude/settings.json': { permissions, hooks } });

describe('secrets', () => {
  it('in the hooks and settings of the source are not replaced in place', async () => {
    const own = { env: { MY_TOKEN: 'onlycopy1' }, hooks: { Stop: [{ hooks: [{ type: 'http', url: 'https://x.example', headers: { Authorization: 'Bearer onlycopy2' } }] }] } };
    await put(src, { '.claude/settings.json': own });
    const refused = await run('claude-code', 'claude-code', { out: src, secrets: 'env' });
    expect(refused.conflicts).toMatch(/settings\.json: it may hold the only copy.*headers\.Authorization.*--force/);
    expect(await json('.claude/settings.json', src)).toEqual(own);
    expect((await run('claude-code', 'claude-code', { out: src, secrets: 'env', force: true })).conflicts).toBe('');
    expect(await read('.claude/settings.json', src)).not.toContain('onlycopy2');
  });

  it('are found in a file with a BOM', async () => {
    await put(src, { '.mcp.json': `\uFEFF${JSON.stringify({ mcpServers: { a: { command: 'x', env: { API_KEY: 'onlycopy1' } } } })}` });
    expect((await run('claude-code', 'copilot', { out: src, secrets: 'env' })).conflicts).toMatch(/API_KEY/);
    expect(await read('.mcp.json', src)).toContain('onlycopy1');
  });

  it('of a server are kept when another file of the source has them', async () => {
    const mcpServers = { a: { command: 'x', env: { API_KEY: 'twocopies1' } } };
    await put(src, { '.mcp.json': { mcpServers }, '.cursor/mcp.json': { mcpServers } });
    expect((await run('claude-code', 'cursor', { out: src, secrets: 'env' })).conflicts).toBe('');
    expect(await read('.cursor/mcp.json', src)).not.toContain('twocopies1');
  });

  it('are an update only in the same server', async () => {
    await put(src, { '.mcp.json': { mcpServers: { a: { command: 'new', env: { API_KEY: 'k1-new' } }, b: { type: 'http', url: 'https://b.example/?token=t1-new' } } } });
    await put(out, { '.cursor/mcp.json': { mcpServers: { a: { command: 'old', env: { API_KEY: 'k1-old' } }, b: { url: 'https://b.example/?token=t1-old' } } } });
    expect((await run('claude-code', 'cursor')).conflicts).toMatch(/they would be gone: mcpServers\.a\.env\.API_KEY;/);
  });

  it.each(['env', 'strip'] as const)('are not the variable names of Codex (--secrets %s)', async (secrets) => {
    const server = { url: 'https://x.example/mcp', bearer_token_env_var: 'T', env_http_headers: { Authorization: 'MY_AUTH', 'X-Api-Key': 'MY_KEY' } };
    await put(src, { '.codex/config.toml': `[mcp_servers.a]\nurl = "${server.url}"\nbearer_token_env_var = "T"\nenv_http_headers = { Authorization = "MY_AUTH", X-Api-Key = "MY_KEY" }\n` });
    expect((await run('codex', 'codex', { secrets })).messages).not.toMatch(/left out/);
    expect(parseToml(await read('.codex/config.toml'))).toEqual({ mcp_servers: { a: server } });
  });

  it.each([
    ['args', { args: ['--key', '${API_KEY}'] }],
    ['url', { type: 'http', url: 'https://x.example/${API_KEY}' }],
    ['command', { command: '${API_KEY}' }],
  ])('get no variable name that is used in %s', async (_, other) => {
    await put(src, { '.mcp.json': { mcpServers: { a: { command: 'x', env: { API_KEY: 'literal1' } }, b: { command: 'y', ...other } } } });
    const { variables } = await run('claude-code', 'cursor', { secrets: 'env' });
    expect(variables!.map(({ name }) => name)).toEqual(['MCP_A_API_KEY']);
  });

  it('that a merge leaves in a server are reported wherever they are', () => {
    const merged = { mcpServers: { a: { command: 'x', oauth: { client_secret: 's3cret' } }, mine: { oauth: { client_secret: 's3cret' } } } };
    expect(leftoverSecrets(merged, { mcpServers: { a: { command: 'x' } } })).toEqual(['mcpServers.a.oauth.client_secret']);
  });

  it.each([
    ['.env', '#DB_PW=abc123def\n# export API_KEY=abc123def\n'],
    ['.env', 'URL=mongodb+srv://u:abc123def@h.example/x\n'],
    ['a.json', '{"command": "psql postgresql+psycopg://u:abc123def@h/x"}'],
    ['a.json', '{"command": "psql postgres:\\/\\/u:abc123def@h/x"}'],
    ['a.json', '{"x": "https://u:abc123def@h.example", '],
    ['a.yml', 'x: "Authorization: Bearer\n  abc123def"\n'],
    ['a.md', 'Run `curl -H "Authorization: Bearer abc123def"`.\n'],
    ['a.sh', 'run --password abc123def\n'],
  ])('are not shown in a diff of %s: %j', (name, text) => {
    const format = name.endsWith('.json') ? 'json' : name.endsWith('.yml') ? 'yaml' : undefined;
    expect(JSON.stringify(maskPair(name, format, text, `${text} `) ?? '')).not.toContain('abc123def');
  });

  it('do not keep a file with a BOM out of the diff', () => {
    const masked = maskPair('a.json', 'json', '\uFEFF{"mcpServers": {}}', '\uFEFF{"mcpServers": {"a": {"env": {"K": "abc123def"}}}}');
    expect(masked?.after).toBe('\uFEFF{"mcpServers": {"a": {"env": {"K": "***"}}}}');
  });

  it('are looked for in linear time', () => {
    const start = performance.now();
    for (const part of ['a', 'token', 'token=', 'a://', '?token', '-', 'a://a:']) redactText(part.repeat(300_000));
    expect(performance.now() - start).toBeLessThan(5_000);
  });

  it('are not repeated from a command pattern by validation', () => {
    const issues = validateContent('opencode', 'opencode.json', JSON.stringify({ permission: { bash: { 'curl -H token:hunter *': 'never', 'x --password hunter': 'never', 'git *': 'never' } } }));
    const text = JSON.stringify(issues);
    expect(text).not.toContain('hunter');
    expect(text).toContain('git *');
  });

  it('in commands and text are reported, and ordinary words are not', async () => {
    await put(src, {
      'CLAUDE.md': 'Use `--secrets env`, `token: string` and `"maxTokens": 5000`; the password is in the vault. See https://user@h.example.\n',
      '.claude/commands/c.md': 'Call `curl -H "Authorization: Bearer abc123def"`.\n',
    });
    const { all } = await run('claude-code', 'cursor', { secrets: 'env' });
    expect(all.filter((d) => /may hold a secret/.test(d.message)).map((d) => d.item)).toEqual(['c']);
  });
});

describe('permissions', () => {
  const opencode = (permission: object): Record<string, object> => ({ 'opencode.json': { permission } });
  const v2 = (...rules: [action: string, resource: string, effect: string][]): Record<string, object> => ({ 'opencode.json': { permissions: rules.map(([action, resource, effect]) => ({ action, resource, effect })) } });
  const zed = (terminal: object): Record<string, object> => ({ '.zed/settings.json': { agent: { tool_permissions: { tools: { terminal } } } } });
  const claude = async (): Promise<{ allow: string[]; ask: string[]; deny: string[] }> => (await json('.claude/settings.json')).permissions;

  it.each<[string, string[]]>([
    ['^npm run .*$', []],
    ['^npm run ', []],
    ['^git push( .*)?$', []],
    ['(?s)^git push( .*)?$', ['Bash(git push *)']],
    ['(?s)^git push(\\s.*)?$', ['Bash(git push *)']],
    ['^python\\b', ['Bash(python *)']],
    ['^git status$', ['Bash(git status)']],
    ['^cargo\\s+(build|test)', ['Bash(cargo build*)', 'Bash(cargo test*)']],
    ['^ls', ['Bash(ls*)']],
    ['^git .*', []],
  ])('an allow pattern of Zed only becomes a glob that allows nothing more: %s', async (pattern, expected) => {
    await put(src, zed({ always_allow: [{ pattern }] }));
    const { messages } = await run('zed', 'claude-code');
    expect(expected.length === 0 ? ((await listFilesRel(out)).length === 0 ? [] : (await claude()).allow) : (await claude()).allow).toEqual(expected);
    if (expected.length === 0) expect(messages).toMatch(/left out: as a glob it would also allow a second command after a line break/);
  });

  it('Zed patterns that match everything are no defaults', async () => {
    await put(src, zed({ always_allow: [{ pattern: '^git status$' }], always_deny: [{ pattern: '.*' }] }));
    await run('zed', 'opencode');
    expect((await json('opencode.json')).permission).toEqual({ bash: 'deny' });
  });

  it('a rule that a later one overrules stays without effect', async () => {
    await put(src, opencode({ bash: { 'git push *': 'deny', 'rm *': 'deny', 'git *': 'allow' } }));
    await run('opencode', 'claude-code');
    expect(await claude()).toEqual({ allow: ['Bash(git *)'], ask: [], deny: ['Bash(rm *)'] });
  });

  it('a rule for every tool with another pattern overrules nothing', async () => {
    await put(src, v2(['webfetch', 'https://a.example/*', 'allow'], ['*', 'https://evil.example/*', 'deny']));
    expect((await run('opencode', 'opencode', { options: { opencode: { configVersion: 2 } } })).messages).not.toContain('always wins');
    expect((await json('opencode.json')).permissions).toHaveLength(2);
  });

  it.each<[string, [string, string, string][], object, RegExp | undefined]>([
    ['a wildcard before it does not count', [['*', '*', 'deny'], ['webfetch', '*', 'allow'], ['webfetch', 'https://a.example/*', 'ask']], { '*': 'deny', webfetch: 'ask' }, undefined],
    ['the strictest rule counts', [['webfetch', '*', 'allow'], ['webfetch', 'https://a.example/*', 'deny']], { webfetch: 'deny' }, undefined],
    ['a lost allow is no lost protection', [['webfetch', '*', 'deny'], ['webfetch', 'https://a.example/*', 'allow']], { webfetch: 'deny' }, /'webfetch\(https:\/\/a\.example\/\*\)' dropped$/m],
    ['a stricter rule behind it still wins', [['read', '*', 'deny'], ['*', '*evil*', 'allow'], ['read', '*.env', 'ask']], { read: { '*': 'deny', '*.env': 'ask' } }, /'\*\(\*evil\*\)' \(allow\) left out/],
  ])('OpenCode V2 rules in V1: %s', async (_, rules, expected, message) => {
    await put(src, v2(...rules));
    const { messages, all } = await run('opencode', 'opencode', { options: { opencode: { configVersion: 1 } } });
    expect((await json('opencode.json')).permission).toEqual(expected);
    if (message) expect(messages).toMatch(message);
    if (/lost allow/.test(_)) expect(all.filter((d) => /weakens protection/.test(d.message))).toEqual([]);
  });

  it('OpenCode V2 rules of an agent in V1 are not weaker either', async () => {
    const permissions = [{ action: 'webfetch', resource: '*', effect: 'allow' }, { action: 'webfetch', resource: 'https://evil.example/*', effect: 'deny' }];
    await put(src, { 'opencode.json': { agents: { a: { description: 'd', permissions } } } });
    await run('opencode', 'opencode', { options: { opencode: { configVersion: 1 } } });
    const files = await listFilesRel(out);
    const text = (await Promise.all(files.map((file) => read(file)))).join('\n');
    expect(text).toMatch(/webfetch"?: "?deny/);
  });

  it.each<[HarnessId, string, string, string]>([
    ['cursor', 'Bash(git*)', '.cursor/permissions.json', '"git"'],
    ['codex', 'Bash(git commit -m "a  b" *)', '.codex/rules/harness-bridge.rules', '["git", "commit", "-m", "a  b"]'],
  ])('%s can hold %s', async (to, rule, file, expected) => {
    await put(src, settings({ allow: [rule] }));
    await run('claude-code', to);
    expect(await read(file)).toContain(expected);
  });

  it('a pattern for some MCP servers does not become one for all', async () => {
    const mcpServers = { github: { command: 'x' }, gitlab: { command: 'x' }, db: { command: 'x' } };
    await put(src, { '.mcp.json': { mcpServers }, ...settings({ allow: ['mcp__git*'] }) });
    await run('claude-code', 'gemini-cli');
    const policies = await read('.gemini/policies/harness-bridge.toml');
    expect(policies.match(/toolName = .*/g)).toEqual(['toolName = "mcp_github_*"', 'toolName = "mcp_gitlab_*"']);
  });

  it('a Devin address without a path covers every path', async () => {
    await put(src, { '.devin/config.json': { permissions: { deny: ['Fetch(https://a.example)'] } } });
    await run('windsurf', 'opencode', { options: { opencode: { configVersion: 2 } } });
    expect((await json('opencode.json')).permissions.map(({ resource }: { resource: string }) => resource)).toEqual(['https://a.example', 'https://a.example/*']);
  });

  it('a deny that gets broader is not reported as weaker, and keeps the allow beside it', async () => {
    await put(src, settings({ allow: ['Bash(git *)'], deny: ['Bash(git push  *)'] }));
    const { messages } = await run('claude-code', 'windsurf');
    expect((await json('.devin/config.json')).permissions).toEqual({ allow: ['Exec(git)'], ask: [], deny: ['Exec(git push)'] });
    expect(messages).not.toMatch(/weakens protection/);
  });

  it('Grok `Any` keeps its name', async () => {
    await put(src, { '.grok/config.toml': '[permission]\ndeny = ["Any(rm *)"]\nask = ["Any"]\n' });
    await run('grok', 'grok');
    expect(parseToml(await read('.grok/config.toml'))).toEqual({ permission: { ask: ['Any'], deny: ['Any(rm *)'] } });
  });

  it('a string that is not closed does not hide the Codex rules after it', async () => {
    await put(src, { '.codex/rules/a.rules': 'x = "open\nprefix_rule(pattern = ["rm"], decision = "forbidden")\n' });
    expect((await run('codex', 'claude-code')).messages).toContain('Unclosed string');
    expect((await claude()).deny).toEqual(['Bash(rm *)']);
  });

  it('merging removes only OpenCode rules that a later one really covers', async () => {
    await put(src, opencode({ read: { '?.env': 'allow' } }));
    await put(out, opencode({ read: { '*.env': 'deny', '?.env': 'ask' } }));
    await run('opencode', 'opencode');
    expect((await json('opencode.json')).permission.read['*.env']).toBe('deny');
  });

  it('merging gives a rule of the user that never applied a place where the new one applies', async () => {
    await put(src, opencode({ edit: { 'src/*': 'deny' } }));
    await put(out, opencode({ edit: { 'src/*': 'ask', '*': 'allow' } }));
    await run('opencode', 'opencode');
    expect(Object.entries((await json('opencode.json')).permission.edit)).toEqual([['*', 'allow'], ['src/*', 'deny']]);
  });
});

describe('hooks', () => {
  const claudeHook = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo HOOK' }] };
  const written = async (): Promise<string> => (await Promise.all((await listFilesRel(out)).map((file) => read(file)))).join('\n');

  it.each<[string, HarnessId, Record<string, string | object>]>([
    ['Codex features', 'codex', { '.codex/config.toml': '[features]\nhooks = false\n', '.codex/hooks.json': { hooks: { PreToolUse: [claudeHook] } } }],
    ['the old name in Codex', 'codex', { '.codex/config.toml': '[features]\ncodex_hooks = false\n[[hooks.Stop]]\n[[hooks.Stop.hooks]]\ntype = "command"\ncommand = "echo HOOK"\n' }],
    ['the local settings of Claude Code', 'claude-code', { ...settings({}, { PreToolUse: [claudeHook] }), '.claude/settings.local.json': { disableAllHooks: true } }],
    ['the settings of a Copilot repository', 'copilot', { '.github/copilot/settings.json': { disableAllHooks: true }, '.github/hooks/a.json': { version: 1, hooks: { sessionStart: [{ type: 'command', command: 'echo HOOK' }] } } }],
  ])('that are switched off in %s do not run elsewhere', async (_, from, files) => {
    await put(src, files);
    const { messages } = await run(from, from === 'claude-code' ? 'cursor' : 'claude-code');
    expect(await written()).not.toContain('echo HOOK');
    expect(messages).toMatch(/Hook is switched off in \..*; left out/);
  });

  it('keep a matcher where both harnesses have the event', async () => {
    await put(src, settings({}, { PostToolUseFailure: [claudeHook], PostCompact: [{ ...claudeHook, matcher: 'manual' }] }));
    await run('claude-code', 'grok');
    expect((await json('.grok/hooks/hooks.json')).hooks.PostToolUseFailure[0].matcher).toBe('Bash');
    await run('claude-code', 'codex');
    expect((await json('.codex/hooks.json')).hooks.PostCompact[0].matcher).toBe('manual');
  });

  it('say that Copilot may ignore a matcher', async () => {
    await put(src, settings({}, { PreToolUse: [claudeHook, { ...claudeHook, matcher: '*' }] }));
    const { all } = await run('claude-code', 'copilot');
    expect(all.filter((d) => /does not document matchers/.test(d.message))).toHaveLength(1);
  });

  it('for PowerShell keep their command', async () => {
    await put(src, { 'x.ps1': 'echo 1\n', '.github/hooks/a.json': { version: 1, hooks: { sessionStart: [{ type: 'command', powershell: './x.ps1' }] } } });
    const { messages } = await run('copilot', 'claude-code', { copyHookScripts: true });
    expect((await json('.claude/settings.json')).hooks.SessionStart[0].hooks[0].command).toBe('./x.ps1');
    expect(messages).toMatch(/was not copied: its command is written for PowerShell/);
  });

  it('with the same name are looked at one by one', async () => {
    await put(src, settings({}, { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'prompt', prompt: 'x' }, { type: 'command', command: '${CLAUDE_PROJECT_DIR}/x.sh' }] }] }));
    expect((await run('claude-code', 'grok')).messages).toMatch(/Variable \$\{CLAUDE_PROJECT_DIR\}/);
  });
});

describe('renames', () => {
  const skill = (name: string, body: string): string => `---\nname: ${name}\ndescription: d\n---\n${body}\n`;

  it('a server that is switched off stays so under its new name', async () => {
    await put(src, { '.mcp.json': { mcpServers: { a: { command: 'x' } } }, '.claude/settings.json': { disabledMcpjsonServers: ['a'] } });
    await run('claude-code', 'claude-code', { rename: { mcp: { a: 'b' } } });
    expect(Object.keys((await json('.mcp.json')).mcpServers)).toEqual(['b']);
    expect((await json('.claude/settings.json')).disabledMcpjsonServers).toEqual(['b']);
  });

  it('reach rules with the normalized name when the servers are not converted', async () => {
    await put(src, settings({ deny: ['mcp__git_hub__drop'] }));
    await run('claude-code', 'claude-code', { rename: { mcp: { 'git.hub': 'gh' } }, kinds: ['permissions'] });
    expect((await json('.claude/settings.json')).permissions.deny).toEqual(['mcp__gh__drop']);
  });

  it('in place can be repeated, but not over something else', async () => {
    await put(src, { '.claude/skills/a/SKILL.md': skill('a', 'one'), '.mcp.json': { mcpServers: { a: { command: 'x' } } } });
    const opts = { out: src, force: true, rename: { skills: { a: 'b' }, mcp: { a: 'b' } } };
    await run('claude-code', 'claude-code', opts);
    expect((await run('claude-code', 'claude-code', opts)).conflicts).toBe('');
    expect((await check({ from: 'claude-code', to: 'claude-code', src, ...opts })).inSync).toBe(true);
    await put(src, { '.claude/skills/b/SKILL.md': skill('b', 'two') });
    await expect(run('claude-code', 'claude-code', opts)).rejects.toThrow(/collides/);
  });

  it('because of a collision leave the folder of a skill alone in its own harness', async () => {
    await put(src, { '.claude/skills/a.b/SKILL.md': skill('a.b', 'one'), '.claude/skills/a-b/SKILL.md': skill('a-b', 'two'), '.claude/skills/A-B-/SKILL.md': skill('A-B-', 'three') });
    await run('claude-code', 'claude-code');
    expect(await listFilesRel(out)).toEqual(await listFilesRel(src));
  });
});

describe('a renamed MCP server', () => {
  const stdio = { command: 'x' };
  const markdown = (fields: string): string => `---\nname: a\ndescription: d\n${fields}\n---\nBody\n`;
  /** Every place where a harness can name a server, with one server that is switched off where there is such a list. */
  const PROJECTS: Partial<Record<HarnessId, Record<string, string | object>>> = {
    'claude-code': {
      '.mcp.json': { mcpServers: { oldsrv: stdio } },
      '.claude/settings.json': {
        disabledMcpjsonServers: ['oldsrv'], enabledMcpjsonServers: ['oldsrv'], permissions: { allow: ['mcp__oldsrv__a'], deny: ['mcp__oldsrv'] },
        hooks: { PreToolUse: [{ matcher: 'mcp__oldsrv__.*|Bash', hooks: [{ type: 'mcp_tool', server: 'oldsrv', tool: 't' }] }] },
      },
      '.claude/agents/a.md': markdown('tools: Read, mcp__oldsrv__a\ndisallowedTools: mcp__oldsrv\nmcpServers:\n  - oldsrv'),
      '.claude/skills/a/SKILL.md': markdown('allowed-tools: mcp__oldsrv__a'),
    },
    opencode: {
      'opencode.json': { mcp: { oldsrv: { type: 'local', command: ['x'] } }, permission: { 'oldsrv_*': 'ask', oldsrv_a: 'deny' }, agent: { b: { description: 'd', permission: { oldsrv_a: 'deny' } } } },
      '.opencode/agents/a.md': markdown('permission:\n  oldsrv_a: deny'),
    },
    codex: {
      '.codex/config.toml': '[mcp_servers.oldsrv]\ncommand = "x"\n',
      '.codex/hooks.json': { hooks: { PreToolUse: [{ matcher: 'mcp__oldsrv__a', hooks: [{ type: 'mcp_tool', server: 'oldsrv', tool: 't' }] }] } },
    },
    'gemini-cli': {
      '.gemini/settings.json': { mcpServers: { oldsrv: stdio }, mcp: { excluded: ['oldsrv'], allowed: ['oldsrv'] }, hooks: { BeforeTool: [{ matcher: 'mcp_oldsrv_a', hooks: [{ type: 'command', command: 'y' }] }] } },
      '.gemini/policies/p.toml': '[[rule]]\ntoolName = "mcp_oldsrv_a"\ndecision = "deny"\npriority = 30\n\n[[rule]]\nmcpName = "oldsrv"\ntoolName = "*"\ndecision = "ask_user"\npriority = 20\n',
      '.gemini/agents/a.md': markdown('tools:\n  - mcp_oldsrv_a\n  - mcp_oldsrv_*'),
    },
    copilot: { '.mcp.json': { mcpServers: { oldsrv: { type: 'stdio', command: 'x', tools: ['*'] } } }, '.github/agents/a.agent.md': markdown("tools: ['oldsrv/a', 'oldsrv/*']") },
    cursor: { '.cursor/mcp.json': { mcpServers: { oldsrv: stdio } }, '.cursor/permissions.json': { mcpAllowlist: ['oldsrv:a', 'oldsrv:*'] } },
    grok: {
      '.grok/config.toml': '[mcp_servers.oldsrv]\ncommand = "x"\n\n[permission]\ndeny = ["MCPTool(oldsrv__*)"]\nask = ["MCPTool(oldsrv__a)"]\n',
      '.grok/hooks/h.json': { hooks: { PreToolUse: [{ matcher: 'oldsrv__a', hooks: [{ type: 'command', command: 'y' }] }] } },
    },
    windsurf: {
      '.devin/mcp_config.json': { mcpServers: { oldsrv: stdio } },
      '.devin/config.json': { permissions: { deny: ['mcp__oldsrv__*'], ask: ['mcp__oldsrv__a'] } },
      '.devin/hooks.v1.json': { PreToolUse: [{ matcher: 'mcp__oldsrv__a', hooks: [{ type: 'command', command: 'y' }] }] },
    },
    kiro: {
      '.kiro/settings/mcp.json': { mcpServers: { oldsrv: stdio } },
      '.kiro/agents/a.json': { name: 'a', description: 'd', prompt: 'p', tools: ['read', '@oldsrv', '@oldsrv/a'], excludedTools: ['@oldsrv/b'], allowedTools: ['@oldsrv/a'] },
      '.kiro/hooks/h.json': { version: 'v1', hooks: [{ name: 'n', trigger: 'PreToolUse', matcher: 'write|@oldsrv/a', action: { type: 'command', command: 'y' } }] },
    },
    'roo-code': { '.roo/mcp.json': { mcpServers: { oldsrv: stdio } } },
    zed: { '.zed/settings.json': { context_servers: { oldsrv: stdio }, agent: { tool_permissions: { tools: { 'mcp:oldsrv:a': { default: 'deny' } } }, profiles: { p: { name: 'P', tools: {}, context_servers: { oldsrv: { tools: { a: true } } } } } } } },
  };

  it.each(Object.entries(PROJECTS))('in %s has the new name everywhere', async (from, files) => {
    await put(src, files);
    for (const kinds of [undefined, ['permissions'], ['agents'], ['hooks']] as const) {
      await fs.rm(out, { recursive: true });
      await fs.mkdir(out);
      const { write } = await run(from as HarnessId, from as HarnessId, { rename: { mcp: { oldsrv: 'newsrv' } }, ...(kinds ? { kinds: [...kinds] } : {}) });
      expect(write!.errors).toEqual([]);
      const rest = await Promise.all((await listFilesRel(out)).map(async (file) => (await read(file)).split('\n').filter((line) => line.includes('oldsrv')).map((line) => `${file}: ${line.trim()}`)));
      expect(rest.flat(), String(kinds)).toEqual([]);
    }
  });
});

describe('what is left behind', () => {
  const server = { command: 'x', args: ['a'] };

  it.each<[HarnessId, string]>([['copilot', '.mcp.json'], ['cursor', '.cursor/mcp.json'], ['gemini-cli', '.gemini/settings.json'], ['grok', '.grok/config.toml']])('a server that is switched off later is reported in %s', async (to, file) => {
    await put(src, { '.mcp.json': { mcpServers: { a: server, b: server } } });
    await run('claude-code', to);
    expect(await inSync('claude-code', to)).toBe(true);
    await put(src, { '.claude/settings.json': { disabledMcpjsonServers: ['a', 'b'] } });
    const { messages } = await run('claude-code', to);
    expect(messages).toContain(`MCP server 'a' is switched off in the source, but ${file} still has it switched on`);
    expect(await inSync('claude-code', to)).toBe(false);
    await fs.rm(path.join(out, ...file.split('/')));
    expect(await inSync('claude-code', to)).toBe(true);
  });

  it('a hook that is switched off later is reported', async () => {
    await put(src, settings({}, { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo "HOOK"' }] }] }));
    await run('claude-code', 'cursor');
    await put(src, { '.claude/settings.local.json': { disableAllHooks: true } });
    expect((await run('claude-code', 'cursor')).messages).toMatch(/A hook for 'preToolUse' is switched off in the source, but \.cursor\/hooks\.json still has it/);
  });

  it('new files that the source reads too are named in place, but not elsewhere', async () => {
    await put(src, { '.github/copilot-instructions.md': 'Be nice.\n' });
    expect((await run('copilot', 'claude-code')).messages).not.toMatch(/also reads/);
    expect((await run('copilot', 'claude-code', { out: src })).messages).toMatch(/copilot also reads CLAUDE\.md, so it gets this content twice/);
  });

  it('a file that the source only reads without its own one is not named', async () => {
    await put(src, { 'AGENTS.md': 'Be nice.\n' });
    expect((await run('opencode', 'claude-code', { out: src })).messages).not.toMatch(/also reads/);
  });

  it('two skills never share one folder', async () => {
    const skill = (name: string, body: string): string => `---\nname: ${name}\ndescription: d\n---\n${body}\n`;
    await put(src, { '.gemini/skills/SKILL.md': skill('b', 'ROOT'), '.gemini/skills/b/SKILL.md': skill('c', 'NESTED') });
    await run('gemini-cli', 'gemini-cli');
    expect((await Promise.all((await listFilesRel(out)).map((file) => read(file)))).join()).toMatch(/NESTED[\s\S]*ROOT|ROOT[\s\S]*NESTED/);
  });

  it('imports of Copilot files move with them', async () => {
    await put(src, { '.github/copilot-instructions.md': 'See @docs/a.md and @../b.md\n' });
    for (const [to, file] of [['claude-code', 'CLAUDE.md'], ['gemini-cli', 'GEMINI.md']] as const) {
      await run('copilot', to);
      expect(await read(file)).toBe('See @.github/docs/a.md and @b.md\n');
    }
  });

  it('copied scripts of Cline hooks are no hooks', async () => {
    await put(src, { 'x.sh': 'echo 1\n', ...settings({}, { PreToolUse: [{ hooks: [{ type: 'command', command: 'sh x.sh' }] }] }) });
    await run('claude-code', 'cline', { copyHookScripts: true });
    expect(await listFilesRel(out)).toContain('.cline/hooks/scripts/x.sh');
    const { source } = await convert({ from: 'cline', to: 'claude-code', src: out, out: path.join(root, 'other') });
    expect(source.hooks.map((hook) => hook.event)).toEqual(['preToolUse']);
  });

  it('broken settings that may switch a server off are reported', async () => {
    await put(src, { '.mcp.json': { mcpServers: { a: server } }, '.claude/settings.json': '{"disabledMcpjsonServers": ["a"],,}' });
    expect((await run('claude-code', 'cursor', { kinds: ['mcp'] })).messages).toMatch(/settings\.json is not valid strict JSON/);
  });
});

describe('a dry run', () => {
  const cases: [string, Record<string, string | object>, Record<string, string | object>, string[]][] = [
    ['a new file', { 'CLAUDE.md': 'x\n' }, {}, []],
    ['a file that exists', { '.claude/skills/a/SKILL.md': '---\nname: a\ndescription: d\n---\nx\n' }, { '.cursor/skills/a/SKILL.md': 'mine\n' }, []],
    ['a file that exists, with --force', { '.claude/skills/a/SKILL.md': '---\nname: a\ndescription: d\n---\nx\n' }, { '.cursor/skills/a/SKILL.md': 'mine\n' }, ['--force']],
    ['a config that cannot be parsed', { '.mcp.json': { mcpServers: { a: { command: 'x' } } } }, { '.cursor/mcp.json': '{ "mcpServers": ' }, []],
    ['a config that merges', { '.mcp.json': { mcpServers: { a: { command: 'x' } } } }, { '.cursor/mcp.json': { mcpServers: {} } }, []],
    ['a folder in the way', { '.mcp.json': { mcpServers: { a: { command: 'x' } } } }, { '.cursor/mcp.json/x': 'x' }, ['--force']],
    ['the only copy of a secret', { '.mcp.json': { mcpServers: { a: { command: 'x', env: { API_KEY: '${API_KEY}' } } } } }, { '.cursor/mcp.json': { mcpServers: { a: { command: 'x', env: { API_KEY: 'onlycopy1' } } } } }, []],
  ];
  it.each(cases)('exits like the real run: %s', async (_, source, existing, flags) => {
    await put(src, source);
    await put(out, existing);
    const args = ['convert', '--from', 'claude-code', '--to', 'cursor', '--src', src, '--out', out, ...flags];
    const [dry, real] = [runCli([...args, '--dry-run']), runCli(args)];
    expect(dry.status).toBe(real.status);
    expect(dry.stdout.includes('CONFLICT')).toBe(real.status === 1);
  });
});

describe('small things', () => {
  it('scopes in the `oauth` object of Kiro are read', async () => {
    await put(src, { '.kiro/settings/mcp.json': { mcpServers: { a: { url: 'https://x.example', oauth: { clientId: 'c', oauthScopes: ['one'] } } } } });
    await run('kiro', 'gemini-cli');
    expect((await json('.gemini/settings.json')).mcpServers.a.oauth.scopes).toEqual(['one']);
  });

  it('free-form objects are no unknown keys, and old names are named as such', () => {
    const findings = (id: HarnessId, file: string, content: string) => validateContent(id, file, content).map(({ level, key }) => `${level} ${key}`);
    expect(findings('claude-code', '.claude/settings.json', JSON.stringify({ statusLine: { type: 'command', command: 'x' } }))).toEqual([]);
    expect(findings('copilot', '.github/agents/a.agent.md', '---\ndescription: d\nhandoffs:\n  - label: a\n    agent: b\n---\nx\n')).toEqual([]);
    expect(findings('aider', '.aider.conf.yml', 'load: x\nmessage-file: y\n')).toEqual([]);
    expect(findings('codex', '.codex/config.toml', 'approval_policy = "on-failure"\n')).toEqual(['info approval_policy']);
  });

  it('a file that is up to date keeps its mode', async () => {
    if (process.platform === 'win32') return;
    await put(src, { '.claude/skills/a/SKILL.md': '---\nname: a\ndescription: d\n---\nx\n', '.claude/skills/a/run.sh': 'echo 1\n' });
    await fs.chmod(path.join(src, '.claude/skills/a/run.sh'), 0o755);
    await run('claude-code', 'cursor');
    const script = path.join(out, '.cursor/skills/a/run.sh');
    await fs.chmod(script, 0o700);
    const before = await fs.stat(script);
    await run('claude-code', 'cursor', { force: true });
    const after = await fs.stat(script);
    expect([after.mode & 0o777, after.ino]).toEqual([0o700, before.ino]);
  });

  it('explain says that only a part of a kind arrives when items are lost', async () => {
    const { targets } = await explain({ from: 'claude-code', to: 'cline', kinds: ['hooks'] });
    expect(targets[0]!.kinds.map(({ kind, result }) => [kind, result])).toEqual([['hooks', 'partly']]);
  });

  it('new text gets the line endings of the file, in both directions', () => {
    expect([withEol('a\r\nb\n', '\n'), withEol('a\r\nb\n', '\r\n')]).toEqual(['a\nb\n', 'a\r\nb\r\n']);
  });

  it('an empty new file is no difference in masked text', () => {
    expect(diffComparison({ path: 'a.py', status: 'missing', after: new Uint8Array() })).toBe('New empty file b/a.py\n');
  });

  it('links in the user folders of Cline are reported with their kind', async () => {
    if (process.platform === 'win32') return;
    await put(src, { 'real.md': 'x\n' });
    for (const dir of ['Cline/Rules', 'Documents/Cline/Workflows']) {
      await fs.mkdir(path.join(src, dir), { recursive: true });
      await fs.symlink(path.join(src, 'real.md'), path.join(src, dir, 'l.md'));
    }
    const { all } = await run('cline', 'claude-code', { scope: 'user' });
    expect(all.filter((d) => /symbolic link/.test(d.message)).map((d) => `${d.kind} ${d.item}`).sort()).toEqual(['commands Documents/Cline/Workflows/l.md', 'rules Cline/Rules/l.md']);
  });

  it('scripts that stay where they are are not reported as not copied', async () => {
    await put(src, { 'x.sh': 'TOKEN=abc123defghi\n', ...settings({}, { Stop: [{ hooks: [{ type: 'command', command: 'sh x.sh' }] }] }) });
    expect((await run('claude-code', 'claude-code', { out: src, copyHookScripts: true })).messages).not.toMatch(/was not copied/);
    expect((await run('claude-code', 'claude-code', { copyHookScripts: true })).messages).toMatch(/was not copied/);
  });

  it('init with --from keeps the other harnesses, and says where to go on', async () => {
    await put(src, { '.claude/settings.json': {}, 'CLAUDE.md': 'x', '.cursor/rules/a.mdc': 'x' });
    const { stdout } = runCli(['init', src, '--from', 'cursor']);
    expect(stdout).toMatch(/from: cursor, to: .*claude-code/);
    expect(stdout).toContain(`--dry-run\` in ${src}`);
  });
});

describe('private instruction files', () => {
  const files = { 'CLAUDE.md': 'Shared.\n\n@notes.local.md\n', 'CLAUDE.local.md': 'PRIVATE-A\n', 'notes.local.md': 'PRIVATE-B\n', 'packages/web/CLAUDE.local.md': 'PRIVATE-C\n' };
  const written = async (): Promise<string> => (await Promise.all((await listFilesRel(out)).map((name) => read(name)))).join('\n');

  it.each(HARNESS_IDS.filter((id) => id !== 'claude-code'))('CLAUDE.local.md is not written for %s, and the report says so', async (to) => {
    await put(src, files);
    const { messages } = await run('claude-code', to, { expandImports: true });
    expect(await written()).not.toMatch(/PRIVATE/);
    expect(messages).toMatch(/'CLAUDE\.local\.md' is a private file/);
    expect(messages).toMatch(/'packages\/web\/CLAUDE\.local\.md' is a private file/);
  });

  it('nor through another harness, or from Devin and Grok', async () => {
    await put(src, { ...files, 'AGENTS.md': 'Shared.\n', 'AGENTS.local.md': 'PRIVATE-D\n' });
    for (const [from, opts] of [['claude-code', { via: ['opencode'] }], ['windsurf', {}], ['grok', {}]] as [HarnessId, Partial<ConvertOptions>][]) {
      const { messages } = await run(from, 'codex', { ...opts, force: true });
      expect(await written(), from).not.toMatch(/PRIVATE/);
      expect(messages, from).toMatch(/is a private file/);
    }
  });

  it('stay as they are for the same harness', async () => {
    await put(src, files);
    expect((await run('claude-code', 'claude-code')).messages).not.toMatch(/private file/);
    expect(await read('CLAUDE.local.md')).toBe('PRIVATE-A\n');
  });
});

describe('last review before the release', () => {
  const shown = (file: string, text: string): string => JSON.stringify(maskPair(file, undefined, '', text) ?? 'refused');

  it.each([
    ['.env with CRLF', '.env.local', 'PLAIN=abc123def\r\nA=1\r\n', 'abc123def'],
    ['a value over several lines', '.env', 'NOTE="first\nabc-second-line\nlast"\nB=2\n', 'abc-second-line'],
    ['a private key', 'deploy.sh', 'cat <<EOF\n-----BEGIN RSA PRIVATE KEY-----\nMIIEvQIBADANBgkq\n-----END RSA PRIVATE KEY-----\nEOF\n', 'MIIEvQIBADANBgkq'],
    ['a header without a digit', 'a.md', 'Use `Authorization: Bearer hook-secret-token`.\n', 'hook-secret-token'],
    ['an option without a digit', 'a.md', 'Run tool --api-key hook-secret-token now\n', 'hook-secret-token'],
    ['a short name in a script', 'a.sh', 'DB_PASS=abc123def\n', 'abc123def'],
    ['the same in a comment', 'a.sh', '# DB_PASS=abc123def\n', 'abc123def'],
  ])('hides %s', (_, file, text, secret) => {
    expect(shown(file, text)).not.toContain(secret);
    if (file !== '.env' && file !== '.env.local') expect(redactText(text)).not.toContain(secret);
  });

  it('shows what is no secret', () => {
    const text = 'Authorization: Bearer <token>\nUse Bearer authentication and --secrets strip, --token-file ./my-token-file.\nPWD=/home/me\n';
    expect(redactText(text)).toBe(text);
    expect(shown('.env', 'NOTE="a b"\nB=\n')).toContain('NOTE=***');
  });

  it.each([
    ['cursor', { '.cursor/permissions.json': { terminalAllowlist: ['git *', 'ls'] } }],
    ['gemini-cli', { '.gemini/policies/p.toml': '[[rule]]\ntoolName = "run_shell_command"\ncommandPrefix = "git *"\ndecision = "allow"\npriority = 10\n[[rule]]\ntoolName = "run_shell_command"\ncommandPrefix = "ls"\ndecision = "allow"\npriority = 10\n' }],
    ['windsurf', { '.devin/config.json': { permissions: { allow: ['Exec(git *)', 'Exec(ls)'] } } }],
  ] as [HarnessId, Record<string, string | object>][])('a star in a prefix of %s is no wildcard', async (from, files) => {
    await put(src, files);
    const { messages } = await run(from, 'claude-code');
    expect((await json('.claude/settings.json')).permissions.allow).toEqual(['Bash(ls *)']);
    expect(messages).toMatch(/'\*' is an ordinary character; .* write 'git' there/);
  });

  it('a star in the approved tools of Roo Code and Cline does not approve everything in Kiro', async () => {
    await put(src, { '.roo/mcp.json': { mcpServers: { a: { command: 'x', alwaysAllow: ['*', 'read'] } } } });
    const { messages } = await run('roo-code', 'kiro');
    expect((await json('.kiro/settings/mcp.json')).mcpServers.a.autoApprove).toEqual(['read']);
    expect(messages).toMatch(/autoApproveTools/);
  });

  it('a rule that never applied for the user does not start to when the source has the same one', async () => {
    const own = '{"permission":{"read":{"*.md":"allow"},"*":"ask"}}';
    await put(out, { 'opencode.json': own });
    await put(src, { 'opencode.json': '{"permission":{"*":"ask","read":{"*.md":"allow"}}}' });
    await run('opencode', 'opencode');
    expect(JSON.stringify(await json('opencode.json'))).toBe(own);
  });

  it('a question mark in an OpenCode path does not make a deny narrower', async () => {
    await put(src, { 'opencode.json': { permission: { read: { 'secrets?key': 'deny' } } } });
    await run('opencode', 'claude-code');
    expect((await json('.claude/settings.json')).permissions.deny).toEqual(expect.arrayContaining(['Read(secrets?key)', 'Read(secrets/key)']));
  });

  it('the only copy of a secret is also safe when --out is a link to the source', async () => {
    if (process.platform === 'win32') return;
    await put(src, { '.mcp.json': { mcpServers: { a: { command: 'x', env: { API_KEY: 'onlycopy12345' } } } } });
    await fs.symlink(src, path.join(root, 'link'));
    const { conflicts } = await run('claude-code', 'copilot', { out: path.join(root, 'link'), secrets: 'env' });
    expect(conflicts).toMatch(/only copy/);
    expect(await read('.mcp.json', src)).toContain('onlycopy12345');
  });
});

describe('review of the final version', () => {
  it.each([
    ['cursor', { '.cursor/permissions.json': { terminalAllowlist: ['*'] } }],
    ['gemini-cli', { '.gemini/policies/p.toml': '[[rule]]\ntoolName = "run_shell_command"\ncommandPrefix = "*"\ndecision = "allow"\npriority = 10\n' }],
    ['windsurf', { '.devin/config.json': { permissions: { allow: ['Exec(*)'] } } }],
    ['codex', { '.codex/rules/a.rules': 'prefix_rule(pattern=["*"], decision="allow")\n' }],
  ] as [HarnessId, Record<string, string | object>][])('a prefix of %s that is only a star does not allow every command', async (from, files) => {
    await put(src, files);
    const { messages } = await run(from, 'claude-code');
    expect(await read('.claude/settings.json').catch(() => '')).not.toMatch(/Bash/);
    expect(messages).toMatch(/left out/);
  });

  it.each(['v1', 'v2'])('a deny for a whole tool still wins over an allow with a pattern in OpenCode %s', async (version) => {
    await put(src, settings({ deny: ['Bash', 'WebFetch'], allow: ['Bash(npm test:*)', 'WebFetch(domain:a.example)'] }));
    await run('claude-code', 'opencode', { options: { opencode: { configVersion: version === 'v1' ? 1 : 2 } } });
    expect(await read('opencode.json')).not.toMatch(/allow/);
  });

  it('an escaped bar in a Zed pattern is no alternative', async () => {
    await put(src, { '.zed/settings.json': { agent: { tool_permissions: { tools: { terminal: { always_allow: [{ pattern: '^(git log\\|head|cargo test)$' }] } } } } } });
    await run('zed', 'claude-code');
    expect((await json('.claude/settings.json')).permissions.allow).toEqual(['Bash(git log|head)', 'Bash(cargo test)']);
  });

  it('says that a Codex deny of several words needs single spaces elsewhere', async () => {
    await put(src, { '.codex/rules/a.rules': 'prefix_rule(pattern=["rm", "-rf"], decision="forbidden")\nprefix_rule(pattern=["curl"], decision="forbidden")\n' });
    const { all } = await run('codex', 'claude-code');
    const about = (rule: string): string => all.filter((d) => d.item === rule).map((d) => `${d.level} ${d.message}`).join();
    expect(about('bash(rm -rf)')).toMatch(/warn .*one space.*weakens protection/);
    expect(about('bash(curl)')).not.toMatch(/warn/);
  });

  it('hides tokens of a known form without a digit, and old values over several lines', () => {
    for (const token of ['ghp_abcdefghijklmnopqrstuvwx', 'sk-abcdefghijklmnopqrstuv']) expect(redactText(`note ${token} end`)).toBe('note *** end');
    const text = '# OLD="first-line-abc\n# second-line-def"\nA=1\n# just a remark\n';
    const pair = JSON.stringify(maskPair('.env', undefined, '', text));
    expect(pair).not.toMatch(/first-line|second-line/);
    expect(pair).toContain('just a remark');
  });

  it('hides an argument without a digit where it is repeated', async () => {
    await put(src, { '.mcp.json': { mcpServers: { a: { command: 'x', args: ['--token', 'hook-secret-token'] }, b: { command: 'x', args: ['--api-key=other-secret-token'] } } }, 'CLAUDE.md': 'Use hook-secret-token or other-secret-token.\n' });
    for (const args of [['inspect', '--from', 'claude-code', '--src', src, '--json'], ['convert', '--from', 'claude-code', '--to', 'codex', '--src', src, '--out', out, '--dry-run']]) {
      expect(runCli(args).stdout).not.toMatch(/hook-secret-token|other-secret-token/);
    }
  });
});
