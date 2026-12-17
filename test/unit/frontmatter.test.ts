import { describe, expect, it } from 'vitest';
import {
  asBoolean,
  asStringList,
  asStringRecord,
  parseFrontmatter,
  serializeFrontmatter,
} from '../../src/util/frontmatter.js';

describe('frontmatter', () => {
  it('parses plain markdown with no frontmatter', () => {
    const r = parseFrontmatter('# Title\n\nBody text\n');
    expect(r.hasFrontmatter).toBe(false);
    expect(r.data).toEqual({});
    expect(r.body).toBe('# Title\n\nBody text\n');
    expect(r.error).toBeUndefined();
  });

  it('parses YAML frontmatter and keeps the body after the closing delimiter', () => {
    const text = '---\nname: deploy\ndescription: Deploy it\ntags:\n  - a\n  - b\n---\n\n# Body\n';
    const r = parseFrontmatter(text);
    expect(r.hasFrontmatter).toBe(true);
    expect(r.data).toEqual({ name: 'deploy', description: 'Deploy it', tags: ['a', 'b'] });
    expect(r.body).toBe('\n# Body\n');
    expect(r.error).toBeUndefined();
  });

  it('handles CRLF line endings', () => {
    const r = parseFrontmatter('---\r\nname: x\r\n---\r\nBody\r\n');
    expect(r.data).toEqual({ name: 'x' });
    expect(r.body).toBe('Body\r\n');
  });

  it('reports invalid YAML frontmatter and still strips the block', () => {
    const r = parseFrontmatter('---\nname: [unclosed\n---\nBody\n');
    expect(r.hasFrontmatter).toBe(true);
    expect(r.error).toBeTruthy();
    expect(r.data).toEqual({});
    expect(r.body).toBe('Body\n');
  });

  it('reports non-mapping frontmatter', () => {
    const r = parseFrontmatter('---\n- one\n- two\n---\nBody\n');
    expect(r.error).toBeTruthy();
    expect(r.data).toEqual({});
    expect(r.body).toBe('Body\n');
  });

  it('treats an opening delimiter without a closing one as plain markdown', () => {
    const r = parseFrontmatter('---\njust text\n');
    expect(r.hasFrontmatter).toBe(false);
    expect(r.body).toBe('---\njust text\n');
  });

  it('only recognises frontmatter on the first line', () => {
    const r = parseFrontmatter('\n---\nname: x\n---\nBody\n');
    expect(r.hasFrontmatter).toBe(false);
    expect(r.body).toContain('name: x');
  });

  it('serializes and re-parses without losing fields or body', () => {
    const data = { name: 'pdf-processing', description: 'A long description', metadata: { author: 'me', version: '1.0' }, allow: true };
    const body = '# Heading\n\nText with `code`.\n';
    const out = serializeFrontmatter(data, body);
    expect(out.startsWith('---\n')).toBe(true);
    const parsed = parseFrontmatter(out);
    expect(parsed.error).toBeUndefined();
    expect(parsed.data).toEqual(data);
    expect(parsed.body).toBe(body);
  });

  it('emits no frontmatter block for empty data and adds a trailing newline', () => {
    expect(serializeFrontmatter({}, 'Body')).toBe('Body\n');
    expect(serializeFrontmatter({}, '')).toBe('');
    expect(serializeFrontmatter({ a: undefined }, 'Body')).toBe('Body\n');
  });

  it('coerces lenient scalar/list/record helpers', () => {
    expect(asBoolean('yes')).toBe(true);
    expect(asBoolean('OFF')).toBe(false);
    expect(asBoolean('1')).toBe(true);
    expect(asBoolean(0)).toBe(false);
    expect(asBoolean('maybe')).toBeUndefined();
    expect(asStringList('tests/**, e2e/**', { split: 'comma' })).toEqual(['tests/**', 'e2e/**']);
    expect(asStringList('Read Grep', { split: 'whitespace' })).toEqual(['Read', 'Grep']);
    expect(asStringList(['a', 'b'])).toEqual(['a', 'b']);
    expect(asStringRecord({ a: 'x', b: 2, c: true, d: { nested: 1 } })).toEqual({ a: 'x', b: '2', c: 'true' });
    expect(asStringRecord('nope')).toBeUndefined();
  });
});
