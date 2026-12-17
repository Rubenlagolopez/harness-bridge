import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  listAdapters,
  resolveOutputPath,
  writePlannedFiles,
  type Bundle,
} from '../../src/index.js';
import { ALL, listFilesRel, makeTempDir, removeDir } from '../helpers.js';

const NASTY_NAMES = [
  '../escape',
  '../../etc/passwd',
  '/abs/path',
  'C:\\windows\\evil',
  'C:/drive/evil',
  'a/b/c',
  'café ☕ 日本語',
  'with spaces',
  'x'.repeat(300),
  'very-long-' + 'y'.repeat(250),
  '..',
  '.',
  'nul\0byte',
];

function nastyBundle(): Bundle {
  const instructions = NASTY_NAMES.map((name) => ({
    name,
    scope: 'project' as const,
    dir: '',
    body: `Instruction body for ${name.replace(/\0/g, '')}\n`,
  }));
  const rules = NASTY_NAMES.map((name) => ({
    name,
    scope: 'project' as const,
    description: `Rule ${name.replace(/\0/g, '')}`,
    activation: 'glob' as const,
    globs: ['src/**/*.ts'],
    body: `Rule body ${name.replace(/\0/g, '')}`,
  }));
  const skills = NASTY_NAMES.map((name) => ({
    name,
    scope: 'project' as const,
    description: `Skill ${name.replace(/\0/g, '')}`,
    body: `Skill body ${name.replace(/\0/g, '')}`,
    files: [
      { path: '../escape.txt', content: new TextEncoder().encode('bad') },
      { path: '/abs.txt', content: new TextEncoder().encode('bad') },
      { path: 'a\\b.txt', content: new TextEncoder().encode('bad') },
      { path: 'C:/drive.txt', content: new TextEncoder().encode('bad') },
      { path: 'nested/../../escape.txt', content: new TextEncoder().encode('bad') },
      { path: 'z'.repeat(300) + '.txt', content: new TextEncoder().encode('bad') },
      { path: 'scripts/ok.sh', content: new TextEncoder().encode('#!/bin/sh\necho ok\n') },
      { path: 'assets/data.bin', content: new Uint8Array([0, 1, 2, 255, 254]) },
    ],
  }));
  const commands = NASTY_NAMES.map((name) => ({
    name,
    scope: 'project' as const,
    description: `CMD ${name.replace(/\0/g, '')}`,
    body: 'Run {{ARGS}}',
  }));
  const agents = NASTY_NAMES.map((name) => ({
    name,
    scope: 'project' as const,
    description: `Agent ${name.replace(/\0/g, '')}`,
    body: 'Do the thing.',
  }));
  const mcpServers = NASTY_NAMES.flatMap((name) => [
    {
      name,
      scope: 'project' as const,
      transport: 'stdio' as const,
      command: 'node',
      args: ['server.js'],
      env: { API_KEY: 'x' },
    },
    {
      name: `${name} http`,
      scope: 'project' as const,
      transport: 'http' as const,
      url: 'https://example.com/mcp',
      headers: { Authorization: 'Bearer x' },
    },
  ]);
  return {
    source: 'agents-md',
    instructions,
    rules,
    skills,
    commands,
    agents,
    mcpServers,
    hooks: [
      {
        event: 'preToolUse',
        matcher: 'bash',
        type: 'command',
        command: 'echo check',
        scope: 'project',
      },
    ],
    permissions: { allow: ['bash(npm run *)'], ask: [], deny: ['read(./secret)'] },
    diagnostics: [],
  };
}

function assertSafePlannedPath(p: string): void {
  expect(p.length).toBeGreaterThan(0);
  expect(p.startsWith('/')).toBe(false);
  expect(p.includes('\\')).toBe(false);
  expect(p.includes('\0')).toBe(false);
  const segs = p.split('/');
  for (const seg of segs) {
    expect(seg).not.toBe('');
    expect(seg).not.toBe('.');
    expect(seg).not.toBe('..');
    expect(Buffer.byteLength(seg, 'utf8')).toBeLessThanOrEqual(255);
  }
}

