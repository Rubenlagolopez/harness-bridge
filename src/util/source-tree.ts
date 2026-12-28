import { AsyncLocalStorage } from 'node:async_hooks';
import * as path from 'node:path';

/** Scope discovery to one conversion, even when several run concurrently. */
export const sourceTree = new AsyncLocalStorage<{ nestedOutput?: string; inputs?: Set<string> }>();

export function inOutput(real: string): boolean {
  const out = sourceTree.getStore()?.nestedOutput;
  if (!out) return false;
  const rel = path.relative(out, real);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}
