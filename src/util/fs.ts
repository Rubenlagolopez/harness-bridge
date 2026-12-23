/**
 * Safe filesystem helpers and the plan writer (spec sections 2 & 7).
 *
 * Writing rules:
 *  - Every planned path is resolved inside `outDir`; absolute paths, `..`
 *    segments, NUL bytes and symlink escapes are refused.
 *  - Existing non-merge files are never overwritten unless `force: true`;
 *    conflicts abort the whole write before anything is written.
 *  - `merge: 'json'` (also handles JSONC input), `merge: 'toml'`,
 *    `merge: 'yaml'` and `merge: 'append-md'` update existing shared config
 *    files by deep-merging only the planned keys (objects recurse,
 *    arrays/primitives replace) / appending markdown.  See `merge.ts` for how
 *    comments and formatting are kept.
 *  - Every file is written to a temporary sibling and renamed into place.  The
 *    first failure stops the run and undoes the files already written by it.
 *  - Planning a write is pure; this module is the only code that touches the
 *    output tree.
 */

import { randomBytes } from 'node:crypto';
import { constants as fsConstants, type Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parse as parseTomlText } from 'smol-toml';
import type { PlannedFile } from '../ir/types.js';
import {
  ALTERNATIVE_CONFIG_NAMES,
  appendMarkdown,
  mergeConfigText,
  parseJsonc,
  plannedConfigError,
  type JsoncReadResult,
} from './merge.js';

export { deepMerge, parseJsonc, type JsoncReadResult } from './merge.js';

// ---------------------------------------------------------------------------
// Read helpers
// ---------------------------------------------------------------------------

export async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

export async function statSafe(p: string): Promise<Awaited<ReturnType<typeof fs.stat>> | undefined> {
  try {
    return await fs.stat(p);
  } catch {
    return undefined;
  }
}

export async function isDirectory(p: string): Promise<boolean> {
  const st = await statSafe(p);
  return st?.isDirectory() ?? false;
}

export async function isFile(p: string): Promise<boolean> {
  const st = await statSafe(p);
  return st?.isFile() ?? false;
}

export async function readTextIfExists(p: string): Promise<string | undefined> {
  try {
    const text = await fs.readFile(p, 'utf8');
    // Strip a leading UTF-8 BOM so JSON/TOML/YAML/frontmatter parsers see
    // clean text (many editors save Windows/UTF-8-BOM files).
    return text.startsWith('\uFEFF') ? text.slice(1) : text;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') return undefined;
    throw err;
  }
}

export async function readBytesIfExists(p: string): Promise<Uint8Array | undefined> {
  try {
    return new Uint8Array(await fs.readFile(p));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') return undefined;
    throw err;
  }
}

export async function readJsoncIfExists(p: string): Promise<JsoncReadResult> {
  const text = await readTextIfExists(p);
  if (text === undefined) return { exists: false, errors: [] };
  return parseJsonc(text);
}

export interface JsonReadResult {
  exists: boolean;
  value?: unknown;
  error?: string;
}

/** Parse strict JSON (Claude Code settings etc. reject comments). Never throws. */
export async function readJsonStrictIfExists(p: string): Promise<JsonReadResult> {
  const text = await readTextIfExists(p);
  if (text === undefined) return { exists: false };
  try {
    return { exists: true, value: JSON.parse(text) as unknown };
  } catch (err) {
    return { exists: true, error: err instanceof Error ? err.message : String(err) };
  }
}

export interface TomlReadResult {
  exists: boolean;
  value?: unknown;
  error?: string;
}

export async function readTomlIfExists(p: string): Promise<TomlReadResult> {
  const text = await readTextIfExists(p);
  if (text === undefined) return { exists: false };
  try {
    return { exists: true, value: parseTomlText(text) };
  } catch (err) {
    return { exists: true, error: err instanceof Error ? err.message : String(err) };
  }
}

export interface WalkOptions {
  /** Directory basenames to skip entirely (in addition to `.git` and `node_modules`). */
  skipDirs?: string[];
}

const DEFAULT_SKIP_DIRS = ['.git', 'node_modules'];

/** Recursively list files under `root` as sorted POSIX relative paths. */
export async function walkFiles(root: string, opts: WalkOptions = {}): Promise<string[]> {
  const skip = new Set([...DEFAULT_SKIP_DIRS, ...(opts.skipDirs ?? [])]);
  const out: string[] = [];
  async function visit(dirAbs: string, rel: string): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (skip.has(entry.name)) continue;
        await visit(path.join(dirAbs, entry.name), childRel);
      } else if (entry.isFile()) {
        out.push(childRel);
      }
    }
  }
  await visit(root, '');
  return out.sort();
}

