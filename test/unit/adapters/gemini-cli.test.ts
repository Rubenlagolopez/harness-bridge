import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseToml } from 'smol-toml';
import {
  fromCanonicalEvent,
  fromCanonicalMatcher,
  fromCanonicalTool,
  getEventMap,
  parseFrontmatter,
  toCanonicalEvent,
  toCanonicalMatcher,
  toCanonicalTool,
} from '../../../src/index.js';
import { geminiCliAdapter, geminiCliPlaceholders } from '../../../src/adapters/gemini-cli.js';
import { ALL, fixtureDir, makeTempDir, readFixture, removeDir, writePlan } from '../../helpers.js';

describe('gemini-cli adapter — maps and placeholders', () => {
  it('maps Gemini tools and events both ways', () => {
    expect(toCanonicalTool('gemini-cli', 'run_shell_command')).toMatchObject({ name: 'bash', known: true });
    expect(toCanonicalTool('gemini-cli', 'read_file')).toMatchObject({ name: 'read', known: true });
    expect(toCanonicalTool('gemini-cli', 'replace')).toMatchObject({ name: 'edit', known: true });
    expect(toCanonicalTool('gemini-cli', 'write_file')).toMatchObject({ name: 'write', known: true });
    expect(toCanonicalTool('gemini-cli', 'grep_search')).toMatchObject({ name: 'grep', known: true });
    expect(toCanonicalTool('gemini-cli', 'google_web_search')).toMatchObject({ name: 'websearch', known: true });
    expect(toCanonicalTool('gemini-cli', 'write_todos')).toMatchObject({ name: 'todo', known: true });
    expect(toCanonicalTool('gemini-cli', 'mcp_docs_search')).toMatchObject({
      name: 'mcp:docs:search',
      known: true,
    });
    expect(toCanonicalTool('gemini-cli', 'mcp_docs_*')).toMatchObject({ name: 'mcp:docs:*', known: true });
    expect(fromCanonicalTool('gemini-cli', 'bash')).toMatchObject({ name: 'run_shell_command', known: true });
    expect(fromCanonicalTool('gemini-cli', 'websearch')).toMatchObject({ name: 'google_web_search', known: true });
    expect(fromCanonicalTool('gemini-cli', 'mcp:docs:search')).toMatchObject({
      name: 'mcp_docs_search',
      known: true,
    });
    expect(toCanonicalMatcher('gemini-cli', 'write_file|replace')).toBe('write|edit');
    expect(fromCanonicalMatcher('gemini-cli', 'write|edit')).toBe('write_file|replace');
    expect(toCanonicalMatcher('gemini-cli', 'run_shell_command')).toBe('bash');

    expect(getEventMap('gemini-cli')).toBeDefined();
    expect(toCanonicalEvent('gemini-cli', 'BeforeTool')).toBe('preToolUse');
    expect(toCanonicalEvent('gemini-cli', 'AfterAgent')).toBe('stop');
    expect(toCanonicalEvent('gemini-cli', 'PreCompress')).toBe('preCompact');
    expect(toCanonicalEvent('gemini-cli', 'BeforeModel')).toBe('other:BeforeModel');
    expect(fromCanonicalEvent('gemini-cli', 'preToolUse')).toBe('BeforeTool');
    expect(fromCanonicalEvent('gemini-cli', 'other:BeforeModel')).toBe('BeforeModel');
    expect(fromCanonicalEvent('gemini-cli', 'fileSave')).toBeUndefined();
  });

  it('normalizes {{args}}, !{...} and @{...} to canonical placeholders and back', () => {
    expect(
      geminiCliPlaceholders.toCanonical('Review {{args}} using !{git diff} and @{docs/guide.md}'),
    ).toBe('Review {{ARGS}} using {{SHELL:git diff}} and {{FILE:docs/guide.md}}');
    const back = geminiCliPlaceholders.fromCanonical(
      'Deploy {{ARGS}} with {{SHELL:git status}} from {{FILE:plan.md}}',
    );
    expect(back.text).toBe('Deploy {{args}} with !{git status} from @{plan.md}');
    expect(back.diagnostics).toEqual([]);
    const lossy = geminiCliPlaceholders.fromCanonical('Positional {{ARG:2}} and named {{INPUT:env}}');
    expect(lossy.text).toBe('Positional argument 2 and named the env input');
    expect(lossy.diagnostics.map((d) => d.code)).toEqual(['lossy', 'lossy']);
    // Nested {{args}} inside a shell block cannot nest canonical tokens; kept literal.
    expect(geminiCliPlaceholders.toCanonical('Pattern {{args}} and !{grep -r {{args}} .}')).toBe(
      'Pattern {{ARGS}} and !{grep -r {{args}} .}',
    );
  });
});

