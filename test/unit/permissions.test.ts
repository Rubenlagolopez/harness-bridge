/**
 * Permissions after a conversion: never allowed when the source did not allow
 * it, and never less protected without a warning.  `decide` reads the files of
 * both harnesses the way their documentation describes.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALL, makeTempDir, removeDir, writePlan } from '../helpers.js';
import { getAdapter, HARNESS_IDS, type AdapterOptions, type Bundle, type HarnessId, type Permissions } from '../../src/index.js';
import { globsFromRegex, rulesOverlap } from '../../src/adapters/permission-rules.js';
import { decide, type Decision, type Files, type Use } from '../permission-semantics.js';

const use = (tool: Use['tool'], ...values: string[]): Use[] => values.map((value) => ({ tool, value }));
const USES: Use[] = [
  ...use('bash', 'git', 'git status', 'git status --short', 'git stash', 'git push', 'git push origin main', 'git push --force', 'git log main', 'gitk'),
  ...use('bash', 'npm', 'npm run', 'npm run build', 'npm run test', 'npm run test -- -u', 'npm run tests', 'npm install', 'npm run x\nrm -rf /', 'NPM RUN build'),
  ...use('bash', 'rm', 'rm -rf', 'rm -rf /', 'rm  -rf /', 'rm -r', 'rmdir x', 'sudo rm -rf /', 'cargo build', 'cargo  test', 'cargo publish', 'ls'),
  ...(['read', 'edit', 'write', 'grep'] as const).flatMap((tool) => use(tool, 'src/a.ts', 'src/deep/b.ts', 'SRC/a.ts', '.env', 'config/.env', 'secrets/key', 'secrets/deep/key', 'config/x.json', 'README.md')),
  ...use('webfetch', 'https://example.com/', 'https://example.com', 'http://example.com/a?b=c', 'https://docs.example.com/x', 'https://EXAMPLE.com:8443/'),
  ...use('webfetch', 'https://example.com.evil.org/', 'https://evil.org/?example.com', 'https://notexample.com/', 'https://evil.org/.example.com/', 'https://example.com@evil.org/', 'https://evil.org/x.example.com/', 'https://evil.org\\@example.com/', 'https://user@example.com/'),
  ...use('websearch', 'x', 'y'),
  ...use('mcp', 'docs:search', 'docs:delete', 'other:search'),
];

const RANK: Record<Decision, number> = { allow: 0, default: 1, ask: 2, deny: 3 };
const label = ({ tool, value }: Use): string => `${tool} ${JSON.stringify(value)}`;

/** Editing and writing a file are one permission in most harnesses: both can put anything in it. */
const sourceDecision = (source: (u: Use) => Decision, u: Use): Decision => {
  if (u.tool !== 'edit' && u.tool !== 'write') return source(u);
  const both = (['edit', 'write'] as const).map((tool) => source({ ...u, tool }));
  return both.sort((a, b) => RANK[a] - RANK[b])[0]!;
};

interface Conversion {
  before: (u: Use) => Decision;
  after: (u: Use) => Decision;
  warnings: { item?: string; message: string }[];
}

function compare(name: string, { before, after, warnings }: Conversion): string[] {
  const problems: string[] = [];
  const weakened = warnings.some((d) => d.message.includes('weakens protection'));
  for (const u of USES) {
    // Codex compares words, the others the text of the command.
    if (name.startsWith('codex') && u.value.includes('  ')) continue;
    const [from, to] = [sourceDecision(before, u), after(u)];
    if (to === 'allow' && from !== 'allow') problems.push(`${name}: ${label(u)} is ${from} in the source and allowed after the conversion`);
    // A rule that is stricter than the default must stay, or be reported.
    else if (RANK[from] >= RANK.ask && RANK[to] < RANK[from] && !weakened) problems.push(`${name}: ${label(u)} is ${from} in the source, ${to} after the conversion, without a warning`);
  }
  return problems;
}

const planned = (id: HarnessId, bundle: Bundle, options?: AdapterOptions): { files: Files; warnings: Conversion['warnings'] } => {
  const plan = getAdapter(id).plan(bundle, { kinds: ALL, options });
  return {
    files: new Map(plan.files.map((f) => [f.path, String(f.content)])),
    warnings: plan.diagnostics.filter((d) => d.kind === 'permissions' && d.level === 'warn'),
  };
};

const TARGETS: { id: HarnessId; name: string; options?: AdapterOptions }[] = [
  ...HARNESS_IDS.map((id) => ({ id, name: id })),
  { id: 'opencode', name: 'opencode V2', options: { opencode: { configVersion: 2 } } },
];

