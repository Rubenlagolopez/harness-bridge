/**
 * Format-preserving merges of planned config into existing config files
 * (roadmap S-1).  Everything here is pure text -> text; `fs.ts` does the I/O.
 *
 * The merged VALUE is always the one `deepMerge` computes.  The edited text is
 * parsed again and compared with it; when they differ the file is re-serialized
 * instead and the outcome carries a note, so formatting loss is never silent.
 *
 *  - JSON/JSONC: minimal text edits computed from the jsonc-parser tree.
 *    (`modify` is not used: it reformats whole lines and moves a trailing
 *    comment of the last property onto the inserted one.)
 *  - YAML: the `yaml` Document API; untouched top-level entries keep their
 *    original source text.
 *  - TOML: smol-toml has no comment support, so changed files are re-serialized.
 */

import { isDeepStrictEqual } from 'node:util';
import {
  applyEdits,
  createScanner,
  parse as parseJsoncText,
  parseTree,
  printParseErrorCode,
  SyntaxKind,
  type Edit,
  type Node as JsonNode,
  type ParseError,
} from 'jsonc-parser';
import { parse as parseTomlText, stringify as stringifyTomlText } from 'smol-toml';
import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  Lexer,
  parse as parseYamlText,
  parseDocument,
  stringify as stringifyYamlText,
  visit,
  YAMLSeq,
  type Document,
  type Node,
  type Pair,
  type ToStringOptions,
  type YAMLMap,
} from 'yaml';
import { rulesOverlap } from '../adapters/permission-rules.js';
import { withoutSourceText } from './mask.js';

export type MergeFormat = 'json' | 'toml' | 'yaml';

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

// ---------------------------------------------------------------------------
// Deep merge
// ---------------------------------------------------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return (
    v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Uint8Array) && !(v instanceof Date)
  );
}

/** Deep copy that keeps `Date` instances (smol-toml's `TomlDate` loses its subtype in `structuredClone`). */
function cloneValue(value: unknown): unknown {
  if (value instanceof Date) return value;
  if (Array.isArray(value)) return value.map(cloneValue);
  if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cloneValue(v)]));
  return structuredClone(value);
}

/**
 * Deep-merge `incoming` over `existing`: plain objects merge recursively,
 * arrays and primitives replace.  Inputs are not mutated.
 */
export function deepMerge(existing: unknown, incoming: unknown): unknown {
  if (isPlainObject(existing) && isPlainObject(incoming)) {
    const out: Record<string, unknown> = { ...existing };
    for (const [k, v] of Object.entries(incoming)) {
      out[k] = k in out ? deepMerge(out[k], v) : cloneValue(v);
    }
    return out;
  }
  return cloneValue(incoming);
}

// ---------------------------------------------------------------------------
// What a merge takes away from the user
// ---------------------------------------------------------------------------

const EFFECT_RANK: Record<string, number> = { allow: 0, ask: 1, deny: 2 };

/**
 * Lists are replaced, so entries the user added are gone, and a permission can
 * get weaker.  Say where; the entries may hold secrets and are not quoted.
 */
function replacedNotes(existing: unknown, merged: unknown, path: string[] = []): string[] {
  const where = path.join('.');
  if (Array.isArray(existing)) {
    // The command line of a server or hook that is written again is one value.
    if (path.at(-1) === 'command' || path.at(-1) === 'args') return [];
    const kept = Array.isArray(merged) ? merged : [merged];
    const gone = existing.filter((entry) => !kept.some((other) => isDeepStrictEqual(other, entry))).length;
    return gone === 0 ? [] : [`the list ${where} was replaced; entries lost because the converted config does not have them: ${gone} of ${existing.length}`];
  }
  if (isPlainObject(existing) && isPlainObject(merged)) {
    return Object.entries(existing).flatMap(([key, value]) => (Object.hasOwn(merged, key) ? replacedNotes(value, merged[key], [...path, key]) : []));
  }
  if (path[0] !== 'permission' || isDeepStrictEqual(existing, merged)) return [];
  const strictest = (value: unknown): number =>
    isPlainObject(value) ? Math.max(-1, ...Object.values(value).map(strictest)) : (EFFECT_RANK[String(value)] ?? -1);
  if (isPlainObject(existing)) return [`the rules in ${where} were replaced by '${String(merged)}'`];
  const isWeaker = strictest(existing) > (isPlainObject(merged) ? strictest(merged['*']) : strictest(merged));
  return isWeaker ? [`${where} was '${String(existing)}' and is now ${isPlainObject(merged) ? 'a list of patterns' : `'${String(merged)}'`}`] : [];
}

// ---------------------------------------------------------------------------
// Parsing and shared text helpers
// ---------------------------------------------------------------------------

export interface ParsedConfig {
  value?: Record<string, unknown>;
  error?: string;
}

