/** W-4: `explain` shows what a conversion keeps and loses, derived from the real adapters. */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ARTIFACT_KINDS,
  CANONICAL_EVENTS,
  explain,
  findCanonicalPlaceholders,
  getAdapter,
  HARNESS_IDS,
  type ArtifactKind,
  type ExplainedKind,
  type HarnessId,
} from '../../src/index.js';
import { itemsOf, UNEXPLAINED } from '../../src/explain.js';
import { sampleBundle } from '../../src/explain-sample.js';
import { makeTempDir, PROJECT_ROOT, removeDir, runCli } from '../helpers.js';

let tmp: string;
beforeEach(async () => {
  tmp = await makeTempDir('hb-explain-');
  // The second one is for Windows.
  for (const name of ['TMPDIR', 'TEMP']) vi.stubEnv(name, tmp);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  const left = (await fs.readdir(tmp)).filter((name) => name.startsWith('harness-bridge-'));
  expect(left, 'temporary files left behind').toEqual([]);
  await removeDir(tmp);
});

async function one(from: HarnessId, to: HarnessId, kind: ArtifactKind): Promise<ExplainedKind> {
  return (await explain({ from, to, kinds: [kind] })).targets[0]!.kinds[0]!;
}
const names = (changes: ExplainedKind['lost']): string[] => changes.flatMap((c) => c.what);

describe('the sample project', () => {
  /** Property names, and the values of string unions, of every interface in the IR. */
  async function irFields(): Promise<Map<string, Map<string, string[]>>> {
    const file = path.join(PROJECT_ROOT, 'src', 'ir', 'types.ts');
    const source = ts.createSourceFile(file, await fs.readFile(file, 'utf8'), ts.ScriptTarget.Latest);
    const interfaces = new Map<string, Map<string, string[]>>();
    source.forEachChild((node) => {
      if (!ts.isInterfaceDeclaration(node)) return;
      const fields = new Map<string, string[]>();
      for (const member of node.members) {
        if (!ts.isPropertySignature(member) || !ts.isIdentifier(member.name)) continue;
        const options = member.type && ts.isUnionTypeNode(member.type) ? member.type.types : [];
        fields.set(member.name.text, options.flatMap((o) => (ts.isLiteralTypeNode(o) && ts.isStringLiteral(o.literal) ? [o.literal.text] : [])));
      }
      interfaces.set(node.name.text, fields);
    });
    return interfaces;
  }

  // Where each interface is used in a bundle; `Base` is part of the first six.
  const bundle = sampleBundle('claude-code');
  const items: Record<string, object[]> = {
    Instruction: bundle.instructions,
    Rule: bundle.rules,
    Skill: bundle.skills,
    SkillFile: bundle.skills.flatMap((s) => s.files),
    Command: bundle.commands,
    Agent: bundle.agents,
    McpServer: bundle.mcpServers,
    McpOAuth: bundle.mcpServers.flatMap((s) => s.oauth ?? []),
    Hook: bundle.hooks,
    Permissions: [bundle.permissions!],
  };
  /** Adapters fill these in themselves. */
  const ADAPTER_FIELDS = ['sourcePath', 'extra', 'unread', 'ordered'];
  /** Interfaces that hold no artifact fields. */
  const OTHER = ['Diagnostic', 'Bundle', 'Base', 'PlannedFile', 'PlanOptions', 'Adapter'];

  it('uses every field of the IR, and every value of the fields that select a variant', async () => {
    const ir = await irFields();
    expect([...ir.keys()].sort(), 'a new interface needs a place in the sample or in OTHER').toEqual([...Object.keys(items), ...OTHER].sort());
    const missing: string[] = [];
    for (const [name, used] of Object.entries(items)) {
      for (const [field, options] of ir.get(name)!) {
        if (ADAPTER_FIELDS.includes(field)) continue;
        const values = used.map((item) => (item as Record<string, unknown>)[field]).filter((v) => v !== undefined);
        if (values.length === 0 || values.every((v) => Array.isArray(v) && v.length === 0)) missing.push(`${name}.${field}`);
        // One agent shows the field; its modes are values, not variants.
        if (name !== 'Agent') missing.push(...options.filter((o) => !values.includes(o)).map((o) => `${name}.${field} = ${o}`));
      }
    }
    expect(missing).toEqual([]);
  });

  it('uses every kind, hook event and placeholder', () => {
    for (const kind of ARTIFACT_KINDS) expect(itemsOf(bundle, kind).length, kind).toBeGreaterThan(0);
    expect(CANONICAL_EVENTS.filter((event) => !bundle.hooks.some((h) => h.event === event && h.type === 'command'))).toEqual([]);
    for (const { body } of [...bundle.skills, ...bundle.commands]) {
      expect(new Set(findCanonicalPlaceholders(body).map((p) => p.token.type))).toEqual(new Set(['args', 'arg', 'argname', 'shell', 'file', 'input']));
    }
  });
});

