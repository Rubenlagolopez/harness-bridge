/**
 * Permission rules between harnesses.
 *
 * A canonical rule is `tool(pattern)`, and between harnesses the pattern is a
 * glob over the whole command, path or URL; `git push *` also covers the bare
 * `git push`.  Adapters read rules in the spelling of their harness, which can
 * mean something else: Codex, Gemini CLI, Cursor and Devin rules are prefixes,
 * Zed rules are regular expressions.  `portablePermissions` translates them before
 * another harness's `plan` sees them.
 *
 * What a conversion must never do:
 *  - let an `allow` rule cover more than it did, or
 *  - keep an `allow` rule when the `ask` or `deny` rule that limited it is gone.
 * Such rules are left out, with a warning.  `ask` and `deny` rules may cover
 * more; when they cover less, the warning says that protection is weakened.
 */

import { formatRuleString, parseRuleString, splitMcpCanonical } from '../ir/tools.js';
import type { Bundle, Diagnostic, HarnessId, Permissions, PlanOptions } from '../ir/types.js';
import { diag, normalizeMcpPart, permissionDropDiagnostic, type PermissionEffect } from './common.js';

export const EFFECTS = ['allow', 'ask', 'deny'] as const satisfies readonly PermissionEffect[];
export const WEAKENED = 'weakens protection';

// ---------------------------------------------------------------------------
// Command patterns
// ---------------------------------------------------------------------------

export type CommandPattern =
  /** `git push *`: the command, with or without arguments. */
  | { kind: 'prefix'; text: string }
  /** `git push  *`: only with more than one space, a tab or a line break before the arguments. */
  | { kind: 'spaced'; text: string; space: string }
  /** `git push`: this command and nothing else. */
  | { kind: 'exact'; text: string }
  /** `npm run test*`: every command that starts with the text, also in the middle of a word. */
  | { kind: 'start'; text: string }
  | { kind: 'glob' };

export function commandPattern(specifier: string): CommandPattern {
  if (!/[*?]/.test(specifier)) return { kind: 'exact', text: specifier };
  const [, start = '', space] = /^([^*?]*?[^*?\s])(\s+)?\*$/.exec(specifier) ?? [];
  if (start === '') return { kind: 'glob' };
  if (space === undefined) return { kind: 'start', text: start };
  return space === ' ' ? { kind: 'prefix', text: start } : { kind: 'spaced', text: start, space };
}

/** White space that a harness which compares words, or trims, would take for one space. */
export const hasOddSpaces = (command: string): boolean => /^\s|\s$|\s\s|[^\S ]/.test(command);

/**
 * The prefix to write to a harness whose command rules match every command
 * that starts with some words.  Undefined when the rule has to be left out;
 * everything that changes meaning is reported either way.
 */
export function commandPrefix(
  effect: PermissionEffect,
  rule: string,
  specifier: string,
  target: string,
  diagnostics: Diagnostic[],
): string | undefined {
  const pattern = commandPattern(specifier);
  if (pattern.kind === 'glob') {
    diagnostics.push(
      permissionDropDiagnostic(effect, rule, `Permission rule '${rule}' (${effect}): ${target} rules are command prefixes and cannot express this pattern; dropped`),
    );
    return undefined;
  }
  if (pattern.kind === 'spaced' && effect === 'allow') {
    diagnostics.push(widened(rule, `${target} rules are command prefixes, so it would also allow '${pattern.text}' followed by one space`));
    return undefined;
  }
  if (pattern.kind === 'exact' && effect === 'allow') {
    diagnostics.push(widened(rule, `${target} rules are command prefixes, so it would also allow '${pattern.text}' with any further arguments`));
    return undefined;
  }
  const text = `Permission rule '${rule}' (${effect}) written as the ${target} command prefix '${pattern.text}'`;
  // `git  *` is a part of the prefix; what has a tab or a line break after the command is not.
  if ((pattern.kind === 'start' || (pattern.kind === 'spaced' && !pattern.space.startsWith(' '))) && effect !== 'allow') {
    const what = pattern.kind === 'start' ? 'whole words' : 'the command with one space after it';
    diagnostics.push(
      diag('warn', 'lossy', 'permissions', `${text}, which only matches ${what}; this ${WEAKENED}`, rule, 'pattern'),
    );
  } else {
    const wider = pattern.kind === 'exact' ? ', which also covers further arguments' : pattern.kind === 'spaced' ? ', which also covers it with one space' : '';
    diagnostics.push(diag('warn', 'approximated', 'permissions', `${text}${wider}`, rule));
  }
  return pattern.text;
}

