import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  copilotAdapter,
  copilotPromptPlaceholders,
} from '../../../src/adapters/copilot.js';
import {
  fromCanonicalEvent,
  fromCanonicalTool,
  parseFrontmatter,
  readHarnessDetailed,
  toCanonicalEvent,
  toCanonicalTool,
} from '../../../src/index.js';
import { ALL, fixtureDir, makeTempDir, readFixture, removeDir, writePlan } from '../../helpers.js';

describe('copilot adapter — maps and placeholders', () => {
  it('maps Copilot tool aliases and camelCase hook events both ways', () => {
    expect(toCanonicalTool('copilot', 'execute')).toMatchObject({ name: 'bash', known: true });
    expect(toCanonicalTool('copilot', 'shell')).toMatchObject({ name: 'bash', known: true });
    expect(toCanonicalTool('copilot', 'view')).toMatchObject({ name: 'read', known: true });
    expect(toCanonicalTool('copilot', 'search')).toMatchObject({ name: 'grep', known: true });
    expect(toCanonicalTool('copilot', 'custom-agent')).toMatchObject({ name: 'task', known: true });
    expect(fromCanonicalTool('copilot', 'bash')).toMatchObject({ name: 'execute', known: true });
    expect(fromCanonicalTool('copilot', 'webfetch')).toMatchObject({ name: 'web', known: true });
    expect(toCanonicalTool('copilot', 'playwright/click')).toMatchObject({
      name: 'mcp:playwright:click',
      known: true,
    });
    expect(fromCanonicalTool('copilot', 'mcp:github:get_issue')).toMatchObject({
      name: 'github/get_issue',
      known: true,
    });

    expect(toCanonicalEvent('copilot', 'userPromptSubmitted')).toBe('userPromptSubmit');
    expect(toCanonicalEvent('copilot', 'agentStop')).toBe('stop');
    expect(toCanonicalEvent('copilot', 'postToolUseFailure')).toBe('other:postToolUseFailure');
    expect(fromCanonicalEvent('copilot', 'userPromptSubmit')).toBe('userPromptSubmitted');
    expect(fromCanonicalEvent('copilot', 'stop')).toBe('agentStop');
    expect(fromCanonicalEvent('copilot', 'fileSave')).toBeUndefined();
  });

  it('normalizes ${input:name} prompt placeholders and falls back for unsupported tokens', () => {
    expect(copilotPromptPlaceholders.toCanonical('Use ${input:focus} for ${input:scope:src/app}')).toBe(
      'Use {{INPUT:focus}} for {{INPUT:scope}}',
    );
    const back = copilotPromptPlaceholders.fromCanonical('Use {{INPUT:focus}} with {{ARGS}} and {{FILE:a.ts}}');
    expect(back.text).toBe("Use ${input:focus} with the user's arguments and the contents of `a.ts`");
    expect(back.diagnostics).toHaveLength(2);
    expect(back.diagnostics.every((d) => d.code === 'lossy')).toBe(true);
  });
});

