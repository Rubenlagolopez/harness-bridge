import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { writePlannedFiles } from '../../../src/index.js';
import { aiderAdapter } from '../../../src/adapters/aider.js';
import { ALL, fixtureDir, makeTempDir, readFixture, removeDir } from '../../helpers.js';

describe('aider adapter — read', () => {
  it('reads CONVENTIONS.md and the .aider.conf.yml read list as instructions', async () => {
    const b = await readFixture('aider');
    expect(b.diagnostics).toEqual([]);
    expect(b.instructions.map((i) => i.name)).toEqual(['conventions-md', 'docs-style-md']);
    expect(b.instructions.map((i) => i.dir)).toEqual(['', 'docs']);
    expect(b.instructions[0]?.body).toContain('Prefer httpx over requests');
    expect(b.instructions[0]?.extra?.['aider']).toEqual({ file: 'CONVENTIONS.md' });
    expect(b.instructions[1]?.body).toContain('Use sentence case for headings');
    expect(b.instructions[1]?.extra?.['aider']).toEqual({ file: 'docs/STYLE.md' });
    expect(b.extra?.['aider']).toEqual({
      config: {
        model: 'sonnet',
        architect: true,
        'edit-format': 'diff',
        'auto-lint': true,
        'lint-cmd': ['python: ruff check'],
        'test-cmd': 'pytest',
        'auto-test': false,
        'yes-always': false,
        gitignore: true,
        'auto-commits': true,
        'show-diffs': false,
      },
    });
  });

  it('reads CONVENTIONS.md without a config and supports inline/string read lists', async () => {
    const dir = await makeTempDir();
    try {
      await fs.writeFile(path.join(dir, 'CONVENTIONS.md'), 'Conventions only\n');
      const b = await aiderAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.instructions.map((i) => i.name)).toEqual(['conventions-md']);
      expect(b.extra).toBeUndefined();

      await fs.writeFile(path.join(dir, '.aider.conf.yml'), 'read: EXTRA.md\nmodel: haiku\n');
      await fs.writeFile(path.join(dir, 'EXTRA.md'), 'Extra context\n');
      const b2 = await aiderAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b2.instructions.map((i) => i.name)).toEqual(['conventions-md', 'extra-md']);
      expect(b2.extra?.['aider']?.config).toEqual({ model: 'haiku' });

      await fs.writeFile(path.join(dir, '.aider.conf.yml'), 'read: [CONVENTIONS.md, EXTRA.md]\n');
      const b3 = await aiderAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b3.instructions.map((i) => i.name)).toEqual(['conventions-md', 'extra-md']);
    } finally {
      await removeDir(dir);
    }
  });

  it('tolerates malformed YAML config, bad read entries, missing/outside files and still reads CONVENTIONS.md', async () => {
    const dir = await makeTempDir();
    try {
      await fs.writeFile(path.join(dir, 'CONVENTIONS.md'), 'Conventions\n');
      await fs.writeFile(path.join(dir, '.aider.conf.yml'), 'read: [unclosed\n');
      const b = await aiderAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.diagnostics.some((d) => d.code === 'parse-error' && d.kind === 'instructions')).toBe(true);
      expect(b.instructions.map((i) => i.name)).toEqual(['conventions-md']);

      await fs.writeFile(
        path.join(dir, '.aider.conf.yml'),
        'read:\n  - CONVENTIONS.md\n  - missing.md\n  - /etc/passwd\n  - https://example.com/rules.md\n  - 42\n',
      );
      const b2 = await aiderAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b2.instructions.map((i) => i.name)).toEqual(['conventions-md']);
      expect(b2.diagnostics.filter((d) => d.code === 'unverified').length).toBeGreaterThanOrEqual(3);
      expect(b2.diagnostics.some((d) => d.code === 'parse-error')).toBe(true);
      expect(b2.diagnostics.every((d) => d.level === 'warn')).toBe(true);

      await fs.writeFile(path.join(dir, '.aider.conf.yml'), 'read: 42\n');
      const b3 = await aiderAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b3.diagnostics.some((d) => d.code === 'parse-error')).toBe(true);
    } finally {
      await removeDir(dir);
    }
  });

  it('reads user-scope CONVENTIONS.md and ~/.aider.conf.yml', async () => {
    const home = await makeTempDir();
    try {
      await fs.writeFile(path.join(home, 'CONVENTIONS.md'), 'Global conventions\n');
      await fs.writeFile(path.join(home, '.aider.conf.yml'), 'read: [CONVENTIONS.md]\nmodel: sonnet\n');
      const b = await aiderAdapter.read(home, { scope: 'user', kinds: ALL });
      expect(b.instructions[0]).toMatchObject({ scope: 'user', body: 'Global conventions\n' });
      expect(b.extra?.['aider']?.config).toEqual({ model: 'sonnet' });
    } finally {
      await removeDir(home);
    }
  });

  it('detects Aider projects', async () => {
    expect(await aiderAdapter.detect(fixtureDir('aider'))).toBe(true);
    expect(await aiderAdapter.detect(fixtureDir('claude-code'))).toBe(false);
    const empty = await makeTempDir();
    try {
      expect(await aiderAdapter.detect(empty)).toBe(false);
    } finally {
      await removeDir(empty);
    }
  });
});

