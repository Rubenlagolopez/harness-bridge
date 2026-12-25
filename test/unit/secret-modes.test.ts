/** S-3: `--secrets copy|env|strip`. */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  check,
  convert,
  getAdapter,
  implementedAdapters,
  validateConfig,
  writeHarness,
  type Bundle,
  type HarnessId,
  type Hook,
  type McpServer,
  type SecretMode,
} from '../../src/index.js';
import { createBundle } from '../../src/adapters/common.js';
import { GEMINI_REFERENCE, classifyValue } from '../../src/util/secret-values.js';
import { ALL, listFilesRel, makeTempDir, removeDir } from '../helpers.js';
import { prepareSecretFixture, runCliAsync, SENTINELS } from '../secret-fixtures.js';

let dir: string;
beforeEach(async () => {
  dir = await makeTempDir('hb-modes-');
});
afterEach(async () => {
  await removeDir(dir);
});

const stdio = (name: string, env: Record<string, string>, extra?: McpServer['extra']): McpServer => ({
  name,
  scope: 'project',
  transport: 'stdio',
  command: 'node',
  env,
  ...(extra ? { extra } : {}),
});
const http = (name: string, headers: Record<string, string>, extra?: McpServer['extra']): McpServer => ({
  name,
  scope: 'project',
  transport: 'http',
  url: 'https://example.com/mcp',
  headers,
  ...(extra ? { extra } : {}),
});
const bundleOf = (source: HarnessId, ...mcpServers: McpServer[]): Bundle => ({ ...createBundle(source), mcpServers });

async function rewrite(bundle: Bundle, target: HarnessId, secrets: SecretMode) {
  const { files, diagnostics, variables = [] } = await writeHarness(target, bundle, { dryRun: true, secrets });
  return { text: files.map((f) => String(f.content)).join('\n'), files, diagnostics, variables, names: variables.map((v) => v.name) };
}

const noSentinel = (text: string, label: string): void => {
  for (const secret of SENTINELS) expect(text.includes(secret), `${label} leaks a secret`).toBe(false);
};

describe('every source, target and mode', () => {
  for (const source of implementedAdapters()) {
    it(`${source.id}: copy is unchanged, env and strip write no secret`, async () => {
      const fixture = await prepareSecretFixture(source.id);
      try {
        const bundle = await source.read(fixture, { scope: 'project', kinds: ALL });
        const before = JSON.stringify(bundle);
        for (const target of implementedAdapters()) {
          const label = `${source.id} -> ${target.id}`;
          const plain = target.plan(bundle, { kinds: ALL });
          const copied = await rewrite(bundle, target.id, 'copy');
          expect({ files: copied.files, diagnostics: copied.diagnostics }, label).toEqual(plain);
          expect(copied.variables).toEqual([]);

          for (const mode of ['env', 'strip'] as const) {
            const result = await rewrite(bundle, target.id, mode);
            noSentinel(result.text, `${label} ${mode} files`);
            noSentinel(JSON.stringify([result.diagnostics, result.variables]), `${label} ${mode} messages`);
            expect(result.files.map((f) => f.path)).toEqual(plain.files.map((f) => f.path));
            for (const name of result.names) {
              expect(name).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
              expect(result.text, `${label}: ${name} is listed but not used`).toContain(name);
            }
            expect(new Set(result.names).size).toBe(result.names.length);
            if (mode === 'strip') expect(result.variables).toEqual([]);
          }
        }
        expect(JSON.stringify(bundle), 'the source bundle must not change').toBe(before);
      } finally {
        await removeDir(fixture);
      }
    });
  }

  it('never prints a secret through the CLI, and writes one only with copy', async () => {
    const targets = implementedAdapters().map((a) => a.id).join(',');
    for (const source of implementedAdapters()) {
      const fixture = await prepareSecretFixture(source.id);
      try {
        await Promise.all(
          (['copy', 'env', 'strip'] as const).map(async (mode) => {
            const label = `${source.id} ${mode}`;
            const out = path.join(dir, `${source.id}-${mode}`);
            const args = ['--from', source.id, '--to', targets, '--src', fixture, '--out', out, '--secrets', mode, '--no-config'];
            const written = await runCliAsync(['convert', ...args, '--force', '--json', '--report', `${out}.md`]);
            expect(written.status, `${label}: ${written.stderr}`).toBe(0);
            // Drift in every file, so the diff shows all of it.
            const files = await listFilesRel(out);
            for (const file of files) {
              const content = await fs.readFile(path.join(out, file), 'utf8');
              if (mode !== 'copy') noSentinel(content, `${label} ${file}`);
              if (!/\.(json|toml|ya?ml)$/.test(file)) await fs.rm(path.join(out, file), { force: true });
            }
            await fs.rm(path.join(out, '.mcp.json'), { force: true });
            const checked = await runCliAsync(['check', ...args, '--diff', '--report', `${out}-check.md`]);
            expect(checked.status, label).toBe(1);
            const reports = await Promise.all([`${out}.md`, `${out}-check.md`].map((file) => fs.readFile(file, 'utf8')));
            noSentinel([written.stdout, written.stderr, checked.stdout, checked.stderr, ...reports].join('\n'), `${label} output`);
          }),
        );
      } finally {
        await removeDir(fixture);
      }
    }
  }, 180_000);
});

