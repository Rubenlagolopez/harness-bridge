/**
 * Canonical placeholder tokens and per-harness codecs (spec section 4).
 *
 * Canonical form:
 *   {{ARGS}}         all arguments
 *   {{ARG:n}}        positional argument, 1-based
 *   {{SHELL:cmd}}    inline shell output
 *   {{FILE:path}}    file inclusion
 *   {{INPUT:name}}   named prompt input
 *
 * Codecs swap between canonical form and a harness's native syntax.  Text
 * inside ordinary fenced code blocks is never rewritten (it is prose/code,
 * not a live placeholder); shell-injection fences (```! in Claude Code) are
 * treated as shell placeholders.
 */

export type CanonicalPlaceholder =
  | { type: 'args'; raw: string }
  | { type: 'arg'; index: number; raw: string }
  | { type: 'shell'; command: string; raw: string }
  | { type: 'file'; path: string; raw: string }
  | { type: 'input'; name: string; raw: string };

export interface PlaceholderDiagnostic {
  code: 'lossy' | 'dropped';
  message: string;
}

export type PlaceholderTokenType = CanonicalPlaceholder['type'];

/** Which canonical placeholder token types a harness actually substitutes per artifact kind. */
export interface PlaceholderKindSupport {
  skills: readonly PlaceholderTokenType[];
  commands: readonly PlaceholderTokenType[];
}

export interface PlaceholderCodec {
  id: string;
  /**
   * Declares the placeholder tokens each artifact kind supports.  Adapters must
   * keep this accurate: anything not listed is rendered as a readable fallback
   * with a `lossy` diagnostic instead of silently keeping a dead token.
   */
  supports: PlaceholderKindSupport;
  /** Convert harness-native placeholders to canonical tokens. */
  toCanonical(text: string): string;
  /** Convert canonical tokens to harness-native placeholders (or a readable fallback). */
  fromCanonical(text: string): { text: string; diagnostics: PlaceholderDiagnostic[] };
}

export function codecSupportsPlaceholder(
  codec: PlaceholderCodec,
  kind: keyof PlaceholderKindSupport,
  tokenType: PlaceholderTokenType,
): boolean {
  return codec.supports[kind].includes(tokenType);
}

const CANONICAL_TOKEN_RE = /\{\{(?:ARGS|ARG:(\d+)|SHELL:([\s\S]*?)|FILE:([^}]+?)|INPUT:([^}]+?))\}\}/g;

export interface CanonicalMatch {
  start: number;
  end: number;
  token: CanonicalPlaceholder;
}

/** Find all canonical placeholder tokens in `text`. */
export function findCanonicalPlaceholders(text: string): CanonicalMatch[] {
  const matches: CanonicalMatch[] = [];
  const re = new RegExp(CANONICAL_TOKEN_RE.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    let token: CanonicalPlaceholder;
    if (m[0] === '{{ARGS}}') {
      token = { type: 'args', raw: m[0] };
    } else if (m[1] !== undefined) {
      token = { type: 'arg', index: Number(m[1]), raw: m[0] };
    } else if (m[2] !== undefined) {
      token = { type: 'shell', command: m[2], raw: m[0] };
    } else if (m[3] !== undefined) {
      token = { type: 'file', path: m[3], raw: m[0] };
    } else if (m[4] !== undefined) {
      token = { type: 'input', name: m[4], raw: m[0] };
    } else {
      continue;
    }
    matches.push({ start: m.index, end: m.index + m[0].length, token });
  }
  return matches;
}

export function hasCanonicalPlaceholders(text: string): boolean {
  return findCanonicalPlaceholders(text).length > 0;
}

/** Replace every canonical placeholder using `replacer`. */
export function replaceCanonicalPlaceholders(
  text: string,
  replacer: (token: CanonicalPlaceholder) => string,
): string {
  const matches = findCanonicalPlaceholders(text);
  if (matches.length === 0) return text;
  let out = '';
  let cursor = 0;
  for (const m of matches) {
    out += text.slice(cursor, m.start) + replacer(m.token);
    cursor = m.end;
  }
  out += text.slice(cursor);
  return out;
}

