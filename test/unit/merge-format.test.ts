/** S-1: merging planned config into existing files keeps the user's formatting. */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { deepMerge, parseJsonc, writePlannedFiles, type PlannedFile, type WriteResult } from '../../src/index.js';
import { fixtureDir, listFilesRel, makeTempDir, removeDir, runCli } from '../helpers.js';

let out: string;
beforeEach(async () => {
  out = await makeTempDir('hb-format-');
});
afterEach(async () => {
  await removeDir(out);
});

interface Merged {
  text: string;
  result: WriteResult;
  notes: string[];
}

/** Write `existing`, merge `planned` into it and return the new text. */
async function merge(
  name: string,
  kind: NonNullable<PlannedFile['merge']>,
  existing: string,
  planned: string,
): Promise<Merged> {
  const abs = path.join(out, name);
  await fs.writeFile(abs, existing);
  const result = await writePlannedFiles(out, [{ path: name, merge: kind, content: planned }]);
  expect(result.conflicts).toEqual([]);
  expect(result.errors).toEqual([]);
  return { text: await fs.readFile(abs, 'utf8'), result, notes: result.written[0]?.notes ?? [] };
}

const json = (existing: string, planned: unknown): Promise<Merged> =>
  merge('settings.json', 'json', existing, JSON.stringify(planned));
const yaml = (existing: string, planned: string): Promise<Merged> => merge('conf.yml', 'yaml', existing, planned);