describe('env: the reference each target documents', () => {
  const source = bundleOf('zed', stdio('db', { DB_PASS: 'hunter2-long' }), http('api', { Authorization: 'Bearer abc123', 'X-Key': 'k-1' }));

  it.each<[HarnessId, string[], string[]]>([
    ['claude-code', ['"DB_PASS": "${DB_PASS}"', '"Bearer ${MCP_API_AUTHORIZATION}"', '"${MCP_API_X_KEY}"'], []],
    ['copilot', ['"DB_PASS": "${DB_PASS}"', '"Bearer ${MCP_API_AUTHORIZATION}"'], []],
    ['gemini-cli', ['"DB_PASS": "${DB_PASS}"', '"Bearer ${MCP_API_AUTHORIZATION}"'], []],
    ['kiro', ['"DB_PASS": "${DB_PASS}"', '"Bearer ${MCP_API_AUTHORIZATION}"'], []],
    ['cursor', ['"DB_PASS": "${env:DB_PASS}"', '"Bearer ${env:MCP_API_AUTHORIZATION}"'], []],
    ['windsurf', ['"DB_PASS": "${env:DB_PASS}"', '"Bearer ${env:MCP_API_AUTHORIZATION}"'], []],
    ['opencode', ['"DB_PASS": "{env:DB_PASS}"', '"Bearer {env:MCP_API_AUTHORIZATION}"'], []],
    ['codex', ['env_vars = [ "DB_PASS" ]', 'bearer_token_env_var = "MCP_API_AUTHORIZATION"', 'X-Key = "MCP_API_X_KEY"'], []],
    ['grok', ['DB_PASS = "${DB_PASS}"'], ['headers']],
    ['cline', [], ['env', 'headers']],
    ['roo-code', [], ['env', 'headers']],
  ])('%s', async (target, references, leftOut) => {
    const { text, diagnostics } = await rewrite(source, target, 'env');
    for (const reference of references) expect(text).toContain(reference);
    expect(text).not.toMatch(/hunter2-long|abc123|k-1/);
    const lost = diagnostics.filter((d) => d.level === 'warn' && d.message.includes('left out ('));
    expect(lost.map((d) => d.field).sort()).toEqual([...leftOut].sort());
    if (leftOut.includes('env')) expect(text).not.toContain('DB_PASS');
  });

  it('says which part of a value goes into the variable', async () => {
    const bundle = bundleOf('cursor', http('api', { Authorization: 'Basic abc123' }));
    const [split] = (await rewrite(bundle, 'claude-code', 'env')).variables;
    expect(split).toEqual({ name: 'MCP_API_AUTHORIZATION', usedBy: ["MCP server 'api' headers.Authorization"], note: "only the part after 'Basic '" });
    // Codex can only take the whole header from a variable: another value, so another name.
    const [whole] = (await rewrite(bundle, 'codex', 'env')).variables;
    expect(whole).toMatchObject({ name: 'MCP_API_AUTHORIZATION_FULL', note: "the complete value, including 'Basic '" });
  });

  it('keeps references and plain settings, and drops literal defaults', async () => {
    const env = { A_TOKEN: '${A_TOKEN}', B_TOKEN: '${B_TOKEN:-literal-default}', DEBUG: '1', LOG_LEVEL: 'debug', PATH: '/opt/bin', EMPTY: '' };
    for (const mode of ['env', 'strip'] as const) {
      const { files, names, diagnostics } = await rewrite(bundleOf('claude-code', stdio('s', env)), 'copilot', mode);
      expect(JSON.parse(String(files[0]!.content)).mcpServers.s.env).toEqual({ ...env, B_TOKEN: '${B_TOKEN}' });
      expect(names).toEqual([]);
      expect(diagnostics.some((d) => d.field === 'env' && d.message.includes('B_TOKEN'))).toBe(true);
    }
  });

  it('leaves out a value that mixes literal text with a reference', async () => {
    const { text, diagnostics } = await rewrite(bundleOf('claude-code', stdio('s', { DB: 'postgres://me:pw@${HOST}/x' })), 'cursor', 'env');
    expect(text).not.toContain('pw@');
    expect(diagnostics.some((d) => d.level === 'warn' && d.field === 'env' && d.message.includes('mix literal text'))).toBe(true);
  });

  it('points at secrets in args and urls, which are not rewritten', async () => {
    const server = { ...stdio('s', {}), args: ['--api-key', 'arg-secret'] };
    const remote = { ...http('r', {}), url: 'https://example.com/mcp?token=url-secret' };
    const plain = { ...stdio('p', {}), args: ['--port', '3000', '--api-key', '${KEY}'] };
    const { diagnostics } = await rewrite(bundleOf('codex', server, remote, plain), 'cursor', 'strip');
    expect(diagnostics.filter((d) => d.code === 'unverified').map((d) => d.item)).toEqual(['s', 'r']);
    expect(JSON.stringify(diagnostics)).not.toMatch(/arg-secret|url-secret/);
  });
});

