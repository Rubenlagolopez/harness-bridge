/** C-5: MCP fields shared by several harnesses, disabled servers and units. */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getAdapter, implementedAdapters, type Bundle, type Diagnostic, type HarnessId, type McpServer } from '../../src/index.js';
import { createBundle } from '../../src/adapters/common.js';
import { ALL, makeTempDir, removeDir, writePlan } from '../helpers.js';

let dir: string;
beforeEach(async () => {
  dir = await makeTempDir('hb-mcp-');
});
afterEach(async () => {
  await removeDir(dir);
});

async function readFiles(id: HarnessId, files: Record<string, string | object>, scope: 'project' | 'user' = 'project'): Promise<Bundle> {
  for (const [rel, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await fs.writeFile(path.join(dir, rel), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return getAdapter(id).read(dir, { scope, kinds: ALL });
}

function bundleOf(source: HarnessId, ...servers: Partial<McpServer>[]): Bundle {
  const base = { name: 'srv', scope: 'project' as const, transport: 'http' as const, url: 'https://example.com/mcp' };
  return { ...createBundle(source), mcpServers: servers.map((server) => ({ ...base, ...server })) };
}

function plan(bundle: Bundle, id: HarnessId, options?: Record<string, Record<string, unknown>>) {
  const { files, diagnostics } = getAdapter(id).plan(bundle, { kinds: ALL, options });
  const text = files.map((f) => String(f.content)).join('\n');
  const file = files.find((f) => /mcp|settings|opencode\.json|config\.toml/.test(f.path));
  const value = file === undefined ? {} : file.path.endsWith('.toml') ? parseToml(String(file.content)) : JSON.parse(String(file.content));
  const servers = value.mcpServers ?? value.mcp_servers ?? value.context_servers ?? value.mcp?.servers ?? value.mcp ?? {};
  return { text, diagnostics, entry: servers.srv as Record<string, any> | undefined };
}
const fields = (diagnostics: Diagnostic[]): (string | undefined)[] => diagnostics.filter((d) => d.kind === 'mcp').map((d) => d.field);

describe('OAuth settings', () => {
  const oauth = {
    clientId: 'client-1',
    clientSecret: 'hb-oauth-secret',
    scopes: ['read', 'write'],
    callbackPort: 8123,
    redirectUri: 'http://127.0.0.1:8123/cb',
    authServerMetadataUrl: 'https://auth.example.com/.well-known',
    resource: 'https://example.com',
  };

  it.each<[HarnessId, object, string[]]>([
    ['claude-code', { oauth: { clientId: 'client-1', callbackPort: 8123, authServerMetadataUrl: oauth.authServerMetadataUrl, scopes: 'read write' } }, ['clientSecret', 'redirectUri', 'resource']],
    ['codex', { oauth: { client_id: 'client-1', client_secret: 'hb-oauth-secret', callback_port: 8123, callback_url: oauth.redirectUri }, scopes: ['read', 'write'], oauth_resource: oauth.resource }, ['authServerMetadataUrl']],
    ['gemini-cli', { oauth: { clientId: 'client-1', clientSecret: 'hb-oauth-secret', redirectUri: oauth.redirectUri, scopes: ['read', 'write'] } }, ['authServerMetadataUrl', 'callbackPort', 'resource']],
    ['cursor', { auth: { CLIENT_ID: 'client-1', CLIENT_SECRET: 'hb-oauth-secret', scopes: ['read', 'write'] } }, ['authServerMetadataUrl', 'callbackPort', 'redirectUri', 'resource']],
    ['copilot', { oauthClientId: 'client-1' }, ['authServerMetadataUrl', 'callbackPort', 'clientSecret', 'redirectUri', 'resource', 'scopes']],
    ['windsurf', { oauthClientId: 'client-1', oauthClientSecret: 'hb-oauth-secret', oauthResource: oauth.resource, oauthScopes: ['read', 'write'] }, ['authServerMetadataUrl', 'callbackPort', 'redirectUri']],
    ['kiro', { oauth: { clientId: 'client-1', redirectUri: oauth.redirectUri }, oauthScopes: ['read', 'write'] }, ['authServerMetadataUrl', 'callbackPort', 'clientSecret', 'resource']],
    ['opencode', { oauth: { clientId: 'client-1', clientSecret: 'hb-oauth-secret', callbackPort: 8123, redirectUri: oauth.redirectUri, scope: 'read write' } }, ['auth_server_metadata_url', 'resource']],
    ['zed', {}, ['authServerMetadataUrl', 'callbackPort', 'clientId', 'clientSecret', 'redirectUri', 'resource', 'scopes']],
  ])('%s gets its own spelling and a diagnostic for the rest', (target, expected, lost) => {
    const source: HarnessId = target === 'codex' ? 'gemini-cli' : 'codex';
    const { entry, diagnostics } = plan(bundleOf(source, { oauth }), target);
    expect(entry).toMatchObject(expected);
    expect(fields(diagnostics).sort()).toEqual(lost.map((field) => `oauth.${field}`).sort());
    expect(JSON.stringify(diagnostics)).not.toContain('hb-oauth-secret');
  });

  it('reads every spelling into the same IR fields', async () => {
    const sources: [HarnessId, string, object | string][] = [
      ['claude-code', '.mcp.json', { mcpServers: { srv: { type: 'http', url: 'https://x', oauth: { clientId: 'c', scopes: 'a b' } } } }],
      ['opencode', 'opencode.json', { mcp: { srv: { type: 'remote', url: 'https://x', oauth: { clientId: 'c', scope: 'a b' } } } }],
      ['opencode', 'opencode.json', { mcp: { servers: { srv: { type: 'remote', url: 'https://x', oauth: { client_id: 'c', scope: 'a b' } } } } }],
      ['codex', '.codex/config.toml', '[mcp_servers.srv]\nurl = "https://x"\nscopes = ["a", "b"]\noauth = { client_id = "c" }\n'],
      ['cursor', '.cursor/mcp.json', { mcpServers: { srv: { url: 'https://x', auth: { CLIENT_ID: 'c', scopes: ['a', 'b'] } } } }],
      ['windsurf', '.devin/mcp_config.json', { mcpServers: { srv: { url: 'https://x', oauthClientId: 'c', oauthScopes: ['a', 'b'] } } }],
    ];
    for (const [id, file, content] of sources) {
      const bundle = await readFiles(id, { [file]: content });
      expect(bundle.mcpServers[0]?.oauth, id).toEqual({ clientId: 'c', scopes: ['a', 'b'] });
    }
  });

  it('does not write a Cursor auth block without the required CLIENT_ID', () => {
    const { entry, diagnostics } = plan(bundleOf('codex', { oauth: { scopes: ['a'] } }), 'cursor');
    expect(entry).not.toHaveProperty('auth');
    expect(fields(diagnostics)).toContain('oauth.scopes');
  });
});

describe('timeouts', () => {
  it.each<[HarnessId, object, string[]]>([
    ['codex', { startup_timeout_sec: 2.5, tool_timeout_sec: 40 }, []],
    ['grok', { startup_timeout_sec: 2.5, tool_timeout_sec: 40 }, []],
    ['kiro', { timeout: 2500, requestTimeout: 40000 }, []],
    ['claude-code', { timeout: 40000 }, ['startupTimeoutMs']],
    ['gemini-cli', { timeout: 40000 }, ['startupTimeoutMs']],
    ['opencode', { timeout: 40000 }, ['startupTimeoutMs']],
    ['roo-code', { timeout: 40 }, ['startupTimeoutMs']],
    ['zed', { timeout: 40 }, ['startupTimeoutMs']],
  ])('%s keeps the unit and the purpose of each limit', (target, expected, lost) => {
    const source: HarnessId = target === 'codex' ? 'grok' : 'codex';
    const { entry, diagnostics } = plan(bundleOf(source, { timeoutMs: 40000, startupTimeoutMs: 2500 }), target);
    expect(entry).toMatchObject(expected);
    expect(fields(diagnostics).filter((field) => field === 'startupTimeoutMs')).toEqual(lost);
  });

  it('maps both limits to the OpenCode V2 timeout object', () => {
    const { entry } = plan(bundleOf('codex', { timeoutMs: 40000, startupTimeoutMs: 2500 }), 'opencode', { opencode: { configVersion: 2 } });
    expect(entry?.timeout).toEqual({ startup: 2500, execution: 40000 });
  });

  it('never turns an OpenCode startup or catalog timeout into a tool-call limit', async () => {
    const bundle = await readFiles('opencode', {
      'opencode.json': { mcp: { servers: { srv: { type: 'remote', url: 'https://x', timeout: { startup: 5000, catalog: 7000 } } } } },
    });
    expect(bundle.mcpServers[0]).toMatchObject({ startupTimeoutMs: 5000 });
    expect(bundle.mcpServers[0]?.timeoutMs).toBeUndefined();
    const { entry, diagnostics } = plan(bundle, 'claude-code');
    expect(entry).not.toHaveProperty('timeout');
    expect(fields(diagnostics)).toEqual(expect.arrayContaining(['startupTimeoutMs', 'timeoutObject.catalog']));
  });

  it('keeps the Kiro connection timeout next to the request timeout', async () => {
    const bundle = await readFiles('kiro', {
      '.kiro/settings/mcp.json': { mcpServers: { srv: { url: 'https://x', timeout: 3000, requestTimeout: 0 } } },
    });
    expect(plan(bundle, 'kiro').entry).toMatchObject({ timeout: 3000, requestTimeout: 0 });
    // 0 means "no limit" in Kiro only; elsewhere it could mean "fail at once".
    const { entry, diagnostics } = plan(bundle, 'codex');
    expect(entry).toMatchObject({ startup_timeout_sec: 3 });
    expect(entry).not.toHaveProperty('tool_timeout_sec');
    expect(fields(diagnostics)).toContain('timeoutMs');
  });
});

describe('tool lists', () => {
  it('converts auto-approval between the harnesses that have it and never into a filter', () => {
    const source = bundleOf('roo-code', { autoApproveTools: ['search'] });
    expect(plan(source, 'cline').entry).toMatchObject({ autoApprove: ['search'] });
    expect(plan(source, 'kiro').entry).toMatchObject({ autoApprove: ['search'] });
    expect(plan(bundleOf('kiro', { autoApproveTools: ['search'] }), 'roo-code').entry).toMatchObject({ alwaysAllow: ['search'] });
    for (const target of ['codex', 'gemini-cli', 'copilot'] as const) {
      const { entry, diagnostics } = plan(source, target);
      expect(entry).not.toHaveProperty('enabled_tools');
      expect(entry).not.toHaveProperty('includeTools');
      if (target === 'copilot') expect(entry?.tools).toEqual(['*']);
      expect(fields(diagnostics)).toContain('autoApproveTools');
    }
  });

  it('does not pass the Kiro approve-everything wildcard on', () => {
    const { entry, diagnostics } = plan(bundleOf('kiro', { autoApproveTools: ['*', 'search'] }), 'cline');
    expect(entry?.autoApprove).toEqual(['search']);
    expect(fields(diagnostics)).toContain('autoApproveTools');
  });

  it.each<[HarnessId, 'includeTools' | 'excludeTools']>([
    ['kiro', 'includeTools'],
    ['roo-code', 'includeTools'],
    ['windsurf', 'includeTools'],
    ['copilot', 'excludeTools'],
  ])('%s: a list it cannot hold is diagnosed, not turned into the other kind', (target, field) => {
    const { entry, diagnostics } = plan(bundleOf('codex', { [field]: ['only-this'] }), target);
    expect(JSON.stringify(entry)).not.toContain('only-this');
    expect(diagnostics.some((d) => d.level === 'warn' && d.field === field)).toBe(true);
  });

  it('warns when an empty allow list would open every tool', () => {
    for (const target of ['codex', 'gemini-cli', 'claude-code', 'zed'] as const) {
      expect(fields(plan(bundleOf('copilot', { includeTools: [] }), target).diagnostics), target).toContain('includeTools');
    }
  });
});

it('maps the header helper command between Claude Code and Codex', () => {
  expect(plan(bundleOf('claude-code', { headersHelper: './token.sh' }), 'codex').entry).toMatchObject({ http_headers_helper: './token.sh' });
  expect(plan(bundleOf('codex', { headersHelper: './token.sh' }), 'claude-code').entry).toMatchObject({ headersHelper: './token.sh' });
  expect(fields(plan(bundleOf('codex', { headersHelper: './token.sh' }), 'cursor').diagnostics)).toContain('headersHelper');
});

it('says when a variable reference will not be expanded by the target', () => {
  const claude = bundleOf('claude-code', { headers: { Authorization: 'Bearer ${TOKEN}' } });
  for (const target of ['codex', 'cline', 'roo-code', 'zed'] as const) expect(fields(plan(claude, target).diagnostics), target).toContain('value');
  for (const target of ['copilot', 'cursor', 'gemini-cli', 'kiro'] as const) expect(fields(plan(claude, target).diagnostics), target).not.toContain('value');
  const gemini = bundleOf('gemini-cli', { headers: { 'X-Key': '$TOKEN' } });
  expect(fields(plan(gemini, 'claude-code').diagnostics)).toContain('value');
  expect(fields(plan(bundleOf('claude-code', { headers: { 'X-Key': 'pa$word' } }), 'gemini-cli').diagnostics)).not.toContain('value');
});

describe('disabled servers', () => {
  for (const adapter of implementedAdapters()) {
    it(`never come out enabled in ${adapter.id}`, async () => {
      const source: HarnessId = adapter.id === 'codex' ? 'kiro' : 'codex';
      const { files, diagnostics } = adapter.plan(bundleOf(source, { enabled: false }), { kinds: ['mcp'] });
      const text = files.map((f) => String(f.content)).join('\n');
      if (text.includes('srv')) {
        expect(text).toMatch(/"disabled": true|"enabled": false|enabled = false/);
      } else {
        expect(diagnostics).toContainEqual(expect.objectContaining({ level: 'warn', code: 'dropped', kind: 'mcp', item: 'srv' }));
      }
    });
  }

  const mcp = { mcpServers: { off: { command: 'node' }, on: { command: 'node' } } };

  it('reads the Claude Code list of rejected servers from both settings files', async () => {
    const bundle = await readFiles('claude-code', {
      '.mcp.json': mcp,
      '.claude/settings.local.json': { disabledMcpjsonServers: ['off'] },
    });
    expect(bundle.mcpServers.map((s) => [s.name, s.enabled])).toEqual([['off', false], ['on', undefined]]);
    expect(plan(bundle, 'kiro').text).toMatch(/"off": \{[^}]*"disabled": true/);
    // The local file is not converted, so the project copy must not start it either.
    expect(plan(bundle, 'claude-code').text).not.toContain('"off"');
  });

  it('keeps the server and the list in a Claude Code round trip', async () => {
    const settings = { disabledMcpjsonServers: ['off'] };
    const bundle = await readFiles('claude-code', { '.mcp.json': mcp, '.claude/settings.json': settings });
    const { files, diagnostics } = getAdapter('claude-code').plan(bundle, { kinds: ALL });
    await removeDir(dir);
    await writePlan(dir, files);
    expect(JSON.parse(await fs.readFile(path.join(dir, '.claude/settings.json'), 'utf8'))).toEqual(settings);
    expect(Object.keys(JSON.parse(await fs.readFile(path.join(dir, '.mcp.json'), 'utf8')).mcpServers)).toEqual(['off', 'on']);
    expect(diagnostics.filter((d) => d.kind === 'mcp')).toEqual([]);
    // Without the settings the list is not written, so the server cannot stay.
    const onlyMcp = getAdapter('claude-code').plan(bundle, { kinds: ['mcp'] });
    expect(String(onlyMcp.files[0]?.content)).not.toContain('"off"');
  });

  it.each([{ excluded: ['off'] }, { allowed: ['on'] }])('reads the Gemini CLI global lists %j', async (lists) => {
    const bundle = await readFiles('gemini-cli', { '.gemini/settings.json': { ...mcp, mcp: lists } });
    expect(bundle.mcpServers.map((s) => [s.name, s.enabled])).toEqual([['off', false], ['on', undefined]]);
    expect(plan(bundle, 'gemini-cli').text).toContain('"off"');
    expect(plan(bundle, 'copilot').text).not.toContain('"off"');
  });
});

it('keeps native spellings in same-harness round trips', async () => {
  const entry = { url: 'https://x', startup_timeout_ms: 45000, scopes: ['a'], oauth: { client_id: 'c', callback_url: 'http://127.0.0.1/cb' }, http_headers_helper: 'h' };
  const toml = `[mcp_servers.srv]\nurl = "https://x"\nstartup_timeout_ms = 45000\nscopes = ["a"]\nhttp_headers_helper = "h"\noauth = { client_id = "c", callback_url = "http://127.0.0.1/cb" }\n`;
  expect(plan(await readFiles('codex', { '.codex/config.toml': toml }), 'codex').entry).toEqual(entry);

  const cline = { mcpServers: { srv: { url: 'https://x', type: 'sse', disabled: true, autoApprove: [] } } };
  expect(plan(await readFiles('cline', { '.cline/data/settings/cline_mcp_settings.json': cline }, 'user'), 'cline').entry).toEqual(cline.mcpServers.srv);
});
