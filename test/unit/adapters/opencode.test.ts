import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { opencodeAdapter, parseFrontmatter, parseJsonc } from '../../../src/index.js';
import { ALL, fixtureDir, makeTempDir, readFixture, removeDir, writePlan } from '../../helpers.js';

describe('opencode adapter — read', () => {
  it('reads AGENTS.md root/nested, per-directory CLAUDE.md fallback and config instructions', async () => {
    const b = await readFixture('opencode');
    expect(b.instructions.map((i) => i.name)).toEqual([
      'agents-md',
      'packages-web-agents-md',
      'tools-claude-md',
      'config-contributing',
      'config-docs-guidelines',
      'config-https-example-com-instructions',
    ]);
    expect(b.instructions[0]).toMatchObject({ dir: '', sourcePath: 'AGENTS.md' });
    expect(b.instructions[0]?.body).toContain('Run `bun typecheck`');
    expect(b.instructions[1]).toMatchObject({ dir: 'packages/web' });
    expect(b.instructions[2]).toMatchObject({ dir: 'tools' });
    expect(b.instructions[2]?.extra?.['opencode']).toEqual({ file: 'CLAUDE.md' });
    expect(b.instructions[3]?.body).toContain('Open a draft PR early');
    expect(b.instructions[3]?.extra?.['opencode']).toEqual({ instructionsEntry: 'CONTRIBUTING.md' });
    expect(b.instructions[4]?.body).toBe('');
    expect(b.instructions[5]?.body).toBe('');
    expect(b.diagnostics.some((d) => d.code === 'unverified' && d.item === 'config-docs-guidelines')).toBe(true);
    expect(b.diagnostics.some((d) => d.code === 'unverified' && d.item === 'config-https-example-com-instructions')).toBe(true);
  });

  it('reads skills with path-derived IDs, metadata autoinvoke, disable-model-invocation and supporting files', async () => {
    const b = await readFixture('opencode');
    expect(b.skills.map((s) => s.name)).toEqual(['code-review', 'git-release', 'release-notes']);
    const review = b.skills[0]!;
    expect(review.description).toBe('Review changes for correctness and regressions');
    expect(review.disableModelInvocation).toBe(true);
    expect(review.metadata).toEqual({ 'opencode/autoinvoke': 'false', owner: 'quality-team' });
    expect(review.extra?.['opencode']).toBeUndefined();

    const release = b.skills[1]!;
    expect(release.description).toContain('Prepare release notes');
    expect(release.extra?.['opencode']?.name).toBe('Git Release');
    expect(release.files.map((f) => f.path)).toEqual(['references/release-policy.md', 'scripts/changelog.ts']);
    expect(Buffer.from(release.files[1]!.content).toString('utf8')).toContain('changelog');

    const notes = b.skills[2]!;
    expect(notes.disableModelInvocation).toBe(true);
    expect(notes.license).toBe('MIT');
    expect(notes.compatibility).toBe('Requires git');
  });

  it('reads markdown + JSON commands with canonical placeholders', async () => {
    const b = await readFixture('opencode');
    expect(b.commands.map((c) => c.name)).toEqual(['audit', 'compare', 'team-deploy']);
    const audit = b.commands[0]!;
    expect(audit.description).toBe('Audit a package');
    expect(audit.agent).toBe('general');
    expect(audit.model).toBe('anthropic/claude-sonnet-5-5#high');
    expect(audit.body).toBe('Audit {{ARGS}} and report findings.');
    expect(audit.extra?.['opencode']?.frontmatter).toEqual({ subagent: true });

    const compare = b.commands[1]!;
    expect(compare.description).toBe('Compare two branches');
    expect(compare.agent).toBe('plan');
    expect(compare.body).toContain('Compare {{ARG:1}} with {{ARG:2}} and summarize the differences.');
    expect(compare.body).toContain('{{SHELL:git log --oneline -n 20}}');

    const deploy = b.commands[2]!;
    expect(deploy.body).toBe('Deploy {{ARGS}} using the team checklist.');
    expect(deploy.extra?.['opencode']?.frontmatter).toEqual({ subagent: true });
    expect(deploy.sourcePath).toBe('.opencode/commands/team/deploy.md');
  });

  it('reads markdown + JSON agents, preserving permissions/model object extras', async () => {
    const b = await readFixture('opencode');
    expect(b.agents.map((a) => a.name)).toEqual(['explorer', 'planner', 'reviewer']);
    const planner = b.agents[1]!;
    expect(planner.description).toBe('Plans multi-step changes before implementation');
    expect(planner.mode).toBe('primary');
    expect(planner.model).toBe('anthropic/claude-sonnet-5-5#high');
    expect(planner.body).toBe('Break work into small verifiable steps. Do not edit files.');
    expect(planner.extra?.['opencode']?.modelObject).toEqual({
      providerID: 'anthropic',
      model: 'claude-sonnet-5-5',
      variant: 'high',
    });
    expect((planner.extra?.['opencode']?.frontmatter as any).steps).toBe(8);
    expect((planner.extra?.['opencode']?.frontmatter as any).color).toBe('#ff6b6b');
    expect((planner.extra?.['opencode']?.frontmatter as any).permissions).toEqual([
      { action: 'edit', resource: '*', effect: 'deny' },
    ]);

    const reviewer = b.agents[2]!;
    expect(reviewer.mode).toBe('subagent');
    expect(reviewer.model).toBe('anthropic/claude-sonnet-5-5#high');
    expect(reviewer.description).toContain('Reviews changes');
    expect((reviewer.extra?.['opencode']?.frontmatter as any).hidden).toBe(false);
    expect((reviewer.extra?.['opencode']?.frontmatter as any).steps).toBe(6);

    const explorer = b.agents[0]!;
    expect(explorer.mode).toBe('all');
    expect(explorer.model).toBeUndefined();
  });

  it('reads MCP servers (local/remote), global mcp.timeout and server extras', async () => {
    const b = await readFixture('opencode');
    expect(b.mcpServers.map((s) => s.name)).toEqual(['context7', 'local-tools', 'playwright']);
    const ctx7 = b.mcpServers[0]!;
    expect(ctx7.transport).toBe('http');
    expect(ctx7.url).toBe('https://mcp.context7.com/mcp');
    expect(ctx7.headers).toEqual({ CONTEXT7_API_KEY: '{env:CONTEXT7_API_KEY}' });
    expect(ctx7.timeoutMs).toBe(60000);
    expect(ctx7.extra?.['opencode']).toMatchObject({
      oauth: false,
      codemode: false,
      timeoutObject: { startup: 15000, execution: 60000 },
    });

    const local = b.mcpServers[1]!;
    expect(local.transport).toBe('stdio');
    expect(local.command).toBe('node');
    expect(local.args).toEqual(['scripts/mcp-server.js', '--verbose']);
    expect(local.cwd).toBe('.');
    expect(local.env).toEqual({ API_KEY: 'opencode-super-secret', CACHE_DIR: '/tmp/cache' });
    expect(local.enabled).toBe(true);
    expect(local.extra?.['opencode']).toEqual({ pool: true });

    const pw = b.mcpServers[2]!;
    expect(pw.transport).toBe('stdio');
    expect(pw.enabled).toBeUndefined();
    expect(pw.timeoutMs).toBeUndefined();

    expect(b.extra?.['opencode']?.mcpTimeout).toEqual({ startup: 20000, catalog: 25000 });
  });

  it('reads ordered permissions into canonical allow/ask/deny lists and preserves config extras', async () => {
    const b = await readFixture('opencode');
    expect(b.permissions).toEqual({
      allow: ['*(*)', 'bash(git status *)', 'bash(git diff *)'],
      ask: ['read(*.env)', 'external_directory(*)'],
      deny: ['bash(git push *)', 'edit(*.env)'],
    });
    expect(b.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'permissions')).toBe(true);
    expect(b.extra?.['opencode']?.config).toEqual({
      $schema: 'https://opencode.ai/config.json',
      model: 'anthropic/claude-sonnet-5-5',
      default_agent: 'build',
      skills: ['./team-skills'],
      policies: [{ action: 'provider.use', resource: 'openai', effect: 'deny' }],
    });
    expect(b.extra?.['opencode']?.mcpTimeout).toEqual({ startup: 20000, catalog: 25000 });
  });

  it('tolerates malformed JSONC config and invalid markdown frontmatter', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.opencode', 'skills', 'broken'), { recursive: true });
      await fs.writeFile(path.join(dir, 'opencode.json'), '{ "permissions": [, }');
      await fs.writeFile(path.join(dir, '.opencode', 'skills', 'broken', 'SKILL.md'), '---\ndescription: [oops\n---\nBody\n');
      const b = await opencodeAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.diagnostics.some((d) => d.code === 'parse-error')).toBe(true);
      // skill still read with fallback empty frontmatter
      expect(b.skills.map((s) => s.name)).toContain('broken');
      expect(b.diagnostics.every((d) => d.level === 'warn')).toBe(true);
    } finally {
      await removeDir(dir);
    }
  });

  it('reads user scope from ~/.config/opencode layout', async () => {
    const home = await makeTempDir();
    try {
      await fs.mkdir(path.join(home, '.config', 'opencode', 'skills', 'global-skill'), { recursive: true });
      await fs.writeFile(path.join(home, '.config', 'opencode', 'AGENTS.md'), 'Global OpenCode instructions\n');
      await fs.writeFile(
        path.join(home, '.config', 'opencode', 'skills', 'global-skill', 'SKILL.md'),
        '---\ndescription: Global skill\n---\nDo global things.\n',
      );
      await fs.writeFile(path.join(home, '.config', 'opencode', 'opencode.json'), JSON.stringify({ permissions: [] }));
      const b = await opencodeAdapter.read(home, { scope: 'user', kinds: ALL });
      expect(b.instructions[0]).toMatchObject({ scope: 'user', body: 'Global OpenCode instructions\n' });
      expect(b.skills[0]).toMatchObject({ scope: 'user', name: 'global-skill' });
      expect(b.permissions).toEqual({ allow: [], ask: [], deny: [] });
    } finally {
      await removeDir(home);
    }
  });

  it('detects OpenCode projects', async () => {
    expect(await opencodeAdapter.detect(fixtureDir('opencode'))).toBe(true);
    expect(await opencodeAdapter.detect(fixtureDir('claude-code'))).toBe(false);
  });
});