describe('variable names', () => {
  const names = async (...servers: McpServer[]) => (await rewrite(bundleOf('kiro', ...servers), 'cursor', 'env')).names;

  it('shares a name for equal values and separates different ones, in any order', async () => {
    expect(await names(stdio('a', { KEY: 'same' }), stdio('b', { KEY: 'same' }))).toEqual(['KEY']);
    const [a, b] = [stdio('a', { KEY: 'one' }), stdio('b', { KEY: 'two' })];
    expect(await names(a, b)).toEqual(['MCP_A_KEY', 'MCP_B_KEY']);
    expect(await names(b, a)).toEqual(['MCP_A_KEY', 'MCP_B_KEY']);
  });

  it('stays collision-free when names only differ in characters a variable cannot have', async () => {
    const servers = [http('a-b', { 'x-y': 'one' }), http('a_b', { 'x-y': 'two' }), http('a.b', { x_y: 'three' }), http('ñ', { 'ü': 'four' }), http('é', { 'ö': 'five' })];
    const found = await names(...servers);
    expect(new Set(found).size).toBe(5);
    for (const name of found) expect(name).toMatch(/^MCP_[A-Z0-9_]+$/);
    expect(await names(...servers.reverse())).toEqual(found);
    // Case-insensitive on Windows.
    expect(await names(stdio('a', { Key: 'one' }), stdio('b', { KEY: 'two' }))).toEqual(['MCP_A_KEY', 'MCP_B_KEY']);
  });

  it('does not reuse a variable that already means something else', async () => {
    expect(await names(stdio('a', { KEY: '${KEY}' }), stdio('b', { KEY: 'literal' }))).toEqual(['MCP_B_KEY']);
    const codex = bundleOf('codex', http('a', {}, { codex: { bearer_token_env_var: 'TOKEN' } }), stdio('b', { TOKEN: 'literal' }));
    expect((await rewrite(codex, 'cursor', 'env')).names).toEqual(['MCP_B_TOKEN']);
  });

  it('does not depend on the value', async () => {
    const one = await names(http('a-b', { k: 'v1' }), http('a_b', { k: 'v2' }));
    expect(await names(http('a-b', { k: 'v3' }), http('a_b', { k: 'v4' }))).toEqual(one);
  });

  it('leaves out Codex values that would need the same variable name twice', async () => {
    const { text, diagnostics } = await rewrite(bundleOf('kiro', stdio('a', { KEY: 'one' }), stdio('b', { KEY: 'two' })), 'codex', 'env');
    expect(text).not.toMatch(/KEY|one|two/);
    expect(diagnostics.filter((d) => d.field === 'env' && d.level === 'warn').map((d) => d.item)).toEqual(['a', 'b']);
  });

  it('lists nothing for a server the target drops', async () => {
    const { variables, diagnostics } = await rewrite(bundleOf('kiro', { ...http('s', { K: 'v-1' }), transport: 'sse' }), 'codex', 'env');
    expect(variables).toEqual([]);
    expect(diagnostics.filter((d) => d.item === 's').map((d) => d.code)).toEqual(['dropped']);
  });
});

