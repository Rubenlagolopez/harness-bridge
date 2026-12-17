/**
 * Safe filesystem helpers and the write planner (spec sections 2 & 7).
 *
 * Writing rules:
 *  - Every planned path is resolved inside `outDir`; absolute paths, `..`
 *    segments, NUL bytes and symlink escapes are refused.
 *  - Existing non-merge files are never overwritten unless `force: true`;
 *    conflicts abort the whole write before anything is written.
 *  - `merge: 'json'` (also handles JSONC input), `merge: 'toml'` and
 *    `merge: 'append-md'` update existing shared config files in place by
 *    deep-merging only the planned keys (objects recurse, arrays/primitives
 *    replace) / appending markdown.
 *  - Planning a write is pure; this module is the only code that touches the
 *    output tree.
 */

import { constants as fsConstants, type Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { parse as parseJsoncText, printParseErrorCode, type ParseError } from 'jsonc-parser';
import { parse as parseTomlText, stringify as stringifyTomlText } from 'smol-toml';
import { parse as parseYamlText, stringify as stringifyYamlText } from 'yaml';
import type { PlannedFile } from '../ir/types.js';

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

export interface JsoncReadResult {
  exists: boolean;
  value?: unknown;
  errors: string[];
}

/** Parse JSONC (comments + trailing commas allowed). Never throws. */
export function parseJsonc(text: string): JsoncReadResult {
  const parseErrors: ParseError[] = [];
  const value: unknown = parseJsoncText(text, parseErrors, {
    allowTrailingComma: true,
    disallowComments: false,
  });
  return {
    exists: true,
    value,
    errors: parseErrors.map(
      (e) => `${printParseErrorCode(e.error)} at offset ${e.offset}`,
    ),
  };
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
// Deep merge
// ---------------------------------------------------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Uint8Array);
}

/**
 * Deep-merge `incoming` over `existing`: plain objects merge recursively,
 * arrays and primitives replace.  Inputs are not mutated.
 */
export function deepMerge(existing: unknown, incoming: unknown): unknown {
  if (isPlainObject(existing) && isPlainObject(incoming)) {
    const out: Record<string, unknown> = { ...existing };
    for (const [k, v] of Object.entries(incoming)) {
      out[k] = k in out ? deepMerge(out[k], v) : structuredClone(v);
    }
    return out;
  }
  return structuredClone(incoming);
}

// ---------------------------------------------------------------------------
// Writer
// ---------------------------------------------------------------------------

export interface WriteOptions {
  force?: boolean;
}

export interface WrittenFile {
  path: string;
  action: 'created' | 'merged' | 'appended' | 'overwritten';
}

export interface WriteProblem {
  path: string;
  message: string;
}

export interface WriteResult {
  written: WrittenFile[];
  conflicts: WriteProblem[];
  errors: WriteProblem[];
}

function contentToString(content: string | Uint8Array): string {
  return typeof content === 'string' ? content : Buffer.from(content).toString('utf8');
}

function parseMergeJson(text: string): { value?: Record<string, unknown>; error?: string } {
  const parsed = parseJsonc(text);
  if (parsed.errors.length > 0) return { error: parsed.errors.join('; ') };
  if (!isPlainObject(parsed.value)) return { error: 'top-level JSON value is not an object' };
  return { value: parsed.value };
}

function parseMergeToml(text: string): { value?: Record<string, unknown>; error?: string } {
  try {
    const value = parseTomlText(text);
    if (!isPlainObject(value)) return { error: 'top-level TOML value is not a table' };
    return { value: value as Record<string, unknown> };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

function parseMergeYaml(text: string): { value?: Record<string, unknown>; error?: string } {
  try {
    const value: unknown = parseYamlText(text);
    if (!isPlainObject(value)) return { error: 'top-level YAML value is not a mapping' };
    return { value: value as Record<string, unknown> };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** Merge YAML arrays of `{ slug: ... }` objects by slug (incoming wins, unrelated existing entries survive). */
function mergeSluggedArray(existing: unknown[], incoming: unknown[]): unknown[] {
  const slugOf = (item: unknown): string | undefined =>
    isPlainObject(item) && typeof item.slug === 'string' ? item.slug : undefined;
  const incomingBySlug = new Map<string, unknown>();
  for (const item of incoming) {
    const slug = slugOf(item);
    if (slug !== undefined && !incomingBySlug.has(slug)) incomingBySlug.set(slug, item);
  }
  const seen = new Set<string>();
  const out: unknown[] = [];
  for (const item of existing) {
    const slug = slugOf(item);
    if (slug !== undefined) {
      if (seen.has(slug)) continue;
      seen.add(slug);
      out.push(structuredClone(incomingBySlug.has(slug) ? incomingBySlug.get(slug) : item));
    } else {
      out.push(structuredClone(item));
    }
  }
  for (const item of incoming) {
    const slug = slugOf(item);
    if (slug === undefined) {
      out.push(structuredClone(item));
    } else if (!seen.has(slug)) {
      seen.add(slug);
      out.push(structuredClone(item));
    }
  }
  return out;
}

/**
 * Apply a plan's files under `outDir`.
 *
 * Preflight checks every path (confinement, duplicates, conflicts, merge
 * parseability) before writing anything.  If there are conflicts or errors
 * nothing is written and they are returned.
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
  const resolvedTargets: string[] = [];
  for (const file of files) {
    const target = resolveOutputPath(outAbs, file.path);
    if (seen.has(target)) throw new Error(`Duplicate planned output path: ${file.path}`);
    seen.add(target);
    resolvedTargets.push(target);
  }

  // 2. Preflight conflicts and merge parseability. Nothing is written yet.
  interface Preflight {
    file: PlannedFile;
    target: string;
    exists: boolean;
    existingText?: string;
    incomingMergedText?: string;
    action: WrittenFile['action'];
  }
  const preflights: Preflight[] = [];
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i]!;
    const target = resolvedTargets[i]!;
    let exists = false;
    let existingText: string | undefined;
    try {
      const st = await fs.lstat(target);
      if (st.isSymbolicLink()) {
        conflicts.push({ path: file.path, message: 'target is a symlink; refusing to write through it' });
        continue;
      }
      if (st.isDirectory()) {
        conflicts.push({ path: file.path, message: 'target exists and is a directory' });
        continue;
      }
      exists = true;
      if (file.merge) existingText = await fs.readFile(target, 'utf8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        errors.push({ path: file.path, message: err instanceof Error ? err.message : String(err) });
        continue;
      }
    }

    if (!exists) {
      const incoming = contentToString(file.content);
      preflights.push({ file, target, exists, action: 'created' });
      // validate planned JSON/TOML merge content even for new files so we
      // never emit syntactically broken config files
      if (file.merge === 'json') {
        const incomingParsed = parseMergeJson(incoming);
        if (incomingParsed.error) {
          errors.push({ path: file.path, message: `planned JSON is invalid: ${incomingParsed.error}` });
        }
      } else if (file.merge === 'toml') {
        const incomingParsed = parseMergeToml(incoming);
        if (incomingParsed.error) {
          errors.push({ path: file.path, message: `planned TOML is invalid: ${incomingParsed.error}` });
        }
      } else if (file.merge === 'yaml') {
        const incomingParsed = parseMergeYaml(incoming);
        if (incomingParsed.error) {
          errors.push({ path: file.path, message: `planned YAML is invalid: ${incomingParsed.error}` });
        }
      }
      continue;
    }

    if (file.merge === 'json') {
      const existingParsed = parseMergeJson(existingText ?? '');
      const incomingParsed = parseMergeJson(contentToString(file.content));
      if (incomingParsed.error) {
        errors.push({ path: file.path, message: `planned JSON is invalid: ${incomingParsed.error}` });
        continue;
      }
      if (existingParsed.error) {
        if (force) {
          preflights.push({ file, target, exists, action: 'overwritten' });
        } else {
          conflicts.push({
            path: file.path,
            message: `existing JSON/JSONC cannot be merged (${existingParsed.error}); use --force to overwrite`,
          });
        }
        continue;
      }
      const merged = deepMerge(existingParsed.value, incomingParsed.value);
      const text = JSON.stringify(merged, null, 2) + '\n';
      preflights.push({ file, target, exists, existingText, incomingMergedText: text, action: 'merged' });
      continue;
    }

    if (file.merge === 'toml') {
      const existingParsed = parseMergeToml(existingText ?? '');
      const incomingParsed = parseMergeToml(contentToString(file.content));
      if (incomingParsed.error) {
        errors.push({ path: file.path, message: `planned TOML is invalid: ${incomingParsed.error}` });
        continue;
      }
      if (existingParsed.error) {
        if (force) {
          preflights.push({ file, target, exists, action: 'overwritten' });
        } else {
          conflicts.push({
            path: file.path,
            message: `existing TOML cannot be merged (${existingParsed.error}); use --force to overwrite`,
          });
        }
        continue;
      }
      const merged = deepMerge(existingParsed.value, incomingParsed.value);
      let text = stringifyTomlText(merged as Record<string, unknown>);
      if (!text.endsWith('\n')) text += '\n';
      preflights.push({ file, target, exists, existingText, incomingMergedText: text, action: 'merged' });
      continue;
    }

    if (file.merge === 'yaml') {
      const existingParsed = parseMergeYaml(existingText ?? '');
      const incomingParsed = parseMergeYaml(contentToString(file.content));
      if (incomingParsed.error) {
        errors.push({ path: file.path, message: `planned YAML is invalid: ${incomingParsed.error}` });
        continue;
      }
      if (existingParsed.error) {
        if (force) {
          preflights.push({ file, target, exists, action: 'overwritten' });
        } else {
          conflicts.push({
            path: file.path,
            message: `existing YAML cannot be merged (${existingParsed.error}); use --force to overwrite`,
          });
        }
        continue;
      }
      const existingYaml = existingParsed.value ?? {};
      const incomingYaml = incomingParsed.value ?? {};
      const merged = deepMerge(existingYaml, incomingYaml) as Record<string, unknown>;
      // Aider's `.aider.conf.yml` `read:` list is additive: keep existing read
      // entries and append the newly planned ones instead of clobbering them.
      if (Object.prototype.hasOwnProperty.call(incomingYaml, 'read')) {
        const toList = (value: unknown): unknown[] =>
          value === undefined || value === null ? [] : Array.isArray(value) ? [...value] : [value];
        const existingRead = toList(existingYaml.read);
        const incomingRead = toList(incomingYaml.read);
        const combined: unknown[] = [...existingRead];
        for (const entry of incomingRead) {
          if (!combined.some((existing) => JSON.stringify(existing) === JSON.stringify(entry))) {
            combined.push(entry);
          }
        }
        merged.read = combined;
      }
      // Roo Code's `.roomodes` `customModes` entries are keyed by `slug`:
      // preserve pre-existing unrelated modes and update matching slugs in place.
      if (
        Array.isArray(existingYaml.customModes) &&
        Array.isArray(incomingYaml.customModes) &&
        incomingYaml.customModes.length > 0
      ) {
        merged.customModes = mergeSluggedArray(existingYaml.customModes, incomingYaml.customModes);
      }
      let text = stringifyYamlText(merged, { lineWidth: 0 });
      if (!text.endsWith('\n')) text += '\n';
      preflights.push({ file, target, exists, existingText, incomingMergedText: text, action: 'merged' });
      continue;
    }

    if (file.merge === 'append-md') {
      const addition = contentToString(file.content);
      const base = existingText ?? '';
      let text: string;
      if (base.length === 0) {
        text = addition;
      } else if (base.trimEnd().endsWith(addition.trimEnd()) && addition.trimEnd().length > 0) {
        // Idempotent: the same block is already appended at the end.
        text = base;
      } else {
        const separator = base.endsWith('\n\n') ? '' : base.endsWith('\n') ? '\n' : '\n\n';
        text = base + separator + addition;
      }
      preflights.push({ file, target, exists, existingText, incomingMergedText: text, action: 'appended' });
      continue;
    }

    // Non-merge existing file.
    if (!force) {
      conflicts.push({ path: file.path, message: 'target already exists; use --force to overwrite' });
      continue;
    }
    preflights.push({ file, target, exists, action: 'overwritten' });
  }

  if (conflicts.length > 0 || errors.length > 0) {
    return { written: [], conflicts, errors };
  }

  // 3. Write everything.
  await fs.mkdir(outAbs, { recursive: true });
  const realOut = await fs.realpath(outAbs);
  const written: WrittenFile[] = [];
  for (const pf of preflights) {
    try {
      await assertNoSymlinkEscape(realOut, pf.target);
      await fs.mkdir(path.dirname(pf.target), { recursive: true });
      let data: string | Uint8Array;
      if (pf.file.merge === 'json' || pf.file.merge === 'toml' || pf.file.merge === 'yaml') {
        data = pf.incomingMergedText ?? contentToString(pf.file.content);
      } else if (pf.file.merge === 'append-md') {
        data = pf.incomingMergedText ?? contentToString(pf.file.content);
      } else {
        data = pf.file.content;
      }
      await fs.writeFile(pf.target, data);
      if (pf.file.mode !== undefined) await fs.chmod(pf.target, pf.file.mode);
      written.push({ path: pf.file.path, action: pf.action });
    } catch (err) {
      errors.push({ path: pf.file.path, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return { written, conflicts: [], errors };
}
