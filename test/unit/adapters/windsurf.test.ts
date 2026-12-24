import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  getAdapter,
  parseFrontmatter,
} from '../../../src/index.js';
import { ALL, fixtureDir, makeTempDir, readFixture, removeDir, writePlan } from '../../helpers.js';

const windsurfAdapter = getAdapter('windsurf');

describe('windsurf adapter — read', () => {
  it('reads current .devin and legacy .windsurf layout instructions and rules', async () => {
    const b = await readFixture('windsurf');
    expect(b.source).toBe('windsurf');
    expect(b.instructions.map((i) => i.name)).toEqual([
      'agents-md',
      'devin-global-rules-md',
      'packages-api-agents-md',
    ]);
    expect(b.instructions.map((i) => i.dir)).toEqual(['', '', 'packages/api']);
    expect(b.instructions[0]?.body).toContain('Use pnpm, not npm or yarn');
    expect(b.instructions[1]?.body).toContain('Never commit secrets');
    expect(b.instructions[2]?.body).toContain('Validate every request body');
    expect(b.instructions.every((i) => i.extra?.windsurf?.file === i.sourcePath)).toBe(true);

    expect(b.rules.map((r) => r.name)).toEqual([
      'api-design',
      'legacy-style',
      'migrations',
      'release-manual',
      'testing',
    ]);
    const api = b.rules[0]!;
    expect(api.activation).toBe('always');
    expect(api.description).toBe('API design rules');
    expect(api.body).toContain('consistent envelope');
    const legacy = b.rules[1]!;
    expect(legacy.activation).toBe('always');
    expect(legacy.sourcePath).toBe('.windsurf/rules/legacy-style.md');
    const migrations = b.rules[2]!;
    expect(migrations.activation).toBe('model');
    expect(migrations.description).toBe('Database migration rules');
    const manual = b.rules[3]!;
    expect(manual.activation).toBe('manual');
    const testing = b.rules[4]!;
    expect(testing.activation).toBe('glob');
    expect(testing.globs).toEqual(['**/*.test.ts']);
  });

  it('reads skills from .devin and legacy .windsurf with tools, triggers and files', async () => {
    const b = await readFixture('windsurf');
    expect(b.skills.map((s) => s.name)).toEqual(['deploy-to-production', 'release-notes']);
    const deploy = b.skills[0]!;
    expect(deploy.description).toContain('Guides the deployment process');
    expect(deploy.allowedTools).toEqual(['read', 'bash', 'mcp:github:create_issue']);
    expect(deploy.disableModelInvocation).toBe(false);
    expect(deploy.extra?.windsurf?.triggers).toEqual(['user', 'model']);
    expect(deploy.extra?.windsurf?.frontmatter).toEqual({ 'argument-hint': '[environment]' });
    expect(deploy.files.map((f) => f.path)).toEqual(['deployment-checklist.md']);
    expect(Buffer.from(deploy.files[0]!.content).toString('utf8')).toContain('CI is green');

    const legacy = b.skills[1]!;
    expect(legacy.sourcePath).toBe('.windsurf/skills/release-notes/SKILL.md');
    expect(legacy.disableModelInvocation).toBe(true);
    expect(legacy.files.map((f) => f.path)).toEqual(['scripts/collect.sh']);
  });

  it('reads agents from flat files and AGENT.md directories', async () => {
    const b = await readFixture('windsurf');
    expect(b.agents.map((a) => a.name)).toEqual(['reviewer', 'security-auditor']);
    const reviewer = b.agents[0]!;
    expect(reviewer.description).toBe('Reviews code changes for correctness and style');
    expect(reviewer.model).toBe('sonnet');
    expect(reviewer.tools).toEqual(['read', 'grep', 'glob', 'bash']);
    expect(reviewer.extra?.windsurf?.frontmatter).toEqual({ 'max-nesting': 1 });
    expect(reviewer.body).toContain('You are a code review subagent');
    const auditor = b.agents[1]!;
    expect(auditor.sourcePath).toBe('.devin/agents/security-auditor/AGENT.md');
    expect(auditor.model).toBe('opus');
    expect(auditor.tools).toEqual(['read', 'grep', 'glob']);
  });

  it('reads MCP from mcp_config.json + local override and preserves extras', async () => {
    const b = await readFixture('windsurf');
    expect(b.mcpServers.map((m) => m.name)).toEqual(['local-only', 'notion', 'server-name', 'sse-legacy']);
    const local = b.mcpServers[0]!;
    expect(local.transport).toBe('stdio');
    expect(local.command).toBe('node');
    expect(local.args).toEqual(['scripts/mcp-local.js']);
    expect(local.env?.LOCAL_TOKEN).toBe('super-secret-local-token');
    expect(local.enabled).toBe(false);
    expect(local.sourcePath).toBe('.devin/mcp_config.local.json');

    const notion = b.mcpServers[1]!;
    expect(notion.transport).toBe('http');
    expect(notion.url).toBe('https://mcp.notion.com/mcp');
    expect(notion.headers).toEqual({ Authorization: 'Bearer super-secret-header-token' });
    expect(notion.enabled).toBe(true);
    expect(notion.extra?.windsurf).toEqual({ oauthClientId: 'client-id-123' });

    const stdio = b.mcpServers[2]!;
    expect(stdio.transport).toBe('stdio');
    expect(stdio.args).toEqual(['-y', '@company/mcp-server']);
    expect(stdio.env?.API_KEY).toBe('super-secret-env-value');

    const sse = b.mcpServers[3]!;
    expect(sse.transport).toBe('sse');
    expect(sse.excludeTools).toEqual(['dangerous_tool', 'drop_database']);
  });

  it('reads hooks with canonical events, matchers, prompt/command types and timeouts', async () => {
    const b = await readFixture('windsurf');
    const events = b.hooks.map((h) => h.event);
    expect(events).toEqual([
      'postToolUse',
      'preCompact',
      'preToolUse',
      'preToolUse',
      'sessionStart',
      'stop',
      'userPromptSubmit',
    ]);
    const pre = b.hooks.filter((h) => h.event === 'preToolUse');
    expect(pre).toHaveLength(2);
    const command = pre.find((h) => h.type === 'command')!;
    expect(command).toMatchObject({
      matcher: 'bash',
      type: 'command',
      command: './scripts/check-command.sh',
      timeoutMs: 10000,
    });
    const prompt = pre.find((h) => h.type === 'prompt')!;
    expect(prompt.prompt).toBe('Review the command before execution');
    expect(prompt.matcher).toBe('bash');
    const post = b.hooks.find((h) => h.event === 'postToolUse')!;
    expect(post.matcher).toBe('edit');
    expect(post.command).toBe('./scripts/format.sh');
    const stop = b.hooks.find((h) => h.event === 'stop')!;
    expect(stop.timeoutMs).toBe(5000);
    const preCompact = b.hooks.find((h) => h.event === 'preCompact')!;
    expect(preCompact.type).toBe('prompt');
  });

  it('reads permissions canonicalized and preserves config extras', async () => {
    const b = await readFixture('windsurf');
    expect(b.permissions).toEqual({
      allow: ['read(**)', 'bash(npm run *)', 'mcp:github:create_issue'],
      ask: ['bash(git push *)', 'write(./config/**)'],
      deny: ['read(./.env)', 'read(./.env.*)', 'bash(curl *)', 'mcp:github:*'],
    });
    expect(b.extra?.windsurf?.config).toEqual({
      read_config_from: { cursor: false, windsurf: true },
    });
    expect(b.diagnostics).toEqual([]);
  });

  it('tolerates malformed input and maps legacy Cascade hooks/workflows with diagnostics', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.devin', 'rules'), { recursive: true });
      await fs.mkdir(path.join(dir, '.devin', 'hooks'), { recursive: true });
      await fs.mkdir(path.join(dir, '.windsurf'), { recursive: true });
      await fs.mkdir(path.join(dir, '.windsurf', 'workflows'), { recursive: true });
      await fs.mkdir(path.join(dir, '.devin', 'workflows'), { recursive: true });
      await fs.writeFile(path.join(dir, '.devin', 'rules', 'broken.md'), '---\ntrigger: [oops\n---\nBody\n');
      await fs.writeFile(path.join(dir, '.devin', 'rules', 'agent-rule.md'), '---\ntrigger: agent\ndescription: Agent decides\n---\nBody\n');
      await fs.writeFile(path.join(dir, '.devin', 'mcp_config.json'), '{ "mcpServers": { "bad": ');
      await fs.writeFile(
        path.join(dir, '.devin', 'hooks.v1.json'),
        JSON.stringify({
          PreToolUse: [
            {
              matcher: 'exec',
              hooks: [
                { type: 'mcp_tool', tool: 'x' },
                { type: 'command', command: 'echo ok', timeout: 2 },
              ],
            },
          ],
        }),
      );
      await fs.writeFile(
        path.join(dir, '.windsurf', 'hooks.json'),
        JSON.stringify({
          hooks: {
            pre_run_command: [{ command: 'echo legacy', show_output: true, working_directory: '.' }],
            post_setup_worktree: [{ command: 'bash setup.sh' }],
          },
        }),
      );
      await fs.writeFile(path.join(dir, '.windsurf', 'global_rules.md'), 'Legacy global\n');
      await fs.writeFile(path.join(dir, '.devin', 'workflows', 'deploy.md'), '---\ndescription: Deploy it\n---\n1. Deploy\n');
      await fs.writeFile(path.join(dir, '.windsurf', 'workflows', 'deploy.md'), '1. Legacy duplicate\n');
      await fs.writeFile(path.join(dir, '.windsurf', 'workflows', 'legacy.md'), '1. Legacy workflow\n');

      const b = await windsurfAdapter.read(dir, { scope: 'project', kinds: ALL });
      const codes = b.diagnostics.map((d) => d.code);
      expect(codes).toContain('parse-error');
      expect(codes).toContain('dropped');
      expect(b.diagnostics.every((d) => d.level === 'warn')).toBe(true);

      const broken = b.rules.find((r) => r.name === 'broken')!;
      expect(broken.activation).toBe('always');
      const agentRule = b.rules.find((r) => r.name === 'agent-rule')!;
      expect(agentRule.activation).toBe('model');
      expect(agentRule.extra?.windsurf?.rawTrigger).toBe('agent');

      const instructions = b.instructions.map((i) => i.sourcePath);
      expect(instructions).toContain('.windsurf/global_rules.md');

      expect(b.mcpServers).toEqual([]);
      const hooks = b.hooks;
      expect(hooks.some((h) => h.event === 'preToolUse' && h.command === 'echo ok' && h.timeoutMs === 2000)).toBe(true);
      expect(hooks.find((h) => h.command === 'echo legacy')).toMatchObject({
        event: 'preToolUse',
        extra: { windsurf: { legacyFields: { show_output: true, working_directory: '.' } } },
      });
      expect(hooks.find((h) => h.sourcePath === '.windsurf/hooks.json' && h.event === 'other:post_setup_worktree')).toBeTruthy();
      expect(b.diagnostics.some((d) => d.code === 'dropped' && d.message.includes('mcp_tool'))).toBe(true);

      expect(b.commands.map((c) => c.name)).toEqual(['deploy', 'legacy']);
      expect(b.commands[0]?.description).toBe('Deploy it');
      expect(b.diagnostics.some((d) => d.message.includes('Legacy workflow'))).toBe(true);
    } finally {
      await removeDir(dir);
    }
  });

  it('reads user-scope paths and maps wildcard MCP permissions', async () => {
    const home = await makeTempDir();
    try {
      await fs.mkdir(path.join(home, '.config', 'devin', 'skills', 'u-skill'), { recursive: true });
      await fs.mkdir(path.join(home, '.config', 'devin', 'agents'), { recursive: true });
      await fs.mkdir(path.join(home, '.devin', 'rules'), { recursive: true });
      await fs.writeFile(path.join(home, '.config', 'devin', 'AGENTS.md'), 'User instructions\n');
      await fs.writeFile(path.join(home, '.devin', 'global_rules.md'), 'User global\n');
      await fs.writeFile(path.join(home, '.devin', 'rules', 'u-rule.md'), '---\ntrigger: always_on\n---\nRule\n');
      await fs.writeFile(path.join(home, '.config', 'devin', 'skills', 'u-skill', 'SKILL.md'), '---\nname: u-skill\ndescription: User skill\n---\nBody\n');
      await fs.writeFile(path.join(home, '.config', 'devin', 'agents', 'u-agent.md'), '---\nname: u-agent\ndescription: User agent\n---\nPrompt\n');
      await fs.writeFile(path.join(home, '.config', 'devin', 'mcp_config.json'), JSON.stringify({ mcpServers: { ux: { url: 'https://u.example.com/mcp' } } }));
      await fs.writeFile(
        path.join(home, '.config', 'devin', 'config.json'),
        JSON.stringify({ permissions: { allow: ['Read(**)', 'mcp__*', 'exec', 'edit'], deny: ['Write(./secrets/**)'] } }),
      );
      const detail = await windsurfAdapter.read(home, { scope: 'user', kinds: ALL });
      expect(detail.instructions.map((i) => i.sourcePath)).toEqual([
        '.config/devin/AGENTS.md',
        '.devin/global_rules.md',
      ]);
      expect(detail.rules.map((r) => r.name)).toEqual(['u-rule']);
      expect(detail.skills.map((s) => s.name)).toEqual(['u-skill']);
      expect(detail.agents.map((a) => a.name)).toEqual(['u-agent']);
      expect(detail.mcpServers.map((s) => s.name)).toEqual(['ux']);
      expect(detail.permissions).toEqual({
        allow: ['read(**)', 'mcp:*:*', 'bash', 'edit'],
        ask: [],
        deny: ['write(./secrets/**)'],
      });

      // Round-trip the wildcard permission on a temp tree.
      const plan = windsurfAdapter.plan(detail, { kinds: ['permissions'] });
      const cfg = plan.files.find((f) => f.path === '.config/devin/config.json')!;
      expect(cfg).toBeDefined();
      const parsed = JSON.parse(cfg.content as string) as { permissions: { allow: string[] } };
      expect(parsed.permissions.allow).toEqual(['Read(**)', 'mcp__*', 'exec', 'edit']);
    } finally {
      await removeDir(home);
    }
  });

  it('detects Devin/Windsurf projects', async () => {
    expect(await windsurfAdapter.detect(fixtureDir('windsurf'))).toBe(true);
    expect(await windsurfAdapter.detect(fixtureDir('opencode'))).toBe(false);
    const empty = await makeTempDir();
    try {
      expect(await windsurfAdapter.detect(empty)).toBe(false);
      await fs.writeFile(path.join(empty, '.windsurfrules'), 'rules\n');
      expect(await windsurfAdapter.detect(empty)).toBe(true);
    } finally {
      await removeDir(empty);
    }
  });
});

