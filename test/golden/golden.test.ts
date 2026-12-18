import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  implementedAdapters,
  type AdapterOptions,
  type HarnessId,
  type PlannedFile,
} from '../../src/index.js';
import { ALL, PROJECT_ROOT, fixtureDir, fixtureExists } from '../helpers.js';

/**
 * Golden safety net for adapter `plan()` output.
 *
 * For every implemented source adapter fixture x every implemented target
 * (14 x 14 = 196 default pairs) this records a manifest of the planned files
 * (path + sha256 of content) and the sorted plan diagnostics.  The claude-code
 * source additionally covers two option variants:
 *   - opencode with `--opencode-config v2`
 *   - copilot with `--legacy-prompts`
 *
 * Snapshots live in test/golden/snapshots/<source>.json and contain hashes, not
 * content, so they stay small and cannot leak fixture secrets.
 *
 * Regenerate intentionally with:
 *   UPDATE_GOLDEN=1 npx vitest run test/golden
 * Any regeneration must be justified in the commit message (see
 * docs/ADAPTER_GUIDE.md section 6).
 */

const SNAPSHOTS_DIR = path.join(PROJECT_ROOT, 'test', 'golden', 'snapshots');
const UPDATE_GOLDEN = process.env.UPDATE_GOLDEN === '1';

interface GoldenFile {
  path: string;
  sha256: string;
}

interface GoldenDiagnostic {
  level: string;
  code: string;
  kind: string;
  item: string | null;
  field: string | null;
  message: string;
}

interface GoldenTarget {
  files: GoldenFile[];
  diagnostics: GoldenDiagnostic[];
}

interface GoldenManifest {
  version: 1;
  source: HarnessId;
  targets: Record<string, GoldenTarget>;
}

/** Code-point string comparison (locale-independent, deterministic). */
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sha256(content: PlannedFile['content']): string {
  const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
  return createHash('sha256').update(bytes).digest('hex');
}

function normalizeFiles(files: PlannedFile[]): GoldenFile[] {
  return files
    .map((f) => ({ path: f.path, sha256: sha256(f.content) }))
    .sort((a, b) => cmp(a.path, b.path));
}

function normalizeDiagnostics(diagnostics: { level: string; code: string; kind: string; item?: string; field?: string; message: string }[]): GoldenDiagnostic[] {
  return diagnostics
    .map((d) => ({
      level: d.level,
      code: d.code,
      kind: d.kind,
      item: d.item ?? null,
      field: d.field ?? null,
      message: d.message,
    }))
    .sort(
      (a, b) =>
        cmp(a.level, b.level) ||
        cmp(a.code, b.code) ||
        cmp(a.kind, b.kind) ||
        cmp(a.item ?? '', b.item ?? '') ||
        cmp(a.field ?? '', b.field ?? '') ||
        cmp(a.message, b.message),
    );
}

interface TargetRun {
  key: string;
  target: HarnessId;
  options?: AdapterOptions;
}

function targetRuns(source: HarnessId): TargetRun[] {
  const adapters = implementedAdapters();
  const runs: TargetRun[] = adapters.map((a) => ({ key: a.id, target: a.id }));
  if (source === 'claude-code') {
    // Option variants for the claude-code source (CLI --opencode-config v2 and --legacy-prompts).
    runs.push({
      key: 'opencode:v2',
      target: 'opencode',
      options: { opencode: { configVersion: 2 } },
    });
    runs.push({
      key: 'copilot:legacyPrompts',
      target: 'copilot',
      options: { copilot: { legacyPrompts: true } },
    });
  }
  return runs.sort((a, b) => cmp(a.key, b.key));
}

async function buildManifest(source: HarnessId): Promise<GoldenManifest> {
  const sourceAdapter = implementedAdapters().find((a) => a.id === source);
  if (!sourceAdapter) throw new Error(`No implemented adapter for '${source}'`);
  expect(await fixtureExists(source), `missing fixture directory test/fixtures/${source}`).toBe(true);

  const bundle = await sourceAdapter.read(fixtureDir(source), { scope: 'project', kinds: ALL });

  const targets: Record<string, GoldenTarget> = {};
  for (const run of targetRuns(source)) {
    const targetAdapter = implementedAdapters().find((a) => a.id === run.target);
    if (!targetAdapter) throw new Error(`No implemented adapter for '${run.target}'`);
    const plan = targetAdapter.plan(bundle, { kinds: ALL, options: run.options });
    targets[run.key] = {
      files: normalizeFiles(plan.files),
      diagnostics: normalizeDiagnostics(plan.diagnostics),
    };
  }

  return { version: 1, source, targets };
}

function serialize(manifest: GoldenManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

const active = implementedAdapters();

describe('golden manifests: every implemented source x target', () => {
  for (const sourceAdapter of active) {
    it(`${sourceAdapter.id}: plan output matches golden snapshot`, async () => {
      const manifest = await buildManifest(sourceAdapter.id as HarnessId);
      const serialized = serialize(manifest);
      const snapPath = path.join(SNAPSHOTS_DIR, `${sourceAdapter.id}.json`);

      if (UPDATE_GOLDEN) {
        await fs.mkdir(SNAPSHOTS_DIR, { recursive: true });
        await fs.writeFile(snapPath, serialized, 'utf8');
        return;
      }

      let expected: string;
      try {
        expected = await fs.readFile(snapPath, 'utf8');
      } catch {
        throw new Error(
          `Missing golden snapshot test/golden/snapshots/${sourceAdapter.id}.json. ` +
            'Generate it with: UPDATE_GOLDEN=1 npx vitest run test/golden',
        );
      }
      expect(serialized, `golden manifest drift for source ${sourceAdapter.id}; if intentional regenerate with UPDATE_GOLDEN=1 and justify in the commit message`).toBe(expected);
    });
  }

  it('covers all 14 implemented adapters (196 default pairs)', () => {
    expect(active.length).toBe(14);
    const pairs = active.length * active.length;
    expect(pairs).toBe(196);
  });
});