describe('JSON/JSONC merges edit in place', () => {
  it('keeps comments, key order, indentation and trailing commas; only touched keys change', async () => {
    const { text, notes } = await json(
      [
        '// header',
        '{',
        '    "zeta": 1, // stays first',
        '    /* about the model */',
        '    "model": "old", // chosen by me',
        '    "mcp": {',
        '        "keep": { "type": "local", "command": ["x"] }, // mine',
        '    },',
        '    // "disabled": true',
        '}',
        '',
      ].join('\n'),
      { model: 'new', mcp: { added: { url: 'https://x' } } },
    );
    expect(text).toBe(
      [
        '// header',
        '{',
        '    "zeta": 1, // stays first',
        '    /* about the model */',
        '    "model": "new", // chosen by me',
        '    "mcp": {',
        '        "keep": { "type": "local", "command": ["x"] }, // mine',
        '        "added": {',
        '            "url": "https://x"',
        '        },',
        '    },',
        '    // "disabled": true',
        '}',
        '',
      ].join('\n'),
    );
    expect(notes).toEqual([]);
  });

  it('leaves the comment of the last property on that property when adding a key', async () => {
    const { text } = await json('{\n  "a": 1 // about a\n}\n', { b: 2 });
    expect(text).toBe('{\n  "a": 1, // about a\n  "b": 2\n}\n');
  });

  it('edits deeply nested keys without touching their siblings', async () => {
    const { text } = await json('{\n\t"a": {\n\t\t"b": {\n\t\t\t"c": 1,\n\t\t\t"d":   2\n\t\t}\n\t},\n\t"e":[1,2]\n}', {
      a: { b: { c: 9, n: null } },
    });
    expect(text).toBe('{\n\t"a": {\n\t\t"b": {\n\t\t\t"c": 9,\n\t\t\t"d":   2,\n\t\t\t"n": null\n\t\t}\n\t},\n\t"e":[1,2]\n}');
  });

  it('keeps CRLF line endings and a BOM', async () => {
    const { text } = await json('\uFEFF{\r\n  // c\r\n  "a": 1\r\n}\r\n', { b: { c: [1, { d: 2 }] } });
    expect(text.startsWith('\uFEFF{\r\n  // c\r\n  "a": 1,\r\n  "b": {\r\n')).toBe(true);
    expect(text.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
    expect(parseJsonc(text.slice(1)).value).toEqual({ a: 1, b: { c: [1, { d: 2 }] } });
  });

  it('replaces arrays, keeps short inline ones inline, and reports comments lost inside them', async () => {
    const { text, notes } = await json('{\n  "flat": ["a", "b"],\n  "long": [\n    1, // one\n    2\n  ]\n}\n', {
      flat: ['c'],
      long: [3],
    });
    expect(text).toBe('{\n  "flat": ["c"],\n  "long": [\n    3\n  ]\n}\n');
    expect(notes).toEqual([
      'the list flat was replaced; entries lost because the converted config does not have them: 2 of 2',
      'the list long was replaced; entries lost because the converted config does not have them: 2 of 2',
      '1 comment(s) inside replaced values were not kept',
    ]);
  });

  it.each([
    ['packed', '{"a":1}', '{"a":1,"b":{"c":[1]}}'],
    ['spaced', '{ "a": 1 }', '{ "a": 1, "b": { "c": [1] } }'],
    ['spaced with trailing comma', '{ "a": 1, }', '{ "a": 1, "b": { "c": [1] }, }'],
  ])('keeps a single-line document on one line (%s)', async (_name, existing, expected) => {
    expect((await json(existing, { b: { c: [1] } })).text).toBe(expected);
  });

  it.each([
    ['empty file', ''],
    ['blank file', '\n'],
    ['comment-only file', '// todo\n'],
    ['BOM only', '\uFEFF'],
    ['empty object', '{}'],
    ['object with only a comment', '{\n  // todo\n}\n'],
    ['object with an inline comment', '{ /* todo */ }'],
    ['line comment before the closing brace', '{"z":{"y":1 // todo\n}}'],
  ])('merges into an %s and keeps its comments', async (_name, existing) => {
    const planned = { a: { b: 1 }, z: { x: [2] } };
    const { text, notes } = await json(existing, planned);
    const parsed = parseJsonc(text.replace(/^\uFEFF/, ''));
    expect(parsed.errors).toEqual([]);
    expect(parsed.value).toEqual(deepMerge(existing.includes('"z"') ? { z: { y: 1 } } : {}, planned));
    expect(text.includes('todo')).toBe(existing.includes('todo'));
    expect(text.startsWith('\uFEFF')).toBe(existing.startsWith('\uFEFF'));
    expect(notes).toEqual([]);
  });

  it('gives duplicated keys the value deepMerge computes', async () => {
    const { text } = await json('{\n  "a": 1,\n  "a": 2\n}\n', { a: 3 });
    expect(parseJsonc(text)).toMatchObject({ errors: [], value: { a: 3 } });
  });

  it('is byte-identical when nothing changes, whatever the formatting', async () => {
    const existing = '\uFEFF{"b" :1,\r\n // c\n   "a":[ 1,2, ],}';
    const abs = path.join(out, 'settings.json');
    await fs.writeFile(abs, existing);
    const before = await fs.stat(abs);
    const result = await writePlannedFiles(out, [{ path: 'settings.json', merge: 'json', content: '{"a":[1,2]}' }]);
    expect(result.written).toEqual([{ path: 'settings.json', action: 'merged' }]);
    expect(await fs.readFile(abs, 'utf8')).toBe(existing);
    expect((await fs.stat(abs)).ino).toBe(before.ino);
  });

  it('is idempotent: merging the same plan again changes nothing', async () => {
    const planned = { a: { n: 1 }, list: [{ x: 1 }, 'y'] };
    const first = await json('{\n  // c\n  "a": { "m": 0 }, // d\n}\n', planned);
    expect((await json(first.text, planned)).text).toBe(first.text);
  });
});

describe('existing config under another accepted name', () => {
  const plan: PlannedFile = { path: 'opencode.json', merge: 'json', content: '{"model":"new"}' };

  it('merges into opencode.jsonc instead of creating opencode.json', async () => {
    await fs.writeFile(path.join(out, 'opencode.jsonc'), '{\n  // mine\n  "theme": "x",\n}\n');
    const res = await writePlannedFiles(out, [plan]);
    expect(await listFilesRel(out)).toEqual(['opencode.jsonc']);
    expect(await fs.readFile(path.join(out, 'opencode.jsonc'), 'utf8')).toBe(
      '{\n  // mine\n  "theme": "x",\n  "model": "new",\n}\n',
    );
    expect(res.written).toMatchObject([{ path: 'opencode.jsonc', plannedPath: 'opencode.json', action: 'merged' }]);
    expect(res.written[0]?.notes?.join()).toMatch(/instead of creating opencode\.json/);
  });

  it('also works in the user-scope directory', async () => {
    const dir = path.join(out, '.config', 'opencode');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'opencode.jsonc'), '{}');
    const res = await writePlannedFiles(out, [{ ...plan, path: '.config/opencode/opencode.json' }]);
    expect(res.written[0]?.path).toBe('.config/opencode/opencode.jsonc');
    expect(await listFilesRel(out)).toEqual(['.config/opencode/opencode.jsonc']);
  });

  it('picks opencode.jsonc when both exist, leaves the other alone and says so', async () => {
    await fs.writeFile(path.join(out, 'opencode.json'), '{"model":"a"}');
    await fs.writeFile(path.join(out, 'opencode.jsonc'), '{"model":"b"}');
    const res = await writePlannedFiles(out, [plan]);
    expect(await fs.readFile(path.join(out, 'opencode.json'), 'utf8')).toBe('{"model":"a"}');
    expect(await fs.readFile(path.join(out, 'opencode.jsonc'), 'utf8')).toBe('{"model":"new"}');
    expect(res.written[0]?.notes?.join()).toMatch(/both opencode\.json and opencode\.jsonc exist/);
  });

  it('refuses an opencode.jsonc symlink like any other symlink target', async () => {
    const outside = await makeTempDir('hb-outside-');
    try {
      await fs.writeFile(path.join(outside, 'x.jsonc'), '{}');
      await fs.symlink(path.join(outside, 'x.jsonc'), path.join(out, 'opencode.jsonc'));
      const res = await writePlannedFiles(out, [plan], { force: true });
      expect(res.conflicts).toMatchObject([{ path: 'opencode.jsonc' }]);
      expect(await fs.readFile(path.join(outside, 'x.jsonc'), 'utf8')).toBe('{}');
    } finally {
      await removeDir(outside);
    }
  });
});

