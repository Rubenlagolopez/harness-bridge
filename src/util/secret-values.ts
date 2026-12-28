/**
 * Telling secret values, ordinary settings and variable references apart
 * (roadmap S-3).  Used where values are rewritten (`secrets.ts`) and where a
 * merge may keep an old one (`fs.ts`).
 *
 * The rule errs on the safe side: every literal `env` / header value counts as
 * a secret unless it clearly is a plain setting.
 */

import { commentedSecrets, findSecrets, isArgumentList, NOT_A_SECRET_KEY, redactText, secretArgument, SECRET_OBJECT_KEYS, SECRET_VALUE_KEYS } from './mask.js';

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
const PERMISSION_VALUES = new Set(['allow', 'ask', 'deny']);

const REFERENCE = /\$\{\{[^}]*\}\}|\{\{[^}]*\}\}|\$?\{env:(?:(?!:-)[^}])*\}|\$?\{(?:file|input|command):[^}]*\}|\$\{[A-Za-z_][\w.]*\}/g;
/** `$NAME`, a reference in the headers of an HTTP hook. */
export const BARE_DOLLAR = /\$[A-Za-z_]\w*/g;
/** Gemini CLI also expands `%NAME%`, on Windows (gemini-cli.md:295). */
export const GEMINI_REFERENCE = /\$[A-Za-z_]\w*|%[A-Za-z_]\w*%/g;
/** What is inside braces, with up to three more pairs inside, as in `${PATH:-${HOME}/bin}`. */
const IN_BRACES = [1, 2, 3].reduce((inner) => `(?:[^{}]|\\{${inner}\\})*`, '[^{}]*');
const DEFAULTED_REFERENCE = new RegExp(`((?:\\$\\{|\\$?\\{env:)([A-Za-z_][\\w.-]*)):-(${IN_BRACES}|[^}]*)\\}`, 'g');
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
  // Inspect defaults even for ordinary keys like TZ. Preserve the target's reference syntax.
  const withoutDefaults = value.replace(DEFAULTED_REFERENCE, (match, ref: string, name: string, fallback: string) =>
    !hasLiteral('secret', fallback, bare) || (!SECRET_VALUE_KEYS.test(name) && ORDINARY_VALUE.test(fallback)) ? match : ref + '}',
  );
  if (isOrdinary(key, withoutDefaults)) return { kind: 'safe', value: withoutDefaults };
  const text = withoutDefaults.replace(DEFAULTED_REFERENCE, '$1}');
  let rest = text.replace(REFERENCE, '');
  if (bare) rest = rest.replace(bare, '');
  const scheme = AUTH_SCHEME.exec(value)?.[0] ?? '';
  if (rest === text) return { kind: 'literal', scheme, secret: value.slice(scheme.length) };
  const literal = rest.slice(AUTH_SCHEME.exec(text)?.[0].length ?? 0).replace(/^https?:\/\//, '');
  return /[\p{L}\p{N}]/u.test(literal) ? { kind: 'mixed' } : { kind: 'safe', value: withoutDefaults };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);

/** True for literal text, also when it is only the default of a reference. */
function hasLiteral(key: string, value: string, bare?: RegExp): boolean {
  const found = classifyValue(key, value, bare);
  return found.kind !== 'safe' || found.value !== value;
}
const literalIn = (bare?: RegExp) => (key: string, value: unknown): boolean =>
  (typeof value === 'string' || typeof value === 'number') && hasLiteral(key, String(value), bare);

/** Objects whose entries are MCP servers. */
export const SERVER_MAPS = ['mcpServers', 'mcp_servers', 'context_servers', 'mcp', 'servers'];

/** Where an MCP server entry leads to; undefined for other values. */
export function endpointOf(entry: unknown): unknown[] | undefined {
  if (!isObject(entry)) return undefined;
  const url = entry.url ?? entry.httpUrl ?? entry.serverUrl;
  if (typeof url === 'string') return [url];
  if (Array.isArray(entry.command)) return entry.command as unknown[];
  return typeof entry.command === 'string' ? [entry.command, ...(Array.isArray(entry.args) ? (entry.args as unknown[]) : [])] : undefined;
}

/**
 * Key paths of literal secrets in `merged` next to what `planned` writes: a
 * deep merge keeps keys the plan leaves out, such as an old `env.API_KEY`.  In
 * a server that the plan writes everything counts (`isOurs`); what the plan does
 * not touch, such as another server, is the user's own.
 */
