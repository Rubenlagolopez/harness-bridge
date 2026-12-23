import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  claudeCodePlaceholders,
  convert,
  findCanonicalPlaceholders,
  getAdapter,
  implementedAdapters,
  openCodePlaceholders,
  placeholderFallback,
  type Bundle,
  type Command,
  type ConvertTargetResult,
  type HarnessId,
} from '../../src/index.js';
import { ALL, makeTempDir, removeDir, writePlan } from '../helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

async function project(files: Record<string, string>): Promise<string> {
  const dir = await makeTempDir();
  dirs.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await fs.writeFile(path.join(dir, rel), text);
  }
  return dir;
}

const command = (frontmatter: string, body: string): string => `---\ndescription: d\n${frontmatter}\n---\n${body}\n`;

async function planCommand(text: string, to: HarnessId, options?: Record<string, Record<string, unknown>>): Promise<ConvertTargetResult> {
  const src = await project({ '.claude/commands/fix.md': text });
  const result = await convert({ from: 'claude-code', to, src, dryRun: true, options });
  return result.targets[0]!;
}

function content(target: ConvertTargetResult, suffix = ''): string {
  const file = target.files.find((f) => f.path.includes('fix') && f.path.endsWith(suffix));
  expect(file, target.files.map((f) => f.path).join()).toBeDefined();
  return String(file!.content);
}

const messages = (target: ConvertTargetResult, code: string): string[] =>
  target.diagnostics.filter((d) => d.item === 'fix' && d.code === code).map((d) => d.message);

describe('{{ARGNAME:name}} token (C-1)', () => {
  it('is found and has a readable fallback', () => {
    const [m] = findCanonicalPlaceholders('a {{ARGNAME:issue-id}} b');
    expect(m?.token).toEqual({ type: 'argname', name: 'issue-id', raw: '{{ARGNAME:issue-id}}' });
    expect(placeholderFallback(m!.token)).toBe('the issue-id argument');
    expect(findCanonicalPlaceholders('{{ARGNAME:}} {{ARGNAME:a b}} {{ARGNAME:1}}')).toEqual([]);
  });

  it('reads only declared names', () => {
    const read = (text: string, args: string[]): string => claudeCodePlaceholders.toCanonical(text, { arguments: args });
    expect(read('$issue $HOME $PATH $issues x$issue \\$issue ${issue}', ['issue'])).toBe(
      '{{ARGNAME:issue}} $HOME $PATH $issues x$issue \\$issue ${issue}',
    );
    expect(read('cd $HOME', ['HOME'])).toBe('cd {{ARGNAME:HOME}}');
    expect(read('$issue-id $issue-x $issue$año', ['issue', 'issue-id', 'año'])).toBe(
      '{{ARGNAME:issue-id}} {{ARGNAME:issue}}-x {{ARGNAME:issue}}{{ARGNAME:año}}',
    );
    expect(claudeCodePlaceholders.toCanonical('$issue')).toBe('$issue');
  });

  it('treats declared names as text, not as a pattern', () => {
    expect(claudeCodePlaceholders.toCanonical('$abc $.* $constructor', { arguments: ['.*', '(a+)+$'] })).toBe('$abc $.* $constructor');
    expect(claudeCodePlaceholders.toCanonical('$ARGUMENTS $0', { arguments: ['ARGUMENTS', '0'] })).toBe('{{ARGS}} {{ARG:1}}');
  });

  it('leaves code blocks and awk fields alone', () => {
    const fence = '```sh\necho $issue $HOME $1\n```';
    expect(claudeCodePlaceholders.toCanonical(fence, { arguments: ['issue'] })).toBe(fence);
    for (const text of [
      "`awk '{print $1}' f`",
      "awk -F: '{print $1, $2}'",
      "`gawk -F ':' -v x=1 '$3 > 5'`",
    ]) {
      expect(claudeCodePlaceholders.toCanonical(text)).toBe(text);
      expect(openCodePlaceholders.toCanonical(text)).toBe(text);
    }
    expect(claudeCodePlaceholders.toCanonical("use awk, don't pass $1 to Bob's $0 `$1`")).toBe(
      "use awk, don't pass {{ARG:2}} to Bob's {{ARG:1}} `{{ARG:2}}`",
    );
    expect(claudeCodePlaceholders.toCanonical("awk '{print $1}' $0")).toBe("awk '{print $1}' {{ARG:1}}");
  });

  it('stays fast on hostile text', () => {
    const start = Date.now();
    claudeCodePlaceholders.toCanonical(`${'awk '.repeat(20_000)}${' '.repeat(20_000)}'${'$1'.repeat(20_000)}`, { arguments: ['a'] });
    claudeCodePlaceholders.toCanonical('awk ' + "'{ ".repeat(20_000));
    expect(Date.now() - start).toBeLessThan(5000);
  });
});

