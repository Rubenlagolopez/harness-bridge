/**
 * Markdown + YAML frontmatter parsing/serialization (round-trip safe).
 *
 * Design:
 *  - Frontmatter is recognised only when the opening `---` is on the very
 *    first line (matching Claude Code / Agent Skills behaviour).
 *  - `parseFrontmatter` strips the line break that terminates the closing
 *    delimiter; everything after it is returned verbatim as `body`.
 *  - `serializeFrontmatter` emits `---\n<yaml>---\n<body>` (adding a trailing
 *    newline if the body lacks one).
 *  - Invalid YAML never throws: `data` is `{}`, `error` is set and the body is
 *    still stripped so callers can emit a `parse-error` diagnostic and
 *    continue.
 */

import { parseDocument, stringify as stringifyYaml } from 'yaml';
import { withoutSourceText } from './mask.js';

export interface ParsedFrontmatter {
  hasFrontmatter: boolean;
  data: Record<string, unknown>;
  body: string;
  error?: string;
}

const OPEN_RE = /^---[ \t]*\r?\n/;

export function parseFrontmatter(input: string): ParsedFrontmatter {
  const text = input.startsWith('\uFEFF') ? input.slice(1) : input;
  const open = OPEN_RE.exec(text);
  if (!open) {
    return { hasFrontmatter: false, data: {}, body: text };
  }
  const bodyStartSearch = open[0].length;
  const closeRe = /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/gm;
  closeRe.lastIndex = bodyStartSearch;
  const close = closeRe.exec(text);
  if (!close) {
    // No closing delimiter: treat the whole document as plain Markdown.
    return { hasFrontmatter: false, data: {}, body: text };
  }
  const yamlText = text.slice(bodyStartSearch, close.index);
  const body = text.slice(close.index + close[0].length);
  try {
    const doc = parseDocument(yamlText, { prettyErrors: false });
    if (doc.errors.length > 0) {
      return {
        hasFrontmatter: true,
        data: {},
        body,
        error: doc.errors.map((e) => withoutSourceText(e.message)).join('; '),
      };
    }
    const value: unknown = doc.toJS();
    if (value === null || value === undefined) {
      return { hasFrontmatter: true, data: {}, body };
    }
    if (typeof value !== 'object' || Array.isArray(value)) {
      return { hasFrontmatter: true, data: {}, body, error: 'frontmatter is not a mapping' };
    }
    return { hasFrontmatter: true, data: value as Record<string, unknown>, body };
  } catch (err) {
    return {
      hasFrontmatter: true,
      data: {},
      body,
      error: withoutSourceText(err instanceof Error ? err.message : String(err)),
    };
  }
}

function cleanForYaml(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.filter((v) => v !== undefined).map(cleanForYaml);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = cleanForYaml(v);
    }
    return out;
  }
  return value;
}

/**
 * Serialize YAML frontmatter + Markdown body.
 * With an empty `data` object no frontmatter block is emitted.
 */
export function serializeFrontmatter(data: Record<string, unknown>, body: string): string {
  const clean = cleanForYaml(data) as Record<string, unknown>;
  const keys = Object.keys(clean);
  let normalizedBody = body;
  if (normalizedBody.length > 0 && !normalizedBody.endsWith('\n')) normalizedBody += '\n';
  if (keys.length === 0) return normalizedBody;
  const yamlText = stringifyYaml(clean, { lineWidth: 0 });
  const block = yamlText.endsWith('\n') ? yamlText : yamlText + '\n';
  return `---\n${block}---\n${normalizedBody}`;
}

// ---------------------------------------------------------------------------
// Lenient coercion helpers for untrusted frontmatter values
// ---------------------------------------------------------------------------

export function asString(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

/** Boolean parsing accepting true/false, yes/no, on/off, 1/0 (case-insensitive). */
export function asBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
    return undefined;
  }
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (['true', 'yes', 'on', '1'].includes(v)) return true;
    if (['false', 'no', 'off', '0'].includes(v)) return false;
  }
  return undefined;
}

export interface StringListOptions {
  /** Split strings on commas and/or whitespace. Defaults to commas + newlines only. */
  split?: 'comma' | 'whitespace' | 'comma-or-whitespace';
}

/** Split on commas and line breaks, but not inside the braces of a glob such as `*.{ts,tsx}`. */
function splitOutsideBraces(text: string): string[] {
  const parts = [''];
  let depth = 0;
  for (const char of text) {
    if (char === '{') depth += 1;
    else if (char === '}' && depth > 0) depth -= 1;
    if (char === '\n' || (char === ',' && depth === 0)) parts.push('');
    else parts[parts.length - 1] += char;
  }
  return depth === 0 ? parts : text.split(/[,\n]/);
}

export function asStringList(value: unknown, opts: StringListOptions = {}): string[] | undefined {
  if (Array.isArray(value)) {
    const out: string[] = [];
    for (const item of value) {
      if (typeof item === 'string') out.push(item);
      else if (typeof item === 'number' || typeof item === 'boolean') out.push(String(item));
    }
    return out.map((s) => s.trim()).filter((s) => s.length > 0);
  }
  if (typeof value === 'string') {
    const split = opts.split ?? 'comma';
    let parts: string[];
    if (split === 'whitespace') parts = value.split(/\s+/);
    else if (split === 'comma-or-whitespace') parts = value.split(/[\s,]+/);
    else parts = splitOutsideBraces(value);
    return parts.map((s) => s.trim()).filter((s) => s.length > 0);
  }
  return undefined;
}

/** Command line arguments: every entry counts, also an empty one or one with spaces around it. */
export function asArguments(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return asStringList(value);
  return value.flatMap((item: unknown) => asString(item) ?? []);
}

export function asStringRecord(value: unknown): Record<string, string> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = String(v);
  }
  return out;
}
