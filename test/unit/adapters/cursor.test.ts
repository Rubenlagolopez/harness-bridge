import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cursorAdapter, cursorPlaceholders } from '../../../src/adapters/cursor.js';
import {
  fromCanonicalEvent,
  fromCanonicalTool,
  parseFrontmatter,
  readHarnessDetailed,
  toCanonicalEvent,
  toCanonicalTool,
} from '../../../src/index.js';
import { ALL, fixtureDir, makeTempDir, readFixture, removeDir, writePlan } from '../../helpers.js';

describe('cursor adapter — maps and placeholders', () => {
  it('maps Agents Window tool names and camelCase hook events both ways', () => {
    expect(toCanonicalTool('cursor', 'Shell')).toMatchObject({ name: 'bash', known: true });
    expect(toCanonicalTool('cursor', 'Write')).toMatchObject({ name: 'write', known: true });
    expect(toCanonicalTool('cursor', 'Grep')).toMatchObject({ name: 'grep', known: true });
    expect(fromCanonicalTool('cursor', 'bash')).toMatchObject({ name: 'Shell', known: true });
    expect(fromCanonicalTool('cursor', 'edit')).toMatchObject({ name: 'Write', known: true });
    expect(toCanonicalTool('cursor', 'github:list_issues')).toMatchObject({
      name: 'mcp:github:list_issues',
      known: true,
    });
    expect(fromCanonicalTool('cursor', 'mcp:github:list_issues')).toMatchObject({
      name: 'github:list_issues',
      known: true,
    });

    expect(toCanonicalEvent('cursor', 'beforeSubmitPrompt')).toBe('userPromptSubmit');
    expect(toCanonicalEvent('cursor', 'afterFileEdit')).toBe('fileSave');
    expect(toCanonicalEvent('cursor', 'beforeShellExecution')).toBe('other:beforeShellExecution');
    expect(fromCanonicalEvent('cursor', 'userPromptSubmit')).toBe('beforeSubmitPrompt');
    expect(fromCanonicalEvent('cursor', 'fileSave')).toBe('afterFileEdit');
    expect(fromCanonicalEvent('cursor', 'notification')).toBeUndefined();
  });

  it('falls back to readable text because Cursor has no documented placeholder syntax', () => {
    expect(cursorPlaceholders.toCanonical('Run $ARGUMENTS literally')).toBe('Run $ARGUMENTS literally');
    const res = cursorPlaceholders.fromCanonical('Run {{ARGS}} on {{FILE:src/a.ts}}');
    expect(res.text).toBe("Run the user's arguments on the contents of `src/a.ts`");
    expect(res.diagnostics).toHaveLength(2);
    expect(res.diagnostics.every((d) => d.code === 'lossy')).toBe(true);
  });
});

