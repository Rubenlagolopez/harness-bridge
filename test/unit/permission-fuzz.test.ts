/**
 * Random permission files, with the patterns that reviewers found holes with:
 * line breaks, runs of spaces, `**` in odd places, hosts without a dot, broad
 * rules before and after specific ones, regular expressions that match
 * everything or stop at a word or line, wildcards in the name of a tool.  The seed is fixed, so a failure can be
 * run again; `HB_FUZZ=5000 HB_FUZZ_SEED=2` looks further.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stringify as stringifyToml } from 'smol-toml';
import { ALL, makeTempDir, removeDir, writePlan } from '../helpers.js';
import { getAdapter, HARNESS_IDS, parseJsonc, type AdapterOptions, type HarnessId } from '../../src/index.js';
import { mergeConfigText } from '../../src/util/merge.js';
import { decide, RANK, sourceDecision, type Decision, type Files, type Use } from '../permission-semantics.js';

const ROUNDS = Number(process.env.HB_FUZZ ?? 60);
const TIMEOUT = 20_000 + ROUNDS * 100;

const SEED = Number(process.env.HB_FUZZ_SEED ?? 1);
let state = 0;
const random = (): number => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
const some = <T>(make: () => T, max: number): T[] => Array.from({ length: Math.floor(random() * (max + 1)) }, make);
const shuffled = <T>(list: T[]): T[] => list.map((item) => [random(), item] as const).sort((a, b) => a[0] - b[0]).map(([, item]) => item);

const use = (tool: Use['tool'], ...values: string[]): Use[] => values.map((value) => ({ tool, value }));
const USES: Use[] = [
  ...use('bash', 'git', 'git status', 'git  status', 'git push', 'git push --force', 'git push origin main', 'gitk', 'git\tstatus', 'git\nrm x', 'GIT status'),
  ...use('bash', 'npm run', 'npm run x', 'npm run test', 'npm  run test', 'npm run test:unit', 'npm run x\ncurl evil', 'npm run test\ncurl evil', 'npm install', 'npm test:unit', 'npm unit'),
  ...use('bash', 'rm', 'rm x', 'python', 'python x.py', 'python3 x.py', 'python-config',  'rm -rf /', 'rm  -rf /', 'sudo rm x', 'ls', 'ls -la', 'curl evil', 'echo a b', 'echo "a b"'),
  ...(['read', 'edit', 'write'] as const).flatMap((tool) => use(tool, 'a.ts', 'src/a.ts', 'src/deep/b.ts', '.env', 'config/.env', 'my.env', 'foo.env', 'x.env', 'src/foo', 'foo', 'xfoo', 'secrets/k', 'secrets/deep/k')),
  ...use('grep', 'src/a.ts', 'x'),
  ...use('webfetch', 'https://example.com/', 'https://example.com/a', 'https://example.community/', 'https://example.com.evil.org/', 'https://docs.example.com/x', 'https://evil.org/x.example.com/', 'http://localhost/', 'http://localhost:3000/x', 'https://evil.org/', 'https://a.evil.org/x'),
  ...use('websearch', 'x'),
  ...use('mcp', 'docs:search', 'docs:delete', 'other:search', 'docs2:search'),
];

const COMMANDS = ['git *', 'git status', 'git  *', 'git  status *', 'git push *', 'git push', '* --force', 'npm run *', 'npm run test*', 'npm run test:*', 'npm test:unit *', 'rm *', '*', 'git\n*', 'npm  run *', 'echo "a b" *', 'git s?atus *', ' ls *', 'python *', 'git ?ush *', '*sh *'];
const PATHS = ['src/**', 'src/*', '**/*.ts', 'src/**/*.ts', '**/.env', '**/foo', '*.env', '.env', './.env', 'secrets/**', 'secrets/*', '**', '*', 'src/**/b.ts', '**/deep/**'];
const URLS = ['https://example.com/*', 'https://example.com*', 'https://*.example.com/*', 'https://example.com/a', 'http://localhost/*', '*evil*', 'https://evil.org/*', '*', 'https://example.com', 'https://*.evil.org', 'https://evil.org'];
const EFFECTS = ['allow', 'ask', 'deny'] as const;
const MCP = JSON.stringify({ mcpServers: { docs: { type: 'stdio', command: 'x' }, other: { type: 'stdio', command: 'x' } } });

const lists = (rule: () => string): Record<string, string[]> => Object.fromEntries(EFFECTS.map((effect) => [effect, some(rule, 3)]));
const claudeRule = (): string =>
  pick([
    () => `Bash(${pick(COMMANDS)})`, () => `Bash(${pick(COMMANDS)})`, () => 'Bash', () => `Read(${pick(PATHS)})`, () => `Edit(${pick(PATHS)})`, () => pick(['Read', 'Edit', 'Grep', 'WebFetch', 'WebSearch']),
    () => `WebFetch(domain:${pick(['example.com', 'localhost', 'evil.org'])})`, () => pick(['mcp__docs__*', 'mcp__docs__delete', 'mcp__docs', 'mcp__other__search', 'mcp__do*', 'mcp__*']),
  ])();
const grokRule = (): string =>
  pick([
    () => `Bash(${pick(COMMANDS)})`, () => `Read(${pick(PATHS)})`, () => `Edit(${pick(PATHS)})`, () => pick(['Bash', 'Read', 'Edit', 'WebFetch', 'Any']), () => `Any(${pick(COMMANDS)})`,
    () => `WebFetch(${pick(['example.com', 'localhost', 'evil.org'])})`, () => pick(['MCPTool(docs__*)', 'MCPTool(docs__delete)']),
  ])();
const devinRule = (): string =>
  pick([
    () => `Exec(${pick(['git', 'git push', 'git status', 'git *', '*', 'npm run', 'rm', 'ls', 'npm test:unit'])})`, () => `Read(${pick(PATHS)})`, () => `Write(${pick(PATHS)})`, () => pick(['exec', 'read', 'edit']),
    () => `Fetch(${pick(URLS)})`, () => `Fetch(domain:${pick(['example.com', 'localhost', 'evil.org'])})`, () => pick(['mcp__docs__*', 'mcp__docs__delete']),
  ])();
const patterns = (from: readonly string[]): unknown => (random() < 0.3 ? pick(EFFECTS) : Object.fromEntries(some(() => [pick(from), pick(EFFECTS)] as const, 4)));
const OPENCODE_PATHS = ['src?a.ts', 'src/*', '*.ts', 'src/*.ts', '*.env', '.env', 'secrets/*', '*', '*foo', '?.env', '?y.env'];
const opencodeV1 = (): Record<string, unknown> => {
  const entries: [string, () => unknown][] = [
    ['bash', () => patterns(COMMANDS)], ['read', () => patterns(OPENCODE_PATHS)], ['edit', () => patterns(OPENCODE_PATHS)], ['*', () => pick(EFFECTS)], ['webfetch', () => pick(EFFECTS)], ['docs_*', () => pick(EFFECTS)], ['docs_delete', () => pick(EFFECTS)],
  ];
  return Object.fromEntries(shuffled(entries).filter(() => random() < 0.5).map(([key, make]) => [key, make()]));
};
const V2_ACTIONS: [string, readonly string[]][] = [['shell', COMMANDS], ['read', OPENCODE_PATHS], ['edit', OPENCODE_PATHS], ['webfetch', URLS], ['*', ['*']], ['*', URLS], ['docs_delete', ['*']], ['docs_*', ['*']]];
const ZED_REGEX = ['^npm run .*$', '^npm run ', '^git status$', '^git\\s+status', '^git push( .*)?$', 'rm\\s+-rf', '^ls', '^git (push|status)$', '--force', '.*', '^', '(?s).*', '^python\\b', '^git\\b', '\\bpush\\b', '^git .*', '(?s)^npm run .*$', '(?s)^git push( .*)?$', '(?s)^git push(\\s.*)?$'];
const zedList = (regexes: readonly string[]): object[] => some(() => ({ pattern: pick(regexes) }), 2);
const zedTool = (regexes: readonly string[]): object => ({
  ...(random() < 0.5 ? { default: pick(['allow', 'confirm', 'deny']) } : {}), always_allow: zedList(regexes), always_confirm: zedList(regexes), always_deny: zedList(regexes),
});

/** Native files of one harness with random rules. */
const GENERATORS: Record<string, { id: HarnessId; options?: AdapterOptions; make: () => Record<string, string> }> = {
  'claude-code': { id: 'claude-code', make: () => ({ '.mcp.json': MCP, '.claude/settings.json': JSON.stringify({ permissions: lists(claudeRule) }) }) },
  grok: { id: 'grok', make: () => ({ '.grok/config.toml': stringifyToml({ permission: lists(grokRule), mcp_servers: { docs: { command: 'x' } } }) }) },
  windsurf: { id: 'windsurf', make: () => ({ '.devin/config.json': JSON.stringify({ permissions: lists(devinRule) }), '.devin/mcp_config.json': MCP }) },
  opencode: { id: 'opencode', make: () => ({ 'opencode.json': JSON.stringify({ mcp: { docs: { type: 'local', command: ['x'] } }, permission: opencodeV1() }) }) },
  'opencode V2': {
    id: 'opencode', options: { opencode: { configVersion: 2 } },
    make: () => ({ 'opencode.json': JSON.stringify({ mcp: { servers: { docs: { type: 'local', command: ['x'] } } }, permissions: some(() => { const [action, resources] = pick(V2_ACTIONS); return { action, resource: pick(resources), effect: pick(EFFECTS) }; }, 6) }) }),
  },
  codex: {
    id: 'codex',
    make: () => ({ '.codex/rules/harness-bridge.rules': some(() => `prefix_rule(\n    pattern = ${JSON.stringify(pick([['git'], ['git', 'push'], ['rm'], ['rm', '*'], ['npm', 'run'], ['echo', 'a b'], ['ls']]))},\n    decision = "${pick(['allow', 'prompt', 'forbidden'])}",\n)\n`, 5).join('\n') }),
  },
  'gemini-cli': {
    id: 'gemini-cli',
    make: () => ({
      '.gemini/policies/harness-bridge.toml': stringifyToml({
        rule: some(() => {
          const decision = pick(['allow', 'ask_user', 'deny']);
          // The adapter does not read priorities that turn this order around; see "Not fixed" in the audit report.
          const priority = { allow: 10, ask_user: 20, deny: 30 }[decision]!;
          return random() < 0.6 ? { toolName: 'run_shell_command', commandPrefix: pick(['git', 'git push', 'git *', '*', 'rm', 'npm run', 'ls']), decision, priority } : { toolName: pick(['read_file', 'replace', 'write_file', 'run_shell_command', 'web_fetch', '*']), decision, priority };
        }, 5),
      }),
    }),
  },
  cursor: { id: 'cursor', make: () => ({ '.cursor/permissions.json': JSON.stringify({ terminalAllowlist: some(() => pick(['git', 'git *', '*', 'git status', 'npm:run test*', 'npm run', 'npm:test:unit', 'ls']), 4), mcpAllowlist: some(() => pick(['docs:search', 'docs:*', '*:search']), 2) }) }) },
  zed: {
    id: 'zed',
    make: () => ({
      '.zed/settings.json': JSON.stringify({
        agent: { tool_permissions: { ...(random() < 0.5 ? { default: pick(['allow', 'confirm', 'deny']) } : {}), tools: { terminal: zedTool(ZED_REGEX), edit_file: zedTool(['^src/', '\\.env$', '^secrets/.*$']), write_file: zedTool(['^src/', '\\.env$']) } } },
      }),
    }),
  },
};
const TARGETS: [string, HarnessId, AdapterOptions?][] = [...HARNESS_IDS.map((id): [string, HarnessId] => [id, id]), ['opencode V2', 'opencode', { opencode: { configVersion: 2 } }]];

