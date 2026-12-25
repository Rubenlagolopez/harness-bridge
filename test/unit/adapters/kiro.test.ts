import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  fromCanonicalEvent,
  fromCanonicalTool,
  getAdapter,
  getPlaceholderCodec,
  parseFrontmatter,
  toCanonicalEvent,
  toCanonicalTool,
} from '../../../src/index.js';
import { ALL, fixtureDir, makeTempDir, readFixture, removeDir, writePlan } from '../../helpers.js';

const kiroAdapter = getAdapter('kiro');
const kiroPlaceholders = getPlaceholderCodec('kiro')!;

describe('kiro adapter — maps and placeholders', () => {
  it('maps Kiro tools, tags and MCP selectors both ways', () => {
    expect(toCanonicalTool('kiro', 'execute_bash')).toMatchObject({ name: 'bash', known: true });
    expect(toCanonicalTool('kiro', 'fs_write')).toMatchObject({ name: 'write', known: true });
    expect(toCanonicalTool('kiro', 'grep_search')).toMatchObject({ name: 'grep', known: true });
    expect(fromCanonicalTool('kiro', 'bash')).toMatchObject({ name: 'execute_bash', known: true });
    expect(fromCanonicalTool('kiro', 'edit')).toMatchObject({ name: 'str_replace', known: true });
    expect(toCanonicalTool('kiro', '@github/create_issue')).toMatchObject({
      name: 'mcp:github:create_issue',
      known: true,
    });
    expect(toCanonicalTool('kiro', '@github')).toMatchObject({ name: 'mcp:github:*', known: true });
    expect(fromCanonicalTool('kiro', 'mcp:github:create_issue')).toMatchObject({
      name: '@github/create_issue',
      known: true,
    });
    expect(fromCanonicalTool('kiro', 'mcp:github:*')).toMatchObject({ name: '@github', known: true });
  });

  it('maps Kiro hook triggers to canonical events', () => {
    expect(toCanonicalEvent('kiro', 'FileSave')).toBe('fileSave');
    expect(toCanonicalEvent('kiro', 'PromptSubmit')).toBe('userPromptSubmit');
    expect(toCanonicalEvent('kiro', 'AgentStop')).toBe('stop');
    expect(toCanonicalEvent('kiro', 'SubagentStop')).toBe('subagentStop');
    expect(toCanonicalEvent('kiro', 'SessionStart')).toBe('sessionStart');
    expect(toCanonicalEvent('kiro', 'PreCompact')).toBe('preCompact');
    expect(toCanonicalEvent('kiro', 'PermissionRequest')).toBe('other:PermissionRequest');
    expect(fromCanonicalEvent('kiro', 'preToolUse')).toBe('PreToolUse');
    expect(fromCanonicalEvent('kiro', 'fileSave')).toBe('FileSave');
    expect(fromCanonicalEvent('kiro', 'other:PermissionRequest')).toBe('PermissionRequest');
    expect(fromCanonicalEvent('kiro', 'subagentStart')).toBeUndefined();
  });

  it('converts Kiro prompt placeholders including ${1}..${10}, $ARGUMENTS and ${@}', () => {
    const text = 'A ${1} B ${10} C $ARGUMENTS D ${@}\n```\n${1} $ARGUMENTS ${@}\n```\n';
    const canonical = kiroPlaceholders.toCanonical(text);
    expect(canonical).toContain('A {{ARG:1}} B {{ARG:10}} C {{ARGS}} D {{ARGS}}');
    expect(canonical).toContain('${1} $ARGUMENTS ${@}'); // fenced block untouched
    const back = kiroPlaceholders.fromCanonical(canonical);
    expect(back.diagnostics).toEqual([]);
    expect(back.text).toContain('A ${1} B ${10} C $ARGUMENTS D $ARGUMENTS');
    expect(back.text).toContain('${1} $ARGUMENTS ${@}');
    // literal ${11} is not a documented positional token
    expect(kiroPlaceholders.toCanonical('keep ${11} literal')).toBe('keep ${11} literal');

    const unsupported = kiroPlaceholders.fromCanonical(
      '{{ARG:11}} {{ARGS}} {{SHELL:ls}} {{FILE:plan.md}} {{INPUT:env}}',
    );
    expect(unsupported.diagnostics).toHaveLength(4);
    expect(unsupported.text).toContain('$ARGUMENTS');
    expect(unsupported.text).toContain('argument 11');
    expect(unsupported.text).toContain('the output of `ls`');
    expect(unsupported.text).toContain('the contents of `plan.md`');
    expect(unsupported.text).toContain('the env input');
  });
});

