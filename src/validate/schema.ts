/**
 * A small declarative checker for harness files (roadmap W-3).
 *
 * A `Rule` says what the research documents about one value, and where.  The
 * levels follow from what the research knows:
 *
 *  - `error`: it says the tool refuses or ignores the file or entry, needs the
 *    key, or documents another type for it;
 *  - `warn`: a key or value it does not list.  Tools change faster than this
 *    repository, so that is never an error;
 *  - `info`: documented as deprecated or without effect, or an unknown key
 *    where the research itself says that its list is not complete.
 *
 * Messages name keys and types but never a value: files hold secrets.
 */

import { DOCUMENTED_EVENTS } from '../ir/events.js';
import type { DiagnosticLevel, HarnessId } from '../ir/types.js';
import { redactText, SECRET_VALUE_KEYS } from '../util/mask.js';

export type ValueType = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'null' | 'date';
export type ObjectValue = Record<string, unknown>;

/** A condition that types and values cannot express. */
export interface Check {
  source: string;
  level: DiagnosticLevel;
  message: string;
  /** `file` is the path of the file, for names that must match their folder. */
  ok(value: unknown, file: string): boolean;
}

export interface Rule {
  /** Where this is documented: `<file in docs/research-final>:<line>`. */
  source: string;
  /** Accepted types; any type when omitted. */
  types?: readonly ValueType[];
  /** Level to report when the key is missing. */
  required?: 'error' | 'warn';
  /** Documented values. */
  values?: readonly (string | number | boolean)[];
  /** Level of a value outside `values`: `error` only if the research says the tool accepts nothing else. */
  otherValues?: 'error' | 'warn';
  /** Documented keys of an object. */
  keys?: Record<string, Rule>;
  /** Rule for the other keys, when the user chooses their names. */
  rest?: Rule;
  /** What to do with other keys when there is no `rest`; `warn` by default. */
  unknownKeys?: 'warn' | 'info' | 'ignore';
  /** Rule for the entries of an array. */
  items?: Rule;
  /** Objects with several shapes: `variantOf` picks the entry of `variants` that applies too. */
  variants?: Record<string, Rule>;
  variantOf?: (value: ObjectValue) => string;
  checks?: readonly Check[];
  /** Still accepted, but on its way out: what to say about it. */
  deprecated?: string;
}

export interface Finding {
  level: DiagnosticLevel;
  /** Key path in the file; empty for the file as a whole. */
  key: string;
  message: string;
  source: string;
}

export interface CheckContext {
  /** Relative path of the file. */
  file: string;
  /**
   * Level of a value of the wrong type.  Config files are read against their
   * documented types; frontmatter parsers are lenient, so there it is a warning.
   */
  wrongType: 'error' | 'warn';
}

export function isObject(value: unknown): value is ObjectValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

function hasType(value: unknown, type: ValueType): boolean {
  switch (type) {
    case 'object':
      return isObject(value);
    case 'array':
      return Array.isArray(value);
    case 'null':
      return value === null;
    case 'date':
      return value instanceof Date;
    case 'integer':
      return Number.isInteger(value);
    default:
      return typeof value === type;
  }
}

function typeName(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return value instanceof Date ? 'date' : typeof value;
}

/** A line like `KEY=value: x` makes a key of a value, and command patterns can hold tokens: do not repeat those. */
const shownKey = (key: string): string =>
  key.length > 64 || /[=\n]/.test(key) || (/\s/.test(key) && SECRET_VALUE_KEYS.test(key)) || redactText(key) !== key ? '<hidden key>' : key;
const keyPath = (parent: string, key: string): string => (parent === '' ? shownKey(key) : `${parent}.${shownKey(key)}`);

