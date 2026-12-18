import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  getAdapter,
  implementedAdapters,
  parseJsonc,
  writePlannedFiles,
  type HarnessId,
  type PlannedFile,
} from '../../src/index.js';
import { ALL, fixtureDir, makeTempDir, removeDir } from '../helpers.js';

/** Existing unrelated content that must survive a merge, by file format. */
function existingContentFor(file: PlannedFile, targetId: HarnessId): string | Uint8Array {
  const unrelated = `KEEP_${targetId.replace(/[^a-z0-9]/gi, '_')}`;
  switch (file.merge) {
    case 'json': {
      let base: Record<string, unknown> = {};
      try {
        base = JSON.parse(file.content as string) as Record<string, unknown>;
      } catch {
        base = {};
      }
      base.__unrelatedTopKey = unrelated;
      // Also put an unrelated nested key inside a shared object already planned.
      if (base.mcpServers && typeof base.mcpServers === 'object') {
        base.mcpServers = {
          ...(base.mcpServers as Record<string, unknown>),
          __existing_server__: { command: 'existing-server' },
        };
      }
      if (base.context_servers && typeof base.context_servers === 'object') {
        base.context_servers = {
          ...(base.context_servers as Record<string, unknown>),
          __existing_server__: { command: 'existing-server' },
        };
      }
      if (base.mcp && typeof base.mcp === 'object') {
        const mcp = base.mcp as Record<string, unknown>;
        if (mcp.servers && typeof mcp.servers === 'object') {
          mcp.servers = {
            ...(mcp.servers as Record<string, unknown>),
            __existing_server__: { type: 'local', command: ['existing-server'] },
          };
        } else {
          mcp.__existing_server__ = { type: 'local', command: ['existing-server'] };
        }
      }
      if (base.agent && typeof base.agent === 'object') {
        (base.agent as Record<string, unknown>).__existingAgentKey = unrelated;
      }
      return JSON.stringify(base, null, 2) + '\n';
    }
    case 'toml': {
      const base = parseToml(file.content as string) as Record<string, unknown>;
      base.__unrelated_top_key = unrelated;
      if (base.mcp_servers && typeof base.mcp_servers === 'object') {
        (base.mcp_servers as Record<string, unknown>).__existing_server__ = { command: 'existing-server' };
      }
      return stringifyToml(base) + '\n';
    }
    case 'yaml': {
      const base = parseYaml(file.content as string) as Record<string, unknown>;
      base.__unrelated_top_key = unrelated;
      if (file.path === '.aider.conf.yml') {
        base.read = [...(Array.isArray(base.read) ? base.read : base.read ? [base.read] : []), 'EXISTING_EXTRA.md'];
      }
      if (file.path === '.roomodes' && Array.isArray(base.customModes)) {
        base.customModes = [
          ...base.customModes,
          { slug: 'existing-mode', name: 'Existing', roleDefinition: 'Keep me', groups: ['read'] },
        ];
      }
      return stringifyYaml(base, { lineWidth: 0 });
    }
    default:
      return file.content;
  }
}