describe('kiro adapter — read', () => {
  it('reads AGENTS.md root and nested instructions', async () => {
    const b = await readFixture('kiro');
    expect(b.source).toBe('kiro');
    expect(b.instructions.map((i) => i.name)).toEqual(['agents-md', 'packages-api-agents-md']);
    expect(b.instructions.map((i) => i.dir)).toEqual(['', 'packages/api']);
    expect(b.instructions[0]?.body).toContain('Run `npm test` before committing');
    expect(b.instructions[1]?.body).toContain('Validate every request body');
    expect(b.instructions.every((i) => i.extra?.kiro?.file === i.sourcePath)).toBe(true);
  });

  it('reads steering inclusion modes, fileMatchPattern shapes, name/description', async () => {
    const b = await readFixture('kiro');
    expect(b.rules.map((r) => r.name)).toEqual([
      'api-design',
      'components',
      'product',
      'security',
      'troubleshooting-guide',
      'typescript-conventions',
    ]);
    const api = b.rules[0]!;
    expect(api.activation).toBe('model');
    expect(api.description).toContain('REST API design patterns');
    const components = b.rules[1]!;
    expect(components.activation).toBe('glob');
    expect(components.globs).toEqual(['components/**/*.tsx']);
    const product = b.rules[2]!;
    expect(product.activation).toBe('always');
    const security = b.rules[3]!;
    expect(security.activation).toBe('always');
    expect(security.description).toBe('Security baseline');
    const troubleshooting = b.rules[4]!;
    expect(troubleshooting.activation).toBe('manual');
    const ts = b.rules[5]!;
    expect(ts.activation).toBe('glob');
    expect(ts.globs).toEqual(['src/**/*.ts', 'tests/**/*.ts']);
  });

  it('reads skills with Agent Skills metadata, placeholders and supporting files', async () => {
    const b = await readFixture('kiro');
    expect(b.skills.map((s) => s.name)).toEqual(['deploy-service', 'pr-review']);
    const deploy = b.skills[0]!;
    expect(deploy.description).toContain('Deploy a service');
    expect(deploy.license).toBe('Apache-2.0');
    expect(deploy.compatibility).toBe('Requires pnpm and access to the deployment CLI');
    expect(deploy.metadata).toEqual({ owner: 'platform-team', version: '1.0' });
    expect(deploy.body).toContain('Deploy {{ARGS}} to the {{ARG:1}} environment.');
    expect(deploy.body).toContain('# Literal placeholder example in a code block: $ARGUMENTS and ${1}');
    const pr = b.skills[1]!;
    expect(pr.metadata).toEqual({ owner: 'platform-team', version: '1.0' });
    expect(pr.files.map((f) => f.path)).toEqual(['references/checklist.md', 'scripts/check.sh']);
  });

  it('reads CLI prompts with canonical placeholders and fenced code preserved', async () => {
    const b = await readFixture('kiro');
    expect(b.commands.map((c) => c.name)).toEqual(['deploy', 'review']);
    const deploy = b.commands[0]!;
    expect(deploy.body).toContain('Deploy {{ARG:1}} to production.');
    expect(deploy.body).toContain('Arguments: {{ARGS}}');
    expect(deploy.body).toContain('# Literal placeholder in code fence: $ARGUMENTS ${1}');
    const review = b.commands[1]!;
    expect(review.body).toContain('Review the changes for {{ARG:1}} focusing on {{ARG:2}}.');
    expect(review.body).toContain('All arguments: {{ARGS}}');
    expect(review.body).toContain('Full argument string: {{ARGS}}');
  });

  it('reads Markdown and JSON agents with tool selectors, extras and raw hints', async () => {
    const b = await readFixture('kiro');
    expect(b.agents.map((a) => a.name)).toEqual(['api-reviewer', 'backend-dev']);
    const api = b.agents[0]!;
    expect(api.sourcePath).toBe('.kiro/agents/api-reviewer.json');
    expect(api.description).toBe('Reviews API contract changes');
    expect(api.model).toBe('auto');
    expect(api.tools).toEqual(['read', 'grep']);
    expect(api.extra?.kiro?.rawTools).toEqual(['read_file', 'grep_search']);
    expect(api.body).toBe('You review API contracts for backwards compatibility and consistency.');

    const backend = b.agents[1]!;
    expect(backend.description).toBe('Backend development agent');
    expect(backend.model).toBe('claude-sonnet-4.6');
    expect(backend.tools).toEqual([
      'read',
      'list',
      'glob',
      'grep',
      'write',
      'edit',
      'bash',
      'webfetch',
      'websearch',
    ]);
    expect(backend.disallowedTools).toEqual(['knowledge']);
    expect(backend.extra?.kiro?.rawTools).toEqual(['read', 'write', 'shell', 'web']);
    expect(backend.extra?.kiro?.rawExcludedTools).toEqual(['knowledge']);
    expect(backend.extra?.kiro?.frontmatter).toMatchObject({
      includeMcpJson: true,
      includePowers: false,
      welcomeMessage: 'Ready to work on backend code.',
    });
    expect(Array.isArray(backend.extra?.kiro?.frontmatter?.resources)).toBe(true);
    expect(backend.body).toContain('You are a backend developer');
    expect(b.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'agents' && d.message.includes('knowledge'))).toBe(true);
  });

  it('reads MCP servers with timeouts, autoApprove extras, disabledTools and disabled flag', async () => {
    const b = await readFixture('kiro');
    expect(b.mcpServers.map((m) => m.name)).toEqual(['api-server', 'rate-limited', 'web-search']);
    const api = b.mcpServers[0]!;
    expect(api.transport).toBe('http');
    expect(api.url).toBe('https://api.example.com/mcp');
    expect(api.headers).toEqual({ Authorization: 'Bearer super-secret-header-token' });
    expect(api.timeoutMs).toBe(45000);
    expect(api.excludeTools).toEqual(['delete_all']);
    expect(api.extra?.kiro).toBeUndefined();

    const limited = b.mcpServers[1]!;
    expect(limited.timeoutMs).toBe(30000);
    expect(limited.enabled).toBe(false);
    expect(limited.extra?.kiro).toEqual({ autoApprove: ['*'] });
    expect(b.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'mcp' && d.item === 'rate-limited' && d.message.includes('timeout'))).toBe(true);

    const web = b.mcpServers[2]!;
    expect(web.transport).toBe('stdio');
    expect(web.command).toBe('npx');
    expect(web.args).toEqual(['-y', '@modelcontextprotocol/server-bravesearch']);
    expect(web.env?.BRAVE_API_KEY).toBe('${BRAVE_API_KEY}');
    expect(web.enabled).toBe(true);
    expect(web.extra?.kiro).toEqual({ autoApprove: ['search'] });
  });

  it('reads hooks v1 files with triggers, matchers, actions, timeouts and extras', async () => {
    const b = await readFixture('kiro');
    expect(b.hooks.map((h) => h.event)).toEqual([
      'fileSave',
      'preToolUse',
      'preToolUse',
      'userPromptSubmit',
      'sessionStart',
    ]);
    const lint = b.hooks[0]!;
    expect(lint).toMatchObject({
      event: 'fileSave',
      matcher: '\\.(ts|tsx)$',
      type: 'command',
      command: 'npx eslint --fix',
      timeoutMs: 30000,
    });
    expect(lint.extra?.kiro).toMatchObject({
      name: 'lint-on-save',
      description: 'Lint TypeScript files on save',
    });
    const block = b.hooks[1]!;
    expect(block).toMatchObject({
      event: 'preToolUse',
      matcher: 'bash',
      type: 'command',
      command: './scripts/check-rm.sh',
      timeoutMs: 10000,
    });
    const ask = b.hooks[2]!;
    expect(ask).toMatchObject({
      event: 'preToolUse',
      matcher: 'write',
      type: 'prompt',
      prompt: 'Check whether this file write is expected.',
    });
    expect(ask.extra?.kiro).toEqual({ name: 'ask-before-write', enabled: false });
    const prompt = b.hooks[3]!;
    expect(prompt).toMatchObject({
      event: 'userPromptSubmit',
      type: 'prompt',
      prompt: 'Classify the request and note risks.',
    });
    const boot = b.hooks[4]!;
    expect(boot).toMatchObject({
      event: 'sessionStart',
      type: 'command',
      command: 'echo boot',
      timeoutMs: 5000,
    });
  });

  it('tolerates malformed steering, hooks, agents and MCP entries', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.kiro', 'steering'), { recursive: true });
      await fs.mkdir(path.join(dir, '.kiro', 'hooks'), { recursive: true });
      await fs.mkdir(path.join(dir, '.kiro', 'agents'), { recursive: true });
      await fs.mkdir(path.join(dir, '.kiro', 'settings'), { recursive: true });
      await fs.writeFile(path.join(dir, '.kiro', 'steering', 'bad.md'), '---\ninclusion: [oops\n---\nBody\n');
      await fs.writeFile(path.join(dir, '.kiro', 'steering', 'missing-pattern.md'), '---\ninclusion: fileMatch\n---\nBody\n');
      await fs.writeFile(path.join(dir, '.kiro', 'steering', 'unknown-inclusion.md'), '---\ninclusion: custom\n---\nBody\n');
      await fs.writeFile(path.join(dir, '.kiro', 'steering', 'auto-rule.md'), '---\ninclusion: auto\nname: auto-rule\ndescription: Auto rule\n---\nBody\n');
      await fs.writeFile(path.join(dir, '.kiro', 'hooks', 'bad.json'), '{ "version": "v1",');
      await fs.writeFile(
        path.join(dir, '.kiro', 'hooks', 'mixed.json'),
        JSON.stringify({
          version: 'v2',
          hooks: [
            { trigger: 'PreToolUse', action: { type: 'command', command: 'echo no-name' } },
            { name: 'bad-action', trigger: 'PreToolUse', action: { type: 'http', url: 'https://x' } },
            { name: 'agent-spawn', trigger: 'AgentSpawn', action: { type: 'command', command: 'echo spawned' }, timeout: 2 },
            { name: 'pre-compaction', trigger: 'PreCompaction', action: { type: 'agent', prompt: 'Summarize' }, matcher: 'shell' },
            { name: 'manual', trigger: 'PermissionRequest', action: { type: 'command', command: 'echo perm' } },
          ],
        }),
      );
      await fs.writeFile(path.join(dir, '.kiro', 'agents', 'broken.json'), '{ "name": "broken",');
      await fs.writeFile(path.join(dir, '.kiro', 'agents', 'bad-fm.md'), '---\nname: [oops\n---\nBody\n');
      await fs.writeFile(
        path.join(dir, '.kiro', 'settings', 'mcp.json'),
        JSON.stringify({
          mcpServers: {
            bad: {},
            'not-obj': 5,
            ok: { command: 'node', args: ['srv.js'] },
            'disabled-srv': { url: 'https://x.example.com/mcp', disabled: true },
          },
        }),
      );
      const b = await kiroAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.diagnostics.every((d) => d.level === 'warn')).toBe(true);
      expect(b.diagnostics.some((d) => d.code === 'parse-error' && d.kind === 'rules' && d.item === 'bad')).toBe(true);
      expect(b.rules.find((r) => r.name === 'missing-pattern')?.activation).toBe('always');
      expect(b.rules.find((r) => r.name === 'unknown-inclusion')?.activation).toBe('always');
      expect(b.rules.find((r) => r.name === 'unknown-inclusion')?.extra?.kiro?.rawInclusion).toBe('custom');
      expect(b.rules.find((r) => r.name === 'auto-rule')?.activation).toBe('model');

      const spawned = b.hooks.find((h) => h.command === 'echo spawned')!;
      expect(spawned).toMatchObject({ event: 'sessionStart', timeoutMs: 2000 });
      expect(spawned.extra?.kiro?.name).toBe('agent-spawn');
      const compaction = b.hooks.find((h) => h.type === 'prompt')!;
      expect(compaction).toMatchObject({ event: 'preCompact', prompt: 'Summarize', matcher: 'shell' });
      const perm = b.hooks.find((h) => h.command === 'echo perm')!;
      expect(perm.event).toBe('other:PermissionRequest');
      expect(b.diagnostics.some((d) => d.code === 'dropped' && d.message.includes('http'))).toBe(true);
      expect(
        b.diagnostics.some((d) => d.code === 'parse-error' && d.kind === 'hooks' && d.message.includes('AgentSpawn')),
      ).toBe(false);

      expect(b.agents).toEqual([]);
      expect(b.diagnostics.some((d) => d.code === 'parse-error' && d.kind === 'agents' && d.item === 'broken.json')).toBe(true);
      expect(b.diagnostics.some((d) => d.code === 'parse-error' && d.kind === 'agents' && d.message.includes('bad-fm.md'))).toBe(true);

      expect(b.mcpServers.map((m) => m.name)).toEqual(['disabled-srv', 'ok']);
      expect(b.mcpServers[0]?.enabled).toBe(false);
      expect(b.mcpServers[1]?.command).toBe('node');
      expect(b.diagnostics.some((d) => d.code === 'parse-error' && d.kind === 'mcp' && d.item === 'bad')).toBe(true);
      expect(b.diagnostics.some((d) => d.code === 'parse-error' && d.kind === 'mcp' && d.item === 'not-obj')).toBe(true);
    } finally {
      await removeDir(dir);
    }
  });

  it('reads user-scope .kiro layout under $HOME and plans it back under --out', async () => {
    const home = await makeTempDir();
    try {
      await fs.mkdir(path.join(home, '.kiro', 'steering'), { recursive: true });
      await fs.mkdir(path.join(home, '.kiro', 'skills', 'u-skill'), { recursive: true });
      await fs.mkdir(path.join(home, '.kiro', 'prompts'), { recursive: true });
      await fs.mkdir(path.join(home, '.kiro', 'agents'), { recursive: true });
      await fs.mkdir(path.join(home, '.kiro', 'settings'), { recursive: true });
      await fs.mkdir(path.join(home, '.kiro', 'hooks'), { recursive: true });
      await fs.writeFile(path.join(home, '.kiro', 'steering', 'AGENTS.md'), 'Global Kiro instructions\n');
      await fs.writeFile(path.join(home, '.kiro', 'steering', 'u-rule.md'), '---\ninclusion: manual\n---\nUser rule\n');
      await fs.writeFile(
        path.join(home, '.kiro', 'skills', 'u-skill', 'SKILL.md'),
        '---\nname: u-skill\ndescription: User skill\n---\nUse $ARGUMENTS\n',
      );
      await fs.writeFile(path.join(home, '.kiro', 'prompts', 'u-prompt.md'), 'Run ${1}\n');
      await fs.writeFile(path.join(home, '.kiro', 'agents', 'u-agent.md'), '---\nname: u-agent\ndescription: User agent\n---\nPrompt\n');
      await fs.writeFile(path.join(home, '.kiro', 'settings', 'mcp.json'), JSON.stringify({ mcpServers: { um: { command: 'node', args: ['u.js'] } } }));
      await fs.writeFile(
        path.join(home, '.kiro', 'hooks', 'u.json'),
        JSON.stringify({ version: 'v1', hooks: [{ name: 'u-hook', trigger: 'FileSave', action: { type: 'command', command: 'echo u' } }] }),
      );
      const b = await kiroAdapter.read(home, { scope: 'user', kinds: ALL });
      expect(b.instructions.map((i) => i.sourcePath)).toEqual(['.kiro/steering/AGENTS.md']);
      expect(b.rules.map((r) => r.name)).toEqual(['u-rule']);
      expect(b.skills.map((s) => s.name)).toEqual(['u-skill']);
      expect(b.commands.map((c) => c.name)).toEqual(['u-prompt']);
      expect(b.agents.map((a) => a.name)).toEqual(['u-agent']);
      expect(b.mcpServers.map((m) => m.name)).toEqual(['um']);
      expect(b.hooks.map((h) => h.event)).toEqual(['fileSave']);
      expect([...b.instructions, ...b.rules, ...b.skills, ...b.commands, ...b.agents].every((i) => i.scope === 'user')).toBe(true);

      const plan = kiroAdapter.plan(b, { kinds: ALL });
      expect(plan.files.map((f) => f.path).sort()).toEqual(
        [
          '.kiro/agents/u-agent.md',
          '.kiro/hooks/harness-bridge.json',
          '.kiro/prompts/u-prompt.md',
          '.kiro/settings/mcp.json',
          '.kiro/skills/u-skill/SKILL.md',
          '.kiro/steering/AGENTS.md',
          '.kiro/steering/u-rule.md',
        ].sort(),
      );
    } finally {
      await removeDir(home);
    }
  });

  it('detects Kiro projects', async () => {
    expect(await kiroAdapter.detect(fixtureDir('kiro'))).toBe(true);
    expect(await kiroAdapter.detect(fixtureDir('claude-code'))).toBe(false);
    const empty = await makeTempDir();
    try {
      expect(await kiroAdapter.detect(empty)).toBe(false);
      await fs.mkdir(path.join(empty, '.kiro'));
      expect(await kiroAdapter.detect(empty)).toBe(true);
    } finally {
      await removeDir(empty);
    }
  });
});

