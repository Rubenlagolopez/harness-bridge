/**
 * Scripts that hook commands point to (roadmap C-4).
 *
 * Without `--copy-hook-scripts` they are only reported.  With it, a script
 * that a command runs through a project-relative path is copied into the
 * target's own hook folder and that path in the command is rewritten.
 *
 * The commands may come from an untrusted repository, so a script is only
 * copied when it is a regular text file inside the source directory (symlinks
 * included), is reasonably small and shows no sign of holding a secret.
 * Everything that is not copied is reported with the reason.
 */

import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { inOutput, sourceTree } from './util/source-tree.js';
import type { Bundle, Diagnostic, HarnessId, Hook, PlannedFile } from './ir/types.js';
import { switchedOffIn, withCommandLine } from './adapters/common.js';
import { makeDiagnostic } from './util/diagnostics.js';
import { pathExists } from './util/fs.js';
import { SECRET_VALUE_KEYS } from './util/mask.js';

const MAX_SCRIPT_BYTES = 1024 * 1024;
/** Longer lines are generated code; the checks below would also get slow on them. */
const MAX_LINE_LENGTH = 2000;

/** The project directory as hook commands of each source spell it (docs/research-final/). */
const PROJECT_DIR: Partial<Record<HarnessId, RegExp>> = {
  'claude-code': /\$(?:CLAUDE_PROJECT_DIR\b|\{CLAUDE_PROJECT_DIR\})/y,
  codex: /\$\(git rev-parse --show-toplevel\)/y,
  'gemini-cli': /\$(?:(?:GEMINI|CLAUDE)_PROJECT_DIR\b|\{(?:GEMINI|CLAUDE)_PROJECT_DIR\})/y,
  grok: /\$(?:GROK_WORKSPACE_ROOT\b|\{GROK_WORKSPACE_ROOT\})/y,
  windsurf: /\$(?:DEVIN_PROJECT_DIR\b|\{DEVIN_PROJECT_DIR\})/y,
};

interface HookFolder {
  dir: string;
  /** Shell expression of the project directory; omitted where hooks run from it. */
  projectDir?: string;
}

/**
 * Where each target gets its scripts.  Folders whose files are hooks
 * themselves (`*.json`, or Cline's executables) get a `scripts` subfolder.
 */
const HOOK_FOLDERS: Partial<Record<HarnessId, HookFolder>> = {
  'claude-code': { dir: '.claude/hooks', projectDir: '${CLAUDE_PROJECT_DIR}' },
  cline: { dir: '.cline/hooks/scripts' },
  codex: { dir: '.codex/hooks', projectDir: '$(git rev-parse --show-toplevel)' },
  copilot: { dir: '.github/hooks/scripts' },
  cursor: { dir: '.cursor/hooks' },
  'gemini-cli': { dir: '.gemini/hooks', projectDir: '$GEMINI_PROJECT_DIR' },
  grok: { dir: '.grok/hooks/scripts', projectDir: '$GROK_WORKSPACE_ROOT' },
  kiro: { dir: '.kiro/hooks/scripts' },
  windsurf: { dir: '.devin/hooks', projectDir: '$DEVIN_PROJECT_DIR' },
};

// ---------------------------------------------------------------------------
// Finding paths in a shell command
// ---------------------------------------------------------------------------

/** A word of a shell command; `start` and `end` delimit it with its quotes. */
interface Word {
  start: number;
  end: number;
  /** Text without quotes and without the project directory; undefined when it depends on the shell. */
  text?: string;
  /** The word began with the project directory variable. */
  fromProjectDir: boolean;
  /** An operator such as `|` or `>`. */
  operator?: string;
}