/** Recursively list directories under `root` as sorted POSIX relative paths (excluding root ''). */
export async function walkDirs(root: string, opts: WalkOptions = {}): Promise<string[]> {
  const skip = new Set([...DEFAULT_SKIP_DIRS, ...(opts.skipDirs ?? [])]);
  const out: string[] = [];
  async function visit(dirAbs: string, rel: string): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (skip.has(entry.name)) continue;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      out.push(childRel);
      await visit(path.join(dirAbs, entry.name), childRel);
    }
  }
  await visit(root, '');
  return out.sort();
}

// ---------------------------------------------------------------------------
// Path confinement
// ---------------------------------------------------------------------------

/**
 * Resolve a planned relative path inside `outDir`.
 * Throws when the path would escape `outDir` or is absolute.
 */
export function resolveOutputPath(outDir: string, relPath: string): string {
  if (typeof relPath !== 'string' || relPath.length === 0) {
    throw new Error('Refusing to write empty output path');
  }
  if (relPath.includes('\0')) throw new Error(`Refusing to write path with NUL byte: ${JSON.stringify(relPath)}`);
  const normalized = relPath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) {
    throw new Error(`Refusing to write absolute path outside --out: ${relPath}`);
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg === '..') throw new Error(`Refusing to write path escaping --out: ${relPath}`);
  }
  const outAbs = path.resolve(outDir);
  const resolved = path.resolve(outAbs, ...segments.filter((s) => s !== '' && s !== '.'));
  if (resolved === outAbs || !resolved.startsWith(outAbs + path.sep)) {
    throw new Error(`Refusing to write path outside --out: ${relPath}`);
  }
  return resolved;
}

/** True if `child` is inside `parent` (both absolute, already realpath-resolved). */
function isInside(parent: string, child: string): boolean {
  return child === parent || child.startsWith(parent + path.sep);
}

/** Find the deepest existing ancestor of `p` and verify its realpath is inside outDir. */
async function assertNoSymlinkEscape(realOutDir: string, target: string): Promise<void> {
  // Refuse if the target itself is a symlink.
  try {
    const st = await fs.lstat(target);
    if (st.isSymbolicLink()) throw new Error(`Refusing to write through symlink: ${target}`);
    if (st.isDirectory()) throw new Error(`Refusing to overwrite directory with a file: ${target}`);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') throw err;
  }
  let probe = path.dirname(target);
  while (!(await pathExists(probe))) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  let realProbe: string;
  try {
    realProbe = await fs.realpath(probe);
  } catch {
    return;
  }
  if (!isInside(realOutDir, realProbe)) {
    throw new Error(`Refusing to write through directory symlink outside --out: ${probe}`);
  }
}

// ---------------------------------------------------------------------------
// Writer
// ---------------------------------------------------------------------------

export interface WriteOptions {
  force?: boolean;
}

export interface WrittenFile {
  /** Path actually written, relative to the output directory. */
  path: string;
  action: 'created' | 'merged' | 'appended' | 'overwritten';
  /** Planned path, when an existing file with an equivalent name was used instead. */
  plannedPath?: string;
  /** Things the user should know, e.g. comments a TOML merge could not keep. */
  notes?: string[];
}

export interface WriteProblem {
  path: string;
  message: string;
}

/** What happened to the files already written when a later write failed. */
export interface RollbackResult {
  /** True when the output tree is back to its state before the run. */
  ok: boolean;
  /** Files put back to their original content. */
  restored: string[];
  /** Files created by this run and removed again. */
  removed: string[];
  /** Files that could not be undone; they are still listed in `written`. */
  problems: WriteProblem[];
}

