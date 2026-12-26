/**
 * Secret masking for text that is shown to the user next to files we did not
 * write ourselves (roadmap W-2).
 *
 * `maskPlannedContent` (diagnostics.ts) is only meant for content this tool
 * generated: it returns text it cannot parse unchanged, so JSON with comments
 * or a broken config file would be printed with its secrets.  A diff also
 * shows the file on disk, so this module
 *
 *  - masks values in place, keeping the layout (TOML is re-serialized because
 *    its parser reports no positions),
 *  - masks comments when one of them mentions something secret-looking (it may
 *    be a commented-out `env` block),
 *  - refuses (`undefined`) when the text cannot be parsed and mentions
 *    something secret-looking.
 */

import { applyEdits, createScanner, parseTree, SyntaxKind, type Edit, type Node as JsonNode, type ParseError } from 'jsonc-parser';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { isAlias, isMap, isScalar, isSeq, Lexer, parseAllDocuments, type Document } from 'yaml';
import type { PlannedFile } from '../ir/types.js';

/** Objects whose values are all secret. */
export const SECRET_OBJECT_KEYS: ReadonlySet<string> = new Set(['env', 'environment', 'headers', 'http_headers', 'httpHeaders']);
/** Keys whose value is secret. */
export const SECRET_VALUE_KEYS = /(api[_-]?key|token|secret|passw(?:or)?d|authorization|credentials?)/i;

/** The value of argument `i` when its name marks it as a secret: `--token x`, `--token=x`, `API_KEY=x`. */
export function secretArgument(args: readonly unknown[], i: number): string | undefined {
  const [previous, arg] = [args[i - 1], args[i]];
  if (typeof arg !== 'string') return undefined;
  const [, name = '', value] = /^-{0,2}([\w.-]+)[=:](.*)$/s.exec(arg) ?? [];
  if (value !== undefined && SECRET_VALUE_KEYS.test(name)) return value;
  return typeof previous === 'string' && /^--?[\w-]+$/.test(previous) && SECRET_VALUE_KEYS.test(previous) && !arg.startsWith('-') ? arg : undefined;
}