/** Report an `allow` rule that is left out because the target would allow more with it. */
export const widened = (rule: string, why: string): Diagnostic =>
  permissionDropDiagnostic('allow', rule, `Permission rule '${rule}' (allow) left out: ${why}`);

/**
 * For a pattern the target cannot hold: an `allow` rule is left out, `ask` and
 * `deny` rules go on without the pattern and cover more.  True to go on.
 */
export function withoutPattern(effect: PermissionEffect, rule: string, target: string, diagnostics: Diagnostic[]): boolean {
  const { tool, specifier } = parseRuleString(rule);
  if (effect === 'allow') {
    diagnostics.push(widened(rule, `${target} has no patterns for this tool, so it would allow every use of '${tool}'`));
    return false;
  }
  const message = `Permission rule '${rule}' (${effect}) written without '(${specifier ?? ''})', because ${target} has no patterns for this tool; it now covers every use of '${tool}'`;
  diagnostics.push(diag('warn', 'lossy', 'permissions', message, rule, 'specifier'));
  return true;
}

// ---------------------------------------------------------------------------
// Web addresses
// ---------------------------------------------------------------------------

/** The host of a `domain:example.com` pattern, which also covers its subdomains. */
export const domainOf = (specifier: string): string | undefined => /^domain:([a-z0-9.-]+)$/i.exec(specifier)?.[1]?.toLowerCase();

/** The host of a URL glob that covers one whole site: `https://example.com/*`, but not `https://example.com*`. */
export const siteOf = (specifier: string): string | undefined => /^https?:\/\/([a-z0-9.-]+)\/\*{1,2}$/i.exec(specifier)?.[1]?.toLowerCase();

/** A URL, or the start of one, that means the same as a glob and as a URLPattern. */
export const isUrlPrefix = (specifier: string): boolean => /^https?:\/\/[a-z0-9.-]+(?::\d+)?\/[^*?{}()[\]:+\\]*\*?$/i.test(specifier);

/** The pattern of a WebFetch rule for a harness that only documents `domain:<host>`; undefined to leave the rule out. */
export function domainPattern(effect: PermissionEffect, rule: string, target: string, diagnostics: Diagnostic[]): string | undefined {
  const specifier = parseRuleString(rule).specifier ?? '';
  if (specifier.startsWith('domain:')) return specifier;
  const site = siteOf(specifier);
  if (site === undefined || effect === 'allow') {
    const why = `${target} only has domain patterns for web addresses`;
    diagnostics.push(
      site === undefined
        ? permissionDropDiagnostic(effect, rule, `Permission rule '${rule}' (${effect}): ${why}; dropped`)
        : widened(rule, `${why}, and 'domain:${site}' would also allow its subdomains`),
    );
    return undefined;
  }
  diagnostics.push(diag('warn', 'approximated', 'permissions', `Permission rule '${rule}' (${effect}) written as 'domain:${site}', which also covers subdomains`, rule));
  return `domain:${site}`;
}

/**
 * URL globs (whole-text match, `*` also crosses `/`) for a `domain:` pattern.
 * Subdomains cannot be allowed safely: `https://*.example.com/*` also matches
 * `https://evil.org/x.example.com/`.
 */
export function urlGlobs(effect: PermissionEffect, rule: string, target: string, diagnostics: Diagnostic[]): string[] {
  const specifier = parseRuleString(rule).specifier ?? '*';
  const domain = domainOf(specifier);
  if (domain === undefined) {
    if (!specifier.startsWith('domain:')) return [specifier];
    diagnostics.push(permissionDropDiagnostic(effect, rule, `Permission rule '${rule}' (${effect}): this domain pattern has no equivalent as a ${target} URL pattern; dropped`));
    return [];
  }
  const [globs, note] = effect === 'allow' ? [[`https://${domain}`, `https://${domain}/*`], 'without its subdomains'] : [[`*${domain}*`], `which covers every address with it in lower case; one in upper case gets through, which ${WEAKENED}`];
  diagnostics.push(diag('warn', 'approximated', 'permissions', `Permission rule '${rule}' (${effect}) written as ${globs.map((g) => `'${g}'`).join(', ')}, ${note}`, rule));
  return globs;
}

// ---------------------------------------------------------------------------
// From the source's spelling to globs
// ---------------------------------------------------------------------------

/** Tools whose patterns are paths, where only `**` crosses directories. */
const PATH_TOOLS = new Set(['read', 'edit', 'write', 'grep', 'glob', 'list', 'notebook']);