describe('opencode adapter — plan', () => {
  it('writes AGENTS.md, skills, commands, agents and opencode.json with restored config extras', async () => {
    const b = await readFixture('opencode');
    const out = await makeTempDir();
    try {
      const plan = opencodeAdapter.plan(b, { kinds: ALL });
      await writePlan(out, plan.files);
      const paths = plan.files.map((f) => f.path).sort();
      expect(paths).toContain('AGENTS.md');
      expect(paths).toContain('packages/web/AGENTS.md');
      expect(paths).toContain('tools/CLAUDE.md');
      expect(paths).toContain('CONTRIBUTING.md');
      expect(paths).toContain('.opencode/skills/git-release/SKILL.md');
      expect(paths).toContain('.opencode/skills/git-release/scripts/changelog.ts');
      expect(paths).toContain('.opencode/commands/audit.md');
      expect(paths).toContain('.opencode/commands/compare.md');
      expect(paths).toContain('.opencode/agents/planner.md');
      expect(paths).toContain('.opencode/agents/reviewer.md');
      expect(paths).toContain('opencode.json');

      const reviewSkill = parseFrontmatter(await fs.readFile(path.join(out, '.opencode/skills/code-review/SKILL.md'), 'utf8'));
      expect(reviewSkill.data.metadata).toEqual({ 'opencode/autoinvoke': false, owner: 'quality-team' });
      expect(reviewSkill.data['disable-model-invocation']).toBeUndefined();
      expect(reviewSkill.data.name).toBeUndefined();

      const releaseSkill = parseFrontmatter(await fs.readFile(path.join(out, '.opencode/skills/git-release/SKILL.md'), 'utf8'));
      expect(releaseSkill.data.name).toBe('Git Release');

      const notesSkill = parseFrontmatter(await fs.readFile(path.join(out, '.opencode/skills/release-notes/SKILL.md'), 'utf8'));
      expect(notesSkill.data['disable-model-invocation']).toBe(true);

      const plannerMd = parseFrontmatter(await fs.readFile(path.join(out, '.opencode/agents/planner.md'), 'utf8'));
      expect(plannerMd.data.model).toEqual({ providerID: 'anthropic', model: 'claude-sonnet-5-5', variant: 'high' });
      expect(plannerMd.data.mode).toBe('primary');
      expect(plannerMd.data.steps).toBe(8);
      expect(plannerMd.data.permissions).toEqual([{ action: 'edit', resource: '*', effect: 'deny' }]);

      const config = parseJsonc(await fs.readFile(path.join(out, 'opencode.json'), 'utf8'));
      expect(config.errors).toEqual([]);
      const cfg = config.value as any;
      expect(cfg.$schema).toBe('https://opencode.ai/config.json');
      expect(cfg.policies).toEqual([{ action: 'provider.use', resource: 'openai', effect: 'deny' }]);
      expect(cfg.instructions).toEqual(['CONTRIBUTING.md', 'docs/guidelines/*.md', 'https://example.com/instructions.md']);
      expect(cfg.mcp.timeout).toEqual({ startup: 20000, catalog: 25000 });
      expect(cfg.mcp.servers.context7.timeout).toEqual({ startup: 15000, execution: 60000 });
      expect(cfg.mcp.servers.context7.codemode).toBe(false);
      expect(cfg.mcp.servers['local-tools'].command).toEqual(['node', 'scripts/mcp-server.js', '--verbose']);
      expect(cfg.mcp.servers['local-tools'].environment.API_KEY).toBe('opencode-super-secret');
      expect(cfg.mcp.servers['local-tools'].disabled).toBe(false);
      expect(cfg.mcp.servers['local-tools'].pool).toBe(true);
      expect(cfg.permissions).toHaveLength(7);
    } finally {
      await removeDir(out);
    }
  });

  it('converts rules from another harness into AGENTS.md sections with nested dirs for simple glob prefixes', async () => {
    const claude = await readFixture('claude-code');
    const plan = opencodeAdapter.plan(claude, { kinds: ['rules'] });
    const byPath = new Map(plan.files.map((f) => [f.path, f.content as string]));
    expect(byPath.has('src/api/AGENTS.md')).toBe(true);
    expect(byPath.get('src/api/AGENTS.md')).toContain('Applies to files matching `src/api/**/*.ts`, `src/api/**/*.tsx`.');
    expect(byPath.has('src/auth/AGENTS.md')).toBe(true);
    expect(byPath.get('AGENTS.md')).toContain('Applies to files matching `tests/**`, `e2e/**`.');
    expect(byPath.get('AGENTS.md')).toContain('Always applies.');
    expect(byPath.get('AGENTS.md')).toContain('# Style Rules');

    const approx = plan.diagnostics.filter((d) => d.code === 'approximated' && d.kind === 'rules');
    expect(approx.map((d) => d.item).sort()).toEqual(['api', 'nested-security', 'style', 'testing']);
    const messages = approx.map((d) => d.message).join('\n');
    expect(messages).toContain('nested instructions at src/api/AGENTS.md');
    expect(messages).toContain('appended to AGENTS.md');
  });

  it('drops hooks, SSE MCP servers and reports field losses with diagnostics while converting from Claude', async () => {
    const claude = await readFixture('claude-code');
    const plan = opencodeAdapter.plan(claude, { kinds: ALL });
    expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);
    const hookDiags = plan.diagnostics.filter(
      (d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('no declarative hook'),
    );
    expect(hookDiags).toHaveLength(4);
    expect(hookDiags.map((d) => d.message).join('\n')).toContain("event 'preToolUse'");
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.message.includes("Field 'if'"))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.message.includes('headers.Authorization'))).toBe(true);

    const sse = plan.diagnostics.find((d) => d.kind === 'mcp' && d.item === 'sse-server');
    expect(sse?.code).toBe('dropped');
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'api-server' && d.message.includes('alwaysLoad'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'api-server' && d.message.includes('timeoutMs mapped'))).toBe(true);

    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.message.includes('allowedTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.code === 'lossy' && d.message.includes('FILE:'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.message.includes('argumentHint'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'code-reviewer' && d.code === 'approximated')).toBe(true);
    expect(
      plan.diagnostics.some(
        (d) => d.kind === 'permissions' && d.code === 'lossy' && d.item === 'write(./secrets/**)',
      ),
    ).toBe(true);

    const paths = plan.files.map((f) => f.path);
    expect(paths).toContain('AGENTS.md');
    expect(paths).toContain('src/api/AGENTS.md');
    expect(paths).toContain('opencode.json');
    expect(paths.some((p) => p.includes('hooks'))).toBe(false);
    const config = JSON.parse(plan.files.find((f) => f.path === 'opencode.json')!.content as string);
    expect(config.mcp.servers['sse-server']).toBeUndefined();
    // secret values are preserved verbatim in planned config
    expect(config.mcp.servers['local-tools'].environment.API_KEY).toBe('super-secret-env-value');
  });

  it('reports drop diagnostics for skills disableModelInvocation unsupported? (opencode supports it) and foreign skill fields', async () => {
    const claude = await readFixture('claude-code');
    const plan = opencodeAdapter.plan(claude, { kinds: ['skills'] });
    const deploy = parseFrontmatter(plan.files.find((f) => f.path === '.opencode/skills/deploy/SKILL.md')!.content as string);
    expect(deploy.data['disable-model-invocation']).toBe(true);
    expect(deploy.data.metadata).toEqual({ owner: 'platform-team', version: '1.2' });
    expect(deploy.data.description).toContain('Deploy the service');
    expect(deploy.body).toContain('Deploy $ARGUMENTS to the requested environment.');
    expect(deploy.body).toContain('$1');
    expect(deploy.body).toContain('!`git status --short`');
    expect(deploy.body).toContain('the contents of `references/runbook.md`');
    expect(plan.files.some((f) => f.path === '.opencode/skills/changelog/SKILL.md')).toBe(true);
  });
});