/** Human-readable fallback when a target harness has no equivalent token. */
export function placeholderFallback(token: CanonicalPlaceholder): string {
  switch (token.type) {
    case 'args':
      return "the user's arguments";
    case 'arg':
      return `argument ${token.index}`;
    case 'shell':
      return `the output of \`${token.command}\``;
    case 'file':
      return `the contents of \`${token.path}\``;
    case 'input':
      return `the ${token.name} input`;
  }
}

// ---------------------------------------------------------------------------
// Markdown fence helpers
// ---------------------------------------------------------------------------

const FENCE_OPEN_RE = /^(\s*)(`{3,}|~{3,})(.*)$/;

/**
 * Apply `transform` to chunks outside fenced code blocks, preserving fences
 * verbatim.  If `shellFence` is provided, a fence whose info string starts
 * with `!` is collected and passed to it instead (Claude ```! blocks).
 */
export function mapOutsideFences(
  text: string,
  transform: (chunk: string) => string,
  shellFence?: (command: string) => string,
): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let chunk: string[] = [];
  const flush = () => {
    if (chunk.length > 0) {
      out.push(transform(chunk.join('\n')));
      chunk = [];
    }
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    const open = FENCE_OPEN_RE.exec(line);
    if (open) {
      const marker = open[2] ?? '```';
      const info = (open[3] ?? '').trim();
      const fenceChar = marker[0] ?? '`';
      const fenceLen = marker.length;
      const closeRe = new RegExp(`^\\s*${fenceChar === '`' ? '`' : '~'}{${fenceLen},}\\s*$`);
      // find closing fence
      let j = i + 1;
      const inner: string[] = [];
      while (j < lines.length && !closeRe.test(lines[j] ?? '')) {
        inner.push(lines[j] ?? '');
        j += 1;
      }
      if (shellFence && info.startsWith('!')) {
        flush();
        out.push(shellFence(inner.join('\n')));
        i = j < lines.length ? j + 1 : j;
        continue;
      }
      // ordinary fenced block: preserve verbatim
      flush();
      const blockLines = [line, ...inner];
      if (j < lines.length) blockLines.push(lines[j] ?? '');
      out.push(blockLines.join('\n'));
      i = j < lines.length ? j + 1 : j;
      continue;
    }
    chunk.push(line);
    i += 1;
  }
  flush();
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Shared dollar-placeholder scanning helpers
// ---------------------------------------------------------------------------

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

function countPrecedingBackslashes(text: string, index: number): number {
  let n = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) n += 1;
  return n;
}

export interface DollarTokenMatch {
  consumed: number;
  replacement: string;
}

/**
 * Scan `$`-prefixed placeholders outside fenced blocks, respecting:
 *  - backslash escapes (`\$ARGUMENTS` stays literal; `\\$1` is unescaped),
 *  - word boundaries (`foo$ARGUMENTS` / `x$1` stay literal),
 *  - adjacent tokens (`$1$2` both convert because the second `$` immediately
 *    follows the previous token).
 */