/**
 * Globs that match what an (unanchored) Zed regular expression matches, or
 * undefined when it uses more than literals, `.*`, `\s` and one group of
 * alternatives.  `\s+` becomes one space for `allow` and `*` for the others, so
 * the result errs on the safe side.
 *
 * An `allow` rule for commands is only converted when the globs allow nothing
 * more.  `.` stops at a line break and `*` does not, so that `^npm run .*$`
 * would let a second command in; `npm run *` is also the bare `npm run`, which
 * `^npm run ` is not; and `python*` is also `python3`, unlike `^python\b`.
 */
export function globsFromRegex(regex: string, tool: string, effect: PermissionEffect): string[] | undefined {
  const any = PATH_TOOLS.has(tool) ? '**' : '*';
  const [flags = ''] = /^\(\?[is]+\)/.exec(regex) ?? [];
  const body = regex.slice(flags.length);
  const isStrict = effect === 'allow' && tool === 'bash';
  const dotIsAny = !isStrict || flags.includes('s');
  // `(?s)^git push( .*)?$` is exactly `git push *`.
  const [, command] = /^(\^.*[^\\])\((?:\?:)?(?: |\\s)\.\*\)\?\$$/s.exec(body) ?? [];
  if (tool === 'bash' && command !== undefined && dotIsAny) return globsFromRegex(`${command}$`, tool, effect)?.map((glob) => `${glob} *`);
  const group = /^((?:[^()\\]|\\.)*)\((?:\?:)?((?:[^()\\]|\\.)*)\)((?:[^()\\]|\\.)*)$/s.exec(body);
  const variants = group ? (group[2]!.match(/(?:[^\\|]|\\.)+|(?<=\||^)(?=\||$)/gs) ?? ['']).map((option) => group[1]! + option + group[3]!) : [body];
  const globs: string[] = [];
  for (const variant of variants) {
    let glob = '';
    const open = variant.startsWith('^') ? variant.slice(1) : `.*${variant}`;
    const isWhole = /(?:^|[^\\])(?:\\\\)*\$$/.test(open);
    const rest = isWhole ? open.slice(0, -1) : `${open}.*`;
    for (let i = 0; i < rest.length; ) {
      const [token = ''] = /^(?:\\.|.)[*+?]?/s.exec(rest.slice(i)) ?? [];
      i += token.length;
      // Before the match and, without a `$`, after it there can be anything.
      const isLast = !isWhole && /^(?:\.\*)*$/.test(rest.slice(i));
      if (token === '.*') {
        if (!dotIsAny && !isLast && !(glob === '' && !variant.startsWith('^'))) return undefined;
        glob += any;
      }
      else if (/^\\s[*+]?$/.test(token)) glob += effect === 'allow' ? ' ' : any;
      else if (token === '\\b' && (effect !== 'allow' || i === rest.length)) glob += '';
      else if (token === '\\b' && isStrict && isLast && /\w$/.test(glob)) glob += ' ';
      else if (/^\\[^A-Za-z0-9]$/.test(token)) glob += token[1]!;
      else if (/^[^\\^$.|?*+()[\]{}]$/.test(token)) glob += token;
      else return undefined;
      // A literal star cannot be told from a wildcard afterwards.
      if (token === '\\*' || token === '\\?') return undefined;
    }
    // Without the word break, `.*` or a space in front of the end is one more character than the bare command.
    if (isStrict && / \*+$/.test(glob) && !/\\b(?:\.\*)?$/.test(variant)) return undefined;
    globs.push(glob.replace(any === '*' ? /\*{2,}/g : /\*{3,}/g, any));
  }
  return globs;
}

/**
 * OpenCode wildcards also cross `/`, path globs only do so with `**`:
 * `*.env` -> `**\/*.env`, `secrets/*` -> `secrets/**`, `src/foo*` -> `src/foo*` and `src/foo*\/**`.
 */
function pathGlobs(pattern: string): string[] | undefined {
  const parts = pattern.replace(/\*+/g, '*').split('/');
  const crossing = parts.map((part, i) => {
    if (part === '*') return i === parts.length - 1 ? '**' : '**/*';
    return part.startsWith('*') && !part.slice(1).includes('*') ? `**/${part}` : part;
  });
  const isPlain = (part: string): boolean => !part.includes('*') || part.startsWith('**');
  if (crossing.every(isPlain)) return [crossing.join('/')];
  const last = parts.at(-1)!;
  if (!crossing.slice(0, -1).every(isPlain) || last.indexOf('*') !== last.length - 1) return undefined;
  const glob = crossing.join('/');
  return [glob, `${glob}/**`];
}

