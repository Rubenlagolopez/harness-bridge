import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentsMdAdapter, parseFrontmatter } from '../../../src/index.js';
import { ALL, fixtureDir, makeTempDir, readFixture, removeDir, writePlan } from '../../helpers.js';

describe('agents-md adapter — read', () => {
  it('reads root and nested AGENTS.md instructions', async () => {
    const b = await readFixture('agents-md');
    expect(b.instructions.map((i) => i.name)).toEqual(['agents-md', 'packages-core-agents-md']);
    expect(b.instructions.map((i) => i.dir)).toEqual(['', 'packages/core']);
    expect(b.instructions[0]?.body).toContain('pnpm install');
    expect(b.instructions[1]?.body).toContain('Export public APIs');
    expect(b.diagnostics).toEqual([]);
  });

  it('reads Agent Skills with standard fields, allowed-tools and supporting files', async () => {
    const b = await readFixture('agents-md');
    expect(b.skills.map((s) => s.name)).toEqual(['code-review', 'pdf-processing']);
    const pdf = b.skills[1]!;
    expect(pdf.description).toContain('Extract PDF text');
    expect(pdf.license).toBe('Apache-2.0');
    expect(pdf.compatibility).toBe('Requires Python 3.14+ and uv');
    expect(pdf.metadata).toEqual({ author: 'example-org', version: '1.0' });
    expect(pdf.allowedTools).toEqual(['bash(git:*)', 'bash(jq:*)', 'read']);
    expect(pdf.body).toContain('scripts/extract.py');
    expect(pdf.files.map((f) => f.path)).toEqual([
      'assets/template.txt',
      'references/FORMS.md',
      'scripts/extract.py',
    ]);
    expect(Buffer.from(pdf.files[2]!.content).toString('utf8')).toContain('Extract text from a PDF');

    const cr = b.skills[0]!;
    expect(cr.files.map((f) => f.path)).toEqual(['references/checklist.md']);
    expect(cr.license).toBeUndefined();
  });

  it('emits diagnostics for name mismatch, missing description and unknown frontmatter', async () => {
    const dir = await makeTempDir();
    try {
      const skillDir = path.join(dir, '.agents', 'skills', 'my-skill');
      await fs.mkdir(skillDir, { recursive: true });
      await fs.writeFile(
        path.join(skillDir, 'SKILL.md'),
        '---\nname: other-name\ndisable-model-invocation: true\n---\nBody only.\n',
      );
      const b = await agentsMdAdapter.read(dir, { scope: 'project', kinds: ALL });
      expect(b.skills).toHaveLength(1);
      const skill = b.skills[0]!;
      expect(skill.name).toBe('my-skill');
      expect(skill.description).toBe('');
      expect(skill.extra?.['agents-md']).toMatchObject({
        frontmatter: { 'disable-model-invocation': true },
        frontmatterName: 'other-name',
      });
      expect(b.diagnostics.some((d) => d.code === 'lossy' && d.message.includes('does not match directory'))).toBe(true);
      expect(b.diagnostics.some((d) => d.code === 'unverified' && d.message.includes('missing the required description'))).toBe(true);
    } finally {
      await removeDir(dir);
    }
  });

  it('detects AGENTS.md or .agents projects', async () => {
    expect(await agentsMdAdapter.detect(fixtureDir('agents-md'))).toBe(true);
    expect(await agentsMdAdapter.detect(fixtureDir('opencode'))).toBe(true); // has AGENTS.md
    const empty = await makeTempDir();
    try {
      expect(await agentsMdAdapter.detect(empty)).toBe(false);
    } finally {
      await removeDir(empty);
    }
  });
});