export function scanDollarPlaceholders(
  text: string,
  resolve: (text: string, index: number) => DollarTokenMatch | undefined,
  handleDoubleDollar = false,
): string {
  let out = '';
  let i = 0;
  let prevTokenEnd = -1;
  while (i < text.length) {
    const ch = text[i]!;
    if (handleDoubleDollar && ch === '$' && text[i + 1] === '$') {
      out += '$';
      i += 2;
      prevTokenEnd = i;
      continue;
    }
    if (ch === '$') {
      const escaped = countPrecedingBackslashes(text, i) % 2 === 1;
      const prev = i > 0 ? text[i - 1] : undefined;
      const adjacent = i === prevTokenEnd;
      if (!escaped && (!isWordChar(prev) || adjacent)) {
        const match = resolve(text, i);
        if (match) {
          out += match.replacement;
          i += match.consumed;
          prevTokenEnd = i;
          continue;
        }
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** Apply `transformText` to text segments outside inline `` !`cmd` `` shell tokens. */
export function mapOutsideInlineShell(
  chunk: string,
  shellToken: (command: string) => string,
  transformText: (text: string) => string,
): string {
  const re = /(^|\s)!`([^`\n]+)`/g;
  let out = '';
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(chunk)) !== null) {
    const pre = m[1] ?? '';
    out += transformText(chunk.slice(last, m.index)) + pre + shellToken(m[2] ?? '');
    last = m.index + m[0].length;
  }
  out += transformText(chunk.slice(last));
  return out;
}

// ---------------------------------------------------------------------------
// Claude Code codec
// ---------------------------------------------------------------------------

function claudeTransformText(chunk: string): string {
  const withDollars = scanDollarPlaceholders(chunk, (text, index) => {
    const rest = text.slice(index);
    let m = /^\$ARGUMENTS\[(\d+)\](?!\w)/.exec(rest);
    if (m) {
      return { consumed: m[0].length, replacement: `{{ARG:${Number(m[1]) + 1}}}` };
    }
    m = /^\$ARGUMENTS(?!\w)/.exec(rest);
    if (m) return { consumed: m[0].length, replacement: '{{ARGS}}' };
    m = /^\$(\d+)(?!\w)/.exec(rest);
    if (m) {
      return { consumed: m[0].length, replacement: `{{ARG:${Number(m[1]) + 1}}}` };
    }
    return undefined;
  });
  // @path file references (at line start or after whitespace). Avoid emails and @mentions.
  return withDollars.replace(/(^|\s)@([A-Za-z0-9._~/-]+)/g, (m, pre: string, path: string) => {
    const trailing = /[.,;:!?]+$/.exec(path);
    const punct = trailing ? trailing[0] : '';
    const clean = path.slice(0, path.length - punct.length);
    if (!/[./~]/.test(clean)) return m;
    return `${pre}{{FILE:${clean}}}${punct}`;
  });
}

export const claudeCodePlaceholders: PlaceholderCodec = {
  id: 'claude-code',
  supports: { skills: ['args', 'arg', 'shell', 'file'], commands: ['args', 'arg', 'shell', 'file'] },
  toCanonical(text: string): string {
    return mapOutsideFences(
      text,
      (chunk) => mapOutsideInlineShell(chunk, (cmd) => `{{SHELL:${cmd}}}`, claudeTransformText),
      (cmd) => `{{SHELL:${cmd}}}`,
    );
  },
  fromCanonical(text: string): { text: string; diagnostics: PlaceholderDiagnostic[] } {
    const diagnostics: PlaceholderDiagnostic[] = [];
    const out = replaceCanonicalPlaceholders(text, (token) => {
      switch (token.type) {
        case 'args':
          return '$ARGUMENTS';
        case 'arg':
          return `$ARGUMENTS[${Math.max(0, token.index - 1)}]`;
        case 'shell': {
          if (token.command.includes('`') || token.command.includes('\n')) {
            return '```!\n' + token.command + '\n```';
          }
          return `!\`${token.command}\``;
        }
        case 'file':
          return `@${token.path}`;
        case 'input':
          diagnostics.push({
            code: 'lossy',
            message: `Claude Code has no named input placeholder for {{INPUT:${token.name}}}; replaced with readable text`,
          });
          return placeholderFallback(token);
      }
    });
    return { text: out, diagnostics };
  },
};

// ---------------------------------------------------------------------------
// OpenCode codec
// ---------------------------------------------------------------------------

function openCodeTransformText(chunk: string): string {
  // @path is NOT expanded in OpenCode stored templates; leave it literal.
  return scanDollarPlaceholders(chunk, (text, index) => {
    const rest = text.slice(index);
    let m = /^\$ARGUMENTS(?!\w)/.exec(rest);
    if (m) return { consumed: m[0].length, replacement: '{{ARGS}}' };
    // OpenCode positional args are 1-based: $1 = first.
    m = /^\$(\d+)(?!\w)/.exec(rest);
    if (m) return { consumed: m[0].length, replacement: `{{ARG:${Number(m[1])}}}` };
    return undefined;
  });
}

