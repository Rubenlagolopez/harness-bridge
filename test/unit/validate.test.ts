/** W-3: files are checked against the formats documented in docs/research-final/. */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  check,
  convert,
  getAdapter,
  getEventMap,
  HARNESS_IDS,
  implementedAdapters,
  validateContent,
  validateDirectory,
  writeHarness,
  type Bundle,
  type HarnessId,
  type PlannedFile,
  type ValidationIssue,
} from '../../src/index.js';
import { sampleBundle } from '../../src/explain-sample.js';
import { DOCUMENTED_EVENTS } from '../../src/ir/events.js';
import { FILE_RULES } from '../../src/validate/rules/index.js';
import type { Rule } from '../../src/validate/schema.js';
import { ALL, fixtureDir, listFilesRel, makeTempDir, PROJECT_ROOT, readFixture, removeDir, runCli } from '../helpers.js';

let dir: string;
beforeEach(async () => {
  dir = await makeTempDir('hb-validate-');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await removeDir(dir);
});

async function put(rel: string, content: string): Promise<void> {
  const file = path.join(dir, ...rel.split('/'));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}
const read = (rel: string): Promise<string> => fs.readFile(path.join(dir, ...rel.split('/')), 'utf8');

/** `level key message` of every issue. */
function issues(id: HarnessId, file: string, content: string | object): string[] {
  const text = typeof content === 'string' ? content : JSON.stringify(content);
  return (validateContent(id, file, text) ?? []).map((i) => `${i.level} ${i.key} ${i.message}`);
}
const problems = (found: ValidationIssue[]): ValidationIssue[] => found.filter((i) => i.level !== 'info');

describe('rules', () => {
  it('cite an existing line of the research, and that line mentions the key', async () => {
    const research = new Map<string, string[]>();
    for (const file of await fs.readdir(path.join(PROJECT_ROOT, 'docs', 'research-final'))) {
      research.set(file, (await fs.readFile(path.join(PROJECT_ROOT, 'docs', 'research-final', file), 'utf8')).split('\n'));
    }
    const wrong: string[] = [];
    let cited = 0;
    const lineOf = (source: string, where: string): string => {
      cited += 1;
      const [file = '', line = ''] = source.split(':');
      const text = research.get(file)?.[Number(line) - 1];
      if (text === undefined || text.trim() === '') wrong.push(`${where}: ${source} does not exist or is empty`);
      return text ?? '';
    };
    const visit = (rule: Rule, where: string, key?: string): void => {
      const text = lineOf(rule.source, where);
      if (key !== undefined && !text.includes(key)) wrong.push(`${where}: ${rule.source} does not mention '${key}'`);
      for (const check of rule.checks ?? []) lineOf(check.source, `${where} (${check.message})`);
      for (const [name, child] of Object.entries(rule.keys ?? {})) visit(child, `${where}.${name}`, name);
      if (rule.rest) visit(rule.rest, `${where}.*`);
      if (rule.items) visit(rule.items, `${where}[]`);
      for (const [name, variant] of Object.entries(rule.variants ?? {})) visit(variant, `${where}<${name}>`);
    };
    for (const id of HARNESS_IDS) {
      expect(FILE_RULES[id].length, id).toBeGreaterThan(0);
      for (const { paths, rule } of FILE_RULES[id]) visit(rule, `${id} ${paths[0]}`);
    }
    expect(wrong).toEqual([]);
    expect(cited).toBeGreaterThan(700);
  });

  it('know every event name that an adapter writes', () => {
    for (const id of HARNESS_IDS) {
      for (const name of Object.values(getEventMap(id) ?? {})) expect(DOCUMENTED_EVENTS[id], `${id} ${name}`).toContain(name);
    }
  });

  it('are checked against real files: every fixture is valid', async () => {
    for (const { id } of implementedAdapters()) {
      const result = await validateDirectory(id, fixtureDir(id));
      expect(result.files.length, id).toBeGreaterThan(0);
      expect(problems(result.issues), id).toEqual([]);
    }
  });

  // The default output of all 196 pairs is validated in test/matrix.test.ts.
  it('hold for the output of the other OpenCode and Copilot dialects', async () => {
    for (const source of implementedAdapters()) {
      const bundle = await readFixture(source.id);
      for (const id of ['opencode', 'copilot'] as const) {
        const options = { opencode: { configVersion: 2 }, copilot: { legacyPrompts: true } };
        for (const file of getAdapter(id).plan(bundle, { kinds: ALL, options }).files) {
          if (typeof file.content !== 'string') continue;
          expect(problems(validateContent(id, file.path, file.content) ?? []), `${source.id} -> ${id} ${file.path}`).toEqual([]);
        }
      }
    }
  });
});

