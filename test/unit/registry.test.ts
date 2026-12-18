import { describe, expect, it } from 'vitest';
import {
  HARNESS_IDS,
  getAdapter,
  implementedAdapters,
  listAdapters,
} from '../../src/index.js';
import { ALL, fixtureDir, fixtureExists, readFixture } from '../helpers.js';

describe('adapter registry', () => {
  it('registers all 14 harness ids in order', () => {
    expect(listAdapters().map((a) => a.id)).toEqual([...HARNESS_IDS]);
  });

  it('every registered adapter implements at least one kind and has a fixture directory', async () => {
    for (const id of HARNESS_IDS) {
      const adapter = getAdapter(id);
      expect(
        Object.values(adapter.supports).some((s) => s !== 'none'),
        `${id} should support at least one artifact kind`,
      ).toBe(true);
      for (const value of Object.values(adapter.supports)) {
        expect(['full', 'partial', 'none']).toContain(value);
      }
      expect(await fixtureExists(id), `missing fixture directory test/fixtures/${id}`).toBe(true);
    }
    expect(implementedAdapters().map((a) => a.id)).toEqual([...HARNESS_IDS]);
  });

  it('every adapter reads a nonexistent directory without throwing and returns an empty bundle', async () => {
    for (const adapter of listAdapters()) {
      const bundle = await adapter.read('/nonexistent-harness-bridge-dir', { scope: 'project', kinds: ALL });
      expect(bundle.source).toBe(adapter.id);
      expect(bundle.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    }
  });

  it('unsupported kind (hooks -> aider) yields dropped diagnostics naming every hook, not unsupported-kind errors', async () => {
    const claude = await readFixture('claude-code');
    const plan = getAdapter('aider').plan(claude, { kinds: ['hooks'] });
    expect(plan.files).toEqual([]);
    expect(plan.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    expect(plan.diagnostics.every((d) => (d.code === 'dropped' || d.code === 'lossy') && d.kind === 'hooks')).toBe(true);
    expect(plan.diagnostics.length).toBeGreaterThanOrEqual(claude.hooks.length);
    for (const hook of claude.hooks) {
      expect(
        plan.diagnostics.some(
          (d) => d.item && (hookItemMatches(d.item, hook.event)),
        ),
      ).toBe(true);
    }
  });

  it('every adapter fixture can be read with no error-level diagnostics', async () => {
    for (const id of HARNESS_IDS) {
      const bundle = await getAdapter(id).read(fixtureDir(id), { scope: 'project', kinds: ALL });
      expect(
        bundle.diagnostics.filter((d) => d.level === 'error'),
        `${id} fixture read errors: ${JSON.stringify(bundle.diagnostics)}`,
      ).toEqual([]);
    }
  });
});

function hookItemMatches(item: string, event: string): boolean {
  return item === event || item.startsWith(`${event}:`);
}
