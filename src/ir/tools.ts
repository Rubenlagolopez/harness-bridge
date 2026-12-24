/**
 * Canonical tool names and per-harness tool-name maps (spec section 5).
 *
 * Registration model: each adapter registers its own map at module load via
 * `registerToolMap(harnessId, map)` (see src/adapters/*.ts and
 * docs/ADAPTER_GUIDE.md).  The adapter registry imports every adapter, so all
 * maps are registered as soon as the library is used.  Unknown tools are
 * passed through unchanged and callers emit a `lossy` diagnostic.
 */

import type { HarnessId } from './types.js';

export const CANONICAL_TOOLS = [
  'read',
  'write',
  'edit',
  'bash',
  'grep',
  'glob',
  'list',
  'webfetch',
  'websearch',
  'task',
  'todo',
  'notebook',
  'skill',
] as const;

export type CanonicalToolName = (typeof CANONICAL_TOOLS)[number];

export interface ToolContext {
  /** configured MCP server names, used to disambiguate OpenCode-style `<server>_<tool>` names */
  mcpServers?: string[];
}

export interface ToolMap {
  /** harness tool name -> canonical tool name (exact match) */
  toCanonical: Record<string, string>;
  /** canonical tool name -> harness tool name */
  fromCanonical: Record<string, string>;
  /** optional MCP tool naming convention */
  mcp?: {
    toCanonical(raw: string, ctx?: ToolContext): string | undefined;
    fromCanonical(server: string, tool: string): string;
  };
}

const toolMaps = new Map<string, ToolMap>();

/** Register (or replace) the tool map for a harness. */
export function registerToolMap(harnessId: HarnessId | string, map: ToolMap): void {
  toolMaps.set(harnessId, map);
}

export function getToolMap(harnessId: HarnessId | string): ToolMap | undefined {
  return toolMaps.get(harnessId);
}

export function clearToolMaps(): void {
  toolMaps.clear();
}

export function isMcpCanonical(name: string): boolean {
  return name.startsWith('mcp:');
}

/** Split canonical `mcp:<server>:<tool>` into parts (tool may contain colons). */
export function splitMcpCanonical(name: string): { server: string; tool: string } | undefined {
  if (!name.startsWith('mcp:')) return undefined;
  const rest = name.slice(4);
  const idx = rest.indexOf(':');
  if (idx <= 0) return undefined;
  return { server: rest.slice(0, idx), tool: rest.slice(idx + 1) };
}

export interface ToolConversion {
  name: string;
  known: boolean;
  notes: string[];
}

/** Convert a harness-native tool name to canonical form. */
export function toCanonicalTool(harnessId: HarnessId | string, raw: string, ctx?: ToolContext): ToolConversion {
  const map = toolMaps.get(harnessId);
  const trimmed = raw.trim();
  if (!map) return { name: trimmed, known: false, notes: [`No tool map registered for ${harnessId}`] };
  const direct = map.toCanonical[trimmed];
  if (direct) return { name: direct, known: true, notes: [] };
  if (map.mcp) {
    const mcp = map.mcp.toCanonical(trimmed, ctx);
    if (mcp) return { name: mcp, known: true, notes: [] };
  }
  return { name: trimmed, known: false, notes: [`Unknown ${harnessId} tool '${trimmed}' passed through`] };
}

/** Convert a canonical tool name (or `mcp:<server>:<tool>`) to a harness tool name. */
export function fromCanonicalTool(
  harnessId: HarnessId | string,
  canonical: string,
  ctx?: ToolContext,
): ToolConversion {
  const map = toolMaps.get(harnessId);
  const trimmed = canonical.trim();
  if (!map) return { name: trimmed, known: false, notes: [`No tool map registered for ${harnessId}`] };
  if (isMcpCanonical(trimmed)) {
    const parts = splitMcpCanonical(trimmed);
    if (parts && map.mcp) {
      return { name: map.mcp.fromCanonical(parts.server, parts.tool), known: true, notes: [] };
    }
    return { name: trimmed, known: false, notes: [`${harnessId} has no MCP tool naming convention registered`] };
  }
  const direct = map.fromCanonical[trimmed];
  if (direct) return { name: direct, known: true, notes: [] };
  return { name: trimmed, known: false, notes: [`No ${harnessId} equivalent for canonical tool '${trimmed}'`] };
}

export interface ParsedRule {
  tool: string;
  specifier?: string;
}

/** Parse `tool` or `tool(specifier)` (specifier may contain nested parens in theory). */
export function parseRuleString(rule: string): ParsedRule {
  const trimmed = rule.trim();
  const open = trimmed.indexOf('(');
  if (open > 0 && trimmed.endsWith(')')) {
    return { tool: trimmed.slice(0, open), specifier: trimmed.slice(open + 1, -1) };
  }
  return { tool: trimmed };
}

export function formatRuleString(tool: string, specifier?: string): string {
  return specifier === undefined ? tool : `${tool}(${specifier})`;
}

export interface RuleConversion {
  rule: string;
  known: boolean;
  notes: string[];
}