export interface WriteResult {
  written: WrittenFile[];
  conflicts: WriteProblem[];
  errors: WriteProblem[];
  /** Only present when a write failed after the preflight passed. */
  rollback?: RollbackResult;
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const errorCode = (err: unknown): string | undefined => (err as NodeJS.ErrnoException).code;

function contentToString(content: string | Uint8Array): string {
  return typeof content === 'string' ? content : Buffer.from(content).toString('utf8');
}

/** An existing file as it was before this run. */
interface FileSnapshot {
  bytes: Buffer;
  mode: number;
  uid: number;
  gid: number;
}

/** Read a file without following a symlink in its last component. */
async function readSnapshot(target: string): Promise<FileSnapshot> {
  // O_NOFOLLOW does not exist on Windows.
  const handle = await fs.open(target, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  try {
    const st = await handle.stat();
    return { bytes: await handle.readFile(), mode: st.mode & 0o7777, uid: st.uid, gid: st.gid };
  } finally {
    await handle.close();
  }
}

/** Create `dir` and its missing ancestors one by one, recording the ones this run created. */
async function makeDirs(dir: string, created: string[]): Promise<void> {
  const missing: string[] = [];
  for (let probe = dir; ; probe = path.dirname(probe)) {
    try {
      await fs.lstat(probe);
      break;
    } catch (err) {
      if (errorCode(err) !== 'ENOENT' || path.dirname(probe) === probe) throw err;
      missing.push(probe);
    }
  }
  for (const next of missing.reverse()) {
    try {
      await fs.mkdir(next);
      created.push(next);
    } catch (err) {
      if (errorCode(err) !== 'EEXIST') throw err;
    }
  }
}

/** Rename over an existing file. Windows can refuse briefly while a scanner or indexer has it open. */
async function renameOver(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await fs.rename(from, to);
      return;
    } catch (err) {
      const transient = ['EPERM', 'EACCES', 'EBUSY'].includes(errorCode(err) ?? '');
      if (process.platform !== 'win32' || !transient || attempt >= 5) throw err;
      await delay(attempt * 20);
    }
  }
}

/** Throw unless `target` still is what the preflight saw. */
async function assertUnchanged(target: string, original: FileSnapshot | undefined): Promise<void> {
  let current: FileSnapshot | undefined;
  try {
    current = await readSnapshot(target);
  } catch (err) {
    if (errorCode(err) !== 'ENOENT') throw err;
  }
  if (!original && current) throw new Error(`Refusing to replace a file that appeared during the run: ${target}`);
  if (original && !current?.bytes.equals(original.bytes)) {
    throw new Error(`Refusing to replace a file that changed during the run: ${target}`);
  }
}

interface AtomicWrite {
  data: string | Uint8Array;
  /** Final mode; undefined applies the default for new files (umask). */
  mode?: number;
  /** Owner to keep when replacing an existing file. */
  owner?: { uid: number; gid: number };
  /** Last check, run right before the rename. */
  precheck?: () => Promise<void>;
}

/**
 * Write `target` through an exclusively created temporary sibling and a
 * rename, so readers never see a half-written file.  The parent directory is
 * resolved once and confinement is checked again right before the rename;
 * neither step follows a symlink at the target itself.
 *
 * Returns false when the owner of a replaced file could not be kept.
 */
async function writeAtomic(realOutDir: string, target: string, write: AtomicWrite): Promise<boolean> {
  const parent = await fs.realpath(path.dirname(target));
  if (!isInside(realOutDir, parent)) {
    throw new Error(`Refusing to write through directory symlink outside --out: ${path.dirname(target)}`);
  }
  // Short fixed-length name: the target's own name may already be at the limit.
  const temp = path.join(parent, `.hb-${randomBytes(12).toString('hex')}.tmp`);
  // 'wx' is O_CREAT|O_EXCL: it fails on anything that exists, symlinks included.
  // Replacements start private so they are never more readable than the original.
  const handle = await fs.open(temp, 'wx', write.owner ? 0o600 : 0o666);
  let ownerKept = true;
  try {
    try {
      await handle.writeFile(write.data);
      if (write.owner && process.platform !== 'win32') {
        const st = await handle.stat();
        if (st.uid !== write.owner.uid || st.gid !== write.owner.gid) {
          // Only root may give files away; the caller reports a refusal.
          ownerKept = await handle.chown(write.owner.uid, write.owner.gid).then(
            () => true,
            () => false,
          );
        }
      }
      if (write.mode !== undefined) await handle.chmod(write.mode);
    } finally {
      await handle.close();
    }
    await assertNoSymlinkEscape(realOutDir, target);
    await write.precheck?.();
    if ((await fs.realpath(path.dirname(target))) !== parent) {
      throw new Error(`Refusing to write: directory changed during the run: ${path.dirname(target)}`);
    }
    await renameOver(temp, path.join(parent, path.basename(target)));
    return ownerKept;
  } catch (err) {
    try {
      await fs.rm(temp, { force: true });
    } catch (cleanup) {
      throw new Error(`${errorMessage(err)} (temporary file left behind: ${temp}: ${errorMessage(cleanup)})`);
    }
    throw err;
  }
}

