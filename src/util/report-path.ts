import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { PlannedFile } from '../ir/types.js';
import { ConfigError } from '../config.js';
import { locateMergeTarget, resolveOutputPath } from './fs.js';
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

/** Check every target before the first write, including targets that may be refused. */
export async function reserveReport(
  report: string, inputs: Set<string>, out: string, plans: PlannedFile[][],
): Promise<void> {
  const file = path.resolve(report);
  const conflict = () => new ConfigError('--report must be a separate regular file, distinct from inputs, project config and output files');
  // Planned paths treat both separators alike, even on POSIX.
  if (path.basename(file).includes('\\')) throw conflict();
  const stat = await fs.lstat(file, { bigint: true }).catch((err) => {
    if (err.code !== 'ENOENT') throw err;
    return undefined;
  });
  if (stat && !stat.isFile()) throw conflict();
  const key = (name: string) => process.platform === 'linux' ? name : caseInsensitiveKey(name);
  const destination = key(await resolved(file));
  for (const files of plans) {
    const planned = new Set(files.map((item) => resolveOutputPath(out, item.path)));
    for (const item of files) {
      inputs.add(resolveOutputPath(out, item.path));
      inputs.add((await locateMergeTarget(out, item, planned)).target);
    }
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