/** Secrets in a URL: query parameters with a secret name, and a password before the host. */
export function secretsInUrl(url: string): string[] {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return [];
  const query = [...url.matchAll(/[?&]([^=&#]+)=([^&#]*)/g)].flatMap(([, key = '', value = '']) => (SECRET_VALUE_KEYS.test(key) ? [value] : []));
  const [, password] = /^[a-z][a-z0-9+.-]*:\/\/[^/@\s:]*:([^/@\s]+)@/i.exec(url) ?? [];
  return [...query, ...(password === undefined ? [] : [password])].filter((value) => value !== '');
}

/** Lists of command line arguments. */
export const isArgumentList = (key: string | undefined): boolean => key === 'args' || key === 'command';

// ---------------------------------------------------------------------------
// Secrets in free text: commands, addresses, permission rules, prose, scripts
// ---------------------------------------------------------------------------

/** Keys that match `SECRET_VALUE_KEYS` but name or locate something instead of being the secret. */
export const NOT_A_SECRET_KEY = /(?:env[_-]?vars?|url|uri|endpoint|name|method|param|helper|file|path|mode|type|tokenizer)$/i;
const KEY = `[\\w.-]{0,100}${SECRET_VALUE_KEYS.source}[\\w.-]{0,100}`;
/** What can be the value; a reference (`$X`, `{env:X}`, `<your token>`) cannot. */
const VALUE = '[^\\s"\'`\\\\,;|&<>(){}$*]{6,}';
/**
 * The last group is the value, a group before it is the name it goes by.  Names
 * only start at the start of a word and have a limit: from every letter of a
 * long one it would take quadratic time.
 */
const TEXT_SECRETS: RegExp[] = [
  // https://user:password@host, and https://token@host
  /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/[^\s/@:"'`]*:(?![${])([^\s/@"'`\\]+)@/gi,
  /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/([^\s"'`\\,;|&<>(){}$*/@]{6,})@/gi,
  // ?token=x
  new RegExp(`[?&](${KEY})=([^&#\\s"'\`\\\\{}$*]+)`, 'gi'),
  new RegExp(`\\b(?:Bearer|Basic|Token|ApiKey)\\s+(${VALUE})`, 'gi'),
  // token = "x", "token": "x", TOKEN=x
  new RegExp(`(?<![\\w.-])(${KEY})\\\\?["']?[ \t]*[:=][ \t]*\\\\?["']?(${VALUE})`, 'gi'),
  // --token x
  new RegExp(`(?<![\\w.-])(--?${KEY})[ \t]+\\\\?["']?(${VALUE})`, 'gi'),
  // DB_PASS=x: too short a name to be sure of anywhere else.
  new RegExp(`(?<![\\w.-])(\\w{0,60}(?:_PASS|_PWD|_PW|PASSPHRASE))["']?[ \t]*[:=][ \t]*["']?(${VALUE})`, 'gi'),
];

/** The same, but certain enough to do without a digit in the value. */
const CERTAIN_SECRETS: RegExp[] = [
  new RegExp(`\\bAuthorization\\\\?["']?[ \t]*[:=][ \t]*\\\\?["']?(?:Bearer|Basic|Token|ApiKey)[ \t]+(${VALUE})`, 'gi'),
  new RegExp(`(?<![\\w.-])(--?[\\w-]{0,60}(?:api[_-]?key|token|secret|passw(?:or)?d))[ \t]+\\\\?["']?((?![.~]?/)${VALUE})`, 'gi'),
  // Tokens that are known by their form.
  /\b(sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|AKIA[0-9A-Z]{16}|xox[abprs]-[\w-]{10,}|AIza[\w-]{30,}|eyJ[\w-]{10,}\.eyJ[\w.-]{10,})/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----([^]*?)(?:-----END|$)/g,
];

/** Text is full of `token: string` and `--secrets strip`, so there a value has to look like one: with a digit, and no plain number or path. */
export const looksSecret = (value: string): boolean => value.length >= 6 && /\d/.test(value) && !/^[\d.]+$/.test(value) && !/^(?:[.~]?\/|%\w+%$)/.test(value);

/** Find the secrets in free text.  A value without a digit is only found in an address, a header, an option, a key block or a token of a known form, so a short word as a password can be missed. */
function textSecrets(text: string): { at: number; value: string }[] {
  return [...TEXT_SECRETS, ...CERTAIN_SECRETS].flatMap((pattern, i) =>
    [...text.matchAll(pattern)].flatMap((match) => {
      const value = match.at(-1)!;
      const name = match.length > 2 ? match[1]! : '';
      const isCertain = i === 0 || i === 2 || i >= TEXT_SECRETS.length;
      if (value === '' || NOT_A_SECRET_KEY.test(name) || (!isCertain && !looksSecret(value))) return [];
      return [{ at: match.index + match[0].lastIndexOf(value), value }];
    }));
}

export const findSecrets = (text: string): string[] => [...new Set(textSecrets(text).map(({ value }) => value))];

/** `text` for the screen: without the secrets it holds, and without `known` ones. */
export function redactText(text: string, known: readonly string[] = []): string {
  let result = '';
  let cursor = 0;
  for (const { at, value } of textSecrets(text).sort((a, b) => a.at - b.at)) {
    if (at < cursor) continue;
    result += text.slice(cursor, at) + MASK;
    cursor = at + value.length;
  }
  result += text.slice(cursor);
  for (const value of [...known].sort((a, b) => b.length - a.length)) if (value.length >= 8) result = result.replaceAll(value, MASK);
  return result;
}

/** The same for a file; bytes that are no text stay as they are. */
export function redactBytes(bytes: Uint8Array, known: readonly string[] = []): Uint8Array {
  const text = Buffer.from(bytes).toString('utf8');
  if (bytes.includes(0) || !Buffer.from(text, 'utf8').equals(bytes)) return bytes;
  const redacted = redactText(text, known);
  return redacted === text ? bytes : new Uint8Array(Buffer.from(redacted, 'utf8'));
}

/** The same for every string in `value`, for output as JSON. */
export function redactStrings<T>(value: T, known: readonly string[] = []): T {
  if (typeof value === 'string') return redactText(value, known) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => redactStrings(item, known)) as T;
  if (value instanceof Uint8Array) return redactBytes(value, known) as T;
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [redactText(key, known), redactStrings(child, known)])) as T;
}

const MASK = '***';
/** Any word that marks a secret, or an address with a password, for text whose structure is unknown. */
const SECRET_HINT = new RegExp(`${SECRET_VALUE_KEYS.source}|\\b(?:env|environment|http_?headers|headers)\\b|://[^\\s/@]+@`, 'i');
/** Values in a comment that look like a secret, whatever their name: `// "DB_PW": "x1..."` is an old entry of `env`. */
const secretsInComment = (comment: string): string[] => [
  ...findSecrets(comment),
  ...[...comment.matchAll(/["'\w][ \t]*[:=][ \t]*["']?([^\s"',]+)/g)].map((match) => match[1]!).filter((value) => value.length >= 8 && looksSecret(value) && /[a-z]/i.test(value)),
];
/** A comment with `name: value` in a file that holds secrets may be an old one. */
const COMMENTED_VALUE = /["'\w]\s*[:=]\s*["']?[^\s"']/;
/** Values of permission maps such as `{ "secrets/**": "deny" }`. */
const PERMISSION_VALUES = new Set(['allow', 'ask', 'deny']);

/**
 * Drop the source text that parser errors quote (TOML and YAML excerpts, JSON
 * snippets) and keep the reason and the position.
 */
export function withoutSourceText(message: string): string {
  return message
    .replace(/^(Invalid TOML document: [^\n]*)\n\n[\s\S]*$/, '$1')
    .replace(/:\n\n[\s\S]*\n *\^+\n?/, '')
    .replace(/^(Unexpected token)\b[\s\S]* is not valid JSON$/, '$1: not valid JSON')
    .replace(/^(JSON Parse error: [^"'`]*?) *["'`][\s\S]*$/, '$1') // Bun
    .replace(
      /(token in YAML \w+|Not a YAML token|includes extra characters): (?:.*(?= at line \d+, column \d+)|.*)/s,
      '$1',
    );
}

// ---------------------------------------------------------------------------
// Finding secrets in a parsed file
// ---------------------------------------------------------------------------

/** Common view of a JSON, YAML or TOML value. */
interface Tree {
  /** Identity of the underlying node; YAML aliases lead to the same node again. */
  node: object;
  children?: [key: string, child: Tree][];
  value?: unknown;
  /** The value as it is written in the file. */
  raw?: string;
  /** Replace this value with the mask. */
  hide(): void;
}

type Secrecy = 'none' | 'named' | 'all';

/** Hide every secret below `tree` and record the real values by key path. */
function hideSecrets(tree: Tree, secrets: Map<string, string>): void {
  const visited = new Map<object, Set<Secrecy>>();
  const visit = (current: Tree, keyPath: string, secrecy: Secrecy): void => {
    const states = visited.get(current.node) ?? new Set<Secrecy>();
    if (states.has(secrecy)) return;
    visited.set(current.node, states.add(secrecy));
    const { children, value } = current;
    if (children) {
      const args = isArgumentList(keyPath.split('.').at(-1)) ? children.map(([, child]) => child.value) : [];
      for (const [i, [key, child]] of children.entries()) {
        const next: Secrecy =
          secrecy === 'all' || SECRET_OBJECT_KEYS.has(key) || secretArgument(args, i) !== undefined
            ? 'all'
            : secrecy === 'named' || SECRET_VALUE_KEYS.test(key)
              ? 'named'
              : 'none';
        visit(child, keyPath === '' ? key : `${keyPath}.${key}`, next);
      }
      return;
    }
    const named = (typeof value === 'string' && !PERMISSION_VALUES.has(value)) || typeof value === 'number';
    // Escapes and line breaks can keep a secret from being found in the text later.
    const { raw } = current;
    const isBroken = typeof value === 'string' && raw !== undefined && findSecrets(value).some((secret) => !findSecrets(raw).includes(secret));
    if (isBroken || secrecy === 'all' || (secrecy === 'named' && named) || (typeof value === 'string' && secretsInUrl(value).length > 0)) {
      secrets.set(keyPath, String(value));
      current.hide();
    }
  };
  visit(tree, '', 'none');
}

// ---------------------------------------------------------------------------
// Formats
// ---------------------------------------------------------------------------

export interface MaskedText {
  text: string;
  /** Real value of each masked key, by key path. Never print the values. */
  secrets: Map<string, string>;
}

interface TextRange {
  offset: number;
  length: number;
}

/** Apply the edits that hide values, and hide the comments too if one of them mentions a secret. */
function applyMasks(text: string, edits: Edit[], comments: TextRange[]): string {
  const textOf = (c: TextRange): string => text.slice(c.offset, c.offset + c.length);
  if (!comments.some((c) => SECRET_HINT.test(textOf(c)) || (edits.length > 0 && COMMENTED_VALUE.test(textOf(c))) || secretsInComment(textOf(c)).length > 0)) return applyEdits(text, edits);
  const hidden = comments
    // The header of a YAML block scalar can hold a comment that is already gone.
    .filter((c) => !edits.some((e) => c.offset >= e.offset && c.offset < e.offset + e.length))
    .map((c) => {
      const comment = textOf(c);
      const content = comment.startsWith('#') ? `# ${MASK}` : comment.startsWith('//') ? `// ${MASK}` : `/* ${MASK} */`;
      return { ...c, content };
    });
  return applyEdits(text, [...edits, ...hidden]);
}

function jsonTree(node: JsonNode, text: string, edits: Edit[]): Tree {
  const hide = (): void => {
    edits.push({ offset: node.offset, length: node.length, content: `"${MASK}"` });
  };
  if (node.type === 'object') {
    const children = (node.children ?? []).flatMap((property): [string, Tree][] => {
      const [key, value] = property.children ?? [];
      return key && value ? [[String(key.value), jsonTree(value, text, edits)]] : [];
    });
    return { node, children, hide };
  }
  if (node.type === 'array') {
    return { node, children: (node.children ?? []).map((child, i) => [String(i), jsonTree(child, text, edits)]), hide };
  }
  return { node, value: node.value as unknown, raw: text.slice(node.offset, node.offset + node.length), hide };
}

function jsonComments(text: string): TextRange[] {
  const comments: TextRange[] = [];
  const scanner = createScanner(text, false);
  for (let kind = scanner.scan(); kind !== SyntaxKind.EOF; kind = scanner.scan()) {
    if (kind === SyntaxKind.LineCommentTrivia || kind === SyntaxKind.BlockCommentTrivia) {
      comments.push({ offset: scanner.getTokenOffset(), length: scanner.getTokenLength() });
    }
  }
  return comments;
}

function maskJson(text: string): MaskedText | undefined {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { allowTrailingComma: true });
  if (errors.length > 0 || !root) return undefined;
  const edits: Edit[] = [];
  const secrets = new Map<string, string>();
  hideSecrets(jsonTree(root, text, edits), secrets);
  return { text: applyMasks(text, edits, jsonComments(text)), secrets };
}

function yamlTree(doc: Document, source: unknown, text: string, edits: Edit[]): Tree {
  const node = isAlias(source) ? (source.resolve(doc) ?? source) : source;
  const range = isScalar(node) ? node.range : undefined;
  const tree: Tree = {
    node: typeof node === 'object' && node !== null ? node : {},
    hide: () => {
      if (!range) return;
      const [offset, end] = range;
      // The range of a block scalar includes its final line break.
      const content = text.slice(offset, end).endsWith('\n') ? `${MASK}\n` : MASK;
      if (!edits.some((e) => e.offset === offset)) edits.push({ offset, length: end - offset, content });
    },
  };
  // Children are read on demand: an alias may lead back to its own parent.
  if (isMap(node)) {
    Object.defineProperty(tree, 'children', {
      get: () =>
        node.items.map((pair) => [isScalar(pair.key) ? String(pair.key.value) : '?', yamlTree(doc, pair.value, text, edits)]),
    });
  } else if (isSeq(node)) {
    Object.defineProperty(tree, 'children', {
      get: () => node.items.map((item, i) => [String(i), yamlTree(doc, item, text, edits)]),
    });
  } else if (isScalar(node)) {
    tree.value = node.value;
    if (range) tree.raw = text.slice(range[0], range[1]);
  }
  return tree;
}

function yamlComments(text: string): TextRange[] {
  const comments: TextRange[] = [];
  let offset = 0;
  let previous = '';
  for (const token of new Lexer().lex(text)) {
    // Single control characters are markers, not source text; `\x1f` introduces a scalar.
    const isMarker = token === '\x02' || token === '\x18' || token === '\x1f';
    if (token.startsWith('#') && previous !== '\x1f') comments.push({ offset, length: token.length });
    if (!isMarker) offset += token.length;
    previous = token;
  }
  return comments;
}

function maskYaml(text: string): MaskedText | undefined {
  const docs = parseAllDocuments(text);
  const edits: Edit[] = [];
  const secrets = new Map<string, string>();
  for (const doc of docs) {
    if (doc.errors.length > 0) return undefined;
    hideSecrets(yamlTree(doc, doc.contents, text, edits), secrets);
  }
  return { text: applyMasks(text, edits, yamlComments(text)), secrets };
}

function tomlTree(value: unknown, hide: () => void): Tree {
  if (value === null || typeof value !== 'object' || value instanceof Date) return { node: {}, value, hide };
  const container = value as Record<string, unknown>;
  const children = Object.keys(container).map((key): [string, Tree] => [
    key,
    tomlTree(container[key], () => {
      container[key] = MASK;
    }),
  ]);
  return { node: container, children, hide };
}

function maskToml(text: string): MaskedText | undefined {
  try {
    const value = parseToml(text);
    const secrets = new Map<string, string>();
    hideSecrets(tomlTree(value, () => undefined), secrets);
    return { text: stringifyToml(value).trimEnd() + '\n', secrets };
  } catch {
    return undefined;
  }
}

/** Mask the YAML frontmatter of a Markdown file; the body is prose and stays as it is. */
function maskFrontmatter(text: string): MaskedText | undefined {
  const head = /^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\n)??(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text)?.[0];
  if (head === undefined) return undefined;
  const masked = maskYaml(head);
  return masked && { text: masked.text + text.slice(head.length), secrets: masked.secrets };
}

const DOTENV_LINE = /^(\s*(?:#\s*)*(?:export\s+)?([\w.-]+)\s*=\s*)(\S.*)$/;
const SECRET_ASSIGNMENT = new RegExp(`((${SECRET_VALUE_KEYS.source}[\\w.-]*)["']?\\s*[:=]\\s*)([^\\s{[(].*)$`, 'i');

/** Mask the value of `KEY=value` and `key: value` lines in scripts and other plain text; a value in quotes can go on over several lines. */
function maskLines(text: string, assignment: RegExp): MaskedText {
  const secrets = new Map<string, string>();
  let open: { key: string; quote: string; isComment: boolean } | undefined;
  const isClosed = (line: string, quote: string): boolean => line.replace(/\\./g, '').includes(quote);
  const lines = text.split('\n').map((full) => {
    const line = full.replace(/\r$/, '');
    const end = full.slice(line.length);
    // A commented value ends with the comment at the latest.
    if (open?.isComment && !/^\s*#/.test(line)) open = undefined;
    if (open) {
      secrets.set(open.key, `${secrets.get(open.key) ?? ''}\n${line}`);
      if (isClosed(line, open.quote)) open = undefined;
      return MASK + end;
    }
    const match = assignment.exec(line);
    const value = match?.at(-1);
    if (!match || value === undefined) return full;
    const [quote = ''] = /^["']/.exec(value) ?? [];
    if (quote !== '' && !isClosed(value.slice(1), quote)) open = { key: match[2]!, quote, isComment: /^\s*#/.test(line) };
    secrets.set(match[2]!, value);
    return line.slice(0, line.length - value.length) + MASK + end;
  });
  return { text: lines.join('\n'), secrets };
}

/** Values in the comments of a config file that look like a secret, whatever their name. */
export function commentedSecrets(format: 'json' | 'toml' | 'yaml', text: string): string[] {
  const comments =
    format === 'toml'
      ? [...text.matchAll(/^[^"'\n]*?(#.*)$/gm)].map((match) => match[1]!)
      : (format === 'json' ? jsonComments(text) : yamlComments(text)).map((c) => text.slice(c.offset, c.offset + c.length));
  return comments.flatMap(secretsInComment);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

type Masker = (text: string) => MaskedText | undefined;

function maskerFor(filePath: string, merge: PlannedFile['merge']): Masker {
  const name = filePath.slice(filePath.lastIndexOf('/') + 1).toLowerCase();
  if (merge === 'json' || /\.(json|jsonc|json5)$/.test(name)) return maskJson;
  if (merge === 'toml' || name.endsWith('.toml')) return maskToml;
  if (merge === 'yaml' || /\.ya?ml$/.test(name)) return maskYaml;
  const plain: Masker = /\.(md|mdc|markdown)$/.test(name)
    ? (text) => ({ text, secrets: new Map() })
    : (text) => maskLines(text, /(^|\.)env(\.|$)/.test(name) ? DOTENV_LINE : SECRET_ASSIGNMENT);
  return (text) => (/^\uFEFF?---[ \t]*\r?\n/.test(text) ? maskFrontmatter(text) : plain(text));
}

export interface MaskedPair {
  before: string;
  after: string;
  /** Keys present on both sides whose masked values differ. */
  changedSecrets: string[];
}

/**
 * Mask both versions of a file for a diff.  Returns undefined when a version
 * cannot be parsed and may hold secrets, so nothing of it can be shown.
 */
export function maskPair(
  filePath: string,
  merge: PlannedFile['merge'],
  before: string,
  after: string,
): MaskedPair | undefined {
  const mask = maskerFor(filePath, merge);
  const sides = [before, after].map((text): MaskedText | undefined => {
    if (text.trim() === '') return { text, secrets: new Map() };
    const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
    const masked = mask(text.slice(bom.length));
    if (masked) return { ...masked, text: bom + masked.text };
    return SECRET_HINT.test(text) || secretsInComment(text).length > 0 ? undefined : { text, secrets: new Map() };
  });
  const [left, right] = sides;
  if (!left || !right) return undefined;

  // Nothing to hide on either side: show the files exactly as they are.
  const isClean = (text: string, masked: string): boolean => !SECRET_HINT.test(text) && redactText(masked) === text;
  if (left.secrets.size + right.secrets.size === 0 && isClean(before, left.text) && isClean(after, right.text)) {
    return { before, after, changedSecrets: [] };
  }
  // The same secret may be repeated outside the keys we know (an argument, a comment).
  const parts = (value: string): string[] => [value, ...secretsInUrl(value), secretArgument([value], 0) ?? '', value.replace(/^\w+\s+/, '')];
  const repeated = [...new Set([...left.secrets.values(), ...right.secrets.values()].flatMap(parts))]
    .filter((value) => value.length >= 8)
    .sort((a, b) => b.length - a.length);
  const scrub = (text: string): string => redactText(text, repeated);
  const changedSecrets = [...left.secrets].flatMap(([key, value]) => {
    const other = right.secrets.get(key);
    return other !== undefined && other !== value ? [key] : [];
  });
  return { before: scrub(left.text), after: scrub(right.text), changedSecrets };
}
