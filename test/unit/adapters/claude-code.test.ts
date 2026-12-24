import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  claudeCodeAdapter,
  getAdapter,
  parseFrontmatter,
  readHarnessDetailed,
} from '../../../src/index.js';
import { ALL, fixtureDir, makeTempDir, readFixture, removeDir, writePlan } from '../../helpers.js';

describe('claude-code adapter — read', () => {
  it('reads root, local, .claude and nested instructions with @imports kept as text', async () => {
    const b = await readFixture('claude-code');
    expect(b.source).toBe('claude-code');
    expect(b.instructions.map((i) => i.name)).toEqual([
      'claude-md',
      'claude-local-md',
      'claude-claude-md',
      'packages-api-claude-md',
    ]);
    expect(b.instructions.map((i) => i.dir)).toEqual(['', '', '', 'packages/api']);
    expect(b.instructions[0]?.body).toContain('@AGENTS.md');
    expect(b.instructions[0]?.body).toContain('@docs/architecture.md');
    expect(b.instructions[3]?.body).toContain('Validate every request body');
    expect(b.instructions.every((i) => i.scope === 'project')).toBe(true);
  });

  it('reads rules with paths lists, comma-separated strings, unscoped rules and extras', async () => {
    const b = await readFixture('claude-code');
    expect(b.rules.map((r) => r.name)).toEqual(['api', 'nested-security', 'style', 'testing']);
    const api = b.rules[0]!;
    expect(api.activation).toBe('glob');
    expect(api.globs).toEqual(['src/api/**/*.ts', 'src/api/**/*.tsx']);
    expect(api.body).toContain('# API Development Rules');
    expect(api.description).toBeUndefined();

    const nested = b.rules[1]!;
    expect(nested.activation).toBe('glob');
    expect(nested.globs).toEqual(['src/auth/**']);
    expect(nested.extra?.['claude-code']?.frontmatter).toEqual({ description: 'Auth guardrails' });

    const style = b.rules[2]!;
    expect(style.activation).toBe('always');
    expect(style.globs).toBeUndefined();

    const testing = b.rules[3]!;
    expect(testing.globs).toEqual(['tests/**', 'e2e/**']);
  });

  it('reads skills with canonical placeholders, allowed-tools, metadata and supporting files', async () => {
    const b = await readFixture('claude-code');
    expect(b.skills.map((s) => s.name)).toEqual(['changelog', 'deploy']);
    const deploy = b.skills[1]!;
    expect(deploy.description).toContain('Deploy the service');
    expect(deploy.disableModelInvocation).toBe(true);
    expect(deploy.allowedTools).toEqual(['bash(git status)', 'bash(npm run build)', 'read']);
    expect(deploy.license).toBe('Apache-2.0');
    expect(deploy.compatibility).toContain('Requires Node 24');
    expect(deploy.metadata).toEqual({ owner: 'platform-team', version: '1.2' });
    expect(deploy.body).toContain('Deploy {{ARGS}} to the requested environment.');
    expect(deploy.body).toContain('{{ARG:1}}');
    expect(deploy.body).toContain('{{SHELL:git status --short}}');
    expect(deploy.body).toContain('{{FILE:references/runbook.md}}');
    expect(deploy.files.map((f) => f.path)).toEqual(['references/runbook.md', 'scripts/deploy.sh']);
    expect(Buffer.from(deploy.files[1]!.content).toString('utf8')).toContain('deploying $1');
    expect(deploy.extra?.['claude-code']?.frontmatter).toMatchObject({
      'argument-hint': '[environment]',
      context: 'fork',
      agent: 'general-purpose',
    });

    const changelog = b.skills[0]!;
    expect(changelog.body).toContain('{{SHELL:git diff HEAD}}');
    // fenced code block stays literal
    expect(changelog.body).toContain('Use $ARGUMENTS and $0 here as documented, and !`not-a-shell-block`.');
    expect(changelog.files).toEqual([]);
  });

  it('reads commands with canonical placeholders and preserved legacy fields', async () => {
    const b = await readFixture('claude-code');
    expect(b.commands.map((c) => c.name)).toEqual(['frontend-component', 'review']);
    const review = b.commands[1]!;
    expect(review.description).toBe('Review the current diff for bugs');
    expect(review.argumentHint).toBe('[focus]');
    expect(review.model).toBe('sonnet');
    expect(review.allowedTools).toEqual(['bash(git diff *)', 'read', 'grep']);
    expect(review.body).toContain('Review {{ARGS}} with focus on {{ARG:1}}.');
    expect(review.body).toContain('{{SHELL:git diff --stat}}');
    expect(review.body).toContain('{{FILE:src/index.ts}}');
    expect(review.extra?.['claude-code']?.frontmatter).toEqual({ 'disable-model-invocation': true });

    const comp = b.commands[0]!;
    expect(comp.body).toContain('named {{ARGS}} under');
    expect(comp.argumentHint).toBeUndefined();
  });

  it('reads agents recursively with canonical tool lists, model and extra fields', async () => {
    const b = await readFixture('claude-code');
    expect(b.agents.map((a) => a.name)).toEqual(['code-reviewer', 'security-auditor']);
    const cr = b.agents[0]!;
    expect(cr.description).toBe('Reviews code for quality and best practices');
    expect(cr.tools).toEqual(['read', 'glob', 'grep', 'bash']);
    expect(cr.disallowedTools).toEqual(['write', 'edit']);
    expect(cr.model).toBe('sonnet');
    expect(cr.mode).toBeUndefined();
    expect(cr.body).toContain('You are a code reviewer');
    expect(cr.extra?.['claude-code']?.frontmatter).toMatchObject({
      permissionMode: 'plan',
      maxTurns: 5,
      color: 'cyan',
    });
    const sa = b.agents[1]!;
    expect(sa.tools).toEqual(['read', 'grep']);
    expect(sa.model).toBe('opus');
    expect(sa.extra?.['claude-code']?.frontmatter).toEqual({ memory: 'project' });
    expect(sa.sourcePath).toBe('.claude/agents/security/auditor.md');
  });

  it('reads MCP servers (stdio, http, sse) and preserves extra server fields', async () => {
    const b = await readFixture('claude-code');
    expect(b.mcpServers.map((m) => m.name)).toEqual(['api-server', 'local-tools', 'memory', 'sse-server']);
    const api = b.mcpServers[0]!;
    expect(api.transport).toBe('http');
    expect(api.url).toBe('https://api.example.com/mcp');
    expect(api.headers).toEqual({ Authorization: 'Bearer super-secret-header-token' });
    expect(api.timeoutMs).toBe(45000);
    expect(api.extra?.['claude-code']).toEqual({ alwaysLoad: true });

    const local = b.mcpServers[1]!;
    expect(local.transport).toBe('stdio');
    expect(local.command).toBe('node');
    expect(local.args).toEqual(['scripts/mcp-server.js', '--port', '3000']);
    expect(local.env).toEqual({ API_KEY: 'super-secret-env-value', CACHE_DIR: '/tmp/cache' });
    expect(local.timeoutMs).toBe(30000);

    const memory = b.mcpServers[2]!;
    expect(memory.transport).toBe('stdio');
    expect(memory.command).toBe('npx');
    expect(memory.args).toEqual(['-y', '@modelcontextprotocol/server-memory']);

    const sse = b.mcpServers[3]!;
    expect(sse.transport).toBe('sse');
    expect(sse.headers).toEqual({ 'X-Api-Key': 'sse-secret-key' });
  });

  it('reads hooks mapped to canonical events with canonical matchers and timeoutMs', async () => {
    const b = await readFixture('claude-code');
    expect(b.hooks.map((h) => h.event)).toEqual(['postToolUse', 'preToolUse', 'userPromptSubmit', 'sessionStart']);
    expect(b.hooks[0]).toMatchObject({
      event: 'postToolUse',
      matcher: 'edit|write',
      type: 'command',
      command: '.claude/hooks/lint.sh',
      timeoutMs: 30000,
    });
    expect(b.hooks[0]?.extra?.['claude-code']).toBeUndefined();
    expect(b.hooks[1]).toMatchObject({ event: 'preToolUse', matcher: 'bash', type: 'command', command: '.claude/hooks/block-rm.sh' });
    expect(b.hooks[1]?.extra?.['claude-code']).toEqual({ if: 'Bash(rm *)' });
    expect(b.hooks[2]).toMatchObject({ event: 'userPromptSubmit', type: 'prompt', prompt: 'Classify the request: $ARGUMENTS' });
    expect(b.hooks[2]?.matcher).toBeUndefined();
    expect(b.hooks[3]).toMatchObject({
      event: 'sessionStart',
      matcher: 'startup',
      type: 'http',
      url: 'https://hooks.example.com/session-start',
    });
    expect(b.hooks[3]?.extra?.['claude-code']).toEqual({ headers: { Authorization: 'Bearer hook-secret-token' } });
  });

  it('reads permissions canonicalized and preserves unmapped settings keys', async () => {
    const b = await readFixture('claude-code');
    expect(b.permissions).toEqual({
      allow: ['bash(npm run *)', 'read(./src/**)', 'mcp:api-server:*'],
      ask: ['bash(git push *)'],
      deny: ['read(./.env)', 'read(./.env.*)', 'read(./secrets/**)', 'bash(curl *)', 'write(./secrets/**)'],
    });
    expect(b.extra?.['claude-code']).toEqual({
      settings: { $schema: 'https://json.schemastore.org/claude-code-settings.json' },
      permissions: { defaultMode: 'acceptEdits', additionalDirectories: ['../shared'] },
    });
    expect(b.diagnostics).toEqual([]);
  });

  it('tolerates malformed JSON/settings/ws MCP and continues with parse-error diagnostics', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.claude', 'agents'), { recursive: true });
      await fs.writeFile(path.join(dir, '.mcp.json'), '{ "mcpServers": { "bad": ');
      await fs.writeFile(path.join(dir, '.claude', 'settings.json'), '{ "permissions": {"allow": []}, // comment\n}');
      await fs.writeFile(
        path.join(dir, '.claude', 'agents', 'broken.md'),
        '---\nname: [unclosed\n---\nBody\n',
      );
      await fs.writeFile(
        path.join(dir, '.claude', 'agents', 'nodoc.md'),
        '---\nname: docs-only\n---\nJust documentation, no description.\n',
      );
      const b = await claudeCodeAdapter.read(dir, { scope: 'project', kinds: ALL });
      const codes = b.diagnostics.map((d) => d.code);
      expect(codes).toContain('parse-error');
      expect(b.mcpServers).toEqual([]);
      expect(b.permissions).toBeUndefined();
      expect(b.agents).toEqual([]);
      expect(b.diagnostics.every((d) => d.level === 'warn')).toBe(true);
    } finally {
      await removeDir(dir);
    }
  });

  it('drops ws MCP servers and mcp_tool/agent hooks with diagnostics', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.claude'), { recursive: true });
      await fs.writeFile(
        path.join(dir, '.mcp.json'),
        JSON.stringify({
          mcpServers: {
            ws: { type: 'ws', url: 'wss://example.com' },
            bad: { url: 'https://no-type.example.com' },
            ok: { type: 'http', url: 'https://ok.example.com' },
          },
        }),
      );
      await fs.writeFile(
        path.join(dir, '.claude', 'settings.json'),
        JSON.stringify({
          hooks: {
            PreToolUse: [
              {
                matcher: 'Bash',
                hooks: [
                  { type: 'mcp_tool', server: 'x', tool: 'y' },
                  { type: 'agent', prompt: 'check' },
                  { type: 'command', command: 'echo ok' },
                ],
              },
            ],
          },
        }),
      );
      const b = await claudeCodeAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.mcpServers.map((s) => s.name)).toEqual(['ok']);
      expect(b.hooks).toHaveLength(1);
      expect(b.hooks[0]?.command).toBe('echo ok');
      expect(b.diagnostics.filter((d) => d.code === 'dropped')).toHaveLength(3);
      expect(b.diagnostics.filter((d) => d.code === 'parse-error')).toHaveLength(1);
    } finally {
      await removeDir(dir);
    }
  });

  it('detects a Claude Code project', async () => {
    expect(await claudeCodeAdapter.detect(fixtureDir('claude-code'))).toBe(true);
    expect(await claudeCodeAdapter.detect(fixtureDir('opencode'))).toBe(false);
  });
});

