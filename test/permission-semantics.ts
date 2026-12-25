/**
 * What the permission files of each harness decide, written from
 * docs/research-final/ and independent of the adapters.  The permission tests
 * compare the decision of the source files with that of the converted ones.
 *
 * Where the research leaves room, the reading here is the one that is worse for
 * a conversion: ties between rules go to `allow`.
 */

import { parse as parseToml } from 'smol-toml';
import { parseJsonc, type HarnessId } from '../src/index.js';

export type Decision = 'allow' | 'ask' | 'deny' | 'default';
export interface Use {
  tool: 'bash' | 'read' | 'edit' | 'write' | 'grep' | 'webfetch' | 'websearch' | 'mcp';
  /** Command, relative path, URL, query, or `server:tool`. */
  value: string;
}
export type Files = Map<string, string>;

export const RANK: Record<Decision, number> = { allow: 0, default: 1, ask: 2, deny: 3 };

/** Editing and writing a file are one permission in most harnesses: both can put anything in it. */
export const sourceDecision = (source: (u: Use) => Decision, u: Use): Decision => {
  if (u.tool !== 'edit' && u.tool !== 'write') return source(u);
  const both = (['edit', 'write'] as const).map((tool) => source({ ...u, tool }));
  return both.sort((a, b) => RANK[a] - RANK[b])[0]!;
};
type Matcher = (use: Use) => boolean;

const escape = (text: string): string => text.replace(/[.+^${}()|[\]\\?*]/g, '\\$&');