describe('YAML merges touch only changed keys', () => {
  const source = [
    '# header',
    'model:   "gpt"   # inline',
    '',
    '',
    '# files to read',
    'read:',
    '- A.md # guide',
    '- B.md',
    '',
    '# shared',
    'base: &b { x: 1 }',
    'use: *b',
    '# end',
    '',
  ].join('\n');

  it('keeps comments, blank lines, anchors and the source of untouched entries', async () => {
    const { text, notes } = await yaml(source, 'read: [C.md]\nadded: 1\n');
    expect(text).toBe(source.replace('- B.md\n', '- B.md\n- C.md\n') + 'added: 1\n');
    expect(notes).toEqual([]);
  });

  it('is byte-identical when nothing changes, including a scalar read:', async () => {
    expect((await yaml(source, 'read: [B.md]\nuse: {x: 1}\n')).text).toBe(source);
    expect((await yaml('read:   A.md\n', 'read: [A.md]\n')).text).toBe('read:   A.md\n');
  });

  it('turns a scalar read: into a list and keeps its comment', async () => {
    expect((await yaml('read: A.md # guide\n', 'read: [B.md]\n')).text).toBe('read:\n  - A.md # guide\n  - B.md\n');
  });

  it('updates customModes by slug and keeps comments of the other modes', async () => {
    const { text } = await yaml(
      'customModes:\n  # mine\n  - slug: a # sa\n    name: A\n  # theirs\n  - slug: b\n    name: B\n    old: 1\n',
      'customModes:\n  - {slug: b, name: B2}\n  - {slug: c, name: C}\n',
    );
    expect(text).toBe(
      'customModes:\n  # mine\n  - slug: a # sa\n    name: A\n  # theirs\n  - slug: b\n    name: B2\n  - slug: c\n    name: C\n',
    );
  });

  it('keeps CRLF and a BOM', async () => {
    const { text } = await yaml('\uFEFF# c\r\nread: [A.md, B.md]\r\nz: 1\r\n', 'read: [C.md]\n');
    expect(text).toBe('\uFEFF# c\r\nread: [A.md, B.md, C.md]\r\nz: 1\r\n');
  });

  it('merges into empty and comment-only files', async () => {
    expect((await yaml('', 'a: 1\n')).text).toBe('a: 1\n');
    expect((await yaml('# todo\n', 'a: 1\n')).text).toBe('# todo\na: 1\n');
  });

  it('keeps other values intact and says so when a changed value is aliased elsewhere', async () => {
    const { text, notes } = await yaml(source, 'base: {x: 5}\n');
    expect(parseYaml(text)).toEqual({ model: 'gpt', read: ['A.md', 'B.md'], base: { x: 5 }, use: { x: 1 } });
    expect(text).toContain('# header');
    expect(notes.join()).toMatch(/aliases were replaced/);
  });
});

describe('TOML merges', () => {
  const source = '# mine\nmodel = "a" # m\n\n[t]\nwhen = 2020-01-01\n';

  it('is byte-identical when nothing changes', async () => {
    const { text, notes } = await merge('c.toml', 'toml', source, 'model = "a"\n[t]\nwhen = 2020-01-01\n');
    expect(text).toBe(source);
    expect(notes).toEqual([]);
  });

  it('rewrites changed files, keeps every value and reports the lost formatting', async () => {
    const { text, notes } = await merge('c.toml', 'toml', source, 'model = "b"\n');
    expect(parseToml(text)).toEqual(parseToml(source.replace('"a"', '"b"')));
    expect(text).toContain('when = 2020-01-01\n');
    expect(notes.join()).toMatch(/comments and original formatting were not kept/);
  });

  it('has nothing to report when the file had no comments or custom formatting', async () => {
    expect((await merge('c.toml', 'toml', 'a = 1\n', 'b = 2\n')).notes).toEqual([]);
  });

  it('prints the note in the CLI output, --json and the report', async () => {
    const config = path.join(out, '.codex', 'config.toml');
    const report = path.join(out, 'report.md');
    const args = ['convert', '--from', 'claude-code', '--to', 'codex', '--kinds', 'mcp', '--src', fixtureDir('claude-code'), '--out', out];
    await fs.mkdir(path.dirname(config));
    for (const [extra, read] of [
      [[], async (stdout: string) => stdout],
      [['--json'], async (stdout: string) => JSON.stringify(JSON.parse(stdout).targets[0].write.written)],
      [['--report', report], async () => fs.readFile(report, 'utf8')],
    ] as const) {
      await fs.writeFile(config, '# mine\nmodel = "a"\n');
      const res = runCli([...args, ...extra]);
      expect(res.status, res.stderr).toBe(0);
      expect(await read(res.stdout)).toMatch(/TOML was re-serialized/);
    }
  });
});

describe('append-md merges', () => {
  it('uses the line endings of the file and does not append twice', async () => {
    const first = await merge('N.md', 'append-md', '# A\r\n', '## B\ntext\n');
    expect(first.text).toBe('# A\r\n\r\n## B\r\ntext\r\n');
    expect((await merge('N.md', 'append-md', first.text, '## B\ntext\n')).text).toBe(first.text);
  });
});