describe('cursor adapter — read', () => {
  it('reads AGENTS.md instructions and .mdc rule activation modes', async () => {
    const b = await readFixture('cursor');
    expect(b.instructions.map((i) => i.name)).toEqual(['agents-md', 'packages-web-agents-md']);
    expect(b.instructions.map((i) => i.dir)).toEqual(['', 'packages/web']);
    expect(b.instructions[0]?.body).toContain('Use TypeScript for all new files');

    expect(b.rules.map((r) => r.name)).toEqual([
      'always',
      'backend-api',
      'migrations',
      'react-components',
      'rpc-conventions',
    ]);
    const [always, backendApi, migrations, react, rpc] = b.rules;
    expect(always?.activation).toBe('always');
    expect(backendApi).toMatchObject({
      activation: 'glob',
      globs: ['src/api/**/*.ts', 'src/api/**/*.tsx'],
      description: 'Backend API route conventions',
    });
    expect(migrations).toMatchObject({ activation: 'manual' });
    expect(react).toMatchObject({
      activation: 'glob',
      globs: ['src/components/**/*.tsx', 'packages/ui/**/*.tsx'],
    });
    expect(rpc).toMatchObject({
      activation: 'model',
      description: 'RPC service conventions and patterns for the backend',
    });
  });

  it('reads skills with paths/extras, agents with readonly/is_background, MCP, hooks and permissions', async () => {
    const b = await readFixture('cursor');
    expect(b.skills.map((s) => s.name)).toEqual(['react-patterns', 'release-checklist']);
    const react = b.skills[0]!;
    expect(react.description).toBe('Conventions for writing React components in this codebase.');
    expect(react.metadata).toEqual({ owner: 'ui-team', version: '1.0' });
    expect(react.files.map((f) => f.path)).toEqual(['references/patterns.md']);
    expect(react.paths).toEqual(['**/*.tsx', 'packages/ui/**/*.ts']);
    expect(react.extra?.['cursor']?.frontmatter).toEqual({
      icon: 'code',
      color: 'blue',
    });
    const release = b.skills[1]!;
    expect(release.disableModelInvocation).toBe(true);
    expect(release.paths).toEqual(['docs/**/*.md', 'CHANGELOG.md']);
    expect(release.files.map((f) => f.path)).toEqual(['scripts/verify.sh']);
    expect(release.extra).toBeUndefined();

    expect(b.agents.map((a) => a.name)).toEqual(['security-auditor', 'test-writer']);
    const auditor = b.agents[0]!;
    expect(auditor.description).toContain('Security specialist');
    expect(auditor.model).toBe('composer-2.5');
    expect(auditor.disallowedTools).toEqual(['bash', 'edit', 'write']);
    expect(auditor.extra?.['cursor']).toEqual({ is_background: true });
    const writer = b.agents[1]!;
    expect(writer.model).toBeUndefined();
    expect(writer.disallowedTools).toBeUndefined();
    expect(writer.extra).toBeUndefined();

    expect(b.mcpServers.map((m) => m.name)).toEqual(['docs', 'filesystem', 'local-tools']);
    const docs = b.mcpServers[0]!;
    expect(docs).toMatchObject({
      transport: 'http',
      url: 'https://api.example.com/mcp',
      headers: { Authorization: 'Bearer super-secret-header-token' },
    });
    expect(docs.extra?.['cursor']).toEqual({
      auth: { CLIENT_ID: '${env:MCP_CLIENT_ID}', CLIENT_SECRET: 'super-secret-client-secret' },
    });
    const local = b.mcpServers[2]!;
    expect(local).toMatchObject({
      transport: 'stdio',
      command: 'python',
      args: ['${workspaceFolder}/tools/mcp_server.py'],
      env: { API_KEY: '${env:API_KEY}' },
    });
    expect(local.extra?.['cursor']).toEqual({ envFile: '.env.local' });

    expect(b.hooks.map((h) => [h.event, h.type, h.command ?? h.prompt])).toEqual([
      ['fileSave', 'command', '.cursor/hooks/format.sh'],
      ['other:beforeShellExecution', 'command', './scripts/approve-network.sh'],
      ['preToolUse', 'prompt', 'Only allow reads of source files'],
      ['stop', 'command', '.cursor/hooks/check-done.sh'],
      ['userPromptSubmit', 'command', '.cursor/hooks/log-prompt.sh'],
    ]);
    expect(b.hooks[0]).toMatchObject({ timeoutMs: 30000 });
    expect(b.hooks[1]).toMatchObject({ matcher: 'curl|wget|nc', timeoutMs: 30000 });
    expect(b.hooks[2]).toMatchObject({ timeoutMs: 10000 });
    expect(b.hooks[2]?.extra?.['cursor']).toEqual({ failClosed: true });
    expect(b.hooks[3]?.extra?.['cursor']).toEqual({ loop_limit: 3 });
    expect(b.hooks[4]).toMatchObject({ matcher: 'bash|read|write' });

    expect(b.permissions).toEqual({
      allow: ['mcp:github:*', 'mcp:linear:list_issues', 'bash(git)', 'bash(npm)', 'bash(npm:install*)'],
      ask: [],
      deny: [],
    });
    expect(b.extra?.['cursor']).toEqual({
      autoRun: {
        allow_instructions: ['Read-only inspections of build artifacts under ./dist are fine.'],
        block_instructions: ['Never run database migrations against the production schema in this repo.'],
      },
    });
  });

  it('reads legacy .cursorrules and RULE.md as input only and ignores plain .md rules', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.cursor', 'rules', 'legacy-rule'), { recursive: true });
      await fs.writeFile(path.join(dir, '.cursorrules'), 'Always use tabs.\n');
      await fs.writeFile(
        path.join(dir, '.cursor', 'rules', 'legacy-rule', 'RULE.md'),
        '---\ndescription: Legacy rule folder format\n---\nPrefer composition.\n',
      );
      await fs.writeFile(path.join(dir, '.cursor', 'rules', 'plain.md'), 'Ignored plain markdown rule.\n');
      await fs.writeFile(path.join(dir, 'CLAUDE.md'), 'Claude compatibility instructions.\n');
      const b = await cursorAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.instructions.map((i) => i.name)).toEqual(['claude-md', 'cursorrules']);
      expect(b.instructions[1]?.body).toBe('Always use tabs.\n');
      expect(b.rules.map((r) => r.name)).toEqual(['legacy-rule']);
      expect(b.rules[0]).toMatchObject({
        activation: 'model',
        description: 'Legacy rule folder format',
        body: 'Prefer composition.',
      });
      expect(b.diagnostics.some((d) => d.code === 'lossy' && d.item === 'cursorrules')).toBe(true);
      expect(b.diagnostics.some((d) => d.code === 'unverified' && d.item === 'legacy-rule')).toBe(true);

      const plan = cursorAdapter.plan(b, { kinds: ALL });
      const paths = plan.files.map((f) => f.path);
      expect(paths).not.toContain('.cursorrules');
      expect(paths).toContain('AGENTS.md');
      expect(paths).toContain('.cursor/rules/legacy-rule.mdc');
    } finally {
      await removeDir(dir);
    }
  });

  it('tolerates malformed files and drops unsupported hook handlers with warnings', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.cursor', 'rules'), { recursive: true });
      await fs.mkdir(path.join(dir, '.cursor', 'agents'), { recursive: true });
      await fs.mkdir(path.join(dir, '.cursor', 'skills', 'broken'), { recursive: true });
      await fs.writeFile(path.join(dir, '.cursor', 'rules', 'bad.mdc'), '---\nalwaysApply: [oops\n---\nBody\n');
      await fs.writeFile(path.join(dir, '.cursor', 'agents', 'broken.md'), '---\nname: [oops\n---\nBody\n');
      await fs.writeFile(
        path.join(dir, '.cursor', 'skills', 'broken', 'SKILL.md'),
        '---\ndescription: [oops\n---\nBody\n',
      );
      await fs.writeFile(path.join(dir, '.cursor', 'mcp.json'), '{ "mcpServers": ');
      await fs.writeFile(
        path.join(dir, '.cursor', 'hooks.json'),
        JSON.stringify({
          version: 1,
          hooks: {
            preToolUse: [
              { type: 'http', url: 'https://example.com/hook' },
              { type: 'command' },
              { type: 'command', command: 'echo ok' },
            ],
          },
        }),
      );
      await fs.writeFile(path.join(dir, '.cursor', 'permissions.json'), '{ "mcpAllowlist": [, }');
      const b = await cursorAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.diagnostics.some((d) => d.code === 'parse-error')).toBe(true);
      expect(b.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'hooks')).toBe(true);
      expect(b.diagnostics.every((d) => d.level === 'warn')).toBe(true);
      expect(b.agents).toEqual([]);
      expect(b.mcpServers).toEqual([]);
      expect(b.permissions).toBeUndefined();
      expect(b.rules.map((r) => r.name)).toEqual(['bad']);
      expect(b.rules[0]?.activation).toBe('manual');
      expect(b.hooks.map((h) => h.command)).toEqual(['echo ok']);
      expect(b.skills.map((s) => s.name)).toEqual(['broken']);

      await fs.writeFile(path.join(dir, '.cursor', 'hooks.json'), JSON.stringify({ version: 2, hooks: {} }));
      const b2 = await cursorAdapter.read(dir, { scope: 'project', kinds: ['hooks'] });
      expect(b2.hooks).toEqual([]);
      expect(b2.diagnostics.some((d) => d.code === 'parse-error')).toBe(true);
    } finally {
      await removeDir(dir);
    }
  });

  it('reads user scope from ~/.cursor layout', async () => {
    const home = await makeTempDir();
    try {
      await fs.mkdir(path.join(home, '.cursor', 'rules'), { recursive: true });
      await fs.mkdir(path.join(home, '.cursor', 'skills', 'global-skill'), { recursive: true });
      await fs.mkdir(path.join(home, '.cursor', 'agents'), { recursive: true });
      await fs.writeFile(path.join(home, '.cursor', 'rules', 'global.mdc'), '---\nalwaysApply: true\n---\nGlobal rule.\n');
      await fs.writeFile(
        path.join(home, '.cursor', 'skills', 'global-skill', 'SKILL.md'),
        '---\nname: global-skill\ndescription: Global skill\n---\nDo global things.\n',
      );
      await fs.writeFile(
        path.join(home, '.cursor', 'agents', 'helper.md'),
        '---\nname: helper\ndescription: Global helper\n---\nHelp globally.\n',
      );
      await fs.writeFile(
        path.join(home, '.cursor', 'mcp.json'),
        JSON.stringify({ mcpServers: { global: { command: 'node' } } }),
      );
      await fs.writeFile(
        path.join(home, '.cursor', 'hooks.json'),
        JSON.stringify({ version: 1, hooks: { sessionStart: [{ command: 'echo hi' }] } }),
      );
      await fs.writeFile(
        path.join(home, '.cursor', 'permissions.json'),
        JSON.stringify({ terminalAllowlist: ['git'] }),
      );
      const detail = await readHarnessDetailed('cursor', { src: home, scope: 'user' });
      const b = detail.bundle;
      expect(b.rules[0]).toMatchObject({ scope: 'user', activation: 'always' });
      expect(b.skills[0]).toMatchObject({ scope: 'user', name: 'global-skill' });
      expect(b.agents[0]).toMatchObject({ scope: 'user', name: 'helper' });
      expect(b.mcpServers[0]).toMatchObject({ scope: 'user', name: 'global' });
      expect(b.hooks[0]).toMatchObject({ scope: 'user', event: 'sessionStart', command: 'echo hi' });
      expect(b.permissions?.allow).toEqual(['bash(git)']);
    } finally {
      await removeDir(home);
    }
  });

  it('detects Cursor projects', async () => {
    expect(await cursorAdapter.detect(fixtureDir('cursor'))).toBe(true);
    expect(await cursorAdapter.detect(fixtureDir('grok'))).toBe(false);
    expect(await cursorAdapter.detect(fixtureDir('copilot'))).toBe(false);
  });
});