describe('named arguments across harnesses (C-1)', () => {
  const text = command('arguments: [issue, branch]', 'Check $branch, then fix $issue in $HOME.');

  it('uses the declared order, counting from 1 for OpenCode and Kiro', async () => {
    const opencode = await planCommand(text, 'opencode');
    expect(content(opencode)).toContain('Check $2, then fix $1 in $HOME.');
    expect(messages(opencode, 'approximated').join()).toContain('{{ARGNAME:branch}} as $2, {{ARGNAME:issue}} as $1');
    expect(content(await planCommand(text, 'kiro'))).toContain('Check ${2}, then fix ${1} in $HOME.');
  });

  it('lines up with the 0-based positions of the source', async () => {
    const same = await planCommand(command('arguments: a b', '$a=$0 $b=$1 $ARGUMENTS[1]'), 'opencode');
    expect(content(same)).toContain('$1=$1 $2=$2 $2');
  });

  it('keeps the position when an earlier name is unusable', async () => {
    const target = await planCommand(command('arguments: ["bad name", branch]', 'On $branch'), 'opencode');
    expect(content(target)).toContain('On $2');
  });

  it('writes a single argument as {{args}} for Gemini CLI, several as text', async () => {
    const one = await planCommand(command('arguments: issue', 'Fix $issue'), 'gemini-cli');
    expect(content(one)).toContain('Fix {{args}}');
    expect(messages(one, 'approximated')).toHaveLength(1);
    const two = await planCommand(text, 'gemini-cli');
    expect(content(two)).toContain('Check the branch argument, then fix the issue argument');
    expect(messages(two, 'lossy').join()).toContain('{{ARGNAME:issue}}');
  });

  it('writes Copilot prompt input variables with --legacy-prompts', async () => {
    const target = await planCommand(text, 'copilot', { copilot: { legacyPrompts: true } });
    expect(content(target)).toContain('Check ${input:branch}, then fix ${input:issue}');
    expect(messages(target, 'lossy').join()).toContain('{{ARGNAME:issue}}');
  });

  it('never leaks a canonical token and always reports the names, for every target', async () => {
    const src = await project({
      '.claude/commands/fix.md': '---\narguments: issue branch\n---\nFix $issue on $branch\n',
      '.claude/skills/fix-skill/SKILL.md': '---\ndescription: d\narguments: issue branch\n---\nFix $issue on $branch\n',
    });
    const to = implementedAdapters().map((a) => a.id).filter((id) => id !== 'claude-code');
    const result = await convert({ from: 'claude-code', to, src, dryRun: true });
    for (const target of result.targets) {
      for (const f of target.files) expect(String(f.content), `${target.id} ${f.path}`).not.toContain('{{ARGNAME');
      for (const item of ['fix', 'fix-skill']) {
        const own = target.diagnostics.filter((d) => d.item === item).map((d) => d.message).join('\n');
        expect(own, target.id).toContain('ARGNAME:issue');
        expect(own, target.id).toContain('ARGNAME:branch');
        expect(own, target.id).toContain('arguments');
      }
    }
  });

  it('reports names left in shell commands and code blocks', async () => {
    const target = await planCommand(command('arguments: issue', '!`gh issue view $issue`\n\n```sh\necho $issue\n```'), 'opencode');
    expect(content(target)).toContain('!`gh issue view $issue`');
    expect(messages(target, 'lossy').some((m) => m.includes('$issue') && m.includes('left unchanged'))).toBe(true);
  });

  it('keeps an undeclared name and reports it once the item declares arguments', async () => {
    const read = async (frontmatter: string): Promise<Bundle> =>
      getAdapter('claude-code').read(await project({ '.claude/commands/fix.md': command(frontmatter, 'Fix $isue in $HOME') }), {
        scope: 'project',
        kinds: ALL,
      });
    const declared = await read('arguments: issue');
    expect(declared.commands[0]?.body).toBe('Fix $isue in $HOME');
    expect(declared.diagnostics.map((d) => d.message).join()).toMatch(/\$isue not declared/);
    expect(declared.diagnostics.map((d) => d.message).join()).not.toContain('$HOME');
    expect((await read('model: opus')).diagnostics).toEqual([]);
  });

  it('keeps an undeclared {{ARGNAME:x}} token literal in every target', () => {
    const cmd: Command = { name: 'fix', scope: 'project', body: 'A {{ARGNAME:x}} {{ARGS}}' };
    const bundle: Bundle = {
      source: 'agents-md', instructions: [], rules: [], skills: [], commands: [cmd], agents: [], mcpServers: [], hooks: [], diagnostics: [],
    };
    for (const adapter of implementedAdapters()) {
      const plan = adapter.plan(bundle, { kinds: ['commands'] });
      expect(plan.files.map((f) => String(f.content)).join(), adapter.id).toContain('A {{ARGNAME:x}} ');
      expect(plan.diagnostics.some((d) => d.item === 'fix' && d.message.includes('{{ARGNAME:x}}')), adapter.id).toBe(true);
    }
  });

  it('writes `arguments` for a hand-built bundle and reports it where it cannot', () => {
    const cmd: Command = { name: 'fix', scope: 'project', body: 'A {{ARGNAME:x}}', arguments: ['x', 'y'] };
    const bundle: Bundle = {
      source: 'claude-code', instructions: [], rules: [], skills: [], commands: [cmd], agents: [], mcpServers: [], hooks: [], diagnostics: [],
    };
    const claude = getAdapter('claude-code').plan(bundle, { kinds: ALL });
    expect(String(claude.files[0]?.content)).toBe('---\narguments:\n  - x\n  - y\n---\nA $x\n');
    const codex = getAdapter('codex').plan(bundle, { kinds: ALL });
    expect(codex.diagnostics.some((d) => d.field === 'arguments' && d.message.includes('x, y'))).toBe(true);
  });
});

