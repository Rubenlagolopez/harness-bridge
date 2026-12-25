/**
 * Third round of the v0.3 audit: findings of a review of the whole pull
 * request.  Permission patterns have their own random test, `permission-fuzz`;
 * the cases that were reported are repeated here one by one.
 */
import { writeFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import { convert, explain, loadConfig, parseJsonc, validateContent, writePlannedFiles, type ConvertOptions, type Diagnostic, type HarnessId, type PlannedFile } from '../../src/index.js';
import { findCanonicalPlaceholders } from '../../src/ir/placeholders.js';
import { maskPair } from '../../src/util/mask.js';
import { mergeConfigText } from '../../src/util/merge.js';
import { withTempTree } from '../../src/util/temp-tree.js';
import { makeTempDir, removeDir, runCli } from '../helpers.js';

let root: string;
let src: string;
let out: string;
beforeEach(async () => {
  root = await makeTempDir('hb-audit-r3-');
  [src, out] = [path.join(root, 'src'), path.join(root, 'out')];
  await Promise.all([fs.mkdir(src), fs.mkdir(out)]);
});
afterEach(() => removeDir(root));

async function put(files: Record<string, string | object>, dir = src): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, ...name.split('/'));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  }
}
const read = (name: string): Promise<string> => fs.readFile(path.join(out, ...name.split('/')), 'utf8');
const json = async (name: string): Promise<any> => parseJsonc(await read(name)).value;
const written = async (): Promise<string[]> => (await fs.readdir(out, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => path.relative(out, path.join(e.parentPath, e.name)).split(path.sep).join('/'));

async function run(from: HarnessId, to: HarnessId, opts: Partial<ConvertOptions> = {}): Promise<Diagnostic[]> {
  await fs.rm(out, { recursive: true, force: true });
  await fs.mkdir(out);
  const { source, targets } = await convert({ from, to, src, out, ...opts });
  expect(targets[0]!.write?.errors ?? []).toEqual([]);
  expect(targets[0]!.write?.conflicts ?? []).toEqual([]);
  return [...source.diagnostics, ...targets[0]!.diagnostics];
}
const messages = (diagnostics: Diagnostic[]): string => diagnostics.map((d) => `${d.level} ${d.code} ${d.message}`).join('\n');
const claudeRules = (permissions: object): Record<string, object> => ({ '.claude/settings.json': { permissions } });
const V2 = { options: { opencode: { configVersion: 2 } } };

describe('permission rules', () => {
  const merged = (own: object, planned: object): { permission: any; notes: string } => {
    const result = mergeConfigText('json', JSON.stringify({ permission: own }, null, 2), JSON.stringify({ permission: planned }));
    if (result.status !== 'merged') throw new Error(result.message);
    return { permission: (parseJsonc(result.text).value as any).permission, notes: result.notes.join('\n') };
  };

  it('3: Devin Write(**) also denies edits', async () => {
    await put({ '.devin/config.json': { permissions: { deny: ['Write(**)'] } } });
    await run('windsurf', 'gemini-cli');
    expect((parseToml(await read('.gemini/policies/harness-bridge.toml')) as any).rule.map((r: any) => r.toolName).sort()).toEqual(['replace', 'write_file']);
  });

  // Round 4: a warning was not enough, so the rule is left out.
  it('4: leaves out a Zed pattern that would reach over a line break elsewhere', async () => {
    await put({ '.zed/settings.json': { agent: { tool_permissions: { tools: { terminal: { always_allow: [{ pattern: '^npm run .*$' }] } } } } } });
    expect(messages(await run('zed', 'claude-code'))).toMatch(/warn dropped .*left out: .*line break/);
    expect((await json('.claude/settings.json')).permissions.allow).toEqual([]);
  });

  it('6, 7: new OpenCode rules keep their order, and an exception to a rule of the user is named', () => {
    const first = merged({ bash: { 'rm *': 'deny' } }, { bash: { 'git *': 'allow', '*': 'ask' } });
    expect(Object.keys(first.permission.bash)).toEqual(['*', 'rm *']);
    const partial = merged({ bash: { 'rm *': 'deny' } }, { bash: { 'git *': 'allow', '* --force': 'ask' } });
    expect(Object.keys(partial.permission.bash)).toEqual(['git *', '* --force', 'rm *']);
    const second = merged({ bash: { '*': 'deny' } }, { bash: { 'git *': 'allow' } });
    expect(second.permission).toEqual({ bash: { '*': 'deny', 'git *': 'allow' } });
    expect(second.notes).toMatch(/bash 'git \*' is 'allow', an exception to your 'deny' for bash/);
  });

  it('13: a default for a whole tool loses to its patterns in Gemini CLI', async () => {
    await put({ 'opencode.json': { permission: { bash: { '*': 'ask', 'git *': 'allow' } } } });
    await run('opencode', 'gemini-cli');
    const { rule } = parseToml(await read('.gemini/policies/harness-bridge.toml')) as { rule: any[] };
    expect(rule.find((r) => r.commandPrefix === 'git').priority).toBeGreaterThan(rule.find((r) => !r.commandPrefix).priority);
  });

  it('OpenCode rules that a later one switches off are not brought back to life', async () => {
    await put({ 'opencode.json': { permission: { bash: { 'git *': 'allow', '*': 'ask' }, edit: { '*': 'ask', 'src/*': 'allow', '*.env': 'deny' } } } });
    await run('opencode', 'opencode');
    expect(await json('opencode.json')).toEqual({ permission: { bash: { 'git *': 'allow', '*': 'ask' }, edit: { '*': 'ask', 'src/*': 'allow', '*.env': 'deny' } } });
    expect(Object.keys((await json('opencode.json')).permission.edit)).toEqual(['*', 'src/*', '*.env']);
    await run('opencode', 'claude-code');
    expect((await json('.claude/settings.json')).permissions.allow).not.toContain('Bash(git *)');
  });

  it('19, 20: patterns of agent tools', async () => {
    await put({ '.claude/agents/a.md': '---\nname: a\ndescription: d\ntools: Read(src/*), Read(docs/**), Bash(git add:*)\n---\nx\n', '.kiro/agents/k.md': '---\nname: k\ndescription: d\nexcludedTools: ["subagent/reviewer"]\n---\nx\n' });
    for (const opts of [{}, V2]) {
      const found = messages(await run('claude-code', 'opencode', opts));
      const text = await read('.opencode/agents/a.md');
      expect(text).toContain('docs/*');
      expect(text).toContain('git add *');
      expect(text).not.toContain('src/');
      expect(found).toMatch(/'read\(src\/\*\)' left out/);
    }
  });

  it('21, 22, 23: `**/`, URLs without a slash, and hosts without a dot', async () => {
    await put(claudeRules({ allow: ['Read(**/*.ts)', 'Read(**/foo)'] }));
    await run('claude-code', 'opencode');
    expect((await json('opencode.json')).permission.read).toEqual({ '*.ts': 'allow', '**/foo': 'allow', foo: 'allow' });

    await put({ 'opencode.json': { permissions: [{ action: 'webfetch', resource: '*', effect: 'allow' }, { action: 'webfetch', resource: 'https://example.com*', effect: 'deny' }] } });
    expect(messages(await run('opencode', 'claude-code'))).toMatch(/weakens protection/);
    expect(await read('.claude/settings.json')).not.toContain('WebFetch');

    await put({ '.grok/config.toml': '[permission]\ndeny = ["WebFetch(localhost)"]\n' });
    await run('grok', 'opencode', V2);
    expect((await json('opencode.json')).permissions).toEqual([{ action: 'webfetch', resource: '*localhost*', effect: 'deny' }]);
  });

  it('27: an unreadable rule for a server follows its new name', async () => {
    await put({ '.gemini/settings.json': { mcpServers: { docs: { command: 'x' } } }, '.gemini/policies/p.toml': '[[rule]]\ntoolName = "mcp_docs_*"\ndecision = "allow"\n[[rule]]\ntoolName = "mcp_docs_delete"\nargsPattern = "x"\ndecision = "deny"\n' });
    await run('gemini-cli', 'claude-code', { rename: { mcp: { docs: 'manuals' } } });
    expect((await written()).includes('.claude/settings.json') ? await read('.claude/settings.json') : '').not.toContain('mcp__manuals');
  });

  it('47: white space, and what looks like a Cursor `command:arguments` entry', async () => {
    await put(claudeRules({ allow: ['Bash(git  status *)', 'Bash(git  *)', 'Bash(foo:bar *)', 'Bash(npm test *)'] }));
    await run('claude-code', 'cursor');
    expect((await json('.cursor/permissions.json')).terminalAllowlist).toEqual(['git  status', 'npm test']);
    await run('claude-code', 'codex');
    expect(await read('.codex/rules/harness-bridge.rules')).not.toContain('"git"');
  });

  it('a final `:*` is a prefix in Claude Code only', async () => {
    await put({ '.grok/config.toml': '[permission]\nallow = ["Bash(npm run test:*)"]\n' });
    expect(messages(await run('grok', 'claude-code'))).toMatch(/left out: Claude Code reads/);
  });

  it('says that an unreadable Codex rule may have protected something', async () => {
    await put({ '.codex/rules/a.rules': 'prefix_rule(pattern=RM, decision="forbidden")\n' });
    expect(messages(await run('codex', 'claude-code'))).toMatch(/warn parse-error .*weakens protection/);
  });
});

describe('secrets', () => {
  const TOKEN = 'abcdefgh12345678';

  it('5: a token is also hidden where it is repeated without its URL, option or scheme', () => {
    const texts = [
      { mcpServers: { a: { url: `https://x.example/?token=${TOKEN}`, note: TOKEN } } },
      { mcpServers: { a: { command: 'x', args: [`--token=${TOKEN}`, TOKEN] } } },
      { mcpServers: { a: { url: 'https://x.example', headers: { Authorization: `Bearer ${TOKEN}` }, note: TOKEN } } },
    ];
    for (const value of texts) {
      const pair = maskPair('.mcp.json', 'json', JSON.stringify(value), JSON.stringify(value));
      expect(JSON.stringify(pair)).not.toContain(TOKEN);
    }
  });

  it('34: a variable name that Codex already forwards is not used for another secret', async () => {
    await put({ '.codex/config.toml': `[mcp_servers.a]\ncommand = "x"\n[mcp_servers.a.env]\nAPI_KEY = "${TOKEN}"\n[mcp_servers.b]\ncommand = "y"\nenv_vars = ["API_KEY", { name = "OTHER_KEY", source = "local" }]\n` });
    await run('codex', 'claude-code', { secrets: 'env' });
    expect((await json('.mcp.json')).mcpServers.a.env.API_KEY).not.toBe('${API_KEY}');
    const variables = (await convert({ from: 'codex', to: 'codex', src, out, secrets: 'env' })).targets[0]!.variables ?? [];
    expect(variables.map((v) => v.name)).not.toContain('API_KEY');
  });

  it('37: %NAME% of Gemini CLI is a reference', async () => {
    await put({ '.gemini/settings.json': { mcpServers: { a: { command: 'x', env: { API_KEY: '%GEMINI_API_KEY%' } } } } });
    await run('gemini-cli', 'gemini-cli', { secrets: 'strip' });
    expect((await json('.gemini/settings.json')).mcpServers.a.env).toEqual({ API_KEY: '%GEMINI_API_KEY%' });
    expect(messages(await run('gemini-cli', 'claude-code'))).toMatch(/variable reference that claude-code does not document/);
    await put({ '.mcp.json': { mcpServers: { a: { command: 'x', env: { API_KEY: '%NOT_A_REFERENCE%' } } } } });
    await run('claude-code', 'claude-code', { secrets: 'strip' });
    expect(await read('.mcp.json')).not.toContain('NOT_A_REFERENCE');
  });

  it.skipIf(process.platform === 'win32')('55: a config path through a dangling link is refused', async () => {
    await fs.symlink(path.join(root, 'elsewhere'), path.join(src, 'link'));
    await put({ '.harness-bridge.json': { out: 'link/deep' } });
    await expect(loadConfig(path.join(src, '.harness-bridge.json'))).rejects.toThrow(/symlink/);
  });
});

describe('content and hooks', () => {
  const claudeHook = (event: string, command: string, matcher?: string): Record<string, object> => ({ '.claude/settings.json': { hooks: { [event]: [{ ...(matcher && { matcher }), hooks: [{ type: 'command', command }] }] } } });

  it.skipIf(process.platform === 'win32')('8, 58: a file that is up to date is still checked', async () => {
    await put({ 'A.md': 'one\n' }, out);
    await fs.link(path.join(out, 'A.md'), path.join(out, 'a.md')).catch(() => undefined); // one file already on macOS
    const twins = await writePlannedFiles(out, [{ path: 'A.md', content: 'one\n' }, { path: 'a.md', content: 'two\n' }], { force: true });
    expect(twins.errors.map((e) => e.message).join()).toMatch(/same file here/);
    expect(await read('A.md')).toBe('one\n');

    await put({ 'b.json': '{"a":1}\n' }, out);
    const files: PlannedFile[] = [{ path: 'b.json', content: '{"a":1}', merge: 'json' }, { path: 'c.md', content: 'x' }];
    const raced = await writePlannedFiles(out, files, {
      inspect: (file) => {
        // Another program writes after the first file was read.
        if (file.path === 'c.md') writeFileSync(path.join(out, 'b.json'), '{"a":2}\n');
        return undefined;
      },
    });
    expect(raced.errors.map((e) => e.message).join()).toMatch(/changed during the run/);
  });

  it('9: a disabled server stays when the settings that disable it are written', async () => {
    await put({ '.mcp.json': { mcpServers: { a: { command: 'x' } } }, '.claude/settings.json': { disabledMcpjsonServers: ['a'], hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x' }] }] } } });
    await run('claude-code', 'claude-code', { kinds: ['mcp', 'hooks'] });
    expect((await json('.mcp.json')).mcpServers).toHaveProperty('a');
    await run('claude-code', 'claude-code', { kinds: ['mcp'] });
    expect(await written()).toEqual([]);
  });

  it('16: PermissionRequest keeps its matcher where that is documented', async () => {
    await put(claudeHook('PermissionRequest', 'x', 'Bash'));
    await run('claude-code', 'kiro');
    expect((await json('.kiro/hooks/harness-bridge.json')).hooks[0].matcher).toBe('execute_bash');
    await run('claude-code', 'codex');
    expect((await json('.codex/hooks.json')).hooks.PermissionRequest[0].matcher).toBe('Bash');
  });

  it('24: the modes group of Roo Code is read as delegation', async () => {
    await put({ '.roomodes': 'customModes:\n  - slug: m\n    name: M\n    description: d\n    roleDefinition: r\n    groups: [read, modes]\n' });
    await run('roo-code', 'claude-code');
    expect(await read('.claude/agents/m.md')).toMatch(/tools: .*Agent/);
    await run('roo-code', 'roo-code');
    expect(parseYaml(await read('.roomodes')).customModes[0].groups).toEqual(['read', 'modes']);
  });

  it('30, 67, 11: a Copilot exec hook', async () => {
    await put({ '.github/hooks/a.json': { version: 1, hooks: { sessionStart: [{ type: 'command', exec: 'node', args: ['scripts/a.js', '', ' x ', '*.ts', '~', '{a,b}', '#c'] }] } }, 'scripts/a.js': 'console.log(1)\n' });
    expect(messages(await run('copilot', 'claude-code'))).toMatch(/scripts\/a\.js/);
    await run('copilot', 'claude-code', { copyHookScripts: true });
    const [group] = (await json('.claude/settings.json')).hooks.SessionStart;
    expect(group.hooks[0].command).toBe('node "${CLAUDE_PROJECT_DIR}/.claude/hooks/a.js" "" " x " "*.ts" "~" "{a,b}" "#c"');
    expect(await written()).toContain('.claude/hooks/a.js');
    await run('copilot', 'copilot', { copyHookScripts: true });
    expect((await json('.github/hooks/a.json')).hooks.sessionStart[0]).toEqual({ type: 'command', exec: 'node', args: ['scripts/a.js', '', ' x ', '*.ts', '~', '{a,b}', '#c'] });
  });

  it('31: a switched-off hook stays off when its script is copied', async () => {
    await put({ '.gemini/settings.json': { hooksConfig: { disabled: ['./scripts/a.sh'] }, hooks: { BeforeTool: [{ hooks: [{ type: 'command', command: './scripts/a.sh' }] }] } }, 'scripts/a.sh': '#!/bin/sh\n' });
    await run('gemini-cli', 'claude-code', { copyHookScripts: true });
    expect(await written()).toEqual([]);
  });

  it('32, 52, 56: chains report the source tree once', async () => {
    await put({ 'AGENTS.md': 'Hello there.\n', '.codex/hooks.json': { hooks: { Stop: [{ hooks: [{ type: 'command', command: './scripts/a.sh' }] }] } }, 'scripts/a.sh': '#!/bin/sh\n', '.codex/config.toml': 'model = "x"\n' });
    const { targets } = await convert({ from: 'codex', via: ['claude-code'], to: 'codex', src, out });
    expect(targets[0]!.diagnostics.filter((d) => d.message.includes('scripts/a.sh'))).toHaveLength(1);
    await put({ '.claude/rules/r.md': 'Always be nice.\n', 'CLAUDE.md': 'Hello.\n' });
    const inPlace = await convert({ from: 'claude-code', via: ['codex', 'claude-code'], to: 'cursor', src, out: src, dryRun: true });
    expect(messages(inPlace.targets[0]!.diagnostics)).not.toContain('it gets twice');
  });

  it('33, 57: shell text in commands', async () => {
    await put({ '.claude/commands/c.md': "Use awk to add $1 and print 'a=b'.\nRun !`awk '{print $1}' f`.\n" });
    await run('claude-code', 'opencode');
    expect(await read('.opencode/commands/c.md')).toMatch(/to add \$\d and print 'a=b'/);
    expect(findCanonicalPlaceholders('{{SHELL:echo "{"}} and {{ARGS}} end }}').map(({ token }) => token.raw)).toEqual(['{{SHELL:echo "{"}}', '{{ARGS}}']);
    expect(findCanonicalPlaceholders("{{SHELL:docker inspect --format '{{.State}}' x}}").map(({ token }) => token.raw)).toEqual(["{{SHELL:docker inspect --format '{{.State}}' x}}"]);
  });

  it('35, 36: imports of a file that moves, and imports in an indented code block', async () => {
    await put({ '.claude/CLAUDE.md': 'See @docs/a.md and @../README.md, ask @alice.\n', '.claude/docs/a.md': 'A\n', 'README.md': 'R\n' });
    await run('claude-code', 'gemini-cli');
    expect(await read('GEMINI.md')).toBe('See @.claude/docs/a.md and @README.md, ask @alice.\n');
    await put({ '.claude/CLAUDE.md': 'Example:\n\n    @docs/a.md\n\n- item\n\n    @docs/a.md\n' });
    await run('claude-code', 'codex', { expandImports: true });
    expect(await read('AGENTS.md')).toBe('Example:\n\n    @docs/a.md\n\n- item\n\n    \n\nA\n'.replace('    \n\nA', 'A'));
  });

  it('45: says that examples of a Codex rule with alternatives are lost', async () => {
    await put({ '.codex/rules/a.rules': 'prefix_rule(pattern=["git", ["push", "fetch"]], decision="allow", match=["git push"])\n' });
    expect(messages(await run('codex', 'codex'))).toMatch(/warn lossy .*'match' examples/);
  });

  it('54: an item that is renamed to its old name and a number gets a new file', async () => {
    await put({ '.claude/rules/style.md': 'x\n' });
    await run('claude-code', 'claude-code', { rename: { rules: { style: 'style-2' } } });
    expect(await written()).toEqual(['.claude/rules/style-2.md']);
  });
});

describe('reports and validation', () => {
  it('14, 15, 17: variables that the target does not fill in', async () => {
    const server = { type: 'http', url: 'https://x.example', headersHelper: '${CLAUDE_PROJECT_DIR}/h.sh', headers: { A: '${TOKEN:-fallback}' } };
    await put({ '.mcp.json': { mcpServers: { a: server } } });
    expect(messages(await run('claude-code', 'codex'))).toMatch(/CLAUDE_PROJECT_DIR/);
    expect(messages(await run('claude-code', 'cursor'))).toMatch(/variable reference that cursor does not document/);
    expect(messages(await run('claude-code', 'gemini-cli'))).not.toMatch(/does not document expanding in env/);
    await put({ '.grok/hooks/a.json': { hooks: { Stop: [{ hooks: [{ type: 'command', command: '"$GROK_WORKSPACE_ROOT"/x' }] }] } }, '.devin/hooks.v1.json': { Stop: [{ hooks: [{ type: 'command', command: '"$DEVIN_PROJECT_DIR"/x' }] }] } });
    expect(messages(await run('grok', 'codex'))).toMatch(/GROK_WORKSPACE_ROOT/);
    expect(messages(await run('windsurf', 'codex'))).toMatch(/DEVIN_PROJECT_DIR/);
  });

  it('46, 50: no warning about what is written', async () => {
    await put({ '.claude/settings.json': { hooks: { PreToolUse: [{ matcher: 'mcp__.*', hooks: [{ type: 'command', command: 'x' }] }] } }, 'opencode.json': { mcp: { servers: { a: { type: 'local', command: ['x'], timeout: { startup: 5000 } } } } } });
    expect(messages(await run('claude-code', 'codex'))).not.toContain('may never run');
    expect(messages(await run('opencode', 'opencode'))).not.toContain('startupTimeoutMs');
  });

  it('26, 53: --dry-run shows what would block the run, and its notes, in every output', async () => {
    await put({ '.mcp.json': { mcpServers: { a: { command: 'x' } } }, ...claudeRules({ deny: ['Bash(rm *)'] }) });
    await put({ '.mcp.json': '{ broken', '.claude/settings.json': { permissions: { deny: ['Bash(sudo *)'] } } }, out);
    const args = ['convert', '--from', 'claude-code', '--to', 'claude-code', '--src', src, '--out', out, '--dry-run'];
    const report = path.join(root, 'report.md');
    for (const text of [runCli([...args, '--report', report]).stdout, await fs.readFile(report, 'utf8'), JSON.stringify(JSON.parse(runCli([...args, '--json']).stdout).targets)]) {
      expect(text).toContain('cannot be merged');
      expect(text).toContain('permissions.deny was replaced');
    }
  });

  it('28: explain knows the commands of harnesses that only read them', async () => {
    for (const from of ['codex', 'copilot', 'windsurf'] as const) {
      const { targets } = await explain({ from, to: 'claude-code' });
      expect(targets[0]!.kinds.find(({ kind }) => kind === 'commands')!.result, from).not.toBe('absent');
    }
  });

  it.skipIf(process.platform === 'win32')('51: a link in the Cline folder of the user is reported', async () => {
    await put({ 'elsewhere/r.md': 'x\n', 'Documents/Cline/Rules/own.md': 'y\n' });
    await fs.symlink(path.join(src, 'elsewhere', 'r.md'), path.join(src, 'Documents', 'Cline', 'Rules', 'linked.md'));
    expect(messages(await run('cline', 'claude-code', { scope: 'user' }))).toMatch(/linked\.md' is a symbolic link/);
  });

  it('60: parallel temporary trees leave no signal handlers', async () => {
    const before = process.listenerCount('SIGTERM');
    await Promise.all([withTempTree(async () => 1), withTempTree(async () => 2), withTempTree(async () => 3)]);
    expect(process.listenerCount('SIGTERM')).toBe(before);
  });

  it('38, 39, 41, 61, 63, 64, 66: validation', () => {
    const issues = (id: HarnessId, file: string, value: unknown): string[] =>
      (validateContent(id, file, typeof value === 'string' ? value : JSON.stringify(value)) ?? [{ level: 'none', key: '', message: 'not checked' }]).map((i) => `${i.level} ${i.key} ${i.message}`);
    expect(issues('copilot', '.mcp.json', { $schema: 'x', a: { type: 'stdio' } }).join()).toMatch(/error a needs 'command'/);
    expect(issues('copilot', '.mcp.json', { mcpServers: {}, other: 1 })).toEqual([]);
    expect(issues('kiro', '.kiro/agents/a.json', { name: 'a', resources: [{ type: 'knowledgeBase', source: 'x', name: 'n' }], hooks: { agentSpawn: [] } })).toEqual([]);
    expect(issues('kiro', '.kiro/hooks/h.json', { version: 'v1', hooks: [{ name: 'n', trigger: 'SessionStart', matcher: { session_type: ['main'] }, action: { type: 'command', command: 'x' } }] })).toEqual([]);
    expect(issues('opencode', '.opencode/agents/a.md', '---\ndescription: d\noptions: {}\npermissions: []\n---\nx').join()).toMatch(/mixes both formats/);
    expect(issues('windsurf', '.config/devin/config.json', { permissions: 3, agent: { model: 'x' } })).toEqual([expect.stringMatching(/error permissions must be object/)]);
    expect(issues('windsurf', '.config/devin/skills/a/SKILL.md', '---\nname: 3\n---\nx').join()).toMatch(/name must be string/);
    expect(issues('aider', '.aider.conf.yml', 'read:\nfile:\n')).toEqual([]);
  });
});