/** The same for `ask` and `deny`, where nothing may be missed: `?` can be a `/` in OpenCode, so that is one more rule. */
function allPathGlobs(pattern: string): string[] | undefined {
  const marks = pattern.split('?').length - 1;
  if (marks > 3) return undefined;
  const variants = pattern.split('?').reduce<string[]>((starts, part, i) => (i === 0 ? [part] : starts.flatMap((start) => [`${start}?${part}`, `${start}/${part}`])), []);
  const globs = variants.map(pathGlobs);
  return globs.some((list) => list === undefined) ? undefined : globs.flatMap((list) => list!);
}

/** `**\/foo` in a target whose `*\/foo` does not match `foo` itself: one more rule for that. */
export const withoutDirectories = (glob: string): string[] => (/(?:^|\/)\*\*\/[^*]/.test(glob) ? [glob, glob.replace(/(^|\/)\*\*\//g, '$1')] : [glob]);

/**
 * The reverse, for a target whose `*` crosses `/`.  Undefined when an `allow`
 * rule has to be left out, because its `*` was limited to one directory.
 */
export function crossingGlob(effect: PermissionEffect, rule: string, target: string, diagnostics: Diagnostic[]): string | undefined {
  const { tool, specifier = '*' } = parseRuleString(rule);
  if (specifier === '*') return specifier;
  const pattern = specifier.replace(/^(?:\.\/)+/, '');
  const rewritten = (glob: string): string => {
    if (glob !== specifier) {
      diagnostics.push(diag('info', 'approximated', 'permissions', `Permission rule '${rule}' (${effect}) written as '${tool}(${glob})', the ${target} spelling`, rule));
    }
    return glob;
  };
  // Without the `/`, so that `**\/.env` also covers `.env` itself.
  if (effect !== 'allow') return rewritten(pattern.replace(/(^|\/)\*\*\//g, '$1*').replace(/\*+/g, '*'));
  // `**\/*.ts` is the same as `*.ts` there, but `**\/foo*` would also match `foo/x`.
  const limited = pattern.replace(/\*\*\/\*[^/*?]*$/, '').replace(/\*\*(?:\/|$)/g, '');
  if (!/[*?]/.test(limited)) return rewritten(pattern.replace(/(^|\/)\*\*\/(?=\*)/g, '$1'));
  diagnostics.push(widened(rule, `in ${target} '*' also matches subdirectories`));
  return undefined;
}

/** Harnesses whose command rules are prefixes. */
const PREFIX_SOURCES = new Set<HarnessId>(['codex', 'gemini-cli', 'cursor', 'windsurf']);

/** In a prefix `*` and `?` are ordinary characters; `npm:run*` of Cursor is no prefix. */
function isStarInPrefix(source: HarnessId, rule: string): boolean {
  const { tool, specifier = '' } = parseRuleString(rule);
  return PREFIX_SOURCES.has(source) && tool === 'bash' && /[*?]/.test(specifier) && !(source === 'cursor' && /^[^\s:]+:./.test(specifier));
}

/** What `rule` of a bundle means as canonical globs; undefined when that cannot be said. */
export function portableRule({ source, mcpServers }: Bundle, effect: PermissionEffect, rule: string): string[] | undefined {
  const { tool, specifier } = parseRuleString(rule);
  if (source === 'claude-code' && /^mcp__/.test(tool) && specifier === undefined) {
    // `mcp__github` is every tool of a server and `mcp__*` every tool of every server.
    const part = tool.slice(5);
    const name = mcpServers.find((server) => server.name === part || normalizeMcpPart(server.name) === part)?.name ?? part;
    if (!part.includes('*')) return [`mcp:${name}:*`];
    if (part === '*' || effect !== 'allow') return ['mcp:*:*'];
    // `mcp__git*` allows the servers of that name, and no harness has a pattern for them.
    const start = /^([^*]+)\*$/.exec(part)?.[1];
    const matching = start === undefined ? [] : mcpServers.filter((server) => normalizeMcpPart(server.name).startsWith(start));
    return matching.length > 0 ? matching.map((server) => `mcp:${server.name}:*`) : undefined;
  }
  // Claude Code: what must not be read must not be edited either (claude-code.md:852).
  if (source === 'claude-code' && tool === 'read' && effect === 'deny') {
    const pattern = specifier === '*' || specifier === '**' ? undefined : specifier;
    return [formatRuleString('read', pattern), formatRuleString('edit', pattern)];
  }
  // `*` as the whole pattern says the same as no pattern.
  const isWhole = specifier === undefined || specifier === '*' || specifier === '**';
  // Devin's `Write(path)` is about every change to a file; canonical `write` is only about writing whole files.
  if (source === 'windsurf' && tool === 'write' && effect !== 'allow') return ['write', 'edit'].map((name) => formatRuleString(name, isWhole ? undefined : specifier));
  if (specifier === undefined || splitMcpCanonical(tool)) return [rule];
  // Devin's `Read(*)` is about the files of one folder; as a rule for the whole tool it would allow all of them.
  if (source === 'windsurf' && effect === 'allow' && specifier === '*' && PATH_TOOLS.has(tool)) return undefined;
  // In a prefix `*` is an ordinary character; as a wildcard it would allow more, and alone it would allow everything.
  if (effect === 'allow' && isStarInPrefix(source, rule)) return undefined;
  if (isWhole) return [tool];
  // `Any(rm *)` in Grok, `"*": { "rm *": ... }` in OpenCode: no other harness has a pattern for all tools at once.
  if (tool === '*') return undefined;
  const withPattern = (pattern: string): string => formatRuleString(tool, pattern);
  if (source === 'zed') return globsFromRegex(specifier, tool, effect)?.map(withPattern);
  // Grok patterns name a host: `WebFetch(docs.github.com)`.
  // Nothing is said about subdomains, so an `allow` rule is for the host alone.
  if (source === 'grok' && tool === 'webfetch' && !specifier.includes('://')) {
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/i.test(specifier)) return undefined;
    return [withPattern(effect === 'allow' ? `https://${specifier}/*` : `domain:${specifier}`)];
  }
  // Devin takes a URLPattern, whose `*` in the host stays in the host; as a glob it would reach into the path.
  // Without a path it is about every path.
  if (source === 'windsurf' && tool === 'webfetch' && effect !== 'allow' && /^https?:\/\/[a-z0-9.*-]+(?::\d+)?$/i.test(specifier)) {
    return [withPattern(specifier), withPattern(`${specifier}/*`)];
  }
  if (source === 'windsurf' && tool === 'webfetch' && !isUrlPrefix(specifier)) {
    if (effect === 'allow' ? !specifier.startsWith('domain:') : /[{}()\\]|\/:|:[a-z_]+\b(?!:?\/\/)/i.test(specifier.replace(/^domain:/, ''))) return undefined;
  }
  // Anything but a domain matches nothing in Claude Code.
  if (source === 'claude-code' && tool === 'webfetch' && effect === 'allow' && !specifier.startsWith('domain:')) return undefined;
  if (source === 'opencode' && PATH_TOOLS.has(tool)) return (effect === 'allow' ? pathGlobs(specifier) : allPathGlobs(specifier))?.map(withPattern) ?? (effect === 'allow' ? [rule] : undefined);
  if (tool !== 'bash') return [rule];
  // Older Claude Code spelling of a trailing ` *`.
  if (source === 'claude-code' && /[^:]:\*$/.test(specifier)) return [withPattern(`${specifier.slice(0, -2)} *`)];
  if (source === 'cursor') {
    // `npm:install*`: a command and a glob for its arguments (cursor.md:508).
    const [, base, args] = /^([^\s:]+):(.+)$/s.exec(specifier) ?? [];
    if (base !== undefined) return [withPattern(`${base} ${args}`)];
  }
  return [PREFIX_SOURCES.has(source) && !specifier.endsWith('*') ? withPattern(`${specifier} *`) : rule];
}

// ---------------------------------------------------------------------------
// Rules that depend on each other
// ---------------------------------------------------------------------------

/** True when some text matches both globs. */
function globsOverlap(a: string, b: string): boolean {
  // reachable[j]: the part of `a` read so far and b[0..j) can match the same text.
  const [x, y] = [a, b].map((glob) => [...glob.replace(/\*+/g, '*')]) as [string[], string[]];
  const wild = (char: string | undefined): boolean => char === '*';
  let row = y.map((_, j) => j === 0 || y.slice(0, j).every(wild));
  row.push(y.every(wild));
  for (const char of x) {
    const next: boolean[] = [wild(char) && row[0]!];
    for (let j = 1; j <= y.length; j += 1) {
      const other = y[j - 1]!;
      const same = char === other || char === '?' || other === '?';
      next.push(wild(char) || wild(other) ? row[j]! || next[j - 1]! || row[j - 1]! : same && row[j - 1]!);
    }
    row = next;
  }
  return row[y.length]!;
}

const withBareCommand = (pattern: string): string[] => (pattern.endsWith(' *') ? [pattern, pattern.slice(0, -2)] : [pattern]);

/** True when some use of a tool is covered by both rules.  Errs on the side of yes. */
export function rulesOverlap(first: string, second: string): boolean {
  const [a, b] = [parseRuleString(first), parseRuleString(second)];
  const group = (tool: string): string => (tool === 'edit' ? 'write' : tool);
  if (!globsOverlap(group(a.tool), group(b.tool))) return false;
  if (a.specifier === undefined || b.specifier === undefined || group(a.tool) !== group(b.tool)) return true;
  if (a.tool === 'bash') return withBareCommand(a.specifier).some((x) => withBareCommand(b.specifier!).some((y) => globsOverlap(x, y)));
  const domains = [a, b].map(({ specifier }) => /^domain:(.+)$/.exec(specifier!)?.[1]?.toLowerCase());
  if (domains[0] !== undefined && domains[1] !== undefined) {
    const [x, y] = [`.${domains[0]}`, `.${domains[1]}`];
    return x.includes('*') || y.includes('*') || x.endsWith(y) || y.endsWith(x);
  }
  if (domains.some((domain) => domain !== undefined)) return true;
  if (!PATH_TOOLS.has(a.tool)) return globsOverlap(a.specifier, b.specifier);
  // `.env` may mean one file or that name in every directory, and `/x` the project or the file system root.
  const path = (specifier: string): string => specifier.replace(/^(?:\.?\/)+/, '');
  const [x, y] = [path(a.specifier), path(b.specifier)];
  return [x, `*/${x}`].some((p) => [y, `*/${y}`].some((q) => globsOverlap(p, q)));
}

export interface PortablePermissions {
  bundle: Bundle;
  /** What this step reports; the plan reports the rest. */
  diagnostics: Diagnostic[];
  /** Rule as handed to the target -> rule as it is in the source, for the diagnostics of the plan. */
  origins: ReadonlyMap<string, string>;
}

/** Harnesses where a rule without a pattern is only the default, which rules with a pattern override. */
export const BROAD_RULES_ARE_DEFAULTS = new Set<HarnessId>(['opencode', 'zed']);

/** Harnesses with separate permissions for editing a file and for writing a whole one. */
const SEPARATE_WRITE = new Set<HarnessId>(['gemini-cli', 'zed']);

/** Harnesses with a documented rule for the tools of every MCP server. */
const ANY_MCP_TOOL = new Set<HarnessId>(['claude-code', 'gemini-cli', 'windsurf']);

/** 0 for `*`, 1 for a whole tool, 2 with a pattern; also with `*`, which is how a Zed pattern that matches everything arrives here. */
export function specificity(rule: string): number {
  const { tool, specifier } = parseRuleString(rule);
  return specifier !== undefined ? 2 : tool === '*' ? 0 : 1;
}

/** True when, in the source, `limit` (ask or deny) wins over `allow` where both match. */
const limits = (source: HarnessId, limit: string, allow: string): boolean =>
  rulesOverlap(allow, limit) && !(BROAD_RULES_ARE_DEFAULTS.has(source) && specificity(limit) < specificity(allow));

/** For two overlapping rules: true unless `ask` is clearly the more specific one. */
function isBroader(ask: string, allow: string): boolean {
  const literal = (rule: string): number => rule.replace(/\W+$/, '').length;
  return specificity(ask) < specificity(allow) || (specificity(ask) === specificity(allow) && literal(ask) <= literal(allow));
}

/** True when the glob `broad` matches everything that the glob `narrow` matches; `*` and `?` cross every character. */
function globCovers(broad: string, narrow: string): boolean {
  // `*?`, `?*` and `*?*` are the same.
  const [a, b] = [broad, narrow].map((glob) => glob.replace(/[*?]{2,}/g, (run) => run.replaceAll('*', '') + (run.includes('*') ? '*' : ''))) as [string, string];
  // Wildcards of `narrow` as private characters: only `*` takes its `*`.
  const source = a.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^]*').replace(/\?/g, '[^\uE000]');
  return new RegExp(`^${source}$`).test(b.replaceAll('*', '\uE000').replaceAll('?', '\uE001'));
}

/** The same for OpenCode patterns, where `git *` is also the bare `git`. */
export const patternCovers = (broad: string, narrow: string): boolean =>
  withBareCommand(narrow).every((text) => withBareCommand(broad).some((pattern) => globCovers(pattern, text)));

/** Rules that never apply, because one with another effect further down in the file covers them (the last match wins). */
function overruledRules(ordered: NonNullable<Permissions['ordered']>): Set<string> {
  const covers = (broad: string, rule: string): boolean => {
    const [a, b] = [parseRuleString(broad), parseRuleString(rule)];
    return globCovers(a.tool, b.tool) && patternCovers(a.specifier ?? '*', b.specifier ?? '*');
  };
  const isOverruled = ({ effect, rule }: { effect: PermissionEffect; rule: string }, i: number): boolean =>
    ordered.slice(i + 1).some((later) => later.effect !== effect && covers(later.rule, rule));
  const key = ({ effect, rule }: { effect: PermissionEffect; rule: string }): string => `${effect} ${rule}`;
  const alive = new Set(ordered.filter((entry, i) => !isOverruled(entry, i)).map(key));
  return new Set(ordered.map(key).filter((entry) => !alive.has(entry)));
}

type Plan = (bundle: Bundle, opts: PlanOptions) => { diagnostics: Diagnostic[] };

/**
 * Prepare the permission rules of `bundle` for another harness: translate
 * them, and leave out `allow` rules that a lost `ask` or `deny` rule used to
 * limit.  Whether the target loses a rule is found out by planning it alone.
 */
export function portablePermissions(targetId: HarnessId, bundle: Bundle, opts: PlanOptions, plan: Plan): PortablePermissions {
  const origins = new Map<string, string>();
  if (!bundle.permissions || bundle.source === targetId) return { bundle, diagnostics: [], origins };
  const diagnostics: Diagnostic[] = [];
  const permissions: Permissions = { allow: [], ask: [], deny: [] };
  const unread = [...(bundle.permissions.unread ?? [])];
  const overruled = overruledRules(bundle.permissions.ordered ?? []);
  for (const effect of EFFECTS) {
    for (const rule of bundle.permissions[effect]) {
      if (overruled.has(`${effect} ${rule}`)) {
        diagnostics.push(diag('info', 'dropped', 'permissions', `Permission rule '${rule}' (${effect}) left out: a later rule in ${bundle.source} always wins over it`, rule));
        continue;
      }
      let portable = portableRule(bundle, effect, rule);
      if (targetId === 'opencode' && effect === 'allow' && PATH_TOOLS.has(parseRuleString(rule).tool)) {
        portable = portable?.flatMap((path) => withoutDirectories(parseRuleString(path).specifier ?? '').map((glob) => (glob === '' ? path : formatRuleString(parseRuleString(path).tool, glob))));
      }
      if (!portable && bundle.source === 'zed' && effect === 'allow' && globsFromRegex(parseRuleString(rule).specifier ?? '', parseRuleString(rule).tool, 'ask')) {
        diagnostics.push(widened(rule, "as a glob it would also allow a second command after a line break, the command without arguments, or a longer word; a pattern like '(?s)^git push( .*)?$' can be converted"));
        continue;
      }
      if (!portable && effect === 'allow' && isStarInPrefix(bundle.source, rule)) {
        const { specifier = '' } = parseRuleString(rule);
        const command = specifier.replace(/\s*\*+$/, '');
        const advice = command === '' ? 'it matches no usual command' : `if you mean every argument, write '${command}' there`;
        diagnostics.push(widened(rule, `${bundle.source} rules are command prefixes, in which '*' is an ordinary character; ${advice}`));
        continue;
      }
      if (!portable) {
        diagnostics.push(
          permissionDropDiagnostic(effect, rule, `Permission rule '${rule}' (${effect}): this ${bundle.source} pattern has no equivalent as a glob; dropped`),
        );
        if (effect !== 'allow') unread.push(parseRuleString(rule).tool);
        continue;
      }
      permissions[effect].push(...portable);
      if (portable.length === 1 && portable[0] === rule) continue;
      for (const translated of portable) origins.set(translated, rule);
      const hasPattern = bundle.source === 'zed' && portable[0] !== parseRuleString(rule).tool;
      // Zed ignores case unless told otherwise.
      const isWeaker = hasPattern && effect !== 'allow';
      // Codex compares words, whatever is between them.
      const needsOneSpace = bundle.source === 'codex' && effect !== 'allow' && /^bash\(.*\s/s.test(rule);
      const note = isWeaker
        ? `; ${targetId} may tell upper from lower case, which ${WEAKENED} for commands and files in other case`
        : needsOneSpace
          ? `; ${targetId} may only match it with one space between the words, which ${WEAKENED} for commands written with more`
          : '';
      diagnostics.push(diag(note === '' ? 'info' : 'warn', 'approximated', 'permissions', `Permission rule '${rule}' (${effect}) read as ${portable.map((p) => `'${p}'`).join(', ')}${note}`, rule));
    }
  }

  permissions.allow = permissions.allow.filter((allow) => {
    const tool = unread.find((rule) => rulesOverlap(allow, rule));
    if (tool === undefined) return true;
    diagnostics.push(widened(origins.get(allow) ?? allow, `an 'ask' or 'deny' rule for '${tool}' that may limit it could not be converted`));
    return false;
  });

  // `mcp:*:*` in a harness that has no name for "every MCP tool" would be a rule for nothing.
  if (!ANY_MCP_TOOL.has(targetId)) {
    for (const effect of EFFECTS) {
      permissions[effect] = permissions[effect].filter((rule) => {
        if (rule !== 'mcp:*:*') return true;
        const name = origins.get(rule) ?? rule;
        diagnostics.push(permissionDropDiagnostic(effect, name, `Permission rule '${name}' (${effect}): ${targetId} has no rule for the tools of every MCP server; dropped`));
        if (effect === 'allow') return false;
        permissions.allow = permissions.allow.filter((allow) => {
          if (!rulesOverlap(allow, rule)) return true;
          diagnostics.push(widened(origins.get(allow) ?? allow, `${targetId} cannot express '${name}' (${effect}), which limits it`));
          return false;
        });
        return false;
      });
    }
  }

  if (SEPARATE_WRITE.has(targetId) && !SEPARATE_WRITE.has(bundle.source)) {
    for (const effect of ['ask', 'deny'] as const) {
      for (const rule of [...permissions[effect]]) {
        const { tool, specifier } = parseRuleString(rule);
        const write = formatRuleString('write', specifier);
        if (tool !== 'edit' || permissions[effect].includes(write)) continue;
        permissions[effect].push(write);
        const name = origins.get(rule) ?? rule;
        origins.set(write, name);
        diagnostics.push(diag('info', 'approximated', 'permissions', `Permission rule '${name}' (${effect}) also written for the tool that writes whole files, which ${targetId} controls separately`, name));
      }
    }
  }

  const alone: Bundle = { ...bundle, instructions: [], rules: [], skills: [], commands: [], agents: [], hooks: [], extra: undefined, diagnostics: [] };
  const isLost = (effect: 'ask' | 'deny', rule: string): boolean =>
    plan({ ...alone, permissions: { allow: [], ask: [], deny: [], [effect]: [rule] } }, { ...opts, kinds: ['permissions'] }).diagnostics.some(
      (d) => d.kind === 'permissions' && d.item === rule && d.message.includes(WEAKENED),
    );
  const lost = (['ask', 'deny'] as const).flatMap((effect) =>
    permissions[effect].filter((rule) => permissions.allow.some((allow) => limits(bundle.source, rule, allow)) && isLost(effect, rule)).map((rule) => ({ effect, rule })),
  );
  permissions.allow = permissions.allow.filter((allow) => {
    const limit = lost.find(({ rule }) => limits(bundle.source, rule, allow));
    if (!limit) return true;
    const name = origins.get(limit.rule) ?? limit.rule;
    diagnostics.push(widened(origins.get(allow) ?? allow, `${targetId} cannot fully express '${name}' (${limit.effect}), which limits it`));
    return false;
  });

  if (targetId === 'windsurf') {
    // Specific Exec and MCP `allow` rules are exceptions to a broader `ask` there (windsurf.md:388).
    permissions.allow = permissions.allow.filter((allow) => {
      const winner = permissions.ask.find((ask) => limits(bundle.source, ask, allow) && isBroader(ask, allow));
      if (winner === undefined) return true;
      diagnostics.push(widened(origins.get(allow) ?? allow, `it would be an exception to '${origins.get(winner) ?? winner}' (ask) in Devin`));
      return false;
    });
  }

  if (BROAD_RULES_ARE_DEFAULTS.has(targetId)) {
    // There a broad `deny` would become a default that these rules override.  From
    // a source with such defaults, that is only so for a Zed pattern that matches everything.
    const always = BROAD_RULES_ARE_DEFAULTS.has(bundle.source) ? 'pattern' : 'tool';
    const key = (tool: string): string => (targetId === 'opencode' && tool === 'write' ? 'edit' : tool);
    const winsOver = (stronger: PermissionEffect, effect: PermissionEffect): void => {
      permissions[effect] = permissions[effect].filter((rule) => {
        const winner = permissions[stronger].find((other) => {
          const { tool, specifier } = parseRuleString(other);
          return (always === 'tool' ? specifier === undefined : /^\*+$/.test(specifier ?? '')) && (tool === '*' || key(tool) === key(parseRuleString(rule).tool));
        });
        if (winner === undefined || (winner === rule && always === 'tool')) return true;
        diagnostics.push(
          diag('info', 'dropped', 'permissions', `Permission rule '${origins.get(rule) ?? rule}' (${effect}) left out: '${winner}' (${stronger}) always wins over it`, origins.get(rule) ?? rule),
        );
        return false;
      });
    };
    winsOver('deny', 'ask');
    winsOver('deny', 'allow');
    winsOver('ask', 'allow');
  }
  return { bundle: { ...bundle, permissions }, diagnostics, origins };
}