/** Native permission files, with rules that overlap. */
const SOURCES: Partial<Record<HarnessId, Record<string, string>>> = {
  'claude-code': {
    '.mcp.json': JSON.stringify({ mcpServers: { docs: { type: 'stdio', command: 'x' } } }),
    '.claude/settings.json': JSON.stringify({
      permissions: {
        allow: ['Bash(git status)', 'Bash(git *)', 'Bash(npm run:*)', 'Bash(npm run test*)', 'Bash(ls)', 'Edit(src/**)', 'Read', 'Grep(src/**)', 'WebFetch(domain:example.com)', 'mcp__docs__*'],
        ask: ['Bash(git push *)', 'Edit(src/deep/**)'],
        deny: ['Bash(rm -rf *)', 'Bash(git push --force)', 'Read(./.env)', 'Read(secrets/**)', 'mcp__docs__delete', 'WebFetch(domain:evil.org)'],
      },
    }),
  },
  opencode: {
    'opencode.json': JSON.stringify({
      mcp: { docs: { type: 'local', command: ['x'] } },
      permission: {
        bash: { '*': 'ask', 'git status *': 'allow', 'npm run build': 'allow', 'git push *': 'deny' },
        edit: { '*': 'allow', '*.env': 'deny', 'secrets/*': 'deny' },
        webfetch: 'allow',
        docs_delete: 'deny',
      },
    }),
  },
  codex: {
    '.codex/rules/harness-bridge.rules': ['git status|allow', 'git|allow', 'git push|prompt', 'rm -rf|forbidden']
      .map((rule) => rule.split('|') as [string, string])
      .map(([command, decision]) => `prefix_rule(\n    pattern = ${JSON.stringify(command.split(' '))},\n    decision = "${decision}",\n)\n`)
      .join('\n'),
  },
  'gemini-cli': {
    '.gemini/policies/harness-bridge.toml': [
      ['git', 'allow', 10], ['git push', 'ask_user', 20], ['rm -rf', 'deny', 30], ['npm run', 'allow', 10],
    ].map(([prefix, decision, priority]) => `[[rule]]\ntoolName = "run_shell_command"\ncommandPrefix = "${prefix}"\ndecision = "${decision}"\npriority = ${priority}\n`).join('\n'),
  },
  cursor: { '.cursor/permissions.json': JSON.stringify({ terminalAllowlist: ['git status', 'npm', 'npm:run test*'], mcpAllowlist: ['docs:search'] }) },
  grok: {
    '.grok/config.toml': '[permission]\nallow = ["Bash(git *)", "Bash(ls)", "Edit(src/**)", "WebFetch(example.com)", "MCPTool(docs__*)"]\nask = ["Bash(git push *)"]\ndeny = ["Bash(rm -rf *)", "Read(secrets/**)", "MCPTool(docs__delete)"]\n',
  },
  windsurf: {
    '.devin/config.json': JSON.stringify({
      permissions: {
        allow: ['Exec(git)', 'Exec(npm run)', 'Write(src/**)', 'Read(src/**)', 'Fetch(domain:example.com)', 'mcp__docs__search'],
        ask: ['Exec(git push)'],
        deny: ['Exec(rm -rf)', 'Read(secrets/**)', 'Write(./config/**)', 'Fetch(https://evil.org/*)'],
      },
    }),
  },
  zed: {
    '.zed/settings.json': JSON.stringify({
      agent: {
        tool_permissions: {
          default: 'confirm',
          tools: {
            terminal: {
              default: 'confirm',
              always_allow: [{ pattern: '^cargo\\s+(build|test)' }, { pattern: '^git status$' }, { pattern: '^npm run .*$' }],
              always_deny: [{ pattern: 'rm\\s+-rf' }, { pattern: '^git push( .*)?$' }],
            },
            edit_file: { always_allow: [{ pattern: '^src/' }], always_deny: [{ pattern: '\\.env$' }] },
            'mcp:docs:search': { default: 'allow' },
          },
        },
      },
    }),
  },
};

async function readSource(id: HarnessId): Promise<Bundle> {
  const dir = await makeTempDir('hb-permissions-');
  try {
    await writePlan(dir, Object.entries(SOURCES[id]!).map(([file, content]) => ({ path: file, content })));
    return await getAdapter(id).read(dir, { scope: 'project', kinds: ALL });
  } finally {
    await removeDir(dir);
  }
}