describe('adversarial path safety across all adapters', () => {
  for (const adapter of listAdapters()) {
    it(`${adapter.id}: malicious location hints in extra cannot escape --out`, async () => {
      const extraFor = (fields: Record<string, unknown>) => ({ [adapter.id]: fields });
      const bundle: Bundle = {
        source: 'claude-code',
        instructions: [
          {
            name: 'root',
            scope: 'project',
            dir: '',
            body: '# Instructions\n',
            extra: extraFor({ file: '../../evil-instructions.md' }),
          },
        ],
        rules: [
          {
            name: 'rule',
            scope: 'project',
            description: 'Rule',
            activation: 'always',
            body: 'Rule body',
            extra: extraFor({ file: '../../evil-rule.md' }),
          },
        ],
        skills: [
          {
            name: 'evil-skill',
            scope: 'project',
            description: 'Evil skill',
            body: 'Do it.',
            files: [{ path: 'scripts/ok.sh', content: new TextEncoder().encode('echo ok\n') }],
            extra: extraFor({ dirName: '../../evil', file: '../../evil-skill.md' }),
          },
        ],
        commands: [
          {
            name: 'evil-command',
            scope: 'project',
            description: 'Evil command',
            body: 'Run {{ARGS}}',
            extra: extraFor({ file: '../../evil-command.md' }),
          },
        ],
        agents: [
          {
            name: 'evil-agent',
            scope: 'project',
            description: 'Evil agent',
            body: 'Act.',
            extra: extraFor({
              fileName: '../../evil-agent',
              slug: '../../evil-agent',
              profileId: '../../evil-agent',
              file: '../../evil-agent.md',
            }),
          },
        ],
        mcpServers: [],
        hooks: [
          {
            event: 'preToolUse',
            matcher: 'bash',
            type: 'command',
            command: 'echo hi',
            scope: 'project',
            extra: extraFor({ file: '../../evil-hooks.json', fileName: '../../evil-hooks.json' }),
          },
        ],
        diagnostics: [],
      };
      const plan = adapter.plan(bundle, { kinds: ALL });
      expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
      for (const file of plan.files) assertSafePlannedPath(file.path);
      const out = await makeTempDir(`hb-hints-${adapter.id}-`);
      try {
        const res = await writePlannedFiles(out, plan.files, { force: true });
        expect(res.conflicts).toEqual([]);
        expect(res.errors).toEqual([]);
        expect(await listFilesRel(out)).toEqual(plan.files.map((f) => f.path).sort());
      } finally {
        await removeDir(out);
      }
    });

    it(`${adapter.id}: nasty item names and supporting paths stay confined to --out`, async () => {
      const bundle = nastyBundle();
      const plan = adapter.plan(bundle, { kinds: ALL });
      expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
      for (const file of plan.files) {
        assertSafePlannedPath(file.path);
      }
      const out = await makeTempDir(`hb-path-${adapter.id}-`);
      const sibling = `${out}-sibling`;
      try {
        for (const file of plan.files) {
          const resolved = resolveOutputPath(out, file.path);
          expect(resolved === out || resolved.startsWith(out + path.sep)).toBe(true);
        }
        const res = await writePlannedFiles(out, plan.files, { force: true });
        expect(res.conflicts).toEqual([]);
        expect(res.errors).toEqual([]);
        expect(res.written.map((w) => w.path).sort()).toEqual(plan.files.map((f) => f.path).sort());
        const onDisk = await listFilesRel(out);
        expect(onDisk).toEqual(res.written.map((w) => w.path).sort());
        await expect(fs.access(sibling)).rejects.toThrow();
        // Binary supporting files are preserved byte-exact for adapters that write skills.
        for (const file of plan.files) {
          if (file.path.endsWith('/assets/data.bin') && file.content instanceof Uint8Array) {
            const read = await fs.readFile(path.join(out, ...file.path.split('/')));
            expect([...read]).toEqual([0, 1, 2, 255, 254]);
          }
        }
      } finally {
        await removeDir(out);
      }
    });
  }
});
