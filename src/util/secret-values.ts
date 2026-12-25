/**
 * Telling secret values, ordinary settings and variable references apart
 * (roadmap S-3).  Used where values are rewritten (`secrets.ts`) and where a
 * merge may keep an old one (`fs.ts`).
 *
 * The rule errs on the safe side: every literal `env` / header value counts as
 * a secret unless it clearly is a plain setting.
 */

import { SECRET_OBJECT_KEYS, SECRET_VALUE_KEYS } from './mask.js';

/** Standard variables and headers whose value is a plain setting. */
const ORDINARY_KEYS = new Set([
  'home',
  'lang',
  'lc_all',
  'log_level',
  'node_env',
  'path',
  'shell',
  'temp',
  'tmp',
  'tmpdir',
  'tz',
  'accept',
  'accept-language',
  'content-type',
  'mcp-protocol-version',
  'user-agent',
]);
const ORDINARY_VALUE = /^(?:true|false|yes|no|on|off|\d{1,5})$/i;
/** Secret-looking keys whose value names or locates something instead of being the secret. */
const NOT_A_SECRET_KEY = /(?:env[_-]?vars?|url|uri|endpoint|name|method|param|helper|file|path|mode|type|tokenizer)$/i;
const PERMISSION_VALUES = new Set(['allow', 'ask', 'deny']);

const REFERENCE = /\$\{\{[^}]*\}\}|\{\{[^}]*\}\}|\$?\{(?:env|file|input|command):[^}]*\}|\$\{[A-Za-z_][\w.]*\}/g;
/** `$NAME`, a reference in the headers of an HTTP hook. */
export const BARE_DOLLAR = /\$[A-Za-z_]\w*/g;
/** Gemini CLI also expands `%NAME%`, on Windows (gemini-cli.md:295). */
export const GEMINI_REFERENCE = /\$[A-Za-z_]\w*|%[A-Za-z_]\w*%/g;
const DEFAULTED_REFERENCE = /\$\{([A-Za-z_]\w*):-([^}]*)\}/g;
const AUTH_SCHEME = /^(Bearer|Basic|Token|ApiKey|Digest|Negotiate|Bot)\s+(?=\S)/i;

/** A key outside `env`/`headers` whose string value is a secret. */
export function isSecretField(key: string, value: unknown): value is string {
  return (
    typeof value === 'string' && value !== '' && !PERMISSION_VALUES.has(value) && SECRET_VALUE_KEYS.test(key) && !NOT_A_SECRET_KEY.test(key)
  );
}

function isOrdinary(key: string, value: string): boolean {
  if (value.trim() === '') return true;
  return !SECRET_VALUE_KEYS.test(key) && (ORDINARY_VALUE.test(value) || ORDINARY_KEYS.has(key.toLowerCase()));
}

export type ValueClass =
  /** Safe to write: an ordinary setting, or references only. `value` has literal defaults removed. */
  | { kind: 'safe'; value: string }
  /** A literal secret; `scheme` is a prefix such as `Bearer ` that is not part of it. */
  | { kind: 'literal'; scheme: string; secret: string }
  /** Literal text around a reference, which one variable cannot replace. */
  | { kind: 'mixed' };

/** Classify the value of `key`.  `bare`: what is a reference there without braces. */
export function classifyValue(key: string, value: string, bare?: RegExp): ValueClass {
  if (isOrdinary(key, value)) return { kind: 'safe', value };
  // `${KEY:-sk-123}` hides a literal in the default.
  const withoutDefaults = value.replace(DEFAULTED_REFERENCE, (match, name: string, fallback: string) =>
    isOrdinary(name, fallback) ? match : `\${${name}}`,
  );
  const text = withoutDefaults.replace(DEFAULTED_REFERENCE, '${$1}');
  let rest = text.replace(REFERENCE, '');
  if (bare) rest = rest.replace(bare, '');
  const scheme = AUTH_SCHEME.exec(value)?.[0] ?? '';
  if (rest === text) return { kind: 'literal', scheme, secret: value.slice(scheme.length) };
  const literal = rest.slice(AUTH_SCHEME.exec(text)?.[0].length ?? 0).replace(/^https?:\/\//, '');
  return /[\p{L}\p{N}]/u.test(literal) ? { kind: 'mixed' } : { kind: 'safe', value: withoutDefaults };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);

/**
 * Key paths of literal secrets in `merged` next to what `planned` writes: a
 * deep merge keeps keys the plan leaves out, such as an old `env.API_KEY`.
 */
export function leftoverSecrets(merged: unknown, planned: unknown, bare?: RegExp): string[] {
  if (!isObject(merged) || !isObject(planned)) return [];
  const isLiteral = (key: string, value: unknown): boolean =>
    (typeof value === 'string' || typeof value === 'number') && classifyValue(key, String(value), bare).kind !== 'safe';
  return Object.entries(merged).flatMap(([key, value]) => {
    if (SECRET_OBJECT_KEYS.has(key) && isObject(value)) {
      return Object.keys(value).flatMap((name) => (isLiteral(name, value[name]) ? [`${key}.${name}`] : []));
    }
    if (isSecretField(key, value)) return isLiteral(key, value) ? [key] : [];
    return leftoverSecrets(value, planned[key], bare).map((path) => `${key}.${path}`);
  });
}

/** Key paths of literal secrets in `existing` that `merged` replaces with something else. */
export function replacedSecrets(existing: unknown, merged: unknown, bare?: RegExp): string[] {
  if (!isObject(existing) || !isObject(merged)) return [];
  return Object.entries(existing).flatMap(([key, value]) => {
    const isSecret = (name: string, own: unknown): boolean =>
      (typeof own === 'string' || typeof own === 'number') && classifyValue(name, String(own), bare).kind !== 'safe';
    const next = merged[key];
    if (SECRET_OBJECT_KEYS.has(key) && isObject(value)) {
      return Object.keys(value).flatMap((name) => (isSecret(name, value[name]) && (!isObject(next) || next[name] !== value[name]) ? [`${key}.${name}`] : []));
    }
    if (isSecretField(key, value)) return isSecret(key, value) && next !== value ? [key] : [];
    return replacedSecrets(value, next, bare).map((path) => `${key}.${path}`);
  });
}