/** Parser messages quote the file; config files hold secrets, so keep only the reason and position. */
const errorMessage = (err: unknown): string => withoutSourceText(err instanceof Error ? err.message : String(err));

export function parseConfig(format: MergeFormat, text: string): ParsedConfig {
  if (format === 'json') {
    const parsed = parseJsonc(text);
    if (parsed.errors.length > 0) return { error: parsed.errors.join('; ') };
    if (!isPlainObject(parsed.value)) return { error: 'top-level JSON value is not an object' };
    return { value: parsed.value };
  }
  try {
    const value: unknown = format === 'toml' ? parseTomlText(text) : parseYamlText(text);
    if (!isPlainObject(value)) {
      return { error: format === 'toml' ? 'top-level TOML value is not a table' : 'top-level YAML value is not a mapping' };
    }
    return { value };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

/** Why planned merge content is syntactically invalid, or undefined when it is fine. */
export function plannedConfigError(format: MergeFormat, text: string): string | undefined {
  const { error } = parseConfig(format, text);
  return error === undefined ? undefined : `planned ${format.toUpperCase()} is invalid: ${error}`;
}

function serialize(format: MergeFormat, value: Record<string, unknown>): string {
  const text =
    format === 'json'
      ? JSON.stringify(value, null, 2)
      : format === 'toml'
        ? stringifyTomlText(value)
        : stringifyYamlText(value, { lineWidth: 0 });
  return text.endsWith('\n') ? text : text + '\n';
}

/** Line ending used by most lines of `text`. */
export function dominantEol(text: string): '\n' | '\r\n' {
  const crlf = text.split('\r\n').length - 1;
  const all = text.split('\n').length - 1;
  return crlf * 2 > all ? '\r\n' : '\n';
}

export function withEol(text: string, eol: '\n' | '\r\n'): string {
  return eol === '\n' ? text : text.replace(/\r?\n/g, eol);
}

/** True when the file holds nothing but whitespace and comments. */
function hasNoContent(format: MergeFormat, text: string): boolean {
  if (format === 'json') return createScanner(text, true).scan() === SyntaxKind.EOF;
  return text.split('\n').every((line) => /^\s*(#.*)?$/.test(line));
}

function countComments(format: 'json' | 'yaml', text: string): number {
  let count = 0;
  if (format === 'json') {
    const scanner = createScanner(text, false);
    for (let kind = scanner.scan(); kind !== SyntaxKind.EOF; kind = scanner.scan()) {
      if (kind === SyntaxKind.LineCommentTrivia || kind === SyntaxKind.BlockCommentTrivia) count += 1;
    }
    return count;
  }
  let previous = '';
  for (const token of new Lexer().lex(text)) {
    // `\x1f` introduces a scalar, whose text may legitimately start with '#'.
    if (token.startsWith('#') && previous !== '\x1f') count += 1;
    previous = token;
  }
  return count;
}

// ---------------------------------------------------------------------------
// JSON / JSONC
// ---------------------------------------------------------------------------

function leadingWhitespaceOfLine(text: string, offset: number): string {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart, offset))![0];
}

function startsLine(text: string, offset: number): boolean {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  return text.slice(lineStart, offset).trim() === '';
}

interface JsonStyle {
  eol: '\n' | '\r\n';
  /** One indentation level. */
  unit: string;
  /** The whole document is on one line: keep it that way. */
  singleLine: boolean;
  /** Single-line values are written with spaces (`{ "a": 1 }`) or packed (`{"a":1}`). */
  spaced: boolean;
}

function detectJsonStyle(text: string, root: JsonNode): JsonStyle {
  const rootText = text.slice(root.offset, root.offset + root.length);
  const first = root.children?.[0];
  let unit = '  ';
  if (first && startsLine(text, first.offset)) {
    const indent = leadingWhitespaceOfLine(text, first.offset).slice(leadingWhitespaceOfLine(text, root.offset).length);
    if (indent.length > 0) unit = indent;
  }
  return {
    eol: dominantEol(text),
    unit,
    singleLine: first !== undefined && !rootText.includes('\n'),
    spaced: /":\s/.test(rootText) || !/":/.test(rootText),
  };
}

function inlineJson(value: unknown, spaced: boolean): string {
  if (!spaced) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => inlineJson(v, true)).join(', ')}]`;
  if (isPlainObject(value)) {
    const props = Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${inlineJson(v, true)}`);
    return props.length === 0 ? '{}' : `{ ${props.join(', ')} }`;
  }
  return JSON.stringify(value);
}

function prettyJson(value: unknown, indent: string, style: JsonStyle): string {
  return JSON.stringify(value, null, style.unit).split('\n').join(style.eol + indent);
}

/** The property node for `key`; duplicated keys resolve to the last one, as in parsing. */
function findProperty(object: JsonNode, key: string): JsonNode | undefined {
  return object.children?.findLast((p) => p.children?.[0]?.value === key);
}