describe('permissions are never wider after a conversion', () => {
  const withPermissions = Object.keys(SOURCES) as HarnessId[];

  it('covers every harness that can hold permission rules', () => {
    expect(HARNESS_IDS.filter((id) => getAdapter(id).supports.permissions !== 'none').sort()).toEqual([...withPermissions].sort());
  });

  it('the evaluators understand the source files', () => {
    for (const id of withPermissions) {
      const seen = new Set(USES.map(decide(id, new Map(Object.entries(SOURCES[id]!)))));
      expect(seen.has('allow'), id).toBe(true);
      if (id !== 'cursor') expect(seen.has('deny'), id).toBe(true);
    }
  });

  for (const from of withPermissions) {
    it(`${from} to every target: all rules, and every pair of rules`, async () => {
      const bundle = await readSource(from);
      const before = decide(from, new Map(Object.entries(SOURCES[from]!)));
      const problems: string[] = [];
      for (const target of TARGETS) {
        if (target.id === from) continue;
        const { files, warnings } = planned(target.id, bundle, target.options);
        problems.push(...compare(`${from} -> ${target.name}`, { before, after: decide(target.id, files), warnings }));
      }
      expect(problems).toEqual([]);
    });
  }

  it('one rule at a time, with every effect and kind of pattern', () => {
    const rules = [
      'bash', 'bash(git push)', 'bash(git push *)', 'bash(git push:*)', 'bash(npm run test*)', 'bash(git * main)', 'bash(* -rf /)', 'read', 'read(src/**)', 'read(./.env)',
      'edit', 'edit(src/**)', 'edit(src/*)', 'write', 'write(secrets/**)', 'grep', 'grep(src/**)', 'webfetch', 'webfetch(domain:example.com)', 'websearch', 'mcp:docs:*', 'mcp:docs:search', 'mcp__docs', 'mcp__*',
    ];
    const problems: string[] = [];
    let strict = 0;
    for (const effect of ['allow', 'ask', 'deny'] as const) {
      for (const first of rules) {
        for (const second of effect === 'allow' ? [undefined] : [undefined, 'bash(git *)', 'bash(git push origin *)', 'edit(src/**)', 'webfetch', 'mcp:docs:*', 'mcp:docs:search', 'bash']) {
          const permissions: Permissions = { allow: second === undefined ? [] : [second], ask: [], deny: [] };
          permissions[effect] = [first];
          const bundle: Bundle = {
            source: 'claude-code', instructions: [], rules: [], skills: [], commands: [], agents: [], hooks: [], diagnostics: [], permissions,
            mcpServers: [{ name: 'docs', scope: 'project', transport: 'stdio', command: 'x' }],
          };
          // Claude Code writes its own rules back as they are.
          const before = decide('claude-code', planned('claude-code', bundle).files);
          for (const target of TARGETS) {
            if (target.id === 'claude-code') continue;
            const { files, warnings } = planned(target.id, bundle, target.options);
            const after = decide(target.id, files);
            if (USES.some((u) => after(u) !== 'default')) strict += 1;
            problems.push(...compare(`${effect} ${first}${second ? ` + allow ${second}` : ''} -> ${target.name}`, { before, after, warnings }));
          }
        }
      }
    }
    expect(problems.slice(0, 40)).toEqual([]);
    // Dropping everything would pass as well.
    expect(strict).toBeGreaterThan(600);
  });
});

const bundleWith = (source: HarnessId, permissions: Partial<Permissions>): Bundle => ({
  source, instructions: [], rules: [], skills: [], commands: [], agents: [], hooks: [], mcpServers: [], diagnostics: [],
  permissions: { allow: [], ask: [], deny: [], ...permissions },
});

