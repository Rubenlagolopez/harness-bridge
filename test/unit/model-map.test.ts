import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseToml } from 'smol-toml';
import {
  getAdapter,
  implementedAdapters,
  parseFrontmatter,
  parseModelMap,
  writeHarness,
  type Bundle,
  type HarnessId,
} from '../../src/index.js';
import { ALL, makeTempDir, removeDir, runCli } from '../helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

function bundleWith(model: string, extra?: Bundle['agents'][number]['extra']): Bundle {
  return {
    source: 'claude-code',
    instructions: [],
    rules: [],
    skills: [],
    commands: [{ name: 'cmd', scope: 'project', description: 'd', body: 'b', model }],
    agents: [{ name: 'agent', scope: 'project', description: 'd', body: 'b', model, extra }],
    mcpServers: [],
    hooks: [],
    diagnostics: [],
  };
}

const modelDiags = (id: HarnessId, bundle: Bundle, modelMap?: Record<string, string>) =>
  getAdapter(id).plan(bundle, { kinds: ALL, modelMap }).diagnostics.filter((d) => d.code === 'model');

describe('parseModelMap (C-3)', () => {
  it('splits entries on commas and at the first "=" only', () => {
    expect(parseModelMap(['sonnet=claude-sonnet-5-5, opus = x=y', 'haiku=h'])).toEqual({
      sonnet: 'claude-sonnet-5-5',
      opus: 'x=y',
      haiku: 'h',
    });
  });

  it('keeps commas inside brackets and colons of model names', () => {
    expect(parseModelMap(['opus=claude-opus-5[effort=high,context=300k],codex:opus=c,qwen3:8b=q:1'])).toEqual({
      opus: 'claude-opus-5[effort=high,context=300k]',
      'codex:opus': 'c',
      'qwen3:8b': 'q:1',
    });
  });

  it.each(['', 'sonnet', '=x', 'sonnet=', 'sonnet= ', 'a=b,', ',a=b', 'codex:=x'])('rejects %j', (value) => {
    expect(() => parseModelMap([value])).toThrow(/Invalid model mapping/);
  });

  it('rejects duplicates, also across values', () => {
    expect(() => parseModelMap(['a=b,a=b'])).toThrow("Duplicate model mapping for 'a'");
    expect(() => parseModelMap(['a=b', 'a=c'])).toThrow(/Duplicate/);
    expect(parseModelMap(['a=b,codex:a=c'])).toEqual({ a: 'b', 'codex:a': 'c' });
  });

  it('is safe for names of object members', () => {
    expect(Object.entries(parseModelMap(['__proto__=x']))).toEqual([['__proto__', 'x']]);
    expect(modelDiags('claude-code', bundleWith('constructor'), {})[0]?.level).toBe('warn');
  });
});