export function leftoverSecrets(merged: unknown, planned: unknown, bare?: RegExp, isOurs = false): string[] {
  if (!isObject(merged) || (!isObject(planned) && !isOurs)) return [];
  const isLiteral = literalIn(bare);
  return Object.entries(merged).flatMap(([key, value]) => {
    if (SECRET_OBJECT_KEYS.has(key) && isObject(value)) {
      return Object.keys(value).flatMap((name) => (isLiteral(name, value[name]) ? [`${key}.${name}`] : []));
    }
    if (isSecretField(key, value)) return isLiteral(key, value) ? [key] : [];
    const ours = isObject(planned) ? planned[key] : undefined;
    if (!isOurs && SERVER_MAPS.includes(key) && isObject(value) && isObject(ours)) {
      return Object.entries(value).flatMap(([name, server]) =>
        isObject(ours[name]) ? leftoverSecrets(server, ours[name], bare, !SERVER_MAPS.includes(name)).map((path) => `${key}.${name}.${path}`) : []);
    }
    return leftoverSecrets(value, ours, bare, isOurs).map((path) => `${key}.${path}`);
  });
}

interface FoundSecret {
  path: string[];
  value: string;
  /** Only a part of the text at `path`, such as a password in an address. */
  isPart?: boolean;
}

/** Every literal secret in a parsed config: in fields, arguments, addresses, commands and names of keys. */
function configSecrets(value: unknown, bare?: RegExp): FoundSecret[] {
  const isLiteral = literalIn(bare);
  const found: FoundSecret[] = [];
  const visit = (current: unknown, path: string[], isSecret: boolean): void => {
    const key = path.at(-1) ?? '';
    if (Array.isArray(current)) {
      current.forEach((item: unknown, i) => {
        const argument = isArgumentList(key) ? secretArgument(current, i) : undefined;
        if (argument !== undefined && isLiteral('secret', argument)) found.push({ path: [...path, String(i)], value: argument });
        else visit(item, [...path, String(i)], isSecret);
      });
    } else if (isObject(current)) {
      for (const [name, child] of Object.entries(current)) {
        for (const secret of findSecrets(name)) found.push({ path: [...path, name], value: secret, isPart: true });
        if (name !== 'env_http_headers') visit(child, [...path, name], isSecret || SECRET_OBJECT_KEYS.has(name));
      }
    } else if ((isSecret || isSecretField(key, current)) && isLiteral(key, current)) {
      const text = String(current);
      found.push({ path, value: text.slice(AUTH_SCHEME.exec(text)?.[0].length ?? 0) });
    } else if (typeof current === 'string') {
      for (const secret of findSecrets(current)) found.push({ path, value: secret, isPart: true });
    }
  };
  visit(value, [], false);
  return found;
}

export interface ConfigVersion {
  text: string;
  value: unknown;
}

/**
 * Where a literal secret of `before` is gone in `after`, for a message.  Another
 * literal in the same field of the same server is an update; a reference, or
 * nothing, is a loss, unless `isKept` knows another file with the secret.
 */
export function lostSecrets(format: 'json' | 'toml' | 'yaml', before: ConfigVersion, after: ConfigVersion, isKept: (secret: string) => boolean, bare?: RegExp): { lost: string[]; updated: string[] } {
  const escaped = (secret: string): string => JSON.stringify(secret).slice(1, -1);
  const isGone = (secret: string): boolean => !after.text.includes(secret) && !after.text.includes(escaped(secret)) && !isKept(secret);
  const at = (root: unknown, path: string[]): unknown =>
    path.reduce<unknown>((value, key) => (value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined), root);
  const isSameServer = (path: string[]): boolean => {
    const server = path.slice(0, path.findLastIndex((key, i) => SERVER_MAPS.includes(key) && i < path.length - 2) + 2);
    const [own, now] = [before.value, after.value].map((root) => redactText(JSON.stringify(endpointOf(at(root, server))) ?? ''));
    return server.length < 2 || own === now;
  };
  const isUpdated = ({ path, isPart }: FoundSecret): boolean => {
    const isEntry = path.some((part, i) => /^\d+$/.test(part) && !isArgumentList(path[i - 1]));
    const now = at(after.value, path);
    if (typeof now !== 'string' || isEntry || !isSameServer(path)) return false;
    return isPart ? findSecrets(now).length > 0 : classifyValue('secret', now, bare).kind !== 'mixed' && hasLiteral('secret', now, bare);
  };
  const inFields = configSecrets(before.value, bare).filter((found) => isGone(found.value));
  const inComments = commentedSecrets(format, before.text).filter(isGone);
  // The name of a key can be the command with the secret.
  const label = ({ path }: FoundSecret): string => redactText(path.join('.'));
  return {
    lost: [...new Set([...inFields.filter((found) => !isUpdated(found)).map(label), ...(inComments.length > 0 ? ['a comment'] : [])])],
    updated: [...new Set(inFields.filter(isUpdated).map(label))],
  };
}