function insertProperties(
  text: string,
  object: JsonNode,
  props: [string, unknown][],
  style: JsonStyle,
  edits: Edit[],
): void {
  const children = object.children ?? [];
  const last = children.at(-1);
  const innerStart = last ? last.offset + last.length : object.offset + 1;
  const close = object.offset + object.length - 1;

  // What sits between the last property (or `{`) and `}`: comments, maybe a comma.
  const scanner = createScanner(text.slice(innerStart, close), false);
  let contentEnd = innerStart;
  let trailingComma = false;
  for (let kind = scanner.scan(); kind !== SyntaxKind.EOF; kind = scanner.scan()) {
    if (kind === SyntaxKind.Trivia || kind === SyntaxKind.LineBreakTrivia) continue;
    if (kind === SyntaxKind.CommaToken) trailingComma = true;
    contentEnd = innerStart + scanner.getTokenOffset() + scanner.getTokenLength();
  }

  let gapStart = object.offset + 1;
  let multiLine = false;
  for (const child of children) {
    multiLine ||= text.slice(gapStart, child.offset).includes('\n');
    gapStart = child.offset + child.length;
  }
  multiLine ||= text.slice(gapStart, close).includes('\n');
  if (children.length === 0) multiLine ||= !style.singleLine;

  let inserted: string;
  let closing = text.slice(contentEnd, close);
  if (multiLine) {
    const closeIndent = startsLine(text, close)
      ? leadingWhitespaceOfLine(text, close)
      : leadingWhitespaceOfLine(text, object.offset);
    const indent =
      last && startsLine(text, last.offset) ? leadingWhitespaceOfLine(text, last.offset) : closeIndent + style.unit;
    const lineStart = style.eol + indent;
    inserted =
      lineStart + props.map(([k, v]) => `${JSON.stringify(k)}: ${prettyJson(v, indent, style)}`).join(',' + lineStart);
    if (trailingComma) inserted += ',';
    if (!closing.includes('\n')) closing = style.eol + closeIndent;
  } else {
    const space = style.spaced ? ' ' : '';
    inserted = props.map(([k, v]) => `${JSON.stringify(k)}:${space}${inlineJson(v, style.spaced)}`).join(',' + space);
    if (last) inserted = space + inserted;
    if (trailingComma) inserted += ',';
  }

  if (last && !trailingComma) {
    if (contentEnd === innerStart) inserted = ',' + inserted;
    else edits.push({ offset: innerStart, length: 0, content: ',' });
  }
  edits.push({ offset: contentEnd, length: close - contentEnd, content: inserted + closing });
}

/** `*` and `?` of an OpenCode pattern; both cross every character. */
function covers(pattern: string, text: string): boolean {
  const source = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^]*').replace(/\?/g, '[^]');
  return new RegExp(`^${source}$`).test(text) || (pattern.endsWith(' *') && pattern.slice(0, -2) === text);
}

type Rules = Record<string, unknown>;
const isEffect = (value: unknown): value is string => typeof value === 'string' && Object.hasOwn(EFFECT_RANK, value);
const overlap = (a: string, b: string): boolean => rulesOverlap(`bash(${a})`, `bash(${b})`);

/**
 * OpenCode permissions are ordered, the last match wins (opencode.md:979).
 * Merge `theirs` into `own` so that the order of the user stays, a rule that is
 * added keeps its place among the added ones, and it comes before the user's
 * own exceptions to it: a broad rule after them would switch them off.
 */
function mergeRules(own: Rules, theirs: Rules, where: string, notes: string[]): Rules {
  const merged: Rules = { ...own, ...theirs };
  const planned = Object.keys(theirs);
  const rank = (value: unknown): number => (isEffect(value) ? EFFECT_RANK[value]! : -1);
  const isStricter = (a: string, b: string): boolean => isEffect(merged[a]) && isEffect(merged[b]) && rank(merged[a]) > rank(merged[b]) && overlap(a, b);
  let names = Object.keys(own);
  /** Where `key` has to go: before the user's exceptions to it, and before stricter rules, unless they are the default that it is an exception to. */
  const placeOf = (key: string): number => {
    const index = names.findIndex((other) => other !== key && (covers(key, other) || (isStricter(other, key) && !covers(other, key))));
    return index < 0 ? names.length : index;
  };
  for (;;) {
    const added = planned.filter((key) => !names.includes(key));
    const places = added.map(placeOf);
    for (let i = added.length - 2; i >= 0; i -= 1) {
      for (let j = i + 1; j < added.length; j += 1) {
        if (merged[added[i]!] !== merged[added[j]!] && overlap(added[i]!, added[j]!)) places[i] = Math.min(places[i]!, places[j]!);
      }
    }
    // A rule of the user that got weaker must not win, in its old place, over a stricter one: it moves like an added one.
    const loosened = names.find((key, i) => {
      if (rank(own[key]) <= rank(merged[key]) || !isEffect(merged[key])) return false;
      const place = placeOf(key);
      const isAfterPlanned = added.some((other, k) => places[k]! <= i && isStricter(other, key) && planned.indexOf(other) > planned.indexOf(key));
      if (place >= i && !isAfterPlanned) return false;
      if (!names.slice(place, i).some((other) => isStricter(key, other))) return true;
      notes.push(`${where}.${key} keeps your '${String(own[key])}': there is no place among your rules where '${String(merged[key])}' would not weaken another one`);
      merged[key] = own[key];
      return false;
    });
    if (loosened === undefined) {
      const order = [...names, undefined].flatMap((name, i) => [...added.filter((_, k) => places[k] === i), ...(name === undefined ? [] : [name])]);
      return Object.fromEntries(order.map((key) => [key, merged[key]]));
    }
    names = names.filter((key) => key !== loosened);
  }
}

