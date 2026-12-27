/**
 * Opt-in expansion of instruction imports (roadmap C-2).
 *
 * Claude Code, Gemini CLI and Copilot CLI replace `@path` in an instruction
 * file with that file's content.  Most targets do not, so on request the
 * content is inlined before planning.  This reads files named by untrusted
 * text; every path goes through `loadImport`, which keeps it inside the source
 * directory (also through symlinks) and away from files that may hold secrets.
 */

import { constants as fsConstants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { inOutput, sourceTree } from './source-tree.js';
import type { Bundle, Diagnostic, HarnessId, Instruction, Scope } from '../ir/types.js';
import { makeDiagnostic } from './diagnostics.js';

/**
 * Harnesses whose instruction files have imports, with their maximum depth:
 * 4 hops for Claude Code and 5 levels for Gemini CLI are documented; Copilot
 * CLI documents none, so 5 is our own limit.
 */
const IMPORT_DEPTH: Partial<Record<HarnessId, number>> = { 'claude-code': 4, 'gemini-cli': 5, copilot: 5 };

/**
 * Targets that expand `@path` themselves and keep it.  Copilot is not one of
 * them: only its CLI does, and its other surfaces need the content inlined.
 */
const IMPORTING_TARGETS: ReadonlySet<HarnessId> = new Set<HarnessId>(['claude-code', 'gemini-cli']);

/** Copilot CLI expands imports in these files only. */
export const COPILOT_IMPORT_FILES = new Set(['copilot-instructions.md', 'AGENTS.md', 'CLAUDE.md']);

/** Limits per instruction file, so repeated or nested imports cannot blow up. */
const MAX_IMPORTED_FILES = 100;
const MAX_IMPORTED_BYTES = 1024 * 1024;

const SECRET_DIRS = new Set(['.git', '.ssh', '.aws', '.azure', '.gnupg', '.kube', '.docker', 'secrets', '.secrets']);
const SECRET_FILE_RE = new RegExp(
  [
    '^\\.env', // .env, .env.local, .envrc
    '\\.(env|pem|key|p8|p12|pfx|jks|keystore|ppk|kdbx|gpg|tfvars|tfstate)$',
    '^id_(rsa|dsa|ecdsa|ed25519)',
    '^[._](netrc|npmrc|pypirc|pgpass|htpasswd|git-credentials|yarnrc.*)$',
    '^(\\.?credentials|secrets?|auth|service-?account.*)(\\.(json|ya?ml|toml|ini|txt|conf))?$',
    '^(\\.claude|\\.mcp|mcp|mcp_config|settings\\.local)\\.json$',
  ].join('|'),
  'i',
);
const PRIVATE_KEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY/;

export function mayHoldSecrets(relPath: string): boolean {
  const parts = relPath.split(/[\\/]/);
  const file = parts.pop() ?? '';
  return SECRET_FILE_RE.test(file) || parts.some((dir) => SECRET_DIRS.has(dir.toLowerCase()));
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

// ---------------------------------------------------------------------------
// Finding imports in Markdown
// ---------------------------------------------------------------------------

/** Start of a fenced block (also in quotes and lists), an HTML comment, or a backtick run. */
const LITERAL_START_RE = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(`{3,}(?=[^`\n]*$)|~{3,})[^\n]*|<!--|`+/gm;

interface MaskedText {
  /** Same length and lines as the input, with literal regions replaced by NUL. */
  text: string;
  /** Marker of a fenced block that is never closed. */
  openFence?: string;
}

/** Blank out the places where `@path` is not an import: fenced code, code spans, HTML comments. */
function maskLiterals(text: string): MaskedText {
  const starts = new RegExp(LITERAL_START_RE.source, LITERAL_START_RE.flags);
  let out = '';
  let cursor = 0;
  let openFence: string | undefined;
  let m: RegExpExecArray | null;
  while ((m = starts.exec(text)) !== null) {
    let end: number;
    const fence = m[1];
    if (fence !== undefined) {
      const close = new RegExp(`^[ \\t>]*${fence[0]}{${fence.length},}[ \\t\\r]*$`, 'gm');
      close.lastIndex = starts.lastIndex;
      end = close.exec(text) ? close.lastIndex : text.length;
      if (end === text.length && close.lastIndex === 0) openFence = fence;
    } else if (m[0] === '<!--') {
      const close = text.indexOf('-->', starts.lastIndex);
      if (close < 0) continue;
      end = close + 3;
    } else {
      const close = closingBackticks(text, starts.lastIndex, m[0].length);
      if (close === undefined) continue;
      end = close;
    }
    out += text.slice(cursor, m.index) + text.slice(m.index, end).replace(/[^\n]/g, '\0');
    cursor = end;
    starts.lastIndex = end;
  }
  return { text: maskIndentedCode(out + text.slice(cursor)), openFence };
}

/** Blank out code blocks made by indentation; inside a list the same indentation is ordinary text. */
function maskIndentedCode(text: string): string {
  let inList = false;
  let mayStart = true; // after a blank line, or in such a block
  return text
    .split('\n')
    .map((line) => {
      if (line.trim() === '') {
        mayStart = true;
        return line;
      }
      const isIndented = /^(?: {4}| {0,3}\t)/.test(line);
      if (!isIndented) inList = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/.test(line) || (inList && /^\s/.test(line));
      const isCode = isIndented && mayStart && !inList;
      mayStart = isCode;
      return isCode ? line.replace(/[^\n]/g, '\0') : line;
    })
    .join('\n');
}

/**
 * Point the relative imports of `text` at the same files after it moved from
 * the folder `from` to `to`.  Only names with an extension count: `@alice` and
 * `@types/node` are ordinary text.
 */
export function moveImports(text: string, from: string, to: string): string {
  const masked = maskLiterals(text).text;
  let out = '';
  let cursor = 0;
  for (const m of masked.matchAll(IMPORT_RE)) {
    const spec = (m[2] ?? '').replace(/[.,;:!?)\]]+$/, '');
    if (!/\.\w+$/.test(spec) || /^(?:["'/~]|[A-Za-z]:)/.test(spec)) continue;
    const at = m.index + (m[1] ?? '').length + 1;
    out += text.slice(cursor, at) + path.posix.relative(to, path.posix.join(from, spec));
    cursor = at + spec.length;
  }
  return out + text.slice(cursor);
}

/** End of the code span opened by `length` backticks; a span cannot cross a blank line. */
function closingBackticks(text: string, from: number, length: number): number | undefined {
  const re = /`+|\n[ \t\r]*\n/g;
  re.lastIndex = from;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0].startsWith('\n')) return undefined;
    if (m[0].length === length) return re.lastIndex;
  }
  return undefined;
}

