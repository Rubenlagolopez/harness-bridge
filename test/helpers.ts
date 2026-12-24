import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ARTIFACT_KINDS,
  getAdapter,
  writePlannedFiles,
  type ArtifactKind,
  type Bundle,
  type HarnessId,
  type PlannedFile,
  type Scope,
} from '../src/index.js';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURES_DIR = path.join(PROJECT_ROOT, 'test', 'fixtures');

export const ALL: ArtifactKind[] = [...ARTIFACT_KINDS];

export function fixtureDir(id: HarnessId | string): string {
  return path.join(FIXTURES_DIR, id);
}

export function fixtureExists(id: HarnessId | string): Promise<boolean> {
  return fs
    .access(fixtureDir(id))
    .then(() => true)
    .catch(() => false);
}

export async function makeTempDir(prefix = 'hb-test-'): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

export async function removeDir(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true });
}

export async function readFixture(id: HarnessId | string, kinds: ArtifactKind[] = ALL, scope: Scope = 'project'): Promise<Bundle> {
  const adapter = getAdapter(id);
  return adapter.read(fixtureDir(id), { scope, kinds });
}

/** Convert Uint8Array to base64 for comparison, and ignore sourcePath + diagnostics. */
export function stripForCompare(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    return { __bytes: Buffer.from(value).toString('base64') };
  }
  if (Array.isArray(value)) return value.map(stripForCompare);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      if (key === 'sourcePath' || key === 'diagnostics') continue;
      out[key] = stripForCompare((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

export async function writePlan(outDir: string, files: PlannedFile[]): Promise<void> {
  const res = await writePlannedFiles(outDir, files, { force: true });
  if (res.conflicts.length > 0 || res.errors.length > 0) {
    throw new Error(`writePlan failed: ${JSON.stringify({ conflicts: res.conflicts, errors: res.errors })}`);
  }
}

export async function listFilesRel(root: string): Promise<string[]> {
  const out: string[] = [];
  async function visit(dir: string, rel: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await visit(path.join(dir, entry.name), childRel);
      else out.push(childRel);
    }
  }
  await visit(root, '');
  return out;
}

export interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** `node` arguments that run the CLI from source; works from any directory, and on Windows, where `.bin/tsx` is a `.cmd`. */
export const CLI_ARGS = ['--import', pathToFileURL(path.join(PROJECT_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href, path.join(PROJECT_ROOT, 'src', 'cli.ts')];

export function runCli(args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): CliResult {
  const cliBin = process.env.HB_CLI_BIN;
  const spawnOpts = {
    cwd: opts.cwd ?? PROJECT_ROOT,
    encoding: 'utf8' as const,
    env: { ...process.env, NO_COLOR: '1', ...(opts.env ?? {}) },
  };
  let res;
  if (cliBin) {
    // Resolve relative HB_CLI_BIN values against the repo root so the one
    // foreign-cwd test still finds a repo-relative binary path.
    const binPath = path.isAbsolute(cliBin) ? cliBin : path.resolve(PROJECT_ROOT, cliBin);
    res = spawnSync(binPath, args, spawnOpts);
  } else {
    res = spawnSync(process.execPath, [...CLI_ARGS, ...args], spawnOpts);
  }
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}