describe('same-harness round trip (C-1)', () => {
  it.each([
    ['string form', 'arguments: issue branch'],
    ['list form', 'arguments:\n  - issue\n  - branch'],
    ['unusable names', 'arguments:\n  - issue\n  - bad name\n  - issue\n  - ARGUMENTS'],
    ['wrong type', 'arguments:\n  issue: 1'],
    ['no declaration', 'effort: high'],
  ])('%s is written back byte for byte', async (_label, frontmatter) => {
    const body = [
      "Fix $issue, $branch$issue and $issue-x; \\$issue, $issues, x$issue, $HOME, ${issue}, `awk '{print $1}'`.",
      'A {{ARGNAME:nope}} in ${CLAUDE_SKILL_DIR} with $ARGUMENTS and $ARGUMENTS[1].',
      '',
      '!`gh issue view $issue`',
      '',
      '```sh',
      'echo $issue $PATH $1',
      '```',
    ].join('\n');
    const files = {
      '.claude/commands/fix.md': `---\n${frontmatter}\ndescription: d\n---\n${body}\n`,
      '.claude/skills/s/SKILL.md': `---\n${frontmatter}\nname: s\ndescription: d\n---\n${body}\n`,
    };
    const src = await project(files);
    const adapter = getAdapter('claude-code');
    const plan = adapter.plan(await adapter.read(src, { scope: 'project', kinds: ALL }), { kinds: ALL });
    const out = await project({});
    await writePlan(out, plan.files);
    for (const [rel, text] of Object.entries(files)) {
      expect(await fs.readFile(path.join(out, rel), 'utf8')).toBe(text);
    }
  });
});