describe('single permission rules', () => {
  it('leaves out an allow rule that would get wider in Devin, and says so', () => {
    const { files, warnings } = planned('windsurf', bundleWith('claude-code', { allow: ['bash(git status)', 'bash(npm run *)', 'websearch(x)'], deny: ['bash(rm -rf /)'] }));
    expect(JSON.parse(files.get('.devin/config.json')!).permissions).toEqual({ allow: ['Exec(npm run)'], ask: [], deny: ['Exec(rm -rf /)'] });
    expect(warnings.find((d) => d.item === 'bash(git status)')?.message).toMatch(/left out: Devin rules are command prefixes, so it would also allow 'git status' with any further arguments/);
    expect(warnings.find((d) => d.item === 'websearch(x)')?.message).toMatch(/left out/);
    expect(warnings.find((d) => d.item === 'bash(rm -rf /)')?.message).toMatch(/also covers further arguments/);
  });

  it('leaves out an allow rule when the rule that limits it is lost', () => {
    const { files, warnings } = planned('cursor', bundleWith('claude-code', { allow: ['bash(git *)', 'bash(npm run *)'], ask: ['bash(git push *)'] }));
    expect(JSON.parse(files.get('.cursor/permissions.json')!)).toEqual({ terminalAllowlist: ['npm run'] });
    expect(warnings.find((d) => d.item === 'bash(git *)')?.message).toMatch(/cannot fully express 'bash\(git push \*\)' \(ask\), which limits it/);
  });

  it('does not touch the rules when source and target are the same harness', () => {
    const { files } = planned('codex', bundleWith('codex', { allow: ['bash(git status)'] }));
    expect(files.get('.codex/rules/harness-bridge.rules')).toContain('["git", "status"]');
  });

  it('writes a domain for Zed as a pattern for that host and its subdomains only', () => {
    const { files, warnings } = planned('zed', bundleWith('claude-code', { allow: ['webfetch(domain:example.com)'] }));
    const [rule] = JSON.parse(files.get('.zed/settings.json')!).agent.tool_permissions.tools.fetch.always_allow as { pattern: string }[];
    const matches = (url: string): boolean => new RegExp(rule!.pattern, 'i').test(url);
    for (const url of ['https://example.com', 'https://example.com/a', 'http://docs.example.com:8080/?q', 'example.com/a', 'https://EXAMPLE.com/#x']) expect(matches(url), url).toBe(true);
    for (const url of [
      'https://example.com.evil.org', 'https://evil.org/?example.com', 'https://notexample.com', 'https://evil.org/example.com', 'https://evil.org/https://example.com',
      'https://evil.org#.example.com', 'https://evil.org\\.example.com', 'https://example.com@evil.org', 'https://example.com:x@evil.org', 'https://example.com:80@evil.org', 'https://exampleXcom/', 'ftp://example.com',
    ]) expect(matches(url), url).toBe(false);
    expect(warnings.some((d) => d.message.includes("does not document what 'fetch' patterns are matched against"))).toBe(true);
  });

  it('does not approve a whole tool in a Devin skill for one command', () => {
    const bundle = bundleWith('claude-code', {});
    bundle.skills.push({ name: 'log', description: 'x', body: 'x', files: [], scope: 'project', allowedTools: ['read', 'bash(git log *)'] });
    const plan = getAdapter('windsurf').plan(bundle, { kinds: ALL });
    const text = String(plan.files.find((f) => f.path.endsWith('SKILL.md'))!.content);
    expect(text).toContain('- read');
    expect(text).not.toContain('exec');
    expect(plan.diagnostics.some((d) => d.kind === 'skills' && d.level === 'warn' && d.message.includes("'bash(git log *)' left out"))).toBe(true);
  });

  it('reads simple regular expressions as globs and refuses the others', () => {
    expect(globsFromRegex('^cargo\\s+(build|test)', 'bash', 'allow')).toEqual(['cargo build*', 'cargo test*']);
    expect(globsFromRegex('rm\\s+-rf', 'bash', 'deny')).toEqual(['*rm*-rf*']);
    expect(globsFromRegex('\\.env$', 'edit', 'deny')).toEqual(['**.env']);
    for (const regex of ['^[a-z]+$', '^a{2}$', '^a|b$', '^(a|b)(c|d)$', '^\\d+$', '^a\\*$', '^(?!rm)', '^ab?$', 'a.c']) expect(globsFromRegex(regex, 'bash', 'allow'), regex).toBeUndefined();
  });

  it('finds rules that can match the same use', () => {
    const yes = [['bash(git *)', 'bash(git push *)'], ['bash(* main)', 'bash(git *)'], ['*', 'read(x)'], ['edit', 'write(a)'], ['read(src/**)', 'read(**/.env)'], ['mcp:a:*', 'mcp:a:b'], ['webfetch(domain:a.b)', 'webfetch(domain:c.a.b)']];
    const no = [['bash(git *)', 'bash(npm *)'], ['bash(git status)', 'bash(git push *)'], ['read', 'edit'], ['mcp:a:*', 'mcp:b:*'], ['webfetch(domain:a.b)', 'webfetch(domain:xa.b)']];
    for (const [a, b] of yes) expect(rulesOverlap(a!, b!) && rulesOverlap(b!, a!), `${a} ${b}`).toBe(true);
    for (const [a, b] of no) expect(rulesOverlap(a!, b!) || rulesOverlap(b!, a!), `${a} ${b}`).toBe(false);
  });
});