describe('gemini-cli adapter — read', () => {
  it('reads GEMINI.md root/nested instructions with file hints', async () => {
    const b = await readFixture('gemini-cli');
    expect(b.instructions.map((i) => i.name)).toEqual(['gemini-md', 'packages-api-gemini-md']);
    expect(b.instructions.map((i) => i.dir)).toEqual(['', 'packages/api']);
    expect(b.instructions[0]?.body).toContain('Prefix interface names with `I`');
    expect(b.instructions[1]?.body).toContain('Validate every request body');
    expect(b.instructions[1]?.extra?.['gemini-cli']).toEqual({ file: 'packages/api/GEMINI.md' });
  });

  it('reads skills (name/description + supporting files) and commands with placeholders', async () => {
    const b = await readFixture('gemini-cli');
    expect(b.skills.map((s) => s.name)).toEqual(['code-reviewer', 'deploy']);
    expect(b.skills[0]?.description).toContain('Expertise in reviewing code changes');
    expect(b.skills[0]?.files.map((f) => f.path)).toEqual(['scripts/review.js']);
    expect(b.skills[1]?.files.map((f) => f.path)).toEqual(['references/runbook.md']);

    expect(b.commands.map((c) => c.name)).toEqual(['git-commit', 'grep-code', 'review']);
    const commit = b.commands[0]!;
    expect(commit.description).toBe('Generates a Git commit message based on staged changes.');
    expect(commit.body).toContain('{{SHELL:git diff --staged}}');
    expect(commit.extra?.['gemini-cli']).toEqual({ file: 'git/commit' });
    const grep = b.commands[1]!;
    expect(grep.body).toContain('pattern `{{ARGS}}`');
    expect(grep.body).toContain('!{grep -r {{args}} .}');
    const review = b.commands[2]!;
    expect(review.body).toContain('review {{ARGS}}');
    expect(review.body).toContain('{{FILE:docs/best-practices.md}}');
    expect(review.extra).toBeUndefined();
  });

  it('reads subagents with kind, tools, inline mcpServers, model and numeric fields', async () => {
    const b = await readFixture('gemini-cli');
    expect(b.agents.map((a) => a.name)).toEqual(['researcher', 'security-auditor']);
    const auditor = b.agents[1]!;
    expect(auditor.description).toBe('Specialized in finding security vulnerabilities in code.');
    expect(auditor.model).toBe('gemini-3-flash-preview');
    expect(auditor.tools).toEqual(['read', 'grep']);
    expect(auditor.body).toContain('You are a ruthless Security Auditor.');
    expect(auditor.extra?.['gemini-cli']).toEqual({
      kind: 'local',
      temperature: 0.2,
      max_turns: 10,
    });
    const researcher = b.agents[0]!;
    expect(researcher.tools).toEqual(['read', 'mcp:docs:*']);
    expect(researcher.model).toBe('inherit');
    expect(researcher.extra?.['gemini-cli']).toEqual({
      kind: 'local',
      mcpServers: { docs: { command: 'node', args: ['scripts/docs-mcp.js'] } },
      timeout_mins: 5,
    });
  });

  it('reads MCP servers with httpUrl/url/command transports, hooks arrays and settings extras', async () => {
    const b = await readFixture('gemini-cli');
    expect(b.mcpServers.map((s) => s.name)).toEqual(['docs-http', 'events-sse', 'local-tools']);
    const http = b.mcpServers[0]!;
    expect(http.transport).toBe('http');
    expect(http.url).toBe('http://localhost:3000/mcp');
    expect(http.headers).toEqual({ Authorization: 'Bearer super-secret-header-token' });
    expect(http.timeoutMs).toBe(5000);
    const sse = b.mcpServers[1]!;
    expect(sse.transport).toBe('sse');
    expect(sse.url).toBe('https://sse.example.com/mcp');
    expect(sse.headers).toEqual({ 'X-Api-Key': 'sse-secret-key' });
    const local = b.mcpServers[2]!;
    expect(local).toMatchObject({
      transport: 'stdio',
      command: 'node',
      args: ['scripts/mcp-server.js', '--verbose'],
      env: { API_KEY: 'super-secret-env-value' },
      cwd: '.',
      timeoutMs: 30000,
      includeTools: ['search'],
      excludeTools: ['delete'],
    });
    expect(local.extra?.['gemini-cli']).toEqual({ trust: false, description: 'Local tools server' });

    expect(b.hooks.map((h) => h.event)).toEqual(['sessionStart', 'preToolUse', 'postToolUse', 'stop']);
    expect(b.hooks[0]).toMatchObject({
      event: 'sessionStart',
      type: 'command',
      matcher: 'startup|resume',
      command: 'python3 .gemini/hooks/session_start.py',
      timeoutMs: 5000,
    });
    expect(b.hooks[0]?.extra?.['gemini-cli']).toEqual({
      sequential: true,
      name: 'session-notes',
      description: 'Load session notes',
    });
    expect(b.hooks[1]).toMatchObject({ matcher: 'write|edit', command: '.gemini/hooks/security.sh' });
    expect(b.hooks[2]?.matcher).toBeUndefined();
    expect(b.hooks[3]).toMatchObject({ matcher: 'stop', timeoutMs: 10000 });

    expect(b.extra?.['gemini-cli']?.settings).toEqual({
      model: { name: 'gemini-3-pro-preview' },
      general: { defaultApprovalMode: 'default' },
      context: { fileName: ['GEMINI.md'] },
      mcp: { allowed: ['local-tools', 'docs-http'] },
    });
  });

  it('reads policy TOML and settings tools lists into canonical permissions', async () => {
    const b = await readFixture('gemini-cli');
    expect(b.permissions).toEqual({
      allow: ['mcp:docs:*', 'bash(git status)'],
      ask: ['bash(git)', 'bash(npm publish)'],
      deny: ['bash(rm -rf)', 'bash(rm -rf)'],
    });
    expect(b.diagnostics.some((d) => d.kind === 'permissions' && d.code === 'lossy' && d.field === 'priority' && d.item === 'bash(git)')).toBe(true);
    expect(b.diagnostics.some((d) => d.kind === 'permissions' && d.code === 'lossy' && d.field === 'denyMessage' && d.item === 'bash(rm -rf)')).toBe(true);
  });

  it('tolerates malformed settings, TOML, markdown and policy files with parse-error warnings', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.gemini', 'skills', 'broken'), { recursive: true });
      await fs.mkdir(path.join(dir, '.gemini', 'commands'), { recursive: true });
      await fs.mkdir(path.join(dir, '.gemini', 'agents'), { recursive: true });
      await fs.mkdir(path.join(dir, '.gemini', 'policies'), { recursive: true });
      await fs.writeFile(path.join(dir, '.gemini', 'settings.json'), '{ "mcpServers": { ');
      await fs.writeFile(path.join(dir, '.gemini', 'commands', 'bad.toml'), 'description = "no prompt"\n');
      await fs.writeFile(
        path.join(dir, '.gemini', 'skills', 'broken', 'SKILL.md'),
        '---\nname: broken\ndescription: [oops\n---\nBody\n',
      );
      await fs.writeFile(
        path.join(dir, '.gemini', 'agents', 'bad.md'),
        '---\nname: bad-agent\n---\nMissing description.\n',
      );
      await fs.writeFile(path.join(dir, '.gemini', 'agents', 'badkind.md'), '---\nname: badkind\ndescription: x\nkind: interactive\ntools: nope\n---\nBody\n');
      await fs.writeFile(path.join(dir, '.gemini', 'policies', 'bad.toml'), '[[rule]\n');
      await fs.writeFile(path.join(dir, '.gemini', 'policies', 'badrule.toml'), '[[rule]]\ntoolName = "read_file"\ndecision = "maybe"\n');
      await fs.writeFile(path.join(dir, 'GEMINI.md'), 'Instructions still read\n');
      const b = await geminiCliAdapter.read(dir, { scope: 'project', kinds: ALL });
      const codes = b.diagnostics.map((d) => d.code);
      expect(codes).toContain('parse-error');
      expect(b.diagnostics.every((d) => d.level === 'warn' || d.level === 'info')).toBe(true);
      expect(b.instructions[0]?.body).toBe('Instructions still read\n');
      expect(b.skills).toEqual([]);
      expect(b.commands).toEqual([]);
      expect(b.agents.map((a) => a.name)).toEqual(['badkind']);
      expect(b.mcpServers).toEqual([]);
      expect(b.permissions).toBeUndefined();
    } finally {
      await removeDir(dir);
    }
  });

  it('drops non-array hook events, non-command handlers and malformed MCP entries', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.gemini'), { recursive: true });
      await fs.writeFile(
        path.join(dir, '.gemini', 'settings.json'),
        JSON.stringify({
          mcpServers: {
            bad: { description: 'no transport' },
            ok: { command: 'node', args: ['server.js'] },
          },
          hooks: {
            BeforeTool: {
              matcher: 'read_file',
              hooks: [{ type: 'command', command: 'echo no' }],
            },
            SessionStart: [
              {
                hooks: [
                  { type: 'http', url: 'https://example.com/hook' },
                  { type: 'command', command: 'echo start', name: 'start' },
                ],
              },
            ],
          },
        }),
      );
      const b = await geminiCliAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.mcpServers.map((s) => s.name)).toEqual(['ok']);
      expect(b.hooks).toHaveLength(1);
      expect(b.hooks[0]).toMatchObject({ event: 'sessionStart', command: 'echo start' });
      expect(b.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'parse-error' && d.item === 'BeforeTool')).toBe(true);
      expect(b.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'dropped' && d.item === 'SessionStart')).toBe(true);
      expect(b.diagnostics.some((d) => d.kind === 'mcp' && d.code === 'parse-error' && d.item === 'bad')).toBe(true);
    } finally {
      await removeDir(dir);
    }
  });

  it('reads user-scope layout and plans user instructions under .gemini/', async () => {
    const home = await makeTempDir();
    try {
      await fs.mkdir(path.join(home, '.gemini', 'commands'), { recursive: true });
      await fs.mkdir(path.join(home, '.gemini', 'agents'), { recursive: true });
      await fs.mkdir(path.join(home, '.gemini', 'policies'), { recursive: true });
      await fs.writeFile(path.join(home, '.gemini', 'GEMINI.md'), 'Global Gemini instructions\n');
      await fs.writeFile(path.join(home, '.gemini', 'commands', 'ship.toml'), 'prompt = "Ship {{args}}"\n');
      await fs.writeFile(
        path.join(home, '.gemini', 'agents', 'global-agent.md'),
        '---\nname: global-agent\ndescription: Global agent\n---\nDo global things.\n',
      );
      await fs.writeFile(
        path.join(home, '.gemini', 'policies', 'global.toml'),
        '[[rule]]\ntoolName = "read_file"\ndecision = "allow"\n',
      );
      const b = await geminiCliAdapter.read(home, { scope: 'user', kinds: ALL });
      expect(b.instructions[0]).toMatchObject({ scope: 'user', sourcePath: '.gemini/GEMINI.md' });
      expect(b.commands[0]).toMatchObject({ scope: 'user', name: 'ship', body: 'Ship {{ARGS}}' });
      expect(b.agents[0]).toMatchObject({ scope: 'user', name: 'global-agent' });
      expect(b.permissions).toEqual({ allow: ['read'], ask: [], deny: [] });
      const plan = geminiCliAdapter.plan(b, { kinds: ALL });
      expect(plan.files.map((f) => f.path)).toContain('.gemini/GEMINI.md');
      expect(plan.files.map((f) => f.path)).toContain('.gemini/commands/ship.toml');
      expect(plan.files.map((f) => f.path)).toContain('.gemini/agents/global-agent.md');
      expect(plan.files.map((f) => f.path)).toContain('.gemini/policies/harness-bridge.toml');
      // user-scope policies are active: no workspace-policy warning
      expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.message.includes('workspace policy'))).toBe(false);
    } finally {
      await removeDir(home);
    }
  });

  it('detects Gemini CLI projects', async () => {
    expect(await geminiCliAdapter.detect(fixtureDir('gemini-cli'))).toBe(true);
    expect(await geminiCliAdapter.detect(fixtureDir('claude-code'))).toBe(false);
    expect(await geminiCliAdapter.detect(fixtureDir('codex'))).toBe(false);
  });
});

