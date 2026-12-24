import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  deepMerge,
  maskPlannedContent,
  maskSecrets,
  parseJsonc,
  resolveOutputPath,
  writePlannedFiles,
} from '../../src/index.js';
import { makeTempDir, removeDir } from '../helpers.js';

describe('path confinement', () => {
  it('resolves normal relative paths inside the out dir', () => {
    const out = path.resolve('/tmp/hb-out');
    expect(resolveOutputPath(out, 'a/b/c.txt')).toBe(path.join(out, 'a', 'b', 'c.txt'));
    expect(resolveOutputPath(out, './a/./b.txt')).toBe(path.join(out, 'a', 'b.txt'));
  });

  it('refuses absolute paths, traversal, NUL bytes and empty paths', () => {
    const out = path.resolve('/tmp/hb-out');
    expect(() => resolveOutputPath(out, '../escape.txt')).toThrow(/escaping/);
    expect(() => resolveOutputPath(out, 'a/../../escape.txt')).toThrow(/escaping/);
    expect(() => resolveOutputPath(out, '/etc/passwd')).toThrow(/absolute/);
    expect(() => resolveOutputPath(out, 'C:\\Windows\\x')).toThrow(/absolute/);
    expect(() => resolveOutputPath(out, 'a\0b')).toThrow(/NUL/);
    expect(() => resolveOutputPath(out, '')).toThrow(/empty/);
  });
});

describe('deepMerge', () => {
  it('merges objects recursively and replaces arrays/primitives', () => {
    const existing = { a: 1, nested: { x: 1, y: 2 }, list: [1, 2], keep: true };
    const incoming = { a: 2, nested: { y: 3, z: 4 }, list: [9], added: 'yes' };
    expect(deepMerge(existing, incoming)).toEqual({
      a: 2,
      nested: { x: 1, y: 3, z: 4 },
      list: [9],
      keep: true,
      added: 'yes',
    });
    // inputs untouched
    expect(existing).toEqual({ a: 1, nested: { x: 1, y: 2 }, list: [1, 2], keep: true });
  });
});