/** Check `value` against `rule` and everything below it. */
export function checkValue(value: unknown, rule: Rule, ctx: CheckContext, key = ''): Finding[] {
  const findings: Finding[] = [];
  const report = (level: DiagnosticLevel, at: string, message: string, source = rule.source): void => {
    findings.push({ level, key: at, message, source });
  };

  if (rule.types && !rule.types.some((type) => hasType(value, type))) {
    report(ctx.wrongType, key, `must be ${rule.types.join(' or ')}, found ${typeName(value)}`);
    return findings;
  }
  if (rule.deprecated !== undefined) report('info', key, rule.deprecated);
  if (rule.values && !isObject(value) && !Array.isArray(value) && !rule.values.some((v) => v === value)) {
    report(rule.otherValues ?? 'warn', key, `is not one of the documented values: ${rule.values.join(', ')}`);
  }
  for (const check of rule.checks ?? []) {
    if (!check.ok(value, ctx.file)) report(check.level, key, check.message, check.source);
  }
  if (Array.isArray(value) && rule.items) {
    for (const [i, item] of value.entries()) findings.push(...checkValue(item, rule.items, ctx, `${key}[${i}]`));
  }
  if (!isObject(value)) return findings;

  const variant = rule.variantOf && rule.variants?.[rule.variantOf(value)];
  const keys = { ...rule.keys, ...variant?.keys };
  for (const [name, known] of Object.entries(keys)) {
    // An empty YAML value is a key without a value, the same as no key.
    const missing = !Object.hasOwn(value, name) || (value[name] === null && ctx.wrongType === 'warn');
    if (missing && known.required) report(known.required, key, `needs '${name}'`, known.source);
  }
  for (const [name, entry] of Object.entries(value)) {
    const at = keyPath(key, name);
    const known = Object.hasOwn(keys, name) ? keys[name] : (variant?.rest ?? rule.rest);
    const unknownKeys = rule.unknownKeys ?? 'warn';
    if (known) {
      if (entry !== null || ctx.wrongType === 'error') findings.push(...checkValue(entry, known, ctx, at));
    } else if (unknownKeys !== 'ignore') {
      report(unknownKeys, at, unknownKeys === 'warn' ? 'is not a documented key' : 'is not a key we know');
    }
  }
  for (const check of variant?.checks ?? []) {
    if (!check.ok(value, ctx.file)) report(check.level, key, check.message, check.source);
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Writing rules
// ---------------------------------------------------------------------------

type Extra = Partial<Omit<Rule, 'source'>>;

export type FileFormat = 'json' | 'jsonc' | 'toml' | 'yaml' | 'frontmatter';

/** One kind of file of one harness. */
export interface FileRule {
  /** Paths from the project directory (or home); `*` stays in a segment, `**` crosses them. */
  paths: readonly string[];
  format: FileFormat;
  rule: Rule;
  /** Frontmatter only: a file without any is not checked, it is plain Markdown to the tool. */
  frontmatterOptional?: true;
}

/** Rule builders that cite one research file by line number. */
export function cite(file: string) {
  const at = (line: number): string => `${file}:${line}`;
  const typed =
    (...types: ValueType[]) =>
    (line: number, extra: Extra = {}): Rule => ({ source: at(line), types, ...extra });
  const string = typed('string');
  return {
    at,
    /** A value the research says little about; the keys of an object are only checked when it names some. */
    any: (line: number, extra: Extra = {}): Rule => ({ source: at(line), ...(extra.keys || extra.rest || extra.variants ? {} : { unknownKeys: 'ignore' }), ...extra }),
    string,
    number: typed('number'),
    integer: typed('integer'),
    boolean: typed('boolean'),
    /** A string or a list of strings. */
    stringOrList: (line: number, extra: Extra = {}): Rule => ({ ...typed('string', 'array')(line, extra), items: string(line) }),
    strings: (line: number, extra: Extra = {}): Rule => ({ ...typed('array')(line, extra), items: string(line) }),
    list: (line: number, items: Rule, extra: Extra = {}): Rule => typed('array')(line, { items, ...extra }),
    /** An object with the documented `keys`. */
    object: (line: number, keys: Record<string, Rule>, extra: Extra = {}): Rule => typed('object')(line, { keys, ...extra }),
    /** An object whose keys are names chosen by the user. */
    map: (line: number, rest: Rule, extra: Extra = {}): Rule => typed('object')(line, { rest, ...extra }),
    /** An object the research mentions without listing its keys. */
    openObject: (line: number, extra: Extra = {}): Rule => typed('object')(line, { unknownKeys: 'ignore', ...extra }),
    /** One of `values`; anything else is a warning unless `otherValues` says so. */
    oneOf: (line: number, values: readonly (string | number | boolean)[], extra: Extra = {}): Rule => ({
      source: at(line),
      types: [...new Set(values.map((v) => typeof v as 'string' | 'number' | 'boolean'))],
      values,
      ...extra,
    }),
    check: (line: number, level: DiagnosticLevel, message: string, ok: Check['ok']): Check => ({ source: at(line), level, message, ok }),
  };
}

export const required = (rule: Rule): Rule => ({ ...rule, required: 'error' });
/** Missing it does not stop the tool, but costs the user something. */
export const expected = (rule: Rule): Rule => ({ ...rule, required: 'warn' });
/** The same rule for several keys that are documented together. */
export const each = (names: readonly string[], rule: Rule): Record<string, Rule> => Object.fromEntries(names.map((name) => [name, rule]));

/** `rule` for every hook event that the harness documents. */
export const eachEvent = (id: HarnessId, rule: Rule): Record<string, Rule> => each(DOCUMENTED_EVENTS[id] ?? [], rule);

const folderOf = (file: string): string | undefined => file.split('/').at(-2);

/** `name` of a `SKILL.md`: the rules of the Agent Skills standard that most tools repeat. */
export function skillName(cited: ReturnType<typeof cite>, line: number, badCharacters: 'error' | 'warn' = 'warn'): Rule {
  return cited.string(line, {
    checks: [
      cited.check(line, 'warn', 'must be the same as the name of its folder', (value, file) => value === folderOf(file)),
      cited.check(
        line,
        badCharacters,
        'must be 1 to 64 lowercase letters, digits and single hyphens',
        (value) => typeof value === 'string' && value.length <= 64 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value),
      ),
    ],
  });
}

export function maxLength(cited: ReturnType<typeof cite>, line: number, max: number): Check {
  return cited.check(line, 'warn', `is longer than ${max} characters`, (value) => typeof value !== 'string' || value.length <= max);
}