describe('explain', () => {
  it('tells kept, approximated and lost apart, with the reason a conversion gives', async () => {
    const skills = await one('claude-code', 'codex', 'skills');
    expect(skills.result).toBe('partly');
    expect(skills.kept.fields).toEqual(expect.arrayContaining(['description', 'body', 'files', 'disableModelInvocation']));
    expect(names(skills.lost)).toEqual(expect.arrayContaining(['paths', 'allowedTools', 'license', 'shell output', 'named arguments']));
    expect(skills.lost.find((c) => c.what.includes('license'))!.why).toBe("Skill license 'MIT' is not supported by Codex SKILL.md");

    const mcp = await one('claude-code', 'codex', 'mcp');
    expect(mcp.kept.items).toEqual(['http-server', 'stdio-server']);
    expect(names(mcp.approximated)).toEqual(['timeoutMs']);
    expect(names(mcp.lost)).toEqual(['oauth.authServerMetadataUrl', 'sse-server']);
    expect(mcp.kept.fields).toEqual(expect.arrayContaining(['oauth.clientId', 'oauth.callbackPort', 'oauth.scopes', 'headersHelper']));

    const hooks = await one('claude-code', 'codex', 'hooks');
    expect(hooks.kept.items).toContain('preToolUse');
    expect(names(hooks.lost)).toEqual(['sessionStart (prompt)', 'preToolUse (http)', 'notification', 'fileSave']);

    expect(await one('claude-code', 'cursor', 'rules')).toMatchObject({ result: 'kept', approximated: [], lost: [] });
    expect((await one('claude-code', 'codex', 'rules')).result).toBe('approximated');
    expect((await one('claude-code', 'aider', 'agents')).result).toBe('lost');
  });

  it('names the variant when only some of them change', async () => {
    const mcp = await one('claude-code', 'cursor', 'mcp');
    expect(mcp.kept.fields).toContain('transport');
    expect(names(mcp.approximated)).toEqual(['transport of sse-server']);
  });

  it('shows a disabled server next to the others, and the fields they share', async () => {
    const cursor = await one('opencode', 'cursor', 'mcp');
    expect(names(cursor.lost)).toContain('disabled-server');
    expect(cursor.kept.items).toEqual(['http-server', 'stdio-server']);
    expect(cursor.kept.fields).toEqual(expect.arrayContaining(['oauth.clientId', 'oauth.clientSecret']));
    const kiro = await one('kiro', 'codex', 'mcp');
    expect(kiro.kept.items).toContain('disabled-server');
    expect(kiro.kept.fields).toEqual(expect.arrayContaining(['enabled', 'startupTimeoutMs']));
    expect(names(kiro.lost)).toContain('autoApproveTools');
  });

  it('only shows what the source harness can hold', async () => {
    expect(await one('aider', 'claude-code', 'skills')).toEqual({
      kind: 'skills', result: 'absent', kept: { items: [], fields: [] }, approximated: [], lost: [],
    });
    // Cursor turns commands into skills, but has none itself.
    expect((await one('cursor', 'claude-code', 'commands')).result).toBe('absent');
    const agents = await one('cursor', 'claude-code', 'agents');
    expect(JSON.stringify(agents)).not.toContain('disallowedTools');
  });

  it('gives remarks about the whole target once', async () => {
    const { targets } = await explain({ from: 'claude-code', to: 'roo-code' });
    expect(targets[0]!.notes.filter((n) => n.includes('archived'))).toHaveLength(1);
    expect(JSON.stringify(targets[0]!.kinds)).not.toContain('archived');
  });

  it('agrees with every pair of adapters, and knows every change they do not report', async () => {
    const unexplained = new Map<string, Set<HarnessId>>();
    for (const from of HARNESS_IDS) {
      const { targets } = await explain({ from, to: HARNESS_IDS.filter((id) => id !== from) });
      for (const { id, kinds } of targets) {
        for (const kind of kinds) {
          const where = `${from} -> ${id} ${kind.kind}`;
          if (kind.result === 'absent') continue;
          expect(getAdapter(from).supports[kind.kind], where).not.toBe('none');
          if (getAdapter(id).supports[kind.kind] === 'none') expect(['approximated', 'lost'], where).toContain(kind.result);
          expect(kind.result === 'kept', where).toBe(kind.approximated.length + kind.lost.length === 0);
          // Nothing may point to the temporary files.
          expect(JSON.stringify(kind), where).not.toContain(path.basename(tmp));
          for (const { what, why } of kind.approximated) {
            if (why !== UNEXPLAINED) continue;
            const key = `${id} ${kind.kind} ${what.map((w) => w.replace(/ of .*/, '')).join(', ')}`;
            unexplained.set(key, (unexplained.get(key) ?? new Set<HarnessId>()).add(from));
          }
        }
      }
    }
    expect([...unexplained.keys()].sort()).toEqual([
      // Custom agents are always subagents there; another mode is reported.
      'claude-code agents mode',
      'codex agents mode',
      'gemini-cli agents mode',
      // The diagnostic about `activation` says that the globs are now in the text.
      'grok rules globs',
      // `read` and `grep` are the same group of tools.
      'roo-code agents tools',
      'roo-code rules globs',
      'windsurf agents mode',
    ]);
  }, 120_000);
});