describe('copilot adapter — read', () => {
  it('reads instructions and rules with activation modes, globs and extras', async () => {
    const b = await readFixture('copilot');
    expect(b.instructions.map((i) => i.name)).toEqual(['github-copilot-instructions-md', 'packages-api-agents-md']);
    expect(b.instructions.map((i) => i.dir)).toEqual(['', 'packages/api']);
    expect(b.instructions[0]?.body).toContain('Use semicolons at the end of each statement.');

    expect(b.rules.map((r) => r.name)).toEqual([
      'frontend-react',
      'manual-checklist',
      'python-tests',
      'rpc-conventions',
    ]);
    const [frontend, manual, pythonTests, rpc] = b.rules;
    expect(frontend).toMatchObject({
      activation: 'glob',
      globs: ['src/components/**/*.tsx', 'packages/ui/**/*.tsx'],
      description: 'React component conventions',
    });
    expect(frontend?.extra?.['copilot']?.frontmatter).toEqual({ name: 'React Components' });
    expect(manual).toMatchObject({ activation: 'manual' });
    expect(manual?.description).toBeUndefined();
    expect(pythonTests).toMatchObject({ activation: 'glob', globs: ['tests/**/*.py'] });
    expect(pythonTests?.extra?.['copilot']?.frontmatter).toEqual({ excludeAgent: 'code-review' });
    expect(rpc).toMatchObject({
      activation: 'model',
      description: 'RPC service conventions and patterns for the backend',
    });
  });

  it('reads skills, prompt-file commands and agents (including legacy .chatmode.md)', async () => {
    const b = await readFixture('copilot');
    expect(b.skills.map((s) => s.name)).toEqual(['deploy', 'release-notes']);
    const deploy = b.skills[0]!;
    expect(deploy).toMatchObject({
      disableModelInvocation: true,
      allowedTools: ['bash', 'read'],
      license: 'Apache-2.0',
    });
    expect(deploy.files.map((f) => f.path)).toEqual(['references/runbook.md', 'scripts/deploy.sh']);
    expect(deploy.extra?.['copilot']?.frontmatter).toMatchObject({
      'argument-hint': '[environment]',
      'user-invocable': true,
      context: 'fork',
    });

    expect(b.commands.map((c) => c.name)).toEqual(['release-notes', 'review-api-security']);
    const release = b.commands[0]!;
    expect(release).toMatchObject({
      description: 'Generate release notes for a version',
      argumentHint: '[version]',
      agent: 'agent',
      model: 'gpt-5',
      allowedTools: ['read', 'grep'],
    });
    expect(release.body).toContain('{{INPUT:version}}');
    expect(release.body).toContain('${selection}');
    const review = b.commands[1]!;
    expect(review.argumentHint).toBe('[API folder or file]');
    expect(review.body).toContain('{{INPUT:scope}}');
    expect(review.body).toContain('{{INPUT:focus}}');
    expect(
      b.diagnostics.some((d) => d.code === 'lossy' && d.item === 'review-api-security' && d.message.includes('placeholder')),
    ).toBe(true);

    expect(b.agents.map((a) => a.name)).toEqual(['legacy-helper', 'local-coder', 'reviewer']);
    const [legacy, local, reviewer] = b.agents;
    expect(legacy?.tools).toEqual(['read', 'grep']);
    expect(b.diagnostics.some((d) => d.code === 'lossy' && d.item === 'legacy-helper' && d.message.includes('chatmode'))).toBe(true);
    expect(local).toMatchObject({
      tools: ['read', 'grep', 'glob', 'edit', 'bash'],
      model: 'LOCAL-PROVIDER/LOCAL-MODEL',
    });
    expect(local?.extra?.['copilot']?.frontmatter).toMatchObject({
      name: 'local-coder',
      'model-policy': 'required',
      'strict-tools-list': true,
      'include-custom-instructions': true,
    });
    expect(reviewer?.extra?.['copilot']?.frontmatter).toEqual({
      name: 'Reviewer',
      'disable-model-invocation': true,
    });
  });

  it('reads portable .mcp.json and .github/hooks/*.json with extras', async () => {
    const b = await readFixture('copilot');
    expect(b.mcpServers.map((s) => s.name)).toEqual(['context7', 'local-tools', 'memory']);
    const context7 = b.mcpServers[0]!;
    expect(context7).toMatchObject({
      transport: 'http',
      url: 'https://mcp.context7.com/mcp',
      headers: { CONTEXT7_API_KEY: 'super-secret-header-token' },
    });
    expect(context7.extra?.['copilot']).toEqual({ oauthClientId: 'context7-client-id' });
    const local = b.mcpServers[1]!;
    expect(local).toMatchObject({
      transport: 'stdio',
      command: 'node',
      args: ['scripts/mcp-server.js', '--port', '3000'],
      env: { API_KEY: 'super-secret-env-value', CACHE_DIR: '/tmp/cache' },
      includeTools: ['list_files', 'read_file'],
    });
    expect(local.extra).toBeUndefined();
    expect(b.mcpServers[2]?.includeTools).toBeUndefined();

    expect(b.hooks.map((h) => h.event)).toEqual([
      'sessionEnd',
      'notification',
      'other:postToolUseFailure',
      'preToolUse',
      'preToolUse',
      'sessionStart',
    ]);
    const sessionEnd = b.hooks[0]!;
    expect(sessionEnd).toMatchObject({
      event: 'sessionEnd',
      type: 'command',
      command: 'node .github/hooks/audit-end.cjs',
      timeoutMs: 5000,
    });
    expect(sessionEnd.extra?.['copilot']?.file).toBe('.github/hooks/audit.json');
    expect(b.extra?.['copilot']?.hooksFiles).toEqual({
      '.github/hooks/audit.json': { disableAllHooks: false },
    });
    const notify = b.hooks.find((h) => h.event === 'notification')!;
    expect(notify).toMatchObject({
      matcher: 'permission_prompt',
      type: 'http',
      url: 'https://hooks.example.com/copilot/notify',
      timeoutMs: 8000,
    });
    expect(notify.extra?.['copilot']).toMatchObject({
      headers: { Authorization: 'Bearer hook-secret-token' },
      allowedEnvVars: ['GITHUB_TOKEN'],
    });
    const failure = b.hooks.find((h) => h.event === 'other:postToolUseFailure')!;
    expect(failure).toMatchObject({ type: 'command', command: 'echo recover', timeoutMs: 15000 });
    expect(failure.extra?.['copilot']).toMatchObject({ env: { HOOK_DEBUG: '1' } });
    const pre = b.hooks.filter((h) => h.event === 'preToolUse');
    expect(pre[0]).toMatchObject({ type: 'command', command: 'node .github/hooks/check-tool.cjs', timeoutMs: 10000 });
    expect(pre[1]).toMatchObject({ matcher: 'edit|bash', command: 'python scripts/guard.py', timeoutMs: 5000 });
    const start = b.hooks.find((h) => h.event === 'sessionStart')!;
    expect(start).toMatchObject({
      type: 'prompt',
      prompt: 'Summarize repository conventions relevant to the current task.',
    });
  });

  it('tolerates malformed files and emits parse-error warnings without throwing', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.github', 'agents'), { recursive: true });
      await fs.mkdir(path.join(dir, '.github', 'instructions'), { recursive: true });
      await fs.mkdir(path.join(dir, '.github', 'hooks'), { recursive: true });
      await fs.writeFile(path.join(dir, '.github', 'agents', 'nodesc.agent.md'), '---\nname: nodesc\n---\nBody\n');
      await fs.writeFile(path.join(dir, '.github', 'agents', 'broken.agent.md'), '---\ndescription: [oops\n---\nBody\n');
      await fs.writeFile(
        path.join(dir, '.github', 'instructions', 'bad.instructions.md'),
        '---\napplyTo: [unclosed\n---\nBody\n',
      );
      await fs.writeFile(path.join(dir, '.mcp.json'), '{ "mcpServers": { "bad": ');
      await fs.writeFile(path.join(dir, '.github', 'hooks', 'bad.json'), '{ "version": 1, "hooks": ');
      await fs.writeFile(
        path.join(dir, '.github', 'hooks', 'v2.json'),
        JSON.stringify({ version: 2, hooks: { preToolUse: [{ type: 'command', command: 'echo x' }] } }),
      );
      const b = await copilotAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.diagnostics.some((d) => d.code === 'parse-error')).toBe(true);
      expect(b.diagnostics.every((d) => d.level === 'warn')).toBe(true);
      expect(b.agents).toEqual([]);
      expect(b.mcpServers).toEqual([]);
      expect(b.hooks).toEqual([]);
      // invalid frontmatter rule is still read as a manual rule
      expect(b.rules.map((r) => r.name)).toEqual(['bad']);
      expect(b.rules[0]?.activation).toBe('manual');
    } finally {
      await removeDir(dir);
    }
  });

  it('reads .vscode/mcp.json servers as input and maps prompt inputs to env references', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '.vscode'), { recursive: true });
      await fs.writeFile(
        path.join(dir, '.vscode', 'mcp.json'),
        JSON.stringify({
          inputs: [{ type: 'promptString', id: 'api-key', description: 'API key', password: true }],
          servers: {
            local: {
              type: 'stdio',
              command: 'node',
              args: ['srv.js'],
              env: { API_KEY: '${input:api-key}' },
              cwd: '${workspaceFolder}',
              envFile: '.env',
            },
            remote: {
              type: 'http',
              url: 'https://example.com/mcp',
              headers: { Authorization: 'Bearer ${env:TOKEN}' },
            },
          },
        }),
      );
      await fs.writeFile(path.join(dir, 'CLAUDE.md'), 'Root Claude instructions\n');
      const b = await copilotAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.mcpServers.map((s) => s.name)).toEqual(['local', 'remote']);
      const local = b.mcpServers[0]!;
      expect(local.env).toEqual({ API_KEY: '${API_KEY}' });
      expect(local.cwd).toBe('${workspaceFolder}');
      const remote = b.mcpServers[1]!;
      expect(remote.headers).toEqual({ Authorization: 'Bearer ${TOKEN}' });
      expect(b.diagnostics.some((d) => d.code === 'lossy' && d.field === 'inputs' && d.message.includes('inputs'))).toBe(true);
      expect(b.diagnostics.some((d) => d.code === 'lossy' && d.field === 'envFile' && d.message.includes('envFile'))).toBe(true);
      expect(b.diagnostics.some((d) => d.code === 'lossy' && d.item === 'local' && d.message.includes('${input:...}'))).toBe(true);

      expect(b.instructions).toHaveLength(1);
      expect(b.instructions[0]?.name).toBe('claude-md');
      expect(b.instructions[0]?.extra?.['copilot']).toEqual({ file: 'CLAUDE.md' });
      const plan = copilotAdapter.plan(b, { kinds: ALL });
      expect(plan.files.some((f) => f.path === 'CLAUDE.md')).toBe(true);
    } finally {
      await removeDir(dir);
    }
  });

  it('reads user scope from ~/.copilot layout and plans the user paths back', async () => {
    const home = await makeTempDir();
    try {
      await fs.mkdir(path.join(home, '.copilot', 'instructions'), { recursive: true });
      await fs.mkdir(path.join(home, '.copilot', 'skills', 'global-skill'), { recursive: true });
      await fs.mkdir(path.join(home, '.copilot', 'agents'), { recursive: true });
      await fs.mkdir(path.join(home, '.copilot', 'hooks'), { recursive: true });
      await fs.writeFile(path.join(home, '.copilot', 'copilot-instructions.md'), 'Global Copilot instructions\n');
      await fs.writeFile(
        path.join(home, '.copilot', 'instructions', 'user-rule.instructions.md'),
        '---\napplyTo: "**/*.ts"\n---\nUse strict TypeScript.\n',
      );
      await fs.writeFile(
        path.join(home, '.copilot', 'skills', 'global-skill', 'SKILL.md'),
        '---\nname: global-skill\ndescription: Global skill\n---\nDo global things.\n',
      );
      await fs.writeFile(
        path.join(home, '.copilot', 'agents', 'helper.agent.md'),
        '---\ndescription: Helper agent\n---\nHelp with global tasks.\n',
      );
      await fs.writeFile(
        path.join(home, '.copilot', 'mcp-config.json'),
        JSON.stringify({ mcpServers: { global: { type: 'stdio', command: 'node' } } }),
      );
      await fs.writeFile(
        path.join(home, '.copilot', 'hooks', 'user-hooks.json'),
        JSON.stringify({ version: 1, hooks: { sessionStart: [{ type: 'command', command: 'echo hi' }] } }),
      );
      const detail = await readHarnessDetailed('copilot', { src: home, scope: 'user' });
      const b = detail.bundle;
      expect(b.instructions[0]).toMatchObject({ scope: 'user', sourcePath: '.copilot/copilot-instructions.md' });
      expect(b.rules[0]).toMatchObject({ scope: 'user', activation: 'glob', globs: ['**/*.ts'] });
      expect(b.skills[0]).toMatchObject({ scope: 'user', name: 'global-skill' });
      expect(b.agents[0]).toMatchObject({ scope: 'user', name: 'helper' });
      expect(b.mcpServers[0]).toMatchObject({ scope: 'user', name: 'global' });
      expect(b.hooks[0]).toMatchObject({ scope: 'user', event: 'sessionStart', command: 'echo hi' });

      const plan = copilotAdapter.plan(b, { kinds: ALL });
      const paths = plan.files.map((f) => f.path).sort();
      expect(paths).toEqual([
        '.copilot/agents/helper.agent.md',
        '.copilot/copilot-instructions.md',
        '.copilot/hooks/user-hooks.json',
        '.copilot/instructions/user-rule.instructions.md',
        '.copilot/mcp-config.json',
        '.copilot/skills/global-skill/SKILL.md',
      ].sort());
    } finally {
      await removeDir(home);
    }
  });

  it('detects Copilot projects', async () => {
    expect(await copilotAdapter.detect(fixtureDir('copilot'))).toBe(true);
    expect(await copilotAdapter.detect(fixtureDir('cursor'))).toBe(false);
    expect(await copilotAdapter.detect(fixtureDir('claude-code'))).toBe(false);
  });
});