describe('secrets outside mcpServers', () => {
  it('covers MCP servers inside agents', async () => {
    const agent = (id: HarnessId, extra: Record<string, unknown>): Bundle => ({
      ...createBundle(id),
      agents: [{ name: 'dba', scope: 'project', description: 'd', body: 'b', extra: { [id]: extra } }],
    });
    const servers = { db: { command: 'x', env: { DB_PASS: 'agent-secret' }, headers: { 'X-Key': 'agent-header' } } };
    const kiro = await rewrite(agent('kiro', { frontmatter: { mcpServers: servers } }), 'kiro', 'env');
    const copilot = await rewrite(agent('copilot', { frontmatter: { 'mcp-servers': servers } }), 'copilot', 'env');
    const gemini = await rewrite(agent('gemini-cli', { mcpServers: servers }), 'gemini-cli', 'env');
    for (const { text } of [kiro, copilot, gemini]) expect(text).not.toMatch(/agent-secret|agent-header/);
    expect(kiro.names).toHaveLength(1);
    expect(copilot.names).toHaveLength(2);
    for (const name of copilot.names) {
      expect(name).toMatch(/^COPILOT_MCP_/);
      expect(copilot.text).toContain(`\${${name}}`);
    }
    // Gemini CLI documents expansion in settings.json, not in agent files.
    expect(gemini.names).toEqual([]);
    expect(gemini.diagnostics.some((d) => d.kind === 'agents' && d.level === 'warn' && d.message.includes('DB_PASS'))).toBe(true);
  });

  it('covers hook headers and lets Claude Code expand them', async () => {
    const hook = (secret: string): Hook => ({
      event: 'sessionStart',
      type: 'http',
      url: 'https://example.com',
      scope: 'project',
      extra: { 'claude-code': { headers: { Authorization: `Bearer ${secret}`, 'X-Ok': '$KNOWN' }, allowedEnvVars: ['KNOWN'] } },
    });
    const bundle = { ...createBundle('claude-code'), hooks: [hook('hook-1'), hook('hook-2')] };
    const { files, names } = await rewrite(bundle, 'claude-code', 'env');
    expect(names).toHaveLength(2);
    const handlers = JSON.parse(String(files[0]!.content)).hooks.SessionStart.flatMap((group: any) => group.hooks);
    for (const handler of handlers) {
      const [, own, extra] = [handler, ...handler.allowedEnvVars.slice(1), undefined];
      expect(handler.headers).toEqual({ Authorization: `Bearer \${${own}}`, 'X-Ok': '$KNOWN' });
      expect(handler.allowedEnvVars).toEqual(['KNOWN', own]);
      expect(extra).toBeUndefined();
    }
  });

  it('covers settings and OAuth client secrets', async () => {
    const claude = { ...createBundle('claude-code'), extra: { 'claude-code': { settings: { env: { MY_KEY: 'set-secret', DEBUG: '1' }, model: 'opus' } } } };
    const settings = await rewrite(claude, 'claude-code', 'env');
    expect(JSON.parse(settings.text)).toEqual({ env: { DEBUG: '1' }, model: 'opus' });
    expect(settings.diagnostics.some((d) => d.level === 'warn' && d.message.includes('MY_KEY'))).toBe(true);

    const oauth = bundleOf('codex', { ...http('o', {}), oauth: { clientId: 'c', clientSecret: 'oauth-secret' } });
    expect((await rewrite(oauth, 'cursor', 'env')).text).toContain('"CLIENT_SECRET": "${env:MCP_O_OAUTH_CLIENT_SECRET}"');
    expect((await rewrite(oauth, 'windsurf', 'strip')).text).not.toMatch(/oauth-secret|oauthClientSecret/);
    const own = bundleOf('codex', { ...http('o', {}), oauth: { clientSecret: 'oauth-secret' }, extra: { codex: { oauth: { client_id: 'c', client_secret: 'oauth-secret' }, bearer_token_env_var: 'T' } } });
    const { text, diagnostics } = await rewrite(own, 'codex', 'env');
    expect(text).toContain('client_id = "c"');
    expect(text).toContain('bearer_token_env_var = "T"');
    expect(text).not.toContain('oauth-secret');
    expect(diagnostics.filter((d) => d.field === 'oauth')).toHaveLength(1);
  });
});