describe('windsurf adapter — plan', () => {
  it('writes the current .devin layout with restored extras and mode/secret fidelity', async () => {
    const b = await readFixture('windsurf');
    const out = await makeTempDir();
    try {
      const plan = windsurfAdapter.plan(b, { kinds: ALL });
      expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);
      expect(plan.diagnostics.some((d) => d.level === 'info' && d.message.includes('current .devin/ layout'))).toBe(true);
      expect(plan.diagnostics.filter((d) => d.code === 'model').map((d) => d.item).sort()).toEqual([
        'reviewer',
        'security-auditor',
      ]);

      const paths = plan.files.map((f) => f.path).sort();
      expect(paths).toContain('AGENTS.md');
      expect(paths).toContain('.devin/global_rules.md');
      expect(paths).toContain('packages/api/AGENTS.md');
      expect(paths).toContain('.devin/rules/legacy-style.md');
      expect(paths).toContain('.devin/skills/release-notes/SKILL.md');
      expect(paths).toContain('.devin/skills/release-notes/scripts/collect.sh');
      expect(paths).toContain('.devin/agents/security-auditor.md');
      expect(paths).not.toContain('.devin/agents/security-auditor/AGENT.md');

      await writePlan(out, plan.files);
      const apiRule = parseFrontmatter(await fs.readFile(path.join(out, '.devin/rules/api-design.md'), 'utf8'));
      expect(apiRule.data).toMatchObject({ trigger: 'always_on', description: 'API design rules' });
      const testingRule = parseFrontmatter(await fs.readFile(path.join(out, '.devin/rules/testing.md'), 'utf8'));
      expect(testingRule.data).toMatchObject({ trigger: 'glob', globs: '**/*.test.ts' });
      const manualRule = parseFrontmatter(await fs.readFile(path.join(out, '.devin/rules/release-manual.md'), 'utf8'));
      expect(manualRule.data.trigger).toBe('manual');

      const deploy = parseFrontmatter(await fs.readFile(path.join(out, '.devin/skills/deploy-to-production/SKILL.md'), 'utf8'));
      expect(deploy.data).toMatchObject({
        name: 'deploy-to-production',
        'argument-hint': '[environment]',
        'allowed-tools': ['read', 'exec', 'mcp__github__create_issue'],
        triggers: ['user', 'model'],
      });
      const notes = parseFrontmatter(await fs.readFile(path.join(out, '.devin/skills/release-notes/SKILL.md'), 'utf8'));
      expect(notes.data.triggers).toEqual(['user']);

      const reviewer = parseFrontmatter(await fs.readFile(path.join(out, '.devin/agents/reviewer.md'), 'utf8'));
      expect(reviewer.data).toMatchObject({
        name: 'reviewer',
        description: 'Reviews code changes for correctness and style',
        model: 'sonnet',
        'allowed-tools': ['read', 'grep', 'glob', 'exec'],
        'max-nesting': 1,
      });

      const mcp = JSON.parse(await fs.readFile(path.join(out, '.devin/mcp_config.json'), 'utf8')) as {
        mcpServers: Record<string, Record<string, unknown>>;
      };
      expect(Object.keys(mcp.mcpServers).sort()).toEqual(['local-only', 'notion', 'server-name', 'sse-legacy']);
      expect((mcp.mcpServers['server-name']?.env as Record<string, string>).API_KEY).toBe('super-secret-env-value');
      expect(mcp.mcpServers.notion).toMatchObject({
        url: 'https://mcp.notion.com/mcp',
        transport: 'http',
        disabled: false,
        oauthClientId: 'client-id-123',
      });
      expect(mcp.mcpServers['sse-legacy']).toMatchObject({
        transport: 'sse',
        disabledTools: ['dangerous_tool', 'drop_database'],
      });
      expect(mcp.mcpServers['local-only']).toMatchObject({ disabled: true });

      const hooks = JSON.parse(await fs.readFile(path.join(out, '.devin/hooks.v1.json'), 'utf8')) as Record<
        string,
        { matcher?: string; hooks: Record<string, unknown>[] }[]
      >;
      expect(Object.keys(hooks).sort()).toEqual([
        'PostToolUse',
        'PreCompact',
        'PreToolUse',
        'SessionStart',
        'Stop',
        'UserPromptSubmit',
      ]);
      expect(hooks.PreToolUse?.[0]?.matcher).toBe('exec');
      expect(hooks.PreToolUse?.[0]?.hooks[0]).toMatchObject({ type: 'command', command: './scripts/check-command.sh', timeout: 10 });
      expect(hooks.PreToolUse?.[1]?.hooks[0]).toMatchObject({ type: 'prompt', prompt: 'Review the command before execution' });

      const config = JSON.parse(await fs.readFile(path.join(out, '.devin/config.json'), 'utf8')) as {
        permissions: Record<string, string[]>;
        read_config_from: Record<string, boolean>;
      };
      expect(config.permissions.allow).toEqual(['Read(**)', 'Exec(npm run *)', 'mcp__github__create_issue']);
      expect(config.permissions.ask).toEqual(['Exec(git push *)', 'Write(./config/**)']);
      expect(config.permissions.deny).toEqual([
        'Read(./.env)',
        'Read(./.env.*)',
        'Exec(curl *)',
        'mcp__github__*',
      ]);
      expect(config.read_config_from).toEqual({ cursor: false, windsurf: true });
    } finally {
      await removeDir(out);
    }
  });

  it('converts a Claude Code bundle with fallbacks and explicit diagnostics', async () => {
    const claude = await readFixture('claude-code');
    const plan = windsurfAdapter.plan(claude, { kinds: ALL });
    expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);

    // instructions merged to AGENTS.md / nested AGENTS.md
    expect(plan.files.some((f) => f.path === 'AGENTS.md')).toBe(true);
    expect(plan.files.some((f) => f.path === 'packages/api/AGENTS.md')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'instructions' && d.code === 'lossy' && d.message.includes('merged'))).toBe(true);

    // rules: multi-glob brace combination + dropped description
    const apiRule = parseFrontmatter(plan.files.find((f) => f.path === '.devin/rules/api.md')!.content as string);
    expect(apiRule.data).toMatchObject({
      trigger: 'glob',
      globs: '{src/api/**/*.ts,src/api/**/*.tsx}',
    });
    expect(plan.diagnostics.some((d) => d.kind === 'rules' && d.item === 'api' && d.code === 'lossy')).toBe(true);
    expect(
      plan.diagnostics.some(
        (d) => d.kind === 'rules' && d.item === 'nested-security' && d.code === 'lossy' && d.message.includes('frontmatter.description'),
      ),
    ).toBe(true);

    // skills: standard fields dropped, tools approved for one command only left out, placeholders lossy
    const deploySkill = parseFrontmatter(
      plan.files.find((f) => f.path === '.devin/skills/deploy/SKILL.md')!.content as string,
    );
    expect(deploySkill.data).toMatchObject({
      name: 'deploy',
      triggers: ['user'],
      'allowed-tools': ['read'],
    });
    expect(deploySkill.body).toContain('Deploy the user\'s arguments');
    expect(
      plan.diagnostics.some(
        (d) => d.kind === 'skills' && d.item === 'deploy' && d.code === 'lossy' && d.field === 'license' && d.message.includes('license'),
      ),
    ).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.code === 'lossy' && d.message.includes("'bash(git status)' left out"))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.code === 'lossy' && d.message.includes('allowed-tools'))).toBe(true);

    // commands -> skills fallback
    const reviewSkill = parseFrontmatter(
      plan.files.find((f) => f.path === '.devin/skills/review/SKILL.md')!.content as string,
    );
    expect(reviewSkill.data).toMatchObject({
      name: 'review',
      description: 'Review the current diff for bugs',
      'argument-hint': '[focus]',
      model: 'sonnet',
    });
    expect(reviewSkill.body).toContain("Review the user's arguments with focus on argument 1.");
    expect(reviewSkill.body).toContain('the output of `git diff --stat`');
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'approximated')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'model')).toBe(true);

    // agents: disallowedTools dropped, modes lossy, model diagnostics
    const reviewer = parseFrontmatter(
      plan.files.find((f) => f.path === '.devin/agents/code-reviewer.md')!.content as string,
    );
    expect(reviewer.data).toMatchObject({
      name: 'code-reviewer',
      model: 'sonnet',
      'allowed-tools': ['read', 'glob', 'grep', 'exec'],
    });
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'code-reviewer' && d.code === 'lossy' && d.field === 'disallowedTools' && d.message.includes('disallowedTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'code-reviewer' && d.code === 'model')).toBe(true);

    // MCP: timeoutMs dropped, extra fields reported dropped, secrets preserved but never in diagnostics
    const mcp = JSON.parse(plan.files.find((f) => f.path === '.devin/mcp_config.json')!.content as string) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect((mcp.mcpServers['local-tools']?.env as Record<string, string>).API_KEY).toBe('super-secret-env-value');
    expect((mcp.mcpServers['api-server']?.headers as Record<string, string>).Authorization).toBe('Bearer super-secret-header-token');
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'local-tools' && d.code === 'lossy' && d.field === 'timeoutMs' && d.message.includes('timeoutMs'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'api-server' && d.code === 'lossy' && d.message.includes('alwaysLoad'))).toBe(true);

    // hooks: command/prompt mapped; http dropped; matcher timeout ok
    const hooks = JSON.parse(plan.files.find((f) => f.path === '.devin/hooks.v1.json')!.content as string) as Record<
      string,
      { matcher?: string; hooks: Record<string, unknown>[] }[]
    >;
    expect(hooks.PostToolUse?.[0]).toMatchObject({ matcher: 'edit|write' });
    expect(hooks.PostToolUse?.[0]?.hooks[0]).toMatchObject({
      type: 'command',
      command: '.claude/hooks/lint.sh',
      timeout: 30,
    });
    expect(hooks.PreToolUse?.[0]?.hooks[0]).toMatchObject({ type: 'command', command: '.claude/hooks/block-rm.sh' });
    expect(hooks.UserPromptSubmit?.[0]?.hooks[0]).toMatchObject({ type: 'prompt', prompt: 'Classify the request: $ARGUMENTS' });
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('sessionStart'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'lossy' && d.message.includes('if'))).toBe(true);

    // permissions mapped + foreign bundle extras dropped
    const config = JSON.parse(plan.files.find((f) => f.path === '.devin/config.json')!.content as string) as {
      permissions: Record<string, string[]>;
    };
    expect(config.permissions.allow).toContain('mcp__api-server__*');
    expect(config.permissions.deny).toContain('Write(./secrets/**)');
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.message.includes('settings.$schema'))).toBe(true);

    // no secret value leaked in diagnostics
    const diagText = plan.diagnostics.map((d) => `${d.item ?? ''} ${d.message}`).join('\n');
    expect(diagText).not.toContain('super-secret');
    expect(diagText).not.toContain('hook-secret');
  });

  it('reports lossy fields for a generic foreign bundle', () => {
    const bundle = {
      source: 'claude-code' as const,
      instructions: [],
      rules: [
        {
          name: 'globs-brace',
          scope: 'project' as const,
          activation: 'glob' as const,
          globs: ['src/{a,b}/**', 'tests/**'],
          body: 'Body',
        },
      ],
      skills: [
        {
          name: 'Big Skill',
          scope: 'project' as const,
          description: 'Desc',
          body: 'Run {{SHELL:ls}} for {{INPUT:env}}',
          files: [{ path: '../escape.txt', content: new Uint8Array([1]) }],
          allowedTools: ['read', 'write'],
          license: 'MIT',
          compatibility: 'linux',
          metadata: { a: 'b' },
          disableModelInvocation: true,
        },
      ],
      commands: [],
      agents: [
        {
          name: 'primary-agent',
          scope: 'project' as const,
          description: 'Desc',
          body: 'Prompt',
          mode: 'primary' as const,
          tools: ['read'],
          disallowedTools: ['bash'],
          model: 'opus',
        },
      ],
      mcpServers: [
        {
          name: 'srv',
          scope: 'project' as const,
          transport: 'stdio' as const,
          command: 'node',
          cwd: '/srv',
          timeoutMs: 1000,
          includeTools: ['a'],
          excludeTools: ['b'],
          enabled: false,
        },
      ],
      hooks: [],
      permissions: { allow: ['write', 'webfetch'], ask: [], deny: ['edit(x)'] },
      diagnostics: [],
    };
    const plan = getAdapter('windsurf').plan(bundle, { kinds: ALL });
    expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);
    expect(plan.diagnostics.some((d) => d.kind === 'rules' && d.code === 'lossy' && d.message.includes('joined with commas'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.code === 'lossy' && d.message.includes('normalized'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.code === 'lossy' && d.field === 'license' && d.message.includes('license'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.code === 'lossy' && d.message.includes('SHELL:ls'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.code === 'lossy' && d.message.includes('INPUT:env'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.code === 'lossy' && d.field === 'files' && d.message.includes('../escape.txt'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.code === 'lossy' && d.field === 'disallowedTools' && d.message.includes('disallowedTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.code === 'lossy' && d.field === 'mode' && d.message.includes('mode'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.code === 'lossy' && d.field === 'cwd' && d.message.includes('cwd'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.code === 'lossy' && d.field === 'timeoutMs' && d.message.includes('timeoutMs'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.code === 'lossy' && d.field === 'includeTools' && d.message.includes('includeTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.code === 'lossy' && d.item === 'write')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.code === 'lossy' && d.item === 'edit(x)')).toBe(true);
  });
});
