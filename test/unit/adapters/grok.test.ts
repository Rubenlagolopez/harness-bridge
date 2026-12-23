import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { describe, expect, it } from 'vitest';
import { grokAdapter, grokPlaceholders } from '../../../src/adapters/grok.js';
import {
  fromCanonicalEvent,
  fromCanonicalTool,
  parseFrontmatter,
  readHarnessDetailed,
  toCanonicalEvent,
  toCanonicalTool,
} from '../../../src/index.js';
import { ALL, fixtureDir, makeTempDir, readFixture, removeDir, writePlan } from '../../helpers.js';

describe('grok adapter — maps and placeholders', () => {
  it('maps Terminal UI tools, MCP naming and PascalCase hook events both ways', () => {
    expect(toCanonicalTool('grok', 'Bash')).toMatchObject({ name: 'bash', known: true });
    expect(toCanonicalTool('grok', 'Read')).toMatchObject({ name: 'read', known: true });
    expect(toCanonicalTool('grok', 'Edit')).toMatchObject({ name: 'edit', known: true });
    expect(fromCanonicalTool('grok', 'bash')).toMatchObject({ name: 'Bash', known: true });
    expect(fromCanonicalTool('grok', 'webfetch')).toMatchObject({ name: 'WebFetch', known: true });
    expect(toCanonicalTool('grok', 'linear__list_issues')).toMatchObject({
      name: 'mcp:linear:list_issues',
      known: true,
    });
    expect(fromCanonicalTool('grok', 'mcp:linear:list_issues')).toMatchObject({
      name: 'linear__list_issues',
      known: true,
    });

    expect(toCanonicalEvent('grok', 'PreToolUse')).toBe('preToolUse');
    expect(toCanonicalEvent('grok', 'UserPromptSubmit')).toBe('userPromptSubmit');
    expect(toCanonicalEvent('grok', 'PostToolUseFailure')).toBe('other:PostToolUseFailure');
    expect(fromCanonicalEvent('grok', 'preToolUse')).toBe('PreToolUse');
    expect(fromCanonicalEvent('grok', 'stop')).toBe('Stop');
    expect(fromCanonicalEvent('grok', 'fileSave')).toBeUndefined();
  });

  it('falls back to readable text because Grok skills/commands have no placeholder syntax', () => {
    expect(grokPlaceholders.toCanonical('Use $1 literally')).toBe('Use $1 literally');
    const res = grokPlaceholders.fromCanonical('Deploy {{ARGS}} with {{SHELL:git status}}');
    expect(res.text).toBe("Deploy the user's arguments with the output of `git status`");
    expect(res.diagnostics).toHaveLength(2);
    expect(res.diagnostics.every((d) => d.code === 'lossy')).toBe(true);
  });
});