/** Convert a harness permission rule string to canonical `tool(pattern)` form. */
export function toCanonicalRule(harnessId: HarnessId | string, raw: string, ctx?: ToolContext): RuleConversion {
  const parsed = parseRuleString(raw);
  let conv: ToolConversion;
  // Claude matcher/permission mcp rules are not always parenthesised; the tool
  // map's MCP parser handles them via toCanonicalTool.
  conv = toCanonicalTool(harnessId, parsed.tool, ctx);
  if (!conv.known) {
    conv = { ...conv, notes: [`Unknown ${harnessId} permission tool '${parsed.tool}' passed through`] };
  }
  return {
    rule: formatRuleString(conv.name, parsed.specifier),
    known: conv.known,
    notes: conv.notes,
  };
}

/** Convert a canonical permission rule string to a harness permission rule string. */
export function fromCanonicalRule(
  harnessId: HarnessId | string,
  canonical: string,
  ctx?: ToolContext,
): RuleConversion {
  const parsed = parseRuleString(canonical);
  const conv = fromCanonicalTool(harnessId, parsed.tool, ctx);
  return {
    rule: formatRuleString(conv.name, parsed.specifier),
    known: conv.known,
    notes: conv.notes,
  };
}

/**
 * Hook-matcher vocabularies are not always the same as the tool-name
 * vocabulary used in agent/allowlist fields (e.g. Copilot hooks match
 * runtime tool names like `bash`/`view`, while custom-agent `tools` use
 * aliases like `execute`/`read`).  Adapters can register a dedicated
 * matcher map; when absent the tool map is used.
 */
export interface MatcherMap {
  toCanonical: Record<string, string>;
  /** Values may contain `|`-separated alternatives (e.g. `bash|powershell`). */
  fromCanonical: Record<string, string>;
  /** Name of an MCP tool in matchers, where it differs from the one in tool lists. */
  mcpFromCanonical?: (server: string, tool: string) => string;
  /** `*` is a wildcard in the matchers of this harness, not a part of a regular expression. */
  isGlob?: boolean;
}

const matcherMaps = new Map<string, MatcherMap>();

export function registerMatcherMap(harnessId: string, map: MatcherMap): void {
  matcherMaps.set(harnessId, map);
}