describe('the output of every option', () => {
  // Fixtures, plus the sample of `explain` because it uses every MCP field.
  it.each(['copy', 'env', 'strip'] as const)('is valid with secrets: %s and copied hook scripts', async (secrets) => {
    const kinds = new Set<string>();
    for (const { id: from } of implementedAdapters()) {
      for (const { id: to } of implementedAdapters()) {
        for (const configVersion of [1, 2]) {
          if (to !== 'opencode' && configVersion === 2) continue;
          const options = { opencode: { configVersion } };
          const result = await convert({ from, to, src: fixtureDir(from), out: path.join(dir, 'none'), dryRun: true, secrets, copyHookScripts: true, options });
          const sample = await writeHarness(to, sampleBundle(from), { dryRun: true, secrets, options });
          for (const file of [...result.targets[0]!.files, ...sample.files]) {
            if (typeof file.content !== 'string') continue;
            const found = validateContent(to, file.path, file.content);
            if (found) kinds.add(to);
            expect(problems(found ?? []), `${from} -> ${to} ${file.path}`).toEqual([]);
          }
          expect(result.targets[0]!.validation, `${from} -> ${to}`).toBeUndefined();
        }
      }
    }
    expect(kinds.size).toBe(HARNESS_IDS.length);
  }, 120_000);
});