describe('grok adapter — read', () => {
  it('reads AGENTS.md, plain .md rules and skills', async () => {
    const b = await readFixture('grok');
    expect(b.instructions.map((i) => i.name)).toEqual(['agents-md', 'packages-cli-agents-md']);
    expect(b.instructions.map((i) => i.dir)).toEqual(['', 'packages/cli']);
    expect(b.instructions[0]?.body).toContain('Use TypeScript for all new files');

    expect(b.rules.map((r) => r.name)).toEqual(['security', 'style']);
    expect(b.rules.every((r) => r.activation === 'always')).toBe(true);
    expect(b.rules[1]?.body).toContain('Prefer small, single-purpose modules.');

    expect(b.skills.map((s) => s.name)).toEqual(['code-review', 'release-notes']);
    const review = b.skills[0]!;
    expect(review.description).toBe('Review changes for correctness and regressions.');
    expect(review.disableModelInvocation).toBe(false);
    expect(review.allowedTools).toEqual(['bash(git diff *)', 'read']);
    expect(review.metadata).toEqual({ owner: 'quality-team' });
    expect(review.license).toBe('MIT');
    expect(review.compatibility).toBe('Requires git');
    expect(review.files.map((f) => f.path)).toEqual(['references/checklist.md', 'scripts/run.sh']);
    expect(review.paths).toEqual(['src/**/*.ts', 'src/**/*.tsx']);
    expect(review.extra?.['grok']?.frontmatter).toEqual({
      'when-to-use': 'When the user asks for a code review or before committing.',
    });
    const notes = b.skills[1]!;
    expect(notes.disableModelInvocation).toBe(true);
    expect(notes.allowedTools).toEqual(['bash(git log *)', 'read']);
  });

  it('reads agents, config.toml MCP/permissions, preserved config extras and hooks', async () => {
    const b = await readFixture('grok');
    expect(b.agents.map((a) => a.name)).toEqual(['explorer', 'planner']);
    const explorer = b.agents[0]!;
    expect(explorer.description).toContain('Explores the repository');
    expect(explorer.model).toBe('grok-4-fast');
    expect(explorer.disallowedTools).toEqual(['bash', 'edit', 'write']);
    expect(explorer.extra).toBeUndefined();
    expect(b.agents[1]?.model).toBeUndefined();

    expect(b.mcpServers.map((m) => m.name)).toEqual(['filesystem', 'linear']);
    const filesystem = b.mcpServers[0]!;
    expect(filesystem).toMatchObject({
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/path/to/dir'],
      env: { API_KEY: '${MY_API_KEY}' },
      timeoutMs: 120000,
    });
    expect(filesystem.extra?.['grok']).toEqual({ startup_timeout_sec: 45 });
    const linear = b.mcpServers[1]!;
    expect(linear).toMatchObject({
      transport: 'http',
      url: 'https://mcp.linear.app/mcp',
      headers: { 'x-mcp-session-id': '{{session_id}}' },
    });
    expect(b.extra?.['grok']?.config).toEqual({ plugins: { paths: ['./team-plugins'] } });

    expect(b.permissions).toEqual({
      allow: [
        'bash(git *)',
        'read(src/**/*.ts)',
        'mcp:linear:list_issues',
        'webfetch(docs.github.com)',
      ],
      ask: ['edit(src/**/*.rs)'],
      deny: ['bash(rm -rf *)'],
    });

    expect(b.hooks.map((h) => h.event)).toEqual([
      'other:PostToolUseFailure',
      'preToolUse',
      'sessionStart',
      'userPromptSubmit',
    ]);
    const failure = b.hooks[0]!;
    expect(failure).toMatchObject({
      type: 'http',
      matcher: 'edit|write',
      url: 'https://hooks.example.com/grok/post-failure',
      timeoutMs: 10000,
    });
    expect(failure.extra?.['grok']?.file).toBe('.grok/hooks/guard.json');
    const pre = b.hooks[1]!;
    expect(pre).toMatchObject({
      event: 'preToolUse',
      matcher: 'bash',
      type: 'command',
      command: '.grok/hooks/block-rm.sh',
      timeoutMs: 15000,
    });
    expect(pre.extra?.['grok']).toEqual({
      file: '.grok/hooks/guard.json',
      failClosed: true,
    });
    expect(b.hooks[2]).toMatchObject({
      event: 'sessionStart',
      type: 'command',
      command: '.grok/hooks/session-start.sh',
    });
    expect(b.hooks[3]).toMatchObject({
      event: 'userPromptSubmit',
      type: 'command',
      command: '.grok/hooks/log-prompt.sh',
      timeoutMs: 30000,
    });
  });

  it('tolerates malformed TOML/JSON/YAML and drops unsupported prompt hook handlers', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.grok', 'rules'), { recursive: true });
      await fs.mkdir(path.join(dir, '.grok', 'skills', 'broken'), { recursive: true });
      await fs.mkdir(path.join(dir, '.grok', 'agents'), { recursive: true });
      await fs.mkdir(path.join(dir, '.grok', 'hooks'), { recursive: true });
      await fs.writeFile(
        path.join(dir, '.grok', 'config.toml'),
        '[mcp_servers.bad]\nstartup_timeout_sec = 5\n[permission]\nrules = "not-an-array"\n',
      );
      await fs.writeFile(
        path.join(dir, '.grok', 'rules', 'plain.md'),
        '---\ndescription: metadata is stripped\n---\nPlain rule body.\n',
      );
      await fs.writeFile(path.join(dir, '.grok', 'skills', 'broken', 'SKILL.md'), '---\ndescription: [oops\n---\nBody\n');
      await fs.writeFile(path.join(dir, '.grok', 'agents', 'broken.md'), '---\nname: [oops\n---\nBody\n');
      await fs.writeFile(path.join(dir, '.grok', 'hooks', 'bad.json'), '{ "hooks": ');
      await fs.writeFile(
        path.join(dir, '.grok', 'hooks', 'prompt.json'),
        JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'prompt', prompt: 'block it' }] }] } }),
      );
      const b = await grokAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.diagnostics.some((d) => d.code === 'parse-error')).toBe(true);
      expect(b.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'hooks')).toBe(true);
      expect(b.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'rules' && d.item === 'plain')).toBe(true);
      expect(b.diagnostics.every((d) => d.level === 'warn')).toBe(true);
      expect(b.mcpServers).toEqual([]);
      expect(b.permissions).toEqual({ allow: [], ask: [], deny: [] });
      expect(b.rules[0]).toMatchObject({ name: 'plain', activation: 'always', body: 'Plain rule body.' });
      expect(b.skills.map((s) => s.name)).toEqual(['broken']);
      expect(b.agents).toEqual([]);
      expect(b.hooks).toEqual([]);
    } finally {
      await removeDir(dir);
    }
  });

  it('tolerates a completely invalid config.toml', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.grok'), { recursive: true });
      await fs.writeFile(path.join(dir, '.grok', 'config.toml'), 'this is [not valid toml');
      const b = await grokAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.mcpServers).toEqual([]);
      expect(b.permissions).toBeUndefined();
      expect(b.diagnostics.some((d) => d.code === 'parse-error' && d.kind === 'permissions')).toBe(true);
    } finally {
      await removeDir(dir);
    }
  });

  it('reads user scope from ~/.grok layout', async () => {
    const home = await makeTempDir();
    try {
      await fs.mkdir(path.join(home, '.grok', 'rules'), { recursive: true });
      await fs.mkdir(path.join(home, '.grok', 'skills', 'global-skill'), { recursive: true });
      await fs.mkdir(path.join(home, '.grok', 'agents'), { recursive: true });
      await fs.mkdir(path.join(home, '.grok', 'hooks'), { recursive: true });
      await fs.writeFile(path.join(home, '.grok', 'rules', 'global.md'), '# Global rule\n');
      await fs.writeFile(
        path.join(home, '.grok', 'skills', 'global-skill', 'SKILL.md'),
        '---\nname: global-skill\ndescription: Global skill\n---\nDo global things.\n',
      );
      await fs.writeFile(
        path.join(home, '.grok', 'agents', 'helper.md'),
        '---\nname: helper\ndescription: Global helper\n---\nHelp globally.\n',
      );
      await fs.writeFile(
        path.join(home, '.grok', 'hooks', 'user.json'),
        JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } }),
      );
      await fs.writeFile(
        path.join(home, '.grok', 'config.toml'),
        '[mcp_servers.global]\ncommand = "node"\n[permission]\nallow = ["Read"]\n',
      );
      const detail = await readHarnessDetailed('grok', { src: home, scope: 'user' });
      const b = detail.bundle;
      expect(b.rules[0]).toMatchObject({ scope: 'user', name: 'global', activation: 'always' });
      expect(b.skills[0]).toMatchObject({ scope: 'user', name: 'global-skill' });
      expect(b.agents[0]).toMatchObject({ scope: 'user', name: 'helper' });
      expect(b.mcpServers[0]).toMatchObject({ scope: 'user', name: 'global' });
      expect(b.hooks[0]).toMatchObject({ scope: 'user', event: 'sessionStart', command: 'echo hi' });
      expect(b.permissions?.allow).toEqual(['read']);
    } finally {
      await removeDir(home);
    }
  });

  it('detects Grok Terminal UI projects', async () => {
    expect(await grokAdapter.detect(fixtureDir('grok'))).toBe(true);
    expect(await grokAdapter.detect(fixtureDir('cursor'))).toBe(false);
    expect(await grokAdapter.detect(fixtureDir('copilot'))).toBe(false);
  });
});

