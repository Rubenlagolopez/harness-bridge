import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseToml } from 'smol-toml';
import {
  fromCanonicalEvent,
  fromCanonicalMatcher,
  fromCanonicalTool,
  getEventMap,
  maskPlannedContent,
  parseFrontmatter,
  toCanonicalEvent,
  toCanonicalMatcher,
  toCanonicalTool,
} from '../../../src/index.js';
import { codexAdapter } from '../../../src/adapters/codex.js';
import { ALL, fixtureDir, makeTempDir, readFixture, removeDir, writePlan } from '../../helpers.js';

describe('codex adapter — maps', () => {
  it('maps Codex tools and events both ways', () => {
    expect(toCanonicalTool('codex', 'Bash')).toMatchObject({ name: 'bash', known: true });
    expect(toCanonicalTool('codex', 'apply_patch')).toMatchObject({ name: 'edit', known: true });
    expect(toCanonicalTool('codex', 'Write')).toMatchObject({ name: 'write', known: true });
    expect(toCanonicalTool('codex', 'spawn_agent')).toMatchObject({ name: 'task', known: true });
    expect(toCanonicalTool('codex', 'mcp__filesystem__read_file')).toMatchObject({
      name: 'mcp:filesystem:read_file',
      known: true,
    });
    expect(fromCanonicalTool('codex', 'bash')).toMatchObject({ name: 'Bash', known: true });
    expect(fromCanonicalTool('codex', 'task')).toMatchObject({ name: 'spawn_agent', known: true });
    expect(fromCanonicalTool('codex', 'mcp:filesystem:read_file')).toMatchObject({
      name: 'mcp__filesystem__read_file',
      known: true,
    });
    expect(toCanonicalMatcher('codex', 'Bash')).toBe('bash');
    expect(fromCanonicalMatcher('codex', 'bash')).toBe('Bash');
    expect(toCanonicalMatcher('codex', 'Edit|Write')).toBe('edit|write');
    expect(fromCanonicalMatcher('codex', 'edit|write')).toBe('apply_patch|Write');
    expect(toCanonicalMatcher('codex', '^Bash$')).toBe('^Bash$');

    expect(getEventMap('codex')).toBeDefined();
    expect(toCanonicalEvent('codex', 'PreToolUse')).toBe('preToolUse');
    expect(toCanonicalEvent('codex', 'PostCompact')).toBe('other:PostCompact');
    expect(fromCanonicalEvent('codex', 'sessionStart')).toBe('SessionStart');
    expect(fromCanonicalEvent('codex', 'other:PostCompact')).toBe('PostCompact');
    expect(fromCanonicalEvent('codex', 'notification')).toBeUndefined();
    expect(fromCanonicalEvent('codex', 'fileSave')).toBeUndefined();
  });
});