/** `@path` at the start of a line or after whitespace; `\ ` is a space in the path. */
const IMPORT_RE = /(^|\s)@((?:\\ |[^\s\0])+)/g;

// ---------------------------------------------------------------------------
// Loading and inlining
// ---------------------------------------------------------------------------

interface ExpansionRun {
  source: HarnessId;
  target: HarnessId;
  scope: Scope;
  /** Real path of the source directory. */
  root: string;
  maxDepth: number;
  files: number;
  bytes: number;
  report: (level: Diagnostic['level'], code: Diagnostic['code'], message: string) => void;
}

/** The file being expanded and the files that led to it (real paths, for cycles). */
interface ImportingFile {
  dir: string;
  label: string;
  stack: readonly string[];
}

/** Notes of one person, such as `CLAUDE.local.md`; they do not belong in a file that others get. */
export const isPrivateFile = (file: string): boolean => /\.local\.(?:md|mdc|markdown|txt)$/i.test(file);

type LoadResult = { real: string; file: string; text: string } | { problem: string };

async function loadImport(spec: string, from: ImportingFile, run: ExpansionRun): Promise<LoadResult> {
  const homeRelative = spec.startsWith('~/');
  if (run.source === 'copilot' && (homeRelative || path.isAbsolute(spec))) {
    return { problem: 'Copilot loads relative paths only' };
  }
  // With --scope user the source directory is the home directory.
  const home = run.scope === 'user' ? run.root : os.homedir();
  const file = homeRelative ? path.join(home, spec.slice(2)) : path.resolve(from.dir, spec);
  if (!isInside(run.root, file)) return { problem: 'it is outside the source directory' };
  if (mayHoldSecrets(path.relative(run.root, file))) return { problem: 'the file may hold secrets' };

  let real: string;
  try {
    real = await fs.realpath(file);
  } catch {
    return { problem: 'file not found' };
  }
  if (inOutput(real)) return { problem: 'it is in the output directory' };
  if (!isInside(run.root, real)) return { problem: 'it is outside the source directory (through a symlink)' };
  sourceTree.getStore()?.inputs?.add(real);
  if (mayHoldSecrets(path.relative(run.root, real))) return { problem: 'the file may hold secrets' };
  if (isPrivateFile(file) || isPrivateFile(real)) return { problem: 'it is a private file' };
  if (from.stack.includes(real)) return { problem: 'it is an import cycle' };
  if (from.stack.length > run.maxDepth) return { problem: `imports are nested deeper than ${run.maxDepth} levels` };

  // Never follow a link or block on a FIFO that appears after the checks above.
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(real, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0));
    const stat = await handle.stat();
    if (!stat.isFile()) return { problem: 'it is not a regular file' };
    if (run.files >= MAX_IMPORTED_FILES) return { problem: `more than ${MAX_IMPORTED_FILES} files are imported` };
    if (run.bytes + stat.size > MAX_IMPORTED_BYTES) {
      return { problem: `the imported files exceed ${MAX_IMPORTED_BYTES / 1024} KiB in total` };
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await handle.readFile());
    if (text.includes('\0')) return { problem: 'it is not a text file' };
    if (PRIVATE_KEY_RE.test(text)) return { problem: 'the file may hold secrets' };
    run.files += 1;
    run.bytes += stat.size;
    return { real, file, text };
  } catch (err) {
    return { problem: err instanceof TypeError ? 'it is not a text file' : 'the file cannot be read' };
  } finally {
    await handle?.close();
  }
}