describe('explain CLI', () => {
  it('prints a short overview and the reasons', () => {
    const { status, stdout, stderr } = runCli(['explain', '--from', 'claude-code', '--to', 'codex,aider', '--kinds', 'mcp,rules'], { cwd: tmp });
    expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
    expect(stdout).toMatch(/^ +codex +aider\nmcp +partly kept +lost\nrules +approximated +approximated\n/);
    expect(stdout).toContain('    - sse-server: Codex supports only stdio and Streamable HTTP MCP transports');
    expect(stdout).toContain('    - everything: MCP server');
    expect(stdout.split('\n').length).toBeLessThan(30);
  });

  it('has --json and rejects bad usage', () => {
    const { status, stdout } = runCli(['explain', '--from', 'claude-code', '--to', 'cursor', '--json'], { cwd: tmp });
    expect(status).toBe(0);
    const result = JSON.parse(stdout) as Awaited<ReturnType<typeof explain>>;
    expect(result.from).toBe('claude-code');
    expect(result.targets[0]!.kinds.map((k) => k.kind)).toEqual([...ARTIFACT_KINDS]);
    for (const args of [['--from', 'claude-code'], ['--from', 'auto', '--to', 'cursor'], ['--from', 'x', '--to', 'cursor'], ['--from', 'cursor', '--to', 'x'], ['--from', 'cursor', '--to', 'grok', '--kinds', 'x']]) {
      expect(runCli(['explain', ...args], { cwd: tmp }).status, args.join(' ')).toBe(2);
    }
  });
});