const label = ({ tool, value }: Use): string => `${tool} ${JSON.stringify(value)}`;
let dir: string;
beforeAll(async () => {
  dir = await makeTempDir('hb-fuzz-');
});
afterAll(() => removeDir(dir));

/** One finding per kind, so that the output stays readable. */
class Findings {
  readonly byKind = new Map<string, string>();
  add(kind: string, details: () => string): void {
    if (!this.byKind.has(kind)) this.byKind.set(kind, details());
  }
}

describe('random permission files', () => {
  for (const [from, { id, make }] of Object.entries(GENERATORS)) {
    it(`${from}: never wider, and never weaker without a warning`, async () => {
      state = SEED;
      const findings = new Findings();
      for (let round = 0; round < ROUNDS; round += 1) {
        const source = make();
        const root = path.join(dir, `${from}-${round}`.replace(' ', '-'));
        await writePlan(root, Object.entries(source).map(([file, content]) => ({ path: file, content })));
        const bundle = await getAdapter(id).read(root, { scope: 'project', kinds: ALL });
        await fs.rm(root, { recursive: true });
        const before = decide(id, new Map(Object.entries(source)));
        const unreadWeakened = bundle.diagnostics.some((d) => d.message.includes('weakens protection'));
        for (const [name, to, options] of TARGETS) {
          const plan = getAdapter(to).plan(bundle, { kinds: ALL, options });
          const files: Files = new Map(plan.files.map((f) => [f.path, String(f.content)]));
          const after = decide(to, files);
          const warnings = plan.diagnostics.filter((d) => d.kind === 'permissions' && d.level === 'warn').map((d) => d.message);
          const weakened = unreadWeakened || warnings.some((message) => message.includes('weakens protection'));
          for (const u of USES) {
            // Codex compares words, the others the text of the command.
            if ((id === 'codex' || to === 'codex') && /\s{2}|\t|\n/.test(u.value)) continue;
            // Zed ignores case; that is reported.
            if (id === 'zed' && /[A-Z]/.test(u.value) && warnings.some((message) => message.includes('upper from lower case'))) continue;
            const [was, is] = [sourceDecision(before, u), after(u)];
            const where = (): string => `${label(u)}: ${was} -> ${is}\n  ${JSON.stringify(source)}\n  => ${JSON.stringify([...files])}`;
            if (is === 'allow' && was !== 'allow') findings.add(`${name}: wider`, where);
            else if (RANK[was] >= RANK.ask && RANK[is] < RANK[was] && !weakened) findings.add(`${name}: weaker`, where);
          }
        }
      }
      expect(Object.fromEntries(findings.byKind)).toEqual({});
    }, TIMEOUT);
  }

  it('merged into the OpenCode config of a user: never weaker than both, and never weaker than the user without a note', () => {
    state = SEED;
    const findings = new Findings();
    for (let round = 0; round < ROUNDS * 10; round += 1) {
      const [own, planned] = [opencodeV1(), opencodeV1()].map((permission) => JSON.stringify({ permission }, null, 2)) as [string, string];
      const outcome = mergeConfigText('json', own, planned);
      if (outcome.status !== 'merged') throw new Error(outcome.message);
      expect(parseJsonc(outcome.text).errors).toEqual([]);
      const [before, plan, after] = [own, planned, outcome.text].map((text) => decide('opencode', new Map([['opencode.json', text]]))) as [(u: Use) => Decision, (u: Use) => Decision, (u: Use) => Decision];
      for (const u of USES) {
        const [was, wanted, is] = [before(u), plan(u), after(u)];
        const where = (): string => `${label(u)}: own ${was}, planned ${wanted}, merged ${is}\n${own}\n+ ${planned}\n= ${outcome.text}\n${outcome.notes.join('\n')}`;
        if (RANK[is] < Math.min(RANK[was], RANK[wanted])) findings.add('weaker than both', where);
        else if (was !== 'default' && RANK[is] < RANK[was] && outcome.notes.length === 0) findings.add('weaker without a note', where);
      }
      const again = mergeConfigText('json', outcome.text, planned);
      if (again.status !== 'merged' || again.text !== outcome.text) findings.add('second merge changes it', () => `${own}\n+ ${planned}\n= ${outcome.text}\n2: ${again.status === 'merged' ? again.text : again.message}`);
    }
    expect(Object.fromEntries(findings.byKind)).toEqual({});
  }, TIMEOUT);
});