/** `rules` without those that never apply, because a later one covers them; `isGone` limits that to some of the later ones. */
function withoutDead(rules: Rules, isGone: (coveredBy: string) => boolean = () => true): Rules {
  const keys = Object.keys(rules);
  return Object.fromEntries(Object.entries(rules).filter(([key], i) => !keys.slice(i + 1).some((later) => isEffect(rules[later]) && covers(later, key) && isGone(later))));
}

/** The merged `permission` object of OpenCode, after `alignPermissions`. */
function mergePermission(own: Rules, theirs: Rules, notes: string[]): Rules {
  // Rules of the user before, say, a `"*"` have never applied.  When that one changes they must not start to.
  const clean = (ownRules: Rules, theirRules: Rules, where: string): Rules => {
    const alive = withoutDead(ownRules, (later) => Object.hasOwn(theirRules, later) && theirRules[later] !== ownRules[later]);
    const gone = Object.keys(ownRules).filter((key) => !Object.hasOwn(alive, key));
    if (gone.length > 0) notes.push(`${gone.length} rule(s) in ${where} that never applied, because a later rule covers them, were removed`);
    return alive;
  };
  const planned = withoutDead(theirs);
  const cleaned = clean(own, planned, 'permission');
  const merged = mergeRules(cleaned, planned, 'permission', notes);
  for (const [tool, rules] of Object.entries(planned)) {
    const [before, after] = [cleaned[tool], isPlainObject(rules) ? withoutDead(rules) : rules];
    merged[tool] = isPlainObject(before) && isPlainObject(after) ? mergeRules(clean(before, after, `permission.${tool}`), after, `permission.${tool}`, notes) : after;
  }
  return merged;
}

/** Say which added rules are an exception to a stricter one of the user. */
function exceptionNotes(own: Rules, merged: Rules): string[] {
  const flat = (rules: Rules): { tool: string; pattern: string; effect: string }[] =>
    Object.entries(rules).flatMap(([tool, value]) => Object.entries(isPlainObject(value) ? value : { '*': value }).flatMap(([pattern, effect]) => (isEffect(effect) ? [{ tool, pattern, effect }] : [])));
  const ownRules = flat(own);
  const all = flat(merged);
  return all.flatMap((rule, i) => {
    if (ownRules.some(({ tool, pattern }) => tool === rule.tool && pattern === rule.pattern)) return [];
    const limit = ownRules.find((other) => {
      const at = all.findIndex(({ tool, pattern }) => tool === other.tool && pattern === other.pattern);
      const sameTool = covers(other.tool, rule.tool) || covers(rule.tool, other.tool);
      return at >= 0 && at < i && EFFECT_RANK[other.effect]! > EFFECT_RANK[rule.effect]! && sameTool && overlap(other.pattern, rule.pattern);
    });
    const name = ({ tool, pattern }: { tool: string; pattern: string }): string => (pattern === '*' ? tool : `${tool} '${pattern}'`);
    return limit === undefined ? [] : [`the new permission ${name(rule)} is '${rule.effect}', an exception to your '${limit.effect}' for ${name(limit)}`];
  });
}

/** Only in the permissions of OpenCode does the order of keys mean something. */
const isReordered = (path: string[], from: Rules, to: Rules): boolean =>
  path[0] === 'permission' && !isDeepStrictEqual(Object.keys(to).filter((key) => Object.hasOwn(from, key)), Object.keys(from));