describe('kiro adapter — skill placeholders', () => {
  it('keeps Kiro CLI tokens in skills with exactly one CLI-only lossy note', async () => {
    const b = await readFixture('kiro');
    const plan = kiroAdapter.plan(b, { kinds: ['skills'] });
    const deployFile = plan.files.find((f) => f.path === '.kiro/skills/deploy-service/SKILL.md')!;
    const deploy = parseFrontmatter(deployFile.content as string);
    expect(deploy.body).toContain('Deploy $ARGUMENTS to the ${1} environment.');
    const diags = plan.diagnostics.filter((d) => d.kind === 'skills' && d.item === 'deploy-service');
    expect(diags.filter((d) => d.code === 'lossy')).toHaveLength(1);
    expect(diags[0]!.message).toMatch(/Kiro CLI-only/);
    const reviewDiags = plan.diagnostics.filter((d) => d.kind === 'skills' && d.item === 'pr-review');
    expect(reviewDiags).toEqual([]);
  });
});

describe('kiro adapter — plan', () => {
  it('writes .kiro steering, skills, prompts, agents, mcp and hooks from the fixture', async () => {
    const b = await readFixture('kiro');
    const out = await makeTempDir();
    try {
      const plan = kiroAdapter.plan(b, { kinds: ALL });
      expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);
      expect(plan.diagnostics.filter((d) => d.code === 'model').map((d) => d.item).sort()).toEqual([
        'api-reviewer',
        'backend-dev',
      ]);
      const cliOnly = plan.diagnostics.filter(
        (d) => d.code === 'lossy' && d.kind === 'skills' && d.item === 'deploy-service',
      );
      expect(cliOnly).toHaveLength(1);
      expect(cliOnly[0]!.message).toMatch(/CLI-only/);

      const paths = plan.files.map((f) => f.path).sort();
      expect(paths).toEqual(
        [
          '.kiro/agents/api-reviewer.md',
          '.kiro/agents/backend-dev.md',
          '.kiro/hooks/harness-bridge.json',
          '.kiro/prompts/deploy.md',
          '.kiro/prompts/review.md',
          '.kiro/settings/mcp.json',
          '.kiro/skills/deploy-service/SKILL.md',
          '.kiro/skills/pr-review/SKILL.md',
          '.kiro/skills/pr-review/references/checklist.md',
          '.kiro/skills/pr-review/scripts/check.sh',
          '.kiro/steering/api-design.md',
          '.kiro/steering/components.md',
          '.kiro/steering/product.md',
          '.kiro/steering/security.md',
          '.kiro/steering/troubleshooting-guide.md',
          '.kiro/steering/typescript-conventions.md',
          'AGENTS.md',
          'packages/api/AGENTS.md',
        ].sort(),
      );

      await writePlan(out, plan.files);
      const ts = parseFrontmatter(await fs.readFile(path.join(out, '.kiro/steering/typescript-conventions.md'), 'utf8'));
      expect(ts.data).toMatchObject({
        inclusion: 'fileMatch',
        fileMatchPattern: ['src/**/*.ts', 'tests/**/*.ts'],
      });
      const components = parseFrontmatter(await fs.readFile(path.join(out, '.kiro/steering/components.md'), 'utf8'));
      expect(components.data.fileMatchPattern).toBe('components/**/*.tsx');
      const api = parseFrontmatter(await fs.readFile(path.join(out, '.kiro/steering/api-design.md'), 'utf8'));
      expect(api.data).toMatchObject({
        inclusion: 'auto',
        name: 'api-design',
        description: expect.stringContaining('REST API design patterns'),
      });
      const security = parseFrontmatter(await fs.readFile(path.join(out, '.kiro/steering/security.md'), 'utf8'));
      expect(security.data).toMatchObject({ inclusion: 'always', description: 'Security baseline' });

      const deploy = parseFrontmatter(await fs.readFile(path.join(out, '.kiro/skills/deploy-service/SKILL.md'), 'utf8'));
      expect(deploy.data).toMatchObject({
        name: 'deploy-service',
        license: 'Apache-2.0',
        compatibility: 'Requires pnpm and access to the deployment CLI',
        metadata: { owner: 'platform-team', version: '1.0' },
      });
      expect(deploy.body).toContain('Deploy $ARGUMENTS to the ${1} environment.');
      expect(deploy.body).toContain('# Literal placeholder example in a code block: $ARGUMENTS and ${1}');

      const promptDeploy = await fs.readFile(path.join(out, '.kiro/prompts/deploy.md'), 'utf8');
      expect(promptDeploy).toContain('Deploy ${1} to production.');
      expect(promptDeploy).toContain('Arguments: $ARGUMENTS');
      expect(promptDeploy).toContain('# Literal placeholder in code fence: $ARGUMENTS ${1}');
      const promptReview = await fs.readFile(path.join(out, '.kiro/prompts/review.md'), 'utf8');
      expect(promptReview).toContain('Review the changes for ${1} focusing on ${2}.');
      expect(promptReview).toContain('Full argument string: $ARGUMENTS');

      const backend = parseFrontmatter(await fs.readFile(path.join(out, '.kiro/agents/backend-dev.md'), 'utf8'));
      expect(backend.data).toMatchObject({
        name: 'backend-dev',
        description: 'Backend development agent',
        model: 'claude-sonnet-4.6',
        tools: ['read', 'write', 'shell', 'web'],
        excludedTools: ['knowledge'],
        includeMcpJson: true,
        includePowers: false,
        welcomeMessage: 'Ready to work on backend code.',
      });
      expect(Array.isArray(backend.data.resources)).toBe(true);
      expect(backend.data.permissions).toBeDefined();
      expect((backend.data.mcpServers as Record<string, unknown>).postgres).toBeDefined();
      expect(backend.body).toContain('You are a backend developer');

      const apiReviewer = parseFrontmatter(await fs.readFile(path.join(out, '.kiro/agents/api-reviewer.md'), 'utf8'));
      expect(apiReviewer.data).toMatchObject({
        name: 'api-reviewer',
        description: 'Reviews API contract changes',
        model: 'auto',
        tools: ['read_file', 'grep_search'],
      });
      expect(apiReviewer.body).toContain('You review API contracts');

      const mcp = JSON.parse(await fs.readFile(path.join(out, '.kiro/settings/mcp.json'), 'utf8')) as {
        mcpServers: Record<string, Record<string, unknown>>;
      };
      expect(mcp.mcpServers['web-search']).toMatchObject({
        command: 'npx',
        disabled: false,
        autoApprove: ['search'],
      });
      expect((mcp.mcpServers['api-server']?.headers as Record<string, string>).Authorization).toBe(
        'Bearer super-secret-header-token',
      );
      expect(mcp.mcpServers['api-server']).toMatchObject({ requestTimeout: 45000 });
      expect(mcp.mcpServers['api-server']?.disabledTools).toEqual(['delete_all']);
      expect(mcp.mcpServers['rate-limited']).toMatchObject({
        requestTimeout: 30000,
        disabled: true,
        autoApprove: ['*'],
      });

      const hooks = JSON.parse(await fs.readFile(path.join(out, '.kiro/hooks/harness-bridge.json'), 'utf8')) as {
        version: string;
        hooks: Record<string, unknown>[];
      };
      expect(hooks.version).toBe('v1');
      expect(hooks.hooks.map((h) => h.name)).toEqual([
        'lint-on-save',
        'block-rm',
        'ask-before-write',
        'prompt-review',
        'session-boot',
      ]);
      expect(hooks.hooks[0]).toMatchObject({
        trigger: 'FileSave',
        matcher: '\\.(ts|tsx)$',
        action: { type: 'command', command: 'npx eslint --fix' },
        timeout: 30,
        description: 'Lint TypeScript files on save',
      });
      expect(hooks.hooks[1]).toMatchObject({
        trigger: 'PreToolUse',
        matcher: 'execute_bash',
        timeout: 10,
      });
      expect(hooks.hooks[2]).toMatchObject({
        name: 'ask-before-write',
        trigger: 'PreToolUse',
        matcher: 'fs_write',
        action: { type: 'agent', prompt: 'Check whether this file write is expected.' },
        enabled: false,
      });
      expect(hooks.hooks[3]).toMatchObject({
        trigger: 'PromptSubmit',
        action: { type: 'agent', prompt: 'Classify the request and note risks.' },
      });
      expect(hooks.hooks[4]).toMatchObject({
        trigger: 'SessionStart',
        action: { type: 'command', command: 'echo boot' },
        timeout: 5,
      });
    } finally {
      await removeDir(out);
    }
  });

  it('converts a Claude Code bundle with steering, placeholders, agents, MCP, hooks and drops', async () => {
    const claude = await readFixture('claude-code');
    const plan = kiroAdapter.plan(claude, { kinds: ALL });
    expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);

    // instructions merge into AGENTS.md / nested
    const agentsMd = plan.files.find((f) => f.path === 'AGENTS.md')!.content as string;
    expect(agentsMd).not.toContain('Prefer `pnpm` for local scripts'); // CLAUDE.local.md is private
    const nestedAgents = plan.files.find((f) => f.path === 'packages/api/AGENTS.md')!.content as string;
    expect(nestedAgents).toContain('Validate every request body');
    expect(plan.diagnostics.some((d) => d.kind === 'instructions' && d.code === 'lossy' && d.message.includes('merged'))).toBe(true);

    // rules -> steering
    const apiRule = parseFrontmatter(plan.files.find((f) => f.path === '.kiro/steering/api.md')!.content as string);
    expect(apiRule.data).toMatchObject({
      inclusion: 'fileMatch',
      fileMatchPattern: ['src/api/**/*.ts', 'src/api/**/*.tsx'],
    });
    const nested = parseFrontmatter(plan.files.find((f) => f.path === '.kiro/steering/nested-security.md')!.content as string);
    expect(nested.data.fileMatchPattern).toBe('src/auth/**');
    expect(nested.data.description).toBeUndefined();
    expect(
      plan.diagnostics.some(
        (d) => d.kind === 'rules' && d.item === 'nested-security' && d.code === 'lossy' && d.message.includes('frontmatter.description'),
      ),
    ).toBe(true);
    const style = parseFrontmatter(plan.files.find((f) => f.path === '.kiro/steering/style.md')!.content as string);
    expect(style.data.inclusion).toBe('always');

    // skills: standard fields kept, allowed-tools/disableModelInvocation dropped, placeholders fallback
    const deploy = parseFrontmatter(plan.files.find((f) => f.path === '.kiro/skills/deploy/SKILL.md')!.content as string);
    expect(deploy.data).toMatchObject({
      name: 'deploy',
      license: 'Apache-2.0',
      compatibility: 'Requires Node 24 and network access to the deploy API',
      metadata: { owner: 'platform-team', version: '1.2' },
    });
    expect(deploy.body).toContain('Deploy $ARGUMENTS to the requested environment.');
    expect(deploy.body).toContain('the output of `git status --short`');
    expect(deploy.body).toContain('the contents of `references/runbook.md`');
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.code === 'lossy' && d.field === 'allowedTools' && d.message.includes('allowedTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.code === 'lossy' && d.field === 'disableModelInvocation' && d.message.includes('disableModelInvocation'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.item === 'deploy' && d.code === 'lossy' && d.message.includes('SHELL'))).toBe(true);
    expect(plan.files.some((f) => f.path === '.kiro/skills/deploy/scripts/deploy.sh')).toBe(true);

    // commands -> prompts with metadata drops and placeholder fallbacks
    const reviewPrompt = plan.files.find((f) => f.path === '.kiro/prompts/review.md')!.content as string;
    expect(reviewPrompt).toContain('Review $ARGUMENTS with focus on ${1}.');
    expect(reviewPrompt).toContain('the output of `git diff --stat`');
    expect(reviewPrompt).toContain('the contents of `src/index.ts`');
    for (const part of ['description', 'argumentHint', 'allowedTools']) {
      expect(
        plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'lossy' && d.message.includes(part)),
      ).toBe(true);
    }
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'model')).toBe(true);

    // agents -> .kiro/agents markdown, tool mapping, dropped foreign fields, model diag
    const reviewer = parseFrontmatter(
      plan.files.find((f) => f.path === '.kiro/agents/code-reviewer.md')!.content as string,
    );
    expect(reviewer.data).toMatchObject({
      name: 'code-reviewer',
      description: 'Reviews code for quality and best practices',
      model: 'sonnet',
      tools: ['read_file', 'file_search', 'grep_search', 'execute_bash'],
      excludedTools: ['fs_write', 'str_replace'],
    });
    expect(reviewer.body).toContain('You are a code reviewer');
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'code-reviewer' && d.code === 'model')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'code-reviewer' && d.code === 'lossy' && d.message.includes('permissionMode'))).toBe(true);
    const auditor = parseFrontmatter(
      plan.files.find((f) => f.path === '.kiro/agents/security-auditor.md')!.content as string,
    );
    expect(auditor.data.tools).toEqual(['read_file', 'grep_search']);
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'security-auditor' && d.code === 'lossy' && d.message.includes('memory'))).toBe(true);

    // MCP mapping + loss diagnostics, secrets preserved
    const mcp = JSON.parse(plan.files.find((f) => f.path === '.kiro/settings/mcp.json')!.content as string) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(mcp.mcpServers['api-server']).toMatchObject({
      url: 'https://api.example.com/mcp',
      requestTimeout: 45000,
    });
    expect((mcp.mcpServers['local-tools']?.env as Record<string, string>).API_KEY).toBe('super-secret-env-value');
    expect(mcp.mcpServers['local-tools']).toMatchObject({ requestTimeout: 30000 });
    expect(mcp.mcpServers['memory']).toMatchObject({ command: 'npx' });
    expect(mcp.mcpServers['sse-server']).toMatchObject({ url: 'https://sse.example.com/mcp' });
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'local-tools' && d.code === 'lossy' && d.message.includes('timeoutMs'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'sse-server' && d.code === 'lossy' && d.message.includes('SSE'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'api-server' && d.code === 'lossy' && d.message.includes('alwaysLoad'))).toBe(true);

    // hooks rewrite into v1 JSON; http dropped
    const hooks = JSON.parse(plan.files.find((f) => f.path === '.kiro/hooks/harness-bridge.json')!.content as string) as {
      version: string;
      hooks: Record<string, unknown>[];
    };
    expect(hooks.hooks).toHaveLength(3);
    expect(hooks.hooks[0]).toMatchObject({
      name: 'post-tool-use-hook',
      trigger: 'PostToolUse',
      matcher: 'str_replace|fs_write',
      action: { type: 'command', command: '.claude/hooks/lint.sh' },
      timeout: 30,
    });
    expect(hooks.hooks[1]).toMatchObject({
      name: 'pre-tool-use-hook',
      trigger: 'PreToolUse',
      matcher: 'execute_bash',
      action: { type: 'command', command: '.claude/hooks/block-rm.sh' },
    });
    expect(hooks.hooks[2]).toMatchObject({
      name: 'user-prompt-submit-hook',
      trigger: 'PromptSubmit',
      action: { type: 'agent', prompt: 'Classify the request: $ARGUMENTS' },
    });
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('sessionStart'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'lossy' && d.message.includes("'if'"))).toBe(true);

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

  it('handles generic fallbacks and edge diagnostics for every kind', () => {
    const bundle = {
      source: 'claude-code' as const,
      instructions: [],
      rules: [
        {
          name: 'auto-no-desc',
          scope: 'project' as const,
          activation: 'model' as const,
          body: 'First line description\nMore',
        },
        {
          name: 'glob-no-globs',
          scope: 'project' as const,
          activation: 'glob' as const,
          body: 'Body',
        },
        {
          name: 'huge',
          scope: 'project' as const,
          activation: 'always' as const,
          body: 'x'.repeat(40050),
        },
      ],
      skills: [
        {
          name: 'Big Skill',
          scope: 'project' as const,
          description: 'd'.repeat(1100),
          body: 'Use {{ARGS}} and {{SHELL:ls}} and {{FILE:plan.md}} and {{INPUT:env}}',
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
          body: 'Ship {{ARGS}} {{ARG:11}} {{SHELL:ls}} {{FILE:x}} {{INPUT:y}}',
        },
      ],
      agents: [
        {
          name: 'Primary Agent',
          scope: 'project' as const,
          description: 'Desc',
          body: 'Prompt body',
          mode: 'primary' as const,
          tools: ['read', 'todo'],
          disallowedTools: ['write'],
          model: 'sonnet',
        },
      ],
      mcpServers: [
        {
          name: 'srv',
          scope: 'project' as const,
          transport: 'stdio' as const,
          command: 'node',
          env: { SECRET: 'super-secret-env-value' },
          cwd: '/srv',
          includeTools: ['a'],
          timeoutMs: 1500,
        },
        {
          name: 'sse-srv',
          scope: 'project' as const,
          transport: 'sse' as const,
          url: 'https://sse.example.com/mcp',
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
          event: 'subagentStart' as const,
          type: 'command' as const,
          command: 'echo sub',
          scope: 'project' as const,
        },
        {
          event: 'preToolUse' as const,
          type: 'http' as const,
          url: 'https://hooks.example.com/x',
          scope: 'project' as const,
        },
        {
          event: 'preToolUse' as const,
          type: 'command' as const,
          command: 'echo check',
          matcher: 'bash',
          timeoutMs: 5000,
          scope: 'project' as const,
        },
        {
          event: 'other:Manual' as const,
          type: 'prompt' as const,
          prompt: 'Run manually',
          scope: 'project' as const,
        },
      ],
      permissions: { allow: ['read(./x)'], ask: [], deny: ['bash(rm *)'] },
      diagnostics: [],
      extra: { 'claude-code': { settings: { $schema: 'schema-url' } } },
    };
    const plan = kiroAdapter.plan(bundle, { kinds: ALL });
    expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);

    // rules
    const auto = parseFrontmatter(plan.files.find((f) => f.path === '.kiro/steering/auto-no-desc.md')!.content as string);
    expect(auto.data).toMatchObject({
      inclusion: 'auto',
      name: 'auto-no-desc',
      description: 'First line description',
    });
    expect(plan.diagnostics.some((d) => d.kind === 'rules' && d.item === 'auto-no-desc' && d.code === 'lossy' && d.message.includes('synthesized'))).toBe(true);
    const glob = parseFrontmatter(plan.files.find((f) => f.path === '.kiro/steering/glob-no-globs.md')!.content as string);
    expect(glob.data).toMatchObject({ inclusion: 'fileMatch', fileMatchPattern: [] });
    expect(plan.diagnostics.some((d) => d.kind === 'rules' && d.item === 'glob-no-globs' && d.code === 'lossy')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'rules' && d.item === 'huge' && d.code === 'lossy' && d.message.includes('40,000'))).toBe(true);

    // skills
    const skillFile = plan.files.find((f) => f.path === '.kiro/skills/big-skill/SKILL.md')!;
    const skill = parseFrontmatter(skillFile.content as string);
    expect((skill.data.description as string).length).toBe(1024);
    expect(skill.data).toMatchObject({ license: 'MIT', compatibility: 'linux', metadata: { a: 'b' } });
    expect(skill.body).toContain('Use $ARGUMENTS and the output of `ls` and the contents of `plan.md` and the env input');
    expect(plan.files.some((f) => f.path.includes('escape'))).toBe(false);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.code === 'lossy' && d.field === 'allowedTools' && d.message.includes('allowedTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.code === 'lossy' && d.field === 'disableModelInvocation' && d.message.includes('disableModelInvocation'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.code === 'lossy' && d.field === 'files' && d.message.includes('escape.txt'))).toBe(true);

    // commands
    const cmd = plan.files.find((f) => f.path === '.kiro/prompts/ship-it.md')!.content as string;
    expect(cmd).toContain("Ship $ARGUMENTS argument 11 the output of `ls` the contents of `x` the y input");
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.code === 'lossy' && d.message.includes('normalized'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'Ship It' && d.code === 'model')).toBe(true);
    for (const part of ['description', 'argumentHint', 'agent', 'allowedTools']) {
      expect(
        plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'Ship It' && d.code === 'lossy' && d.message.includes(part)),
      ).toBe(true);
    }

    // agents
    const agent = parseFrontmatter(plan.files.find((f) => f.path === '.kiro/agents/primary-agent.md')!.content as string);
    expect(agent.data).toMatchObject({
      name: 'primary-agent',
      description: 'Desc',
      model: 'sonnet',
      tools: ['read_file', 'todo'],
      excludedTools: ['fs_write'],
    });
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'Primary Agent' && d.code === 'lossy' && d.message.includes('mode'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'Primary Agent' && d.code === 'lossy' && d.message.includes('todo'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'agents' && d.item === 'Primary Agent' && d.code === 'model')).toBe(true);

    // MCP
    const mcp = JSON.parse(plan.files.find((f) => f.path === '.kiro/settings/mcp.json')!.content as string) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect((mcp.mcpServers.srv?.env as Record<string, string>).SECRET).toBe('super-secret-env-value');
    expect(mcp.mcpServers.srv).toMatchObject({ requestTimeout: 1500 });
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'srv' && d.code === 'lossy' && d.field === 'cwd' && d.message.includes('cwd'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'srv' && d.code === 'lossy' && d.field === 'includeTools' && d.message.includes('includeTools'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'srv' && d.code === 'lossy' && d.message.includes('timeoutMs'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'mcp' && d.item === 'sse-srv' && d.code === 'lossy' && d.message.includes('SSE'))).toBe(true);

    // hooks
    const hooks = JSON.parse(plan.files.find((f) => f.path === '.kiro/hooks/harness-bridge.json')!.content as string) as {
      hooks: Record<string, unknown>[];
    };
    expect(hooks.hooks.map((h) => h.trigger)).toEqual(['PreToolUse', 'Manual']);
    expect(hooks.hooks[0]).toMatchObject({
      name: 'pre-tool-use-hook',
      trigger: 'PreToolUse',
      matcher: 'execute_bash',
      action: { type: 'command', command: 'echo check' },
      timeout: 5,
    });
    expect(hooks.hooks[1]).toMatchObject({
      name: 'manual-hook',
      trigger: 'Manual',
      action: { type: 'agent', prompt: 'Run manually' },
    });
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('notification'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('subagentStart'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('http'))).toBe(true);

    // permissions
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.code === 'dropped' && d.item === 'read(./x)')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.code === 'dropped' && d.item === 'bash(rm *)')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.message.includes('settings.$schema'))).toBe(true);
    const diagText = plan.diagnostics.map((d) => `${d.item ?? ''} ${d.message}`).join('\n');
    expect(diagText).not.toContain('super-secret');
  });
});