describe('merging into an existing file', () => {
  const source = { mcpServers: { api: { type: 'stdio', command: 'node', env: { NEW_KEY: 'new-secret' } } } };
  const old = { mcpServers: { api: { command: 'node', env: { NEW_KEY: 'old-secret', OLD_KEY: 'older-secret', REF: '${env:REF}' } }, mine: { command: 'x', env: { K: 'my-secret' } } } };
  const options = (secrets: SecretMode) => ({ from: 'claude-code', to: 'cursor', src: path.join(dir, 'src'), out: path.join(dir, 'out'), kinds: ['mcp' as const], secrets }) as const;

  beforeEach(async () => {
    await fs.mkdir(path.join(dir, 'src'));
    await fs.mkdir(path.join(dir, 'out/.cursor'), { recursive: true });
    await fs.writeFile(path.join(dir, 'src/.mcp.json'), JSON.stringify(source));
    await fs.writeFile(path.join(dir, 'out/.cursor/mcp.json'), JSON.stringify(old));
  });

  it.each<[SecretMode, RegExp | undefined, string]>([
    ['copy', /^these secrets of the existing file took the value of the source: mcpServers\.api\.env\.NEW_KEY$/, 'new-secret'],
    ['env', /: mcpServers\.api\.env\.OLD_KEY;/, '${env:NEW_KEY}'],
    ['strip', /: mcpServers\.api\.env\.NEW_KEY, mcpServers\.api\.env\.OLD_KEY;/, 'old-secret'],
  ])('%s says which old literals stay', async (mode, expected, value) => {
    const checked = await check({ ...options(mode), diff: true });
    // A reference in place of the user's own literal would destroy the only copy.
    if (mode === 'env') expect((await convert(options(mode))).targets[0]!.write!.conflicts).toEqual([expect.objectContaining({ message: expect.stringMatching(/only copy of these secrets.*: mcpServers\.api\.env\.NEW_KEY;.*--force/) })]);
    const result = await convert({ ...options(mode), force: mode === 'env' });
    const written = JSON.parse(await fs.readFile(path.join(dir, 'out/.cursor/mcp.json'), 'utf8'));
    expect(written.mcpServers.api.env.NEW_KEY).toBe(value);
    // Never deleted without being asked.
    expect(written.mcpServers.api.env.OLD_KEY).toBe('older-secret');
    for (const notes of [checked.targets[0]!.files[0]!.notes, result.targets[0]!.write!.written[0]!.notes]) {
      const text = (notes ?? []).join('\n');
      if (expected) expect(text).toMatch(expected);
      else expect(text).toBe('');
      expect(text).not.toMatch(/-secret\b/);
    }
    expect(JSON.stringify(checked.targets)).not.toMatch(/(?:old|older|new|my)-secret/);
  });

  it('is in sync with itself, but not with another mode', async () => {
    await convert({ ...options('env'), force: true });
    expect((await check(options('env'))).inSync).toBe(true);
    expect((await check(options('copy'))).inSync).toBe(false);
    // The note stays even when there is nothing to write.
    expect((await check(options('env'))).targets[0]!.files[0]!.notes?.join()).toContain('OLD_KEY');
  });

  it('finds old literals in TOML too', async () => {
    await fs.mkdir(path.join(dir, 'out/.codex'));
    await fs.writeFile(path.join(dir, 'out/.codex/config.toml'), '[mcp_servers.api]\ncommand = "node"\nenv = { NEW_KEY = "old-secret" }\n');
    const result = await convert({ ...options('env'), to: 'codex' });
    expect(result.targets[0]!.write!.written[0]!.notes?.join()).toContain('mcp_servers.api.env.NEW_KEY');
  });
});