/** `*` and `?`; for paths `*` stays in a directory. */
function glob(pattern: string, value: string, isPath = false): boolean {
  const source = pattern
    .split(/(\*+\/?|\?)/)
    .map((part) => {
      if (part === '?') return '[^]';
      if (!part.startsWith('*')) return escape(part);
      if (!isPath) return part.endsWith('/') ? '[^]*/' : '[^]*';
      if (part === '**/') return '(?:[^]*/)?';
      if (part === '**') return '[^]*';
      return part.endsWith('/') ? '[^/]*/' : '[^/]*';
    })
    .join('');
  return new RegExp(`^${source}$`).test(value);
}
const path = (value: string): string => value.replace(/^\.\//, '');
/** `git push *` also covers `git push` (opencode.md:699). */
const command = (pattern: string, value: string): boolean => glob(pattern, value) || (pattern.endsWith(' *') && glob(pattern.slice(0, -2), value));
const startsWithWords = (prefix: string, value: string): boolean => value === prefix || value.startsWith(`${prefix} `);

function host(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}
const inDomain = (domain: string, url: string): boolean => {
  const name = host(url);
  return name === domain || name?.endsWith(`.${domain}`) === true;
};

/** `Fetch(...)` takes a URLPattern (windsurf.md:388): a `*` in the host stays in the host. */
function urlPattern(pattern: string, url: string): boolean {
  if (pattern === '*') return true;
  const [, scheme, name, rest] = /^([a-z]+):\/\/([^/]*)(\/.*)?$/s.exec(pattern) ?? [];
  const parts = /^([a-z]+):\/\/([^/?#]*)(.*)$/s.exec(url);
  return scheme !== undefined && parts !== null && scheme === parts[1] && glob(name!, parts[2]!) && glob(rest ?? '*', parts[3]! || '/');
}

const split = (rule: string): [tool: string, pattern?: string] => {
  const [, tool, pattern] = /^([^(]+)(?:\((.*)\))?$/s.exec(rule)!;
  return pattern === undefined ? [tool!] : [tool!, pattern];
};

/** deny > ask > allow over three lists of rules. */
const byStrictness = (lists: Partial<Record<'allow' | 'ask' | 'deny', string[]>>, matcher: (rule: string) => Matcher) => (use: Use): Decision =>
  (['deny', 'ask', 'allow'] as const).find((effect) => (lists[effect] ?? []).some((rule) => matcher(rule)(use))) ?? 'default';

const claudeRule = (rule: string): Matcher => {
  const [tool, pattern] = split(rule);
  return (use) => {
    // `mcp__github` is the whole server (claude-code.md:514, 656).
    if (tool.startsWith('mcp__')) return use.tool === 'mcp' && pattern === undefined && (glob(tool.slice(5), use.value.replace(':', '__')) || use.value.startsWith(`${tool.slice(5)}:`));
    const names: Partial<Record<string, Use['tool'][]>> = {
      Bash: ['bash'], Read: ['read'], Edit: ['edit', 'write'], Write: ['write'], Grep: ['grep'], WebFetch: ['webfetch'], WebSearch: ['websearch'],
    };
    if (tool !== '*' && !names[tool]?.includes(use.tool)) return false;
    if (pattern === undefined || pattern === '*') return true;
    if (tool === 'Bash') return command(pattern.replace(/:\*$/, ' *'), use.value);
    if (tool === 'WebFetch') return pattern.startsWith('domain:') && inDomain(pattern.slice(7), use.value);
    if (tool === 'WebSearch') return false; // takes no pattern (claude-code.md:852)
    return glob(path(pattern), path(use.value), true);
  };
};

/** A read deny also blocks edits (claude-code.md:852). */
const claude = (lists: { allow?: string[]; ask?: string[]; deny?: string[] }) => {
  const deny = lists.deny ?? [];
  return byStrictness({ ...lists, deny: [...deny, ...deny.filter((rule) => /^Read\b/.test(rule)).map((rule) => rule.replace('Read', 'Edit'))] }, claudeRule);
};

const grokRule = (rule: string): Matcher => {
  const [tool, pattern] = split(rule);
  if (tool === 'Any') return (use) => pattern === undefined || (use.tool === 'bash' ? command(pattern, use.value) : glob(pattern, use.value));
  if (!/^(?:Bash|Edit|Read|Grep|WebFetch|WebSearch|MCPTool)$/.test(tool)) return () => false; // not a token of the research
  if (tool === 'MCPTool') return (use) => use.tool === 'mcp' && glob(pattern ?? '*', use.value.replace(':', '__'));
  // Not documented; a plain host is the only form in the research.
  if (tool === 'WebFetch' && pattern !== undefined) return (use) => use.tool === 'webfetch' && host(use.value) === pattern;
  // The `:*` of Claude Code is not documented for Grok.
  if (tool === 'Bash' && pattern?.endsWith(':*')) return (use) => use.tool === 'bash' && glob(pattern, use.value);
  return claudeRule(rule);
};

const devinRule = (rule: string): Matcher => {
  const [tool, pattern] = split(rule);
  return (use) => {
    if (tool.startsWith('mcp__')) return use.tool === 'mcp' && glob(tool.slice(5), use.value.replace(':', '__'));
    if (tool === 'Exec') return use.tool === 'bash' && startsWithWords(pattern!, use.value);
    if (tool === 'Read') return use.tool === 'read' && glob(path(pattern!), path(use.value), true);
    if (tool === 'Write') return ['edit', 'write'].includes(use.tool) && glob(path(pattern!), path(use.value), true);
    if (tool === 'Fetch') return use.tool === 'webfetch' && (pattern!.startsWith('domain:') ? inDomain(pattern!.slice(7), use.value) : urlPattern(pattern!, use.value));
    const names: Partial<Record<string, Use['tool'][]>> = { exec: ['bash'], read: ['read'], edit: ['edit', 'write'], grep: ['grep'], websearch: ['websearch'], web_search: ['websearch'] };
    return names[tool]?.includes(use.tool) === true;
  };
};

/** As the others, but a specific `Exec` or MCP `allow` is an exception to a broader `ask` (windsurf.md:388). */
function devin(lists: { allow?: string[]; ask?: string[]; deny?: string[] }) {
  const strict = byStrictness(lists, devinRule);
  const length = (rules: string[] | undefined, use: Use): number =>
    Math.max(-1, ...(rules ?? []).filter((rule) => devinRule(rule)(use)).map((rule) => (rule.includes('(') || rule.startsWith('mcp__') ? rule.replace(/\W+$/, '').length : 0)));
  return (use: Use): Decision => {
    const decision = strict(use);
    const isException = decision === 'ask' && (use.tool === 'bash' || use.tool === 'mcp') && length(lists.allow, use) > length(lists.ask, use);
    return isException ? 'allow' : decision;
  };
}

/** Ordered rules, the last match wins (opencode.md:687). */
function opencode(config: { permission?: unknown; permissions?: { action: string; resource: string; effect: Decision }[] }) {
  const v1 = typeof config.permission === 'string' ? { '*': config.permission } : ((config.permission ?? {}) as Record<string, string | Record<string, string>>);
  const rules =
    config.permissions ??
    Object.entries(v1).flatMap(([action, value]) =>
      Object.entries(typeof value === 'string' ? { '*': value } : value).map(([resource, effect]) => ({ action, resource, effect: effect as Decision })));
  const actions: Record<Use['tool'], string[]> = {
    bash: ['bash', 'shell'], read: ['read'], edit: ['edit'], write: ['edit'], grep: ['grep'], webfetch: ['webfetch'], websearch: ['websearch'], mcp: [],
  };
  return (use: Use): Decision => {
    const names = use.tool === 'mcp' ? [use.value.replace(':', '_')] : actions[use.tool];
    const value = use.tool === 'mcp' ? '*' : path(use.value);
    const found = rules.filter((rule) => names.some((name) => glob(rule.action, name)) && (rule.resource === '*' || command(rule.resource, value)));
    return found.at(-1)?.effect ?? 'default';
  };
}

/** Every matching prefix counts and the strictest decision wins (codex.md:153). */
function codex(rules: string) {
  const parsed = [...rules.matchAll(/pattern = (\[.*\]),\n\s*decision = "(\w+)"/g)].map(([, pattern, decision]) => ({
    words: JSON.parse(pattern!) as string[],
    effect: { allow: 'allow', prompt: 'ask', forbidden: 'deny' }[decision!] as Decision,
  }));
  return (use: Use): Decision => {
    if (use.tool !== 'bash') return 'default';
    // With a line break the script is no plain list of words any more (codex.md:158).
    if (use.value.includes('\n')) return 'default';
    const words = (use.value.match(/"[^"]*"|\S+/g) ?? []).map((word) => word.replace(/^"(.*)"$/, '$1'));
    const found = parsed.filter((rule) => rule.words.every((word, i) => word === words[i])).map((rule) => rule.effect);
    return (['deny', 'ask', 'allow'] as const).find((effect) => found.includes(effect)) ?? 'default';
  };
}

/** The highest priority wins (gemini-cli.md:425); nothing is said about ties. */
function gemini(policies: string) {
  const rules = (parseToml(policies) as { rule?: Record<string, unknown>[] }).rule ?? [];
  const tools: Record<Use['tool'], string> = {
    bash: 'run_shell_command', read: 'read_file', edit: 'replace', write: 'write_file', grep: 'grep_search', webfetch: 'web_fetch', websearch: 'google_web_search', mcp: '',
  };
  return (use: Use): Decision => {
    const name = use.tool === 'mcp' ? `mcp_${use.value.replace(':', '_')}` : tools[use.tool];
    const found = rules.filter((rule) => glob(String(rule.toolName), name) && (rule.commandPrefix === undefined || startsWithWords(String(rule.commandPrefix), use.value)));
    const top = Math.max(...found.map((rule) => Number(rule.priority ?? 0)));
    const decisions = found.filter((rule) => Number(rule.priority ?? 0) === top).map((rule) => rule.decision);
    return decisions.includes('allow') ? 'allow' : decisions.includes('ask_user') ? 'ask' : decisions.includes('deny') ? 'deny' : 'default';
  };
}

/** Allow lists only (cursor.md:507-508). */
function cursor(config: { mcpAllowlist?: string[]; terminalAllowlist?: string[] }) {
  return (use: Use): Decision => {
    if (use.tool === 'mcp') return config.mcpAllowlist?.some((entry) => glob(entry.toLowerCase(), use.value.toLowerCase())) ? 'allow' : 'default';
    if (use.tool !== 'bash') return 'default';
    const allowed = config.terminalAllowlist?.some((entry) => {
      const [, base, args] = /^([^\s:]+):(.+)$/s.exec(entry) ?? [];
      return base === undefined ? startsWithWords(entry, use.value) : use.value.startsWith(`${base} `) && glob(args!, use.value.slice(base.length + 1));
    });
    return allowed ? 'allow' : 'default';
  };
}

interface ZedTool {
  default?: string;
  always_allow?: { pattern: string; case_sensitive?: boolean }[];
  always_confirm?: { pattern: string; case_sensitive?: boolean }[];
  always_deny?: { pattern: string; case_sensitive?: boolean }[];
}
/** always_deny > always_confirm > always_allow > default of the tool > global default (zed.md:321). */
function zed(config: { default?: string; tools?: Record<string, ZedTool> }) {
  const keys: Partial<Record<Use['tool'], string>> = { bash: 'terminal', edit: 'edit_file', write: 'write_file', webfetch: 'fetch', websearch: 'search_web' };
  const defaults: Record<string, Decision> = { allow: 'allow', confirm: 'ask', deny: 'deny' };
  const matches = (rules: ZedTool['always_deny'], value: string): boolean =>
    (rules ?? []).some(({ pattern, case_sensitive }) => {
      const dotAll = pattern.startsWith('(?s)');
      return new RegExp(dotAll ? pattern.slice(4) : pattern, `${dotAll ? 's' : ''}${case_sensitive ? '' : 'i'}`).test(value);
    });
  return (use: Use): Decision => {
    // Tools without a key follow only the global default.
    const entry = config.tools?.[use.tool === 'mcp' ? `mcp:${use.value}` : (keys[use.tool] ?? '')] ?? {};
    const value = use.tool === 'mcp' ? '' : use.value;
    if (matches(entry.always_deny, value)) return 'deny';
    if (matches(entry.always_confirm, value)) return 'ask';
    if (matches(entry.always_allow, value)) return 'allow';
    return defaults[entry.default ?? config.default ?? ''] ?? 'default';
  };
}

/** The decision function of a harness's files. */
export function decide(id: HarnessId, files: Files): (use: Use) => Decision {
  const text = (name: string): string => files.get(name) ?? '';
  const json = <T>(name: string): T => (parseJsonc(text(name) || '{}').value ?? {}) as T;
  type Lists = { allow?: string[]; ask?: string[]; deny?: string[] };
  switch (id) {
    case 'claude-code':
      return claude(json<{ permissions?: Lists }>('.claude/settings.json').permissions ?? {});
    case 'windsurf':
      return devin(json<{ permissions?: Lists }>('.devin/config.json').permissions ?? {});
    case 'grok':
      return byStrictness((parseToml(text('.grok/config.toml')) as { permission?: Lists }).permission ?? {}, grokRule);
    case 'opencode':
      return opencode(json('opencode.json'));
    case 'codex':
      return codex(text('.codex/rules/harness-bridge.rules'));
    case 'gemini-cli':
      return gemini(text('.gemini/policies/harness-bridge.toml'));
    case 'cursor':
      return cursor(json('.cursor/permissions.json'));
    case 'zed':
      return zed(json<{ agent?: { tool_permissions?: Parameters<typeof zed>[0] } }>('.zed/settings.json').agent?.tool_permissions ?? {});
    default:
      return () => 'default';
  }
}