function collectJsonEdits(
  text: string,
  object: JsonNode,
  existing: Record<string, unknown>,
  merged: Record<string, unknown>,
  style: JsonStyle,
  edits: Edit[],
  path: string[] = [],
): void {
  let added: [string, unknown][] = [];
  for (const [key, value] of Object.entries(merged)) {
    const current = Object.hasOwn(existing, key) ? existing[key] : undefined;
    const property = findProperty(object, key);
    const node = property?.children?.[1];
    if (property && added.length > 0 && path[0] === 'permission') {
      // The order of these rules counts.
      const { offset } = property;
      const isOwnLine = startsLine(text, offset);
      const indent = isOwnLine ? leadingWhitespaceOfLine(text, offset) : '';
      const space = style.spaced || isOwnLine ? ' ' : '';
      const lines = added.map(([name, rule]) => `${JSON.stringify(name)}:${space}${isOwnLine ? prettyJson(rule, indent, style) : inlineJson(rule, style.spaced)},${isOwnLine ? style.eol + indent : space}`);
      edits.push({ offset, length: 0, content: lines.join('') });
      added = [];
    }
    if (!node) {
      added.push([key, value]);
    } else if (isDeepStrictEqual(current, value)) {
      continue;
    } else if (node.type === 'object' && isPlainObject(current) && isPlainObject(value) && Object.keys(current).every((name) => Object.hasOwn(value, name)) && !isReordered([...path, key], current, value)) {
      collectJsonEdits(text, node, current, value, style, edits, [...path, key]);
    } else {
      const wasInline = !text.slice(node.offset, node.offset + node.length).includes('\n');
      const isFlat = !Array.isArray(value) || value.every((v) => v === null || typeof v !== 'object');
      const inline = style.singleLine || (wasInline && isFlat && !isPlainObject(value));
      const content = inline
        ? inlineJson(value, style.spaced)
        : prettyJson(value, leadingWhitespaceOfLine(text, node.offset), style);
      edits.push({ offset: node.offset, length: node.length, content });
    }
  }
  if (added.length > 0) insertProperties(text, object, added, style, edits);
}

function editJson(text: string, existing: Record<string, unknown>, merged: Record<string, unknown>): string | undefined {
  const root = parseTree(text, [], { allowTrailingComma: true });
  if (!root || root.type !== 'object') return undefined;
  const edits: Edit[] = [];
  collectJsonEdits(text, root, existing, merged, detectJsonStyle(text, root), edits);
  return applyEdits(text, edits);
}

// ---------------------------------------------------------------------------
// YAML
// ---------------------------------------------------------------------------

const slugOf = (item: unknown): string | undefined =>
  isPlainObject(item) && typeof item.slug === 'string' ? item.slug : undefined;

