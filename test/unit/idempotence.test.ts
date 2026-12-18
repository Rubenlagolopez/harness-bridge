import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  getAdapter,
  implementedAdapters,
  writePlannedFiles,
} from '../../src/index.js';
import {
  ALL,
  fixtureDir,
  listFilesRel,
  makeTempDir,
  removeDir,
  runCli,
} from '../helpers.js';

async function snapshotDir(root: string): Promise<Record<string, string>> {
  const files = await listFilesRel(root);
  const out: Record<string, string> = {};
  for (const rel of files) {
    const bytes = await fs.readFile(path.join(root, ...rel.split('/')));
    out[rel] = bytes.toString('base64');
  }
  return out;
}

describe('idempotence: repeated conversions into the same --out directory', () => {
  for (const source of implementedAdapters()) {
    for (const target of implementedAdapters()) {
      it(`${source.id} -> ${target.id}: second --force write produces identical bytes`, async () => {
        const bundle = await source.read(fixtureDir(source.id), { scope: 'project', kinds: ALL });
        const out = await makeTempDir(`hb-idem-${source.id}-${target.id}-`);
        try {
          const plan = target.plan(bundle, { kinds: ALL });
          const first = await writePlannedFiles(out, plan.files, { force: true });
          expect(first.conflicts).toEqual([]);
          expect(first.errors).toEqual([]);
          const firstSnap = await snapshotDir(out);

          const plan2 = target.plan(bundle, { kinds: ALL });
          expect(plan2.files.map((f) => f.path)).toEqual(plan.files.map((f) => f.path));
          const second = await writePlannedFiles(out, plan2.files, { force: true });
          expect(second.conflicts).toEqual([]);
          expect(second.errors).toEqual([]);
          const secondSnap = await snapshotDir(out);
          expect(secondSnap).toEqual(firstSnap);
        } finally {
          await removeDir(out);
        }
      });
    }
  }

  for (const targetId of ['opencode', 'codex', 'copilot', 'claude-code', 'aider', 'roo-code', 'zed']) {
    it(`CLI ${targetId}: convert twice with --force is byte-identical; without --force nothing is overwritten`, async () => {
      const out = await makeTempDir(`hb-idem-cli-${targetId}-`);
      try {
        const args = [
          'convert',
          '--from',
          'claude-code',
          '--to',
          targetId,
          '--src',
          fixtureDir('claude-code'),
          '--out',
          out,
        ];
        const r1 = runCli(args);
        expect(r1.status, r1.stderr).toBe(0);
        const snap1 = await snapshotDir(out);

        const r2 = runCli([...args, '--force']);
        expect(r2.status, r2.stderr).toBe(0);
        const snap2 = await snapshotDir(out);
        expect(snap2).toEqual(snap1);

        // Without --force, non-merge conflicts abort with clear reporting and change nothing.
        const r3 = runCli([...args, '--json']);
        const json = JSON.parse(r3.stdout);
        const write = json.targets[0].write;
        if (write.conflicts.length > 0) {
          expect(r3.status).toBe(1);
          expect(write.written).toEqual([]);
        } else {
          // All planned files are merge targets: they merge in place without conflicts.
          expect(r3.status).toBe(0);
        }
        expect(await snapshotDir(out)).toEqual(snap1);

        // Human output clearly reports conflicts without --force.
        if (write.conflicts.length > 0) {
          const r4 = runCli(args);
          expect(r4.status).toBe(1);
          expect(r4.stdout).toContain('CONFLICT');
          expect(r4.stdout).toMatch(/already exists/);
        }
      } finally {
        await removeDir(out);
      }
    });
  }

  it('append-md merge is idempotent when the same content is appended twice', async () => {
    const out = await makeTempDir('hb-idem-append-');
    try {
      const file = { path: 'NOTES.md', merge: 'append-md' as const, content: '## Added\n' };
      await writePlannedFiles(out, [file], { force: true });
      await writePlannedFiles(out, [file], { force: true });
      expect(await fs.readFile(path.join(out, 'NOTES.md'), 'utf8')).toBe('## Added\n');
    } finally {
      await removeDir(out);
    }
  });

  it('shared config merge does not duplicate entries across repeated runs', async () => {
    const bundle = await getAdapter('claude-code').read(fixtureDir('claude-code'), {
      scope: 'project',
      kinds: ALL,
    });
    const out = await makeTempDir('hb-idem-merge-');
    try {
      for (let i = 0; i < 3; i += 1) {
        const plan = getAdapter('opencode').plan(bundle, { kinds: ALL });
        const res = await writePlannedFiles(out, plan.files, { force: true });
        expect(res.errors).toEqual([]);
      }
      const config = JSON.parse(await fs.readFile(path.join(out, 'opencode.json'), 'utf8'));
      expect(config.permissions).toBeUndefined();
      expect(config.permission).toBeDefined();
      expect(Object.keys(config.permission).length).toBeGreaterThan(0);
      expect(Object.keys(config.mcp).sort()).toEqual(['api-server', 'local-tools', 'memory']);
    } finally {
      await removeDir(out);
    }
  });
});