/** The text of a file that `file` (relative to `root`) names by path, with the same limits as an import. */
export async function readNamedFile(source: HarnessId, scope: Scope, root: string, file: string, spec: string): Promise<{ file: string; text: string } | { problem: string }> {
  const real = await fs.realpath(root);
  const run: ExpansionRun = { source, target: source, scope, root: real, maxDepth: 1, files: 0, bytes: 0, report: () => undefined };
  const loaded = await loadImport(spec, { dir: path.join(real, path.dirname(file)), label: file, stack: [] }, run);
  // The real path: `X.md` and `x.md` can be the same file.
  return 'problem' in loaded ? loaded : { file: path.relative(real, loaded.real).split(path.sep).join('/'), text: loaded.text };
}

/** Expanded content of one import, or undefined when the reference stays as text. */
async function importedContent(spec: string, from: ImportingFile, run: ExpansionRun): Promise<string | undefined> {
  const loaded = await loadImport(spec.replaceAll('\\ ', ' '), from, run);
  if ('problem' in loaded) {
    // `@alice` is a mention unless such a file exists.
    if (loaded.problem !== 'file not found' || /[./~]/.test(spec)) {
      run.report('warn', 'lossy', `Import '@${spec}' in ${from.label} not expanded: ${loaded.problem}; left as text`);
    }
    return undefined;
  }
  const label = path.relative(run.root, loaded.file).split(path.sep).join('/');
  run.report('warn', 'approximated', `Import '@${spec}' in ${from.label} replaced by the content of ${label} for ${run.target}; later changes to that file are not picked up`);
  const nested: ImportingFile = { dir: path.dirname(loaded.file), label, stack: [...from.stack, loaded.real] };
  const text = (await expandText(loaded.text, nested, run)).trimEnd();
  const { openFence } = maskLiterals(text);
  return openFence === undefined ? text : `${text}\n${openFence}`;
}

