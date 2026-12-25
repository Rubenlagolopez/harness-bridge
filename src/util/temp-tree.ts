/**
 * Adapters read from disk, so passing a bundle through a harness needs a real
 * tree.  It holds the user's secrets: the directory is private (`mkdtemp`
 * creates it with mode 0700) and is removed in every case, also when the
 * command is interrupted.
 */

import { rmSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Adapter, ArtifactKind, Bundle, PlannedFile } from '../ir/types.js';
import { writePlannedFiles } from './fs.js';
import { withoutSourceText } from './mask.js';

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
const live = new Set<string>();

function removeAll(): void {
  for (const dir of live) rmSync(dir, { recursive: true, force: true });
  live.clear();
}

function onSignal(signal: NodeJS.Signals): void {
  removeAll();
  unguard();
  // Our listener replaced the default action. Somebody else's listener runs anyway.
  if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
}

function guard(): void {
  process.on('exit', removeAll);
  for (const signal of SIGNALS) process.on(signal, onSignal);
}

function unguard(): void {
  process.off('exit', removeAll);
  for (const signal of SIGNALS) process.off(signal, onSignal);
}

let users = 0;

/** Run `use` with a private temporary directory that does not outlive it. */
export async function withTempTree<T>(use: (dir: string) => Promise<T>): Promise<T> {
  if (users === 0) guard();
  users += 1;
  try {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'harness-bridge-'));
    live.add(dir);
    try {
      return await use(dir);
    } finally {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
      live.delete(dir);
    }
  } finally {
    users -= 1;
    if (users === 0) unguard();
  }
}

/** What `adapter` makes of `files` when it reads them back. */
export function readBack(adapter: Adapter, files: PlannedFile[], kinds: ArtifactKind[]): Promise<Bundle> {
  return withTempTree(async (dir) => {
    const { conflicts, errors } = await writePlannedFiles(dir, files);
    const problem = [...conflicts, ...errors][0];
    if (problem) throw new Error(`Cannot pass the files through ${adapter.id}: ${problem.path}: ${problem.message}`);
    const bundle = await adapter.read(dir, { scope: 'project', kinds });
    for (const d of bundle.diagnostics) {
      if (d.code === 'parse-error') d.message = withoutSourceText(d.message);
    }
    return bundle;
  });
}
