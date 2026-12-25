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
  if (!/^\w+:\/\//.test(url)) return [];
  const query = [...url.matchAll(/[?&]([^=&#]+)=([^&#]*)/g)].flatMap(([, key = '', value = '']) => (SECRET_VALUE_KEYS.test(key) ? [value] : []));
  const [, password] = /^\w+:\/\/[^/@\s]*:([^/@\s]+)@/.exec(url) ?? [];
  return [...query, ...(password === undefined ? [] : [password])].filter((value) => value !== '');
}

/** Lists of command line arguments. */
export const isArgumentList = (key: string | undefined): boolean => key === 'args' || key === 'command';

const MASK = '***';
/** Any word that marks a secret, for text whose structure is unknown. */
const SECRET_HINT = new RegExp(`${SECRET_VALUE_KEYS.source}|\\b(?:env|environment|http_?headers|headers)\\b`, 'i');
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
    if (secrecy === 'all' || (secrecy === 'named' && named) || (typeof value === 'string' && secretsInUrl(value).length > 0)) {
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
  if (!comments.some((c) => SECRET_HINT.test(textOf(c)))) return applyEdits(text, edits);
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

function jsonTree(node: JsonNode, edits: Edit[]): Tree {
  const hide = (): void => {
    edits.push({ offset: node.offset, length: node.length, content: `"${MASK}"` });
  };
  if (node.type === 'object') {
    const children = (node.children ?? []).flatMap((property): [string, Tree][] => {
      const [key, value] = property.children ?? [];
      return key && value ? [[String(key.value), jsonTree(value, edits)]] : [];
    });
    return { node, children, hide };
  }
  if (node.type === 'array') {
    return { node, children: (node.children ?? []).map((child, i) => [String(i), jsonTree(child, edits)]), hide };
  }
  return { node, value: node.value as unknown, hide };
}

function maskJson(text: string): MaskedText | undefined {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { allowTrailingComma: true });
  if (errors.length > 0 || !root) return undefined;
  const edits: Edit[] = [];
  const secrets = new Map<string, string>();
  hideSecrets(jsonTree(root, edits), secrets);
  const comments: TextRange[] = [];
  const scanner = createScanner(text, false);
  for (let kind = scanner.scan(); kind !== SyntaxKind.EOF; kind = scanner.scan()) {
    if (kind === SyntaxKind.LineCommentTrivia || kind === SyntaxKind.BlockCommentTrivia) {
      comments.push({ offset: scanner.getTokenOffset(), length: scanner.getTokenLength() });
    }
  }
  return { text: applyMasks(text, edits, comments), secrets };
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
  }
  return tree;
}

function maskYaml(text: string): MaskedText | undefined {
  const docs = parseAllDocuments(text);
  const edits: Edit[] = [];
  const secrets = new Map<string, string>();
  for (const doc of docs) {
    if (doc.errors.length > 0) return undefined;
    hideSecrets(yamlTree(doc, doc.contents, text, edits), secrets);
  }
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
  return { text: applyMasks(text, edits, comments), secrets };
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

const DOTENV_LINE = /^(\s*(?:export\s+)?([\w.-]+)\s*=\s*)(\S.*)$/;
const SECRET_ASSIGNMENT = new RegExp(`((${SECRET_VALUE_KEYS.source}[\\w.-]*)["']?\\s*[:=]\\s*)([^\\s{[(].*)$`, 'i');

/** Mask the value of `KEY=value` and `key: value` lines in scripts and other plain text. */
function maskLines(text: string, assignment: RegExp): MaskedText {
  const secrets = new Map<string, string>();
  const lines = text.split('\n').map((line) => {
    const match = assignment.exec(line);
    const value = match?.at(-1);
    if (!match || value === undefined) return line;
    secrets.set(match[2]!, value);
    return line.slice(0, line.length - value.length) + MASK;
  });
  return { text: lines.join('\n'), secrets };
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
    return mask(text) ?? (SECRET_HINT.test(text) ? undefined : { text, secrets: new Map() });
  });
  const [left, right] = sides;
  if (!left || !right) return undefined;

  // Nothing to hide on either side: show the files exactly as they are.
  if (left.secrets.size + right.secrets.size === 0 && !SECRET_HINT.test(before) && !SECRET_HINT.test(after)) {
    return { before, after, changedSecrets: [] };
  }
  // The same secret may be repeated outside the keys we know (an argument, a comment).
  const parts = (value: string): string[] => [value, ...secretsInUrl(value), secretArgument([value], 0) ?? '', value.replace(/^\w+\s+/, '')];
  const repeated = [...new Set([...left.secrets.values(), ...right.secrets.values()].flatMap(parts))]
    .filter((value) => value.length >= 8)
    .sort((a, b) => b.length - a.length);
  const scrub = (text: string): string => repeated.reduce((result, value) => result.replaceAll(value, MASK), text);
  const changedSecrets = [...left.secrets].flatMap(([key, value]) => {
    const other = right.secrets.get(key);
    return other !== undefined && other !== value ? [key] : [];
  });
  return { before: scrub(left.text), after: scrub(right.text), changedSecrets };
}