/**
 * Inline the imports of one text.  An import alone on its line is replaced by
 * the content; inside a sentence the path stays readable and the content
 * follows the line.  Inlined content is always set off by blank lines.
 */
async function expandText(text: string, from: ImportingFile, run: ExpansionRun): Promise<string> {
  const maskedLines = maskLiterals(text).text.split('\n');
  const out: string[] = [];
  let afterImport = false;
  for (const [i, line] of text.split('\n').entries()) {
    const blocks: string[] = [];
    let kept = '';
    let cursor = 0;
    for (const m of (maskedLines[i] ?? '').matchAll(IMPORT_RE)) {
      const spec = (m[2] ?? '').replace(/[.,;:!?)\]]+$/, '');
      if (spec === '' || /^["']/.test(spec)) continue; // quoted paths are not imports
      const content = await importedContent(spec, from, run);
      if (content === undefined) continue;
      const at = m.index + (m[1] ?? '').length;
      kept += line.slice(cursor, at) + spec;
      cursor = at + 1 + spec.length;
      blocks.push(content);
      if (line.trim() === `@${spec}`) kept = '';
    }
    kept += line.slice(cursor);
    if (afterImport && kept.trim() !== '') out.push('');
    if (blocks.length === 0) {
      out.push(line);
      afterImport = false;
      continue;
    }
    if (kept.trim() !== '') out.push(kept);
    for (const block of blocks) {
      if (out.length > 0 && out.at(-1)?.trim() !== '') out.push('');
      out.push(block);
    }
    afterImport = true;
  }
  return out.join('\n');
}

export interface ExpandedImports {
  bundle: Bundle;
  diagnostics: Diagnostic[];
}

/**
 * Return the bundle to plan for `targetId`, with instruction imports inlined.
 * The bundle is returned as is when the source has no import syntax or the
 * target keeps it.  `srcRoot` is the directory the bundle was read from.
 */
export async function expandInstructionImports(
  bundle: Bundle,
  srcRoot: string,
  targetId: HarnessId,
): Promise<ExpandedImports> {
  const maxDepth = IMPORT_DEPTH[bundle.source];
  if (maxDepth === undefined || targetId === bundle.source || IMPORTING_TARGETS.has(targetId)) {
    return { bundle, diagnostics: [] };
  }
  const root = await fs.realpath(srcRoot);
  const diagnostics: Diagnostic[] = [];
  const instructions: Instruction[] = [];
  for (const ins of bundle.instructions) {
    const label = ins.sourcePath ?? (ins.dir ? `${ins.dir}/${ins.name}` : ins.name);
    if (bundle.source === 'copilot' && !COPILOT_IMPORT_FILES.has(path.posix.basename(label))) {
      instructions.push(ins);
      continue;
    }
    const reported = new Set<string>();
    const run: ExpansionRun = {
      source: bundle.source,
      target: targetId,
      scope: ins.scope,
      root,
      maxDepth,
      files: 0,
      bytes: 0,
      report: (level, code, message) => {
        if (reported.has(message)) return;
        reported.add(message);
        diagnostics.push(makeDiagnostic(level, code, 'instructions', message, ins.name, 'imports'));
      },
    };
    const file = path.join(root, label);
    const real = await fs.realpath(file).catch(() => file);
    instructions.push({ ...ins, body: await expandText(ins.body, { dir: path.dirname(file), label, stack: [real] }, run) });
  }
  return { bundle: { ...bundle, instructions }, diagnostics };
}