describe('levels', () => {
  it('reports what the tool would refuse or ignore as an error', () => {
    expect(issues('claude-code', '.mcp.json', { mcpServers: { docs: { url: 'https://example.com' } } })).toEqual(["error mcpServers.docs needs 'type'"]);
    expect(issues('claude-code', '.claude/settings.json', '{ // comment\n}')[0]).toMatch(/^error {2}is not valid JSON \(this file cannot have comments/);
    expect(issues('codex', '.codex/config.toml', '[mcp_servers.a]\nargs = ["x"]')).toEqual(["error mcp_servers.a needs 'command'"]);
    expect(issues('codex', '.codex/agents/a.toml', 'name = "a"\ndescription = "b"')).toEqual(["error  needs 'developer_instructions'"]);
    expect(issues('cursor', '.cursor/hooks.json', { hooks: { stop: [{ type: 'command' }] } })).toEqual([
      "error  needs 'version'",
      "error hooks.stop[0] needs 'command'",
    ]);
    expect(issues('opencode', 'opencode.json', { permission: { webfetch: { 'https://a.com': 'allow' } } })).toEqual([
      'error permission.webfetch must be string, found object',
    ]);
    expect(issues('opencode', 'opencode.json', { mcp: { a: { type: 'local', command: 'npx' }, b: { type: 'http', url: 'x' } } })).toEqual([
      'error mcp.a.command must be array, found string',
      'error mcp.b.type is not one of the documented values: local, remote',
      ...['url'].map((key) => `warn mcp.b.${key} is not a documented key`),
    ]);
    expect(issues('copilot', '.github/hooks/a.json', { version: 2, hooks: {} })).toEqual(['error version is not one of the documented values: 1']);
    expect(issues('gemini-cli', '.gemini/settings.json', { mcpServers: { a: {} } })).toEqual(["error mcpServers.a needs 'command', 'url' or 'httpUrl'"]);
    expect(issues('gemini-cli', '.gemini/skills/a/SKILL.md', 'No frontmatter')).toEqual(["error  needs 'name'", "error  needs 'description'"]);
    expect(issues('kiro', '.kiro/steering/a.md', '---\ninclusion: fileMatch\n---\n')).toEqual(["error  needs 'fileMatchPattern' with inclusion: fileMatch"]);
    expect(issues('roo-code', '.roomodes', 'customModes:\n  - slug: a b\n    name: A\n    roleDefinition: ""\n    groups: [read, [edit, {fileRegex: x}]]\n')).toEqual([
      'error customModes[0].slug must have letters, digits and hyphens only',
      'error customModes[0].roleDefinition must not be empty',
    ]);
    expect(issues('zed', '.agents/skills/a/SKILL.md', '---\nname: A_b\ndescription: x\n---\n')).toContain(
      'error name must be 1 to 64 lowercase letters, digits and single hyphens',
    );
  });

  it('reports keys and values the research does not list as warnings at most', () => {
    const settings = { hooks: { NewEvent: [], Stop: [{ hooks: [{ type: 'future', extra: 1 }] }] }, permissions: { defaultMode: 'future' }, newSetting: 1 };
    expect(issues('claude-code', '.claude/settings.json', settings)).toEqual([
      'warn hooks.NewEvent is not a documented key',
      'warn hooks.Stop[0].hooks[0].type is not one of the documented values: command, http, mcp_tool, prompt, agent',
      'warn hooks.Stop[0].hooks[0].extra is not a documented key',
      expect.stringMatching(/^warn permissions\.defaultMode is not one of the documented values/),
      'info newSetting is not a key we know',
    ]);
    // A key such as `constructor` is not known just because every object has it.
    expect(issues('claude-code', '.mcp.json', '{"mcpServers":{},"constructor":1}')).toEqual(['warn constructor is not a documented key']);
  });

  it('is lenient with frontmatter, where parsers are too', () => {
    expect(issues('claude-code', '.claude/skills/a/SKILL.md', '---\nname: 5\nuser-invocable: "no"\nmodel:\n---\n')).toEqual([
      'warn name must be string, found number',
    ]);
    expect(issues('claude-code', '.claude/skills/a/SKILL.md', '---\na: [\n---\n')[0]).toMatch(/^warn {2}is not valid YAML frontmatter/);
    expect(issues('claude-code', '.claude/agents/a.md', '---\na: [\n---\n')[0]).toMatch(/^error {2}is not valid YAML frontmatter/);
    // Plain Markdown among the agents is documentation, not a broken agent.
    expect(issues('claude-code', '.claude/agents/README.md', '# Our agents\n')).toEqual([]);
  });

  it('says nothing about files without a known format', () => {
    expect(validateContent('claude-code', 'CLAUDE.md', 'x')).toBeUndefined();
    expect(validateContent('claude-code', 'sub/.mcp.json', '[]')).toBeUndefined();
    expect(validateContent('aider', '.mcp.json', '[]')).toBeUndefined();
  });
});

describe('convert and check', () => {
  const claude = { from: 'claude-code' as const, src: fixtureDir('claude-code') };
  /** Let the adapter plan these files, whatever the source is. */
  const planned = (id: HarnessId, files: PlannedFile[]): void => {
    vi.spyOn(getAdapter(id), 'plan').mockImplementation(() => ({ files, diagnostics: [] }));
  };

  it('write nothing of a target with an invalid file, and go on with the others', async () => {
    planned('codex', [
      { path: 'AGENTS.md', content: 'fine\n' },
      { path: '.codex/config.toml', content: '[mcp_servers.a]\nurl = 5\n', merge: 'toml' },
    ]);
    const opts = { ...claude, to: ['codex' as const, 'gemini-cli' as const], out: dir };
    const problem = 'not valid for codex: mcp_servers.a.url must be string, found number';

    const checked = await check(opts);
    expect(checked.targets[0]!.files[1]).toMatchObject({ status: 'blocked', message: problem });
    const preview = await convert({ ...opts, dryRun: true });
    expect(preview.targets[0]!.preview![1]).toMatchObject({ status: 'blocked', message: problem });
    expect(await listFilesRel(dir)).toEqual([]);

    const [codex, gemini] = (await convert(opts)).targets;
    expect(codex!.write).toEqual({ written: [], conflicts: [], errors: [{ path: '.codex/config.toml', message: problem }] });
    expect(codex!.validation).toEqual(checked.targets[0]!.validation);
    expect(codex!.validation).toEqual(preview.targets[0]!.validation);
    expect(gemini!.validation).toBeUndefined();
    const written = await listFilesRel(dir);
    expect(written).toContain('GEMINI.md');
    expect(written).not.toContain('AGENTS.md');
  });

  it('are not stopped by --force', async () => {
    planned('claude-code', [{ path: '.claude/agents/a.md', content: '---\nname: a\n---\nBody\n' }]);
    await put('.claude/agents/a.md', 'old');
    const { targets } = await convert({ ...claude, to: 'claude-code', out: dir, force: true });
    expect(targets[0]!.write!.errors).toHaveLength(1);
    expect(await read('.claude/agents/a.md')).toBe('old');
  });

  it('are skipped with `validate: false`, which the result says', async () => {
    const content = '[mcp_servers.a]\nurl = 5\n';
    planned('codex', [{ path: '.codex/config.toml', content, merge: 'toml' }]);
    const opts = { ...claude, to: 'codex' as const, out: dir, validate: false };
    const preview = await convert({ ...opts, dryRun: true });
    expect(preview).toMatchObject({ validationSkipped: true, targets: [{ preview: [{ status: 'missing' }] }] });
    const result = await convert(opts);
    expect(result.validationSkipped).toBe(true);
    expect(result.targets[0]!.validation).toBeUndefined();
    expect(result.targets[0]!.write!.errors).toEqual([]);
    expect(await read('.codex/config.toml')).toBe(content);

    // Only on request, and never for `check`.
    expect(await convert({ ...opts, validate: true })).not.toHaveProperty('validationSkipped');
    expect((await check(opts)).targets[0]!.validation).toHaveLength(1);
  });

  it('still refuse a file that cannot be parsed with `validate: false`', async () => {
    planned('codex', [{ path: '.codex/config.toml', content: 'a = [', merge: 'toml' }]);
    const { targets } = await convert({ ...claude, to: 'codex', out: dir, validate: false });
    expect(targets[0]!.write!.errors).toHaveLength(1);
    expect(await listFilesRel(dir)).toEqual([]);
  });

  it('do not let problems that were already in the file stop a merge', async () => {
    await put('.mcp.json', '{ "mcpServers": { "mine": { "url": "https://example.com" }, "odd": { "command": "x", "unknown": 1 } } }');
    const opts = { ...claude, to: 'claude-code' as const, out: dir, kinds: ['mcp' as const] };
    const { targets } = await convert(opts);
    expect(targets[0]!.write!.errors).toEqual([]);
    // The unknown key of the user is left to `validate`.
    expect(targets[0]!.validation).toEqual([
      expect.objectContaining({ level: 'warn', existing: true, file: '.mcp.json', key: 'mcpServers.mine', message: "needs 'type'" }),
    ]);
    expect(await read('.mcp.json')).toContain('api-server');
    expect(await check(opts)).toMatchObject({ inSync: true });
  });

  it('do not excuse a planned problem because the file already had the same one', async () => {
    const content = JSON.stringify({ version: 1, hooks: { stop: [{ timeout: 5 }] } });
    await put('.cursor/hooks.json', JSON.stringify({ version: 1, hooks: { stop: [{ timeout: 9 }] } }));
    planned('cursor', [{ path: '.cursor/hooks.json', content, merge: 'json' }]);
    const { targets } = await convert({ ...claude, to: 'cursor', out: dir });
    expect(targets[0]!.write!.errors[0]!.message).toBe("not valid for cursor: hooks.stop[0] needs 'command'");
  });

  it('catch a problem that only the merged result has', async () => {
    await put('.gemini/settings.json', '{ "mcpServers": [] }');
    const { targets } = await convert({ ...claude, to: 'gemini-cli', out: dir, kinds: ['mcp'] });
    // Replacing the wrong list repairs the file.
    expect(targets[0]!.write!.errors).toEqual([]);

    await put('opencode.json', '{ "mcp": { "docs": { "command": "run", "type": "local" } } }');
    planned('opencode', [{ path: 'opencode.json', content: '{ "mcp": { "docs": { "enabled": true, "type": "remote" } } }', merge: 'json' }]);
    const merged = await convert({ ...claude, to: 'opencode', out: dir });
    expect(merged.targets[0]!.write!.errors[0]!.message).toBe("not valid for opencode: mcp.docs needs 'url'");
  });
});

describe('hooks on events of another harness', () => {
  const bundleWith = (source: HarnessId, ...events: string[]): Bundle => ({
    source, instructions: [], rules: [], skills: [], commands: [], agents: [], mcpServers: [], diagnostics: [],
    hooks: events.map((event) => ({ event: `other:${event}`, type: 'command', command: `echo ${event}`, scope: 'project' })),
  });
  const written = (id: HarnessId, bundle: Bundle) => {
    const { files, diagnostics } = getAdapter(id).plan(bundle, { kinds: ALL });
    return { text: files.map((f) => String(f.content)).join('\n'), dropped: diagnostics.filter((d) => d.code === 'dropped') };
  };

  it('are dropped with a diagnostic instead of written under a name the target does not have', () => {
    const targets = HARNESS_IDS.filter((id) => DOCUMENTED_EVENTS[id] && id !== 'cursor');
    expect(targets.length).toBe(8);
    for (const id of targets) {
      const { text, dropped } = written(id, bundleWith('cursor', 'beforeTabFileRead'));
      expect(text, id).not.toContain('beforeTabFileRead');
      expect(dropped, id).toEqual([expect.objectContaining({ level: 'warn', kind: 'hooks', item: 'other:beforeTabFileRead' })]);
    }
  });

  it('are kept when both harnesses have the event, and in the same harness', () => {
    expect(written('grok', bundleWith('claude-code', 'PostToolUseFailure'))).toMatchObject({ text: expect.stringContaining('PostToolUseFailure'), dropped: [] });
    expect(written('cursor', bundleWith('cursor', 'someNewEvent'))).toMatchObject({ text: expect.stringContaining('someNewEvent'), dropped: [] });
  });

  it('point to an event that differs in case only', () => {
    const { text, dropped } = written('claude-code', bundleWith('copilot', 'postToolUseFailure'));
    expect(text).not.toContain('postToolUseFailure');
    expect(dropped[0]!.message).toContain("its 'PostToolUseFailure' event may be what you want");
  });
});

describe('--no-validate', () => {
  const args = ['--from', 'cursor', '--to', 'claude-code', '--src', fixtureDir('cursor'), '--no-config'];

  it('says that the files were not checked: as text, in JSON and in the report', async () => {
    const report = path.join(dir, 'report.md');
    const shown = runCli(['convert', ...args, '--out', path.join(dir, 'out'), '--no-validate', '--report', report]);
    expect(shown).toMatchObject({ status: 0, stdout: expect.stringMatching(/^WARNING validation: skipped \(--no-validate\)/m) });
    expect(await fs.readFile(report, 'utf8')).toMatch(/^- Validation: skipped \(--no-validate\)/m);
    const json = runCli(['convert', ...args, '--out', dir, '--dry-run', '--no-validate', '--json']);
    expect(JSON.parse(json.stdout)).toMatchObject({ validationSkipped: true });
    const normal = runCli(['convert', ...args, '--out', dir, '--dry-run']);
    expect(normal.stdout).not.toContain('--no-validate');
  });

  it('is a flag of convert only: not of check, and not in the config file', async () => {
    expect(runCli(['check', ...args, '--no-validate']).status).toBe(2);
    for (const key of ['validate', 'noValidate']) {
      await put('.harness-bridge.json', JSON.stringify({ from: 'cursor', to: ['claude-code'], src: '.', [key]: false }));
      const result = runCli(['convert', '--dry-run'], { cwd: dir });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(key);
    }
  });
});

describe('validate CLI', () => {
  it('exits 0 for valid files, 1 for errors and 2 for bad usage', async () => {
    expect(runCli(['validate', '--for', 'cursor', fixtureDir('cursor')])).toMatchObject({ status: 0, stderr: '' });
    expect(runCli(['validate', '--for', 'cursor', dir])).toMatchObject({ status: 0, stdout: expect.stringContaining('no files with a known format found') });

    await put('.cursor/hooks.json', '{ "version": 1, "hooks": { "stop": [{}], "later": [] } }');
    const failed = runCli(['validate', '--for', 'cursor', dir]);
    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain("ERROR .cursor/hooks.json [hooks.stop[0]]: needs 'command' (cursor.md:444)");
    expect(failed.stdout).toContain('1 file(s) checked, 1 error(s), 1 warning(s), 0 note(s)');
    const json = runCli(['validate', '--for', 'cursor', dir, '--json']);
    expect(json.status).toBe(1);
    expect(JSON.parse(json.stdout)).toMatchObject({ harness: 'cursor', valid: false, errors: 1, warnings: 1, files: ['.cursor/hooks.json'] });

    expect(runCli(['validate', dir]).status).toBe(2);
    expect(runCli(['validate', '--for', 'nope', dir]).status).toBe(2);
    expect(runCli(['validate', '--for', 'auto', dir]).status).toBe(2);
    expect(runCli(['validate', '--for', 'cursor', path.join(dir, 'missing')]).status).toBe(1);
  });

  it('never prints a value of a file', async () => {
    const secret = 'sk-sentinel-4711';
    await put('.codex/config.toml', `[mcp_servers.a]\nurl = ["${secret}"]\n[mcp_servers.b]\ncommand = 1\nenv = "${secret}"\nbearer = "${secret}"\n`);
    await put('.codex/hooks.json', `{ "hooks": { "Stop": "${secret}" }, "env": { "KEY": "${secret}" }, "KEY=${secret}": 1`);
    await put('.codex/agents/a.toml', `name = "${secret}`);
    await put('.agents/skills/a/SKILL.md', `---\nname: ${secret}!\ntoken: "${secret}\n---\n`);
    await put('.agents/skills/b/SKILL.md', `---\nname: ${secret}!\ndescription: [x]\nKEY=${secret}: 1\n---\n`);
    await put('.agents/skills/c/agents/openai.yaml', `policy: ${secret}\nKEY=${secret}: 1\n`);
    for (const flags of [[], ['--json']]) {
      const { status, stdout, stderr } = runCli(['validate', '--for', 'codex', dir, ...flags]);
      expect(status).toBe(1);
      expect(stdout).toContain('.agents/skills/c/agents/openai.yaml');
      expect(stdout + stderr).not.toContain('sentinel');
    }
  });
});