describe('writePlannedFiles', () => {
  it('creates files, including nested directories', async () => {
    const out = await makeTempDir();
    try {
      const res = await writePlannedFiles(out, [
        { path: 'a.txt', content: 'hello\n' },
        { path: 'nested/b/c.json', content: '{"x":1}\n' },
      ]);
      expect(res.conflicts).toEqual([]);
      expect(res.errors).toEqual([]);
      expect(res.written.map((w) => w.action)).toEqual(['created', 'created']);
      expect(await fs.readFile(path.join(out, 'a.txt'), 'utf8')).toBe('hello\n');
      expect(await fs.readFile(path.join(out, 'nested/b/c.json'), 'utf8')).toBe('{"x":1}\n');
    } finally {
      await removeDir(out);
    }
  });

  it('refuses to overwrite existing files without force and writes nothing when there is a conflict', async () => {
    const out = await makeTempDir();
    try {
      await fs.writeFile(path.join(out, 'existing.txt'), 'old');
      const res = await writePlannedFiles(out, [
        { path: 'new.txt', content: 'new' },
        { path: 'existing.txt', content: 'overwrite' },
      ]);
      expect(res.conflicts).toHaveLength(1);
      expect(res.conflicts[0]?.path).toBe('existing.txt');
      expect(res.written).toEqual([]);
      expect(await fs.readFile(path.join(out, 'existing.txt'), 'utf8')).toBe('old');
      await expect(fs.access(path.join(out, 'new.txt'))).rejects.toThrow();
    } finally {
      await removeDir(out);
    }
  });

  it('overwrites existing files with force', async () => {
    const out = await makeTempDir();
    try {
      await fs.writeFile(path.join(out, 'existing.txt'), 'old');
      const res = await writePlannedFiles(out, [{ path: 'existing.txt', content: 'new' }], { force: true });
      expect(res.written).toEqual([{ path: 'existing.txt', action: 'overwritten' }]);
      expect(await fs.readFile(path.join(out, 'existing.txt'), 'utf8')).toBe('new');
    } finally {
      await removeDir(out);
    }
  });

  it('deep-merges JSON into an existing shared config and preserves unrelated keys', async () => {
    const out = await makeTempDir();
    try {
      await fs.writeFile(
        path.join(out, 'opencode.json'),
        JSON.stringify({ $schema: 'x', model: 'keep-me', permissions: [{ action: 'old', resource: '*', effect: 'allow' }] }),
      );
      const res = await writePlannedFiles(out, [
        {
          path: 'opencode.json',
          merge: 'json',
          content: JSON.stringify({ permissions: [{ action: 'new', resource: '*', effect: 'deny' }], mcp: { servers: { a: { type: 'local' } } } }),
        },
      ]);
      expect(res.written).toEqual([{ path: 'opencode.json', action: 'merged', notes: [expect.stringMatching(/list permissions was replaced.*1 of 1/)] }]);
      const merged = JSON.parse(await fs.readFile(path.join(out, 'opencode.json'), 'utf8'));
      expect(merged.$schema).toBe('x');
      expect(merged.model).toBe('keep-me');
      expect(merged.permissions).toEqual([{ action: 'new', resource: '*', effect: 'deny' }]);
      expect(merged.mcp.servers.a.type).toBe('local');
    } finally {
      await removeDir(out);
    }
  });

  it('deep-merges JSONC files containing comments and trailing commas', async () => {
    const out = await makeTempDir();
    try {
      await fs.writeFile(
        path.join(out, 'opencode.jsonc'),
        '{\n  // existing config\n  "$schema": "https://opencode.ai/config.json",\n  "mcp": { "servers": { "keep": { "type": "local", "command": ["x"] }, } },\n}\n',
      );
      const res = await writePlannedFiles(out, [
        { path: 'opencode.jsonc', merge: 'json', content: '{"mcp":{"servers":{"added":{"type":"remote","url":"https://x"}}}}' },
      ]);
      expect(res.written[0]?.action).toBe('merged');
      const text = await fs.readFile(path.join(out, 'opencode.jsonc'), 'utf8');
      const parsed = parseJsonc(text);
      expect(parsed.errors).toEqual([]);
      expect((parsed.value as any).$schema).toBe('https://opencode.ai/config.json');
      expect(Object.keys((parsed.value as any).mcp.servers).sort()).toEqual(['added', 'keep']);
    } finally {
      await removeDir(out);
    }
  });

  it('merges TOML into an existing shared config', async () => {
    const out = await makeTempDir();
    try {
      await fs.writeFile(path.join(out, 'config.toml'), 'model = "gpt"\n\n[mcp_servers.keep]\ncommand = "node"\n');
      const res = await writePlannedFiles(out, [
        {
          path: 'config.toml',
          merge: 'toml',
          content: 'model = "gpt-new"\n\n[mcp_servers.added]\ncommand = "bun"\n',
        },
      ]);
      expect(res.written[0]?.action).toBe('merged');
      const { parse } = await import('smol-toml');
      const parsed = parse(await fs.readFile(path.join(out, 'config.toml'), 'utf8')) as any;
      expect(parsed.model).toBe('gpt-new');
      expect(parsed.mcp_servers.keep.command).toBe('node');
      expect(parsed.mcp_servers.added.command).toBe('bun');
    } finally {
      await removeDir(out);
    }
  });

  it('reports a conflict when an existing shared JSON file is malformed, unless forced', async () => {
    const out = await makeTempDir();
    try {
      await fs.writeFile(path.join(out, 'opencode.json'), '{ broken');
      const res = await writePlannedFiles(out, [
        { path: 'opencode.json', merge: 'json', content: '{"a":1}' },
      ]);
      expect(res.conflicts).toHaveLength(1);
      expect(await fs.readFile(path.join(out, 'opencode.json'), 'utf8')).toBe('{ broken');
      const res2 = await writePlannedFiles(out, [{ path: 'opencode.json', merge: 'json', content: '{"a":1}' }], { force: true });
      expect(res2.written).toEqual([{ path: 'opencode.json', action: 'overwritten' }]);
      expect(JSON.parse(await fs.readFile(path.join(out, 'opencode.json'), 'utf8'))).toEqual({ a: 1 });
    } finally {
      await removeDir(out);
    }
  });

  it('appends markdown for merge: append-md', async () => {
    const out = await makeTempDir();
    try {
      await fs.writeFile(path.join(out, 'NOTES.md'), '# Existing\n');
      const res = await writePlannedFiles(out, [{ path: 'NOTES.md', merge: 'append-md', content: '## Added\n' }]);
      expect(res.written[0]?.action).toBe('appended');
      expect(await fs.readFile(path.join(out, 'NOTES.md'), 'utf8')).toBe('# Existing\n\n## Added\n');
    } finally {
      await removeDir(out);
    }
  });

  it('rejects duplicate planned paths and paths escaping the out dir', async () => {
    const out = await makeTempDir();
    try {
      await expect(
        writePlannedFiles(out, [
          { path: 'a.txt', content: '1' },
          { path: 'a.txt', content: '2' },
        ]),
      ).rejects.toThrow(/Duplicate/);
      await expect(writePlannedFiles(out, [{ path: '../escape.txt', content: 'x' }])).rejects.toThrow(/escaping/);
      await expect(fs.access(path.join(out, '..', 'escape.txt'))).rejects.toThrow();
    } finally {
      await removeDir(out);
    }
  });

  it('refuses to write through a symlink that escapes the out dir', async () => {
    const out = await makeTempDir();
    const outside = await makeTempDir('hb-outside-');
    try {
      await fs.symlink(outside, path.join(out, 'link'));
      const res = await writePlannedFiles(out, [{ path: 'link/evil.txt', content: 'nope' }]);
      expect(res.errors).toHaveLength(1);
      expect(res.errors[0]?.message).toMatch(/symlink|outside/i);
      await expect(fs.access(path.join(outside, 'evil.txt'))).rejects.toThrow();
    } finally {
      await removeDir(out);
      await removeDir(outside);
    }
  });

  it('accepts Uint8Array content', async () => {
    const out = await makeTempDir();
    try {
      const bytes = new Uint8Array([0, 1, 2, 255]);
      await writePlannedFiles(out, [{ path: 'bin/data.bin', content: bytes }]);
      const read = await fs.readFile(path.join(out, 'bin/data.bin'));
      expect([...read]).toEqual([0, 1, 2, 255]);
    } finally {
      await removeDir(out);
    }
  });
});