describe('harness variables stay literal and are reported by every adapter (C-1)', () => {
  it('covers skills, commands, agents, hooks and MCP servers', async () => {
    const src = await project({
      '.claude/commands/fix.md': command('effort: high', 'Run ${CLAUDE_PROJECT_DIR}/a.sh'),
      '.claude/skills/s/SKILL.md': '---\ndescription: d\n---\nRun ${CLAUDE_SKILL_DIR}/a.sh in $HOME\n',
      '.claude/agents/a.md': '---\nname: a\ndescription: d\n---\nSee ${CLAUDE_PLUGIN_ROOT}/x\n',
      '.claude/settings.json': JSON.stringify({
        hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '"$CLAUDE_PROJECT_DIR"/h.sh' }] }] },
      }),
      '.mcp.json': JSON.stringify({ mcpServers: { m: { command: 'node', args: ['${CLAUDE_PROJECT_DIR}/s.js'], env: { K: '${TOKEN}' } } } }),
    });
    const variables: [kind: string, item: string, name: string][] = [
      ['commands', 'fix', 'CLAUDE_PROJECT_DIR'],
      ['skills', 's', 'CLAUDE_SKILL_DIR'],
      ['agents', 'a', 'CLAUDE_PLUGIN_ROOT'],
      ['hooks', 'preToolUse:bash', 'CLAUDE_PROJECT_DIR'],
      ['mcp', 'm', 'CLAUDE_PROJECT_DIR'],
    ];
    const result = await convert({ from: 'claude-code', to: implementedAdapters().map((a) => a.id), src, dryRun: true });
    for (const target of result.targets) {
      const written = target.files.map((f) => String(f.content)).join('\n');
      expect(written, target.id).not.toContain('env:CLAUDE_');
      for (const [kind, item, name] of variables) {
        const own = target.diagnostics.filter((d) => d.kind === kind && d.item === item);
        const reported = own.filter((d) => d.code === 'lossy' && d.message.startsWith(`Variable \${${name}}`));
        const dropped = own.some((d) => d.code === 'dropped' && d.field === undefined);
        const provided = target.id === 'claude-code' || (target.id === 'gemini-cli' && kind === 'hooks');
        const inOutput = kind !== 'agents' || written.includes(name); // Zed profiles hold no prompt
        expect(reported.length, `${target.id} ${kind}`).toBe(provided || dropped || !inOutput ? 0 : 1);
      }
      expect(target.diagnostics.some((d) => d.message.includes('Variable ${HOME}'))).toBe(false);
    }
    const cursor = result.targets.find((t) => t.id === 'cursor')!;
    const mcp = String(cursor.files.find((f) => f.path === '.cursor/mcp.json')?.content);
    expect(mcp).toContain('${CLAUDE_PROJECT_DIR}/s.js');
    expect(mcp).toContain('${env:TOKEN}');
  });

  it('reports ${selection} unless a Copilot prompt file is written', async () => {
    const src = await project({ '.github/prompts/fix.prompt.md': '---\ndescription: d\n---\nFix ${selection}\n' });
    const run = async (legacyPrompts: boolean): Promise<string[]> => {
      const result = await convert({ from: 'copilot', to: 'copilot', src, dryRun: true, options: { copilot: { legacyPrompts } } });
      return result.targets[0]!.diagnostics.map((d) => d.message).filter((m) => m.includes('${selection}'));
    };
    expect(await run(false)).toHaveLength(1);
    expect(await run(true)).toHaveLength(0);
  });
});