describe('copilot adapter — plan', () => {
  it('writes the fixture back with Copilot layout (--legacy-prompts), restored extras and warning diagnostics', async () => {
    const b = await readFixture('copilot');
    const out = await makeTempDir();
    try {
      const plan = copilotAdapter.plan(b, { kinds: ALL, options: { copilot: { legacyPrompts: true } } });
      expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
      expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'commands' && d.item === 'release-notes')).toBe(true);
      expect(plan.diagnostics.some((d) => d.code === 'model' && d.kind === 'commands' && d.item === 'release-notes')).toBe(true);
      expect(plan.diagnostics.some((d) => d.code === 'model' && d.kind === 'agents' && d.item === 'local-coder')).toBe(true);

      const paths = plan.files.map((f) => f.path).sort();
      expect(paths).toContain('.github/copilot-instructions.md');
      expect(paths).toContain('packages/api/AGENTS.md');
      expect(paths).toContain('.github/instructions/python-tests.instructions.md');
      expect(paths).toContain('.github/instructions/rpc-conventions.instructions.md');
      expect(paths).toContain('.github/skills/deploy/SKILL.md');
      expect(paths).toContain('.github/skills/deploy/scripts/deploy.sh');
      expect(paths).toContain('.github/prompts/release-notes.prompt.md');
      expect(paths).toContain('.github/agents/legacy-helper.agent.md');
      expect(paths).toContain('.github/agents/reviewer.agent.md');
      expect(paths).toContain('.mcp.json');
      expect(paths).toContain('.github/hooks/guard.json');
      expect(paths).toContain('.github/hooks/audit.json');

      await writePlan(out, plan.files);
      const deploy = parseFrontmatter(
        await fs.readFile(path.join(out, '.github', 'skills', 'deploy', 'SKILL.md'), 'utf8'),
      );
      expect(deploy.data).toMatchObject({
        name: 'deploy',
        'disable-model-invocation': true,
        'allowed-tools': 'execute read',
        'argument-hint': '[environment]',
        'user-invocable': true,
        context: 'fork',
        license: 'Apache-2.0',
      });
      const reviewPrompt = parseFrontmatter(
        await fs.readFile(path.join(out, '.github', 'prompts', 'review-api-security.prompt.md'), 'utf8'),
      );
      expect(reviewPrompt.data).toMatchObject({
        name: 'review-api-security',
        'argument-hint': '[API folder or file]',
        agent: 'agent',
      });
      expect(reviewPrompt.body).toContain('${input:scope}');
      const mcp = JSON.parse(await fs.readFile(path.join(out, '.mcp.json'), 'utf8'));
      expect(mcp.mcpServers['context7']).toMatchObject({
        type: 'http',
        oauthClientId: 'context7-client-id',
        tools: ['*'],
      });
      expect(mcp.mcpServers['context7'].headers.CONTEXT7_API_KEY).toBe('super-secret-header-token');
      expect(mcp.mcpServers['local-tools']).toMatchObject({
        type: 'stdio',
        tools: ['list_files', 'read_file'],
      });
      expect(mcp.mcpServers['local-tools'].env.API_KEY).toBe('super-secret-env-value');
      expect(mcp.mcpServers['memory'].tools).toEqual(['*']);
      const guard = JSON.parse(await fs.readFile(path.join(out, '.github', 'hooks', 'guard.json'), 'utf8'));
      expect(guard.version).toBe(1);
      expect(guard.hooks.preToolUse[0]).toMatchObject({
        type: 'command',
        command: 'node .github/hooks/check-tool.cjs',
        timeoutSec: 10,
      });
      // Hook matchers use Copilot's runtime tool names (edit/apply_patch, bash/powershell),
      // not the custom-agent aliases (execute/read) used in agent `tools` lists.
      expect(guard.hooks.preToolUse[1].matcher).toBe('edit|apply_patch|bash|powershell');
      expect(guard.hooks.notification[0]).toMatchObject({
        type: 'http',
        headers: { Authorization: 'Bearer hook-secret-token' },
        allowedEnvVars: ['GITHUB_TOKEN'],
        timeoutSec: 8,
      });
      const audit = JSON.parse(await fs.readFile(path.join(out, '.github', 'hooks', 'audit.json'), 'utf8'));
      expect(audit.disableAllHooks).toBe(false);
    } finally {
      await removeDir(out);
    }
  });

  it('converts Copilot prompt-file commands to manual-only skills by default', async () => {
    const b = await readFixture('copilot');
    const plan = copilotAdapter.plan(b, { kinds: ALL });
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    const paths = plan.files.map((f) => f.path);
    expect(paths).toContain('.github/skills/review-api-security/SKILL.md');
    expect(paths.some((p) => p.startsWith('.github/prompts/'))).toBe(false);

    const review = parseFrontmatter(
      plan.files.find((f) => f.path === '.github/skills/review-api-security/SKILL.md')!.content as string,
    );
    expect(review.data).toMatchObject({
      name: 'review-api-security',
      description: 'Review a REST API implementation for common security risks',
      'argument-hint': '[API folder or file]',
      'disable-model-invocation': true,
    });
    expect(review.body).toContain('Review the REST API implementation in the scope input identified by the focus input');
    expect(plan.diagnostics.some((d) => d.code === 'approximated' && d.kind === 'commands' && d.item === 'review-api-security')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'commands' && d.item === 'review-api-security')).toBe(true);

    // release-notes command collides with the existing release-notes skill and must not overwrite it.
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'commands' && d.item === 'release-notes' && d.message.includes('already planned'))).toBe(true);
    const existing = parseFrontmatter(
      plan.files.find((f) => f.path === '.github/skills/release-notes/SKILL.md')!.content as string,
    );
    expect(existing.data.description).toBe('Draft release notes from the merged pull requests and verify the changelog.');
  });

  it('converts Claude Code command fields with loss diagnostics when targeting Copilot skills', async () => {
    const claude = await readFixture('claude-code');
    const plan = copilotAdapter.plan(claude, { kinds: ['commands'] });
    expect(plan.files.map((f) => f.path)).toEqual([
      '.github/skills/frontend-component/SKILL.md',
      '.github/skills/review/SKILL.md',
    ]);
    const skill = parseFrontmatter(
      plan.files.find((f) => f.path === '.github/skills/review/SKILL.md')!.content as string,
    );
    expect(skill.data).toMatchObject({
      name: 'review',
      'disable-model-invocation': true,
      'argument-hint': '[focus]',
    });
    expect(skill.body).toContain("Review the user's arguments with focus on argument 1.");
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'commands' && d.message.includes('disable-model-invocation'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'commands' && d.message.includes('tools selection'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'model' && d.kind === 'commands' && d.item === 'review')).toBe(true);
  });

  it('converts Claude Code artifacts into Copilot formats with fallbacks and diagnostics', async () => {
    const claude = await readFixture('claude-code');
    const plan = copilotAdapter.plan(claude, { kinds: ALL });
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);

    expect(plan.files.some((f) => f.path === '.github/copilot-instructions.md')).toBe(true);
    const rootInstr = plan.files.find((f) => f.path === '.github/copilot-instructions.md')!;
    expect(rootInstr.content as string).toContain('Prefer early returns over nested conditionals.');
    expect(plan.diagnostics.some((d) => d.code === 'approximated' && d.kind === 'rules' && d.item === 'style')).toBe(true);
    const apiRule = parseFrontmatter(
      plan.files.find((f) => f.path === '.github/instructions/api.instructions.md')!.content as string,
    );
    expect(apiRule.data.applyTo).toBe('src/api/**/*.ts, src/api/**/*.tsx');

    const deploy = parseFrontmatter(
      plan.files.find((f) => f.path === '.github/skills/deploy/SKILL.md')!.content as string,
    );
    // Patterns are not documented for this space-separated list (github-copilot.md:168) and unknown names are
    // ignored, so `execute(git status)` approved nothing; `execute` alone would approve every command.
    expect(deploy.data['allowed-tools']).toBe('read');
    expect(plan.diagnostics.filter((d) => d.item === 'deploy' && d.field === 'allowedTools')).toHaveLength(2);
    expect(deploy.data['disable-model-invocation']).toBe(true);
    expect(deploy.body).toContain('Deploy the user\'s arguments');
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'skills' && d.item === 'deploy')).toBe(true);

    const skillCmd = parseFrontmatter(
      plan.files.find((f) => f.path === '.github/skills/review/SKILL.md')!.content as string,
    );
    expect(skillCmd.data['argument-hint']).toBe('[focus]');
    expect(skillCmd.data['disable-model-invocation']).toBe(true);
    expect(skillCmd.data.tools).toBeUndefined();
    expect(skillCmd.body).toContain("Review the user's arguments with focus on argument 1.");
    expect(skillCmd.body).toContain('the output of `git diff --stat`');
    expect(plan.diagnostics.some((d) => d.code === 'approximated' && d.kind === 'commands' && d.item === 'review')).toBe(true);

    const agent = parseFrontmatter(
      plan.files.find((f) => f.path === '.github/agents/code-reviewer.agent.md')!.content as string,
    );
    expect(agent.data.description).toBe('Reviews code for quality and best practices');
    expect(agent.data.tools).toEqual(['read', 'glob', 'grep', 'execute']);
    expect(agent.data.model).toBe('sonnet');

    const mcp = JSON.parse(plan.files.find((f) => f.path === '.mcp.json')!.content as string);
    expect(mcp.mcpServers['local-tools'].env.API_KEY).toBe('super-secret-env-value');
    expect(mcp.mcpServers['api-server'].headers.Authorization).toBe('Bearer super-secret-header-token');
    expect(mcp.mcpServers['sse-server']).toBeUndefined();
    expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'mcp' && d.item === 'sse-server')).toBe(true);

    const hooks = JSON.parse(plan.files.find((f) => f.path === '.github/hooks/hooks.json')!.content as string);
    expect(hooks.version).toBe(1);
    expect(hooks.hooks.postToolUse[0].command).toBe('.claude/hooks/lint.sh');
    // Copilot only supports prompt hooks on sessionStart; a prompt hook on any
    // other event must be dropped with a diagnostic instead of emitted inert.
    expect(hooks.hooks.userPromptSubmitted).toBeUndefined();
    expect(
      plan.diagnostics.some(
        (d) => d.code === 'dropped' && d.kind === 'hooks' && d.message.includes("only on 'sessionStart'"),
      ),
    ).toBe(true);
    expect(hooks.hooks.sessionStart[0].type).toBe('http');
    // Hook matchers use the runtime tool vocabulary (bash, not the agent alias execute).
    expect(hooks.hooks.postToolUse[0].matcher).toBe('edit|apply_patch|create');
    expect(hooks.hooks.preToolUse[0].matcher).toBe('bash|powershell');

    for (const rule of ['bash(npm run *)', 'read(./.env)', 'bash(git push *)', 'write(./secrets/**)']) {
      expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'permissions' && d.item === rule)).toBe(true);
    }
  });

  it('handles generic-bundle edge cases, user scope and secret preservation', async () => {
    const generic = {
      source: 'agents-md' as const,
      instructions: [
        { name: 'root', scope: 'project' as const, dir: '', body: '# Root\n' },
        { name: 'user', scope: 'user' as const, dir: '', body: 'User rules\n' },
      ],
      rules: [
        { name: 'always-rule', scope: 'project' as const, description: 'Always rule', activation: 'always' as const, body: 'Always do this.' },
        { name: 'glob-rule', scope: 'project' as const, activation: 'glob' as const, globs: ['src/**/*.ts'], body: 'Glob rule.' },
        { name: 'model-rule', scope: 'project' as const, activation: 'model' as const, body: 'Model rule.' },
        {
          name: 'manual-rule',
          scope: 'project' as const,
          description: 'Manual description',
          activation: 'manual' as const,
          body: 'Manual rule.',
        },
      ],
      skills: [
        {
          name: 'My Skill',
          scope: 'project' as const,
          description: 'Does things',
          body: 'Deploy {{INPUT:env}} with {{ARGS}}',
          files: [
            { path: '../evil.txt', content: new Uint8Array([1]) },
            { path: 'scripts/run.sh', content: new TextEncoder().encode('echo ok\n') },
          ],
          allowedTools: ['read', 'list'],
          compatibility: 'Node 24',
          metadata: { owner: 'team' },
        },
      ],
      commands: [
        {
          name: 'ship',
          scope: 'project' as const,
          description: 'Ship it',
          body: 'Ship {{ARGS}} to {{FILE:plan.md}}',
          argumentHint: '[env]',
          model: 'opus',
          agent: 'deployer',
          allowedTools: ['bash(npm run *)'],
        },
      ],
      agents: [
        {
          name: 'readonly-agent',
          scope: 'project' as const,
          description: 'Reads only',
          body: 'Read things.',
          disallowedTools: ['bash', 'edit', 'write'],
        },
        {
          name: 'tool-agent',
          scope: 'project' as const,
          description: 'Uses tools',
          body: 'Do things.',
          tools: ['read', 'todo'],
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
          name: 'project-stdio',
          scope: 'project' as const,
          transport: 'stdio' as const,
          command: 'node',
          args: ['${env:HOME}/srv.js'],
          env: { API_KEY: 'project-secret' },
          cwd: '/srv',
          timeoutMs: 5000,
          includeTools: ['a'],
        },
        {
          name: 'project-sse',
          scope: 'project' as const,
          transport: 'sse' as const,
          url: 'https://example.com/sse',
        },
        {
          name: 'user-http',
          scope: 'user' as const,
          transport: 'http' as const,
          url: 'https://example.com/mcp',
          headers: { Authorization: 'Bearer user-secret-header' },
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
      ],
      permissions: { allow: ['read(./x)'], ask: [], deny: ['bash(curl *)'] },
      diagnostics: [],
    };
    const plan = copilotAdapter.plan(generic, { kinds: ALL });
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    const paths = plan.files.map((f) => f.path);
    expect(paths).toContain('.github/copilot-instructions.md');
    expect(paths).toContain('.copilot/copilot-instructions.md');
    expect(paths).toContain('.github/instructions/glob-rule.instructions.md');
    expect(paths).toContain('.github/instructions/model-rule.instructions.md');
    expect(paths).toContain('.github/instructions/manual-rule.instructions.md');
    expect(paths).toContain('.github/skills/my-skill/SKILL.md');
    expect(paths).toContain('.github/skills/my-skill/scripts/run.sh');
    expect(paths).toContain('.github/skills/ship/SKILL.md');
    expect(paths.some((p) => p.startsWith('.github/prompts/'))).toBe(false);
    expect(paths).toContain('.github/agents/readonly-agent.agent.md');
    expect(paths).toContain('.github/agents/tool-agent.agent.md');
    expect(paths).toContain('.mcp.json');
    expect(paths).toContain('.copilot/mcp-config.json');
    expect(paths).toContain('.github/hooks/hooks.json');

    const root = plan.files.find((f) => f.path === '.github/copilot-instructions.md')!;
    expect(root.content as string).toContain('Always rule');
    expect(root.content as string).toContain('Always do this.');

    const modelRule = parseFrontmatter(
      plan.files.find((f) => f.path === '.github/instructions/model-rule.instructions.md')!.content as string,
    );
    expect(modelRule.data.description).toBe('model-rule');
    const manualRule = parseFrontmatter(
      plan.files.find((f) => f.path === '.github/instructions/manual-rule.instructions.md')!.content as string,
    );
    expect(manualRule.data).toEqual({});

    const skill = parseFrontmatter(
      plan.files.find((f) => f.path === '.github/skills/my-skill/SKILL.md')!.content as string,
    );
    expect(skill.data['allowed-tools']).toBe('read list');
    expect(skill.body).toContain('Deploy the env input with the user\'s arguments');
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'skills' && d.item === 'My Skill')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'skills' && d.message.includes('list'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'skills' && d.field === 'compatibility' && d.message.includes('compatibility'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'skills' && d.field === 'metadata' && d.message.includes('metadata'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'skills' && d.field === 'files' && d.message.includes('unsafe path'))).toBe(true);

    const shipSkill = parseFrontmatter(
      plan.files.find((f) => f.path === '.github/skills/ship/SKILL.md')!.content as string,
    );
    expect(shipSkill.data).toMatchObject({
      name: 'ship',
      description: 'Ship it',
      'argument-hint': '[env]',
      'disable-model-invocation': true,
    });
    expect(shipSkill.data.agent).toBeUndefined();
    expect(shipSkill.data.model).toBeUndefined();
    expect(shipSkill.body).toContain("Ship the user's arguments to the contents of `plan.md`");
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'commands' && d.item === 'ship' && d.message.includes('agent'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'model' && d.kind === 'commands' && d.item === 'ship')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'commands' && d.item === 'ship' && d.message.includes('tools selection'))).toBe(true);

    const readonlyAgent = parseFrontmatter(
      plan.files.find((f) => f.path === '.github/agents/readonly-agent.agent.md')!.content as string,
    );
    expect(readonlyAgent.data.tools).toEqual(['read', 'search']);
    const toolAgent = parseFrontmatter(
      plan.files.find((f) => f.path === '.github/agents/tool-agent.agent.md')!.content as string,
    );
    expect(toolAgent.data.tools).toEqual(['read', 'todo']);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'agents' && d.item === 'tool-agent' && d.message.includes('mode'))).toBe(true);

    const projectMcp = JSON.parse(plan.files.find((f) => f.path === '.mcp.json')!.content as string);
    expect(projectMcp.mcpServers['project-stdio']).toMatchObject({
      type: 'stdio',
      tools: ['a'],
    });
    expect(projectMcp.mcpServers['project-stdio'].args).toEqual(['${HOME}/srv.js']);
    expect(projectMcp.mcpServers['project-stdio'].env.API_KEY).toBe('project-secret');
    expect(projectMcp.mcpServers['project-stdio'].cwd).toBeUndefined();
    expect(projectMcp.mcpServers['project-sse']).toBeUndefined();
    const userMcp = JSON.parse(plan.files.find((f) => f.path === '.copilot/mcp-config.json')!.content as string);
    expect(userMcp.mcpServers['user-http'].headers.Authorization).toBe('Bearer user-secret-header');
    expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'mcp' && d.item === 'project-sse')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'mcp' && d.field === 'cwd' && d.message.includes('cwd'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'mcp' && d.field === 'timeoutMs' && d.message.includes('timeoutMs'))).toBe(true);
    // A disabled server must not come out enabled: it is left out.
    expect(plan.diagnostics.filter((d) => d.kind === 'mcp' && d.item === 'switched-off')).toEqual([
      expect.objectContaining({ level: 'warn', code: 'dropped', message: expect.stringContaining('enabled:false') }),
    ]);
    expect(plan.files.some((f) => typeof f.content === 'string' && f.content.includes('switched-off'))).toBe(false);

    const hooks = JSON.parse(plan.files.find((f) => f.path === '.github/hooks/hooks.json')!.content as string);
    expect(hooks.hooks.preToolUse[0]).toMatchObject({
      type: 'command',
      command: 'echo pre',
      timeoutSec: 1.5,
      matcher: 'bash|powershell',
    });
    expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'hooks' && d.message.includes('fileSave'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'permissions' && d.item === 'read(./x)')).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'dropped' && d.kind === 'permissions' && d.item === 'bash(curl *)')).toBe(true);

    const serializedDiagnostics = JSON.stringify(plan.diagnostics);
    expect(serializedDiagnostics).not.toContain('project-secret');
    expect(serializedDiagnostics).not.toContain('user-secret-header');
  });

  it('maps Cursor auth/oauthClientId and readonly when converting Cursor fixtures', async () => {
    const cursor = await readFixture('cursor');
    const plan = copilotAdapter.plan(cursor, { kinds: ALL });
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    const mcp = JSON.parse(plan.files.find((f) => f.path === '.mcp.json')!.content as string);
    expect(mcp.mcpServers.docs.oauthClientId).toBe('${env:MCP_CLIENT_ID}');
    expect(mcp.mcpServers['local-tools'].env.API_KEY).toBe('${API_KEY}');
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'mcp' && d.message.includes('CLIENT_SECRET'))).toBe(true);
    const agent = parseFrontmatter(
      plan.files.find((f) => f.path === '.github/agents/security-auditor.agent.md')!.content as string,
    );
    expect(agent.data.tools).toEqual(['read', 'search']);
    const skill = parseFrontmatter(
      plan.files.find((f) => f.path === '.github/skills/react-patterns/SKILL.md')!.content as string,
    );
    expect(skill.data.metadata).toBeUndefined();
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.kind === 'skills' && d.item === 'react-patterns' && d.field === 'metadata')).toBe(true);
  });
});