/** Merge YAML arrays of `{ slug: ... }` objects by slug (incoming wins, unrelated existing entries survive). */
function mergeSluggedArray(existing: unknown[], incoming: unknown[]): unknown[] {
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

function mergeYamlValues(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const merged = deepMerge(existing, incoming) as Record<string, unknown>;
  // Aider's `.aider.conf.yml` `read:` list is additive: keep existing read
  // entries and append the newly planned ones instead of clobbering them.
  if (Object.hasOwn(incoming, 'read')) {
    const toList = (value: unknown): unknown[] =>
      value === undefined || value === null ? [] : Array.isArray(value) ? [...value] : [value];
    const existingRead = toList(existing.read);
    const combined: unknown[] = [...existingRead];
    for (const entry of toList(incoming.read)) {
      if (!combined.some((known) => JSON.stringify(known) === JSON.stringify(entry))) combined.push(entry);
    }
    // Nothing new: keep the user's spelling (`read: A.md` is as valid as a list).
    const unchanged = Object.hasOwn(existing, 'read') && combined.length === existingRead.length;
    merged.read = unchanged ? existing.read : combined;
  }
  // Roo Code's `.roomodes` `customModes` entries are keyed by `slug`:
  // preserve pre-existing unrelated modes and update matching slugs in place.
  if (Array.isArray(existing.customModes) && Array.isArray(incoming.customModes) && incoming.customModes.length > 0) {
    merged.customModes = mergeSluggedArray(existing.customModes, incoming.customModes);
  }
  return merged;
}

const yamlKey = (pair: Pair): string | undefined => (isScalar(pair.key) ? String(pair.key.value) : undefined);

/** Bring a mapping node from value `from` to value `to`, touching only the keys that differ. */
function syncYamlMap(
  doc: Document,
  map: YAMLMap,
  from: Record<string, unknown>,
  to: Record<string, unknown>,
): void {
  map.items = map.items.filter((pair) => {
    const key = yamlKey(pair as Pair);
    return key === undefined || Object.hasOwn(to, key);
  });
  for (const [key, value] of Object.entries(to)) {
    const pair = map.items.find((p) => yamlKey(p as Pair) === key);
    if (!pair) map.items.push(doc.createPair(key, value));
    else if (!isDeepStrictEqual(from[key], value)) pair.value = syncYamlNode(doc, pair.value, from[key], value);
  }
}

/** Return a node for value `to`, reusing `node` (currently value `from`) and its comments where possible. */
function syncYamlNode(doc: Document, node: unknown, from: unknown, to: unknown): unknown {
  if (isMap(node) && isPlainObject(from) && isPlainObject(to)) {
    syncYamlMap(doc, node, from, to);
    return node;
  }
  if (Array.isArray(to) && (isSeq(node) || (isScalar(node) && from !== null))) {
    // Reuse the nodes of entries that survive so their comments and anchors
    // stay attached; a lone scalar (`read: A.md`) counts as a one-entry list.
    const pool = isSeq(node) ? [...node.items] : [node];
    const values = isSeq(node) && Array.isArray(from) ? from : [from];
    const used = new Set<number>();
    const take = (matches: (value: unknown) => boolean): number => {
      const index = values.findIndex((v, i) => !used.has(i) && matches(v));
      if (index >= 0) used.add(index);
      return index;
    };
    const seq = isSeq(node) ? node : new YAMLSeq(doc.schema);
    seq.items = to.map((entry) => {
      const same = take((v) => isDeepStrictEqual(v, entry));
      if (same >= 0) return pool[same];
      const slug = slugOf(entry);
      const bySlug = slug === undefined ? -1 : take((v) => slugOf(v) === slug);
      return bySlug >= 0 ? syncYamlNode(doc, pool[bySlug], values[bySlug], entry) : doc.createNode(entry);
    });
    return seq;
  }
  if (isScalar(node) && (to === null || typeof to !== 'object')) {
    node.value = to;
    return node;
  }
  return replaceYamlNode(doc, node, to);
}

/** A new node for `value` that keeps the comments attached to a replaced scalar or alias. */
function replaceYamlNode(doc: Document, node: unknown, value: unknown): Node {
  const created = doc.createNode(value) as Node;
  if (isScalar(node) || isAlias(node)) {
    const comments = [node.commentBefore, node.comment].filter((c): c is string => typeof c === 'string');
    if (comments.length > 0) created.commentBefore = comments.join('\n');
  }
  return created;
}

function detectYamlStyle(text: string): ToStringOptions {
  const indent = /^( +)[^\s#]/m.exec(text)?.[1]?.length ?? 2;
  return {
    lineWidth: 0,
    indent: Math.min(Math.max(indent, 1), 8),
    indentSeq: !/^( *)[^\s#-][^\n]*:[ \t]*(?:#[^\n]*)?\n\1- /m.test(text),
    flowCollectionPadding: !/[[{][^\s\]}]/.test(text),
  };
}

function hasDanglingAlias(doc: Document): boolean {
  let dangling = false;
  visit(doc, {
    Alias: (_key, alias) => {
      dangling ||= alias.resolve(doc) === undefined;
    },
  });
  return dangling;
}

interface YamlSlices {
  head: string;
  /** Source of each top-level entry, up to the start of the next one. */
  entries: string[];
}

/** Split block-style YAML into the source text of its top-level entries. */
function sliceYaml(text: string, doc: Document): YamlSlices | undefined {
  if (!isMap(doc.contents) || doc.contents.flow || doc.contents.items.length === 0) return undefined;
  const starts: number[] = [];
  for (const pair of doc.contents.items) {
    const offset = isScalar(pair.key) ? pair.key.range?.[0] : undefined;
    if (offset === undefined) return undefined;
    starts.push(text.lastIndexOf('\n', offset - 1) + 1);
  }
  return { head: text.slice(0, starts[0]), entries: starts.map((start, i) => text.slice(start, starts[i + 1])) };
}

/** Split an entry into its own lines and the blank/comment lines that follow it. */
function splitTrailingTrivia(entry: string): [body: string, trivia: string] {
  const lines = entry.split(/(?<=\n)/);
  let end = lines.length;
  while (end > 1 && /^(#.*)?\s*$/.test(lines[end - 1]!)) end -= 1;
  return [lines.slice(0, end).join(''), lines.slice(end).join('')];
}

function editYaml(
  text: string,
  existing: Record<string, unknown>,
  merged: Record<string, unknown>,
  expandAliases = false,
): string | undefined {
  const doc = parseDocument(text);
  if (doc.errors.length > 0 || !isMap(doc.contents)) return undefined;
  if (expandAliases) visit(doc, { Alias: (_key, alias) => replaceYamlNode(doc, alias, alias.toJS(doc)) });
  const style = detectYamlStyle(text);
  const isMerged = (candidate: string): boolean => isDeepStrictEqual(parseConfig('yaml', candidate).value, merged);

  // Step 1: change existing top-level entries only, so entries still line up
  // one-to-one with the original source.
  const original = expandAliases ? undefined : sliceYaml(text, doc);
  const known = Object.fromEntries(Object.entries(merged).filter(([key]) => Object.hasOwn(existing, key)));
  const added = Object.fromEntries(Object.entries(merged).filter(([key]) => !Object.hasOwn(existing, key)));
  const root = doc.contents as YAMLMap;
  const changed = root.items.map((pair) => {
    const key = yamlKey(pair as Pair);
    return key !== undefined && !isDeepStrictEqual(existing[key], known[key]);
  });
  syncYamlMap(doc, root, existing, known);
  // An alias whose anchor was just replaced cannot be printed any more.
  if (hasDanglingAlias(doc)) return undefined;
  const updatedText = doc.toString(style);
  const updated = original && sliceYaml(updatedText, parseDocument(updatedText));

  // Step 2: the whole document as the library prints it.
  syncYamlMap(doc, root, known, merged);
  const printed = doc.toString(style);

  // Step 3: original source for untouched entries, new source for the rest.
  if (original && updated && updated.entries.length === original.entries.length) {
    let spliced = original.head;
    original.entries.forEach((entry, i) => {
      spliced += changed[i] ? splitTrailingTrivia(updated.entries[i]!)[0] + splitTrailingTrivia(entry)[1] : entry;
    });
    if (Object.keys(added).length > 0) {
      if (!spliced.endsWith('\n')) spliced += '\n';
      spliced += stringifyYamlText(added, style);
    }
    if (isMerged(spliced) && countComments('yaml', spliced) >= countComments('yaml', printed)) return spliced;
  }
  return isMerged(printed) ? printed : undefined;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export type MergeOutcome =
  /** `text` is the complete new file content; identical to the input when nothing changed. */
  | { status: 'merged'; text: string; notes: string[] }
  | { status: 'invalid-planned'; message: string }
  | { status: 'invalid-existing'; message: string };

const REWRITTEN_NOTE = 'could not be edited in place, so it was re-serialized; its comments and formatting were not kept';

const SERVER_MAPS = ['mcpServers', 'mcp_servers', 'context_servers', 'mcp', 'servers'];

/** Where an MCP server entry leads to; undefined for other values. */
function endpointOf(entry: unknown): unknown[] | undefined {
  if (!isPlainObject(entry)) return undefined;
  const url = entry.url ?? entry.httpUrl ?? entry.serverUrl;
  if (typeof url === 'string') return [url];
  if (Array.isArray(entry.command)) return entry.command as unknown[];
  return typeof entry.command === 'string' ? [entry.command, ...(Array.isArray(entry.args) ? (entry.args as unknown[]) : [])] : undefined;
}

/**
 * Take the servers out of `existing` that are another one in `incoming`: mixed
 * with it, the user's headers and variables would go to the new server.
 */
function withoutOtherServers(existing: Record<string, unknown>, incoming: Record<string, unknown>, notes: string[], path: string[] = []): Record<string, unknown> {
  const result = { ...existing };
  for (const key of SERVER_MAPS) {
    const [own, theirs] = [existing[key], incoming[key]];
    if (!isPlainObject(own) || !isPlainObject(theirs)) continue;
    const servers = key === 'mcp' ? withoutOtherServers(own, theirs, notes, [...path, key]) : { ...own };
    for (const [name, entry] of Object.entries(theirs)) {
      const [before, after] = [endpointOf(own[name]), endpointOf(entry)];
      if (!before || !after || isDeepStrictEqual(before, after)) continue;
      delete servers[name];
      notes.push(`${[...path, key, name].join('.')} had another command or URL and was replaced as a whole`);
    }
    result[key] = servers;
  }
  return result;
}

/** The OpenCode shorthand `"bash": "deny"` is `{ "*": "deny" }`. */
const asRules = (value: unknown): unknown => (typeof value === 'string' && Object.hasOwn(EFFECT_RANK, value) ? { '*': value } : value);

/** Write shorthands in `value` out where `other` has patterns, so that neither replaces the other. */
function alignPermissions(value: Record<string, unknown>, other: Record<string, unknown>): Record<string, unknown> {
  if (!isPlainObject(value.permission) && !isPlainObject(other.permission)) return value;
  const [own, theirs] = [asRules(value.permission), asRules(other.permission)];
  if (!isPlainObject(own) || !isPlainObject(theirs)) return value;
  return { ...value, permission: Object.fromEntries(Object.entries(own).map(([tool, rules]) => [tool, isPlainObject(theirs[tool]) ? asRules(rules) : rules])) };
}

/** Merge planned config text into the text of an existing config file. */
export function mergeConfigText(format: MergeFormat, existingText: string, plannedText: string): MergeOutcome {
  const plannedError = plannedConfigError(format, plannedText);
  if (plannedError !== undefined) return { status: 'invalid-planned', message: plannedError };
  const incoming = parseConfig(format, plannedText).value ?? {};

  const bom = existingText.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = existingText.slice(bom.length);
  const eol = dominantEol(body);
  const done = (text: string, notes: string[] = []): MergeOutcome => ({ status: 'merged', text: bom + text, notes });

  // An empty (or comment-only) file merges like an empty object.
  if (format !== 'toml' && hasNoContent(format, body)) {
    if (Object.keys(incoming).length === 0) return done(body);
    const kept = body.trim() === '' ? '' : body.endsWith('\n') ? body : body + eol;
    return done(kept + withEol(serialize(format, incoming), eol));
  }

  const parsed = parseConfig(format, body);
  if (parsed.value === undefined) {
    const label = format === 'json' ? 'JSON/JSONC' : format.toUpperCase();
    return {
      status: 'invalid-existing',
      message: `existing ${label} cannot be merged (${parsed.error ?? 'unreadable'}); use --force to overwrite`,
    };
  }
  const existing = parsed.value;
  const serverNotes: string[] = [];
  const base = format === 'yaml' ? existing : withoutOtherServers(existing, incoming, serverNotes);

  if (format === 'toml') {
    const value = deepMerge(base, incoming) as Record<string, unknown>;
    const before = serialize('toml', existing);
    const after = serialize('toml', value);
    if (after === before) return done(body);
    const lossless = body.trim() === '' || withEol(before, eol).trim() === body.trim();
    return done(
      withEol(after, eol),
      lossless ? [...serverNotes, ...replacedNotes(base, value)] : [...serverNotes, ...replacedNotes(base, value), 'TOML was re-serialized to merge the changes; its comments and original formatting were not kept'],
    );
  }

  const [alignedOwn, alignedTheirs] = [alignPermissions(base, incoming), alignPermissions(incoming, existing)];
  const merged = format === 'yaml' ? mergeYamlValues(existing, incoming) : (deepMerge(alignedOwn, alignedTheirs) as Record<string, unknown>);
  const orderNotes: string[] = [];
  if (format === 'json' && isPlainObject(alignedOwn.permission) && isPlainObject(alignedTheirs.permission)) {
    merged.permission = mergePermission(alignedOwn.permission, alignedTheirs.permission, orderNotes);
    orderNotes.push(...exceptionNotes(alignedOwn.permission, merged.permission as Rules));
  }
  const order = ({ permission }: Record<string, unknown>): string => JSON.stringify(permission);
  if (isDeepStrictEqual(existing, merged) && order(existing) === order(merged)) return done(body);

  const mergeNotes = [...serverNotes, ...replacedNotes(base, merged), ...orderNotes];
  const notes = [...mergeNotes];
  let edited: string | undefined;
  try {
    if (format === 'json') {
      edited = editJson(body, existing, merged);
    } else {
      // The yaml library prints LF; edit an LF copy unless line endings are mixed.
      const crlfOnly = !/(?<!\r)\n/.test(body);
      const source = crlfOnly ? body.replaceAll('\r\n', '\n') : body;
      edited = editYaml(source, existing, merged);
      if (edited === undefined) {
        // Changing an anchored value would also change its aliases: spell those out.
        edited = editYaml(source, existing, merged, true);
        notes.push('YAML aliases were replaced by their values, because the merge changes a value they refer to');
      }
      if (edited !== undefined && crlfOnly) edited = withEol(edited, eol);
    }
  } catch {
    edited = undefined; // a construct the editors cannot handle: re-serialize below
  }
  const result = edited === undefined ? undefined : parseConfig(format, edited).value;
  if (edited === undefined || !result || !isDeepStrictEqual(result, merged) || order(result) !== order(merged)) {
    return done(withEol(serialize(format, merged), eol), [...mergeNotes, REWRITTEN_NOTE]);
  }
  const lost = countComments(format, body) - countComments(format, edited);
  if (lost > 0) notes.push(`${lost} comment(s) inside replaced values were not kept`);
  return done(edited, notes);
}

/** Append a markdown block, unless the file already ends with it. */
export function appendMarkdown(base: string, addition: string): string {
  if (base.length === 0) return addition;
  const lf = (text: string): string => text.replaceAll('\r\n', '\n').trimEnd();
  if (lf(addition).length > 0 && lf(base).endsWith(lf(addition))) return base;
  const eol = dominantEol(base);
  const separator = base.endsWith(eol + eol) ? '' : base.endsWith('\n') ? eol : eol + eol;
  return base + separator + withEol(addition, eol);
}

// ---------------------------------------------------------------------------
// Alternative file names
// ---------------------------------------------------------------------------

/**
 * Config files their tool also accepts under another name in the same
 * directory, keyed by the planned base name.
 *
 * OpenCode reads both `opencode.json` and `opencode.jsonc` and merges them
 * (docs/research-final/opencode.md §9.1).  The research does not state which
 * one wins inside a single directory; `.jsonc` is used because the OpenCode
 * adapter's own read path loads it last, i.e. with the higher precedence.
 */
export const ALTERNATIVE_CONFIG_NAMES: Readonly<Record<string, string>> = {
  'opencode.json': 'opencode.jsonc',
};