interface Preflight {
  file: PlannedFile;
  target: string;
  data: string | Uint8Array;
  original?: FileSnapshot;
  result: WrittenFile;
}

/** Undo `done` in reverse order, then drop the directories this run created if they are empty. */
async function rollBack(realOutDir: string, done: Preflight[], createdDirs: string[]): Promise<RollbackResult> {
  const rollback: RollbackResult = { ok: true, restored: [], removed: [], problems: [] };
  for (const { target, original, result } of [...done].reverse()) {
    try {
      if (original) {
        await writeAtomic(realOutDir, target, { data: original.bytes, mode: original.mode, owner: original });
        rollback.restored.push(result.path);
      } else {
        await assertNoSymlinkEscape(realOutDir, target);
        await fs.rm(target, { force: true });
        rollback.removed.push(result.path);
      }
    } catch (err) {
      rollback.problems.push({ path: result.path, message: errorMessage(err) });
    }
  }
  await removeCreatedDirs(createdDirs);
  rollback.ok = rollback.problems.length === 0;
  return rollback;
}

/** Best effort: `rmdir` refuses non-empty directories, which is exactly what we want to keep. */
async function removeCreatedDirs(createdDirs: string[]): Promise<void> {
  for (const dir of [...createdDirs].reverse()) await fs.rmdir(dir).catch(() => undefined);
}

/**
 * Pick the file a merge should go to: the planned one, or an existing file
 * with another name the tool accepts (`opencode.jsonc` for `opencode.json`),
 * so a merge never creates a second config next to the user's own.
 */
async function locateMergeTarget(
  outAbs: string,
  file: PlannedFile,
  planned: ReadonlySet<string>,
): Promise<{ path: string; target: string; note?: string }> {
  const target = resolveOutputPath(outAbs, file.path);
  const name = path.basename(target);
  const other = file.merge && Object.hasOwn(ALTERNATIVE_CONFIG_NAMES, name) ? ALTERNATIVE_CONFIG_NAMES[name] : undefined;
  if (other === undefined) return { path: file.path, target };
  const otherTarget = path.join(path.dirname(target), other);
  if (planned.has(otherTarget)) return { path: file.path, target };
  const [plannedStat, otherStat] = await Promise.all(
    [target, otherTarget].map((p) => fs.lstat(p).catch(() => undefined)),
  );
  if (!otherStat || otherStat.isDirectory()) return { path: file.path, target };
  if (plannedStat && !otherStat.isFile()) {
    return { path: file.path, target, note: `${other} also exists but is not a regular file; its settings may override this one` };
  }
  return {
    path: file.path.slice(0, -name.length) + other,
    target: otherTarget,
    note: plannedStat
      ? `both ${name} and ${other} exist; merged into ${other}, which harness-bridge treats as the higher-precedence file`
      : `merged into the existing ${other} instead of creating ${name}`,
  };
}

/**
 * Apply a plan's files under `outDir`.
 *
 * Preflight checks every path (confinement, duplicates, conflicts, merge
 * parseability) before writing anything.  If there are conflicts or errors
 * nothing is written and they are returned.
 *
 * Each file is then replaced atomically.  If one fails, the run stops, the
 * files already written are rolled back and `rollback` says how that went.
 */
