import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { parseFrontmatter } from '../../../src/index.js';
import { rooCodeAdapter } from '../../../src/adapters/roo-code.js';
import { ALL, fixtureDir, makeTempDir, readFixture, removeDir, writePlan } from '../../helpers.js';

describe('roo-code adapter — read', () => {
  it('reads root AGENTS.md, .roo/rules, mode rules and fallbacks', async () => {
    const b = await readFixture('roo-code');
    expect(b.instructions.map((i) => i.name)).toEqual(['agents-md']);
    expect(b.instructions[0]).toMatchObject({ dir: '', scope: 'project' });
    expect(b.instructions[0]?.body).toContain('Run `npm test`');
    expect(b.instructions[0]?.extra?.['roo-code']).toEqual({ file: 'AGENTS.md' });

    expect(b.rules.map((r) => r.name)).toEqual([
      'api-endpoints',
      'architect-rules',
      'code-style',
      'general-guidelines',
    ]);
    const general = b.rules.find((r) => r.name === 'general-guidelines')!;
    expect(general).toMatchObject({ activation: 'always' });
    expect(general.body).toContain('Do not commit generated build output');
    expect(general.extra).toBeUndefined();

    const code = b.rules.find((r) => r.name === 'code-style')!;
    expect(code.extra?.['roo-code']).toEqual({ mode: 'code' });
    const architect = b.rules.find((r) => r.name === 'architect-rules')!;
    expect(architect.extra?.['roo-code']).toEqual({ mode: 'architect' });
  });

  it('reads skills from .roo/skills and mode-specific skills with supporting files', async () => {
    const b = await readFixture('roo-code');
    expect(b.skills.map((s) => s.name)).toEqual(['code-review', 'design-review', 'pdf-processing']);
    const pdf = b.skills.find((s) => s.name === 'pdf-processing')!;
    expect(pdf.description).toContain('Extract text and tables');
    expect(pdf.files.map((f) => f.path)).toEqual(['references/FORMS.md', 'scripts/extract.py']);
    expect(Buffer.from(pdf.files[1]!.content).toString('utf8')).toContain('Extract text from a PDF');

    const design = b.skills.find((s) => s.name === 'design-review')!;
    expect(design.extra?.['roo-code']).toEqual({ mode: 'architect' });
  });

  it('reads commands (description, argument-hint, preserved mode) and nested paths', async () => {
    const b = await readFixture('roo-code');
    expect(b.commands.map((c) => c.name)).toEqual(['architecture', 'review', 'team-deploy-check']);
    const review = b.commands.find((c) => c.name === 'review')!;
    expect(review.description).toBe('Comprehensive code review focusing on security and performance');
    expect(review.argumentHint).toBe('<file or directory to review>');
    expect(review.body).toContain('$ARGUMENTS'); // Roo has no placeholder substitution; literal kept
    const arch = b.commands.find((c) => c.name === 'architecture')!;
    expect(arch.extra?.['roo-code']?.frontmatter).toEqual({ mode: 'architect' });
  });

  it('reads .roomodes customModes into agents with groups -> tools and edit restrictions', async () => {
    const b = await readFixture('roo-code');
    expect(b.agents.map((a) => a.name)).toEqual(['code-auditor', 'docs-writer', 'mcp-helper']);
    const docs = b.agents.find((a) => a.name === 'docs-writer')!;
    expect(docs.description).toContain('technical documentation');
    expect(docs.body).toBe('You are a technical writer specializing in clear documentation.');
    expect(docs.mode).toBe('primary');
    expect(docs.tools).toEqual(['read', 'edit', 'bash']);
    expect(docs.extra?.['roo-code']).toMatchObject({
      displayName: '📝 Documentation Writer',
      whenToUse: 'Use this mode for writing and editing documentation.',
      customInstructions: 'Focus on clarity and completeness in documentation.',
      editRestrictions: [{ fileRegex: '\\.(md|mdx)$', description: 'Markdown files only' }],
    });
    const helper = b.agents.find((a) => a.name === 'mcp-helper')!;
    expect(helper.tools).toEqual(['read']);
    expect(helper.extra?.['roo-code']?.otherGroups).toEqual(['mcp']);
  });

  it('reads MCP servers with Roo transports, seconds timeout and extras', async () => {
    const b = await readFixture('roo-code');
    expect(b.mcpServers.map((m) => m.name)).toEqual(['legacy-sse', 'local-tools', 'memory', 'remote-http']);
    const local = b.mcpServers.find((m) => m.name === 'local-tools')!;
    expect(local).toMatchObject({
      transport: 'stdio',
      command: 'node',
      args: ['scripts/mcp-server.js', '--port', '3000'],
      cwd: '.',
      enabled: true,
      timeoutMs: 45000,
      excludeTools: ['dangerous'],
    });
    expect(local.env).toEqual({ API_KEY: 'roo-super-secret-env-value', CACHE_DIR: '/tmp/cache' });
    expect(local.extra?.['roo-code']).toEqual({
      alwaysAllow: ['search', 'fetch'],
      watchPaths: ['src/**/*.ts'],
    });

    const http = b.mcpServers.find((m) => m.name === 'remote-http')!;
    expect(http).toMatchObject({
      transport: 'http',
      url: 'https://mcp.example.com/mcp',
      headers: { Authorization: 'Bearer roo-super-secret-header-token' },
      enabled: true,
      timeoutMs: 90000,
    });
    expect(http.extra?.['roo-code']).toEqual({ alwaysAllow: ['query'] });

    const sse = b.mcpServers.find((m) => m.name === 'legacy-sse')!;
    expect(sse).toMatchObject({ transport: 'sse', enabled: false });
    const memory = b.mcpServers.find((m) => m.name === 'memory')!;
    expect(memory.enabled).toBeUndefined();
    expect(memory.timeoutMs).toBeUndefined();
    expect(b.diagnostics).toEqual([]);
  });

  it('tolerates malformed .roomodes and MCP config and skips invalid entries', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.roo'), { recursive: true });
      await fs.writeFile(path.join(dir, '.roomodes'), 'customModes: [\n');
      await fs.writeFile(
        path.join(dir, '.roo', 'mcp.json'),
        JSON.stringify({
          mcpServers: {
            'no-type': { url: 'https://example.com/mcp' },
            badtype: { type: 'websocket', url: 'wss://example.com' },
            stdio: { command: 'node', args: ['server.js'], timeout: 12 },
          },
        }),
      );
      const b = await rooCodeAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.diagnostics.every((d) => d.level === 'warn')).toBe(true);
      expect(b.diagnostics.filter((d) => d.code === 'parse-error').length).toBeGreaterThanOrEqual(3);
      expect(b.agents).toEqual([]);
      expect(b.mcpServers.map((m) => m.name)).toEqual(['stdio']);
      expect(b.mcpServers[0]?.timeoutMs).toBe(12000);
    } finally {
      await removeDir(dir);
    }
  });

  it('preserves unknown frontmatter, tolerates bad frontmatter, and respects rule fallbacks', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.roo', 'commands'), { recursive: true });
      await fs.mkdir(path.join(dir, '.roo', 'skills', 'my-skill'), { recursive: true });
      await fs.writeFile(
        path.join(dir, '.roo', 'commands', 'broken.md'),
        '---\ndescription: [unclosed\n---\nBody\n',
      );
      await fs.writeFile(
        path.join(dir, '.roo', 'commands', 'extra.md'),
        '---\ndescription: Extra\nmodel: foo\n---\nBody\n',
      );
      await fs.writeFile(
        path.join(dir, '.roo', 'skills', 'my-skill', 'SKILL.md'),
        '---\nname: other-name\ndescription: My skill\nlicense: MIT\n---\nSkill body\n',
      );
      await fs.writeFile(path.join(dir, '.roorules'), 'Fallback root rules\n');
      await fs.mkdir(path.join(dir, '.roo', 'rules-code'), { recursive: true });
      await fs.writeFile(path.join(dir, '.roorules-debug'), 'Debug fallback\n');
      await fs.writeFile(path.join(dir, '.roo', 'rules-code', 'style.md'), 'Code style\n');

      const b = await rooCodeAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.diagnostics.some((d) => d.code === 'parse-error' && d.kind === 'commands')).toBe(true);
      expect(b.commands.find((c) => c.name === 'extra')?.extra?.['roo-code']?.frontmatter).toEqual({
        model: 'foo',
      });
      expect(b.rules.map((r) => r.name)).toEqual(['debug-rules', 'roorules', 'style']);
      expect(b.rules.find((r) => r.name === 'debug-rules')?.extra?.['roo-code']).toEqual({ mode: 'debug' });
      const skill = b.skills[0]!;
      expect(skill.extra?.['roo-code']).toMatchObject({
        frontmatter: { license: 'MIT' },
        frontmatterName: 'other-name',
      });
      expect(b.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'skills')).toBe(true);
    } finally {
      await removeDir(dir);
    }
  });

  it('reads user-scope rules, skills and commands from ~/.roo', async () => {
    const home = await makeTempDir();
    try {
      await fs.mkdir(path.join(home, '.roo', 'rules'), { recursive: true });
      await fs.mkdir(path.join(home, '.roo', 'commands'), { recursive: true });
      await fs.mkdir(path.join(home, '.roo', 'skills', 'global-skill'), { recursive: true });
      await fs.writeFile(path.join(home, '.roo', 'rules', 'global.md'), 'Global rule\n');
      await fs.writeFile(path.join(home, '.roo', 'commands', 'greet.md'), 'Greet the user\n');
      await fs.writeFile(
        path.join(home, '.roo', 'skills', 'global-skill', 'SKILL.md'),
        '---\nname: global-skill\ndescription: Global skill\n---\nDo global things\n',
      );
      const b = await rooCodeAdapter.read(home, { scope: 'user', kinds: ALL });
      expect(b.rules[0]).toMatchObject({ name: 'global', scope: 'user' });
      expect(b.commands[0]).toMatchObject({ name: 'greet', scope: 'user' });
      expect(b.skills[0]).toMatchObject({ name: 'global-skill', scope: 'user' });
    } finally {
      await removeDir(home);
    }
  });

  it('prefers .roo skills over .agents skills and warns about overrides', async () => {
    const dir = await makeTempDir();
    try {
      for (const root of ['.roo/skills/shared', '.agents/skills/shared']) {
        await fs.mkdir(path.join(dir, root), { recursive: true });
        await fs.writeFile(
          path.join(dir, root, 'SKILL.md'),
          `---\nname: shared\ndescription: From ${root.split('/')[0]}\n---\nBody from ${root.split('/')[0]}\n`,
        );
      }
      const b = await rooCodeAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.skills).toHaveLength(1);
      expect(b.skills[0]?.description).toBe('From .roo');
      expect(b.diagnostics.some((d) => d.code === 'lossy' && d.message.includes('overridden'))).toBe(true);
    } finally {
      await removeDir(dir);
    }
  });

  it('detects Roo Code project markers', async () => {
    expect(await rooCodeAdapter.detect(fixtureDir('roo-code'))).toBe(true);
    expect(await rooCodeAdapter.detect(fixtureDir('claude-code'))).toBe(false);
    const empty = await makeTempDir();
    try {
      expect(await rooCodeAdapter.detect(empty)).toBe(false);
    } finally {
      await removeDir(empty);
    }
  });
});

