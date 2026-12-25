/**
 * Minimal parser/serializer for Codex Starlark `.rules` execpolicy files.
 *
 * Authoritative reference: docs/research-final/codex.md section 3.2.
 * Only the documented `prefix_rule(pattern=..., decision=..., justification=...,
 * match=..., not_match=...)` call form is supported; anything else is reported
 * as a parse error by the caller.
 */

export interface PrefixRule {
  pattern: (string | string[])[];
  decision?: string;
  justification?: string;
  match?: string[];
  not_match?: string[];
}

export interface PrefixRuleParseResult {
  rules: PrefixRule[];
  errors: string[];
}

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_]/.test(ch);
}

function isIdentChar(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch);
}

/** The index after the string that starts at `start`, which may have triple quotes. */
function endOfString(text: string, start: number): number {
  const quote = text[start]!;
  const closing = text.startsWith(quote.repeat(3), start) ? quote.repeat(3) : quote;
  let i = start + closing.length;
  while (i < text.length && !text.startsWith(closing, i)) {
    // An ordinary string that is not closed must not swallow the rules on the next lines.
    if (text[i] === '\n' && closing.length === 1) return i;
    i += text[i] === '\\' ? 2 : 1;
  }
  return Math.min(i + closing.length, text.length);
}

/** Find the matching `)` for an opening `(` in `text` starting at `openIdx`. */
function findMatchingParen(text: string, openIdx: number): { end: number; inner: string } | undefined {
  let depth = 0;
  let i = openIdx;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '#') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = endOfString(text, i);
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return { end: i + 1, inner: text.slice(openIdx + 1, i) };
      }
    }
    i += 1;
  }
  return undefined;
}

/** Split text on top-level commas (respecting strings and nested brackets). */
function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '#') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = endOfString(text, i);
      cur += text.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
      i += 1;
      continue;
    }
    cur += ch;
    i += 1;
  }
  if (cur.trim().length > 0) parts.push(cur);
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

class ValueParser {
  private pos = 0;
  private readonly text: string;

  constructor(text: string) {
    this.text = text;
  }

  private skipWs(): void {
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos]!;
      if (/\s/.test(ch)) {
        this.pos += 1;
      } else if (ch === '#') {
        while (this.pos < this.text.length && this.text[this.pos] !== '\n') this.pos += 1;
      } else {
        break;
      }
    }
  }

  parse(): { value: unknown; ok: boolean } {
    this.skipWs();
    if (this.pos >= this.text.length) return { value: undefined, ok: false };
    const ch = this.text[this.pos]!;
    if (ch === '"' || ch === "'") return this.parseString();
    if (ch === '[') return this.parseList();
    if (ch === '-' || /[0-9]/.test(ch)) {
      const m = /^-?\d+(?:\.\d+)?/.exec(this.text.slice(this.pos));
      if (!m) return { value: undefined, ok: false };
      this.pos += m[0].length;
      return { value: Number(m[0]), ok: true };
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(this.text.slice(this.pos));
      if (!m) return { value: undefined, ok: false };
      this.pos += m[0].length;
      if (m[0] === 'True') return { value: true, ok: true };
      if (m[0] === 'False') return { value: false, ok: true };
      if (m[0] === 'None') return { value: null, ok: true };
      return { value: undefined, ok: false };
    }
    return { value: undefined, ok: false };
  }

  private parseString(): { value: unknown; ok: boolean } {
    const quote = this.text[this.pos]!;
    const closing = this.text.startsWith(quote.repeat(3), this.pos) ? quote.repeat(3) : quote;
    this.pos += closing.length;
    let out = '';
    while (this.pos < this.text.length) {
      if (this.text.startsWith(closing, this.pos)) {
        this.pos += closing.length;
        return { value: out, ok: true };
      }
      const c = this.text[this.pos]!;
      this.pos += 1;
      if (c === '\\') {
        if (this.pos >= this.text.length) return { value: undefined, ok: false };
        const esc = this.text[this.pos]!;
        this.pos += 1;
        if (esc === 'n') out += '\n';
        else if (esc === 't') out += '\t';
        else if (esc === 'r') out += '\r';
        else if (esc === '\\') out += '\\';
        else if (esc === '"') out += '"';
        else if (esc === "'") out += "'";
        else if (esc === 'u') {
          const hex = this.text.slice(this.pos, this.pos + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) return { value: undefined, ok: false };
          out += String.fromCharCode(parseInt(hex, 16));
          this.pos += 4;
        } else {
          out += esc;
        }
        continue;
      }
      if (c === '\n' && closing === quote) return { value: undefined, ok: false };
      out += c;
    }
    return { value: undefined, ok: false };
  }

  remainingOnlyTrivia(): boolean {
    this.skipWs();
    return this.pos >= this.text.length;
  }

  private parseList(): { value: unknown; ok: boolean } {
    this.pos += 1; // [
    const items: unknown[] = [];
    while (true) {
      this.skipWs();
      if (this.pos >= this.text.length) return { value: undefined, ok: false };
      if (this.text[this.pos] === ']') {
        this.pos += 1;
        return { value: items, ok: true };
      }
      const item = this.parse();
      if (!item.ok) return { value: undefined, ok: false };
      items.push(item.value);
      this.skipWs();
      if (this.pos >= this.text.length) return { value: undefined, ok: false };
      const ch = this.text[this.pos]!;
      if (ch === ',') {
        this.pos += 1;
        continue;
      }
      if (ch === ']') continue;
      return { value: undefined, ok: false };
    }
  }
}

function parseValueText(raw: string): { value: unknown; ok: boolean } {
  const parser = new ValueParser(raw.trim());
  const result = parser.parse();
  if (!result.ok) return result;
  if (!parser.remainingOnlyTrivia()) return { value: undefined, ok: false };
  return result;
}

