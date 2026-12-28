import type { Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { PlannedFile } from '../ir/types.js';
import { CONFIG_FILE_NAMES, ConfigError } from '../config.js';
import { resolveOutputPath } from './fs.js';
import { ALTERNATIVE_CONFIG_NAMES } from './merge.js';
import { caseInsensitiveKey } from './portable-names.js';

/** Resolve links in parents even for files that convert has yet to create. */
async function resolved(file: string): Promise<string> {
  try {
    return await fs.realpath(file);
  } catch (err) {
    const parent = path.dirname(file);
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || parent === file) throw err;
    return path.join(await resolved(parent), path.basename(file));
  }
}

/** What is at `file`, or at the closest parent that exists. */
async function nearest(file: string): Promise<Stats | undefined> {
  const parent = path.dirname(file);
  return (await fs.stat(file).catch(() => undefined)) ?? (parent === file ? undefined : nearest(parent));
}

/** Check every target before the first write, including targets that may be refused. */
export async function reserveReport(
  report: string, inputs: Set<string>, out: string, plans: PlannedFile[][],
): Promise<void> {
  const file = path.resolve(report);
  const conflict = () => new ConfigError('--report must be a separate regular file, distinct from inputs, project config and output files');
  const key = (name: string) => process.platform === 'linux' ? name : caseInsensitiveKey(name);
  // Planned paths treat both separators alike, even on POSIX.
  if (path.basename(file).includes('\\') || CONFIG_FILE_NAMES.some((name) => name === key(path.basename(file)))) throw conflict();
  // The folder may not exist yet, but what is above it cannot be a file.
  if ((await nearest(path.dirname(file)))?.isDirectory() === false) throw conflict();
  const stat = await fs.lstat(file, { bigint: true }).catch((err) => {
    if (err.code !== 'ENOENT') throw err;
    return undefined;
  });
  if (stat && !stat.isFile()) throw conflict();
  const destination = key(await resolved(file));
  for (const item of plans.flat()) {
    const target = resolveOutputPath(out, item.path);
    inputs.add(target);
    // The harness also reads the other name, even when there is no such file yet.
    const other = item.merge && ALTERNATIVE_CONFIG_NAMES[path.basename(target)];
    if (other) inputs.add(path.join(path.dirname(target), other));
  }
  for (const input of inputs) {
    const name = key(await resolved(path.resolve(input)));
    if (name === destination || name.startsWith(destination + path.sep) || destination.startsWith(name + path.sep)) throw conflict();
    if (stat && stat.nlink > 1n) {
      const other = await fs.stat(input, { bigint: true }).catch(() => undefined);
      if (other?.ino === stat.ino && other.dev === stat.dev) throw conflict();
    }
  }
}
