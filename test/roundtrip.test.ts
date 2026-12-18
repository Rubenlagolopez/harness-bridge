import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { HARNESS_IDS, implementedAdapters } from '../src/index.js';
import {
  ALL,
  fixtureDir,
  fixtureExists,
  makeTempDir,
  removeDir,
  stripForCompare,
  writePlan,
} from './helpers.js';

/**
 * Round-trip: read fixture -> plan to same harness -> write to a fresh dir ->
 * read again -> IR deep-equal ignoring sourcePath (and read diagnostics).
 * Covers every registered adapter that implements at least one kind, so a new
 * adapter is picked up automatically once it has a fixture directory.
 */
describe('round-trip: A -> IR -> A for every implemented adapter', () => {
  for (const adapter of implementedAdapters()) {
    it(`${adapter.id}: fixture -> IR -> same harness produces an identical IR`, async () => {
      expect(await fixtureExists(adapter.id), `missing fixture directory test/fixtures/${adapter.id}`).toBe(true);

      const first = await adapter.read(fixtureDir(adapter.id), { scope: 'project', kinds: ALL });
      // Copilot reads legacy prompt files as commands; emit prompts again so the
      // fixture round-trips (the default now converts commands to skills, which
      // is covered by the copilot adapter unit tests). OpenCode's fixture is
      // native V2, so round-trip with the V2 dialect (the default V1 dialect is
      // covered by opencode unit tests).
      const options =
        adapter.id === 'copilot'
          ? { copilot: { legacyPrompts: true } }
          : adapter.id === 'opencode'
            ? { opencode: { configVersion: 2 } }
            : undefined;
      const plan = adapter.plan(first, { kinds: ALL, options });
      const out = await makeTempDir(`hb-rt-${adapter.id}-`);
      try {
        await writePlan(out, plan.files);
        const second = await adapter.read(out, { scope: 'project', kinds: ALL });

        // The regenerated tree must read without parse errors.
        const bad = second.diagnostics.filter((d) => d.level === 'error' || d.code === 'parse-error');
        expect(bad, `second read diagnostics: ${JSON.stringify(bad)}`).toEqual([]);

        expect(stripForCompare(second)).toEqual(stripForCompare(first));
        expect(isDeepStrictEqual(stripForCompare(second), stripForCompare(first))).toBe(true);
      } finally {
        await removeDir(out);
      }
    });
  }

  it('covers all 14 registered adapters', () => {
    expect(implementedAdapters().map((a) => a.id)).toEqual([...HARNESS_IDS]);
  });
});