describe('claude-code adapter — plan', () => {
  it('writes all files with Claude layout, preserving frontmatter extras and placeholders', async () => {
    const b = await readFixture('claude-code');
    const out = await makeTempDir();
    try {
      const plan = claudeCodeAdapter.plan(b, { kinds: ALL });
      // Same-harness round-trip only emits the model pass-through diagnostics.
      expect(plan.diagnostics.map((d) => d.code)).toEqual(['model', 'model', 'model']);
      const paths = plan.files.map((f) => f.path).sort();
      expect(paths).toContain('CLAUDE.md');
      expect(paths).toContain('CLAUDE.local.md');
      expect(paths).toContain('.claude/CLAUDE.md');
      expect(paths).toContain('packages/api/CLAUDE.md');
      expect(paths).toContain('.claude/rules/api.md');
      expect(paths).toContain('.claude/skills/deploy/SKILL.md');
      expect(paths).toContain('.claude/skills/deploy/scripts/deploy.sh');
      expect(paths).toContain('.claude/commands/review.md');
      // It used to become `frontend-component.md`: another command name, and in place a second copy next to the original.
      expect(paths).toContain('.claude/commands/frontend/component.md');
      expect(paths).toContain('.claude/rules/nested/security.md');
      expect(paths).toContain('.claude/agents/code-reviewer.md');
      expect(paths).toContain('.claude/agents/security-auditor.md');
      expect(paths).toContain('.mcp.json');
      expect(paths).toContain('.claude/settings.json');

      await writePlan(out, plan.files);
      const deployMd = parseFrontmatter(await fs.readFile(path.join(out, '.claude/skills/deploy/SKILL.md'), 'utf8'));
      expect(deployMd.data).toMatchObject({
        name: 'deploy',
        'disable-model-invocation': true,
        'allowed-tools': 'Bash(git status) Bash(npm run build) Read',
        'argument-hint': '[environment]',
        context: 'fork',
        agent: 'general-purpose',
        license: 'Apache-2.0',
        metadata: { owner: 'platform-team', version: '1.2' },
      });
      expect(deployMd.body).toContain('Deploy $ARGUMENTS to the requested environment.');
      expect(deployMd.body).toContain('$ARGUMENTS[0]');
      expect(deployMd.body).toContain('!`git status --short`');
      expect(deployMd.body).toContain('@references/runbook.md');

      const reviewMd = await fs.readFile(path.join(out, '.claude/commands/review.md'), 'utf8');
      expect(reviewMd).toContain('!`git diff --stat`');
      expect(reviewMd).toContain('@src/index.ts');

      const apiRule = parseFrontmatter(await fs.readFile(path.join(out, '.claude/rules/api.md'), 'utf8'));
      expect(apiRule.data.paths).toEqual(['src/api/**/*.ts', 'src/api/**/*.tsx']);

      const settings = JSON.parse(await fs.readFile(path.join(out, '.claude/settings.json'), 'utf8'));
      expect(settings.$schema).toBe('https://json.schemastore.org/claude-code-settings.json');
      expect(settings.permissions.defaultMode).toBe('acceptEdits');
      expect(settings.permissions.allow).toEqual(['Bash(npm run *)', 'Read(./src/**)', 'mcp__api-server__*']);
      expect(settings.hooks.PostToolUse[0].matcher).toBe('Edit|Write');
      expect(settings.hooks.PostToolUse[0].hooks[0]).toMatchObject({ type: 'command', command: '.claude/hooks/lint.sh', timeout: 30 });
      expect(settings.hooks.PreToolUse[0].hooks[0].if).toBe('Bash(rm *)');
      expect(settings.hooks.UserPromptSubmit[0].matcher).toBeUndefined();

      const mcp = JSON.parse(await fs.readFile(path.join(out, '.mcp.json'), 'utf8'));
      expect(mcp.mcpServers['local-tools'].env.API_KEY).toBe('super-secret-env-value');
      expect(mcp.mcpServers['api-server'].alwaysLoad).toBe(true);
      expect(mcp.mcpServers['sse-server'].type).toBe('sse');
    } finally {
      await removeDir(out);
    }
  });

  it('reports loss diagnostics when converting a foreign bundle to Claude Code', async () => {
    const ocBundle = await readFixture('opencode');
    const plan = claudeCodeAdapter.plan(ocBundle, { kinds: ALL });
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.field === 'config.policies' && d.message.includes('policies'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && /instructions '.*' from opencode were not read/.test(d.message))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'agents' && d.message.includes('mode'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'model' && d.kind === 'agents')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'agents' && d.message.includes('mode') && d.item === 'reviewer')).toBe(false);
    expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);
    expect(plan.files.some((f) => f.path === 'CLAUDE.md')).toBe(true);
    expect(plan.files.some((f) => f.path.startsWith('.claude/skills/git-release/'))).toBe(true);
    expect(plan.files.some((f) => f.path === '.claude/skills/code-review/SKILL.md')).toBe(true);
    const reviewSkill = parseFrontmatter(
      plan.files.find((f) => f.path === '.claude/skills/code-review/SKILL.md')!.content as string,
    );
    expect(reviewSkill.data['disable-model-invocation']).toBe(true);
  });

  it('converts rules, commands and agents from a generic bundle with diagnostics for unsupported fields', async () => {
    const generic = {
      source: 'agents-md' as const,
      instructions: [{ name: 'agents-md', scope: 'project' as const, dir: '', body: '# Hi\n' }],
      rules: [
        {
          name: 'api',
          scope: 'project' as const,
          description: 'API rules',
          activation: 'glob' as const,
          globs: ['src/api/**/*.ts'],
          body: 'Validate inputs.',
        },
      ],
      skills: [
        {
          name: 'My Skill',
          scope: 'project' as const,
          description: 'Does things',
          body: 'Deploy {{ARGS}} from {{FILE:plan.md}} for {{INPUT:env}}',
          files: [],
          allowedTools: ['read', 'list'],
        },
      ],
      commands: [
        {
          name: 'ship',
          scope: 'project' as const,
          description: 'Ship it',
          body: 'Ship {{ARGS}} to {{INPUT:env}}',
          argumentHint: '[env]',
          model: 'opus',
          agent: 'deployer',
          allowedTools: ['bash(npm run *)'],
        },
      ],
      agents: [
        {
          name: 'reviewer',
          scope: 'project' as const,
          description: 'Reviews code',
          body: 'Review {{ARGS}}',
          mode: 'primary' as const,
          tools: ['read', 'todo'],
        },
      ],
      mcpServers: [
        {
          name: 'switched-off',
          scope: 'project' as const,
          transport: 'stdio' as const,
          command: 'node',
          enabled: false,
        },
        {
          name: 'tools',
          scope: 'project' as const,
          transport: 'stdio' as const,
          command: 'node',
          cwd: '/srv',
          includeTools: ['a'],
        },
        {
          name: 'bad-sse',
          scope: 'project' as const,
          transport: 'sse' as const,
          url: 'https://example.com/sse',
        },
      ],
      hooks: [],
      permissions: { allow: ['read(./x)'], ask: [], deny: [] },
      diagnostics: [],
    };
    const plan = getAdapter('claude-code').plan(generic, { kinds: ALL });
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'skills' && d.message.includes('INPUT:env'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'skills' && d.message.includes('list'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'rules' && d.field === 'description' && d.message.includes('API rules'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'commands' && d.message.includes('INPUT:env'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'model' && d.kind === 'commands')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'agents' && d.message.includes('mode'))).toBe(true);
    // A disabled server must not come out enabled: it is left out.
    expect(plan.diagnostics.filter((d) => d.kind === 'mcp' && d.item === 'switched-off')).toEqual([
      expect.objectContaining({ level: 'warn', code: 'dropped', message: expect.stringContaining('enabled:false') }),
    ]);
    expect(plan.files.some((f) => typeof f.content === 'string' && f.content.includes('switched-off'))).toBe(false);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'mcp' && d.field === 'cwd' && d.message.includes('cwd'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'mcp' && d.field === 'includeTools/excludeTools' && d.message.includes('includeTools'))).toBe(true);

    const skillFile = plan.files.find((f) => f.path === '.claude/skills/my-skill/SKILL.md');
    expect(skillFile).toBeDefined();
    const parsed = parseFrontmatter(skillFile!.content as string);
    expect(parsed.data['allowed-tools']).toBe('Read list');
    expect(parsed.data.description).toBe('Does things');

    const cmdFile = plan.files.find((f) => f.path === '.claude/commands/ship.md');
    const cmdFm = parseFrontmatter(cmdFile!.content as string);
    expect(cmdFm.data.agent).toBe('deployer');
    expect(cmdFm.body).toContain('Ship $ARGUMENTS to the env input');
    expect(parsed.body).toContain('Deploy $ARGUMENTS from @plan.md for the env input');
  });

  it('reads user scope from ~/.claude/CLAUDE.md style layout', async () => {
    const home = await makeTempDir();
    try {
      await fs.mkdir(path.join(home, '.claude'), { recursive: true });
      await fs.writeFile(path.join(home, '.claude', 'CLAUDE.md'), 'Global user instructions\n');
      await fs.writeFile(path.join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Read'] } }));
      const detail = await readHarnessDetailed('claude-code', { src: home, scope: 'user' });
      expect(detail.bundle.instructions).toHaveLength(1);
      expect(detail.bundle.instructions[0]).toMatchObject({ scope: 'user', sourcePath: '.claude/CLAUDE.md' });
      expect(detail.bundle.permissions?.allow).toEqual(['read']);
    } finally {
      await removeDir(home);
    }
  });
});


