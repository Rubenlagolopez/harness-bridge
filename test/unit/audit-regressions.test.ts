import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  convert,
  fromCanonicalMatcher,
  getAdapter,
  readHarnessDetailed,
  toCanonicalMatcher,
  type Bundle,
} from '../../src/index.js';
import { fixtureDir, makeTempDir, removeDir, runCli } from '../helpers.js';

/** Regression tests added during the independent audit (docs/AUDIT.md). */

describe('audit regression: Copilot hooks', () => {
  const copilot = getAdapter('copilot');

  it('drops prompt hooks on events other than sessionStart with a diagnostic', () => {
    const bundle: Bundle = {
      source: 'claude-code',
      instructions: [],
      rules: [],
      skills: [],
      commands: [],
      agents: [],
      mcpServers: [],
      permissions: undefined,
      diagnostics: [],
      hooks: [
        { event: 'userPromptSubmit', type: 'prompt', prompt: 'Classify: {{ARGS}}', scope: 'project' },
        { event: 'sessionStart', type: 'prompt', prompt: 'Welcome', scope: 'project' },
      ],
    };
    const plan = copilot.plan(bundle, { kinds: ['hooks'] });
    const file = plan.files.find((f) => f.path === '.github/hooks/hooks.json');
    expect(file).toBeDefined();
    const parsed = JSON.parse(file!.content as string) as { hooks: Record<string, unknown[]> };
    expect(parsed.hooks.userPromptSubmitted).toBeUndefined();
    expect(parsed.hooks.sessionStart).toHaveLength(1);
    expect(parsed.hooks.sessionStart[0]).toMatchObject({ type: 'prompt', prompt: 'Welcome' });
    expect(
      plan.diagnostics.some(
        (d) => d.code === 'dropped' && d.kind === 'hooks' && d.item === 'userPromptSubmit' && /sessionStart/.test(d.message),
      ),
    ).toBe(true);
  });

  it('maps hook matchers to Copilot runtime tool names, not agent tool aliases', () => {
    expect(toCanonicalMatcher('copilot', 'edit|execute')).toBe('edit|bash');
    expect(toCanonicalMatcher('copilot', 'view')).toBe('read');
    expect(fromCanonicalMatcher('copilot', 'bash')).toBe('bash|powershell');
    expect(fromCanonicalMatcher('copilot', 'read')).toBe('view');
    expect(fromCanonicalMatcher('copilot', 'edit|write')).toBe('edit|apply_patch|create');
    // Round-trips through canonical form.
    expect(toCanonicalMatcher('copilot', fromCanonicalMatcher('copilot', 'edit|write'))).toBe('edit|write');
    expect(toCanonicalMatcher('copilot', fromCanonicalMatcher('copilot', 'bash|grep'))).toBe('bash|grep');
    // Unknown matchers (notification types etc.) pass through untouched.
    expect(toCanonicalMatcher('copilot', 'permission_prompt')).toBe('permission_prompt');
  });
});

describe('audit regression: matcher dedupe', () => {
  it('dedupes canonical tools that collapse onto the same target token', () => {
    // Cursor maps both edit and write onto the `Write` hook tool family.
    expect(fromCanonicalMatcher('cursor', 'edit|write')).toBe('Write');
    expect(toCanonicalMatcher('cursor', 'Write|Write')).toBe('write');
  });
});

describe('audit regression: Claude Code permissions', () => {
  it('drops canonical rules with no Claude Code equivalent instead of emitting invalid rules', () => {
    const claude = getAdapter('claude-code');
    const bundle: Bundle = {
      source: 'opencode',
      instructions: [],
      rules: [],
      skills: [],
      commands: [],
      agents: [],
      mcpServers: [],
      hooks: [],
      diagnostics: [],
      permissions: {
        allow: ['*', 'bash(git status *)'],
        ask: ['external_directory(*)', 'read(*.env)'],
        deny: ['bash(git push *)'],
      },
    };
    const plan = claude.plan(bundle, { kinds: ['permissions'] });
    const file = plan.files.find((f) => f.path === '.claude/settings.json');
    expect(file).toBeDefined();
    const settings = JSON.parse(file!.content as string) as { permissions: Record<string, string[]> };
    expect(settings.permissions.allow).toEqual(['Bash(git status *)']);
    expect(settings.permissions.ask).toEqual(['Read(*.env)']);
    expect(settings.permissions.deny).toEqual(['Bash(git push *)']);
    const dropped = plan.diagnostics.filter((d) => d.kind === 'permissions' && d.code === 'dropped');
    expect(dropped.map((d) => d.item).sort()).toEqual(['*', 'external_directory(*)']);
  });
});

describe('audit regression: missing source directory', () => {
  it('rejects a nonexistent --src instead of reporting an empty successful conversion', async () => {
    const missing = path.join('/tmp', 'harness-bridge-does-not-exist-audit');
    await expect(
      convert({ from: 'claude-code', to: 'opencode', src: missing, dryRun: true }),
    ).rejects.toThrow(/does not exist or is not a directory/);
    await expect(readHarnessDetailed('claude-code', { src: missing })).rejects.toThrow(/does not exist/);

    const cli = runCli(['convert', '--from', 'claude-code', '--to', 'opencode', '--src', missing, '--dry-run']);
    expect(cli.status).toBe(1);
    expect(cli.stdout + cli.stderr).toMatch(/does not exist or is not a directory/);
  });
});

describe('audit regression: hook script references', () => {
  it('warns when a converted hook command references a script file that is not copied', async () => {
    const out = await makeTempDir('hb-audit-scripts-');
    try {
      const result = await convert({
        from: 'claude-code',
        to: 'cursor',
        src: fixtureDir('claude-code'),
        out,
        kinds: ['hooks'],
      });
      const diags = result.targets[0]!.diagnostics;
      const lint = diags.find((d) => d.kind === 'hooks' && d.message.includes('.claude/hooks/lint.sh'));
      expect(lint).toBeDefined();
      expect(lint!.code).toBe('lossy');
      expect(lint!.message).toMatch(/not copied/);
      // Same source -> same target does not warn (the script is still in place).
      const same = await convert({
        from: 'claude-code',
        to: 'claude-code',
        src: fixtureDir('claude-code'),
        out: await makeTempDir('hb-audit-scripts-same-'),
        kinds: ['hooks'],
      });
      expect(same.targets[0]!.diagnostics.some((d) => d.message.includes('not copied'))).toBe(false);
    } finally {
      await removeDir(out);
    }
  });

  it('fixture hook scripts exist for the reference above', async () => {
    await fs.access(path.join(fixtureDir('claude-code'), '.claude/hooks/lint.sh'));
  });
});
