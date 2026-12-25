/**
 * Shared helpers for adapters: bundle creation, diagnostics, naming,
 * foreign-extra loss reporting, and the rules -> instructions fallback.
 */

import { createHash } from 'node:crypto';
import {
  ARTIFACT_KINDS,
  type Adapter,
  type ArtifactKind,
  type Bundle,
  type Diagnostic,
  type HarnessId,
  type Command,
  type Hook,
  type Instruction,
  type PlannedFile,
  type Rule,
  type Skill,
} from '../ir/types.js';
import {
  findCanonicalPlaceholders,
  namedArgumentPattern,
  replaceCanonicalPlaceholders,
  type PlaceholderCodec,
} from '../ir/placeholders.js';
import { makeDiagnostic } from '../util/diagnostics.js';
import { asArguments, asStringList } from '../util/frontmatter.js';
import { mappedModel } from '../util/model-map.js';
import {
  formatRuleString,
  fromCanonicalMatcher,
  fromCanonicalTool,
  getToolMap,
  isMcpCanonical,
  parseRuleString,
  toCanonicalMatcher,
  toCanonicalTool,
  type ParsedRule,
  type ToolContext,
} from '../ir/tools.js';
import {
  fromCanonicalEvent,
  getEventMap,
  getEventMatcherSupport,
  isKnownCanonicalEvent,
  type KnownCanonicalEvent,
  type MatcherSubject,
} from '../ir/events.js';

export const ALL_KINDS: ArtifactKind[] = [...ARTIFACT_KINDS];

export function createBundle(source: HarnessId): Bundle {
  return {
    source,
    instructions: [],
    rules: [],
    skills: [],
    commands: [],
    agents: [],
    mcpServers: [],
    hooks: [],
    diagnostics: [],
  };
}

export function diag(
  level: Diagnostic['level'],
  code: Diagnostic['code'],
  kind: ArtifactKind,
  message: string,
  item?: string,
  field?: string,
): Diagnostic {
  return makeDiagnostic(level, code, kind, message, item, field);
}

export function wantKind(kinds: ArtifactKind[], kind: ArtifactKind): boolean {
  return kinds.length === 0 || kinds.includes(kind);
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Uint8Array);
}

export function stripUndefinedDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripUndefinedDeep);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      out[k] = stripUndefinedDeep(v);
    }
    return out;
  }
  return value;
}

/** Maximum length of a generated kebab identifier (path component safe). */
export const MAX_KEBAB_LENGTH = 64;

/**
 * kebab-case identifier; always returns a non-empty [a-z0-9-]+ string no
 * longer than MAX_KEBAB_LENGTH (long names are truncated with a stable hash
 * suffix so they cannot exceed filesystem filename limits or collide silently).
 */
export function toKebab(input: string, fallback = 'item'): string {
  const s = input
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  const base = s.length > 0 ? s : fallback;
  if (base.length <= MAX_KEBAB_LENGTH) return base;
  const hash = createHash('sha1').update(input).digest('hex').slice(0, 8);
  const head = base.slice(0, MAX_KEBAB_LENGTH - 9).replace(/-+$/g, '');
  return `${head || fallback.slice(0, MAX_KEBAB_LENGTH - 9)}-${hash}`;
}

/** True if `seg` is a single safe path component (no separators, traversal, control chars, or overlong UTF-8). */
export function isSafePathSegment(seg: string): boolean {
  if (seg.length === 0 || seg === '.' || seg === '..') return false;
  if (seg.includes('/') || seg.includes('\\') || seg.includes('\0')) return false;
  if (/[\u0000-\u001f\u007f]/.test(seg)) return false;
  if (/^[A-Za-z]:/.test(seg)) return false;
  if (Buffer.byteLength(seg, 'utf8') > 200) return false;
  return true;
}

/** True if `rel` is a safe relative POSIX path confined under an output directory. */
export function isSafeRelPath(rel: string): boolean {
  if (rel.length === 0 || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')) return false;
  if (/^[A-Za-z]:/.test(rel)) return false;
  if (/[\u0000-\u001f\u007f]/.test(rel)) return false;
  const segs = rel.split('/');
  if (segs.length === 0) return false;
  return segs.every((seg) => isSafePathSegment(seg));
}

/** kebab-case name derived from a relative path; optionally strips a file extension. */
export function kebabFromPath(relPath: string, stripExt = true): string {
  let p = relPath.replace(/\\/g, '/');
  if (stripExt) p = p.replace(/\.(md|mdx|markdown|json|jsonc|toml|yaml|yml|txt)$/i, '');
  return toKebab(p, 'item');
}

/** Basename without extension, kebab-cased. */
export function kebabBasename(relPath: string, stripExt = true): string {
  const base = relPath.replace(/\\/g, '/').split('/').pop() ?? relPath;
  return kebabFromPath(base, stripExt);
}

export function trimBody(body: string): string {
  return body.replace(/\r\n/g, '\n').trim();
}

/** Deep-copy a plain JSON-like object, dropping undefined values; non-objects become {}. */
export function copyPlainObject(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? (stripUndefinedDeep(value) as Record<string, unknown>) : {};
}

/** True if `rel` is a safe relative path for a planned output file (no traversal/absolute/control chars). */
export function safeRelFile(rel: string): boolean {
  if (rel.length === 0 || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')) return false;
  if (/^[A-Za-z]:/.test(rel) || /[\u0000-\u001f\u007f]/.test(rel)) return false;
  return rel.split('/').every(
    (s) => s.length > 0 && s !== '.' && s !== '..' && Buffer.byteLength(s, 'utf8') <= 200,
  );
}

export function firstNonEmptyLine(body: string): string {
  for (const line of body.split(/\r?\n/)) {
    const t = line.trim();
    if (t.length > 0) return t;
  }
  return '';
}

/** MCP server/tool identifier part used by harnesses whose MCP names cannot contain punctuation; `*` (any server) stays. */
export function normalizeMcpPart(server: string): string {
  if (server === '*') return server;
  return server.replace(/[^A-Za-z0-9_-]/g, '_');
}

function pruneEmptyObjects(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(pruneEmptyObjects);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const cleaned = pruneEmptyObjects(v);
      if (isPlainObject(cleaned) && Object.keys(cleaned).length === 0) continue;
      out[k] = cleaned;
    }
    return out;
  }
  return value;
}