describe('skill paths scoping (F-01)', () => {
  it('reads and writes paths in Claude Code, and other adapters diagnose paths once per skill', async () => {
    const dir = await makeTempDir('hb-claude-paths-');
    try {
      await fs.mkdir(path.join(dir, '.claude', 'skills', 'scoped'), { recursive: true });
      await fs.writeFile(
        path.join(dir, '.claude', 'skills', 'scoped', 'SKILL.md'),
        '---\nname: scoped\ndescription: Scoped skill\npaths: "src/**/*.ts, packages/*/index.ts"\n---\nBody.\n',
      );
      const b = await claudeCodeAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.skills[0]!.paths).toEqual(['src/**/*.ts', 'packages/*/index.ts']);
      expect(b.skills[0]!.extra?.['claude-code']?.frontmatter ?? {}).not.toHaveProperty('paths');
      const own = claudeCodeAdapter.plan(b, { kinds: ['skills'] });
      const ownFile = parseFrontmatter(own.files.find((f) => f.path === '.claude/skills/scoped/SKILL.md')!.content as string);
      expect(ownFile.data.paths).toEqual(['src/**/*.ts', 'packages/*/index.ts']);

      for (const targetId of ['opencode', 'cline', 'agents-md', 'gemini-cli', 'codex']) {
        const plan = getAdapter(targetId).plan(b, { kinds: ['skills'] });
        const pathDiags = plan.diagnostics.filter(
          (d) => d.kind === 'skills' && d.item === 'scoped' && /paths/i.test(d.message),
        );
        expect(pathDiags, targetId).toHaveLength(1);
        expect(pathDiags[0]!.code, targetId).toBe('lossy');
        expect(pathDiags[0]!.field, targetId).toBe('paths');
      }
      for (const targetId of ['cursor', 'grok']) {
        const plan = getAdapter(targetId).plan(b, { kinds: ['skills'] });
        expect(plan.diagnostics.some((d) => /paths/i.test(d.message)), targetId).toBe(false);
        const rel = targetId === 'cursor' ? '.cursor/skills/scoped/SKILL.md' : '.grok/skills/scoped/SKILL.md';
        const fm = parseFrontmatter(plan.files.find((f) => f.path === rel)!.content as string);
        expect(fm.data.paths, targetId).toEqual(['src/**/*.ts', 'packages/*/index.ts']);
      }
    } finally {
      await removeDir(dir);
    }
  });
});