export const openCodePlaceholders: PlaceholderCodec = {
  id: 'opencode',
  supports: { skills: [], commands: ['args', 'arg', 'shell'] },
  toCanonical(text: string): string {
    return mapOutsideFences(text, (chunk) =>
      mapOutsideInlineShell(chunk, (cmd) => `{{SHELL:${cmd}}}`, openCodeTransformText),
    );
  },
  fromCanonical(text: string): { text: string; diagnostics: PlaceholderDiagnostic[] } {
    const diagnostics: PlaceholderDiagnostic[] = [];
    const out = replaceCanonicalPlaceholders(text, (token) => {
      switch (token.type) {
        case 'args':
          return '$ARGUMENTS';
        case 'arg':
          return `$${token.index}`;
        case 'shell': {
          if (token.command.includes('`') || token.command.includes('\n')) {
            const fence = token.command.includes('`') ? '````' : '```';
            return fence + '\n' + token.command + '\n' + fence;
          }
          return `!\`${token.command}\``;
        }
        case 'file':
          diagnostics.push({
            code: 'lossy',
            message: `OpenCode commands do not expand @path file references ({{FILE:${token.path}}} replaced with readable text)`,
          });
          return placeholderFallback(token);
        case 'input':
          diagnostics.push({
            code: 'lossy',
            message: `OpenCode has no named prompt input placeholder for {{INPUT:${token.name}}}; replaced with readable text`,
          });
          return placeholderFallback(token);
      }
    });
    return { text: out, diagnostics };
  },
};

// ---------------------------------------------------------------------------
// agents-md codec (plain AGENTS.md / Agent Skills: no substitution syntax)
// ---------------------------------------------------------------------------

/** OpenCode skills do not expand any placeholder tokens (only commands do). */
export const openCodeSkillPlaceholders: PlaceholderCodec = {
  id: 'opencode-skill',
  supports: { skills: [], commands: [] },
  toCanonical(text: string): string {
    return text;
  },
  fromCanonical(text: string): { text: string; diagnostics: PlaceholderDiagnostic[] } {
    const diagnostics: PlaceholderDiagnostic[] = [];
    const out = replaceCanonicalPlaceholders(text, (token) => {
      diagnostics.push({
        code: 'lossy',
        message: `OpenCode skills have no placeholder substitution syntax (placeholders only expand in commands); ${token.raw} replaced with readable text`,
      });
      return placeholderFallback(token);
    });
    return { text: out, diagnostics };
  },
};

export const agentsMdPlaceholders: PlaceholderCodec = {
  id: 'agents-md',
  supports: { skills: [], commands: [] },
  toCanonical(text: string): string {
    return text;
  },
  fromCanonical(text: string): { text: string; diagnostics: PlaceholderDiagnostic[] } {
    const diagnostics: PlaceholderDiagnostic[] = [];
    const out = replaceCanonicalPlaceholders(text, (token) => {
      diagnostics.push({
        code: 'lossy',
        message: `Plain AGENTS.md / Agent Skills files have no placeholder substitution syntax; ${token.raw} replaced with readable text`,
      });
      return placeholderFallback(token);
    });
    return { text: out, diagnostics };
  },
};

export const PLACEHOLDER_CODECS: Record<string, PlaceholderCodec> = {
  'claude-code': claudeCodePlaceholders,
  opencode: openCodePlaceholders,
  'agents-md': agentsMdPlaceholders,
};

export function getPlaceholderCodec(harnessId: string): PlaceholderCodec | undefined {
  return PLACEHOLDER_CODECS[harnessId];
}

/** Register a codec for a new adapter (see docs/ADAPTER_GUIDE.md). */
export function registerPlaceholderCodec(harnessId: string, codec: PlaceholderCodec): void {
  PLACEHOLDER_CODECS[harnessId] = codec;
}