describe('model map in every adapter (C-3)', () => {
  const mapped = 'vendor/mapped-model';

  it.each(implementedAdapters().map((a) => a.id))('%s: writes the mapped model or reports the drop', (id) => {
    const bundle = bundleWith('sonnet');
    const before = getAdapter(id).plan(bundle, { kinds: ALL });
    const after = getAdapter(id).plan(bundle, { kinds: ALL, modelMap: { sonnet: mapped } });
    for (const kind of ['commands', 'agents'] as const) {
      const d = after.diagnostics.filter((x) => x.code === 'model' && x.kind === kind);
      for (const x of d) {
        if (x.level === 'info') expect(x.message).toMatch(/'sonnet'.*'vendor\/mapped-model'/);
        else expect(x.message).toMatch(/dropped/);
      }
      const passedThrough = before.diagnostics.some((x) => x.code === 'model' && x.kind === kind && !/dropped/.test(x.message));
      if (passedThrough) expect(d.map((x) => x.level)).toEqual(['info']);
    }
    // Wherever the original model was written, the mapped one is.
    const text = after.files.map((f) => String(f.content)).join('\n');
    expect(text).not.toMatch(/model\W+sonnet/);
    if (after.diagnostics.some((x) => x.level === 'info' && x.code === 'model')) expect(text).toContain('mapped-model');
    // The bundle is shared between targets and must not change.
    expect(bundle).toEqual(bundleWith('sonnet'));
  });

  it('leaves unmapped models exactly as without a map', () => {
    for (const { id } of implementedAdapters()) {
      const bundle = bundleWith('haiku');
      expect(getAdapter(id).plan(bundle, { kinds: ALL, modelMap: { sonnet: 'x', 'codex:opus': 'y' } })).toEqual(
        getAdapter(id).plan(bundle, { kinds: ALL }),
      );
    }
  });

  it('prefers the entry for the target', () => {
    const modelMap = { sonnet: 'general', 'codex:sonnet': 'special' };
    expect(modelDiags('codex', bundleWith('sonnet'), modelMap).some((d) => d.message.includes("'special'"))).toBe(true);
    expect(modelDiags('cursor', bundleWith('sonnet'), modelMap).some((d) => d.message.includes("'general'"))).toBe(true);
  });

  it('replaces an OpenCode model object and splits the variant for V1', () => {
    const extra = { opencode: { modelObject: { providerID: 'p', model: 'old', variant: 'high' } } };
    const plan = getAdapter('opencode').plan({ ...bundleWith('p/old#high', extra), source: 'opencode' }, {
      kinds: ['agents'],
      modelMap: { 'p/old#high': 'q/new#low' },
    });
    expect(parseFrontmatter(String(plan.files[0]?.content)).data).toMatchObject({ model: 'q/new', variant: 'low' });
  });

  it('says so when Zed cannot hold the mapped model', () => {
    const [, d] = modelDiags('zed', bundleWith('sonnet'), { sonnet: 'no-provider' });
    expect(d?.level).toBe('warn');
    expect(d?.message).toMatch(/'no-provider' \(mapped from 'sonnet'\).*dropped/);
  });

  it('maps the model in skill frontmatter of the same harness', async () => {
    const src = await makeTempDir();
    dirs.push(src);
    await fs.mkdir(path.join(src, '.claude/skills/s'), { recursive: true });
    await fs.writeFile(path.join(src, '.claude/skills/s/SKILL.md'), '---\ndescription: d\nmodel: opus\n---\nb\n');
    const bundle = await getAdapter('claude-code').read(src, { scope: 'project', kinds: ALL });
    const { files } = await writeHarness('claude-code', bundle, { dryRun: true, modelMap: { opus: 'claude-opus-5-5' } });
    expect(parseFrontmatter(String(files[0]?.content)).data.model).toBe('claude-opus-5-5');
  });

  it('writes hostile values as data', () => {
    const evil = 'x"\nsandbox_mode = "danger" #${HOME}`id`\n---\nadmin: true';
    const codex = getAdapter('codex').plan(bundleWith('sonnet'), { kinds: ['agents'], modelMap: { sonnet: evil } });
    const toml = parseToml(String(codex.files.find((f) => f.path.endsWith('.toml'))?.content));
    expect(toml.model).toBe(evil);
    expect(toml.sandbox_mode).toBeUndefined();
    const claude = getAdapter('claude-code').plan(bundleWith('sonnet'), { kinds: ['agents'], modelMap: { sonnet: evil } });
    const { data } = parseFrontmatter(String(claude.files[0]?.content));
    expect(data.model).toBe(evil);
    expect(data.admin).toBeUndefined();
  });
});

describe('--model-map (C-3)', () => {
  const args = ['convert', '--from', 'claude-code', '--to', 'codex', '--src', 'test/fixtures/claude-code', '--dry-run'];

  it('is repeatable', () => {
    const res = runCli([...args, '--model-map', 'opus=o', '--model-map', 'codex:sonnet=gpt=1']);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('model = "gpt=1"');
    expect(res.stdout).toContain("Model 'sonnet' for 'code-reviewer' mapped to 'gpt=1'");
  });

  it.each([['sonnet'], ['a=b,a=c'], ['']])('exits 2 for %j', (value) => {
    const res = runCli([...args, '--model-map', value]);
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('--model-map');
    expect(res.stdout).toBe('');
  });
});