describe('grok adapter — plan', () => {
  it('writes the fixture back with .grok layout, config.toml and PascalCase hooks', async () => {
    const b = await readFixture('grok');
    const out = await makeTempDir();
    try {
      const plan = grokAdapter.plan(b, { kinds: ALL });
      expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
      expect(plan.diagnostics.some((d) => d.code === 'model' && d.kind === 'agents' && d.item === 'explorer')).toBe(true);
      const paths = plan.files.map((f) => f.path).sort();
      expect(paths).toEqual([
        '.grok/agents/explorer.md',
        '.grok/agents/planner.md',
        '.grok/config.toml',
        '.grok/hooks/guard.json',
        '.grok/rules/security.md',
        '.grok/rules/style.md',
        '.grok/skills/code-review/SKILL.md',
        '.grok/skills/code-review/references/checklist.md',
        '.grok/skills/code-review/scripts/run.sh',
        '.grok/skills/release-notes/SKILL.md',
        'AGENTS.md',
        'packages/cli/AGENTS.md',
      ]);

      await writePlan(out, plan.files);
      const style = await fs.readFile(path.join(out, '.grok/rules/style.md'), 'utf8');
      expect(style).toContain('Prefer small, single-purpose modules.');
      expect(style.startsWith('---')).toBe(false);

      const review = parseFrontmatter(
        await fs.readFile(path.join(out, '.grok/skills/code-review/SKILL.md'), 'utf8'),
      );
      expect(review.data).toMatchObject({
        name: 'code-review',
        'disable-model-invocation': false,
        'allowed-tools': ['Bash(git diff *)', 'Read'],
        license: 'MIT',
        compatibility: 'Requires git',
        metadata: { owner: 'quality-team' },
        'when-to-use': 'When the user asks for a code review or before committing.',
        paths: ['src/**/*.ts', 'src/**/*.tsx'],
      });
      const explorer = parseFrontmatter(await fs.readFile(path.join(out, '.grok/agents/explorer.md'), 'utf8'));
      expect(explorer.data).toMatchObject({
        name: 'explorer',
        model: 'grok-4-fast',
        readonly: true,
      });
      expect(explorer.data.is_background).toBeUndefined();

      const hooks = JSON.parse(await fs.readFile(path.join(out, '.grok/hooks/guard.json'), 'utf8'));
      expect(Object.keys(hooks)).toEqual(['hooks']);
      expect(Object.keys(hooks.hooks)).toEqual([
        'PostToolUseFailure',
        'PreToolUse',
        'SessionStart',
        'UserPromptSubmit',
      ]);
      expect(hooks.hooks.PreToolUse[0]).toMatchObject({ matcher: 'Bash' });
      expect(hooks.hooks.PreToolUse[0].hooks[0]).toMatchObject({
        type: 'command',
        command: '.grok/hooks/block-rm.sh',
        timeout: 15,
        failClosed: true,
      });
      expect(hooks.hooks.PostToolUseFailure[0]).toMatchObject({ matcher: 'Edit|Write' });
      expect(hooks.hooks.PostToolUseFailure[0].hooks[0]).toMatchObject({
        type: 'http',
        url: 'https://hooks.example.com/grok/post-failure',
        timeout: 10,
      });

      const config = parseToml(await fs.readFile(path.join(out, '.grok/config.toml'), 'utf8')) as any;
      expect(config.mcp_servers.filesystem).toMatchObject({
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-filesystem', '/path/to/dir'],
        env: { API_KEY: '${MY_API_KEY}' },
        startup_timeout_sec: 45,
        tool_timeout_sec: 120,
      });
      expect(config.mcp_servers.linear).toMatchObject({
        url: 'https://mcp.linear.app/mcp',
        headers: { 'x-mcp-session-id': '{{session_id}}' },
      });
      expect(config.permission).toEqual({
        allow: ['Bash(git *)', 'Read(src/**/*.ts)', 'MCPTool(linear__list_issues)', 'WebFetch(docs.github.com)'],
        ask: ['Edit(src/**/*.rs)'],
        deny: ['Bash(rm -rf *)'],
      });
      expect(config.plugins).toEqual({ paths: ['./team-plugins'] });
    } finally {
      await removeDir(out);
    }
  });

  it('converts Claude Code artifacts with rules, commands -> skills, config.toml and hooks', async () => {
    const claude = await readFixture('claude-code');
    const plan = grokAdapter.plan(claude, { kinds: ALL });
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);

    const apiRule = plan.files.find((f) => f.path === '.grok/rules/api.md')!;
    expect(apiRule.content as string).toContain('Applies to files matching `src/api/**/*.ts`, `src/api/**/*.tsx`.');
    expect(apiRule.content as string).toContain('All API endpoints must include input validation');
    expect(plan.diagnostics.some((d) => d.code === 'approximated' && d.kind === 'rules' && d.item === 'api')).toBe(true);
    const styleRule = plan.files.find((f) => f.path === '.grok/rules/style.md')!;
    expect(styleRule.content as string).not.toContain('Applies to files matching');

    const deploy = parseFrontmatter(
      plan.files.find((f) => f.path === '.grok/skills/deploy/SKILL.md')!.content as string,
    );
    expect(deploy.data).toMatchObject({
      name: 'deploy',
      'disable-model-invocation': true,
      'allowed-tools': ['Bash(git status)', 'Bash(npm run build)', 'Read'],
    });
    expect(deploy.body).toContain("Deploy the user's arguments");
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'skills' && d.item === 'deploy')).toBe(true);

    const review = parseFrontmatter(
      plan.files.find((f) => f.path === '.grok/skills/review/SKILL.md')!.content as string,
    );
    expect(review.data).toMatchObject({
      name: 'review',
      'disable-model-invocation': true,
      'argument-hint': '[focus]',
    });
    expect(review.data.model).toBeUndefined();
    expect(review.body).toContain("Review the user's arguments");
    expect(plan.diagnostics.some((d) => d.code === 'approximated' && d.kind === 'commands' && d.item === 'review')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'model' && d.kind === 'commands' && d.item === 'review')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'commands' && d.item === 'review' && d.message.includes('allowedTools'))).toBe(true);

    const agent = parseFrontmatter(
      plan.files.find((f) => f.path === '.grok/agents/code-reviewer.md')!.content as string,
    );
    expect(agent.data).toMatchObject({ name: 'code-reviewer', model: 'sonnet' });
    expect(agent.data.readonly).toBeUndefined();

    const configFile = plan.files.find((f) => f.path === '.grok/config.toml')!;
    const configText = configFile.content as string;
    expect(configText).toContain('super-secret-env-value');
    expect(configText).toContain('super-secret-header-token');
    const config = parseToml(configText) as any;
    expect(config.mcp_servers['local-tools'].tool_timeout_sec).toBe(30);
    expect(config.permission.allow).toEqual([
      'Bash(npm run *)',
      'Read(./src/**)',
      'MCPTool(api-server__*)',
    ]);
    expect(config.permission.ask).toEqual(['Bash(git push *)']);
    expect(config.permission.deny).toEqual([
      'Read(./.env)',
      'Read(./.env.*)',
      'Read(./secrets/**)',
      'Bash(curl *)',
      'Edit(./secrets/**)',
    ]);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'permissions' && d.item === 'write(./secrets/**)')).toBe(true);

    const hooks = JSON.parse(plan.files.find((f) => f.path === '.grok/hooks/hooks.json')!.content as string);
    expect(hooks.hooks.PreToolUse[0].hooks[0]).toMatchObject({ type: 'command', command: '.claude/hooks/block-rm.sh' });
    expect(hooks.hooks.SessionStart[0].hooks[0]).toMatchObject({
      type: 'http',
      url: 'https://hooks.example.com/session-start',
    });
    // Claude prompt hooks are dropped because the Terminal UI only supports command/http handlers.
    expect(hooks.hooks.UserPromptSubmit).toBeUndefined();
    expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'hooks' && d.item === 'userPromptSubmit')).toBe(true);
  });

  it('handles generic bundle fallbacks, diagnostics and secret preservation', async () => {
    const generic = {
      source: 'claude-code' as const,
      instructions: [{ name: 'user', scope: 'user' as const, dir: '', body: 'User rules\n' }],
      rules: [
        { name: 'always-desc', scope: 'project' as const, description: 'Always desc', activation: 'always' as const, body: 'Always.' },
        { name: 'glob-rule', scope: 'project' as const, description: 'Glob desc', activation: 'glob' as const, globs: ['src/**/*.ts'], body: 'Glob.' },
        { name: 'model-rule', scope: 'project' as const, description: 'Model desc', activation: 'model' as const, body: 'Model.' },
        { name: 'manual-rule', scope: 'project' as const, activation: 'manual' as const, body: 'Manual.' },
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
          description: 'Ship it',
          body: 'Ship {{ARGS}}',
          argumentHint: '[env]',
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
          disallowedTools: ['write'],
          mode: 'primary' as const,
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
          args: ['${workspaceFolder}/srv.js', '${env:HOME}'],
          env: { API_KEY: 'grok-secret-env' },
          cwd: '/srv',
          timeoutMs: 45000,
          includeTools: ['a'],
          excludeTools: ['b'],
        },
      ],
      hooks: [
        {
          event: 'fileSave' as const,
          type: 'command' as const,
          command: 'echo save',
          scope: 'project' as const,
        },
        {
          event: 'preToolUse' as const,
          matcher: 'bash',
          type: 'command' as const,
          command: 'echo pre',
          timeoutMs: 1500,
          scope: 'project' as const,
        },
        {
          event: 'sessionStart' as const,
          type: 'http' as const,
          url: 'https://example.com/hook',
          scope: 'project' as const,
        },
      ],
      permissions: {
        allow: ['bash(git *)', 'mcp:linear:list_issues', 'write(src/*.ts)', 'webfetch(docs.example.com)'],
        ask: ['read(./src/**)'],
        deny: ['glob(src/**)'],
      },
      extra: { 'claude-code': { settings: { $schema: 'https://example.com/schema.json' } } },
      diagnostics: [],
    };
    const plan = grokAdapter.plan(generic, { kinds: ALL });
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    const paths = plan.files.map((f) => f.path);
    expect(paths).toContain('AGENTS.md');
    expect(paths).toContain('.grok/rules/always-desc.md');
    expect(paths).toContain('.grok/skills/ship/SKILL.md');
    expect(paths).toContain('.grok/skills/bad-skill/SKILL.md');
    expect(paths).toContain('.grok/agents/reader.md');
    expect(paths).toContain('.grok/config.toml');
    expect(paths).toContain('.grok/hooks/hooks.json');

    expect(plan.diagnostics.some((d) => d.code === 'unverified' && d.kind === 'instructions' && d.item === 'user')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'rules' && d.item === 'always-desc' && d.field === 'description')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'approximated' && d.kind === 'rules' && d.item === 'glob-rule')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'approximated' && d.kind === 'rules' && d.item === 'model-rule')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'approximated' && d.kind === 'rules' && d.item === 'manual-rule')).toBe(true);
    const globRule = plan.files.find((f) => f.path === '.grok/rules/glob-rule.md')!.content as string;
    expect(globRule).toContain('Applies to files matching `src/**/*.ts`.');
    expect(globRule).toContain('Glob.');

    const badSkill = parseFrontmatter(
      plan.files.find((f) => f.path === '.grok/skills/bad-skill/SKILL.md')!.content as string,
    );
    expect(badSkill.body.trim()).toBe("Run the user's arguments");
    expect(badSkill.data).toMatchObject({
      'allowed-tools': ['Read'],
      license: 'MIT',
      compatibility: 'Node 24',
      metadata: { owner: 'team' },
    });
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'skills' && d.field === 'files' && d.message.includes('unsafe path'))).toBe(true);

    const ship = parseFrontmatter(
      plan.files.find((f) => f.path === '.grok/skills/ship/SKILL.md')!.content as string,
    );
    expect(ship.data).toMatchObject({
      name: 'ship',
      'disable-model-invocation': true,
      'argument-hint': '[env]',
    });
    expect(plan.diagnostics.some((d) => d.code === 'model' && d.kind === 'commands' && d.item === 'ship')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'commands' && d.item === 'ship' && d.message.includes('agent'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'commands' && d.item === 'ship' && d.message.includes('allowedTools'))).toBe(true);

    const reader = parseFrontmatter(plan.files.find((f) => f.path === '.grok/agents/reader.md')!.content as string);
    expect(reader.data.readonly).toBe(true);
    const writer = parseFrontmatter(plan.files.find((f) => f.path === '.grok/agents/writer.md')!.content as string);
    expect(writer.data.readonly).toBeUndefined();
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'agents' && d.item === 'writer')).toBe(true);

    const configText = plan.files.find((f) => f.path === '.grok/config.toml')!.content as string;
    expect(configText).toContain('grok-secret-env');
    const config = parseToml(configText) as any;
    expect(config.mcp_servers.tools).toMatchObject({
      command: 'node',
      args: ['${workspaceFolder}/srv.js', '${HOME}'],
      env: { API_KEY: 'grok-secret-env' },
      tool_timeout_sec: 45,
    });
    expect(config.mcp_servers.tools.startup_timeout_sec).toBeUndefined();
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'mcp' && d.message.includes('workspaceFolder'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'mcp' && d.field === 'cwd' && d.message.includes('cwd'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'mcp' && d.field === 'includeTools/excludeTools' && d.message.includes('includeTools'))).toBe(true);
    // A disabled server must not come out enabled: it is left out.
    expect(plan.diagnostics.filter((d) => d.kind === 'mcp' && d.item === 'switched-off')).toEqual([
      expect.objectContaining({ level: 'warn', code: 'dropped', message: expect.stringContaining('enabled:false') }),
    ]);
    expect(plan.files.some((f) => typeof f.content === 'string' && f.content.includes('switched-off'))).toBe(false);
    expect(config.permission).toEqual({
      allow: [
        'Bash(git *)',
        'MCPTool(linear__list_issues)',
        'Edit(src/*.ts)',
        'WebFetch(docs.example.com)',
      ],
      ask: ['Read(./src/**)'],
    });
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'permissions' && d.item === 'write(src/*.ts)')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'permissions' && d.item === 'glob(src/**)')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'permissions' && d.field?.includes('$schema') && d.message.includes('$schema'))).toBe(true);

    const hooks = JSON.parse(plan.files.find((f) => f.path === '.grok/hooks/hooks.json')!.content as string);
    expect(hooks.hooks.PreToolUse[0]).toMatchObject({ matcher: 'Bash' });
    expect(hooks.hooks.PreToolUse[0].hooks[0]).toMatchObject({ timeout: 1.5 });
    expect(hooks.hooks.SessionStart[0].hooks[0]).toMatchObject({ type: 'http', url: 'https://example.com/hook' });
    expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'hooks' && d.message.includes('fileSave'))).toBe(true);

    const serialized = JSON.stringify(plan.diagnostics);
    expect(serialized).not.toContain('grok-secret-env');
  });

  it('maps Cursor MCP env/auth and permissions when converting Cursor fixtures', async () => {
    const cursor = await readFixture('cursor');
    const plan = grokAdapter.plan(cursor, { kinds: ALL });
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    const configText = plan.files.find((f) => f.path === '.grok/config.toml')!.content as string;
    expect(configText).toContain('super-secret-header-token');
    const config = parseToml(configText) as any;
    expect(config.mcp_servers['local-tools'].env).toEqual({ API_KEY: '${API_KEY}' });
    expect(config.mcp_servers.docs.headers.Authorization).toBe('Bearer super-secret-header-token');
    expect(config.mcp_servers.docs.auth).toBeUndefined();
    expect(config.permission.allow).toEqual([
      'MCPTool(github__*)',
      'MCPTool(linear__list_issues)',
      'Bash(git)',
      'Bash(npm)',
      'Bash(npm:install*)',
    ]);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'mcp' && d.item === 'docs' && d.message.includes('auth'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'mcp' && d.message.includes('workspaceFolder'))).toBe(true);
  });
});
