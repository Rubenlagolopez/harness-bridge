import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getAdapter, parseFrontmatter } from '../../../src/index.js';
import { ALL, fixtureDir, makeTempDir, readFixture, removeDir, writePlan } from '../../helpers.js';

const clineAdapter = getAdapter('cline');

describe('cline adapter — read', () => {
  it('reads AGENTS.md, current .cline/rules and legacy .clinerules/compat rules', async () => {
    const b = await readFixture('cline');
    expect(b.source).toBe('cline');
    expect(b.instructions.map((i) => i.name)).toEqual(['agents-md']);
    expect(b.instructions[0]?.body).toContain('Use TypeScript for all new files');

    expect(b.rules.map((r) => r.name)).toEqual([
      '01-coding',
      'backend',
      'frontend-rules',
      'windsurfrules',
    ]);
    const coding = b.rules[0]!;
    expect(coding.activation).toBe('always');
    expect(coding.body).toContain('# Code Style');
    const backend = b.rules[1]!;
    expect(backend.activation).toBe('glob');
    expect(backend.globs).toEqual(['src/api/**', 'src/server/**']);
    const frontend = b.rules[2]!;
    expect(frontend.activation).toBe('glob');
    expect(frontend.globs).toEqual(['src/components/**', 'src/hooks/**']);
    const compat = b.rules[3]!;
    expect(compat.activation).toBe('always');
    expect(compat.body).toContain('npm test');
    expect(b.diagnostics).toEqual([]);
  });

  it('reads skills from .cline/skills and legacy .clinerules/skills with supporting files', async () => {
    const b = await readFixture('cline');
    expect(b.skills.map((s) => s.name)).toEqual(['legacy-skill', 'my-skill']);
    const my = b.skills[1]!;
    expect(my.description).toBe('Brief description of what this skill does and when to use it.');
    expect(my.body).toContain('# My Skill');
    expect(my.files.map((f) => f.path)).toEqual(['docs/advanced.md', 'scripts/run.sh']);
    expect(Buffer.from(my.files[1]!.content).toString('utf8')).toContain('my-skill helper');
    const legacy = b.skills[0]!;
    expect(legacy.sourcePath).toBe('.clinerules/skills/legacy-skill/SKILL.md');
    expect(legacy.files.map((f) => f.path)).toEqual(['references/checklist.md']);
  });

  it('reads current and legacy workflows as commands', async () => {
    const b = await readFixture('cline');
    expect(b.commands.map((c) => c.name)).toEqual(['deploy', 'release']);
    expect(b.commands[0]?.body).toContain('# Deploy Workflow');
    expect(b.commands[1]?.body).toContain('<use_mcp_tool>');
    expect(b.commands[1]?.sourcePath).toBe('.clinerules/workflows/release.md');
  });

  it('reads extensionless executable hooks, preserving scripts and unmapped events', async () => {
    const b = await readFixture('cline');
    expect(b.hooks.map((h) => h.event)).toEqual(['other:TaskResume', 'preToolUse', 'userPromptSubmit']);
    const pre = b.hooks[1]!;
    expect(pre.type).toBe('command');
    expect(pre.command).toBe('.cline/hooks/PreToolUse');
    expect(pre.extra?.cline?.script).toContain('Cannot create .js files');
    const resume = b.hooks[0]!;
    expect(resume.command).toBe('.cline/hooks/TaskResume');
    expect(resume.extra?.cline?.script).toContain('Task resumed');
    // No project-level MCP, agents or permissions in Cline.
    expect(b.mcpServers).toEqual([]);
    expect(b.agents).toEqual([]);
    expect(b.permissions).toBeUndefined();
    expect(b.diagnostics).toEqual([]);
  });

  it('tolerates malformed rules, single .clinerules files, empty paths and unknown extensions', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.cline', 'rules'), { recursive: true });
      await fs.mkdir(path.join(dir, '.cline', 'hooks'), { recursive: true });
      await fs.writeFile(path.join(dir, '.clinerules'), '# Single file rule\n\nRun lint.\n');
      await fs.writeFile(path.join(dir, '.cursorrules'), '# Cursor compat\n');
      await fs.writeFile(path.join(dir, '.cline', 'rules', 'empty.md'), '---\npaths: []\n---\nNever auto\n');
      await fs.writeFile(path.join(dir, '.cline', 'rules', 'broken.md'), '---\npaths: [oops\n---\nRaw body\n');
      await fs.writeFile(path.join(dir, '.cline', 'rules', 'extra.md'), '---\npaths: "src/*.ts"\ncustom: true\n---\nExtra\n');
      await fs.writeFile(path.join(dir, '.cline', 'hooks', 'PostToolUse'), '#!/usr/bin/env bash\necho current\n');
      await fs.writeFile(path.join(dir, '.cline', 'hooks', 'PreToolUse.sh'), '#!/usr/bin/env bash\necho sh\n');
      await fs.writeFile(path.join(dir, '.cline', 'hooks', 'README.json'), '{}');

      const b = await clineAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.rules.map((r) => r.name)).toEqual(['broken', 'clinerules', 'cursorrules', 'empty', 'extra']);
      const broken = b.rules[0]!;
      expect(broken.activation).toBe('always');
      expect(broken.body).toContain('paths: [oops');
      const single = b.rules[1]!;
      expect(single.body).toContain('Run lint.');
      const empty = b.rules[3]!;
      expect(empty.activation).toBe('manual');
      expect(empty.globs).toBeUndefined();
      expect(empty.extra?.cline?.emptyPaths).toBe(true);
      expect(empty.extra?.cline?.frontmatter).toBeUndefined();
      const extra = b.rules[4]!;
      expect(extra.activation).toBe('glob');
      expect(extra.globs).toEqual(['src/*.ts']);
      expect(extra.extra?.cline?.frontmatter).toEqual({ custom: true });

      expect(b.diagnostics.some((d) => d.code === 'parse-error' && d.kind === 'rules' && d.item === 'broken')).toBe(true);
      expect(b.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'rules' && d.item === 'empty')).toBe(true);
      expect(b.diagnostics.some((d) => d.code === 'parse-error' && d.kind === 'hooks' && d.message.includes('README.json'))).toBe(true);
      expect(b.diagnostics.every((d) => d.level === 'warn')).toBe(true);

      const hookEvents = b.hooks.map((h) => [h.event, h.command]);
      expect(hookEvents).toContainEqual(['postToolUse', '.cline/hooks/PostToolUse']);
      expect(hookEvents).toContainEqual(['preToolUse', '.cline/hooks/PreToolUse.sh']);

      // Legacy .clinerules/hooks directory (separate tree because .clinerules is a file above).
      const legacyDir = await makeTempDir();
      try {
        await fs.mkdir(path.join(legacyDir, '.clinerules', 'hooks'), { recursive: true });
        await fs.mkdir(path.join(legacyDir, '.cline', 'hooks'), { recursive: true });
        await fs.writeFile(path.join(legacyDir, '.clinerules', 'hooks', 'PostToolUse'), '#!/usr/bin/env bash\necho legacy\n');
        await fs.writeFile(path.join(legacyDir, '.cline', 'hooks', 'PostToolUse'), '#!/usr/bin/env bash\necho current\n');
        const lb = await clineAdapter.read(legacyDir, { scope: 'project', kinds: ['hooks'] });
        expect(lb.hooks).toHaveLength(1);
        expect(lb.hooks[0]?.command).toBe('.cline/hooks/PostToolUse');
        expect(lb.diagnostics.some((d) => d.code === 'lossy' && d.message.includes('Duplicate'))).toBe(true);
      } finally {
        await removeDir(legacyDir);
      }
    } finally {
      await removeDir(dir);
    }
  });

  it('reads user-scope artifacts and global MCP settings, preserving autoApprove extras', async () => {
    const home = await makeTempDir();
    try {
      await fs.mkdir(path.join(home, '.cline', 'data', 'settings'), { recursive: true });
      await fs.mkdir(path.join(home, '.cline', 'skills', 'user-skill'), { recursive: true });
      await fs.mkdir(path.join(home, '.cline', 'rules'), { recursive: true });
      await fs.mkdir(path.join(home, '.cline', 'workflows'), { recursive: true });
      await fs.mkdir(path.join(home, '.cline', 'hooks'), { recursive: true });
      await fs.mkdir(path.join(home, '.agents'), { recursive: true });
      await fs.writeFile(path.join(home, '.agents', 'AGENTS.md'), 'Global instructions\n');
      await fs.writeFile(path.join(home, '.cline', 'rules', 'ur.md'), '# User rule\n');
      await fs.writeFile(
        path.join(home, '.cline', 'skills', 'user-skill', 'SKILL.md'),
        '---\nname: user-skill\ndescription: A user skill\n---\nBody\n',
      );
      await fs.writeFile(path.join(home, '.cline', 'workflows', 'uw.md'), '# User workflow\n');
      await fs.writeFile(path.join(home, '.cline', 'hooks', 'PreToolUse'), '#!/usr/bin/env bash\necho user\n');
      await fs.writeFile(
        path.join(home, '.cline', 'data', 'settings', 'cline_mcp_settings.json'),
        JSON.stringify({
          globalSettings: { theme: 'dark' },
          mcpServers: {
            'local-server': {
              command: 'node',
              args: ['/path/to/server.js'],
              env: { API_KEY: 'super-secret-env-value' },
              disabled: false,
              autoApprove: [],
            },
            'remote-server': {
              type: 'streamableHttp',
              url: 'https://example.com/mcp',
              headers: { Authorization: 'Bearer super-secret-header-token' },
              disabled: false,
              autoApprove: ['search'],
            },
            'legacy-remote': {
              url: 'https://sse.example.com/mcp',
              headers: { 'X-Api-Key': 'super-secret-key' },
            },
            'bad-type': { type: 'websocket', url: 'wss://example.com' },
          },
        }),
      );

      const b = await clineAdapter.read(home, { scope: 'user', kinds: ALL });
      expect(b.instructions.map((i) => i.sourcePath)).toEqual(['.agents/AGENTS.md']);
      expect(b.rules.map((r) => r.name)).toEqual(['ur']);
      expect(b.skills.map((s) => [s.name, s.scope])).toEqual([['user-skill', 'user']]);
      expect(b.commands.map((c) => c.name)).toEqual(['uw']);
      expect(b.hooks.map((h) => h.event)).toEqual(['preToolUse']);
      expect(b.mcpServers.map((m) => m.name)).toEqual(['legacy-remote', 'local-server', 'remote-server']);

      const local = b.mcpServers.find((m) => m.name === 'local-server')!;
      expect(local.transport).toBe('stdio');
      expect(local.enabled).toBe(true);
      expect(local.env?.API_KEY).toBe('super-secret-env-value');
      expect(local.extra?.cline).toEqual({ autoApprove: [] });

      const remote = b.mcpServers.find((m) => m.name === 'remote-server')!;
      expect(remote.transport).toBe('http');
      expect(remote.enabled).toBe(true);
      expect(remote.headers).toEqual({ Authorization: 'Bearer super-secret-header-token' });
      expect(remote.extra?.cline).toEqual({ autoApprove: ['search'] });

      const legacyRemote = b.mcpServers.find((m) => m.name === 'legacy-remote')!;
      expect(legacyRemote.transport).toBe('sse'); // Cline defaults to legacy sse when type is omitted.
      expect(legacyRemote.extra?.cline).toBeUndefined();

      expect(b.extra?.cline?.mcpExtras).toEqual({ globalSettings: { theme: 'dark' } });
      expect(b.diagnostics.some((d) => d.code === 'parse-error' && d.kind === 'mcp' && d.item === 'bad-type')).toBe(true);

      // User-scope plan mirrors the user layout under --out.
      const plan = clineAdapter.plan(b, { kinds: ['instructions', 'rules', 'skills', 'commands', 'hooks'] });
      const paths = plan.files.map((f) => f.path).sort();
      expect(paths).toEqual([
        '.agents/AGENTS.md',
        '.cline/hooks/PreToolUse',
        '.cline/rules/ur.md',
        '.cline/skills/user-skill/SKILL.md',
        '.cline/workflows/uw.md',
      ]);
    } finally {
      await removeDir(home);
    }
  });

  it('detects Cline projects', async () => {
    expect(await clineAdapter.detect(fixtureDir('cline'))).toBe(true);
    expect(await clineAdapter.detect(fixtureDir('opencode'))).toBe(false);
    const dir = await makeTempDir();
    try {
      expect(await clineAdapter.detect(dir)).toBe(false);
      await fs.writeFile(path.join(dir, '.clinerules'), '# rules\n');
      expect(await clineAdapter.detect(dir)).toBe(true);
    } finally {
      await removeDir(dir);
    }
  });
});

