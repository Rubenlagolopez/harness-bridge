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
 *  - `preflight` decides what each planned file would become without writing.
 *    `writePlannedFiles` (convert) and `comparePlannedFiles` (check, dry-run)
 *    both use it, so they cannot disagree.  Callers can inspect the result
 *    (`PlanInspector`) and rule a file out before anything is written.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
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
  dominantEol,
  mergeConfigText,
  parseConfig,
  parseJsonc,
  plannedConfigError,
  withEol,
  type JsoncReadResult,
  type MergeFormat,
  type ParsedConfig,
} from './merge.js';
import { losesPolicy, overridesPolicy, permissionLoss } from './permission-loss.js';
import { inOutput, sourceTree } from './source-tree.js';
import { mayHoldSecrets } from './imports.js';
import { withoutSourceText } from './mask.js';
import { caseInsensitiveKey, windowsNameProblem } from './portable-names.js';
import { GEMINI_REFERENCE, leftoverSecrets, lostSecrets } from './secret-values.js';

export { deepMerge, parseJsonc, type JsoncReadResult } from './merge.js';

// ---------------------------------------------------------------------------
// Read helpers
// ---------------------------------------------------------------------------

export async function pathExists(p: string): Promise<boolean> {
  try {
    if (sourceTree.getStore()?.nestedOutput && inOutput(await fs.realpath(p))) return false;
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

const MAX_SOURCE_BYTES = 16 * 1024 * 1024;

/** Check the resolved path, including every parent, before opening a source file or listing a folder. */
async function sourcePath(file: string): Promise<string | undefined> {
  const notes = readingNotes.getStore();
  if (!notes) return file;
  const real = await fs.realpath(file);
  if (inOutput(real)) return undefined;
  const rel = path.relative(notes.realRoot, real);
  if (!isInside(notes.realRoot, real)) {
    notes.refused.set(file, 'it leads outside the source directory');
    return undefined;
  }
  if (rel !== path.relative(notes.root, file) && mayHoldSecrets(rel)) {
    notes.refused.set(file, 'the linked file may hold secrets');
    return undefined;
  }
  return real;
}

async function readBytes(file: string): Promise<Buffer | undefined> {
  const notes = readingNotes.getStore();
  if (!notes) {
    const bytes = await fs.readFile(file);
    sourceTree.getStore()?.inputs?.add(file);
    return bytes;
  }
  const real = await sourcePath(file);
  if (real === undefined) return undefined;
  sourceTree.getStore()?.inputs?.add(real);
  const handle = await fs.open(real, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat();
    if (stat.isDirectory()) return undefined;
    if (!stat.isFile() || stat.size > MAX_SOURCE_BYTES) {
      notes.refused.set(file, stat.isFile() ? 'it exceeds 16 MiB' : 'it is not a regular file');
      return undefined;
    }
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error(`Source file changed while reading '${path.relative(notes.root, file)}'`);
      offset += bytesRead;
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

export async function readTextIfExists(p: string): Promise<string | undefined> {
  try {
    const bytes = await readBytes(p);
    if (!bytes) return undefined;
    const text = bytes.toString('utf8');
    readingNotes.getStore()?.texts.set(p, text);
    if (text.includes('\uFFFD') && !Buffer.from(text, 'utf8').equals(bytes)) readingNotes.getStore()?.notUtf8.add(p);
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
    const bytes = await readBytes(p);
    return bytes && new Uint8Array(bytes);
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
    return { exists: true, error: withoutSourceText(errorMessage(err)) };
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
    return { exists: true, error: withoutSourceText(errorMessage(err)) };
  }
}

export interface WalkOptions {
  /** Directory basenames to skip entirely (in addition to `.git` and `node_modules`). */
  skipDirs?: string[];
}

/** Collects during a call of `run` what was read, and what was passed over: links that `walkFiles` does not follow, and files that are not UTF-8. */
export const readingNotes = new AsyncLocalStorage<{
  root: string;
  realRoot: string;
  refused: Map<string, string>;
  links: Set<string>;
  notUtf8: Set<string>;
  texts: Map<string, string>;
}>();

export async function withSourceReads<T>(root: string, read: (notes: NonNullable<ReturnType<typeof readingNotes.getStore>>) => Promise<T>): Promise<T> {
  // Direct adapter reads accept an absent root and return an empty bundle.
  const realRoot = await fs.realpath(root).catch((err) => {
    if (errorCode(err) !== 'ENOENT') throw err;
    return path.resolve(root);
  });
  const notes = {
    root, realRoot, refused: new Map<string, string>(),
    links: new Set<string>(), notUtf8: new Set<string>(), texts: new Map<string, string>(),
  };
  return readingNotes.run(notes, () => read(notes));
}

export async function directoryEntries(dir: string, optional = true): Promise<Dirent[]> {
  try {
    const real = await sourcePath(dir);
    if (real === undefined) return [];
    const entries = await fs.readdir(real, { withFileTypes: true });
    if (!sourceTree.getStore()?.nestedOutput || !readingNotes.getStore()) return entries;
    return entries.filter((entry) => !inOutput(path.join(real, entry.name)));
  } catch (err) {
    const code = errorCode(err);
    if (optional && (code === 'ENOENT' || code === 'ENOTDIR')) return [];
    const root = readingNotes.getStore()?.root;
    const rel = root ? path.relative(root, dir).split(path.sep).join('/') || '.' : dir;
    throw new Error(`Cannot list directory '${rel}': ${code ?? errorMessage(err)}`, { cause: err });
  }
}

const DEFAULT_SKIP_DIRS = ['.git', 'node_modules'];

/** Recursively list files under `root` as sorted POSIX relative paths. */
export async function walkFiles(root: string, opts: WalkOptions = {}): Promise<string[]> {
  const skip = new Set([...DEFAULT_SKIP_DIRS, ...(opts.skipDirs ?? [])]);
  const out: string[] = [];
  async function visit(dirAbs: string, rel: string): Promise<void> {
    const entries = await directoryEntries(dirAbs, rel === '');
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        if (!skip.has(entry.name)) readingNotes.getStore()?.links.add(path.join(dirAbs, entry.name));
        continue;
      }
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
    const entries = await directoryEntries(dirAbs, rel === '');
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
  if (resolved === outAbs || !isInside(outAbs, resolved)) {
    throw new Error(`Refusing to write path outside --out: ${relPath}`);
  }
  return resolved;
}

/** True if `child` is inside `parent` (both absolute, already realpath-resolved). */
function isInside(parent: string, child: string): boolean {
  // A root such as `/` or `D:\\` already ends with the separator.
  return child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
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

/** What a planned file would become. */
export interface InspectedFile {
  /** Path that would really be written, relative to the output directory. */
  path: string;
  permissionRisk?: string;
  planned: string | Uint8Array;
  /** The existing file, if there is one. */
  before?: Uint8Array;
  /** Content after overwriting or merging. */
  after: string | Uint8Array;
}

/** A last look at a file before the run writes anything; returns why it must not be written, if so. */
export type PlanInspector = (file: InspectedFile) => string | undefined;

export interface WriteOptions {
  force?: boolean;
  /** A refusal counts as an error: nothing of the plan is written. */
  inspect?: PlanInspector;
  /** True for a secret that is in another file too; a merge that loses any other one needs `force`. */
  isKept?: (secret: string) => boolean;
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

/** Throw when `target` is a file of this run under a name that only differs in case. */
async function assertNotReplaced(target: string, replaced: Preflight[]): Promise<void> {
  const twin = replaced.find((done) => caseInsensitiveKey(done.target) === caseInsensitiveKey(target));
  if (!twin) return;
  const [a, b] = await Promise.all([target, twin.target].map((file) => fs.lstat(file).catch(() => undefined)));
  if (a && b && a.ino === b.ino && a.dev === b.dev) {
    throw new Error(`${twin.result.path} is the same file here, because this file system ignores upper and lower case; rename one of the two in the source`);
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
  target: string;
  data: string | Uint8Array;
  /** Mode the file ends up with; undefined for new files without a planned mode. */
  mode?: number;
  original?: FileSnapshot;
  result: WrittenFile;
}

/** What the preflight decided for one planned file. */
interface PreflightEntry {
  file: PlannedFile;
  /** Path that would really be written, relative to the output directory. */
  path: string;
  target: string;
  notes: string[];
  permissionRisk?: string;
  /** The write to do; missing when `conflict` or `error` rules it out. */
  write?: Preflight;
  /** Why nothing can be written here, with or without `--force`. */
  conflict?: string;
  /** Why the write only happens with `--force`. */
  needsForce?: string;
  error?: string;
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
export async function locateMergeTarget(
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

/** Decide what `file` would become. Reads the output tree and never changes it. */
async function preflightFile(
  outAbs: string,
  file: PlannedFile,
  planned: ReadonlySet<string>,
  pending: ReadonlyMap<string, FileSnapshot>,
  isKept: (secret: string) => boolean,
): Promise<PreflightEntry> {
  const { path: relPath, target, note } = await locateMergeTarget(outAbs, file, planned);
  const notes = note === undefined ? [] : [note];
  const entry: PreflightEntry = { file, path: relPath, target, notes };
  const plan = (action: WrittenFile['action'], data: string | Uint8Array, original?: FileSnapshot): PreflightEntry => {
    const result: WrittenFile = { path: relPath, action };
    if (relPath !== file.path) result.plannedPath = file.path;
    if (notes.length > 0) result.notes = notes;
    // Only the executable bit is ours; `check` does not compare the others either.
    const mode = original && (file.mode === undefined || isExecutable(file.mode) === isExecutable(original.mode)) ? original.mode : file.mode;
    entry.write = { target, data, mode, original, result };
    return entry;
  };

  let original = pending.get(target);
  if (!file.merge && original) entry.needsForce = 'target already exists; use --force to overwrite';
  if (!original) {
    try {
      const st = await fs.lstat(target);
      if (st.isSymbolicLink()) return { ...entry, conflict: 'target is a symlink; refusing to write through it' };
      if (st.isDirectory()) return { ...entry, conflict: 'target exists and is a directory' };
      if (!st.isFile()) return { ...entry, conflict: 'target exists and is not a regular file' };
      if (!file.merge) entry.needsForce = 'target already exists; use --force to overwrite';
      original = await readSnapshot(target);
    } catch (err) {
      if (errorCode(err) !== 'ENOENT') return { ...entry, error: errorMessage(err) };
    }
  }

  const protect = (field: string): void => {
    if (entry.permissionRisk) return;
    entry.permissionRisk = field;
    entry.needsForce = [entry.needsForce, `existing restrictions in ${field} would be removed or overridden; add them to the source, leave permissions out with --kinds, or accept it with --force`].filter(Boolean).join('; ');
  };
  if (relPath === '.gemini/policies/harness-bridge.toml' && !original) {
    const policies = path.dirname(target);
    const incoming = parseConfig('toml', contentToString(file.content)).value;
    for (const name of await walkFiles(policies)) {
      if (!name.toLowerCase().endsWith('.toml')) continue;
      const policy = await readTomlIfExists(path.join(policies, name));
      if (overridesPolicy(policy.value, incoming)) {
        protect('other Gemini policy files');
        break;
      }
    }
  }

  if (!original) {
    // Validate planned merge content even for new files so we never emit
    // syntactically broken config files.
    const invalid =
      file.merge && file.merge !== 'append-md'
        ? plannedConfigError(file.merge, contentToString(file.content))
        : undefined;
    return invalid === undefined ? plan('created', file.content) : { ...entry, error: invalid };
  }
  const existingText = original.bytes.toString('utf8');
  if (!file.merge) {
    // Git on Windows checks text out with CRLF: that is no difference, and a new text keeps it.
    // Scripts are left alone, because a shell cannot run them with CRLF.
    const isText = typeof file.content === 'string' && !isExecutable(file.mode ?? 0);
    const content = isText ? withEol(contentToString(file.content), dominantEol(existingText)) : file.content;
    const isSame = isText && existingText.replaceAll('\r\n', '\n') === contentToString(file.content).replaceAll('\r\n', '\n');
    if (!isSame && (relPath === '.codex/rules/harness-bridge.rules' || relPath === '.gemini/policies/harness-bridge.toml') && losesPolicy(relPath, existingText, contentToString(file.content))) {
      protect('the policy file');
    }
    return plan('overwritten', isSame ? original.bytes : content, original);
  }

  const merged =
    file.merge === 'append-md'
      ? { status: 'merged' as const, text: appendMarkdown(existingText, contentToString(file.content)), notes: [] }
      : mergeConfigText(file.merge, existingText, contentToString(file.content));
  if (merged.status === 'invalid-planned') return { ...entry, error: merged.message };
  if (merged.status === 'invalid-existing') {
    entry.needsForce = merged.message;
    if (/permission|tool_permissions|autoRun|approval_policy|sandbox_mode/.test(existingText)) protect('the unreadable config');
    return plan('overwritten', file.content, original);
  }
  // Unchanged text keeps the original bytes, even if they are not valid UTF-8.
  const changed = merged.text !== existingText;
  notes.push(...merged.notes);
  if (file.reportLiteralSecrets && file.merge !== 'append-md') {
    const [left, planned] = [merged.text, contentToString(file.content)].map((text) => parseConfig(file.merge as MergeFormat, text).value);
    const paths = leftoverSecrets(left, planned, relPath.startsWith('.gemini/') ? GEMINI_REFERENCE : undefined);
    if (paths.length > 0) {
      notes.push(`the existing file still holds literal secrets that --secrets does not remove: ${paths.join(', ')}; delete them by hand`);
    }
  }
  if (file.merge !== 'append-md' && changed) {
    const format = file.merge;
    const version = (text: string) => ({ text, value: parseConfig(format, text).value });
    const [before, after] = [version(existingText), version(merged.text)];
    const lower = relPath.endsWith('opencode.jsonc') ? await readJsoncIfExists(target.slice(0, -1)) : undefined;
    const risk = permissionLoss(relPath, before.value ?? {}, after.value ?? {}, lower?.value as ParsedConfig['value']);
    const found = lostSecrets(format, before, after, isKept, relPath.startsWith('.gemini/') ? GEMINI_REFERENCE : undefined);
    const [lost, updated] = [found.lost.join(', '), found.updated.join(', ')];
    if (updated !== '') notes.push(`these secrets of the existing file took the value of the source: ${updated}`);
    if (lost !== '') {
      entry.needsForce = `it may hold the only copy of these secrets, and they would be gone: ${lost}; keep their values somewhere else and use --force, or choose another --out`;
      notes.push(`secrets were replaced or removed: ${lost}; their values are no longer in this file`);
    }
    if (risk) protect(risk);
  }
  if (changed && !Buffer.from(existingText, 'utf8').equals(original.bytes)) {
    notes.push('the file is not valid UTF-8; undecodable bytes were replaced');
  }
  return plan(file.merge === 'append-md' ? 'appended' : 'merged', changed ? merged.text : original.bytes, original);
}

/**
 * Validate a plan (confinement, duplicates, conflicts, merge parseability) and
 * decide what each file would become, without writing anything.
 *
 * `pending` holds files that earlier plans of the same command would have
 * written, for callers that do not really write them.
 */
async function preflight(
  outAbs: string,
  files: PlannedFile[],
  pending: ReadonlyMap<string, FileSnapshot> = new Map(),
  inspect?: PlanInspector,
  isKept: (secret: string) => boolean = () => false,
): Promise<PreflightEntry[]> {
  const seen = new Set<string>();
  const byKey = new Map<string, string>();
  const portability = new Map<PlannedFile, string>();
  for (const file of files) {
    const target = resolveOutputPath(outAbs, file.path);
    if (seen.has(target)) throw new Error(`Duplicate planned output path: ${file.path}`);
    seen.add(target);
    const twin = byKey.get(caseInsensitiveKey(target));
    if (twin !== undefined) portability.set(file, `differs from ${twin} only in upper and lower case; on macOS and Windows both are one file`);
    byKey.set(caseInsensitiveKey(target), file.path);
  }
  const entries: PreflightEntry[] = [];
  for (const file of files) {
    const badName = windowsNameProblem(file.path);
    if (badName !== undefined && process.platform === 'win32') {
      entries.push({ file, path: file.path, target: resolveOutputPath(outAbs, file.path), notes: [], error: `${badName}; rename the item in the source` });
      continue;
    }
    const entry = await preflightFile(outAbs, file, seen, pending, isKept);
    const note = badName === undefined ? portability.get(file) : `${badName}, so the project cannot be checked out there`;
    if (note !== undefined) {
      entry.notes.push(note);
      if (entry.write) entry.write.result.notes = entry.notes;
    }
    const refused =
      entry.write &&
      inspect?.({ path: entry.path, permissionRisk: entry.permissionRisk, planned: file.content, before: entry.write.original?.bytes, after: entry.write.data });
    entries.push(refused === undefined ? entry : { ...entry, error: refused, write: undefined });
  }
  return entries;
}

export interface FileComparison {
  /** Path convert would really write, relative to the output directory. */
  path: string;
  /** Planned path, when an existing file with an equivalent name is used instead. */
  plannedPath?: string;
  merge?: PlannedFile['merge'];
  /**
   * `in-sync`: convert would leave the file as it is.  `missing` / `changed`:
   * convert (with `--force` where needed) would create / change it.
   * `blocked`: convert could not write it at all, see `message`.
   */
  status: 'in-sync' | 'missing' | 'changed' | 'blocked';
  message?: string;
  /** Why convert without `--force` refuses the file, and with it the whole target. */
  needsForce?: string;
  notes?: string[];
  /** Content on disk and content convert would leave there; raw, secrets included. */
  before?: Uint8Array;
  after?: Uint8Array;
}

/** Git tracks one executable bit; group/other bits depend on the umask of the checkout. */
const isExecutable = (mode: number): boolean => (mode & 0o100) !== 0;

function wrongExecutableBit(file: PlannedFile, onDisk: FileSnapshot): string | undefined {
  if (process.platform === 'win32' || file.mode === undefined) return undefined;
  if (isExecutable(file.mode) === isExecutable(onDisk.mode)) return undefined;
  return isExecutable(file.mode) ? 'the file should be executable' : 'the file should not be executable';
}

/**
 * Compare plans with the files under `outDir`; the read-only counterpart of
 * `writePlannedFiles` with `force`.  The plans are applied in order in memory,
 * so a path written by several of them is compared with its final content.
 * `inspectors` holds the inspector of each plan.
 */
export async function comparePlannedFiles(
  outDir: string,
  plans: PlannedFile[][],
  inspectors: (PlanInspector | undefined)[] = [],
  isKept?: (secret: string) => boolean,
): Promise<FileComparison[][]> {
  const outAbs = path.resolve(outDir);
  const realOut = await fs.realpath(outAbs).catch(() => undefined);
  const pending = new Map<string, FileSnapshot>();
  const onDisk = new Map<string, FileSnapshot | undefined>();
  const lastPlan = new Map<string, number>();
  const planned: PreflightEntry[][] = [];
  for (const [index, files] of plans.entries()) {
    const entries = await preflight(outAbs, files, pending, inspectors[index], isKept);
    for (const entry of entries) {
      if (!entry.write) continue;
      const { target, data, mode, original } = entry.write;
      try {
        if (realOut !== undefined) await assertNoSymlinkEscape(realOut, target);
      } catch (err) {
        entry.error = errorMessage(err);
        continue;
      }
      if (!onDisk.has(target)) onDisk.set(target, original);
      lastPlan.set(target, index);
      pending.set(target, { bytes: Buffer.from(data), mode: mode ?? 0o644, uid: original?.uid ?? 0, gid: original?.gid ?? 0 });
    }
    planned.push(entries);
  }

  return planned.map((entries, index) =>
    entries.map((entry): FileComparison => {
      const { file, target } = entry;
      const base = {
        path: entry.path,
        ...(entry.path !== file.path ? { plannedPath: file.path } : {}),
        ...(file.merge ? { merge: file.merge } : {}),
        ...(entry.needsForce === undefined ? {} : { needsForce: entry.needsForce }),
      };
      const blocked = entry.conflict ?? entry.error;
      if (blocked !== undefined) return { ...base, status: 'blocked', message: blocked };
      const before = onDisk.get(target);
      const after = pending.get(target)?.bytes ?? Buffer.alloc(0);
      const replaced = lastPlan.get(target) !== index;
      if (replaced) entry.notes.push('a later target also writes this file; compared with what that target leaves');
      const notes = entry.notes.length > 0 ? { notes: entry.notes } : {};
      // Content is given once, with the plan that has the last word.
      if (!before) return { ...base, status: 'missing', ...notes, ...(replaced ? {} : { after }) };
      const message = [
        // For merges `needsForce` says why the existing file is unusable; for
        // other files it only says that they exist.
        file.merge ? entry.needsForce : undefined,
        wrongExecutableBit(file, before),
      ]
        .filter((m) => m !== undefined)
        .join('; ');
      const same = before.bytes.equals(after);
      if (same && message === '') return { ...base, status: 'in-sync', ...notes };
      return { ...base, status: 'changed', ...(message ? { message } : {}), ...notes, ...(replaced ? {} : { before: before.bytes, after }) };
    }),
  );
}

/**
 * Apply a plan's files under `outDir`.
 *
 * The preflight checks every path before anything is written.  If there are
 * conflicts or errors nothing is written and they are returned.
 *
 * Each file is then replaced atomically.  If one fails, the run stops, the
 * files already written are rolled back and `rollback` says how that went.
 */
export async function writePlannedFiles(
  outDir: string,
  files: PlannedFile[],
  opts: WriteOptions = {},
): Promise<WriteResult> {
  const outAbs = path.resolve(outDir);
  const conflicts: WriteProblem[] = [];
  const errors: WriteProblem[] = [];

  // 1. Preflight. Nothing is written yet.
  const preflights: Preflight[] = [];
  for (const { path: relPath, conflict, needsForce, error, write } of await preflight(outAbs, files, undefined, opts.inspect, opts.isKept)) {
    const refused = conflict ?? (opts.force === true ? undefined : needsForce);
    if (refused !== undefined) conflicts.push({ path: relPath, message: refused });
    else if (error !== undefined) errors.push({ path: relPath, message: error });
    else if (write) preflights.push(write);
  }
  if (conflicts.length > 0 || errors.length > 0) {
    return { written: [], conflicts, errors };
  }

  // 2. Write everything; the first failure undoes what this run did.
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
  const done: Preflight[] = []; // with the files that were up to date already
  for (const pf of preflights) {
    const { target, data, mode, original, result } = pf;
    try {
      await assertNoSymlinkEscape(realOut, target);
      await assertNotReplaced(target, done);
      if (original) {
        if (mode === original.mode && original.bytes.equals(Buffer.from(data))) {
          await assertUnchanged(target, original);
          written.push(result); // already up to date: leave the file alone
          done.push(pf);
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
      done.push(pf);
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
