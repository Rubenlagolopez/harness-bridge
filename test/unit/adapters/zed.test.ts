import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFrontmatter } from '../../../src/index.js';
import { zedAdapter } from '../../../src/adapters/zed.js';
import { ALL, fixtureDir, makeTempDir, readFixture, removeDir, writePlan } from '../../helpers.js';

describe('zed adapter — read', () => {
  it('loads only the first matching project instruction file and warns about shadowed files', async () => {
    const b = await readFixture('zed');
    expect(b.instructions.map((i) => i.name)).toEqual(['rules']);
    expect(b.instructions[0]?.sourcePath).toBe('.rules');
    expect(b.instructions[0]?.body).toContain('Run `cargo test`');
    expect(b.instructions[0]?.extra?.['zed']).toEqual({ file: '.rules' });
    const shadow = b.diagnostics.find(
      (d) => d.kind === 'instructions' && d.message.includes('AGENTS.md') && d.message.includes('shadowed'),
    );
    expect(shadow?.code).toBe('lossy');
  });

  it('reads flat .agents/skills with disable-model-invocation and supporting files, ignoring nested skills', async () => {
    const b = await readFixture('zed');
    expect(b.skills.map((s) => s.name)).toEqual(['code-review', 'deploy']);
    const review = b.skills[0]!;
    expect(review.description).toContain('Review code changes');
    expect(review.files.map((f) => f.path)).toEqual(['references/checklist.md']);
    const deploy = b.skills[1]!;
    expect(deploy.disableModelInvocation).toBe(true);
    expect(deploy.files.map((f) => f.path)).toEqual(['scripts/deploy.sh']);
    expect(Buffer.from(deploy.files[0]!.content).toString('utf8')).toContain('deploying');
    expect(b.diagnostics.some((d) => d.kind === 'skills' && d.code === 'unverified' && d.message.includes('Nested skill'))).toBe(true);
  });

  it('reads agent profiles as best-effort agents with tool toggles, model and profile extras', async () => {
    const b = await readFixture('zed');
    expect(b.agents.map((a) => a.name)).toEqual(['ask', 'writer']);
    const ask = b.agents[0]!;
    expect(ask).toMatchObject({
      description: 'Ask',
      body: '',
      mode: 'primary',
      tools: ['read', 'grep'],
      disallowedTools: ['bash', 'edit'],
      model: 'zed.dev/claude-sonnet-4-5',
    });
    expect(ask.extra?.['zed']?.profile).toEqual({
      enable_all_context_servers: false,
      context_servers: {
        'local-tools': { tools: { search: true, fetch: false } },
      },
    });
    const writer = b.agents[1]!;
    expect(writer).toMatchObject({
      description: 'Writer',
      tools: ['read', 'write', 'edit'],
      disallowedTools: ['bash'],
      model: 'anthropic/claude-sonnet-4-5',
    });
    expect(writer.extra?.['zed']?.profile).toEqual({ enable_all_context_servers: true });
  });

  it('reads MCP context_servers (stdio/http, enabled, timeout seconds, extension settings) and preserves settings extras', async () => {
    const b = await readFixture('zed');
    expect(b.mcpServers.map((m) => m.name)).toEqual([
      'disabled-server',
      'local-tools',
      'remote-server',
      'remote-with-options',
    ]);
    const local = b.mcpServers.find((m) => m.name === 'local-tools')!;
    expect(local).toMatchObject({
      transport: 'stdio',
      command: 'node',
      args: ['scripts/mcp-server.js', '--port', '3000'],
    });
    expect(local.env).toEqual({ API_KEY: 'zed-super-secret-env-value', CACHE_DIR: '/tmp/cache' });
    const disabled = b.mcpServers.find((m) => m.name === 'disabled-server')!;
    expect(disabled.enabled).toBe(false);
    const withOptions = b.mcpServers.find((m) => m.name === 'remote-with-options')!;
    expect(withOptions).toMatchObject({
      transport: 'http',
      url: 'https://mcp.example.com/options',
      timeoutMs: 45000,
      extra: { zed: { settings: { region: 'us-east-1' } } },
    });
    expect(withOptions.headers).toEqual({ 'X-Api-Key': 'zed-options-secret-key' });
    expect(b.extra?.['zed']).toEqual({
      settings: { context_server_timeout: 45 },
      agentSettings: { default_profile: 'ask' },
    });
  });

  it('reads agent.tool_permissions into canonical allow/ask/deny lists', async () => {
    const b = await readFixture('zed');
    expect(b.permissions).toEqual({
      allow: [
        'bash(^cargo\\s+(build|test|check))',
        'bash(^npm\\s+(install|test|run))',
        'mcp:local-tools:search',
      ],
      ask: ['*(*)', 'bash(*)', 'bash(sudo\\s+/)'],
      deny: ['bash(rm\\s+-rf)'],
    });
    expect(b.diagnostics.filter((d) => d.code === 'parse-error')).toEqual([]);
  });

  it('tolerates malformed JSONC settings, profiles, permissions and skills', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.zed'), { recursive: true });
      await fs.mkdir(path.join(dir, '.agents', 'skills', 'broken'), { recursive: true });
      await fs.writeFile(
        path.join(dir, '.zed', 'settings.json'),
        '{\n  // jsonc comment\n  "context_servers": { "bad": {}, "only-url": { "url": "https://x.example/mcp" } },\n  "agent": {\n    "profiles": { "p": { "name": "P", "tools": { "read_file": "yes", "grep": true } } },\n    "tool_permissions": {\n      "default": "maybe",\n      "tools": {\n        "terminal": { "default": "allow", "always_allow": [ { "pattern": 42 }, { "pattern": "^ls" , "case_sensitive": true } ] },\n      },\n    },\n  },\n}',
      );
      await fs.writeFile(
        path.join(dir, '.agents', 'skills', 'broken', 'SKILL.md'),
        '---\ndescription: [oops\n---\nBody\n',
      );
      await fs.mkdir(path.join(dir, '.agents', 'skills', 'extras'), { recursive: true });
      await fs.writeFile(
        path.join(dir, '.agents', 'skills', 'extras', 'SKILL.md'),
        '---\nname: extras\ndescription: Valid skill with ignored fields\nlicense: MIT\n---\nBody\n',
      );
      const b = await zedAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.diagnostics.every((d) => d.level === 'warn')).toBe(true);
      expect(b.diagnostics.some((d) => d.code === 'parse-error')).toBe(true);
      // only-url is still valid (url present); bad has neither command nor url
      expect(b.mcpServers.map((m) => m.name)).toEqual(['only-url']);
      expect(b.agents[0]).toMatchObject({ name: 'p', description: 'P', tools: ['grep'] });
      expect(b.permissions?.allow).toContain('bash(*)');
      expect(b.permissions?.allow).toContain('bash(^ls)');
      expect(b.diagnostics.some((d) => d.code === 'lossy' && d.message.includes('case_sensitive'))).toBe(true);
      // malformed skill frontmatter still yields a skill; unsupported valid fields go to extra
      expect(b.skills.map((s) => s.name)).toEqual(['broken', 'extras']);
      expect(b.skills[0]?.description).toBe('');
      expect(b.skills[1]?.extra?.['zed']?.frontmatter).toEqual({ license: 'MIT' });
      expect(b.diagnostics.some((d) => d.code === 'parse-error' && d.kind === 'skills')).toBe(true);
      expect(b.diagnostics.some((d) => d.code === 'unverified' && d.message.includes("'license'"))).toBe(true);
    } finally {
      await removeDir(dir);
    }
  });

  it('reads a completely invalid settings file with a parse-error diagnostic and does not throw', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.zed'), { recursive: true });
      await fs.writeFile(path.join(dir, '.zed', 'settings.json'), '{ "agent": ');
      const b = await zedAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.diagnostics.some((d) => d.code === 'parse-error')).toBe(true);
      expect(b.agents).toEqual([]);
      expect(b.mcpServers).toEqual([]);
    } finally {
      await removeDir(dir);
    }
  });

  it('reads personal instruction and skill paths in user scope', async () => {
    const home = await makeTempDir();
    try {
      await fs.mkdir(path.join(home, '.config', 'zed'), { recursive: true });
      await fs.mkdir(path.join(home, '.agents', 'skills', 'global-skill'), { recursive: true });
      await fs.writeFile(path.join(home, '.config', 'zed', 'AGENTS.md'), 'Personal instructions\n');
      await fs.writeFile(
        path.join(home, '.agents', 'skills', 'global-skill', 'SKILL.md'),
        '---\nname: global-skill\ndescription: Global skill\n---\nDo things\n',
      );
      await fs.writeFile(
        path.join(home, '.config', 'zed', 'settings.json'),
        JSON.stringify({ context_servers: { 'user-server': { command: 'node' } } }),
      );
      const b = await zedAdapter.read(home, { scope: 'user', kinds: ALL });
      expect(b.instructions[0]).toMatchObject({ scope: 'user', body: 'Personal instructions\n' });
      expect(b.skills[0]).toMatchObject({ scope: 'user', name: 'global-skill' });
      expect(b.mcpServers[0]).toMatchObject({ scope: 'user', name: 'user-server' });
    } finally {
      await removeDir(home);
    }
  });

  it('detects Zed projects', async () => {
    expect(await zedAdapter.detect(fixtureDir('zed'))).toBe(true);
    expect(await zedAdapter.detect(fixtureDir('claude-code'))).toBe(false);
    const empty = await makeTempDir();
    try {
      expect(await zedAdapter.detect(empty)).toBe(false);
    } finally {
      await removeDir(empty);
    }
  });
});