/** Split a command into words. Only as much shell as needed to find plain paths safely. */
function shellWords(command: string, projectDir: RegExp | undefined): Word[] {
  const words: Word[] = [];
  let i = 0;
  while (i < command.length) {
    const operator = /(\n|&&|\|\||;;|>>|[;&|<>()])/y;
    operator.lastIndex = i;
    const op = operator.exec(command);
    if (op) {
      words.push({ start: i, end: operator.lastIndex, operator: op[1]!, fromProjectDir: false });
      i = operator.lastIndex;
      continue;
    }
    if (/\s/.test(command[i]!)) {
      i += 1;
      continue;
    }
    if (command[i] === '#') {
      while (i < command.length && command[i] !== '\n') i += 1;
      continue;
    }
    const word: Word = { start: i, end: i, fromProjectDir: false };
    let text = '';
    let dynamic = command[i] === '~';
    let quote = '';
    for (; i < command.length; i += 1) {
      const char = command[i]!;
      if (quote === '' && /[\s;&|<>()]/.test(char)) break;
      if (char === quote) quote = '';
      else if (quote === '' && (char === '"' || char === "'")) quote = char;
      else if (quote === "'") text += char;
      else if (char === '\\') {
        i += 1;
        text += command[i] ?? '';
      } else if (char === '$' || char === '`') {
        if (projectDir && text === '' && !word.fromProjectDir) {
          projectDir.lastIndex = i;
          if (projectDir.test(command)) {
            word.fromProjectDir = true;
            i = projectDir.lastIndex - 1;
            continue;
          }
        }
        dynamic = true;
        // Skip a command substitution as a whole; its words are not ours.
        if (command.startsWith('$(', i)) {
          let depth = 0;
          for (i += 1; i < command.length; i += 1) {
            if (command[i] === '(') depth += 1;
            if (command[i] === ')' && (depth -= 1) === 0) break;
          }
        }
      } else {
        if (quote === '' && /[*?[\]{}]/.test(char)) dynamic = true;
        text += char;
      }
    }
    word.end = Math.min(i, command.length);
    if (!dynamic && quote === '') word.text = text;
    words.push(word);
  }
  return words;
}