export async function writePlannedFiles(
  outDir: string,
  files: PlannedFile[],
  opts: WriteOptions = {},
): Promise<WriteResult> {
  const force = opts.force === true;
  const outAbs = path.resolve(outDir);
  const conflicts: WriteProblem[] = [];
  const errors: WriteProblem[] = [];

  // 1. Validate paths and duplicates.
  const seen = new Set<string>();
  for (const file of files) {
    const target = resolveOutputPath(outAbs, file.path);
    if (seen.has(target)) throw new Error(`Duplicate planned output path: ${file.path}`);
    seen.add(target);
  }

  // 2. Preflight conflicts and merge parseability. Nothing is written yet.
  const preflights: Preflight[] = [];
  for (const file of files) {
    const { path: relPath, target, note } = await locateMergeTarget(outAbs, file, seen);
    const notes = note === undefined ? [] : [note];
    const plan = (action: WrittenFile['action'], data: string | Uint8Array, original?: FileSnapshot): void => {
      const result: WrittenFile = { path: relPath, action };
      if (relPath !== file.path) result.plannedPath = file.path;
      if (notes.length > 0) result.notes = notes;
      preflights.push({ file, target, data, original, result });
    };

    let original: FileSnapshot | undefined;
    try {
      const st = await fs.lstat(target);
      if (st.isSymbolicLink()) {
        conflicts.push({ path: relPath, message: 'target is a symlink; refusing to write through it' });
        continue;
      }
      if (st.isDirectory()) {
        conflicts.push({ path: relPath, message: 'target exists and is a directory' });
        continue;
      }
      if (!st.isFile()) {
        conflicts.push({ path: relPath, message: 'target exists and is not a regular file' });
        continue;
      }
      if (!file.merge && !force) {
        conflicts.push({ path: relPath, message: 'target already exists; use --force to overwrite' });
        continue;
      }
      original = await readSnapshot(target);
    } catch (err) {
      if (errorCode(err) !== 'ENOENT') {
        errors.push({ path: relPath, message: errorMessage(err) });
        continue;
      }
    }

    if (!original) {
      // Validate planned merge content even for new files so we never emit
      // syntactically broken config files.
      const invalid =
        file.merge && file.merge !== 'append-md'
          ? plannedConfigError(file.merge, contentToString(file.content))
          : undefined;
      if (invalid !== undefined) errors.push({ path: relPath, message: invalid });
      plan('created', file.content);
      continue;
    }
    if (!file.merge) {
      plan('overwritten', file.content, original);
      continue;
    }

    const existingText = original.bytes.toString('utf8');
    const merged =
      file.merge === 'append-md'
        ? { status: 'merged' as const, text: appendMarkdown(existingText, contentToString(file.content)), notes: [] }
        : mergeConfigText(file.merge, existingText, contentToString(file.content));
    if (merged.status === 'invalid-planned') {
      errors.push({ path: relPath, message: merged.message });
    } else if (merged.status === 'invalid-existing') {
      if (force) plan('overwritten', file.content, original);
      else conflicts.push({ path: relPath, message: merged.message });
    } else {
      // Unchanged text keeps the original bytes, even if they are not valid UTF-8.
      const changed = merged.text !== existingText;
      notes.push(...merged.notes);
      if (changed && !Buffer.from(existingText, 'utf8').equals(original.bytes)) {
        notes.push('the file is not valid UTF-8; undecodable bytes were replaced');
      }
      plan(file.merge === 'append-md' ? 'appended' : 'merged', changed ? merged.text : original.bytes, original);
    }
  }

  if (conflicts.length > 0 || errors.length > 0) {
    return { written: [], conflicts, errors };
  }

  // 3. Write everything; the first failure undoes what this run did.
  const createdDirs: string[] = [];
  let realOut: string;
  try {
    await makeDirs(outAbs, createdDirs);
    realOut = await fs.realpath(outAbs);
  } catch (err) {
    await removeCreatedDirs(createdDirs);
    throw err;
  }
  const written: WrittenFile[] = [];
  const replaced: Preflight[] = [];
  for (const pf of preflights) {
    const { file, target, data, original, result } = pf;
    try {
      await assertNoSymlinkEscape(realOut, target);
      const mode = file.mode ?? original?.mode;
      if (original) {
        if (mode === original.mode && original.bytes.equals(Buffer.from(data))) {
          written.push(result); // already up to date: leave the file alone
          continue;
        }
        // A rename would silently replace a read-only file; keep refusing.
        await fs.access(target, fsConstants.W_OK);
      }
      await makeDirs(path.dirname(target), createdDirs);
      const ownerKept = await writeAtomic(realOut, target, {
        data,
        mode,
        owner: original,
        precheck: () => assertUnchanged(target, original),
      });
      replaced.push(pf);
      if (!ownerKept) result.notes = [...(result.notes ?? []), 'the original file owner could not be kept'];
      written.push(result);
    } catch (err) {
      errors.push({ path: result.path, message: errorMessage(err) });
      const rollback = await rollBack(realOut, replaced, createdDirs);
      const stuck = new Set(rollback.problems.map((p) => p.path));
      return { written: written.filter((w) => stuck.has(w.path)), conflicts: [], errors, rollback };
    }
  }
  return { written, conflicts: [], errors };
}