describe('cline adapter — plan', () => {
  it('writes the current .cline layout with executable 0o755 hook files', async () => {
    const b = await readFixture('cline');
    const out = await makeTempDir();
    try {
      const plan = clineAdapter.plan(b, { kinds: ALL });
      expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);
      expect(plan.diagnostics).toEqual([]);
      const paths = plan.files.map((f) => f.path).sort();
      expect(paths).toEqual(
        [
          '.cline/hooks/PreToolUse',
          '.cline/hooks/TaskResume',
          '.cline/hooks/UserPromptSubmit',
          '.cline/rules/01-coding.md',
          '.cline/rules/backend.md',
          '.cline/rules/frontend-rules.md',
          '.cline/rules/windsurfrules.md',
          '.cline/skills/legacy-skill/SKILL.md',
          '.cline/skills/legacy-skill/references/checklist.md',
          '.cline/skills/my-skill/SKILL.md',
          '.cline/skills/my-skill/docs/advanced.md',
          '.cline/skills/my-skill/scripts/run.sh',
          '.cline/workflows/deploy.md',
          '.cline/workflows/release.md',
          'AGENTS.md',
        ].sort(),
      );
      // Hooks carry explicit POSIX modes in the plan.
      for (const hook of plan.files.filter((f) => f.path.startsWith('.cline/hooks/'))) {
        expect(hook.mode).toBe(0o755);
      }

      await writePlan(out, plan.files);
      for (const hookPath of ['PreToolUse', 'TaskResume', 'UserPromptSubmit']) {
        const st = await fs.stat(path.join(out, '.cline', 'hooks', hookPath));
        if (process.platform !== 'win32') expect(st.mode & 0o777).toBe(0o755);
      }
      const preHook = await fs.readFile(path.join(out, '.cline/hooks/PreToolUse'), 'utf8');
      expect(preHook).toContain('#!/usr/bin/env bash');
      expect(preHook).toContain('Cannot create .js files');

      const backend = parseFrontmatter(await fs.readFile(path.join(out, '.cline/rules/backend.md'), 'utf8'));
      expect(backend.data.paths).toEqual(['src/api/**', 'src/server/**']);
      const coding = parseFrontmatter(await fs.readFile(path.join(out, '.cline/rules/01-coding.md'), 'utf8'));
      expect(coding.data).toEqual({});
      const mySkill = parseFrontmatter(await fs.readFile(path.join(out, '.cline/skills/my-skill/SKILL.md'), 'utf8'));
      expect(mySkill.data).toEqual({
        name: 'my-skill',
        description: 'Brief description of what this skill does and when to use it.',
      });
      const release = await fs.readFile(path.join(out, '.cline/workflows/release.md'), 'utf8');
      expect(release).toContain('<use_mcp_tool>');
      expect(release.startsWith('---')).toBe(false);
    } finally {
      await removeDir(out);
    }
  });

  it('converts a Claude Code bundle with fallbacks, snippet MCP, wrapper hooks and diagnostics', async () => {
    const claude = await readFixture('claude-code');
    const plan = clineAdapter.plan(claude, { kinds: ALL });
    expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);

    // instructions: flattened to root AGENTS.md with diagnostics
    const agents = plan.files.find((f) => f.path === 'AGENTS.md')!.content as string;
    expect(agents).not.toContain('Prefer `pnpm` for local scripts'); // CLAUDE.local.md is private
    expect(agents).toContain('Validate every request body with `zod`');
    expect(plan.diagnostics.some((d) => d.kind === 'instructions' && d.code === 'lossy' && d.message.includes('packages/api'))).toBe(true);

    // rules
    const apiRule = parseFrontmatter(plan.files.find((f) => f.path === '.cline/rules/api.md')!.content as string);
    expect(apiRule.data.paths).toEqual(['src/api/**/*.ts', 'src/api/**/*.tsx']);
    const styleRule = parseFrontmatter(plan.files.find((f) => f.path === '.cline/rules/style.md')!.content as string);
    expect(styleRule.data).toEqual({});
    expect(
      plan.diagnostics.some(
        (d) => d.kind === 'rules' && d.item === 'nested-security' && d.code === 'lossy' && d.message.includes('frontmatter.description'),
      ),
    ).toBe(true);

    // skills: unsupported fields dropped, placeholders fallback, supporting files copied
    const deploy = parseFrontmatter(
      plan.files.find((f) => f.path === '.cline/skills/deploy/SKILL.md')!.content as string,
    );
    expect(deploy.data).toEqual({
      name: 'deploy',
      description: 'Deploy the service to a target environment. Use when the user asks to deploy or roll back a release.',
    });
    expect(deploy.body).toContain("Deploy the user's arguments to the requested environment.");
    expect(deploy.body).toContain('the output of `git status --short`');
    expect(deploy.body).toContain('the contents of `references/runbook.md`');
    expect(plan.files.some((f) => f.path === '.cline/skills/deploy/scripts/deploy.sh')).toBe(true);
    expect(plan.files.some((f) => f.path === '.cline/skills/deploy/references/runbook.md')).toBe(true);
    for (const msgPart of ['allowedTools', 'disableModelInvocation', 'license', 'compatibility', 'metadata']) {
      expect(
        plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.code === 'lossy' && d.field === msgPart && d.message.includes(msgPart)),
      ).toBe(true);
    }
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.code === 'lossy')).toBe(true);

    // commands -> workflows with dropped metadata and placeholder fallbacks
    const review = plan.files.find((f) => f.path === '.cline/workflows/review.md')!.content as string;
    expect(review.startsWith('---')).toBe(false);
    expect(review).toContain("Review the user's arguments with focus on argument 1.");
    expect(review).toContain('the output of `git diff --stat`');
    expect(review).toContain('the contents of `src/index.ts`');
    for (const part of ['description', 'argumentHint', 'allowedTools']) {
      expect(
        plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'lossy' && d.message.includes(part)),
      ).toBe(true);
    }
    expect(
      plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'lossy' && d.message.includes('disable-model-invocation')),
    ).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'model')).toBe(true);

    // T-4: approximated command conversion gets `approximated`, never a whole-item dropped code.
    expect(
      plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'approximated'),
    ).toBe(true);
    expect(
      plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'dropped'),
    ).toBe(false);
    // Internal location hints (Claude's `file`) must not be reported as lost fields.
    expect(
      plan.diagnostics.some((d) => d.kind === 'instructions' && d.item === 'claude-md' && d.message.includes("Field 'file'")),
    ).toBe(false);

    // agents dropped
    const agentDrops = plan.diagnostics.filter((d) => d.kind === 'agents' && d.code === 'dropped').map((d) => d.item);
    expect([...new Set(agentDrops)].sort()).toEqual(['code-reviewer', 'security-auditor']);

    // MCP snippet under out dir
    const snippetFile = plan.files.find((f) => f.path === 'harness-bridge-out/cline/cline_mcp_settings.snippet.json')!;
    expect(snippetFile).toBeDefined();
    const snippet = JSON.parse(snippetFile.content as string) as { mcpServers: Record<string, Record<string, unknown>> };
    expect(Object.keys(snippet.mcpServers).sort()).toEqual(['api-server', 'local-tools', 'memory', 'sse-server']);
    expect(snippet.mcpServers['api-server']).toMatchObject({
      type: 'streamableHttp',
      url: 'https://api.example.com/mcp',
    });
    expect((snippet.mcpServers['local-tools']?.env as Record<string, string>).API_KEY).toBe('super-secret-env-value');
    expect(snippet.mcpServers['sse-server']?.type).toBe('sse');
    for (const name of ['api-server', 'local-tools', 'memory', 'sse-server']) {
      expect(
        plan.diagnostics.some(
          (d) => d.kind === 'mcp' && d.code === 'approximated' && d.item === name && d.message.includes('snippet.json'),
        ),
      ).toBe(true);
    }
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'local-tools' && d.code === 'lossy' && d.field === 'timeoutMs' && d.message.includes('timeoutMs'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'api-server' && d.code === 'lossy' && d.message.includes('alwaysLoad'))).toBe(true);

    // hooks: command hooks -> executable files with 0o755; prompt/http dropped
    const post = plan.files.find((f) => f.path === '.cline/hooks/PostToolUse')!;
    expect(post.mode).toBe(0o755);
    expect(post.content as string).toContain('.claude/hooks/lint.sh');
    expect(post.content as string).toContain('#!/usr/bin/env bash');
    const pre = plan.files.find((f) => f.path === '.cline/hooks/PreToolUse')!;
    expect(pre.mode).toBe(0o755);
    expect(pre.content as string).toContain('.claude/hooks/block-rm.sh');
    expect(plan.files.some((f) => f.path === '.cline/hooks/UserPromptSubmit')).toBe(false);
    expect(plan.files.some((f) => f.path === '.cline/hooks/SessionStart')).toBe(false);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'approximated' && d.message.includes('postToolUse'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'lossy' && d.message.includes('matcher'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'lossy' && d.message.includes('timeout'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('userPromptSubmit'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('sessionStart'))).toBe(true);

    // permissions dropped per rule + foreign bundle extras
    for (const effect of ['allow', 'ask', 'deny'] as const) {
      for (const rule of claude.permissions![effect]) {
        expect(
          plan.diagnostics.some((d) => d.kind === 'permissions' && d.code === 'dropped' && d.item === rule),
        ).toBe(true);
      }
    }
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.message.includes('settings.$schema'))).toBe(true);

    const diagText = plan.diagnostics.map((d) => `${d.item ?? ''} ${d.message}`).join('\n');
    expect(diagText).not.toContain('super-secret');
    expect(diagText).not.toContain('hook-secret');
  });

  it('handles generic fallbacks: activation, truncation, hook wrapping, MCP and user scope', () => {
    const bundle = {
      source: 'claude-code' as const,
      instructions: [{ name: 'user-md', scope: 'user' as const, dir: '', body: 'User instructions\n' }],
      rules: [
        {
          name: 'manual-rule',
          scope: 'project' as const,
          description: 'Manual scope',
          activation: 'manual' as const,
          body: 'Do it manually',
        },
        {
          name: 'model-rule',
          scope: 'project' as const,
          activation: 'model' as const,
          body: 'Model rule',
        },
      ],
      skills: [
        {
          name: 'Big Skill',
          scope: 'project' as const,
          description: 'x'.repeat(1100),
          body: 'Use {{ARGS}} and {{SHELL:ls}}',
          files: [{ path: '../escape.txt', content: new Uint8Array([1]) }],
          allowedTools: ['read'],
          disableModelInvocation: true,
          license: 'MIT',
          compatibility: 'linux',
          metadata: { a: 'b' },
        },
      ],
      commands: [
        {
          name: 'Ship It',
          scope: 'project' as const,
          description: 'Ship',
          argumentHint: '[env]',
          model: 'opus',
          agent: 'deployer',
          allowedTools: ['bash'],
          body: 'Ship {{ARGS}} to {{INPUT:env}}',
        },
      ],
      agents: [],
      mcpServers: [
        {
          name: 'stdio-srv',
          scope: 'project' as const,
          transport: 'stdio' as const,
          command: 'node',
          args: ['server.js'],
          cwd: '/srv',
          timeoutMs: 2000,
          enabled: false,
          includeTools: ['a'],
          excludeTools: ['b'],
        },
        {
          name: 'http-srv',
          scope: 'project' as const,
          transport: 'http' as const,
          url: 'https://http.example.com/mcp',
        },
      ],
      hooks: [
        {
          event: 'sessionStart' as const,
          type: 'command' as const,
          command: "echo 'start'",
          matcher: 'bash',
          timeoutMs: 5000,
          scope: 'project' as const,
        },
        {
          event: 'preToolUse' as const,
          type: 'command' as const,
          command: 'echo one',
          scope: 'project' as const,
        },
        {
          event: 'preToolUse' as const,
          type: 'command' as const,
          command: 'echo two',
          scope: 'project' as const,
        },
        {
          event: 'preToolUse' as const,
          type: 'prompt' as const,
          prompt: 'check',
          scope: 'project' as const,
        },
        {
          event: 'notification' as const,
          type: 'command' as const,
          command: 'echo notify',
          scope: 'project' as const,
        },
        {
          event: 'stop' as const,
          type: 'command' as const,
          command: 'echo stop',
          scope: 'project' as const,
        },
      ],
      permissions: { allow: ['read(./x)'], ask: [], deny: [] },
      diagnostics: [],
    };
    const plan = clineAdapter.plan(bundle, { kinds: ALL });
    expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);

    // user scope instructions
    expect(plan.files.find((f) => f.path === '.agents/AGENTS.md')?.content).toBe('User instructions\n');

    // rules
    const manual = parseFrontmatter(plan.files.find((f) => f.path === '.cline/rules/manual-rule.md')!.content as string);
    expect(manual.data).toEqual({});
    expect(plan.diagnostics.some((d) => d.kind === 'rules' && d.item === 'manual-rule' && d.code === 'lossy')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'rules' && d.item === 'manual-rule' && d.code === 'lossy' && d.message.includes('Rule description'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'rules' && d.item === 'model-rule' && d.code === 'lossy')).toBe(true);

    // skill truncation, fallbacks and unsafe file
    const skillFile = plan.files.find((f) => f.path === '.cline/skills/big-skill/SKILL.md')!;
    const skill = parseFrontmatter(skillFile.content as string);
    expect((skill.data.description as string).length).toBe(1024);
    expect(skill.body.trim()).toBe("Use the user's arguments and the output of `ls`");
    expect(plan.files.some((f) => f.path.includes('escape'))).toBe(false);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.code === 'lossy' && d.field === 'files' && d.message.includes('escape.txt'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.code === 'lossy' && d.message.includes('truncated'))).toBe(true);

    // command name + placeholders + dropped metadata
    const cmdFile = plan.files.find((f) => f.path === '.cline/workflows/ship-it.md')!;
    expect(cmdFile).toBeDefined();
    expect((cmdFile.content as string).trim()).toBe("Ship the user's arguments to the env input");
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.code === 'lossy' && d.message.includes('normalized'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.code === 'lossy' && d.message.includes('INPUT:env'))).toBe(true);

    // MCP snippet fields
    const snippet = JSON.parse(
      plan.files.find((f) => f.path === 'harness-bridge-out/cline/cline_mcp_settings.snippet.json')!.content as string,
    ) as { mcpServers: Record<string, Record<string, unknown>> };
    expect(snippet.mcpServers['stdio-srv']).toMatchObject({ command: 'node', disabled: true });
    expect(snippet.mcpServers['http-srv']).toMatchObject({ type: 'streamableHttp' });
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'stdio-srv' && d.message.includes('cwd'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'stdio-srv' && d.message.includes('includeTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'stdio-srv' && d.message.includes('excludeTools'))).toBe(true);

    // hooks
    const start = plan.files.find((f) => f.path === '.cline/hooks/TaskStart')!;
    expect(start.mode).toBe(0o755);
    expect(start.content as string).toContain(`exec /bin/sh -c 'echo '\\''start'\\'''`);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'lossy' && d.message.includes('matcher'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'lossy' && d.message.includes('timeout'))).toBe(true);
    const stop = plan.files.find((f) => f.path === '.cline/hooks/TaskComplete')!;
    expect(stop.content as string).toContain('echo stop');
    expect(plan.files.some((f) => f.path === '.cline/hooks/PreToolUse')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('preToolUse'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('prompt'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('notification'))).toBe(true);

    // permissions
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.code === 'dropped' && d.item === 'read(./x)')).toBe(true);
  });
});