function parseKeywordArgs(inner: string): { kwargs: Record<string, unknown>; error?: string } {
  const kwargs: Record<string, unknown> = {};
  for (const part of splitTopLevelCommas(inner)) {
    // Find top-level '='.
    let depth = 0;
    let eq = -1;
    for (let i = 0; i < part.length; i += 1) {
      const ch = part[i]!;
      if (ch === '"' || ch === "'") {
        const quote = ch;
        i += 1;
        while (i < part.length) {
          if (part[i] === '\\') {
            i += 2;
            continue;
          }
          if (part[i] === quote) break;
          i += 1;
        }
        continue;
      }
      if (ch === '[' || ch === '(' || ch === '{') depth += 1;
      else if (ch === ']' || ch === ')' || ch === '}') depth -= 1;
      else if (ch === '=' && depth === 0) {
        eq = i;
        break;
      }
    }
    if (eq <= 0) return { kwargs, error: `Expected keyword argument, got '${part.slice(0, 40)}'` };
    const key = part.slice(0, eq).trim();
    const valueText = part.slice(eq + 1).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return { kwargs, error: `Invalid argument name '${key}'` };
    if (Object.prototype.hasOwnProperty.call(kwargs, key)) return { kwargs, error: `Duplicate argument '${key}'` };
    const parsed = parseValueText(valueText);
    if (!parsed.ok) return { kwargs, error: `Cannot parse value for '${key}'` };
    kwargs[key] = parsed.value;
  }
  return { kwargs };
}

function validateStringList(value: unknown, field: string): { value?: string[]; error?: string } {
  if (!Array.isArray(value)) return { error: `'${field}' must be a list of strings` };
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return { error: `'${field}' must contain only strings` };
    out.push(item);
  }
  return { value: out };
}

function parseRuleKwargs(kwargs: Record<string, unknown>): { rule?: PrefixRule; error?: string } {
  for (const key of Object.keys(kwargs)) {
    if (!['pattern', 'decision', 'justification', 'match', 'not_match'].includes(key)) {
      return { error: `Unknown prefix_rule argument '${key}'` };
    }
  }
  if (!Array.isArray(kwargs.pattern) || kwargs.pattern.length === 0) {
    return { error: "'pattern' is required and must be a non-empty list" };
  }
  const pattern: (string | string[])[] = [];
  for (const element of kwargs.pattern) {
    if (typeof element === 'string') {
      pattern.push(element);
    } else if (Array.isArray(element)) {
      if (element.length === 0 || !element.every((e) => typeof e === 'string')) {
        return { error: "'pattern' elements must be strings or non-empty lists of strings" };
      }
      pattern.push([...element] as string[]);
    } else {
      return { error: "'pattern' elements must be strings or lists of strings" };
    }
  }
  const rule: PrefixRule = { pattern };
  if (kwargs.decision !== undefined) {
    if (typeof kwargs.decision !== 'string' || !['allow', 'prompt', 'forbidden'].includes(kwargs.decision)) {
      return { error: "'decision' must be 'allow', 'prompt' or 'forbidden'" };
    }
    rule.decision = kwargs.decision;
  }
  if (kwargs.justification !== undefined) {
    if (typeof kwargs.justification !== 'string' || kwargs.justification.length === 0) {
      return { error: "'justification' must be a non-empty string" };
    }
    rule.justification = kwargs.justification;
  }
  if (kwargs.match !== undefined) {
    const parsed = validateStringList(kwargs.match, 'match');
    if (parsed.error || !parsed.value) return { error: parsed.error };
    rule.match = parsed.value;
  }
  if (kwargs.not_match !== undefined) {
    const parsed = validateStringList(kwargs.not_match, 'not_match');
    if (parsed.error || !parsed.value) return { error: parsed.error };
    rule.not_match = parsed.value;
  }
  return { rule };
}

/** Parse all `prefix_rule(...)` calls from a `.rules` file. */
export function parsePrefixRules(text: string): PrefixRuleParseResult {
  const rules: PrefixRule[] = [];
  const errors: string[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '#') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = endOfString(text, i);
      if (end - i < 2 || text[end - 1] !== ch) errors.push('Unclosed string');
      i = end;
      continue;
    }
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < text.length && isIdentChar(text[i]!)) i += 1;
      const ident = text.slice(start, i);
      while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i += 1;
      if (text[i] !== '(') {
        // Not a call we care about; skip the token.
        continue;
      }
      const match = findMatchingParen(text, i);
      if (!match) {
        errors.push(`Unclosed call to '${ident}'`);
        break;
      }
      if (ident === 'prefix_rule') {
        const { kwargs, error: kwError } = parseKeywordArgs(match.inner);
        if (kwError) {
          errors.push(kwError);
        } else {
          const { rule, error } = parseRuleKwargs(kwargs);
          if (error) errors.push(error);
          else if (rule) rules.push(rule);
        }
      }
      i = match.end;
      continue;
    }
    // Unrecognized character: skip it (tolerant).
    i += 1;
  }
  return { rules, errors };
}

function starlarkLiteral(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `[${value.map(starlarkLiteral).join(', ')}]`;
  return JSON.stringify(value);
}

/** Serialize one documented `prefix_rule(...)` call. */
export function serializePrefixRule(rule: Record<string, unknown>): string {
  const order = ['pattern', 'decision', 'justification', 'match', 'not_match'];
  const lines: string[] = ['prefix_rule('];
  for (const key of order) {
    if (rule[key] === undefined) continue;
    lines.push(`    ${key} = ${starlarkLiteral(rule[key])},`);
  }
  lines.push(')');
  return lines.join('\n');
}
