import { describe, expect, it } from 'vitest';
import {
  HARNESS_IDS,
  getAdapter,
  listAdapters,
} from '../../src/index.js';
import { ALL, readFixture } from '../helpers.js';

const STUB_IDS = [
  'codex',
  'gemini-cli',
  'copilot',
  'cursor',
  'grok',
  'windsurf',
  'cline',
  'kiro',
  'roo-code',
  'zed',
  'aider',
] as const;

describe('stub adapters', () => {
  it('registers all 14 harness ids in order', () => {
    expect(listAdapters().map((a) => a.id)).toEqual([...HARNESS_IDS]);
  });

  it('declares supports all none for every stub', () => {
    for (const id of STUB_IDS) {
      const a = getAdapter(id);
      expect(Object.values(a.supports)).toEqual(Array(8).fill('none'));
    }
  });

  it('stub read emits an unsupported-kind diagnostic and returns an empty bundle', async () => {
    const adapter = getAdapter('codex');
    const bundle = await adapter.read('/nonexistent', { scope: 'project', kinds: ALL });
    expect(bundle.source).toBe('codex');
    expect(bundle.diagnostics).toHaveLength(1);
    expect(bundle.diagnostics[0]).toMatchObject({ level: 'error', code: 'unsupported-kind' });
    expect(bundle.instructions).toEqual([]);
  });

  it('stub plan emits unsupported-kind per item and a general diagnostic for empty plans', async () => {
    const bundle = await readFixture('claude-code');
    const adapter = getAdapter('codex');
    const plan = adapter.plan(bundle, { kinds: ['instructions', 'skills'] });
    expect(plan.files).toEqual([]);
    expect(plan.diagnostics.length).toBe(bundle.instructions.length + bundle.skills.length);
    expect(plan.diagnostics.every((d) => d.code === 'unsupported-kind' && d.level === 'error')).toBe(true);

    const empty = { ...bundle, instructions: [], skills: [], rules: [], commands: [], agents: [], mcpServers: [], hooks: [], permissions: undefined };
    const plan2 = adapter.plan(empty, { kinds: ['instructions'] });
    expect(plan2.diagnostics).toHaveLength(1);
    expect(plan2.diagnostics[0]?.code).toBe('unsupported-kind');
  });
});