/** Interpreters whose first operand is a script, with the options that may come before it. */
const INTERPRETERS: [name: RegExp, options: RegExp][] = [
  [/^(?:ba|da|k|z)?sh$/, /^-[eluvx]+$/],
  [/^python[\d.]*$/, /^-[BEIOSqsu]+$/],
  [/^(?:node|tsx|ruby|perl|php|pwsh|source|\.)$/, /^$/],
  [/^(?:bun|deno)$/, /^run$/],
];
/** Commands that run the command after them. */
const WRAPPERS = /^(?:command|env|exec|nohup|npx|time|!|if|then|do|else|while|\{)$/;

/** Indexes of the words that are run as a script, directly or by an interpreter. */
function scriptWords(words: Word[]): Set<number> {
  const scripts = new Set<number>();
  let expect: 'command' | 'nothing' | RegExp = 'command';
  let afterRedirect = false;
  words.forEach((word, index) => {
    if (word.operator !== undefined) {
      afterRedirect = /[<>]/.test(word.operator);
      if (!afterRedirect) expect = 'command';
      return;
    }
    if (afterRedirect) {
      afterRedirect = false;
      return;
    }
    const { text } = word;
    if (expect === 'nothing') return;
    if (expect === 'command') {
      if (text !== undefined && !word.fromProjectDir && (/^\w+=/.test(text) || WRAPPERS.test(text))) return;
      const interpreter = word.fromProjectDir ? undefined : INTERPRETERS.find(([name]) => name.test(path.posix.basename(text ?? '')));
      if (interpreter) expect = interpreter[1];
      else {
        if (word.fromProjectDir || text?.includes('/')) scripts.add(index);
        expect = 'nothing';
      }
      return;
    }
    if (text !== undefined && !word.fromProjectDir && expect.test(text)) return;
    // Any other option may change what the next word means, so do not guess.
    if (word.fromProjectDir || !text?.startsWith('-')) scripts.add(index);
    expect = 'nothing';
  });
  return scripts;
}

interface PathReference {
  start: number;
  end: number;
  /** As the user wrote it, for messages. */
  shown: string;
  /** Normalized POSIX path relative to the source; undefined when it leaves it or cannot be resolved. */
  rel?: string;
  isScript: boolean;
}

/** POSIX path below the source directory, or undefined when it is not inside. */
function insidePath(text: string): string | undefined {
  if (text === '' || text.startsWith('-') || /[\0\r\n\\]/.test(text) || path.posix.isAbsolute(text) || /^[A-Za-z]:/.test(text)) return undefined;
  const rel = path.posix.normalize(text);
  return rel === '.' || rel === '..' || rel.startsWith('../') ? undefined : rel;
}

function pathReferences(hook: Hook, source: HarnessId): PathReference[] {
  const command = hook.command ?? '';
  const projectDir = PROJECT_DIR[source];
  // Exec form: with `args`, `command` is one program path and no shell runs.
  if (source === 'claude-code' && Array.isArray(hook.extra?.[source]?.args)) {
    const text = command.replace(/^\$(?:CLAUDE_PROJECT_DIR|\{CLAUDE_PROJECT_DIR\})\//, '');
    return [{ start: 0, end: command.length, shown: command, rel: insidePath(text), isScript: text.includes('/') }];
  }
  const words = shellWords(command, projectDir);
  // The lines of a here-document are data, not commands.
  const scripts = command.includes('<<') ? new Set<number>() : scriptWords(words);
  return words.flatMap((word, index): PathReference[] => {
    if (word.operator !== undefined) return [];
    const isScript = scripts.has(index);
    const raw = command.slice(word.start, word.end);
    const text = word.fromProjectDir ? (word.text?.startsWith('/') ? word.text.slice(1) : undefined) : word.text;
    return [{ start: word.start, end: word.end, shown: word.fromProjectDir ? raw : (text ?? raw), rel: text === undefined ? undefined : insidePath(text), isScript }];
  });
}

// ---------------------------------------------------------------------------
// Reading a script
// ---------------------------------------------------------------------------

interface Script {
  rel: string;
  bytes: Buffer;
  executable: boolean;
}

/** File and folder names that commonly hold secrets. */
const SECRET_NAME =
  /^(?:\.git|\.env.*|.*\.env|\.netrc|\.npmrc|\.pypirc|\.pgpass|\.htpasswd|\.ssh|\.aws|\.gnupg|\.kube|\.docker|id_(?:rsa|dsa|ecdsa|ed25519).*|(?:credentials?|secrets?)(?:\.\w+)?|.*\.(?:pem|key|p12|pfx|jks|keystore|kdbx))$/i;
const SECRET_CONTENT = [
  /-----BEGIN [A-Z ]*PRIVATE KEY/,
  /\b(?:sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|AKIA[0-9A-Z]{16}|xox[abprs]-[\w-]{10,}|AIza[\w-]{30,}|eyJ[\w-]{10,}\.eyJ[\w-]{10,})/,
  /\b(?:Bearer|Basic)\s+[\w.~+/-]{12,}/,
  /:\/\/[^\s/@:$]+:[^\s/@$]+@/,
  // name = "literal", or NAME=literal as a shell assignment
  new RegExp(`${SECRET_VALUE_KEYS.source}[\\w.-]*["']?\\]?\\s*[:=]\\s*["'][^"'\`$\\s{}]{6,}["']`, 'i'),
  new RegExp(`^[ \\t]*(?:export[ \\t]+)?\\w*${SECRET_VALUE_KEYS.source}\\w*=[^\\s"'\`$()]{6,}`, 'im'),
];

/** Ways a script loads a file next to it, or finds its own folder. */
const SIBLING_USE = [
  /(?:^|[;&|]\s*|\bthen\s+)(?:source|\.)[ \t]+["']?[^\s"']/m,
  /\bBASH_SOURCE\b|\b(?:dirname|realpath|readlink)\b[^\n]*\$\{?0|\$\{0%/,
  /\b(?:require|import)\s*\(\s*["'`]\.{1,2}\//,
  /\bfrom\s+["']\.{1,2}\/|^[ \t]*import\s+["']\.{1,2}\//m,
  /\brequire_relative\b|^[ \t]*from[ \t]+\.+\w*[ \t]+import\b/m,
  /\b__file__\b|\b__dirname\b|\b__filename\b|\bimport\.meta\b|\$PSScriptRoot\b/,
];

async function usesSiblings(rel: string, abs: string, text: string): Promise<boolean> {
  const code = text.replace(/^[ \t]*#.*$/gm, '');
  if (SIBLING_USE.some((pattern) => pattern.test(code))) return true;
  const dir = path.posix.dirname(rel);
  if (dir !== '.' && code.includes(`${dir}/`)) return true;
  // Python: `import helper` with a helper.py next to the script.
  for (const [, name] of code.matchAll(/^[ \t]*(?:import|from)[ \t]+(\w+)/gm)) {
    const module = path.join(path.dirname(abs), name!);
    if ((await pathExists(`${module}.py`)) || (await pathExists(path.join(module, '__init__.py')))) return true;
  }
  return false;
}

/** Read a script, or say why it must not be copied. */
async function readScript(srcRoot: string, rel: string): Promise<Script | { problem: string }> {
  const abs = path.join(srcRoot, ...rel.split('/'));
  const realRoot = await fs.realpath(srcRoot);
  const real = await fs.realpath(abs);
  if (inOutput(real)) return { problem: 'it is in the output directory' };
  const inside = path.relative(realRoot, real);
  if (inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) {
    return { problem: 'it leads outside the source directory through a symlink' };
  }
  if ([...rel.split('/'), ...inside.split(path.sep)].some((segment) => SECRET_NAME.test(segment))) {
    return { problem: 'its name suggests that it holds secrets' };
  }
  // O_NONBLOCK: opening a FIFO must not hang. Neither flag exists on Windows.
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);
  const handle = await fs.open(real, flags);
  try {
    const st = await handle.stat();
    if (!st.isFile()) return { problem: 'it is not a regular file' };
    if (st.size > MAX_SCRIPT_BYTES) return { problem: `it is larger than ${MAX_SCRIPT_BYTES / 1024 / 1024} MiB` };
    const bytes = await handle.readFile();
    if (bytes.includes(0)) return { problem: 'it is a binary file' };
    const text = bytes.toString('utf8');
    if (text.split('\n').some((line) => line.length > MAX_LINE_LENGTH)) return { problem: 'it has very long lines, so it cannot be checked for secrets' };
    if (SECRET_CONTENT.some((pattern) => pattern.test(text))) return { problem: 'it seems to contain a secret' };
    if (await usesSiblings(rel, real, text)) return { problem: 'it uses its own location or files next to it, which would be missing after the copy' };
    return { rel, bytes, executable: (st.mode & 0o111) !== 0 };
  } finally {
    await handle.close();
  }
}

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------

export interface HookScriptOptions {
  /** Copy scripts instead of only reporting them. */
  copy: boolean;
  /** True for files the user asked to leave out. */
  isIgnored: (rel: string) => boolean;
}

export interface HookScriptPlan {
  /** The source with rewritten hook commands. */
  bundle: Bundle;
  /** Add the copied scripts and the diagnostics to what the target planned. */
  finish: (plan: { files: PlannedFile[]; diagnostics: Diagnostic[] }) => void;
}

const warning = (hook: Hook, message: string): Diagnostic => makeDiagnostic('warn', 'lossy', 'hooks', message, hook.event);

/** Whitespace-separated paths, wherever they are; also finds those inside `bash -c '...'`. */
function looseTokens(command: string): string[] {
  return command
    .split(/\s+/)
    .map((raw) => raw.replace(/^["'`(]+|["'`),;]+$/g, ''))
    .filter((token) => !/^[~/-]|[$*?{}|<>]/.test(token));
}

async function isFileInside(srcRoot: string, rel: string): Promise<boolean> {
  const file = path.join(srcRoot, ...rel.split('/'));
  const st = await fs.stat(file).catch(() => undefined);
  if (st?.isFile()) sourceTree.getStore()?.inputs?.add(file);
  return st?.isFile() ?? false;
}

/** Script name that needs no quoting. */
const safeName = (rel: string): string => path.posix.basename(rel).replace(/[^A-Za-z0-9._-]/g, '_');

/**
 * Choose a name in the hook folder for every script.  Scripts with the same
 * name and content share one copy; otherwise the first path in sorted order
 * keeps the name and the others get a suffix derived from their path.
 */
function assignCopies(scripts: Script[], dir: string): Map<string, string> {
  // Compared in lower case: macOS and Windows would put both names in one file.
  const taken = new Map<string, { script: Script; wanted: string; copy: string }>();
  const copies = new Map<string, string>();
  for (const script of [...scripts].sort((a, b) => (a.rel < b.rel ? -1 : 1))) {
    const wanted = safeName(script.rel);
    const twin = [...taken.values()].find(
      (other) => other.wanted === wanted && other.script.executable === script.executable && other.script.bytes.equals(script.bytes),
    );
    if (twin) {
      copies.set(script.rel, twin.copy);
      continue;
    }
    const { name: stem, ext } = path.posix.parse(wanted);
    const hash = createHash('sha1').update(script.rel).digest('hex');
    const name = [wanted, `${stem}-${hash.slice(0, 8)}${ext}`].find((option) => !taken.has(option.toLowerCase())) ?? `${stem}-${hash}${ext}`;
    const copy = `${dir}/${name}`;
    taken.set(name.toLowerCase(), { script, wanted, copy });
    copies.set(script.rel, copy);
  }
  return copies;
}

/** Why the paths of this hook cannot be resolved from the project directory, if so. */
function unresolvable(hook: Hook, source: HarnessId): string | undefined {
  if (hook.scope === 'user') return 'user-scope hooks do not run from the source directory';
  const own = hook.extra?.[source] ?? {};
  if (own.shell === 'powershell' || own.commandKey === 'powershell') return 'its command is written for PowerShell';
  const legacy = own.legacyFields as Record<string, unknown> | undefined;
  if (own.cwd !== undefined || legacy?.working_directory !== undefined) return 'the hook runs in another directory';
  return undefined;
}

/** Look up the scripts of `source` once; the result plans any number of targets. */
export async function readHookScripts(
  source: Bundle,
  srcRoot: string,
  opts: HookScriptOptions,
): Promise<(target: HarnessId, sameTree: boolean) => HookScriptPlan> {
  const commandLines = source.hooks.map(withCommandLine);
  const hooks = await Promise.all(
    commandLines.map(async (hook) => {
      if (hook.type !== 'command' || !hook.command) return { references: [], loose: [] };
      const found = pathReferences(hook, source.source);
      const exists = await Promise.all(found.map(async (ref) => ref.rel !== undefined && (await isFileInside(srcRoot, ref.rel))));
      const references = found.filter((_, i) => exists[i]);
      // A script that is run but cannot be found or resolved.
      const unresolved = found.filter((ref, i) => !exists[i] && ref.isScript && ref.rel === undefined && !/^[~/]/.test(ref.shown));
      const loose: { shown: string; rel: string }[] = [];
      for (const shown of looseTokens(hook.command)) {
        const rel = insidePath(shown);
        if (rel !== undefined && !references.some((ref) => ref.rel === rel) && (await isFileInside(srcRoot, rel))) loose.push({ shown, rel });
      }
      return { references, unresolved, loose };
    }),
  );
  const loaded = new Map<string, Script | { problem: string }>();
  if (opts.copy) {
    for (const ref of hooks.flatMap(({ references }) => references)) {
      if (!ref.isScript || loaded.has(ref.rel!)) continue;
      const script = opts.isIgnored(ref.rel!)
        ? { problem: 'an ignore pattern leaves it out' }
        : await readScript(srcRoot, ref.rel!).catch((): { problem: string } => ({ problem: 'it cannot be read' }));
      loaded.set(ref.rel!, script);
    }
  }

  return (target, sameTree) => {
    const folder = opts.copy ? HOOK_FOLDERS[target] : undefined;
    const sameHarness = target === source.source;
    const diagnostics: Diagnostic[] = [];
    const seen = new Set<string>();
    const report = (hook: Hook, key: string, message: string): void => {
      // Nothing moves then, so there is nothing to do by hand.
      if (seen.has(key) || (sameHarness && sameTree)) return;
      seen.add(key);
      diagnostics.push(warning(hook, message));
    };
    const notCopied = (hook: Hook, shown: string, key: string): void =>
      report(hook, key, `Hook command references '${shown}', a script file in the source tree; hook scripts are not copied — copy it to the target (and adjust the path) so the hook keeps working`);

    if (!folder) {
      source.hooks.forEach((hook, i) => {
        for (const { shown, rel } of [...hooks[i]!.references, ...hooks[i]!.loose]) notCopied(hook, shown, rel!);
      });
      return {
        bundle: source,
        finish: (plan) => {
          if (!sameHarness) plan.diagnostics.push(...diagnostics);
        },
      };
    }

    const usable = source.hooks.map((hook, i) =>
      unresolvable(hook, source.source) !== undefined
        ? []
        : hooks[i]!.references.flatMap((ref) => {
            const script = ref.isScript ? loaded.get(ref.rel!) : undefined;
            return script && 'bytes' in script ? [{ ref, script }] : [];
          }),
    );
    const scripts = [...new Map(usable.flat().map(({ script }) => [script.rel, script])).values()];
    // The same harness keeps its paths, so the files go to the same place.
    const copies = sameHarness ? new Map(scripts.map(({ rel }) => [rel, rel])) : assignCopies(scripts, folder.dir);

    const rewritten = (sameHarness ? source.hooks : commandLines).map((hook, i): Hook => {
      if (!sameHarness && switchedOffIn(source, hook) !== undefined) return hook; // left out later; a new command would hide that
      let command = hook.command;
      const reason = unresolvable(hook, source.source);
      for (const ref of hooks[i]!.references) {
        const script = ref.isScript ? loaded.get(ref.rel!) : undefined;
        if (!ref.isScript) {
          if (!sameHarness) notCopied(hook, ref.shown, ref.rel!);
        } else if (reason !== undefined || (script && 'problem' in script)) {
          const why = reason ?? (script as { problem: string }).problem;
          report(hook, ref.rel!, `Hook script '${ref.shown}' was not copied: ${why}; the command still points to the original path — move the script by hand if the hook should keep working`);
        }
      }
      for (const { shown, rel } of hooks[i]!.loose) if (!sameHarness) notCopied(hook, shown, rel);
      for (const { shown } of hooks[i]!.unresolved ?? []) {
        report(hook, shown, `Hook script '${shown}' was not copied: its path leaves the source directory or depends on the shell; check that the hook still works`);
      }
      // From the end, so earlier positions stay valid.
      if (!sameHarness) {
        for (const { ref, script } of [...usable[i]!].reverse()) {
          const copy = copies.get(script.rel)!;
          const word = folder.projectDir === undefined ? copy : `"${folder.projectDir}/${copy}"`;
          command = command!.slice(0, ref.start) + word + command!.slice(ref.end);
        }
      }
      return command === hook.command ? hook : { ...hook, command };
    });

    return {
      bundle: { ...source, hooks: rewritten },
      finish: (plan) => {
        plan.diagnostics.push(...diagnostics);
        const texts = plan.files.map((file) => (typeof file.content === 'string' ? file.content : ''));
        const files = new Map<string, PlannedFile>();
        for (const script of scripts) {
          const copy = copies.get(script.rel)!;
          // The target may have dropped every hook that runs this script.
          if (!sameHarness && !texts.some((text) => text.includes(copy))) continue;
          const hook = source.hooks[usable.findIndex((refs) => refs.some((use) => use.script.rel === script.rel))]!;
          if (plan.files.some((file) => file.path.toLowerCase() === copy.toLowerCase())) {
            plan.diagnostics.push(warning(hook, `Hook script '${script.rel}' was not copied: ${target} already gets another file at ${copy}`));
            continue;
          }
          if (!sameTree || copy !== script.rel) {
            const text = script.bytes.toString('utf8');
            // Bytes that are not valid UTF-8 are kept as they are.
            const content = Buffer.from(text, 'utf8').equals(script.bytes) ? text : new Uint8Array(script.bytes);
            files.set(copy, { path: copy, content, mode: script.executable ? 0o755 : 0o644 });
          }
          if (sameHarness) continue;
          const variables = [...new Set(script.bytes.toString('utf8').match(/\b(?:CLAUDE|CURSOR|DEVIN|GEMINI|GROK)_[A-Z_]+/g) ?? [])];
          const uses = variables.length > 0 ? ` It uses ${variables.join(', ')}, which ${target} may not set.` : '';
          plan.diagnostics.push(
            warning(
              hook,
              `Hook script '${script.rel}' copied to '${copy}'. ${target} hooks may send different input and expect different output and exit codes than ${source.source} hooks.${uses} Review the script before relying on it`,
            ),
          );
        }
        plan.files.push(...files.values());
      },
    };
  };
}