export function setItemExtra(
  target: { extra?: Record<string, Record<string, unknown>> },
  harnessId: string,
  data: Record<string, unknown>,
): void {
  const clean = pruneEmptyObjects(stripUndefinedDeep(data));
  if (!isPlainObject(clean)) return;
  const keys = Object.keys(clean);
  if (keys.length === 0) return;
  target.extra ??= {};
  target.extra[harnessId] = clean as Record<string, unknown>;
}

/** One word of a command as it is typed in a shell. */
export const shellWord = (word: string): string => (word === '' || /[\s"'\\$`|&;<>()]/.test(word) ? `"${word.replace(/["\\$`]/g, '\\$&')}"` : word);

/** One argument of a program that was started without a shell, for a command line: nothing in it is expanded. */
export const shellArgument = (word: string): string => (/^[\w@%+:,./-]+$/.test(word) ? word : `"${word.replace(/["\\$`]/g, '\\$&')}"`);

/** Where the source harness has switched `hook` off, or undefined when it runs. */
export function switchedOffIn({ source, extra, hooksOffIn }: Bundle, hook: Hook): string | undefined {
  if (hooksOffIn !== undefined) return hooksOffIn;
  const own = hook.extra?.[source] ?? {};
  const settings = extra?.[source]?.settings;
  if (source === 'claude-code') return isPlainObject(settings) && settings.disableAllHooks === true ? '.claude/settings.json (disableAllHooks)' : undefined;
  if (source === 'kiro') return own.enabled === false ? `${hook.sourcePath ?? 'its file'} (enabled: false)` : undefined;
  if (source === 'copilot') {
    const files = extra?.copilot?.hooksFiles;
    const file = isPlainObject(files) ? files[String(own.file)] : undefined;
    return isPlainObject(file) && file.disableAllHooks === true ? `${String(own.file)} (disableAllHooks)` : undefined;
  }
  if (source !== 'gemini-cli' || !isPlainObject(settings) || !isPlainObject(settings.hooksConfig)) return undefined;
  const { enabled, disabled } = settings.hooksConfig;
  return enabled === false || (Array.isArray(disabled) && disabled.includes(own.name ?? hook.command)) ? '.gemini/settings.json (hooksConfig)' : undefined;
}

/** A Copilot hook with a program and a list of arguments, as the one command line that other harnesses have. */
export function withCommandLine(hook: Hook): Hook {
  const { commandKey, exec, args, ...own } = hook.extra?.copilot ?? {};
  if (commandKey !== 'exec') return hook;
  const command = [hook.command ?? '', ...(asArguments(args) ?? [])].map(shellArgument).join(' ');
  return { ...hook, command, extra: { ...hook.extra, copilot: own } };
}

/** Notes of the adapters about how an item was written, which are no fields of the user. */
const INTERNAL_HINTS = new Set(['file', 'instructionsEntry', 'fileName', 'commandKey', 'rawMatcher']);
/** The same, but they hold a name of the user that differs from the one that is written. */
const NAME_HINTS = new Set(['dirName', 'frontmatterName', 'originalName']);

/**
 * Emit a diagnostic for every foreign harness extra field that the target
 * cannot re-emit.  `skipKeys` lists fields the adapter reports itself.
 */
export function reportForeignExtras(
  targetId: HarnessId,
  kind: ArtifactKind,
  itemName: string,
  extra: Record<string, Record<string, unknown>> | undefined,
  out: Diagnostic[],
  skipKeys: string[] = [],
): void {
  if (!extra) return;
  for (const [harness, fields] of Object.entries(extra)) {
    if (harness === targetId) continue;
    if (!isPlainObject(fields)) continue;
    for (const [key, value] of Object.entries(fields)) {
      if (skipKeys.includes(key) || INTERNAL_HINTS.has(key)) continue;
      if (key === 'unreadEntry') {
        out.push(diag('warn', 'lossy', kind, `The instructions '${String(value)}' from ${harness} were not read, so ${targetId} does not get them`, itemName, 'body'));
        continue;
      }
      if (NAME_HINTS.has(key)) {
        out.push(diag('warn', 'lossy', kind, `The name '${String(value)}' from ${harness} is written as '${itemName}' in ${targetId}`, itemName, 'name'));
        continue;
      }
      if (isPlainObject(value) && Object.keys(value).length > 0) {
        for (const sub of Object.keys(value)) {
          out.push(
            diag(
              'warn',
              'lossy',
              kind,
              `Field '${key}.${sub}' from ${harness} is not representable in ${targetId}; not carried over`,
              itemName,
              `${key}.${sub}`,
            ),
          );
        }
      } else {
        out.push(
          diag(
            'warn',
            'lossy',
            kind,
            `Field '${key}' from ${harness} is not representable in ${targetId}; not carried over`,
            itemName,
            key,
          ),
        );
      }
    }
  }
}

/**
 * Report a skill's `paths` scoping when the target adapter cannot express it.
 * One diagnostic per skill, naming the skill (F-01).
 */
export function reportSkillPathsDropped(
  targetId: HarnessId,
  skill: { name: string; paths?: string[] },
  out: Diagnostic[],
): void {
  if (!skill.paths || skill.paths.length === 0) return;
  out.push(
    diag(
      'warn',
      'lossy',
      'skills',
      `Skill '${skill.name}' paths scoping (${skill.paths.join(', ')}) is not representable in ${targetId}; paths not carried over`,
      skill.name,
      'paths',
    ),
  );
}

/** Report bundle-level foreign config extras as dropped diagnostics. */
export function reportForeignBundleExtras(
  targetId: HarnessId,
  bundle: Bundle,
  out: Diagnostic[],
  kind: ArtifactKind = 'permissions',
): void {
  if (!bundle.extra) return;
  for (const [harness, fields] of Object.entries(bundle.extra)) {
    if (harness === targetId) continue;
    if (!isPlainObject(fields)) continue;
    for (const [key, value] of Object.entries(fields)) {
      if (key === 'hooksFiles') continue; // a note about `disableAllHooks`, reported with the hooks
      if (isPlainObject(value) && Object.keys(value).length > 0) {
        for (const sub of Object.keys(value)) {
          out.push(
            diag(
              'warn',
              'lossy',
              kind,
              `Config field '${key}.${sub}' from ${harness} is not representable in ${targetId}; not carried over`,
              `${key}.${sub}`,
              `${key}.${sub}`,
            ),
          );
        }
      } else {
        out.push(
          diag(
            'warn',
            'lossy',
            kind,
            `Config field '${key}' from ${harness} is not representable in ${targetId}; not carried over`,
            key,
            key,
          ),
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Rules -> instructions fallback (spec section 6)
// ---------------------------------------------------------------------------

/**
 * If every glob shares a simple literal directory prefix (e.g.
 * `src/api/**\/*.ts` -> `src/api`), return that prefix; otherwise null.
 */
export function simpleDirPrefix(globs: string[]): string | null {
  if (globs.length === 0) return null;
  let common: string | null = null;
  for (const raw of globs) {
    const norm = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (norm.length === 0 || norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) return null;
    if (!/[*?[\]{}]/.test(norm)) return null;
    const segs = norm.split('/');
    if (segs.includes('..')) return null;
    const literal: string[] = [];
    for (const seg of segs) {
      if (seg === '' || /[*?[\]{}]/.test(seg)) break;
      literal.push(seg);
    }
    if (literal.length === 0) return null;
    const prefix = literal.join('/');
    if (common === null) common = prefix;
    else if (common !== prefix) return null;
  }
  if (!common) return null;
  if (common.split('/').some((s) => s === '' || s === '.' || s === '..')) return null;
  return common;
}

export function ruleSectionText(rule: Rule): string {
  const heading = rule.description?.trim() || rule.name;
  const lines: string[] = [`## ${heading}`];
  let scope = '';
  if (rule.activation === 'glob' && rule.globs && rule.globs.length > 0) {
    scope = `Applies to files matching ${rule.globs.map((g) => `\`${g}\``).join(', ')}.`;
  } else if (rule.activation === 'always') {
    scope = 'Always applies.';
  } else if (rule.activation === 'model') {
    scope = 'Applies when the model determines this rule is relevant.';
  } else if (rule.activation === 'manual') {
    scope = 'Applies when the user explicitly requests this rule.';
  }
  if (scope) lines.push('', scope);
  if (rule.body.trim().length > 0) lines.push('', rule.body.trim());
  return lines.join('\n');
}

export interface RulesFallbackResult {
  /** directory ('' = root) -> markdown sections to append to that directory's instruction file */
  sectionsByDir: Map<string, string[]>;
  diagnostics: Diagnostic[];
}

/**
 * Apply the spec fallback for harnesses without native scoped rules:
 * append rule sections to the main instruction file as prose with the scope
 * stated ("Applies to files matching ..."), preferring a nested AGENTS.md in
 * the directory when globs share a simple directory prefix.
 */
export function planRulesAsInstructionSections(
  rules: Rule[],
  targetId: HarnessId,
  opts: { allowNestedDirs: boolean; nestedFileName?: string },
): RulesFallbackResult {
  const sectionsByDir = new Map<string, string[]>();
  const diagnostics: Diagnostic[] = [];
  for (const rule of rules) {
    let dir = '';
    if (opts.allowNestedDirs && rule.activation === 'glob' && rule.globs && rule.globs.length > 0) {
      const prefix = simpleDirPrefix(rule.globs);
      if (prefix) dir = prefix;
    }
    const list = sectionsByDir.get(dir) ?? [];
    list.push(ruleSectionText(rule));
    sectionsByDir.set(dir, list);
    if (dir) {
      diagnostics.push(
        diag(
          'warn',
          'approximated',
          'rules',
          `Rule '${rule.name}' has no native rule format in ${targetId}; converted to nested instructions at ${dir}/${opts.nestedFileName ?? 'AGENTS.md'} (glob scope approximated by directory scoping)`,
          rule.name,
        ),
      );
    } else {
      const scope =
        rule.activation === 'glob' && rule.globs
          ? ` with glob scope stated in prose (${rule.globs.join(', ')})`
          : ` (activation: ${rule.activation})`;
      diagnostics.push(
        diag(
          'warn',
          'approximated',
          'rules',
          `Rule '${rule.name}' has no native rule format in ${targetId}; appended to ${opts.nestedFileName ?? 'AGENTS.md'} as an always-loaded section${scope}`,
          rule.name,
        ),
      );
    }
  }
  return { sectionsByDir, diagnostics };
}

// ---------------------------------------------------------------------------
// Planning helpers
// ---------------------------------------------------------------------------

/** Collect planned files in a path-keyed map so one path can be built once. */
export function plannedFileMap(): Map<string, PlannedFile> {
  return new Map();
}

/**
 * Store a planned file by path. The overload with diagnostics reports a
 * collision when a file at the same path was already planned.
 */
export function filesMapPut(map: Map<string, PlannedFile>, file: PlannedFile): void;
export function filesMapPut(
  map: Map<string, PlannedFile>,
  diagnostics: Diagnostic[],
  kind: ArtifactKind,
  item: string,
  file: PlannedFile,
): void;
export function filesMapPut(
  map: Map<string, PlannedFile>,
  fileOrDiagnostics: PlannedFile | Diagnostic[],
  kind?: ArtifactKind,
  item?: string,
  file?: PlannedFile,
): void {
  if (Array.isArray(fileOrDiagnostics)) {
    const planned = file as PlannedFile;
    if (map.has(planned.path)) {
      fileOrDiagnostics.push(
        diag('warn', 'lossy', kind as ArtifactKind, `${item} overwrote an already-planned file at ${planned.path}`, item),
      );
    }
    map.set(planned.path, planned);
    return;
  }
  map.set(fileOrDiagnostics.path, fileOrDiagnostics);
}

/** Merge a patch into `bundle.extra[harnessId]`, preserving unrelated existing keys. */
export function mergeBundleExtra(
  bundle: Bundle,
  harnessId: HarnessId,
  patch: Record<string, unknown>,
): void {
  bundle.extra ??= {};
  const existing = isPlainObject(bundle.extra[harnessId]) ? copyPlainObject(bundle.extra[harnessId]) : {};
  bundle.extra[harnessId] = { ...existing, ...patch };
}

/**
 * Deterministic hook sort key. Some adapters order hooks by source file first
 * (`includeSourcePath: true`); others order only by hook fields.
 */
export function hookSortKey(h: Hook, includeSourcePath = true): string {
  return [
    ...(includeSourcePath ? [h.sourcePath ?? ''] : []),
    h.event,
    h.matcher ?? '',
    h.type,
    h.command ?? '',
    h.url ?? '',
    h.prompt ?? '',
    String(h.timeoutMs ?? ''),
  ].join('\u0000');
}

export function sortHooks(hooks: Hook[], opts: { includeSourcePath?: boolean } = {}): Hook[] {
  const includeSourcePath = opts.includeSourcePath ?? true;
  return [...hooks].sort((a, b) => {
    const ka = hookSortKey(a, includeSourcePath);
    const kb = hookSortKey(b, includeSourcePath);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

/** Pending instruction file accumulator used by adapters that merge instructions/rules per path. */
export interface PendingInstructionFile {
  instructionBodies: string[];
  instructionNames: string[];
  ruleSections: string[];
}

export function ensurePendingInstructionFile(
  pending: Map<string, PendingInstructionFile>,
  rel: string,
): PendingInstructionFile {
  let p = pending.get(rel);
  if (!p) {
    p = { instructionBodies: [], instructionNames: [], ruleSections: [] };
    pending.set(rel, p);
  }
  return p;
}

export function sortByName<T extends { name: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * The name for an item: `name`, or `name-2`, ... when a different item has it.
 * `id` tells items apart; a second one with the same id is meant to replace the first.
 */
export function claimName(taken: Map<string, string>, name: string, id: string): string {
  let unique = name;
  for (let i = 2; taken.has(unique) && taken.get(unique) !== id; i += 1) unique = `${name}-${i}`;
  taken.set(unique, id);
  return unique;
}

export const renamedDiagnostic = (kind: ArtifactKind, name: string, unique: string, sourcePath: string | undefined): Diagnostic =>
  diag('warn', 'lossy', kind, `The name of ${sourcePath ?? 'an item'} becomes '${name}', which another one already has; renamed to '${unique}'`, unique, 'name');

/** root instruction file body merge helper (multiple root instructions -> one file). */
export function mergeInstructionBodies(bodies: string[]): string {
  return bodies
    .map((b) => b.trim())
    .filter((b) => b.length > 0)
    .join('\n\n')
    .concat(bodies.length > 0 ? '\n' : '');
}

/**
 * Common plan entry checks: validate a hook's fields are present enough to
 * render and report foreign extras.  Adapters can use directly.
 */
export function hookItemName(hook: Hook): string {
  return `${hook.event}${hook.matcher ? `:${hook.matcher}` : ''}`;
}

/** False for events whose matcher is about something else: `shell` is a type of subagent in Cursor, not the tool. */
export function matchesToolNames(harness: HarnessId, event: string): boolean {
  const support = getEventMatcherSupport(harness);
  if (!support) return true;
  // Cursor tests the text of the command on `beforeShellExecution` (cursor.md:457).
  if (!isKnownCanonicalEvent(event)) return !/ShellExecution$/.test(event);
  const tested = support[event];
  return tested === undefined || tested === 'toolName' || tested === 'fileEditTool';
}

/** The canonical form of a matcher that was read from `harness`. */
export function readHookMatcher(harness: HarnessId, event: string, matcher: string, ctx?: ToolContext): string {
  return matchesToolNames(harness, event) ? toCanonicalMatcher(harness, matcher, ctx) : matcher;
}

/** Events that are none of our own, with what their matcher is tested against in the harnesses that have them. */
const OTHER_EVENT_MATCHERS: Record<string, { subject: MatcherSubject; harnesses: HarnessId[] }> = {
  // claude-code.md:843, codex.md:584, kiro.md:422
  'other:PermissionRequest': { subject: 'toolName', harnesses: ['claude-code', 'codex', 'kiro'] },
  // claude-code.md:570; in Grok one of the tool events, with the matcher of the others (cursor.md:490-495)
  'other:PostToolUseFailure': { subject: 'toolName', harnesses: ['claude-code', 'grok'] },
  // claude-code.md:570, codex.md:588
  'other:PostCompact': { subject: 'compactTrigger', harnesses: ['claude-code', 'codex'] },
};

/**
 * Resolve a hook's matcher for a target harness (F-08).
 *
 * Matcher support is decided from the per-harness metadata in
 * `src/ir/events.ts` (sourced only from docs/research-final/*.md).  A matcher
 * is dropped (the hook itself is kept) when the target documents no matcher
 * semantics for the event, or documents semantics tested against something
 * else.  Dropping a matcher makes the hook run more often, so the single
 * `lossy` diagnostic names the dropped value, sets `field: 'matcher'` and
 * warns about the wider execution.  Tool-event matchers with matching
 * semantics are converted through the target matcher vocabulary unchanged.
 * Same-harness conversions preserve every matcher.  A match-everything matcher
 * (`''`, `*`, `.*`) that the target cannot hold is omitted without a
 * diagnostic: the hook runs exactly as often without it.
 */
export function resolveHookMatcher(
  targetId: HarnessId,
  sourceId: HarnessId,
  hook: Hook,
  diagnostics: Diagnostic[],
  ctx?: ToolContext,
): string | undefined {
  if (hook.matcher === undefined) return undefined;
  if (targetId === sourceId) {
    return matchesToolNames(targetId, hook.event) ? fromCanonicalMatcher(targetId, hook.matcher, ctx) : hook.matcher;
  }
  const matchesEverything = ['', '*', '.*'].includes(hook.matcher.trim());
  const eventKnown = isKnownCanonicalEvent(hook.event);
  const eventKey = eventKnown ? (hook.event as KnownCanonicalEvent) : undefined;
  const other = OTHER_EVENT_MATCHERS[hook.event];
  const shared = other !== undefined && [sourceId, targetId].every((id) => other.harnesses.includes(id)) ? other.subject : undefined;
  const targetSupport = shared !== undefined ? shared : eventKey ? getEventMatcherSupport(targetId)?.[eventKey] : undefined;
  const eventName = fromCanonicalEvent(targetId, hook.event) ?? hook.event;
  if (targetSupport === undefined) {
    if (matchesEverything) return undefined;
    diagnostics.push(
      diag(
        'warn',
        'lossy',
        'hooks',
        `Hook matcher '${hook.matcher}' for event '${hook.event}' is not carried over: ${targetId} does not document matcher support for '${eventName}'; without the matcher the hook will run more often (on every '${eventName}' occurrence)`,
        hookItemName(hook),
        'matcher',
      ),
    );
    return undefined;
  }
  const sourceSupport = shared !== undefined ? shared : eventKey ? getEventMatcherSupport(sourceId)?.[eventKey] : undefined;
  const sourceHasEventMap = getEventMap(sourceId) !== undefined;
  if (sourceSupport !== targetSupport && (sourceSupport !== undefined || sourceHasEventMap)) {
    if (matchesEverything) return undefined;
    const detail =
      sourceSupport === undefined
        ? `${targetId} tests the matcher against ${targetSupport} on '${eventName}', which is not known to match the source matcher semantics`
        : `${targetId} tests the matcher against ${targetSupport} on '${eventName}', while ${sourceId} tests ${sourceSupport}`;
    diagnostics.push(
      diag(
        'warn',
        'lossy',
        'hooks',
        `Hook matcher '${hook.matcher}' for event '${hook.event}' is not carried over: ${detail}; without the matcher the hook will run more often (on every '${eventName}' occurrence)`,
        hookItemName(hook),
        'matcher',
      ),
    );
    return undefined;
  }
  if (targetId === 'copilot' && targetSupport === 'toolName' && !matchesEverything) {
    // github-copilot.md:447, 570
    diagnostics.push(diag('warn', 'unverified', 'hooks', `Copilot does not document matchers for '${eventName}'; if it ignores '${hook.matcher}', the hook runs on every '${eventName}' occurrence`, hookItemName(hook)));
  }
  if (!matchesToolNames(targetId, hook.event)) return hook.matcher;
  const unknown: string[] = [];
  const written = fromCanonicalMatcher(targetId, hook.matcher, ctx, unknown);
  if (targetSupport === 'toolName' && unknown.length > 0 && !matchesEverything && !hasSameMcpNames(sourceId, targetId, unknown)) {
    const names = unknown.map((name) => `'${name}'`).join(', ');
    const all = written === hook.matcher && unknown[0] === hook.matcher;
    diagnostics.push(
      diag(
        'warn',
        'lossy',
        'hooks',
        `Hook matcher '${hook.matcher}' for event '${hook.event}': ${names} cannot be translated to ${targetId} tool names and stays as it is; ${all ? 'the hook may never run' : 'for that part the hook may never run'}, so check the matcher`,
        hookItemName(hook),
        'matcher',
      ),
    );
  }
  return written;
}

/** True for patterns such as `mcp__.*` between two harnesses that name MCP tools alike. */
function hasSameMcpNames(sourceId: HarnessId, targetId: HarnessId, matchers: string[]): boolean {
  const [source, target] = [sourceId, targetId].map((id) => getToolMap(id)?.mcp?.fromCanonical('SERVER', 'tool'));
  const prefix = source?.split('SERVER')[0] ?? '';
  return prefix !== '' && source === target && matchers.every((matcher) => matcher.startsWith(prefix) && !matcher.includes('|'));
}

/** Extra wording for dropped deny/ask permission rules (F-09). */
export function permissionProtectionNote(effect: PermissionEffect): string {
  if (effect === 'deny') return '; dropping a deny rule weakens protection';
  if (effect === 'ask') return '; dropping an ask rule weakens protection';
  return '';
}

/** Build a `warn`/`dropped` diagnostic for a dropped permission rule. */
export function permissionDropDiagnostic(
  effect: PermissionEffect,
  rule: string,
  message: string,
): Diagnostic {
  const base = message.trimEnd().replace(/[.;]+$/, '');
  return diag('warn', 'dropped', 'permissions', `${base}${permissionProtectionNote(effect)}`, rule);
}

export type PermissionEffect = 'allow' | 'ask' | 'deny';

export interface PermissionRulePlan<T> {
  ctx?: ToolContext;
  /** Canonical pseudo-tools the adapter supports outside its tool map (e.g. `*`, opaque keys). */
  extraTools?: readonly string[];
  /** Map a canonical rule whose tool is known to the target; return undefined to drop. */
  mapRule: (parsed: ParsedRule, rule: string, effect: PermissionEffect) => T | undefined;
  /** Identity of the mapped rule for per-effect deduplication (first wins). */
  key: (mapped: T) => string;
  /**
   * Set for same-harness conversions: duplicates stay, and rules for tools
   * outside the tool map (plugin or custom tools) are kept through it, because
   * the harness that wrote them understands them.
   */
  roundTrip?: { keepUnknown?: (parsed: ParsedRule, rule: string) => T };
}

/**
 * Map canonical permission rules for one effect (F-09).  Canonical tools the
 * target does not know are dropped with a `warn` diagnostic (mentioning the
 * protection loss for deny/ask).  Duplicate mapped rules are removed within
 * the effect, keeping the first occurrence; effects are planned separately so
 * an allow rule can never swallow a deny rule.
 */
export function planPermissionEffect<T>(
  targetId: HarnessId,
  effect: PermissionEffect,
  rules: string[],
  diagnostics: Diagnostic[],
  opts: PermissionRulePlan<T>,
): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (const rule of rules) {
    const parsed = parseRuleString(rule);
    const conv = fromCanonicalTool(targetId, parsed.tool, opts.ctx);
    const known = conv.known || (opts.extraTools?.includes(parsed.tool) ?? false);
    if (!known && opts.roundTrip?.keepUnknown) {
      out.push(opts.roundTrip.keepUnknown(parsed, rule));
      continue;
    }
    if (!known) {
      const reason = conv.notes[0] ?? `No ${targetId} mapping for canonical tool '${parsed.tool}'`;
      diagnostics.push(
        permissionDropDiagnostic(effect, rule, `${reason}; permission rule '${rule}' (${effect}) dropped`),
      );
      continue;
    }
    const mapped = opts.mapRule(parsed, rule, effect);
    if (mapped === undefined) continue;
    if (!opts.roundTrip) {
      const mappedKey = opts.key(mapped);
      if (seen.has(mappedKey)) continue;
      seen.add(mappedKey);
    }
    out.push(mapped);
  }
  return out;
}

export function allKindsFor(supports: Record<ArtifactKind, 'full' | 'partial' | 'none'>): ArtifactKind[] {
  return ARTIFACT_KINDS.filter((k) => supports[k] !== 'none');
}

/** Helper for adapters that need to describe themselves in diagnostics. */
export function targetLabel(adapter: Pick<Adapter, 'id' | 'displayName'>): string {
  return `${adapter.displayName} (${adapter.id})`;
}

export function asInstructionBody(value: string | undefined): string {
  return value ?? '';
}

// ---------------------------------------------------------------------------
// Tool-list helpers (skills allowed-tools, agent tools lists)
// ---------------------------------------------------------------------------

/**
 * Split a tool list given as a YAML array or a space/comma separated string.
 * Whitespace inside parentheses (e.g. `Bash(git add *)`) is preserved.
 */
export function splitToolSpecList(value: unknown): string[] | undefined {
  if (Array.isArray(value)) return asStringList(value);
  if (typeof value !== 'string') return undefined;
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of value) {
    if (ch === '(') {
      depth += 1;
      cur += ch;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (depth === 0 && (ch === ',' || /\s/.test(ch))) {
      if (cur.trim().length > 0) parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim().length > 0) parts.push(cur.trim());
  return parts;
}

/**
 * Convert a harness tool list to canonical tool names.  A token with a
 * permission specifier (`Bash(git status)`) becomes `bash(git status)`; the
 * IR field is documented as canonical tool names, with specifiers retained so
 * pre-approved-tool lists survive a round-trip.
 */
export function canonicalToolList(
  harnessId: HarnessId | string,
  value: unknown,
  kind: ArtifactKind,
  itemName: string,
  diagnostics: Diagnostic[],
  ctx?: ToolContext,
  field?: string,
): string[] | undefined {
  const raw = splitToolSpecList(value);
  if (!raw) return undefined;
  const out: string[] = [];
  for (const token of raw) {
    const parsed = parseRuleString(token);
    const conv = toCanonicalTool(harnessId, parsed.tool, ctx);
    if (!conv.known) {
      diagnostics.push(diag('warn', 'lossy', kind, conv.notes[0] ?? `Unknown tool '${token}' passed through`, itemName, field));
    }
    out.push(formatRuleString(conv.name, parsed.specifier));
  }
  return out;
}

/**
 * Convert canonical tool names (or `tool(spec)` strings) to harness names.
 * `patterns`: what to do with `bash(git diff *)` where a list only takes names.
 * `whole`: write the tool alone.  `none`: leave it out, for lists of approved
 * tools, where the tool alone would approve more.
 */
export function harnessToolList(
  harnessId: HarnessId | string,
  tools: string[],
  kind: ArtifactKind,
  itemName: string,
  diagnostics: Diagnostic[],
  ctx?: ToolContext,
  field?: string,
  patterns: 'keep' | 'whole' | 'none' = 'keep',
): string[] {
  const out: string[] = [];
  for (const token of tools) {
    const parsed = parseRuleString(token);
    if (parsed.specifier !== undefined && patterns === 'none') {
      diagnostics.push(diag('warn', 'lossy', kind, `allowedTools entry '${token}' left out: ${harnessId} tool lists have no patterns, so it would approve every use of '${parsed.tool}'`, itemName, field));
      continue;
    }
    if (parsed.specifier !== undefined && patterns === 'whole') {
      diagnostics.push(diag('warn', 'lossy', kind, `Tool '${token}' written without '(${parsed.specifier})': ${harnessId} tool lists have no patterns, so every use of '${parsed.tool}' is available`, itemName, field));
      delete parsed.specifier;
    }
    const conv = fromCanonicalTool(harnessId, parsed.tool, ctx);
    if (!conv.known) {
      diagnostics.push(diag('warn', 'lossy', kind, conv.notes[0] ?? `Tool '${token}' passed through`, itemName, field));
    }
    let spec = parsed.specifier;
    if (isMcpCanonical(parsed.tool) && spec !== undefined) {
      diagnostics.push(
        diag('warn', 'lossy', kind, `${harnessId} MCP tool names cannot carry a parenthesised specifier; '${token}' written without '(${spec})'`, itemName, field),
      );
      spec = undefined;
    }
    out.push(formatRuleString(conv.name, spec));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Skill/command bodies and models
// ---------------------------------------------------------------------------

/**
 * Render a canonical skill/command body for a target and report every loss.
 * Named arguments (C-1) are resolved here for all adapters: kept by targets
 * that have them, turned into the declared position for targets that count
 * arguments, into "all arguments" when the item declares just one and the
 * target only knows those, and otherwise left to the codec's readable text.
 * `{{ARGNAME:x}}` tokens the item does not declare are plain text.
 */
export function renderPlaceholders(
  targetId: HarnessId,
  sourceId: HarnessId,
  codec: Pick<PlaceholderCodec, 'supports' | 'fromCanonical'> & Partial<Pick<PlaceholderCodec, 'toCanonical'>>,
  kind: 'skills' | 'commands',
  item: Skill | Command,
  diagnostics: Diagnostic[],
): string {
  const declared = item.arguments ?? [];
  const supported = codec.supports[kind];
  const report = (code: Diagnostic['code'], message: string, field = 'body'): void => {
    diagnostics.push(diag('warn', code, kind, message, item.name, field));
  };

  const mapped = new Map<string, string>();
  const render = (text: string): string => {
    const resolved = replaceCanonicalPlaceholders(text, (token) => {
      if (token.type !== 'argname' || supported.includes('argname')) return token.raw;
      let replacement: string | undefined;
      if (supported.includes('arg')) replacement = `{{ARG:${declared.indexOf(token.name) + 1}}}`;
      else if (supported.includes('args') && declared.length === 1) replacement = '{{ARGS}}';
      if (replacement === undefined) return token.raw;
      mapped.set(token.raw, codec.fromCanonical(replacement).text);
      return replacement;
    });
    const out = codec.fromCanonical(resolved);
    for (const d of out.diagnostics) report(d.code, d.message);
    return out.text;
  };

  let body = '';
  let cursor = 0;
  for (const { start, end, token } of findCanonicalPlaceholders(item.body)) {
    if (token.type !== 'argname' || declared.includes(token.name)) continue;
    body += render(item.body.slice(cursor, start)) + token.raw;
    cursor = end;
    report('lossy', `${token.raw} names an argument that '${item.name}' does not declare; left as literal text`);
  }
  body += render(item.body.slice(cursor));

  if (mapped.size > 0) {
    const list = [...mapped].map(([raw, native]) => `${raw} as ${native}`).join(', ');
    report('approximated', `${targetId} has no named arguments; written by position: ${list}. Missing or extra arguments may be handled differently`);
  }
  if (targetId !== sourceId && supported.includes('shell') && codec.toCanonical) {
    // Gemini CLI also runs commands inside a code block.
    const live = codec.toCanonical(body, { arguments: declared });
    for (const raw of new Set(findCanonicalPlaceholders(item.body).filter(({ token }) => token.type === 'shell').map(({ token }) => token.raw))) {
      if (live.includes(raw) || codec.fromCanonical(raw).diagnostics.length > 0) continue;
      report('lossy', `${raw} is inside a code block, where ${targetId} may show the command instead of running it`);
    }
  }
  if (targetId !== sourceId && declared.length > 0) reportUnresolvedArguments(targetId, item, declared, supported.includes('argname'), report);
  return body;
}

/** Report what is left of an item's named arguments after its tokens are rendered. */
function reportUnresolvedArguments(
  targetId: HarnessId,
  item: Skill | Command,
  declared: readonly string[],
  targetHasNames: boolean,
  report: (code: Diagnostic['code'], message: string, field?: string) => void,
): void {
  // `$name` in code blocks and shell commands is never rewritten.
  const literal = replaceCanonicalPlaceholders(item.body, (t) => (t.type === 'shell' ? t.command : ' '));
  const pattern = namedArgumentPattern(declared, 'gu');
  const names = pattern ? [...literal.matchAll(pattern)].filter((m) => literal[m.index - 1] !== '\\').map((m) => m[0]) : [];
  if (names.length > 0) {
    report(
      'lossy',
      `Named arguments ${[...new Set(names)].join(', ')} also appear in a code block, a shell command or inside a word; left unchanged there, and ${targetId} may not fill them in`,
    );
  }
  // The declaration itself is normally reported with the source's extra frontmatter.
  const inExtra = Object.values(item.extra ?? {}).some((e) => isPlainObject(e.frontmatter) && 'arguments' in e.frontmatter);
  if (!targetHasNames && !inExtra) {
    report('lossy', `Named arguments (${declared.join(', ')}) cannot be declared in ${targetId}; not carried over`, 'arguments');
  }
}

/**
 * The model to write for an item (C-3).  Every adapter that writes a model
 * goes through here: a model in the user's map is replaced and reported as
 * info, any other passes through with the adapter's own `unmappedMessage`.
 */
export function resolveModel(
  targetId: HarnessId,
  kind: ArtifactKind,
  itemName: string,
  model: string,
  modelMap: Record<string, string> | undefined,
  diagnostics: Diagnostic[],
  unmappedMessage?: string,
): string {
  const mapped = mappedModel(modelMap, targetId, model);
  if (mapped !== undefined) {
    diagnostics.push(diag('info', 'model', kind, `Model '${model}' for '${itemName}' mapped to '${mapped}' by the model map`, itemName));
  } else if (unmappedMessage !== undefined) {
    diagnostics.push(diag('warn', 'model', kind, unmappedMessage, itemName));
  }
  return mapped ?? model;
}

/** Deduplicate instructions by dir while preserving order. */
export function groupByDir(instructions: Instruction[]): Map<string, Instruction[]> {
  const map = new Map<string, Instruction[]>();
  for (const ins of instructions) {
    const list = map.get(ins.dir) ?? [];
    list.push(ins);
    map.set(ins.dir, list);
  }
  return map;
}

/** Join path segments with POSIX separators, skipping empty ones. */
export function joinPath(...parts: (string | undefined)[]): string {
  return parts
    .filter((p): p is string => typeof p === 'string' && p.length > 0)
    .map((p) => p.replace(/^\/+|\/+$/g, ''))
    .filter((p) => p.length > 0)
    .join('/');
}