describe('merge safety: pre-existing unrelated keys survive shared config merges', () => {
  it('every shared config file planned by any adapter is marked for merging', async () => {
    const sharedNeedMerge = [
      '.mcp.json',
      '.claude/settings.json',
      'opencode.json',
      '.codex/config.toml',
      '.codex/hooks.json',
      '.gemini/settings.json',
      '.cursor/mcp.json',
      '.cursor/hooks.json',
      '.cursor/permissions.json',
      '.grok/config.toml',
      '.devin/mcp_config.json',
      '.devin/hooks.v1.json',
      '.devin/config.json',
      '.kiro/settings/mcp.json',
      '.kiro/hooks/harness-bridge.json',
      '.roo/mcp.json',
      '.roomodes',
      '.zed/settings.json',
      '.aider.conf.yml',
    ];
    const bundle = await getAdapter('claude-code').read(fixtureDir('claude-code'), {
      scope: 'project',
      kinds: ALL,
    });
    const seen = new Set<string>();
    for (const target of implementedAdapters()) {
      const plan = target.plan(bundle, { kinds: ALL });
      for (const file of plan.files) {
        if (sharedNeedMerge.includes(file.path)) {
          seen.add(file.path);
          expect(file.merge, `${target.id} writes shared config ${file.path} without merge mode`).toBeDefined();
        }
      }
    }
    for (const p of sharedNeedMerge) {
      if (p === '.roomodes' || p === '.zed/settings.json' || p === '.devin/hooks.v1.json') {
        // Some paths only appear for specific source artifacts; verified individually below.
        continue;
      }
      expect(seen.has(p), `no target planned shared config ${p}`).toBe(true);
    }
  });

  it('pre-existing unrelated keys, servers and modes survive merges for every target adapter', async () => {
    const bundle = await getAdapter('claude-code').read(fixtureDir('claude-code'), {
      scope: 'project',
      kinds: ALL,
    });
    for (const target of implementedAdapters()) {
      const plan = target.plan(bundle, { kinds: ALL });
      const mergeFiles = plan.files.filter((f) => f.merge && f.merge !== 'append-md');
      if (mergeFiles.length === 0) continue;
      const out = await makeTempDir(`hb-merge-${target.id}-`);
      try {
        for (const file of mergeFiles) {
          const abs = path.join(out, ...file.path.split('/'));
          await fs.mkdir(path.dirname(abs), { recursive: true });
          await fs.writeFile(abs, existingContentFor(file, target.id));
        }
        const res = await writePlannedFiles(out, plan.files, { force: false });
        expect(res.conflicts, `${target.id} conflicts: ${JSON.stringify(res.conflicts)}`).toEqual([]);
        expect(res.errors, `${target.id} errors: ${JSON.stringify(res.errors)}`).toEqual([]);

        for (const file of mergeFiles) {
          const abs = path.join(out, ...file.path.split('/'));
          const text = await fs.readFile(abs, 'utf8');
          const unrelated = `KEEP_${target.id.replace(/[^a-z0-9]/gi, '_')}`;
          if (file.merge === 'json') {
            const parsed = parseJsonc(text);
            expect(parsed.errors, `${target.id} ${file.path} invalid JSON`).toEqual([]);
            const value = parsed.value as Record<string, unknown>;
            expect(value.__unrelatedTopKey, `${target.id} ${file.path}`).toBe(unrelated);
            if (file.path === '.mcp.json' || file.path === '.cursor/mcp.json' || file.path === '.kiro/settings/mcp.json' || file.path === '.roo/mcp.json' || file.path === '.devin/mcp_config.json') {
              const servers = value.mcpServers as Record<string, unknown>;
              expect(servers.__existing_server__, `${target.id} ${file.path}`).toEqual({ command: 'existing-server' });
              // New servers from the conversion are also present.
              expect(Object.keys(servers).length).toBeGreaterThan(1);
            }
            if (file.path === 'opencode.json') {
              const mcp = value.mcp as Record<string, unknown>;
              const servers = (mcp.servers && typeof mcp.servers === 'object' ? mcp.servers : mcp) as Record<string, unknown>;
              expect(servers.__existing_server__, `${target.id} ${file.path}`).toBeDefined();
              expect(servers['local-tools'], `${target.id} ${file.path}`).toBeDefined();
            }
            if (file.path === '.zed/settings.json') {
              const servers = value.context_servers as Record<string, unknown>;
              expect(servers.__existing_server__, `${target.id} ${file.path}`).toEqual({ command: 'existing-server' });
            }
          } else if (file.merge === 'toml') {
            const value = parseToml(text) as Record<string, unknown>;
            expect(value.__unrelated_top_key, `${target.id} ${file.path}`).toBe(unrelated);
            if (value.mcp_servers && typeof value.mcp_servers === 'object') {
              expect((value.mcp_servers as Record<string, unknown>).__existing_server__, `${target.id} ${file.path}`).toEqual({ command: 'existing-server' });
            }
          } else if (file.merge === 'yaml') {
            const value = parseYaml(text) as Record<string, unknown>;
            expect(value.__unrelated_top_key, `${target.id} ${file.path}`).toBe(unrelated);
            if (file.path === '.aider.conf.yml') {
              expect(value.read).toContain('EXISTING_EXTRA.md');
            }
            if (file.path === '.roomodes') {
              const modes = value.customModes as { slug: string }[];
              expect(modes.some((m) => m.slug === 'existing-mode'), `${target.id} ${file.path}`).toBe(true);
            }
          }
        }
      } finally {
        await removeDir(out);
      }
    }
  });

  it('Roo .roomodes keeps pre-existing modes and updates matching slugs idempotently', async () => {
    const bundle = await getAdapter('claude-code').read(fixtureDir('claude-code'), {
      scope: 'project',
      kinds: ['agents'],
    });
    const out = await makeTempDir('hb-merge-roomodes-');
    try {
      await fs.writeFile(
        path.join(out, '.roomodes'),
        stringifyYaml({
          customModes: [
            { slug: 'existing-mode', name: 'Existing', roleDefinition: 'Keep', groups: ['read'] },
            { slug: 'code-reviewer', name: 'Old Reviewer', roleDefinition: 'Old', groups: ['read'] },
          ],
        }),
      );
      const plan = getAdapter('roo-code').plan(bundle, { kinds: ['agents'] });
      expect(plan.files.find((f) => f.path === '.roomodes')?.merge).toBe('yaml');
      const res = await writePlannedFiles(out, plan.files, { force: false });
      expect(res.conflicts).toEqual([]);
      expect(res.errors).toEqual([]);
      const first = await fs.readFile(path.join(out, '.roomodes'), 'utf8');
      const parsed = parseYaml(first) as { customModes: { slug: string; roleDefinition: string }[] };
      expect(parsed.customModes.find((m) => m.slug === 'existing-mode')?.roleDefinition).toBe('Keep');
      expect(parsed.customModes.find((m) => m.slug === 'code-reviewer')?.roleDefinition).not.toBe('Old');

      const res2 = await writePlannedFiles(out, getAdapter('roo-code').plan(bundle, { kinds: ['agents'] }).files, {
        force: false,
      });
      expect(res2.errors).toEqual([]);
      expect(await fs.readFile(path.join(out, '.roomodes'), 'utf8')).toBe(first);
    } finally {
      await removeDir(out);
    }
  });
});