describe('gemini-cli adapter — plan', () => {
  it('writes GEMINI.md, skills, command TOML, agents, settings.json and policies from the fixture', async () => {
    const b = await readFixture('gemini-cli');
    const plan = geminiCliAdapter.plan(b, { kinds: ALL });
    expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);
    const paths = plan.files.map((f) => f.path).sort();
    expect(paths).toEqual([
      '.gemini/agents/researcher.md',
      '.gemini/agents/security-auditor.md',
      '.gemini/commands/git/commit.toml',
      '.gemini/commands/grep-code.toml',
      '.gemini/commands/review.toml',
      '.gemini/policies/harness-bridge.toml',
      '.gemini/settings.json',
      '.gemini/skills/code-reviewer/SKILL.md',
      '.gemini/skills/code-reviewer/scripts/review.js',
      '.gemini/skills/deploy/SKILL.md',
      '.gemini/skills/deploy/references/runbook.md',
      'GEMINI.md',
      'packages/api/GEMINI.md',
    ]);

    const out = await makeTempDir();
    try {
      await writePlan(out, plan.files);
      const settings = JSON.parse(await fs.readFile(path.join(out, '.gemini/settings.json'), 'utf8'));
      expect(settings.model).toEqual({ name: 'gemini-3-pro-preview' });
      expect(settings.general).toEqual({ defaultApprovalMode: 'default' });
      expect(settings.mcp).toEqual({ allowed: ['local-tools', 'docs-http'] });
      expect(settings.tools).toBeUndefined();
      expect(settings.mcpServers['local-tools'].command).toBe('node');
      expect(settings.mcpServers['local-tools'].env.API_KEY).toBe('super-secret-env-value');
      expect(settings.mcpServers['local-tools'].trust).toBe(false);
      expect(settings.mcpServers['local-tools'].includeTools).toEqual(['search']);
      expect(settings.mcpServers['local-tools'].excludeTools).toEqual(['delete']);
      expect(settings.mcpServers['local-tools'].timeout).toBe(30000);
      expect(settings.mcpServers['docs-http'].httpUrl).toBe('http://localhost:3000/mcp');
      expect(settings.mcpServers['docs-http'].url).toBeUndefined();
      expect(settings.mcpServers['docs-http'].headers.Authorization).toBe('Bearer super-secret-header-token');
      expect(settings.mcpServers['events-sse'].url).toBe('https://sse.example.com/mcp');
      expect(Array.isArray(settings.hooks.SessionStart)).toBe(true);
      expect(settings.hooks.SessionStart[0]).toMatchObject({
        matcher: 'startup|resume',
        sequential: true,
        hooks: [
          {
            name: 'session-notes',
            type: 'command',
            command: 'python3 .gemini/hooks/session_start.py',
            timeout: 5000,
            description: 'Load session notes',
          },
        ],
      });
      expect(settings.hooks.BeforeTool[0].matcher).toBe('write_file|replace');
      expect(settings.hooks.AfterTool[0].matcher).toBeUndefined();

      const commit = parseToml(await fs.readFile(path.join(out, '.gemini/commands/git/commit.toml'), 'utf8')) as any;
      expect(commit.description).toBe('Generates a Git commit message based on staged changes.');
      expect(commit.prompt).toContain('!{git diff --staged}');

      const auditor = parseFrontmatter(await fs.readFile(path.join(out, '.gemini/agents/security-auditor.md'), 'utf8'));
      expect(auditor.data).toMatchObject({
        name: 'security-auditor',
        kind: 'local',
        tools: ['read_file', 'grep_search'],
        model: 'gemini-3-flash-preview',
        temperature: 0.2,
        max_turns: 10,
      });
      const researcher = parseFrontmatter(await fs.readFile(path.join(out, '.gemini/agents/researcher.md'), 'utf8'));
      expect(researcher.data.mcpServers).toEqual({ docs: { command: 'node', args: ['scripts/docs-mcp.js'] } });

      const policies = parseToml(await fs.readFile(path.join(out, '.gemini/policies/harness-bridge.toml'), 'utf8')) as any;
      expect(policies.rule).toHaveLength(6);
      expect(policies.rule).toContainEqual({
        toolName: 'run_shell_command',
        commandPrefix: 'git',
        decision: 'ask_user',
        priority: 200,
      });
      expect(policies.rule).toContainEqual({ toolName: 'mcp_docs_*', decision: 'allow', priority: 100 });
      expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.message.includes('workspace policy'))).toBe(true);
    } finally {
      await removeDir(out);
    }
  });

  it('converts Claude Code rules/commands/agents/MCP/hooks/permissions with diagnostics', async () => {
    const claude = await readFixture('claude-code');
    const plan = geminiCliAdapter.plan(claude, { kinds: ALL });
    expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);
    const byPath = new Map(plan.files.map((f) => [f.path, f.content as string]));

    // Rules fallback to GEMINI.md / nested GEMINI.md
    expect(byPath.get('GEMINI.md')).toContain('Applies to files matching `tests/**`, `e2e/**`.');
    expect(byPath.has('src/api/GEMINI.md')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'approximated' && d.kind === 'rules' && d.item === 'api')).toBe(true);

    // Commands -> TOML with {{args}}, !{...}, @{...}
    const reviewCmd = parseToml(byPath.get('.gemini/commands/review.toml')!) as any;
    expect(reviewCmd.description).toBe('Review the current diff for bugs');
    expect(reviewCmd.prompt).toContain('Review {{args}} with focus on argument 1.');
    expect(reviewCmd.prompt).toContain('!{git diff --stat}');
    expect(reviewCmd.prompt).toContain('@{src/index.ts}');
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'lossy' && d.message.includes('ARG:1'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'model')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.message.includes('allowedTools'))).toBe(true);

    // Agents -> markdown frontmatter with translated tools, dropped disallowedTools
    const agent = parseFrontmatter(byPath.get('.gemini/agents/code-reviewer.md')!);
    expect(agent.data).toMatchObject({
      name: 'code-reviewer',
      description: 'Reviews code for quality and best practices',
      tools: ['read_file', 'glob', 'grep_search', 'run_shell_command'],
      model: 'sonnet',
    });
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'code-reviewer' && d.code === 'lossy' && d.field === 'disallowedTools' && d.message.includes('disallowedTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'code-reviewer' && d.code === 'model')).toBe(true);

    // MCP: Claude http -> httpUrl, sse -> url, secrets preserved, extra fields dropped
    const settings = JSON.parse(byPath.get('.gemini/settings.json')!) as any;
    expect(settings.mcpServers['api-server'].httpUrl).toBe('https://api.example.com/mcp');
    expect(settings.mcpServers['api-server'].url).toBeUndefined();
    expect(settings.mcpServers['api-server'].headers.Authorization).toBe('Bearer super-secret-header-token');
    expect(settings.mcpServers['local-tools'].env.API_KEY).toBe('super-secret-env-value');
    expect(settings.mcpServers['sse-server'].url).toBe('https://sse.example.com/mcp');
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'api-server' && d.message.includes('alwaysLoad'))).toBe(true);

    // Hooks: command hooks converted to event arrays, prompt/http handlers dropped
    expect(Array.isArray(settings.hooks.AfterTool)).toBe(true);
    expect(settings.hooks.AfterTool[0]).toMatchObject({
      matcher: 'replace|write_file',
      hooks: [{ type: 'command', command: '.claude/hooks/lint.sh', timeout: 30000 }],
    });
    expect(settings.hooks.BeforeTool[0]).toMatchObject({
      matcher: 'run_shell_command',
      hooks: [{ type: 'command', command: '.claude/hooks/block-rm.sh' }],
    });
    expect(settings.hooks.AfterAgent).toBeUndefined();
    expect(settings.hooks.SessionStart).toBeUndefined();
    expect(settings.hooks.UserPromptSubmit).toBeUndefined();
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('http'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('prompt'))).toBe(true);

    // Permissions: policies TOML; bash wildcard approximated, non-bash patterns dropped, mcp wildcard kept
    const policies = parseToml(byPath.get('.gemini/policies/harness-bridge.toml')!) as any;
    expect(policies.rule).toContainEqual({ toolName: 'run_shell_command', commandPrefix: 'npm run', decision: 'allow', priority: 100 });
    expect(policies.rule).toContainEqual({ toolName: 'run_shell_command', commandPrefix: 'git push', decision: 'ask_user', priority: 200 });
    expect(policies.rule).toContainEqual({ toolName: 'mcp_api-server_*', decision: 'allow', priority: 100 });
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.item === 'bash(npm run *)' && d.code === 'approximated')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.item === 'read(./secrets/**)' && d.code === 'dropped')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.message.includes('workspace policy'))).toBe(true);
  });

  it('reports dropped skill/agent fields and approximates agent mode for a generic bundle', () => {
    const bundle = {
      source: 'claude-code' as const,
      instructions: [],
      rules: [],
      skills: [
        {
          name: 'deploy',
          scope: 'project' as const,
          description: 'Deploy it',
          body: 'Run {{ARGS}} then {{SHELL:git status}}',
          files: [],
          allowedTools: ['bash(git status)'],
          disableModelInvocation: true,
          license: 'MIT',
          compatibility: 'Needs git',
          metadata: { owner: 'team' },
        },
      ],
      commands: [],
      agents: [
        {
          name: 'reviewer',
          scope: 'project' as const,
          description: 'Reviews',
          body: 'Review code',
          mode: 'primary' as const,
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
          name: 'bad_name',
          scope: 'project' as const,
          transport: 'stdio' as const,
          command: 'node',
        },
      ],
      hooks: [
        {
          event: 'preToolUse' as const,
          type: 'http' as const,
          url: 'https://example.com/hook',
          scope: 'project' as const,
        },
      ],
      permissions: { allow: [], ask: [], deny: [] },
      diagnostics: [],
    };
    const plan = geminiCliAdapter.plan(bundle, { kinds: ALL });
    expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.message.includes('allowedTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.message.includes('disableModelInvocation'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.code === 'lossy' && d.message.includes('{{ARGS}}'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'reviewer' && d.message.includes('disallowedTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'reviewer' && d.message.includes('mode'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'bad_name' && d.code === 'lossy' && d.message.includes('underscore'))).toBe(true);
    // A disabled server must not come out enabled: it is left out.
    expect(plan.diagnostics.filter((d) => d.kind === 'mcp' && d.item === 'switched-off')).toEqual([
      expect.objectContaining({ level: 'warn', code: 'dropped', message: expect.stringContaining('enabled:false') }),
    ]);
    expect(plan.files.some((f) => typeof f.content === 'string' && f.content.includes('switched-off'))).toBe(false);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('preToolUse'))).toBe(true);
    const settings = JSON.parse(plan.files.find((f) => f.path === '.gemini/settings.json')!.content as string) as any;
    expect(settings.mcpServers.bad_name.command).toBe('node');
    expect(settings.hooks).toBeUndefined();
  });
});