describe('agents-md adapter — plan', () => {
  it('writes AGENTS.md files and standard Agent Skills with supporting files', async () => {
    const b = await readFixture('agents-md');
    const out = await makeTempDir();
    try {
      const plan = agentsMdAdapter.plan(b, { kinds: ALL });
      expect(plan.diagnostics).toEqual([]);
      const paths = plan.files.map((f) => f.path).sort();
      expect(paths).toEqual([
        '.agents/skills/code-review/SKILL.md',
        '.agents/skills/code-review/references/checklist.md',
        '.agents/skills/pdf-processing/SKILL.md',
        '.agents/skills/pdf-processing/assets/template.txt',
        '.agents/skills/pdf-processing/references/FORMS.md',
        '.agents/skills/pdf-processing/scripts/extract.py',
        'AGENTS.md',
        'packages/core/AGENTS.md',
      ]);
      await writePlan(out, plan.files);
      const pdf = parseFrontmatter(await fs.readFile(path.join(out, '.agents/skills/pdf-processing/SKILL.md'), 'utf8'));
      expect(pdf.data).toMatchObject({
        name: 'pdf-processing',
        description: expect.stringContaining('Extract PDF text'),
        license: 'Apache-2.0',
        compatibility: 'Requires Python 3.14+ and uv',
        metadata: { author: 'example-org', version: '1.0' },
        'allowed-tools': 'Bash(git:*) Bash(jq:*) Read',
      });
      expect(pdf.body).toContain('scripts/extract.py');
    } finally {
      await removeDir(out);
    }
  });

  it('appends rules to AGENTS.md (nested for simple glob dirs) with approximated diagnostics', async () => {
    const claude = await readFixture('claude-code');
    const plan = agentsMdAdapter.plan(claude, { kinds: ['rules'] });
    const files = new Map(plan.files.map((f) => [f.path, f.content as string]));
    expect(files.get('src/api/AGENTS.md')).toContain('Applies to files matching `src/api/**/*.ts`, `src/api/**/*.tsx`.');
    expect(files.get('src/api/AGENTS.md')).toContain('# API Development Rules');
    expect(files.get('src/auth/AGENTS.md')).toContain('Applies to files matching `src/auth/**`.');
    expect(files.get('AGENTS.md')).toContain('Applies to files matching `tests/**`, `e2e/**`.');
    expect(files.get('AGENTS.md')).toContain('Always applies.');
    expect(files.get('AGENTS.md')).toContain('## style');
    expect(plan.diagnostics.filter((d) => d.code === 'approximated' && d.kind === 'rules')).toHaveLength(4);
  });

  it('converts commands to Agent Skills, with lossy placeholder fallback and dropped fields', async () => {
    const claude = await readFixture('claude-code');
    const plan = agentsMdAdapter.plan(claude, { kinds: ['commands'] });
    expect(plan.files.map((f) => f.path).sort()).toEqual([
      '.agents/skills/frontend-component/SKILL.md',
      '.agents/skills/review/SKILL.md',
    ]);
    const review = parseFrontmatter(plan.files.find((f) => f.path === '.agents/skills/review/SKILL.md')!.content as string);
    expect(review.data.name).toBe('review');
    expect(review.data.description).toBe('Review the current diff for bugs');
    expect(review.data['allowed-tools']).toBe('Bash(git diff *) Read Grep');
    expect(review.data['disable-model-invocation']).toBeUndefined();
    expect(review.body).toContain("Review the user's arguments with focus on argument 1.");
    expect(review.body).toContain('the output of `git diff --stat`');
    expect(review.body).toContain('the contents of `src/index.ts`');

    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.code === 'approximated' && d.item === 'review')).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'lossy' && d.message.includes('ARG'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.message.includes('argumentHint'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.kind === 'commands' && d.item === 'review' && d.code === 'model')).toBe(true);
  });

  it('drops agents, MCP, hooks and permissions with explicit diagnostics (never fabricates config)', async () => {
    const claude = await readFixture('claude-code');
    const plan = agentsMdAdapter.plan(claude, { kinds: ALL });
    expect(plan.diagnostics.some((d) => d.level === 'error')).toBe(false);
    // agents
    const agentDropNames = new Set(
      plan.diagnostics
        .filter((d) => d.kind === 'agents' && d.code === 'dropped' && d.message.includes('no equivalent'))
        .map((d) => d.item),
    );
    expect([...agentDropNames].sort()).toEqual(['code-reviewer', 'security-auditor']);
    // mcp (server-level drop diagnostics; per-field extras are also reported)
    const mcpDropNames = new Set(
      plan.diagnostics
        .filter((d) => d.kind === 'mcp' && d.code === 'dropped' && d.message.includes('no equivalent'))
        .map((d) => d.item),
    );
    expect([...mcpDropNames].sort()).toEqual(['api-server', 'local-tools', 'memory', 'sse-server']);
    // hooks
    expect(
      plan.diagnostics.filter(
        (d) => d.kind === 'hooks' && d.code === 'dropped' && d.message.includes('no equivalent'),
      ),
    ).toHaveLength(4);
    // every permission rule has a dropped diagnostic
    const rules = [
      ...claude.permissions!.allow,
      ...claude.permissions!.ask,
      ...claude.permissions!.deny,
    ];
    const permDiags = plan.diagnostics.filter((d) => d.kind === 'permissions' && d.code === 'dropped');
    for (const rule of rules) {
      expect(permDiags.some((d) => d.item === rule)).toBe(true);
    }
    // bundle-level settings extras are reported dropped too
    expect(plan.diagnostics.some((d) => d.kind === 'permissions' && d.message.includes('defaultMode'))).toBe(true);
    expect(plan.files.some((f) => f.path.endsWith('.json'))).toBe(false);
    expect(plan.files.some((f) => f.path.startsWith('.agents/skills/review/'))).toBe(true);
  });

  it('drops disableModelInvocation for skills with a diagnostic and normalizes invalid names', async () => {
    const bundle = {
      source: 'claude-code' as const,
      instructions: [],
      rules: [],
      skills: [
        {
          name: 'Deploy Skill',
          scope: 'project' as const,
          description: 'x'.repeat(1100),
          body: 'Body {{ARGS}}',
          files: [{ path: '../escape.txt', content: new Uint8Array([1]) }],
          disableModelInvocation: true,
          compatibility: 'c'.repeat(510),
        },
      ],
      commands: [],
      agents: [],
      mcpServers: [],
      hooks: [],
      diagnostics: [],
    };
    const plan = agentsMdAdapter.plan(bundle, { kinds: ['skills'] });
    const skillPath = '.agents/skills/deploy-skill/SKILL.md';
    const file = plan.files.find((f) => f.path === skillPath)!;
    expect(file).toBeDefined();
    const parsed = parseFrontmatter(file.content as string);
    expect((parsed.data.description as string).length).toBe(1024);
    expect((parsed.data.compatibility as string).length).toBe(500);
    expect(parsed.data['disable-model-invocation']).toBeUndefined();
    expect(parsed.body.trim()).toBe("Body the user's arguments");
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.field === 'disableModelInvocation' && d.message.includes('disableModelInvocation'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.message.includes('normalized'))).toBe(true);
    expect(plan.diagnostics.some((d) => d.code === 'lossy' && d.field === 'files' && d.message.includes('../escape.txt'))).toBe(true);
    expect(plan.files.some((f) => f.path.includes('escape'))).toBe(false);
  });

  it('supports scope user with an unverified-path diagnostic', async () => {
    const bundle = {
      source: 'claude-code' as const,
      instructions: [{ name: 'claude-claude-md', scope: 'user' as const, dir: '', body: 'User rules\n' }],
      rules: [],
      skills: [],
      commands: [],
      agents: [],
      mcpServers: [],
      hooks: [],
      diagnostics: [],
    };
    const plan = agentsMdAdapter.plan(bundle, { kinds: ['instructions'] });
    expect(plan.files).toEqual([{ path: 'AGENTS.md', content: 'User rules\n' }]);
    expect(plan.diagnostics.some((d) => d.code === 'unverified')).toBe(true);
  });
});