describe('secret masking', () => {
  it('masks env/headers object values and obvious secret keys recursively', () => {
    const input = {
      mcpServers: {
        a: {
          env: { API_KEY: 'sekret', CACHE_DIR: '/tmp' },
          headers: { Authorization: 'Bearer xyz' },
          timeoutMs: 1000,
        },
      },
      extra: { token: 'abc', nested: { client_secret: 's', keep: 'visible' } },
    };
    const masked = maskSecrets(input);
    expect(masked.mcpServers.a.env).toEqual({ API_KEY: '***', CACHE_DIR: '***' });
    expect(masked.mcpServers.a.headers).toEqual({ Authorization: '***' });
    expect(masked.mcpServers.a.timeoutMs).toBe(1000);
    expect((masked.extra as any).token).toBe('***');
    expect((masked.extra as any).nested.client_secret).toBe('***');
    expect((masked.extra as any).nested.keep).toBe('visible');
    // original not mutated
    expect(input.mcpServers.a.env.API_KEY).toBe('sekret');
  });

  it('masks planned JSON content for dry-run previews', () => {
    const content = JSON.stringify({ mcp: { servers: { x: { env: { TOKEN: 'top-secret' }, headers: { Auth: 'h' } } } } }, null, 2);
    const masked = maskPlannedContent(content) as string;
    expect(masked).not.toContain('top-secret');
    expect(masked).toContain('***');
    expect(JSON.parse(masked).mcp.servers.x.env.TOKEN).toBe('***');
    expect(maskPlannedContent('plain markdown')).toBe('plain markdown');
  });

  it('masks planned TOML content (env/headers and secret config keys)', () => {
    const content = [
      'model = "gpt-5"',
      '[mcp_servers.local]',
      'command = "node"',
      'env = { API_KEY = "toml-secret-env", CACHE_DIR = "/tmp" }',
      '[mcp_servers.remote]',
      'http_headers = { Authorization = "Bearer toml-secret-header" }',
      'api-key = "toml-secret-config"',
      '',
    ].join('\n');
    const masked = maskPlannedContent(content) as string;
    expect(masked).not.toContain('toml-secret-env');
    expect(masked).not.toContain('toml-secret-header');
    expect(masked).not.toContain('toml-secret-config');
    expect(masked).toContain('***');
  });

  it('masks planned YAML content (.aider.conf.yml api keys, .roomodes, nested values)', () => {
    const aider = [
      'model: sonnet',
      'api-key: yaml-secret-api-key',
      'openai-api-key: yaml-secret-openai-key',
      'read:',
      '  - CONVENTIONS.md',
      '',
    ].join('\n');
    const maskedAider = maskPlannedContent(aider) as string;
    expect(maskedAider).not.toContain('yaml-secret-api-key');
    expect(maskedAider).not.toContain('yaml-secret-openai-key');
    expect(maskedAider).toContain('***');
    expect(maskedAider).toContain('model: sonnet');

    const roomodes = [
      'customModes:',
      '  - slug: docs-writer',
      '    name: Docs Writer',
      '    description: Writes docs',
      '    apiKey: yaml-secret-roomodes-token',
      '    groups:',
      '      - read',
      '',
    ].join('\n');
    const maskedRoomodes = maskPlannedContent(roomodes) as string;
    expect(maskedRoomodes).not.toContain('yaml-secret-roomodes-token');
    // Non-secret fields survive the masking preview.
    expect(maskedRoomodes).toContain('docs-writer');
    expect(maskedRoomodes).toContain('read');
  });

  it('masks secrets in markdown YAML frontmatter', () => {
    const md = [
      '---',
      'description: Agent with scoped MCP',
      'mcp-servers:',
      '  custom:',
      '    type: local',
      '    command: node',
      '    env:',
      '      API_KEY: frontmatter-secret-env',
      'api-key: frontmatter-secret-key',
      '---',
      '',
      'Do the thing.',
      '',
    ].join('\n');
    const masked = maskPlannedContent(md) as string;
    expect(masked).not.toContain('frontmatter-secret-env');
    expect(masked).not.toContain('frontmatter-secret-key');
    expect(masked).toContain('Do the thing.');
    expect(masked).toContain('***');
  });

  it('leaves plain markdown/YAML-looking prose without secrets untouched', () => {
    const md = '# Title\n\nSome text with a colon: yes.\n';
    expect(maskPlannedContent(md)).toBe(md);
  });
});