describe('codex adapter — read', () => {
  it('reads AGENTS.md and nested AGENTS.override.md instructions', async () => {
    const b = await readFixture('codex');
    expect(b.instructions.map((i) => i.name)).toEqual(['agents-md', 'services-payments-agents-override-md']);
    expect(b.instructions.map((i) => i.dir)).toEqual(['', 'services/payments']);
    expect(b.instructions[0]?.body).toContain('Run `npm run lint`');
    expect(b.instructions[1]?.body).toContain('Use `make test-payments`');
    expect(b.instructions[1]?.extra?.['codex']).toEqual({ file: 'services/payments/AGENTS.override.md' });
    expect(b.diagnostics.filter((d) => d.code === 'parse-error')).toEqual([]);
  });

  it('reads skills with agents/openai.yaml policy metadata and supporting files', async () => {
    const b = await readFixture('codex');
    expect(b.skills.map((s) => s.name)).toEqual(['commit', 'release']);
    const commit = b.skills[0]!;
    expect(commit.description).toContain('Stage and commit changes');
    expect(commit.disableModelInvocation).toBe(true);
    expect(commit.extra?.['codex']?.openaiYaml).toMatchObject({
      interface: { display_name: 'Commit Helper', brand_color: '#3B82F6' },
      policy: { allow_implicit_invocation: false },
    });
    expect(commit.files).toEqual([]);

    const release = b.skills[1]!;
    expect(release.files.map((f) => f.path)).toEqual(['references/policy.md', 'scripts/changelog.sh']);
    expect(Buffer.from(release.files[1]!.content).toString('utf8')).toContain('git log');
    expect(release.extra).toBeUndefined();
  });

  it('reads TOML custom agents with required fields, model and preserved extras', async () => {
    const b = await readFixture('codex');
    expect(b.agents.map((a) => a.name)).toEqual(['explorer', 'reviewer']);
    const reviewer = b.agents[1]!;
    expect(reviewer.description).toBe('PR reviewer focused on correctness, security, and missing tests.');
    expect(reviewer.model).toBe('gpt-6.2-sol');
    expect(reviewer.body).toContain('Review code like an owner.');
    expect(reviewer.extra?.['codex']).toEqual({
      model_reasoning_effort: 'medium',
      model_reasoning_summary: 'auto',
      features: { shell_tool: false },
    });
    const explorer = b.agents[0]!;
    expect(explorer.model).toBeUndefined();
    expect(explorer.extra?.['codex']).toEqual({ skills: { include_instructions: false } });
    expect(explorer.sourcePath).toBe('.codex/agents/explorer.toml');
  });

  it('reads [mcp_servers.*] from .codex/config.toml with secrets and extras', async () => {
    const b = await readFixture('codex');
    expect(b.mcpServers.map((s) => s.name)).toEqual(['docs-http', 'local-tools']);
    const docs = b.mcpServers[0]!;
    expect(docs.transport).toBe('http');
    expect(docs.url).toBe('https://mcp.example.com/mcp');
    expect(docs.headers).toEqual({ Authorization: 'Bearer super-secret-header-token' });
    expect(docs.enabled).toBe(true);
    expect(docs.timeoutMs).toBeUndefined();
    expect(docs.extra?.['codex']).toEqual({
      bearer_token_env_var: 'DOCS_TOKEN',
      startup_timeout_ms: 45000,
      oauth: { client_id: 'my-client', callback_url: 'http://127.0.0.1/callback' },
    });

    const local = b.mcpServers[1]!;
    expect(local.transport).toBe('stdio');
    expect(local.command).toBe('node');
    expect(local.args).toEqual(['scripts/mcp-server.js', '--port', '3000']);
    expect(local.env).toEqual({ API_KEY: 'super-secret-env-value', CACHE_DIR: '/tmp/cache' });
    expect(local.cwd).toBe('.');
    expect(local.timeoutMs).toBe(30000);
    expect(local.includeTools).toEqual(['search', 'fetch']);
    expect(local.excludeTools).toEqual(['delete']);
    expect(local.extra?.['codex']).toEqual({
      env_vars: ['LOCAL_TOKEN'],
      startup_timeout_sec: 15,
      required: true,
    });
    expect(b.extra?.['codex']?.config).toEqual({
      approval_policy: 'on-request',
      approvals_reviewer: 'user',
      features: { hooks: true },
    });
  });

  it('reads hooks.json command and mcp_tool handlers and drops skipped prompt handlers', async () => {
    const b = await readFixture('codex');
    expect(b.hooks.map((h) => h.event)).toEqual(['sessionStart', 'preToolUse', 'postToolUse']);
    expect(b.hooks[0]).toMatchObject({
      event: 'sessionStart',
      type: 'command',
      matcher: 'startup|resume',
      command: 'python3 ~/.codex/hooks/session_start.py',
    });
    expect(b.hooks[0]?.extra?.['codex']).toEqual({
      statusMessage: 'Loading session notes',
      additionalContextLimit: 5000,
    });
    expect(b.hooks[1]).toMatchObject({
      event: 'preToolUse',
      matcher: 'bash',
      timeoutMs: 30000,
    });
    expect(b.hooks[2]).toMatchObject({
      event: 'postToolUse',
      type: 'mcp_tool',
      matcher: 'write|edit',
      server: 'scanner',
      tool: 'scan_patch',
      input: { patch: '${tool_input.command}' },
      timeoutMs: 30000,
    });
    expect(b.hooks[2]?.extra?.['codex']).toEqual({ statusMessage: 'Scanning edited files' });
    expect(
      b.diagnostics.some(
        (d) =>
          d.code === 'dropped' &&
          d.kind === 'hooks' &&
          d.message.includes("'prompt'") &&
          d.message.includes('UserPromptSubmit'),
      ),
    ).toBe(true);
    expect(b.extra?.['codex']?.hooksDescription).toBe('Optional lifecycle hooks for this workspace.');
  });

  it('reads Starlark .rules prefix_rule entries and preserves justification/example metadata', async () => {
    const b = await readFixture('codex');
    expect(b.permissions).toEqual({
      allow: ['bash(git status)'],
      ask: ['bash(gh pr view)'],
      deny: ['bash(rm -rf)'],
    });
    expect(b.extra?.['codex']?.permissionRules).toEqual({
      ask: [
        {
          rule: 'bash(gh pr view)',
          justification: 'Viewing PRs is allowed with approval',
          match: [
            'gh pr view 7888',
            'gh pr view --repo openai/codex',
            'gh pr view 7888 --json title,body,comments',
          ],
          not_match: ['gh pr --repo openai/codex view 7888'],
        },
      ],
      deny: [
        {
          rule: 'bash(rm -rf)',
          justification: 'Use a safer deletion command',
        },
      ],
    });
  });

  it('reads user-scope paths and deprecated prompts with placeholders', async () => {
    const home = await makeTempDir();
    try {
      await fs.mkdir(path.join(home, '.codex', 'prompts'), { recursive: true });
      await fs.mkdir(path.join(home, '.codex', 'agents'), { recursive: true });
      await fs.mkdir(path.join(home, '.agents', 'skills', 'global-skill'), { recursive: true });
      await fs.writeFile(path.join(home, '.codex', 'AGENTS.md'), 'Global Codex instructions\n');
      await fs.writeFile(
        path.join(home, '.codex', 'prompts', 'draftpr.md'),
        [
          '---',
          'description: Prep a branch',
          'argument-hint: "[FILES=<paths>]"',
          '---',
          'Stage $FILES, use $ARGUMENTS, $1 and $$.',
          '',
        ].join('\n'),
      );
      await fs.writeFile(
        path.join(home, '.codex', 'agents', 'reviewer.toml'),
        'name = "reviewer"\ndescription = "Reviews"\ndeveloper_instructions = "Review it."\n',
      );
      await fs.writeFile(
        path.join(home, '.agents', 'skills', 'global-skill', 'SKILL.md'),
        '---\nname: global-skill\ndescription: Global skill\n---\nDo global things.\n',
      );
      const b = await codexAdapter.read(home, { scope: 'user', kinds: ALL });
      expect(b.instructions).toHaveLength(1);
      expect(b.instructions[0]).toMatchObject({ scope: 'user', sourcePath: '.codex/AGENTS.md' });
      expect(b.commands.map((c) => c.name)).toEqual(['draftpr']);
      const cmd = b.commands[0]!;
      expect(cmd.description).toBe('Prep a branch');
      expect(cmd.argumentHint).toBe('[FILES=<paths>]');
      expect(cmd.body).toBe('Stage {{INPUT:FILES}}, use {{ARGS}}, {{ARG:1}} and $.');
      expect(b.agents[0]).toMatchObject({ scope: 'user', name: 'reviewer' });
      expect(b.skills[0]).toMatchObject({ scope: 'user', name: 'global-skill' });
      expect(b.diagnostics.some((d) => d.level === 'info' && d.kind === 'commands')).toBe(false);
    } finally {
      await removeDir(home);
    }
  });

  it('reads inline [hooks] in config.toml and tolerates malformed files with parse-error warnings', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.codex', 'agents'), { recursive: true });
      await fs.mkdir(path.join(dir, '.codex', 'rules'), { recursive: true });
      await fs.mkdir(path.join(dir, '.agents', 'skills', 'broken'), { recursive: true });
      await fs.writeFile(path.join(dir, '.codex', 'config.toml'), 'not valid = [toml');
      await fs.writeFile(path.join(dir, '.codex', 'hooks.json'), '{ "hooks": ');
      await fs.writeFile(
        path.join(dir, '.codex', 'agents', 'broken.toml'),
        'name = "broken"\ndescription = "Missing instructions"\n',
      );
      await fs.writeFile(path.join(dir, '.codex', 'rules', 'broken.rules'), 'prefix_rule(pattern = ["a"\n');
      await fs.writeFile(
        path.join(dir, '.agents', 'skills', 'broken', 'SKILL.md'),
        '---\nname: broken\ndescription: [oops\n---\nBody\n',
      );
      const b = await codexAdapter.read(dir, { scope: 'project', kinds: ALL });
      const codes = b.diagnostics.map((d) => d.code);
      expect(codes).toContain('parse-error');
      expect(b.diagnostics.every((d) => d.level === 'warn' || d.level === 'info')).toBe(true);
      expect(b.agents).toEqual([]);
      expect(b.permissions).toBeUndefined();
      // Malformed frontmatter still yields a skill entry with fallback name.
      expect(b.skills.map((s) => s.name)).toContain('broken');
    } finally {
      await removeDir(dir);
    }

    const inlineDir = await makeTempDir();
    try {
      await fs.mkdir(path.join(inlineDir, '.codex'), { recursive: true });
      await fs.writeFile(
        path.join(inlineDir, '.codex', 'config.toml'),
        [
          '[mcp_servers.sse-server]',
          'url = "https://sse.example.com/mcp"',
          '',
          '[[hooks.PreToolUse]]',
          'matcher = "^Bash$"',
          '',
          '[[hooks.PreToolUse.hooks]]',
          'type = "command"',
          'command = "echo check"',
          'timeout = 30',
          'statusMessage = "Checking"',
          '',
        ].join('\n'),
      );
      const b = await codexAdapter.read(inlineDir, { scope: 'project', kinds: ALL });
      expect(b.mcpServers[0]).toMatchObject({ name: 'sse-server', transport: 'http', url: 'https://sse.example.com/mcp' });
      expect(b.hooks[0]).toMatchObject({
        event: 'preToolUse',
        matcher: '^Bash$',
        command: 'echo check',
        timeoutMs: 30000,
      });
      expect(b.hooks[0]?.extra?.['codex']).toEqual({ statusMessage: 'Checking' });
    } finally {
      await removeDir(inlineDir);
    }
  });

  it('detects Codex projects', async () => {
    expect(await codexAdapter.detect(fixtureDir('codex'))).toBe(true);
    expect(await codexAdapter.detect(fixtureDir('claude-code'))).toBe(false);
    expect(await codexAdapter.detect(fixtureDir('opencode'))).toBe(false);
  });
});