describe('cursor adapter — plan', () => {
  it('writes the fixture back with .mdc rules, skills, agents, MCP, hooks and permissions', async () => {
    const b = await readFixture('cursor');
    const out = await makeTempDir();
    try {
      const plan = cursorAdapter.plan(b, { kinds: ALL });
      expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
      expect(plan.diagnostics.some((d) => d.code === 'model' && d.kind === 'agents' && d.item === 'security-auditor')).toBe(true);
      const paths = plan.files.map((f) => f.path).sort();
      expect(paths).toContain('AGENTS.md');
      expect(paths).toContain('packages/web/AGENTS.md');
      expect(paths).toContain('.cursor/rules/always.mdc');
      expect(paths).toContain('.cursor/rules/backend-api.mdc');
      expect(paths).toContain('.cursor/rules/migrations.mdc');
      expect(paths).toContain('.cursor/skills/react-patterns/SKILL.md');
      expect(paths).toContain('.cursor/skills/react-patterns/references/patterns.md');
      expect(paths).toContain('.cursor/agents/security-auditor.md');
      expect(paths).toContain('.cursor/mcp.json');
      expect(paths).toContain('.cursor/hooks.json');
      expect(paths).toContain('.cursor/permissions.json');

      await writePlan(out, plan.files);
      const always = parseFrontmatter(await fs.readFile(path.join(out, '.cursor/rules/always.mdc'), 'utf8'));
      expect(always.data).toEqual({ alwaysApply: true });
      const backend = parseFrontmatter(await fs.readFile(path.join(out, '.cursor/rules/backend-api.mdc'), 'utf8'));
      expect(backend.data).toMatchObject({
        globs: 'src/api/**/*.ts, src/api/**/*.tsx',
        description: 'Backend API route conventions',
        alwaysApply: false,
      });
      const migrations = parseFrontmatter(await fs.readFile(path.join(out, '.cursor/rules/migrations.mdc'), 'utf8'));
      expect(migrations.data).toEqual({ alwaysApply: false });

      const react = parseFrontmatter(
        await fs.readFile(path.join(out, '.cursor/skills/react-patterns/SKILL.md'), 'utf8'),
      );
      expect(react.data).toMatchObject({
        name: 'react-patterns',
        paths: ['**/*.tsx', 'packages/ui/**/*.ts'],
        icon: 'code',
        color: 'blue',
        metadata: { owner: 'ui-team', version: '1.0' },
      });
      const release = parseFrontmatter(
        await fs.readFile(path.join(out, '.cursor/skills/release-checklist/SKILL.md'), 'utf8'),
      );
      expect(release.data['disable-model-invocation']).toBe(true);
      expect(release.data.paths).toEqual(['docs/**/*.md', 'CHANGELOG.md']);

      const auditor = parseFrontmatter(
        await fs.readFile(path.join(out, '.cursor/agents/security-auditor.md'), 'utf8'),
      );
      expect(auditor.data).toMatchObject({
        name: 'security-auditor',
        model: 'composer-2.5',
        readonly: true,
        is_background: true,
      });
      const writer = parseFrontmatter(await fs.readFile(path.join(out, '.cursor/agents/test-writer.md'), 'utf8'));
      expect(writer.data).toMatchObject({ name: 'test-writer' });
      expect(writer.data.readonly).toBeUndefined();

      const mcp = JSON.parse(await fs.readFile(path.join(out, '.cursor/mcp.json'), 'utf8'));
      expect(mcp.mcpServers['docs'].headers.Authorization).toBe('Bearer super-secret-header-token');
      expect(mcp.mcpServers['docs'].auth).toEqual({
        CLIENT_ID: '${env:MCP_CLIENT_ID}',
        CLIENT_SECRET: 'super-secret-client-secret',
      });
      expect(mcp.mcpServers['local-tools'].envFile).toBe('.env.local');
      expect(mcp.mcpServers['local-tools'].args).toEqual(['${workspaceFolder}/tools/mcp_server.py']);

      const hooks = JSON.parse(await fs.readFile(path.join(out, '.cursor/hooks.json'), 'utf8'));
      expect(hooks.version).toBe(1);
      expect(hooks.hooks.afterFileEdit[0]).toMatchObject({ command: '.cursor/hooks/format.sh', timeout: 30 });
      expect(hooks.hooks.beforeShellExecution[0]).toMatchObject({ matcher: 'curl|wget|nc' });
      expect(hooks.hooks.preToolUse[0]).toMatchObject({ type: 'prompt', failClosed: true, timeout: 10 });
      expect(hooks.hooks.stop[0]).toMatchObject({ loop_limit: 3 });
      expect(hooks.hooks.beforeSubmitPrompt[0]).toMatchObject({ matcher: 'Shell|Read|Write' });

      const perms = JSON.parse(await fs.readFile(path.join(out, '.cursor/permissions.json'), 'utf8'));
      expect(perms).toEqual({
        mcpAllowlist: ['github:*', 'linear:list_issues'],
        terminalAllowlist: ['git', 'npm', 'npm:install*'],
        autoRun: {
          allow_instructions: ['Read-only inspections of build artifacts under ./dist are fine.'],
          block_instructions: ['Never run database migrations against the production schema in this repo.'],
        },
      });
    } finally {
      await removeDir(out);
    }
  });

  it('converts Claude Code artifacts with commands -> skills and loss diagnostics', async () => {
    const claude = await readFixture('claude-code');
    const plan = cursorAdapter.plan(claude, { kinds: ALL });
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);

    const apiRule = parseFrontmatter(
      plan.files.find((f) => f.path === '.cursor/rules/api.mdc')!.content as string,
    );
    expect(apiRule.data).toMatchObject({
      globs: 'src/api/**/*.ts, src/api/**/*.tsx',
      alwaysApply: false,
    });
    const styleRule = parseFrontmatter(
      plan.files.find((f) => f.path === '.cursor/rules/style.mdc')!.content as string,
    );
    expect(styleRule.data).toEqual({ alwaysApply: true });

    const deploy = parseFrontmatter(
      plan.files.find((f) => f.path === '.cursor/skills/deploy/SKILL.md')!.content as string,
    );
    expect(deploy.data).toMatchObject({ name: 'deploy', 'disable-model-invocation': true });
    expect(deploy.data['allowed-tools']).toBeUndefined();
    expect(deploy.body).toContain("Deploy the user's arguments");
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'skills' && d.item === 'deploy')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'skills' && d.item === 'deploy' && d.field === 'allowedTools')).toBe(true);

    const review = parseFrontmatter(
      plan.files.find((f) => f.path === '.cursor/skills/review/SKILL.md')!.content as string,
    );
    expect(review.data).toMatchObject({ name: 'review', 'disable-model-invocation': true });
    expect(review.body).toContain("Review the user's arguments");
    expect(plan.diagnostics.some((d) => d.code === 'approximated' && d.kind === 'commands' && d.item === 'review')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'model' && d.kind === 'commands' && d.item === 'review')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'commands' && d.item === 'review' && d.message.includes('argumentHint'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'commands' && d.item === 'review' && d.message.includes('allowedTools'))).toBe(true);

    const agent = parseFrontmatter(
      plan.files.find((f) => f.path === '.cursor/agents/code-reviewer.md')!.content as string,
    );
    expect(agent.data).toMatchObject({ name: 'code-reviewer', description: 'Reviews code for quality and best practices' });
    expect(agent.data.model).toBe('sonnet');
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'agents' && d.item === 'code-reviewer')).toBe(true);

    const mcp = JSON.parse(plan.files.find((f) => f.path === '.cursor/mcp.json')!.content as string);
    expect(mcp.mcpServers['local-tools'].env.API_KEY).toBe('super-secret-env-value');
    expect(mcp.mcpServers['api-server'].headers.Authorization).toBe('Bearer super-secret-header-token');
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'mcp' && d.field === 'timeoutMs' && d.message.includes('timeoutMs'))).toBe(true);

    expect(plan.files.some((f) => f.path === '.cursor/hooks.json')).toBe(true);
    const hooks = JSON.parse(plan.files.find((f) => f.path === '.cursor/hooks.json')!.content as string);
    expect(hooks.hooks.preToolUse[0].command).toBe('.claude/hooks/block-rm.sh');
    expect(hooks.hooks.beforeSubmitPrompt[0]).toMatchObject({ type: 'prompt' });
    expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'hooks' && d.item === 'sessionStart:startup')).toBe(true);

    const perms = JSON.parse(plan.files.find((f) => f.path === '.cursor/permissions.json')!.content as string);
    expect(perms.mcpAllowlist).toEqual(['api-server:*']);
    expect(perms.terminalAllowlist).toEqual(['npm run']);
    expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'permissions' && d.item === 'read(./.env)')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'permissions' && d.item === 'bash(git push *)')).toBe(true);
  });

  it('handles generic bundle fallbacks and secret preservation', async () => {
    const generic = {
      source: 'agents-md' as const,
      instructions: [
        { name: 'root', scope: 'project' as const, dir: '', body: '# Root\n' },
        { name: 'user', scope: 'user' as const, dir: '', body: 'User rules\n' },
      ],
      rules: [
        { name: 'glob-rule', scope: 'project' as const, activation: 'glob' as const, globs: ['src/**/*.ts'], body: 'Glob.' },
        { name: 'glob-empty', scope: 'project' as const, activation: 'glob' as const, globs: [], body: 'Empty glob.' },
        { name: 'model-rule', scope: 'project' as const, activation: 'model' as const, body: 'Model.' },
        {
          name: 'manual-rule',
          scope: 'project' as const,
          description: 'Manual desc',
          activation: 'manual' as const,
          body: 'Manual.',
        },
        {
          name: 'always-rule',
          scope: 'project' as const,
          activation: 'always' as const,
          globs: ['ignored/**'],
          body: 'Always.',
        },
      ],
      skills: [
        {
          name: 'bad-skill',
          scope: 'project' as const,
          description: '',
          body: 'Run {{ARGS}}',
          files: [{ path: '../evil', content: new Uint8Array([1]) }],
          allowedTools: ['read'],
          license: 'MIT',
          compatibility: 'Node 24',
          metadata: { owner: 'team' },
        },
      ],
      commands: [
        {
          name: 'ship',
          scope: 'project' as const,
          body: 'Ship {{ARGS}}',
          model: 'opus',
          agent: 'deployer',
          allowedTools: ['bash(npm run *)'],
        },
      ],
      agents: [
        {
          name: 'reader',
          scope: 'project' as const,
          description: 'Reads only',
          body: 'Read.',
          tools: ['read', 'grep'],
        },
        {
          name: 'writer',
          scope: 'project' as const,
          description: 'Writes',
          body: 'Write.',
          tools: ['read', 'edit'],
          mode: 'primary' as const,
        },
        {
          name: 'partial',
          scope: 'project' as const,
          description: 'Partial deny',
          body: 'Partial.',
          disallowedTools: ['write'],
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
          args: ['srv.js'],
          env: { API_KEY: 'cursor-secret-env' },
          cwd: '/srv',
          timeoutMs: 5000,
          includeTools: ['a'],
          excludeTools: ['b'],
        },
        {
          name: 'remote',
          scope: 'project' as const,
          transport: 'http' as const,
          url: 'https://example.com/mcp',
          headers: { Authorization: 'Bearer cursor-secret-header', 'X-Token': '${TOKEN}' },
        },
      ],
      hooks: [
        {
          event: 'notification' as const,
          type: 'command' as const,
          command: 'echo notify',
          scope: 'project' as const,
        },
        {
          event: 'preToolUse' as const,
          type: 'http' as const,
          url: 'https://example.com/hook',
          scope: 'project' as const,
        },
        {
          event: 'fileSave' as const,
          type: 'command' as const,
          command: 'echo save',
          timeoutMs: 2000,
          scope: 'project' as const,
        },
      ],
      permissions: {
        allow: ['read(./src/**)', 'bash(git)', 'bash(npm install express)', 'bash', 'mcp:github:*'],
        ask: ['bash(git push *)'],
        deny: ['read(./.env)'],
      },
      diagnostics: [],
    };
    const plan = cursorAdapter.plan(generic, { kinds: ALL });
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    const paths = plan.files.map((f) => f.path);
    expect(paths).toContain('AGENTS.md');
    expect(paths).toContain('.cursor/rules/glob-rule.mdc');
    expect(paths).toContain('.cursor/rules/glob-empty.mdc');
    expect(paths).toContain('.cursor/rules/model-rule.mdc');
    expect(paths).toContain('.cursor/skills/ship/SKILL.md');
    expect(paths).toContain('.cursor/skills/bad-skill/SKILL.md');
    expect(paths).toContain('.cursor/agents/reader.md');
    expect(paths).toContain('.cursor/agents/writer.md');
    expect(paths).toContain('.cursor/mcp.json');
    expect(paths).toContain('.cursor/hooks.json');
    expect(paths).toContain('.cursor/permissions.json');

    const modelRule = parseFrontmatter(
      plan.files.find((f) => f.path === '.cursor/rules/model-rule.mdc')!.content as string,
    );
    expect(modelRule.data).toMatchObject({ alwaysApply: false, description: 'model-rule' });
    const manualRule = parseFrontmatter(
      plan.files.find((f) => f.path === '.cursor/rules/manual-rule.mdc')!.content as string,
    );
    expect(manualRule.data).toEqual({ alwaysApply: false });
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'rules' && d.item === 'manual-rule' && d.field === 'description')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'rules' && d.item === 'glob-empty')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'rules' && d.item === 'always-rule')).toBe(true);

    const badSkill = parseFrontmatter(
      plan.files.find((f) => f.path === '.cursor/skills/bad-skill/SKILL.md')!.content as string,
    );
    expect(badSkill.body.trim()).toBe("Run the user's arguments");
    expect(badSkill.data.metadata).toEqual({ owner: 'team' });
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'skills' && d.item === 'bad-skill' && d.field === 'allowedTools' && d.message.includes('allowedTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'skills' && d.item === 'bad-skill' && d.field === 'license' && d.message.includes('license'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'skills' && d.item === 'bad-skill' && d.field === 'compatibility' && d.message.includes('compatibility'))).toBe(true);

    const ship = parseFrontmatter(
      plan.files.find((f) => f.path === '.cursor/skills/ship/SKILL.md')!.content as string,
    );
    expect(ship.data['disable-model-invocation']).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'commands' && d.item === 'ship' && d.message.includes('allowedTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'model' && d.kind === 'commands' && d.item === 'ship')).toBe(true);

    const reader = parseFrontmatter(plan.files.find((f) => f.path === '.cursor/agents/reader.md')!.content as string);
    expect(reader.data.readonly).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'approximated' && d.kind === 'agents' && d.item === 'reader')).toBe(true);
    const writer = parseFrontmatter(plan.files.find((f) => f.path === '.cursor/agents/writer.md')!.content as string);
    expect(writer.data.readonly).toBeUndefined();
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'agents' && d.item === 'writer')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'agents' && d.item === 'partial')).toBe(true);

    const mcp = JSON.parse(plan.files.find((f) => f.path === '.cursor/mcp.json')!.content as string);
    expect(mcp.mcpServers.tools.env.API_KEY).toBe('cursor-secret-env');
    expect(mcp.mcpServers.remote.headers).toEqual({
      Authorization: 'Bearer cursor-secret-header',
      'X-Token': '${env:TOKEN}',
    });
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'mcp' && d.field === 'cwd' && d.message.includes('cwd'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'mcp' && d.field === 'timeoutMs' && d.message.includes('timeoutMs'))).toBe(true);
    // A disabled server must not come out enabled: it is left out.
    expect(plan.diagnostics.filter((d) => d.kind === 'mcp' && d.item === 'switched-off')).toEqual([
      expect.objectContaining({ level: 'warn', code: 'dropped', message: expect.stringContaining('enabled:false') }),
    ]);
    expect(plan.files.some((f) => typeof f.content === 'string' && f.content.includes('switched-off'))).toBe(false);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'mcp' && d.field === 'excludeTools' && d.message.includes('excludeTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'mcp' && d.message.includes('tools allowlist'))).toBe(true);

    const hooks = JSON.parse(plan.files.find((f) => f.path === '.cursor/hooks.json')!.content as string);
    expect(hooks.hooks.afterFileEdit[0]).toMatchObject({ command: 'echo save', timeout: 2 });
    expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'hooks' && d.message.includes('notification'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'hooks' && d.message.includes('HTTP hook'))).toBe(true);

    const perms = JSON.parse(plan.files.find((f) => f.path === '.cursor/permissions.json')!.content as string);
    expect(perms).toEqual({
      mcpAllowlist: ['github:*'],
      terminalAllowlist: ['npm:install express'],
    });
    // `git` alone would allow every git command there.
    expect(plan.diagnostics.some((d) => d.level === 'warn' && d.code === 'dropped' && d.kind === 'permissions' && d.item === 'bash(git)')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'permissions' && d.item === 'bash' && d.field === undefined)).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'permissions' && d.item === 'read(./src/**)')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'permissions' && d.item === 'bash(git push *)')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'permissions' && d.item === 'read(./.env)')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'unverified' && d.kind === 'instructions' && d.item === 'user')).toBe(true);

    const serialized = JSON.stringify(plan.diagnostics);
    expect(serialized).not.toContain('cursor-secret-env');
    expect(serialized).not.toContain('cursor-secret-header');
  });

  it('maps Copilot oauthClientId to Cursor auth and reports tools drop', async () => {
    const copilot = await readFixture('copilot');
    const plan = cursorAdapter.plan(copilot, { kinds: ALL });
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    const mcp = JSON.parse(plan.files.find((f) => f.path === '.cursor/mcp.json')!.content as string);
    expect(mcp.mcpServers.context7.auth).toEqual({ CLIENT_ID: 'context7-client-id' });
    expect(mcp.mcpServers['local-tools'].env.API_KEY).toBe('super-secret-env-value');
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'mcp' && d.item === 'local-tools')).toBe(true);
  });
});