describe('zed adapter — plan', () => {
  it('round-trips the fixture and writes project .zed/settings.json merged JSON', async () => {
    const b = await readFixture('zed');
    const plan = zedAdapter.plan(b, { kinds: ALL });
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    const out = await makeTempDir();
    try {
      await writePlan(out, plan.files);
      const paths = plan.files.map((f) => f.path).sort();
      expect(paths).toEqual([
        '.agents/skills/code-review/SKILL.md',
        '.agents/skills/code-review/references/checklist.md',
        '.agents/skills/deploy/SKILL.md',
        '.agents/skills/deploy/scripts/deploy.sh',
        '.rules',
        '.zed/settings.json',
      ]);
      const settingsFile = plan.files.find((f) => f.path === '.zed/settings.json')!;
      expect(settingsFile.merge).toBe('json');
      const settings = JSON.parse(settingsFile.content as string);
      expect(settings.context_server_timeout).toBe(45);
      expect(settings.context_servers['local-tools'].env.API_KEY).toBe('zed-super-secret-env-value');
      expect(settings.context_servers['remote-with-options']).toMatchObject({
        timeout: 45,
        settings: { region: 'us-east-1' },
      });
      expect(settings.context_servers['disabled-server'].enabled).toBe(false);
      expect(settings.agent.default_profile).toBe('ask');
      expect(settings.agent.profiles.ask).toMatchObject({
        name: 'Ask',
        tools: { read_file: true, grep: true, terminal: false, edit_file: false },
        enable_all_context_servers: false,
        default_model: { provider: 'zed.dev', model: 'claude-sonnet-4-5' },
      });
      expect(settings.agent.tool_permissions.default).toBe('confirm');
      expect(settings.agent.tool_permissions.tools.terminal.always_allow).toEqual([
        { pattern: '^cargo\\s+(build|test|check)' },
        { pattern: '^npm\\s+(install|test|run)' },
      ]);
      expect(settings.agent.tool_permissions.tools['mcp:local-tools:search']).toEqual({ default: 'allow' });
      expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.code === 'model')).toBe(true);
      expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.code === 'approximated')).toBe(true);
      expect(JSON.stringify(plan.diagnostics)).not.toContain('zed-super-secret');

      const deploySkill = parseFrontmatter(
        await fs.readFile(path.join(out, '.agents/skills/deploy/SKILL.md'), 'utf8'),
      );
      expect(deploySkill.data).toMatchObject({
        name: 'deploy',
        'disable-model-invocation': true,
      });
    } finally {
      await removeDir(out);
    }
  });

  it('converts Claude rules/commands/skills/agents/MCP/permissions/hooks with diagnostics', async () => {
    const claude = await readFixture('claude-code');
    const plan = zedAdapter.plan(claude, { kinds: ALL });
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);

    // Instructions and rules are flattened into AGENTS.md with prose scope.
    const agentsMd = plan.files.find((f) => f.path === 'AGENTS.md')!.content as string;
    expect(agentsMd).toContain('Use 2-space indentation');
    expect(agentsMd).toContain('Applies to files matching `src/api/**/*.ts`, `src/api/**/*.tsx`.');
    expect(agentsMd).toContain('Always applies.');
    expect(plan.diagnostics.filter((d) => d.kind === 'rules' && d.code === 'approximated')).toHaveLength(4);
    expect(plan.diagnostics.some((d) => d.kind === 'instructions' && d.code === 'lossy')).toBe(true);

    // Skills keep only supported fields; unsupported fields + placeholders are diagnosed.
    const deploy = parseFrontmatter(
      plan.files.find((f) => f.path === '.agents/skills/deploy/SKILL.md')!.content as string,
    );
    expect(deploy.data).toMatchObject({ name: 'deploy', 'disable-model-invocation': true });
    expect(deploy.data.license).toBeUndefined();
    expect(deploy.data['allowed-tools']).toBeUndefined();
    expect(deploy.body).toContain("Deploy the user's arguments");
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.message.includes('allowedTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.message.includes('license'))).toBe(true);

    // Commands become manual-only Skills with disable-model-invocation true.
    const review = parseFrontmatter(
      plan.files.find((f) => f.path === '.agents/skills/review/SKILL.md')!.content as string,
    );
    expect(review.data.name).toBe('review');
    expect(review.data.description).toBe('Review the current diff for bugs');
    expect(review.data['disable-model-invocation']).toBe(true);
    expect(review.body).toContain("Review the user's arguments");
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'approximated')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'model')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.message.includes('argumentHint'))).toBe(true);

    // Agents become profiles best effort with prompt loss diagnostics.
    const settings = JSON.parse(plan.files.find((f) => f.path === '.zed/settings.json')!.content as string);
    expect(settings.agent.profiles['code-reviewer']).toMatchObject({
      name: 'Reviews code for quality and best practices',
      tools: { read_file: true, find_path: true, grep: true, terminal: true, write_file: false, edit_file: false },
    });
    expect(settings.agent.profiles['code-reviewer'].default_model).toBeUndefined(); // 'sonnet' has no provider/model split
    expect(
      plan.diagnostics.some(
        (d) => d.kind === 'agents' && d.item === 'code-reviewer' && d.code === 'lossy' && d.message.includes('prompt'),
      ),
    ).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'code-reviewer' && d.code === 'model')).toBe(true);

    // MCP goes into context_servers; SSE is lossy; secrets preserved.
    expect(settings.context_servers['local-tools'].env.API_KEY).toBe('super-secret-env-value');
    expect(settings.context_servers['api-server'].headers.Authorization).toBe('Bearer super-secret-header-token');
    expect(settings.context_servers['api-server'].timeout).toBe(45);
    expect(settings.context_servers['sse-server'].url).toBe('https://sse.example.com/mcp');
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'sse-server' && d.code === 'lossy')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'api-server' && d.message.includes('alwaysLoad'))).toBe(true);

    // Permissions: bash/terminal patterns approximated, read rules dropped by item name.
    expect(settings.agent.tool_permissions.tools.terminal.always_confirm).toEqual([
      { pattern: '(?s)^git push(\\s.*)?$' },
    ]);
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.item === 'read(./src/**)' && d.code === 'dropped')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.item === 'bash(npm run *)' && d.code === 'approximated')).toBe(true);

    // Hooks dropped, bundle settings extras reported dropped.
    expect(
      plan.diagnostics.filter(
        (d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('no user-facing agent lifecycle hook'),
      ),
    ).toHaveLength(4);
    expect(plan.diagnostics.some((d) => d.message.includes('defaultMode'))).toBe(true);
    expect(plan.files.some((f) => f.path.includes('hook'))).toBe(false);
    expect(JSON.stringify(plan.diagnostics)).not.toContain('super-secret');
  });

  it('writes user-scope instructions/settings under the home layout and warns on model format', () => {
    const bundle = {
      source: 'claude-code' as const,
      instructions: [
        {
          name: 'user-inst',
          scope: 'user' as const,
          dir: '',
          body: 'User rules\n',
        },
      ],
      rules: [],
      skills: [],
      commands: [],
      agents: [
        {
          name: 'planner',
          scope: 'user' as const,
          description: 'Planner',
          body: 'Plan carefully',
          tools: ['read', 'task'],
          model: 'sonnet',
          mode: 'subagent' as const,
        },
      ],
      mcpServers: [
        {
          name: 'user-mcp',
          scope: 'user' as const,
          transport: 'http' as const,
          url: 'https://user.example/mcp',
          cwd: '/tmp',
          timeoutMs: 700000,
          includeTools: ['x'],
        },
      ],
      hooks: [],
      diagnostics: [],
    };
    const plan = zedAdapter.plan(bundle, { kinds: ALL });
    const paths = plan.files.map((f) => f.path);
    expect(paths).toContain('.config/zed/AGENTS.md');
    expect(paths).toContain('.config/zed/settings.json');
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.code === 'model')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.code === 'lossy' && d.message.includes('capped'))).toBe(false);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.message.includes('600s cap'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.message.includes('cwd'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.message.includes('includeTools'))).toBe(true);
    const settings = JSON.parse(plan.files.find((f) => f.path === '.config/zed/settings.json')!.content as string);
    expect(settings.context_servers['user-mcp']).toMatchObject({ url: 'https://user.example/mcp', timeout: 600 });
    expect(settings.agent.profiles.planner.tools).toEqual({ read_file: true, spawn_agent: true });
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.message.includes('system prompt'))).toBe(true);
  });

  it('reports dropped includeTools/excludeTools and supports commands with no description', () => {
    const bundle = {
      source: 'opencode' as const,
      instructions: [],
      rules: [],
      skills: [],
      commands: [
        {
          name: 'run-checks',
          scope: 'project' as const,
          body: 'Run checks for {{ARGS}}',
          allowedTools: ['bash'],
          agent: 'build',
        },
      ],
      agents: [],
      mcpServers: [],
      hooks: [],
      diagnostics: [],
    };
    const plan = zedAdapter.plan(bundle, { kinds: ['commands'] });
    const skill = parseFrontmatter(plan.files.find((f) => f.path === '.agents/skills/run-checks/SKILL.md')!.content as string);
    expect(skill.data).toMatchObject({
      name: 'run-checks',
      description: "Run checks for the user's arguments",
      'disable-model-invocation': true,
    });
    expect(skill.body.trim()).toBe("Run checks for the user's arguments");
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'run-checks' && d.code === 'lossy')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.code === 'lossy' && d.message.includes('allowedTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.code === 'lossy' && d.message.includes('agent'))).toBe(true);
  });
});