describe('aider adapter — plan', () => {
  it('round-trips the fixture and emits YAML-mergeable .aider.conf.yml with extras', async () => {
    const b = await readFixture('aider');
    const plan = aiderAdapter.plan(b, { kinds: ALL });
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    expect(plan.files.map((f) => f.path).sort()).toEqual([
      '.aider.conf.yml',
      'CONVENTIONS.md',
      'docs/STYLE.md',
    ]);
    const configFile = plan.files.find((f) => f.path === '.aider.conf.yml')!;
    expect(configFile.merge).toBe('yaml');
    const config = parseYaml(configFile.content as string) as Record<string, unknown>;
    expect(config.read).toEqual(['CONVENTIONS.md', 'docs/STYLE.md']);
    expect(config.model).toBe('sonnet');
    expect(config['lint-cmd']).toEqual(['python: ruff check']);
    expect(config.architect).toBe(true);
    expect(plan.files.find((f) => f.path === 'CONVENTIONS.md')?.content).toContain('Prefer httpx');
  });

  it('deep-merges .aider.conf.yml preserving existing keys and unioning the read list', async () => {
    const b = await readFixture('aider');
    const plan = aiderAdapter.plan(b, { kinds: ['instructions'] });
    const out = await makeTempDir();
    try {
      await fs.writeFile(
        path.join(out, '.aider.conf.yml'),
        'model: haiku\nread: [EXISTING.md]\ncustom-key: keep-me\n',
      );
      const res = await writePlannedFiles(out, plan.files, { force: false });
      expect(res.conflicts).toEqual([]);
      expect(res.errors).toEqual([]);
      expect(res.written.find((w) => w.path === '.aider.conf.yml')?.action).toBe('merged');
      const merged = parseYaml(await fs.readFile(path.join(out, '.aider.conf.yml'), 'utf8')) as Record<string, unknown>;
      expect(merged['custom-key']).toBe('keep-me');
      expect(merged.model).toBe('sonnet');
      expect(merged.read).toEqual(['EXISTING.md', 'CONVENTIONS.md', 'docs/STYLE.md']);
    } finally {
      await removeDir(out);
    }
  });

  it('appends rules, skills and commands to CONVENTIONS.md with approximated/lossy diagnostics', async () => {
    const claude = await readFixture('claude-code');
    const plan = aiderAdapter.plan(claude, { kinds: ALL });
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    expect(plan.files.map((f) => f.path).sort()).toEqual(['.aider.conf.yml', 'CONVENTIONS.md']);

    const conventions = plan.files.find((f) => f.path === 'CONVENTIONS.md')!.content as string;
    // instructions flattened
    expect(conventions).toContain('Use 2-space indentation.');
    expect(conventions).toContain('Validate every request body');
    // rules with prose glob scope
    expect(conventions).toContain('Applies to files matching `src/api/**/*.ts`, `src/api/**/*.tsx`.');
    expect(conventions).toContain('# API Development Rules');
    expect(conventions).toContain('# Style Rules');
    // skills and commands sections
    expect(conventions).toContain('## Skill: deploy');
    expect(conventions).toContain('Deploy the service');
    expect(conventions).toContain("Deploy the user's arguments to the requested environment.");
    expect(conventions).toContain('## Command: review');
    expect(conventions).toContain("Review the user's arguments with focus on argument 1.");
    expect(conventions).not.toContain('{{ARGS}}');

    const config = parseYaml(plan.files.find((f) => f.path === '.aider.conf.yml')!.content as string) as {
      read: string[];
    };
    expect(config.read).toEqual(['CONVENTIONS.md']);

    // diagnostics per kind and per item
    const instructionDiags = plan.diagnostics.filter((d) => d.kind === 'instructions');
    expect(instructionDiags.filter((d) => d.code === 'approximated').map((d) => d.item).sort()).toEqual([
      'claude-claude-md',
      'claude-local-md',
      'claude-md',
      'packages-api-claude-md',
    ]);
    expect(
      plan.diagnostics
        .filter((d) => d.kind === 'rules' && d.code === 'approximated')
        .map((d) => d.item)
        .sort(),
    ).toEqual(['api', 'nested-security', 'style', 'testing']);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.code === 'approximated')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.message.includes('allowedTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.message.includes('Supporting files'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.code === 'lossy')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'approximated')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'model')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.message.includes('argumentHint'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.message.includes('allowedTools'))).toBe(true);

    // agents/MCP/hooks/permissions dropped with item names; foreign settings extras reported
    for (const name of ['code-reviewer', 'security-auditor']) {
      expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === name && d.code === 'dropped')).toBe(true);
    }
    for (const name of ['api-server', 'local-tools', 'memory', 'sse-server']) {
      expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === name && d.code === 'dropped')).toBe(true);
    }
    expect(
      plan.diagnostics.filter(
        (d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('no lifecycle hook system'),
      ),
    ).toHaveLength(4);
    for (const rule of [
      ...claude.permissions!.allow,
      ...claude.permissions!.ask,
      ...claude.permissions!.deny,
    ]) {
      expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.item === rule && d.code === 'dropped')).toBe(true);
    }
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.message.includes('defaultMode'))).toBe(true);
    expect(JSON.stringify(plan.diagnostics)).not.toContain('super-secret');
    expect(plan.files.some((f) => f.path.includes('hooks'))).toBe(false);
  });

  it('writes generic rules/skills/commands and files instructions into CONVENTIONS.md', async () => {
    const bundle = {
      source: 'agents-md' as const,
      instructions: [
        { name: 'root', scope: 'project' as const, dir: '', body: 'Root body\n' },
        { name: 'nested', scope: 'project' as const, dir: 'pkg', body: 'Nested body\n' },
      ],
      rules: [
        {
          name: 'style',
          scope: 'project' as const,
          activation: 'glob' as const,
          globs: ['src/**/*.ts'],
          description: 'Style',
          body: 'Use early returns.',
        },
      ],
      skills: [
        {
          name: 'deploy',
          scope: 'project' as const,
          description: 'Deploy it',
          body: 'Run deploy {{ARGS}}',
          files: [{ path: 'scripts/run.sh', content: new Uint8Array([1, 2, 3]) }],
          disableModelInvocation: true,
          allowedTools: ['bash'],
          license: 'MIT',
        },
      ],
      commands: [
        {
          name: 'review',
          scope: 'project' as const,
          body: 'Review {{ARGS}} here.',
          argumentHint: '<file>',
          agent: 'reviewer',
        },
      ],
      agents: [],
      mcpServers: [],
      hooks: [
        {
          event: 'preToolUse' as const,
          type: 'command' as const,
          command: 'lint.sh',
          scope: 'project' as const,
        },
      ],
      permissions: { allow: ['read'], ask: [], deny: [] },
      diagnostics: [],
    };
    const plan = aiderAdapter.plan(bundle, { kinds: ALL });
    const files = new Map(plan.files.map((f) => [f.path, f.content as string]));
    const conventions = files.get('CONVENTIONS.md')!;
    expect(conventions).toContain('Root body');
    expect(conventions).toContain('Nested body');
    expect(conventions).toContain('## Style');
    expect(conventions).toContain('Applies to files matching `src/**/*.ts`.');
    expect(conventions).toContain('## Skill: deploy');
    expect(conventions).toContain('Run deploy the user');
    expect(conventions).toContain('## Command: review');
    expect(conventions).toContain("Review the user's arguments here.");
    expect(conventions).not.toContain('{{ARGS}}');
    expect(plan.diagnostics.some((d) => d.kind === 'instructions' && d.item === 'root' && d.code === 'approximated')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'instructions' && d.item === 'nested' && d.code === 'lossy')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.item === 'preToolUse' && d.code === 'dropped')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.item === 'read' && d.code === 'dropped')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.message.includes('Supporting files'))).toBe(true);
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    const config = parseYaml(files.get('.aider.conf.yml')!) as { read: string[] };
    expect(config.read).toEqual(['CONVENTIONS.md']);
    expect(plan.files.some((f) => f.path === 'scripts/run.sh')).toBe(false);
  });

  it('restores own config extras without a read key when there are no instructions', async () => {
    const bundle = {
      source: 'aider' as const,
      instructions: [],
      rules: [],
      skills: [],
      commands: [],
      agents: [],
      mcpServers: [],
      hooks: [],
      diagnostics: [],
      extra: { aider: { config: { model: 'sonnet', 'auto-lint': true } } },
    };
    const plan = aiderAdapter.plan(bundle, { kinds: ALL });
    expect(plan.files.map((f) => f.path)).toEqual(['.aider.conf.yml']);
    const config = parseYaml(plan.files[0]!.content as string) as Record<string, unknown>;
    expect(config).toEqual({ model: 'sonnet', 'auto-lint': true });
    expect(plan.files[0]?.merge).toBe('yaml');
  });
});