function dedupeParts(parts: string[]): string[] {
  const out: string[] = [];
  for (const p of parts) {
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

/**
 * Convert a harness hook tool matcher to canonical form.
 * Simple `|`/`,`-separated tool lists are mapped, and names nobody knows stay
 * in them as they are; complex regexes pass through.
 */
export function toCanonicalMatcher(harnessId: HarnessId | string, matcher: string, ctx?: ToolContext): string {
  const map = toolMaps.get(harnessId);
  const matcherMap = matcherMaps.get(harnessId);
  if (!map && !matcherMap) return matcher;
  if (matcher === '' || matcher === '*') return matcher;
  const parts = matcher.split(/[|,]/).map((p) => p.trim());
  if (parts.some((p) => p.length === 0)) return matcher;
  const converted: string[] = [];
  let known = 0;
  for (const part of parts) {
    if (part === '*') {
      converted.push('*');
      continue;
    }
    const direct = matcherMap?.toCanonical[part];
    if (direct !== undefined) {
      converted.push(direct);
      known += 1;
      continue;
    }
    if (!map) return matcher;
    const conv = toCanonicalTool(harnessId, part, ctx);
    if (conv.known) known += 1;
    // Only a plain name can stay next to the others, and not one that means something else here.
    else if (!/^[\w-]+$/.test(part) || (CANONICAL_TOOLS as readonly string[]).includes(part)) return matcher;
    converted.push(conv.name);
  }
  return known === 0 && !parts.includes('*') ? matcher : dedupeParts(converted).join('|');
}

/**
 * Convert a canonical hook matcher back to harness form.  `unknown` collects
 * the parts that are no canonical tool names and are written as they are.
 */
export function fromCanonicalMatcher(harnessId: HarnessId | string, matcher: string, ctx?: ToolContext, unknown: string[] = []): string {
  const map = toolMaps.get(harnessId);
  const matcherMap = matcherMaps.get(harnessId);
  const asIs = (): string => {
    unknown.splice(0, unknown.length, matcher);
    return matcher;
  };
  if (!map && !matcherMap) return asIs();
  if (matcher === '' || matcher === '*') return matcher;
  const parts = matcher.split(/[|,]/).map((p) => p.trim());
  if (parts.some((p) => p.length === 0)) return asIs();
  const converted: string[] = [];
  let known = 0;
  for (const part of parts) {
    if (part === '*') {
      converted.push('*');
      continue;
    }
    const mcp = splitMcpCanonical(part);
    const mcpName = matcherMap?.mcpFromCanonical ?? map?.mcp?.fromCanonical;
    if (mcp && mcpName) {
      // Matchers are regular expressions, and `*` stands for any server or tool.
      const [server, tool] = [mcp.server, mcp.tool].map((name) => (name === '.*' ? '*' : name)) as [string, string];
      let name = mcpName(server, tool);
      if (!matcherMap?.isGlob && tool === '*') name = name.replace(/\*$/, '.*');
      if (!matcherMap?.isGlob && server === '*') name = name.replace(/(?<!\.)\*/, '.*');
      converted.push(name);
      known += 1;
      continue;
    }
    const direct = matcherMap?.fromCanonical[part];
    if (direct !== undefined) {
      converted.push(...direct.split('|'));
      known += 1;
      continue;
    }
    if (!map) return asIs();
    const conv = fromCanonicalTool(harnessId, part, ctx);
    if (conv.known) known += 1;
    else if (/^[\w-]+$/.test(part)) unknown.push(part);
    else return asIs();
    converted.push(conv.name);
  }
  return known === 0 && !parts.includes('*') ? asIs() : dedupeParts(converted).join('|');
}

// ---------------------------------------------------------------------------
// Built-in maps for the phase-1 reference adapters.
// New adapters should call registerToolMap() from their own module instead
// (the adapter registry imports every adapter, which runs those calls).
// ---------------------------------------------------------------------------

function normalizeOpenCodeMcpPart(server: string): string {
  if (server === '*') return server;
  return server.replace(/[^A-Za-z0-9_-]/g, '_');
}

registerToolMap('claude-code', {
  toCanonical: {
    Read: 'read',
    Write: 'write',
    Edit: 'edit',
    Bash: 'bash',
    PowerShell: 'bash',
    Grep: 'grep',
    Glob: 'glob',
    WebFetch: 'webfetch',
    WebSearch: 'websearch',
    Agent: 'task',
    TodoWrite: 'todo',
    NotebookEdit: 'notebook',
    Skill: 'skill',
  },
  fromCanonical: {
    read: 'Read',
    write: 'Write',
    edit: 'Edit',
    bash: 'Bash',
    grep: 'Grep',
    glob: 'Glob',
    webfetch: 'WebFetch',
    websearch: 'WebSearch',
    task: 'Agent',
    todo: 'TodoWrite',
    notebook: 'NotebookEdit',
    skill: 'Skill',
  },
  mcp: {
    toCanonical(raw: string): string | undefined {
      const m = /^mcp__(.+?)__(.+)$/.exec(raw);
      if (!m) return undefined;
      return `mcp:${m[1]}:${m[2]}`;
    },
    fromCanonical(server: string, tool: string): string {
      return `mcp__${server.replace(/[^A-Za-z0-9_-]/g, '_')}__${tool}`;
    },
  },
});

registerToolMap('opencode', {
  toCanonical: {
    read: 'read',
    write: 'write',
    edit: 'edit',
    patch: 'edit',
    shell: 'bash',
    grep: 'grep',
    glob: 'glob',
    webfetch: 'webfetch',
    websearch: 'websearch',
    subagent: 'task',
    skill: 'skill',
  },
  fromCanonical: {
    read: 'read',
    write: 'write',
    edit: 'edit',
    bash: 'shell',
    grep: 'grep',
    glob: 'glob',
    webfetch: 'webfetch',
    websearch: 'websearch',
    task: 'subagent',
    skill: 'skill',
  },
  mcp: {
    toCanonical(raw: string, ctx?: ToolContext): string | undefined {
      const servers = [...(ctx?.mcpServers ?? [])].sort((a, b) => b.length - a.length);
      for (const server of servers) {
        const norm = normalizeOpenCodeMcpPart(server);
        if (raw.startsWith(norm + '_') && raw.length > norm.length + 1) {
          return `mcp:${server}:${raw.slice(norm.length + 1)}`;
        }
      }
      return undefined;
    },
    fromCanonical(server: string, tool: string): string {
      return `${normalizeOpenCodeMcpPart(server)}_${tool}`;
    },
  },
});

registerToolMap('agents-md', {
  toCanonical: {
    Read: 'read',
    Write: 'write',
    Edit: 'edit',
    Bash: 'bash',
    Grep: 'grep',
    Glob: 'glob',
    WebFetch: 'webfetch',
    WebSearch: 'websearch',
    TodoWrite: 'todo',
    NotebookEdit: 'notebook',
    Skill: 'skill',
  },
  fromCanonical: {
    read: 'Read',
    write: 'Write',
    edit: 'Edit',
    bash: 'Bash',
    grep: 'Grep',
    glob: 'Glob',
    webfetch: 'WebFetch',
    websearch: 'WebSearch',
    todo: 'TodoWrite',
    notebook: 'NotebookEdit',
    skill: 'Skill',
  },
  mcp: {
    toCanonical(raw: string): string | undefined {
      const m = /^mcp__(.+?)__(.+)$/.exec(raw);
      if (!m) return undefined;
      return `mcp:${m[1]}:${m[2]}`;
    },
    fromCanonical(server: string, tool: string): string {
      return `mcp__${server.replace(/[^A-Za-z0-9_-]/g, '_')}__${tool}`;
    },
  },
});