describe('roo-code adapter — plan', () => {
  it('warns that Roo Code is archived on every plan', async () => {
    const b = await readFixture('roo-code');
    const plan = rooCodeAdapter.plan(b, { kinds: ALL });
    expect(plan.diagnostics.some((d) => d.level === 'warn' && d.code === 'unverified' && d.message.includes('archived'))).toBe(true);
    expect(rooCodeAdapter.status).toBe('archived');
  });

  it('round-trips the fixture through plan/write/read and restores extras', async () => {
    const b = await readFixture('roo-code');
    const plan = rooCodeAdapter.plan(b, { kinds: ALL });
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    const out = await makeTempDir();
    try {
      await writePlan(out, plan.files);
      const paths = plan.files.map((f) => f.path);
      expect(paths).toContain('.roomodes');
      expect(paths).toContain('.roo/mcp.json');
      expect(paths).toContain('.roo/rules-architect/architect-rules.md');
      expect(paths).toContain('.roo/skills-architect/design-review/SKILL.md');
      expect(paths).toContain('AGENTS.md');

      const roomodes = parseYaml(await fs.readFile(path.join(out, '.roomodes'), 'utf8')) as {
        customModes: Record<string, unknown>[];
      };
      expect(roomodes.customModes.map((m) => m.slug)).toEqual(['code-auditor', 'docs-writer', 'mcp-helper']);
      const docs = roomodes.customModes.find((m) => m.slug === 'docs-writer')!;
      expect(docs.name).toBe('📝 Documentation Writer');
      expect(docs.roleDefinition).toContain('technical writer');
      expect(docs.whenToUse).toContain('writing and editing documentation');
      expect(docs.groups).toEqual([
        'read',
        'edit',
        'command',
        ['edit', { fileRegex: '\\.(md|mdx)$', description: 'Markdown files only' }],
      ]);

      const mcp = JSON.parse(await fs.readFile(path.join(out, '.roo/mcp.json'), 'utf8'));
      expect(mcp.mcpServers['local-tools']).toMatchObject({
        command: 'node',
        cwd: '.',
        alwaysAllow: ['search', 'fetch'],
        watchPaths: ['src/**/*.ts'],
        disabled: false,
        timeout: 45,
        disabledTools: ['dangerous'],
      });
      expect(mcp.mcpServers['local-tools'].env.API_KEY).toBe('roo-super-secret-env-value');
      expect(mcp.mcpServers['remote-http']).toMatchObject({ type: 'streamable-http', timeout: 90 });
      expect(mcp.mcpServers['local-tools'].type).toBeUndefined();
      expect(mcp.mcpServers['legacy-sse']).toMatchObject({ type: 'sse', disabled: true });
      expect(mcp.mcpServers.memory.timeout).toBeUndefined();

      const arch = parseFrontmatter(await fs.readFile(path.join(out, '.roo/commands/architecture.md'), 'utf8'));
      expect(arch.data.mode).toBe('architect');
      expect(arch.data.description).toContain('architecture');

      const skill = parseFrontmatter(await fs.readFile(path.join(out, '.roo/skills/pdf-processing/SKILL.md'), 'utf8'));
      expect(skill.data).toMatchObject({ name: 'pdf-processing' });
      expect(skill.data.description).toContain('PDF files');
    } finally {
      await removeDir(out);
    }
  });

  it('converts Claude artifacts with explicit diagnostics and no error-level losses', async () => {
    const claude = await readFixture('claude-code');
    const plan = rooCodeAdapter.plan(claude, { kinds: ALL });
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    expect(plan.diagnostics.some((d) => d.message.includes('archived'))).toBe(true);

    // Instructions are flattened into AGENTS.md with diagnostics.
    expect(plan.files.find((f) => f.path === 'AGENTS.md')?.content).toContain('Claude Code');
    expect(plan.diagnostics.some((d) => d.kind === 'instructions' && d.code === 'lossy')).toBe(true);

    // Glob/manual activation rules get prose scope + approximated diagnostics; description dropped.
    const apiRule = plan.files.find((f) => f.path === '.roo/rules/api.md')!.content as string;
    expect(apiRule).toContain('Applies to files matching `src/api/**/*.ts`');
    expect(apiRule).toContain('# API Development Rules');
    expect(plan.diagnostics.some((d) => d.kind === 'rules' && d.item === 'api' && d.code === 'approximated')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'rules' && d.item === 'nested-security' && d.message.includes('description'))).toBe(true);

    // Skills drop unsupported fields and fallback placeholders.
    const deploy = parseFrontmatter(
      plan.files.find((f) => f.path === '.roo/skills/deploy/SKILL.md')!.content as string,
    );
    expect(deploy.data).toMatchObject({ name: 'deploy' });
    expect(deploy.data['allowed-tools']).toBeUndefined();
    expect(deploy.data.license).toBeUndefined();
    expect(deploy.body).toContain("Deploy the user's arguments");
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.message.includes('allowedTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.code === 'lossy')).toBe(true);

    // Commands drop model/agent/allowedTools and replace placeholders.
    const review = parseFrontmatter(
      plan.files.find((f) => f.path === '.roo/commands/review.md')!.content as string,
    );
    expect(review.data.description).toBe('Review the current diff for bugs');
    expect(review.data['argument-hint']).toBe('[focus]');
    expect(review.body).toContain("the user's arguments");
    expect(review.body).not.toContain('{{ARGS}}');
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'model')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.message.includes('allowedTools'))).toBe(true);

    // Agents become .roomodes custom modes with groups + diagnostics.
    const roomodes = parseYaml(plan.files.find((f) => f.path === '.roomodes')!.content as string) as {
      customModes: Record<string, unknown>[];
    };
    const reviewer = roomodes.customModes.find((m) => m.slug === 'code-reviewer')!;
    expect(reviewer.roleDefinition).toContain('You are a code reviewer');
    expect(reviewer.groups).toEqual(['read', 'command']);
    expect(reviewer.description).toBe('Reviews code for quality and best practices');
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'code-reviewer' && d.code === 'model')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'code-reviewer' && d.message.includes('disallowedTools'))).toBe(true);
    // foreign agent frontmatter extras are reported dropped
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'code-reviewer' && d.message.includes('permissionMode'))).toBe(true);

    // MCP translated (http -> streamable-http, seconds timeouts) and secrets preserved.
    const mcp = JSON.parse(plan.files.find((f) => f.path === '.roo/mcp.json')!.content as string);
    expect(mcp.mcpServers['api-server']).toMatchObject({
      type: 'streamable-http',
      url: 'https://api.example.com/mcp',
      timeout: 45,
    });
    expect(mcp.mcpServers['api-server'].headers.Authorization).toBe('Bearer super-secret-header-token');
    expect(mcp.mcpServers['local-tools']).toMatchObject({ command: 'node', timeout: 30 });
    expect(mcp.mcpServers['local-tools'].env.API_KEY).toBe('super-secret-env-value');
    expect(mcp.mcpServers['sse-server']).toMatchObject({ type: 'sse' });
    expect(mcp.mcpServers.memory.type).toBeUndefined();
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'api-server' && d.message.includes('alwaysLoad'))).toBe(true);

    // Hooks and permissions are dropped with per-item diagnostics; no hook files fabricated.
    const hookDiags = plan.diagnostics.filter(
      (d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('no lifecycle hook system'),
    );
    expect(hookDiags.map((d) => d.item).sort()).toEqual([
      'postToolUse:edit|write',
      'preToolUse:bash',
      'sessionStart:startup',
      'userPromptSubmit',
    ]);
    for (const rule of [
      ...claude.permissions!.allow,
      ...claude.permissions!.ask,
      ...claude.permissions!.deny,
    ]) {
      expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.code === 'dropped' && d.item === rule)).toBe(true);
    }
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.message.includes('defaultMode'))).toBe(true);
    expect(plan.files.some((f) => f.path.includes('hook'))).toBe(false);
    // no diagnostic message may include secret values
    expect(JSON.stringify(plan.diagnostics)).not.toContain('super-secret');
  });

  it('handles empty or inherit-all bundles and user-scope agents/MCP with snippets', () => {
    const bundle = {
      source: 'claude-code' as const,
      instructions: [],
      rules: [],
      skills: [],
      commands: [],
      agents: [
        {
          name: 'helper',
          scope: 'user' as const,
          description: 'User helper',
          body: '',
          mode: 'subagent' as const,
        },
      ],
      mcpServers: [
        {
          name: 'user-tools',
          scope: 'user' as const,
          transport: 'stdio' as const,
          command: 'node',
        },
      ],
      hooks: [],
      diagnostics: [],
    };
    const plan = rooCodeAdapter.plan(bundle, { kinds: ALL });
    const paths = plan.files.map((f) => f.path);
    expect(paths).toContain('harness-bridge-out/roo-code/custom_modes.yaml');
    expect(paths).toContain('harness-bridge-out/roo-code/mcp_settings.json');
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'helper' && d.code === 'unverified')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'user-tools' && d.code === 'unverified')).toBe(true);
    const modes = parseYaml(plan.files.find((f) => f.path.endsWith('custom_modes.yaml'))!.content as string) as {
      customModes: Record<string, unknown>[];
    };
    expect(modes.customModes[0]?.roleDefinition).toBe('User helper');
    expect(modes.customModes[0]?.groups).toEqual(['read', 'edit', 'command', 'mcp']);
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'helper' && d.message.includes('disallowed') === false && d.code === 'lossy')).toBe(true);
  });

  it('emits a rule fallback with prose scope for model/manual rules in generic bundles', () => {
    const bundle = {
      source: 'opencode' as const,
      instructions: [],
      rules: [
        {
          name: 'manual-rule',
          scope: 'project' as const,
          activation: 'manual' as const,
          description: 'Manual',
          body: 'Do thing',
        },
      ],
      skills: [],
      commands: [],
      agents: [],
      mcpServers: [],
      hooks: [],
      diagnostics: [],
    };
    const plan = rooCodeAdapter.plan(bundle, { kinds: ['rules'] });
    const file = plan.files.find((f) => f.path === '.roo/rules/manual-rule.md')!;
    expect(file.content).toContain('Do thing');
    expect(plan.diagnostics.some((d) => d.kind === 'rules' && d.item === 'manual-rule' && d.code === 'approximated')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'rules' && d.item === 'manual-rule' && d.code === 'lossy' && d.field === 'description')).toBe(true);
  });
});