describe('command line and config', () => {
  it('accepts the config key and lets the flag win', async () => {
    expect(validateConfig({ secrets: 'strip' })).toEqual({ secrets: 'strip' });
    expect(() => validateConfig({ secrets: 'hide' })).toThrow(/'secrets' must be one of: copy, env, strip/);
    const fixture = await prepareSecretFixture('claude-code');
    try {
      const config = path.join(fixture, '.harness-bridge.json');
      await fs.writeFile(config, JSON.stringify({ from: 'claude-code', to: 'cursor', kinds: ['mcp'], secrets: 'strip', src: '.', out: 'out' }));
      const names = /^API_KEY=$/m;
      const fromConfig = await runCliAsync(['convert', '--config', config, '--dry-run']);
      expect(fromConfig.stdout).toContain('--secrets strip');
      expect(fromConfig.stdout).not.toMatch(names);
      const report = path.join(dir, 'report.md');
      const flag = await runCliAsync(['convert', '--config', config, '--dry-run', '--secrets', 'env', '--report', report]);
      expect(flag.stdout).toMatch(names);
      expect(await fs.readFile(report, 'utf8')).toMatch(names);
      const json = await runCliAsync(['check', '--config', config, '--secrets', 'env', '--json']);
      expect(JSON.parse(json.stdout).targets[0].variables.map((v: { name: string }) => v.name)).toContain('API_KEY');
      const bad = await runCliAsync(['convert', '--config', config, '--secrets', 'hide']);
      expect(bad.status).toBe(2);
      expect(bad.stderr).toContain("Invalid --secrets 'hide'");
    } finally {
      await removeDir(fixture);
    }
  }, 30_000);
});

it.each<[string, string, string]>([
  ['API_KEY', 'sk-1', 'literal'],
  ['DEBUG', 'true', 'safe'],
  ['API_KEY', 'true', 'literal'],
  ['PIN', '123456', 'literal'],
  ['TOKEN', '${TOKEN}', 'safe'],
  ['TOKEN', 'Bearer ${env:TOKEN}', 'safe'],
  ['TOKEN', '{env:TOKEN}', 'safe'],
  ['TOKEN', '${{ secrets.TOKEN }}', 'safe'],
  ['TOKEN', '${TOKEN}suffix', 'mixed'],
  ['TOKEN', '$TOKEN', 'literal'],
])('classifies %s=%s as %s', (key, value, kind) => {
  expect(classifyValue(key, value).kind).toBe(kind);
});

it('reads a bare $NAME as a reference only for Gemini CLI', () => {
  expect(classifyValue('TOKEN', '$TOKEN', GEMINI_REFERENCE).kind).toBe('safe');
  expect(getAdapter('gemini-cli').id).toBe('gemini-cli');
});