describe('codex adapter — plan', () => {
  it('writes AGENTS.md, skills, agents, hooks, rules and config.toml with restored extras', async () => {
    const b = await readFixture('codex');
    const plan = codexAdapter.plan(b, { kinds: ALL });
    expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);
    const paths = plan.files.map((f) => f.path).sort();
    expect(paths).toEqual([
      '.agents/skills/commit/SKILL.md',
      '.agents/skills/commit/agents/openai.yaml',
      '.agents/skills/release/SKILL.md',
      '.agents/skills/release/references/policy.md',
      '.agents/skills/release/scripts/changelog.sh',
      '.codex/agents/explorer.toml',
      '.codex/agents/reviewer.toml',
      '.codex/config.toml',
      '.codex/hooks.json',
      '.codex/rules/harness-bridge.rules',
      'AGENTS.md',
      'services/payments/AGENTS.override.md',
    ]);

    const out = await makeTempDir();
    try {
      await writePlan(out, plan.files);
      const config = parseToml(await fs.readFile(path.join(out, '.codex/config.toml'), 'utf8')) as any;
      expect(config.approval_policy).toBe('on-request');
      expect(config.features).toEqual({ hooks: true });
      expect(config.mcp_servers['local-tools'].command).toBe('node');
      expect(config.mcp_servers['local-tools'].env.API_KEY).toBe('super-secret-env-value');
      expect(config.mcp_servers['local-tools'].enabled_tools).toEqual(['search', 'fetch']);
      expect(config.mcp_servers['local-tools'].disabled_tools).toEqual(['delete']);
      expect(config.mcp_servers['local-tools'].tool_timeout_sec).toBe(30);
      expect(config.mcp_servers['local-tools'].startup_timeout_sec).toBe(15);
      expect(config.mcp_servers['local-tools'].required).toBe(true);
      expect(config.mcp_servers['docs-http'].http_headers.Authorization).toBe('Bearer super-secret-header-token');
      expect(config.mcp_servers['docs-http'].oauth).toEqual({
        client_id: 'my-client',
        callback_url: 'http://127.0.0.1/callback',
      });

      const hooks = JSON.parse(await fs.readFile(path.join(out, '.codex/hooks.json'), 'utf8'));
      expect(hooks.description).toBe('Optional lifecycle hooks for this workspace.');
      expect(hooks.hooks.SessionStart[0].matcher).toBe('startup|resume');
      expect(hooks.hooks.SessionStart[0].hooks[0]).toMatchObject({
        type: 'command',
        additionalContextLimit: 5000,
        statusMessage: 'Loading session notes',
      });
      expect(hooks.hooks.PostToolUse[0].hooks[0]).toMatchObject({
        type: 'mcp_tool',
        server: 'scanner',
        tool: 'scan_patch',
        input: { patch: '${tool_input.command}' },
        timeout: 30,
      });

      const rules = await fs.readFile(path.join(out, '.codex/rules/harness-bridge.rules'), 'utf8');
      expect(rules).toContain('pattern = ["gh", "pr", "view"]');
      expect(rules).toContain('justification = "Viewing PRs is allowed with approval"');
      expect(rules).toContain('not_match = ["gh pr --repo openai/codex view 7888"]');
      expect(rules).toContain('decision = "forbidden"');

      const commitSkill = parseFrontmatter(await fs.readFile(path.join(out, '.agents/skills/commit/SKILL.md'), 'utf8'));
      expect(commitSkill.data).toEqual({
        name: 'commit',
        description: expect.stringContaining('Stage and commit changes'),
      });
      const openaiYaml = await fs.readFile(path.join(out, '.agents/skills/commit/agents/openai.yaml'), 'utf8');
      expect(openaiYaml).toContain('allow_implicit_invocation: false');
      expect(openaiYaml).toContain('display_name: Commit Helper');

      const reviewerToml = parseToml(await fs.readFile(path.join(out, '.codex/agents/reviewer.toml'), 'utf8')) as any;
      expect(reviewerToml.name).toBe('reviewer');
      expect(reviewerToml.model_reasoning_effort).toBe('medium');
      expect(reviewerToml.features).toEqual({ shell_tool: false });
      expect(reviewerToml.developer_instructions).toContain('Review code like an owner.');
    } finally {
      await removeDir(out);
    }
  });

  it('masks TOML MCP secrets in planned previews via maskPlannedContent', async () => {
    const b = await readFixture('codex');
    const plan = codexAdapter.plan(b, { kinds: ['mcp'] });
    const configFile = plan.files.find((f) => f.path === '.codex/config.toml')!;
    expect(configFile.content).toContain('super-secret-env-value');
    expect(configFile.content).toContain('super-secret-header-token');
    const masked = maskPlannedContent(configFile.content as string) as string;
    expect(masked).not.toContain('super-secret-env-value');
    expect(masked).not.toContain('super-secret-header-token');
    expect(masked).toContain('***');
  });

  it('converts rules, commands, hooks and permissions from Claude Code with explicit diagnostics', async () => {
    const claude = await readFixture('claude-code');
    const plan = codexAdapter.plan(claude, { kinds: ALL });
    expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);

    // Rules fallback to AGENTS.md / nested AGENTS.md
    const byPath = new Map(plan.files.map((f) => [f.path, f.content as string]));
    expect(byPath.has('AGENTS.md')).toBe(true);
    expect(byPath.get('AGENTS.md')).toContain('Applies to files matching `tests/**`, `e2e/**`.');
    expect(byPath.has('src/api/AGENTS.md')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'approximated' && d.kind === 'rules')).toBe(true);

    // Commands become skills with implicit invocation disabled via agents/openai.yaml
    const reviewSkill = byPath.get('.agents/skills/review/SKILL.md');
    expect(reviewSkill).toContain('name: review');
    expect(reviewSkill).toContain('description: Review the current diff for bugs');
    expect(reviewSkill).toContain("Review the user's arguments");
    expect(byPath.get('.agents/skills/review/agents/openai.yaml')).toContain('allow_implicit_invocation: false');
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.code === 'approximated' && d.item === 'review')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.code === 'lossy' && d.item === 'review')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.code === 'lossy' && d.item === 'review' && d.message.includes('argumentHint'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.code === 'model' && d.item === 'review')).toBe(true);

    // Agents: tools/disallowedTools dropped, model diagnostic
    const agentDiags = plan.diagnostics.filter((d) => d.kind === 'agents' && d.item === 'code-reviewer');
    expect(agentDiags.some((d) => d.code === 'lossy' && d.field === 'tools' && d.message.includes('tools'))).toBe(true);
    expect(agentDiags.some((d) => d.code === 'model')).toBe(true);
    expect(byPath.get('.codex/agents/code-reviewer.toml')).toContain('developer_instructions');

    // MCP: SSE dropped, HTTP mapped, stdio secrets preserved, Claude extra fields reported
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.code === 'dropped' && d.item === 'sse-server')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'api-server' && d.message.includes('alwaysLoad'))).toBe(true);
    const configText = byPath.get('.codex/config.toml')!;
    const config = parseToml(configText) as any;
    expect(config.mcp_servers['sse-server']).toBeUndefined();
    expect(config.mcp_servers['api-server'].url).toBe('https://api.example.com/mcp');
    expect(config.mcp_servers['api-server'].http_headers.Authorization).toBe('Bearer super-secret-header-token');
    expect(config.mcp_servers['local-tools'].env.API_KEY).toBe('super-secret-env-value');

    // Hooks: command hooks converted, prompt/http handlers dropped and named
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('userPromptSubmit'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('sessionStart'))).toBe(true);
    const hooksJson = JSON.parse(byPath.get('.codex/hooks.json')!);
    expect(hooksJson.hooks.PostToolUse[0].matcher).toBe('apply_patch|Write');
    expect(hooksJson.hooks.PostToolUse[0].hooks[0]).toMatchObject({
      type: 'command',
      command: '.claude/hooks/lint.sh',
      timeout: 30,
    });
    expect(hooksJson.hooks.PreToolUse[0].hooks[0].if).toBeUndefined();
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.message.includes("Field 'if'"))).toBe(true);

    // Permissions: bash rules approximated in .rules, non-shell rules dropped with names
    const rulesText = byPath.get('.codex/rules/harness-bridge.rules')!;
    expect(rulesText).toContain('pattern = ["npm", "run"]');
    expect(rulesText).toContain('decision = "prompt"');
    expect(rulesText).toContain('pattern = ["curl"]');
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.item === 'bash(npm run *)' && d.code === 'approximated')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.item === 'read(./.env)' && d.code === 'dropped')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.item === 'mcp:api-server:*' && d.code === 'dropped')).toBe(true);
    // Claude settings extras reported as dropped config fields
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.field?.startsWith('settings.') && d.message.includes('settings'))).toBe(true);
  });

  it('converts from a generic bundle and reports dropped skill/agent/command fields', async () => {
    const generic = {
      source: 'agents-md' as const,
      instructions: [{ name: 'agents-md', scope: 'project' as const, dir: '', body: '# Hi\n' }],
      rules: [],
      skills: [
        {
          name: 'My Skill',
          scope: 'project' as const,
          description: 'Does things',
          body: 'Deploy {{ARGS}} using {{FILE:plan.md}}',
          files: [],
          allowedTools: ['read'],
          license: 'MIT',
          metadata: { owner: 'team' },
          disableModelInvocation: true,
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
          disallowedTools: ['edit'],
        },
      ],
      mcpServers: [
        {
          name: 'tools',
          scope: 'project' as const,
          transport: 'stdio' as const,
          command: 'node',
          enabled: false,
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
      permissions: { allow: [], ask: [], deny: ['bash(rm -rf)', 'read(./secrets/**)'] },
      diagnostics: [],
    };
    const plan = codexAdapter.plan(generic, { kinds: ALL });
    expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'My Skill' && d.message.includes('allowedTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'My Skill' && d.message.includes('license'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'My Skill' && d.code === 'lossy' && d.message.includes('FILE:plan.md'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'ship' && d.code === 'model')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'ship' && d.message.includes('argumentHint'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'reviewer' && d.message.includes('tools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'reviewer' && d.message.includes('mode'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'bad-sse' && d.code === 'dropped')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.item === 'read(./secrets/**)' && d.code === 'dropped')).toBe(true);

    const skillFile = plan.files.find((f) => f.path === '.agents/skills/my-skill/SKILL.md')!;
    const skillFm = parseFrontmatter(skillFile.content as string);
    expect(skillFm.data.name).toBe('my-skill');
    expect(skillFm.body).toContain("Deploy the user's arguments using the contents of `plan.md`");
    const openai = plan.files.find((f) => f.path === '.agents/skills/my-skill/agents/openai.yaml');
    expect(openai?.content).toContain('allow_implicit_invocation: false');
    const cmdSkill = parseFrontmatter(plan.files.find((f) => f.path === '.agents/skills/ship/SKILL.md')!.content as string);
    expect(cmdSkill.body).toContain("Ship the user's arguments to the env input");
    const agentToml = parseToml(plan.files.find((f) => f.path === '.codex/agents/reviewer.toml')!.content as string) as any;
    expect(agentToml.name).toBe('reviewer');
    expect(agentToml.tools).toBeUndefined();
    const rulesText = plan.files.find((f) => f.path === '.codex/rules/harness-bridge.rules')!.content as string;
    expect(rulesText).toContain('pattern = ["rm", "-rf"]');
    expect(rulesText).toContain('decision = "forbidden"');
  });

  it('plans user-scope artifacts into the ~/.codex layout', () => {
    const bundle = {
      source: 'codex' as const,
      instructions: [{ name: 'global', scope: 'user' as const, dir: '', body: 'Global\n' }],
      rules: [],
      skills: [
        { name: 'global-skill', scope: 'user' as const, description: 'Global skill', body: 'Do it.', files: [] },
      ],
      commands: [],
      agents: [
        { name: 'helper', scope: 'user' as const, description: 'Helps', body: 'Help.' },
      ],
      mcpServers: [
        { name: 'global-mcp', scope: 'user' as const, transport: 'stdio' as const, command: 'node' },
      ],
      hooks: [],
      diagnostics: [],
    };
    const plan = codexAdapter.plan(bundle, { kinds: ALL });
    const paths = plan.files.map((f) => f.path).sort();
    expect(paths).toContain('.codex/AGENTS.md');
    expect(paths).toContain('.agents/skills/global-skill/SKILL.md');
    expect(paths).toContain('.codex/agents/helper.toml');
    expect(paths).toContain('.codex/config.toml');
  });
});
