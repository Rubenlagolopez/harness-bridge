import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { generatedParts, READMES, withParts } from '../../scripts/docs-notes.js';
import { HARNESS_IDS } from '../../src/index.js';
import { PROJECT_ROOT } from '../helpers.js';

describe('generated parts of the READMEs', () => {
  for (const [name, words] of Object.entries(READMES)) {
    it(`${name} is up to date (npm run docs:notes)`, async () => {
      const text = (await fs.readFile(path.join(PROJECT_ROOT, name), 'utf8')).replace(/\r\n/g, '\n');
      expect(withParts(text, await generatedParts(words))).toBe(text);
    });

    it(`${name} names every harness, and has a word for everything explain says in words`, async () => {
      const { support = '', losses = '' } = await generatedParts(words);
      for (const id of HARNESS_IDS) {
        expect(support).toContain(`| \`${id}\` |`);
        expect(losses.includes(`| \`${id}\` |`)).toBe(id !== 'claude-code');
      }
      if (name !== 'README.md') expect(losses).not.toMatch(/ (and|arguments|output|contents|hooks HTTP hooks|servers)\b(?!`)/);
    });
  }

  it('only change between their markers', () => {
    const text = 'a\n<!-- generated:x (how) -->\nold\n<!-- /generated:x -->\nb\n';
    const updated = withParts(text, { x: 'new' });
    expect(updated).toBe('a\n<!-- generated:x (how) -->\n\nnew\n\n<!-- /generated:x -->\nb\n');
    expect(withParts(updated, { x: 'new' })).toBe(updated);
    expect(() => withParts(text, { y: 'new' })).toThrow("no 'y' markers");
  });
});
