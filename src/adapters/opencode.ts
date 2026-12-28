/**
 * OpenCode adapter (authoritative reference: docs/research-final/opencode.md).
 *
 * OpenCode V2:
 *  - instructions: AGENTS.md (+ nested, per-directory CLAUDE.md fallback) and
 *    the `instructions` array in opencode.json(c)
 *  - skills: .opencode/skills/**\/SKILL.md (+ flat *.md at source root) plus
 *    compatible .agents/skills and .claude/skills roots
 *  - commands: .opencode/commands/**\/*.md and config `commands`
 *  - agents: .opencode/agents/**\/*.md and config `agents`
 *  - mcp: config `mcp.servers` (local/remote), global `mcp.timeout` preserved
 *  - permissions: ordered `permissions` array
 *  - hooks: none (runtime V2 plugins only) -> dropped with diagnostics
 *  - rules: none -> fallback to AGENTS.md sections / nested AGENTS.md
 */

import * as path from 'node:path';
import {
  ALL_KINDS,
  claimName,
  copyPlainObject,
  createBundle,
  diag,
  ensurePendingInstructionFile,
  filesMapPut,
  hookItemName,
  isPlainObject,
  joinPath,
  kebabFromPath,
  normalizeMcpPart,
  permissionDropDiagnostic,
  type PendingInstructionFile,
  plannedFileMap,
  planPermissionEffect,
  planRulesAsInstructionSections,
  renamedDiagnostic,
  renderPlaceholders,
  reportForeignBundleExtras,
  reportForeignExtras,
  reportSkillPathsDropped,
  resolveModel,
  safeRelFile,
  setItemExtra,
  sortByName,
  stripUndefinedDeep,
  toKebab,
  trimBody,
  wantKind,
} from './common.js';
import { crossingGlob, portableRule, rulesOverlap, specificity, urlGlobs, withoutDirectories } from './permission-rules.js';
import { nativeMcpFields, portableMcpServers, promoteMcpFields } from './mcp.js';
import { openCodePlaceholders, openCodeSkillPlaceholders } from '../ir/placeholders.js';
import {
  formatRuleString,
  registerToolMap,
  splitMcpCanonical,
  toCanonicalTool,
  type ToolContext,
  parseRuleString,
} from '../ir/tools.js';
import {
  asBoolean,
  asString,
  asStringRecord,
  parseFrontmatter,
  serializeFrontmatter,
} from '../util/frontmatter.js';
import {
  pathExists,
  readBytesIfExists,
  readJsoncIfExists,
  readTextIfExists,
  walkDirs,
  walkFiles,
} from '../util/fs.js';
import type {
  Adapter,
  Agent,
  ArtifactKind,
  Bundle,
  Command,
  Diagnostic,
  Instruction,
  McpServer,
  PlannedFile,
  PlanOptions,
  Rule,
  Scope,
  Skill,
  SkillFile,
  Permissions,
} from '../ir/types.js';

type Effect = 'allow' | 'ask' | 'deny';

/** Permissions matched against a file path (`grep` is matched against the expression). */
const OPENCODE_PATH_KEYS = new Set(['read', 'edit']);

// ---------------------------------------------------------------------------
// Tool map registration
// ---------------------------------------------------------------------------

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
        const norm = normalizeMcpPart(server);
        if (raw.startsWith(norm + '_') && raw.length > norm.length + 1) {
          return `mcp:${server}:${raw.slice(norm.length + 1)}`;
        }
      }
      return undefined;
    },
    fromCanonical(server: string, tool: string): string {
      return `${normalizeMcpPart(server)}_${tool}`;
    },
  },
});

// ---------------------------------------------------------------------------
// Constants & helpers
// ---------------------------------------------------------------------------

const ADAPTER_ID = 'opencode' as const;

const OPENCODE_ACTION_TO_CANONICAL: Record<string, string> = {
  read: 'read',
  edit: 'edit',
  write: 'edit',
  patch: 'edit',
  shell: 'bash',
  subagent: 'task',
  skill: 'skill',
  webfetch: 'webfetch',
  websearch: 'websearch',
  glob: 'glob',
  grep: 'grep',
};

const OPENCODE_OPAQUE_ACTIONS = new Set([
  'question',
  'external_directory',
  'generate_image',
  'execute',
  '*',
  'opencode_list_mcp_resources',
  'opencode_read_mcp_resource',
]);

const OPENCODE_V1_EXTRA_PERMISSION_TOOLS = [
  '*',
  'list',
  'todo',
  'external_directory',
  'question',
  'lsp',
  'doom_loop',
  'execute',
  'generate_image',
  'opencode_list_mcp_resources',
  'opencode_read_mcp_resource',
] as const;

// V1 permission keys (docs/research-final/opencode.md + /v1/docs/permissions).
// Pattern objects are only accepted for the granular keys below; the rest
// accept a flat allow|ask|deny shorthand.
const OPENCODE_V1_FLAT_ONLY_KEYS = new Set([
  'webfetch',
  'websearch',
  'todowrite',
  'question',
  'doom_loop',
]);

const OPENCODE_V1_TO_CANONICAL: Record<string, string> = {
  read: 'read',
  edit: 'edit',
  write: 'edit',
  patch: 'edit',
  glob: 'glob',
  grep: 'grep',
  list: 'list',
  bash: 'bash',
  shell: 'bash',
  task: 'task',
  subagent: 'task',
  todowrite: 'todo',
  skill: 'skill',
  webfetch: 'webfetch',
  websearch: 'websearch',
};

const OPENCODE_V1_OPAQUE_KEYS = new Set([
  '*',
  'question',
  'external_directory',
  'lsp',
  'doom_loop',
]);

function opencodeV1KeyToCanonical(
  key: string,
  ctx: ToolContext,
  diagnostics: Diagnostic[],
  item: string,
  kind: ArtifactKind = 'permissions',
): string {
  const direct = OPENCODE_V1_TO_CANONICAL[key];
  if (direct) return direct;
  if (OPENCODE_V1_OPAQUE_KEYS.has(key)) return key;
  const conv = toCanonicalTool(ADAPTER_ID, key, ctx);
  if (conv.known && conv.name.startsWith('mcp:')) return conv.name;
  diagnostics.push(
    diag('warn', 'lossy', kind, conv.notes[0] ?? `Unknown OpenCode V1 permission key '${key}' passed through`, item),
  );
  return key;
}

function opencodeV1KeyFromCanonical(
  tool: string,
  ctx: ToolContext,
  diagnostics: Diagnostic[],
  item: string,
  kind: ArtifactKind = 'permissions',
  effect: 'allow' | 'ask' | 'deny' = 'allow',
): string | undefined {
  const direct: Record<string, string> = {
    read: 'read',
    edit: 'edit',
    write: 'edit',
    bash: 'bash',
    grep: 'grep',
    glob: 'glob',
    list: 'list',
    webfetch: 'webfetch',
    websearch: 'websearch',
    task: 'task',
    todo: 'todowrite',
    skill: 'skill',
    'external_directory': 'external_directory',
    question: 'question',
    lsp: 'lsp',
    doom_loop: 'doom_loop',
    '*': '*',
  };
  if (tool === 'write') {
    diagnostics.push(
      diag(
        'warn',
        'lossy',
        kind,
        `Canonical tool 'write' maps to OpenCode's 'edit' permission (edit/write/apply_patch share it)`,
        item,
      ),
    );
    return 'edit';
  }
  const mapped = direct[tool];
  if (mapped) return mapped;
  if (tool.startsWith('mcp:')) {
    const parts = splitMcpCanonical(tool);
    if (parts) return `${normalizeMcpPart(parts.server)}_${parts.tool}`;
  }
  if (tool === 'execute' || tool === 'generate_image' || tool === 'opencode_list_mcp_resources' || tool === 'opencode_read_mcp_resource') {
    if (kind === 'permissions') {
      diagnostics.push(
        permissionDropDiagnostic(
          effect,
          item,
          `OpenCode V2 permission action '${tool}' has no OpenCode V1 equivalent; dropped`,
        ),
      );
    } else {
      diagnostics.push(
        diag(
          'warn',
          'lossy',
          kind,
          `OpenCode V2 permission action '${tool}' has no OpenCode V1 equivalent; not carried over`,
          item,
          'permissions',
        ),
      );
    }
    return undefined;
  }
  if (kind === 'permissions') {
    diagnostics.push(
      permissionDropDiagnostic(
        effect,
        item,
        `No OpenCode V1 permission key for canonical tool '${tool}'; dropped`,
      ),
    );
  } else {
    diagnostics.push(
      diag(
        'warn',
        'lossy',
        kind,
        `No OpenCode V1 permission key for canonical tool '${tool}'; not carried over`,
        item,
        'permissions',
      ),
    );
  }
  void ctx;
  return undefined;
}

/** Map a V2 action name (shell/subagent/...) to its V1 permission key. */
function opencodeV2ActionToV1Key(
  action: string,
  diagnostics: Diagnostic[],
  item: string,
  kind: ArtifactKind = 'permissions',
  effect: 'allow' | 'ask' | 'deny' = 'allow',
): string | undefined {
  const direct: Record<string, string> = {
    read: 'read',
    edit: 'edit',
    write: 'edit',
    patch: 'edit',
    shell: 'bash',
    bash: 'bash',
    subagent: 'task',
    task: 'task',
    skill: 'skill',
    webfetch: 'webfetch',
    websearch: 'websearch',
    glob: 'glob',
    grep: 'grep',
    list: 'list',
    todowrite: 'todowrite',
    question: 'question',
    external_directory: 'external_directory',
    lsp: 'lsp',
    'doom_loop': 'doom_loop',
    '*': '*',
  };
  if (action === 'write' || action === 'patch') {
    diagnostics.push(
      diag('warn', 'lossy', kind, `OpenCode V2 action '${action}' maps to V1 permission 'edit' (edit/write/apply_patch share it)`, item),
    );
    return 'edit';
  }
  const mapped = direct[action];
  if (mapped) return mapped;
  if (action === 'generate_image' || action === 'execute' || action === 'opencode_list_mcp_resources' || action === 'opencode_read_mcp_resource') {
    if (kind === 'permissions') {
      diagnostics.push(
        permissionDropDiagnostic(
          effect,
          item,
          `OpenCode V2 permission action '${action}' has no OpenCode V1 equivalent; dropped`,
        ),
      );
    } else {
      diagnostics.push(
        diag('warn', 'lossy', kind, `OpenCode V2 permission action '${action}' has no OpenCode V1 equivalent; not carried over`, item, 'permissions'),
      );
    }
    return undefined;
  }
  // Custom / MCP tool action names use the same normalized prefix in V1.
  return action;
}

interface V1PermissionEntry {
  patterns: Map<string, Effect>;
  /** A later rule for more tools has switched all of these off. */
  isOver?: boolean;
}

/** `*` or `docs_*`: a V1 key for several tools. */
const isWildcardKey = (key: string): boolean => key.includes('*');
const keyMatches = (key: string, name: string): boolean => new RegExp(`^${key.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(name);

function addV1PermissionRule(
  entries: Map<string, V1PermissionEntry>,
  key: string,
  pattern: string,
  effect: Effect,
  diagnostics: Diagnostic[],
  item: string,
  kind: ArtifactKind = 'permissions',
): void {
  // Keys keep the place where they came first, but the last matching rule wins.
  if (entries.get(key)?.isOver) entries.delete(key);
  if (isWildcardKey(key) && pattern === '*') {
    for (const [name, entry] of entries) if (name !== key && keyMatches(key, name)) entry.isOver = true;
  }
  if (OPENCODE_V1_FLAT_ONLY_KEYS.has(key)) {
    if (pattern !== '*') {
      if (kind === 'permissions') {
        diagnostics.push(
          permissionDropDiagnostic(
            effect,
            item,
            `OpenCode V1 permission '${key}' only accepts a flat allow/ask/deny value (no pattern '${pattern}'); rule '${item}' dropped`,
          ),
        );
      } else {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            kind,
            `OpenCode V1 permission '${key}' only accepts a flat allow/ask/deny value (no pattern '${pattern}'); rule '${item}' not carried over`,
            item,
            'permissions',
          ),
        );
      }
      return;
    }
    const existing = entries.get(key);
    if (existing) {
      const prev = existing.patterns.get('*');
      if (prev !== undefined && prev !== effect) {
        diagnostics.push(
          diag('warn', 'lossy', kind, `OpenCode V1 permission '${key}' cannot hold both '${prev}' and '${effect}'; later effect wins`, item),
        );
      }
      entries.delete(key);
      entries.set(key, { patterns: new Map([['*', effect]]) });
      return;
    }
    entries.set(key, { patterns: new Map([['*', effect]]) });
    return;
  }
  let entry = entries.get(key);
  if (!entry || pattern === '*') {
    entry ??= { patterns: new Map() };
    entries.delete(key);
    entries.set(key, entry);
  }
  entry.patterns.delete(pattern);
  entry.patterns.set(pattern, effect);
}

interface OrderedV1Rule {
  key: string;
  pattern: string;
  effect: Effect;
  /** As in the source, with the pattern that a key without patterns cannot hold. */
  rule: string;
}

/** The effect to write for one of `ordered`: a key without patterns gets the strictest of the rules whose patterns it cannot hold. */
function v1Effect(ordered: OrderedV1Rule[], { key, pattern, effect }: OrderedV1Rule, isOwn: boolean): Effect {
  if (!isOwn || pattern !== '*' || !OPENCODE_V1_FLAT_ONLY_KEYS.has(key)) return effect;
  const isEveryUse = ({ rule }: OrderedV1Rule): boolean => (parseRuleString(rule).specifier ?? '*') === '*';
  const matching = ordered.filter((mapped) => keyMatches(mapped.key, key));
  if (matching.every((mapped) => mapped.key !== key || isEveryUse(mapped))) return effect;
  // What comes before a rule for every use has never applied.
  const rules = matching.slice(Math.max(0, matching.findLastIndex(isEveryUse)));
  return (['deny', 'ask', 'allow'] as const).find((strict) => rules.some((mapped) => mapped.effect === strict)) ?? effect;
}

/**
 * V1 groups its rules by key, so a rule can end up behind a stricter one that
 * came after it in V2 and would win.  Leave such an `allow` out, and make such an
 * `ask` as strict: without it a weaker rule could apply.
 */
function withV1Order(rules: OrderedV1Rule[], diagnostics: Diagnostic[], kind: ArtifactKind = 'permissions'): OrderedV1Rule[] {
  const strictness: Effect[] = ['allow', 'ask', 'deny'];
  for (let kept = rules; ; ) {
    const entries = new Map<string, V1PermissionEntry>();
    for (const { key, pattern, effect, rule } of kept) addV1PermissionRule(entries, key, pattern, effect, [], rule);
    const place = ({ key, pattern }: OrderedV1Rule): number => [...entries.keys()].indexOf(key) + [...(entries.get(key)?.patterns.keys() ?? [])].indexOf(pattern) / 1e6;
    const wins = (rule: OrderedV1Rule, other: OrderedV1Rule): boolean =>
      rule.key !== other.key && (keyMatches(rule.key, other.key) || keyMatches(other.key, rule.key)) && rulesOverlap(`bash(${rule.pattern})`, `bash(${other.pattern})`) && place(rule) > place(other);
    const wrong = kept.find((rule, i) => kept.slice(i + 1).some((later) => strictness.indexOf(later.effect) > strictness.indexOf(rule.effect) && wins(rule, later)));
    if (!wrong) return kept;
    const why = 'OpenCode V1 groups rules by tool, where it would win over a stricter one that comes after it';
    if (wrong.effect === 'allow') {
      diagnostics.push(diag('warn', 'dropped', kind, `Permission rule '${wrong.rule}' (allow) left out: ${why}`, wrong.rule));
      kept = kept.filter((rule) => rule !== wrong);
    } else {
      diagnostics.push(diag('warn', 'lossy', kind, `Permission rule '${wrong.rule}' (${wrong.effect}) written as 'deny': ${why}`, wrong.rule));
      kept = kept.map((rule) => (rule === wrong ? { ...rule, effect: 'deny' } : rule));
    }
  }
}

function v1PermissionObjectFromEntries(entries: Map<string, V1PermissionEntry>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, entry] of entries) {
    if (entry.patterns.size === 0) continue;
    if (entry.patterns.size === 1 && entry.patterns.has('*')) {
      out[key] = entry.patterns.get('*');
    } else {
      const obj: Record<string, Effect> = {};
      for (const [pattern, effect] of entry.patterns) obj[pattern] = effect;
      out[key] = obj;
    }
  }
  return out;
}

function splitModelVariant(model: string): { model: string; variant?: string } {
  const idx = model.lastIndexOf('#');
  if (idx > 0 && idx < model.length - 1) {
    return { model: model.slice(0, idx), variant: model.slice(idx + 1) };
  }
  return { model };
}

function isUrl(s: string): boolean {
  return /^https?:\/\//i.test(s);
}

function hasGlobChars(s: string): boolean {
  return /[*?[\]{}]/.test(s);
}

function isSimpleLocalPath(entry: string): boolean {
  if (entry.length === 0 || isUrl(entry) || entry.startsWith('~') || entry.startsWith('/')) return false;
  if (hasGlobChars(entry) || entry.includes('\\')) return false;
  return !entry.split('/').some((s) => s === '..' || s === '');
}

function opencodeActionToCanonical(
  action: string,
  ctx: ToolContext,
  diagnostics: Diagnostic[],
  item: string,
  kind: ArtifactKind = 'permissions',
): string {
  const direct = OPENCODE_ACTION_TO_CANONICAL[action];
  if (direct) return direct;
  if (OPENCODE_OPAQUE_ACTIONS.has(action)) return action;
  const conv = toCanonicalTool(ADAPTER_ID, action, ctx);
  if (conv.known && conv.name.startsWith('mcp:')) return conv.name;
  diagnostics.push(
    diag('warn', 'lossy', kind, conv.notes[0] ?? `Unknown OpenCode action '${action}' passed through`, item),
  );
  return action;
}

function opencodeActionFromCanonical(
  tool: string,
  ctx: ToolContext,
  diagnostics: Diagnostic[],
  item: string,
  kind: ArtifactKind = 'permissions',
  effect: 'allow' | 'ask' | 'deny' = 'allow',
): string | undefined {
  const direct: Record<string, string> = {
    read: 'read',
    write: 'edit',
    edit: 'edit',
    bash: 'shell',
    grep: 'grep',
    glob: 'glob',
    webfetch: 'webfetch',
    websearch: 'websearch',
    task: 'subagent',
    skill: 'skill',
  };
  if (tool === 'write') {
    diagnostics.push(
      diag(
        'warn',
        'lossy',
        kind,
        `Canonical tool 'write' maps to OpenCode's 'edit' action (edit/write/patch share it)`,
        item,
      ),
    );
    return 'edit';
  }
  const mapped = direct[tool];
  if (mapped) return mapped;
  if (tool.startsWith('mcp:')) {
    const parts = splitMcpCanonical(tool);
    if (parts) return `${normalizeMcpPart(parts.server)}_${parts.tool}`;
  }
  if (OPENCODE_OPAQUE_ACTIONS.has(tool)) return tool;
  if (kind === 'permissions') {
    diagnostics.push(
      permissionDropDiagnostic(
        effect,
        item,
        `No OpenCode permission action for canonical tool '${tool}'; dropped`,
      ),
    );
  } else {
    diagnostics.push(
      diag(
        'warn',
        'lossy',
        kind,
        `No OpenCode permission action for canonical tool '${tool}'; not carried over`,
        item,
        'permissions',
      ),
    );
  }
  void ctx;
  return undefined;
}

function configPathsFor(root: string, scope: Scope): string[] {
  if (scope === 'user') {
    return [
      path.join(root, '.config', 'opencode', 'opencode.json'),
      path.join(root, '.config', 'opencode', 'opencode.jsonc'),
    ];
  }
  return [
    path.join(root, 'opencode.json'),
    path.join(root, 'opencode.jsonc'),
    path.join(root, '.opencode', 'opencode.json'),
    path.join(root, '.opencode', 'opencode.jsonc'),
  ];
}

function mergeMcpObjects(
  low: Record<string, unknown>,
  high: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...low };
  for (const [k, v] of Object.entries(high)) {
    if (k === 'servers' && isPlainObject(v)) {
      const lowServers = isPlainObject(out.servers) ? out.servers : {};
      out.servers = { ...lowServers, ...v };
    } else if (isPlainObject(v) && isPlainObject(out[k]) && k !== 'timeout') {
      // V1 map entries: replacing a server object as a whole matches OpenCode precedence.
      out[k] = v;
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function mergeConfigObjects(
  low: Record<string, unknown>,
  high: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...low };
  const concatKeys = new Set(['instructions', 'skills', 'plugins', 'permissions', 'policies']);
  for (const [k, v] of Object.entries(high)) {
    if (k === 'mcp' && isPlainObject(v) && isPlainObject(out.mcp)) {
      out.mcp = mergeMcpObjects(out.mcp as Record<string, unknown>, v);
    } else if (concatKeys.has(k) && Array.isArray(out[k]) && Array.isArray(v)) {
      out[k] = [...(out[k] as unknown[]), ...v];
    } else if (isPlainObject(v) && isPlainObject(out[k])) {
      out[k] = mergeConfigObjects(out[k] as Record<string, unknown>, v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

async function loadConfig(
  root: string,
  scope: Scope,
  diagnostics: Diagnostic[],
): Promise<Record<string, unknown>> {
  let merged: Record<string, unknown> = {};
  for (const abs of configPathsFor(root, scope)) {
    const rel = path.relative(root, abs).split(path.sep).join('/');
    const res = await readJsoncIfExists(abs);
    if (!res.exists) continue;
    if (res.errors.length > 0) {
      diagnostics.push(
        diag('warn', 'parse-error', 'permissions', `${rel} has JSON(C) syntax errors (${res.errors.join('; ')}); parsed best-effort`, rel),
      );
    }
    if (res.value === undefined) continue;
    if (!isPlainObject(res.value)) {
      diagnostics.push(diag('warn', 'parse-error', 'permissions', `${rel} top-level value is not an object; skipped`, rel));
      continue;
    }
    merged = mergeConfigObjects(merged, res.value);
  }
  return merged;
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

async function readInstructions(
  root: string,
  scope: Scope,
  config: Record<string, unknown>,
  bundle: Bundle,
): Promise<void> {
  const instructions: Instruction[] = [];
  if (scope === 'project') {
    const dirs = ['', ...(await walkDirs(root, { skipDirs: ['.opencode', '.agents', '.claude', 'dist', 'build', 'out', 'vendor', '.next'] }))];
    for (const dir of dirs) {
      const agentsRel = joinPath(dir, 'AGENTS.md');
      const claudeRel = joinPath(dir, 'CLAUDE.md');
      const agentsAbs = path.join(root, ...agentsRel.split('/'));
      const claudeAbs = path.join(root, ...claudeRel.split('/'));
      const agentsText = await readTextIfExists(agentsAbs);
      if (agentsText !== undefined) {
        const ins: Instruction = {
          name: kebabFromPath(agentsRel, false),
          scope,
          sourcePath: agentsRel,
          dir,
          body: agentsText,
        };
        instructions.push(ins);
        continue;
      }
      const claudeText = await readTextIfExists(claudeAbs);
      if (claudeText !== undefined) {
        const ins: Instruction = {
          name: kebabFromPath(claudeRel, false),
          scope,
          sourcePath: claudeRel,
          dir,
          body: claudeText,
        };
        setItemExtra(ins, ADAPTER_ID, { file: 'CLAUDE.md' });
        instructions.push(ins);
      }
    }
  } else {
    // The second one is only used without the first (opencode.md:50).
    let rel = '.config/opencode/AGENTS.md';
    let text = await readTextIfExists(path.join(root, ...rel.split('/')));
    if (text === undefined) {
      rel = '.claude/CLAUDE.md';
      text = await readTextIfExists(path.join(root, ...rel.split('/')));
    }
    if (text !== undefined) {
      instructions.push({
        name: kebabFromPath(rel, false),
        scope,
        sourcePath: rel,
        dir: '',
        body: text,
      });
    }
  }

  // Configured `instructions` entries.
  if (config.instructions !== undefined) {
    if (!Array.isArray(config.instructions)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'instructions', 'opencode config "instructions" is not an array; skipped', 'opencode.json'),
      );
    } else {
      for (const entryRaw of config.instructions) {
        const entry = asString(entryRaw);
        if (entry === undefined) continue;
        const name = `config-${kebabFromPath(entry, true)}`;
        const ins: Instruction = {
          name,
          scope,
          sourcePath: entry,
          dir: '',
          body: '',
        };
        let isRead = false;
        if (isUrl(entry)) {
          bundle.diagnostics.push(
            diag('warn', 'unverified', 'instructions', `Remote instructions entry '${entry}' was not fetched; body left empty`, name),
          );
        } else if (isSimpleLocalPath(entry)) {
          const text = await readTextIfExists(path.join(root, ...entry.split('/')));
          if (text !== undefined) {
            ins.body = text;
            isRead = true;
          } else
            bundle.diagnostics.push(
              diag('warn', 'unverified', 'instructions', `Instructions file '${entry}' was not found; body left empty`, name),
            );
        } else if (entry.startsWith('~') || entry.startsWith('/')) {
          bundle.diagnostics.push(
            diag('warn', 'unverified', 'instructions', `Instructions entry '${entry}' points outside the project and was not read; body left empty`, name),
          );
        } else {
          bundle.diagnostics.push(
            diag('warn', 'unverified', 'instructions', `Glob instructions entry '${entry}' was not expanded; body left empty`, name),
          );
        }
        setItemExtra(ins, ADAPTER_ID, { instructionsEntry: entry, ...(isRead ? {} : { unreadEntry: entry }) });
        instructions.push(ins);
      }
    }
  }
  bundle.instructions.push(...instructions);
}

async function readSkills(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  let sourceDirs: { abs: string; label: string }[];
  if (scope === 'user') {
    sourceDirs = [
      { abs: path.join(root, '.claude', 'skills'), label: '.claude/skills' },
      { abs: path.join(root, '.agents', 'skills'), label: '.agents/skills' },
      { abs: path.join(root, '.config', 'opencode', 'skills'), label: '.config/opencode/skills' },
    ];
  } else {
    sourceDirs = [
      { abs: path.join(root, '.claude', 'skills'), label: '.claude/skills' },
      { abs: path.join(root, '.agents', 'skills'), label: '.agents/skills' },
      { abs: path.join(root, '.opencode', 'skill'), label: '.opencode/skill' },
      { abs: path.join(root, '.opencode', 'skills'), label: '.opencode/skills' },
    ];
  }
  const byId = new Map<string, Skill>();
  for (const source of sourceDirs) {
    const files = await walkFiles(source.abs);
    for (const rel of files) {
      const base = path.posix.basename(rel);
      const dirRel = path.posix.dirname(rel);
      const isSkillMd = base === 'SKILL.md';
      const isFlatMd = !rel.includes('/') && base.toLowerCase().endsWith('.md');
      if (!isSkillMd && !isFlatMd) continue;
      if (isSkillMd) {
        if (dirRel === '.') continue; // a SKILL.md at the root is not a skill directory
        if (dirRel.split('/').length > 6) continue;
      }
      const rawId = isSkillMd ? path.posix.basename(dirRel) : base.replace(/\.(md|markdown)$/i, '');
      const name = toKebab(rawId, 'skill');
      const sourcePath = `${source.label}/${rel}`;
      const text = (await readTextIfExists(path.join(source.abs, ...rel.split('/')))) ?? '';
      const parsed = parseFrontmatter(text);
      if (parsed.error) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'skills', `Skill '${name}' has invalid frontmatter: ${parsed.error}`, name),
        );
      }
      const data = parsed.data;
      const rawBody = trimBody(parsed.body);
      const skill: Skill = {
        name,
        scope,
        sourcePath,
        description: asString(data.description) ?? '',
        // OpenCode skills do not expand placeholder tokens (only commands do).
        body: openCodeSkillPlaceholders.toCanonical(rawBody),
        files: [],
      };
      const metadata = asStringRecord(data.metadata);
      if (metadata !== undefined) skill.metadata = metadata;
      const rawAuto = isPlainObject(data.metadata) ? data.metadata['opencode/autoinvoke'] : undefined;
      const auto = rawAuto === false || rawAuto === 'false' ? false : rawAuto === true || rawAuto === 'true' ? true : undefined;
      const dmi = asBoolean(data['disable-model-invocation']);
      let disable: boolean | undefined;
      if (auto === false) disable = true;
      else if (auto === true) disable = false;
      else if (dmi !== undefined) disable = dmi;
      if (disable !== undefined) skill.disableModelInvocation = disable;
      const license = asString(data.license);
      if (license !== undefined) skill.license = license;
      const compatibility = asString(data.compatibility);
      if (compatibility !== undefined) skill.compatibility = compatibility;

      const mappedKeys = new Set([
        'name',
        'description',
        'metadata',
        'disable-model-invocation',
        'license',
        'compatibility',
      ]);
      const extraFm: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(data)) {
        if (!mappedKeys.has(k)) extraFm[k] = v;
      }
      const extra: Record<string, unknown> = { frontmatter: extraFm };
      const displayName = asString(data.name);
      if (displayName !== undefined && displayName !== rawId) extra.name = displayName;
      if (name !== rawId) extra.dirName = rawId;

      if (isSkillMd) {
        const prefix = `${dirRel}/`;
        const supporting: SkillFile[] = [];
        for (const f of files) {
          if (!f.startsWith(prefix)) continue;
          const inner = f.slice(prefix.length);
          if (inner === 'SKILL.md') continue;
          if (!safeRelFile(inner)) continue;
          const bytes = await readBytesIfExists(path.join(source.abs, ...f.split('/')));
          if (bytes !== undefined) supporting.push({ path: inner, content: bytes });
        }
        supporting.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
        skill.files = supporting;
      }
      setItemExtra(skill, ADAPTER_ID, extra);
      byId.set(rawId, skill);
    }
  }
  bundle.skills.push(...sortByName([...byId.values()]));
}

async function readCommands(root: string, scope: Scope, config: Record<string, unknown>, bundle: Bundle): Promise<void> {
  const byName = new Map<string, Command>();
  // The same id in another folder or in the config replaces the command; another id with the same name does not.
  const taken = new Map<string, string>();
  const claim = (name: string, id: string, sourcePath: string): string => {
    const unique = claimName(taken, name, id);
    if (unique !== name) bundle.diagnostics.push(renamedDiagnostic('commands', name, unique, sourcePath));
    return unique;
  };
  const dirs =
    scope === 'user'
      ? [{ abs: path.join(root, '.config', 'opencode', 'commands'), label: '.config/opencode/commands' }]
      : [
          { abs: path.join(root, '.opencode', 'command'), label: '.opencode/command' },
          { abs: path.join(root, '.opencode', 'commands'), label: '.opencode/commands' },
        ];
  for (const dir of dirs) {
    const files = (await walkFiles(dir.abs)).filter((f) => f.toLowerCase().endsWith('.md'));
    for (const rel of files) {
      const name = claim(kebabFromPath(rel), rel.replace(/\.md$/i, ''), `${dir.label}/${rel}`);
      const text = (await readTextIfExists(path.join(dir.abs, ...rel.split('/')))) ?? '';
      const parsed = parseFrontmatter(text);
      if (parsed.error) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'commands', `Command '${name}' has invalid frontmatter: ${parsed.error}`, name),
        );
      }
      const data = parsed.data;
      const cmd: Command = {
        name,
        scope,
        sourcePath: `${dir.label}/${rel}`,
        body: openCodePlaceholders.toCanonical(trimBody(parsed.body)),
      };
      const description = asString(data.description);
      if (description !== undefined) cmd.description = description;
      const agent = asString(data.agent);
      if (agent !== undefined) cmd.agent = agent;
      const model = asString(data.model);
      const variant = asString(data.variant);
      if (model !== undefined) {
        cmd.model = model.includes('#') || variant === undefined ? model : `${model}#${variant}`;
      }
      const mappedKeys = new Set(['description', 'agent', 'model', 'variant', 'subtask', 'subagent']);
      const extraFm: Record<string, unknown> = {};
      if (data.subagent !== undefined) extraFm.subagent = data.subagent;
      else if (data.subtask !== undefined) extraFm.subagent = data.subtask;
      if (model === undefined && variant !== undefined) extraFm.variant = variant;
      for (const [k, v] of Object.entries(data)) {
        if (!mappedKeys.has(k)) extraFm[k] = v;
      }
      setItemExtra(cmd, ADAPTER_ID, { frontmatter: extraFm });
      byName.set(name, cmd);
    }
  }

  // JSON/JSONC `commands` (V2) and `command` (V1) objects.
  for (const [configKey, sourceLabel] of [
    ['command', 'opencode.json#command'],
    ['commands', 'opencode.json#commands'],
  ] as const) {
    const mapRaw = config[configKey];
    if (mapRaw === undefined) continue;
    if (!isPlainObject(mapRaw)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'commands', `opencode config "${configKey}" is not an object; skipped`, configKey),
      );
      continue;
    }
    for (const [id, entryRaw] of Object.entries(mapRaw)) {
      if (!isPlainObject(entryRaw)) continue;
      const template = asString(entryRaw.template);
      if (template === undefined) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'commands', `OpenCode JSON command '${id}' has no template; skipped`, id),
        );
        continue;
      }
      const name = claim(toKebab(id, 'command'), id, `${sourceLabel}.${id}`);
      const cmd: Command = {
        name,
        scope,
        sourcePath: sourceLabel,
        body: openCodePlaceholders.toCanonical(trimBody(template)),
      };
      const description = asString(entryRaw.description);
      if (description !== undefined) cmd.description = description;
      const agent = asString(entryRaw.agent);
      if (agent !== undefined) cmd.agent = agent;
      const model = asString(entryRaw.model);
      const variant = asString(entryRaw.variant);
      if (model !== undefined) {
        cmd.model = model.includes('#') || variant === undefined ? model : `${model}#${variant}`;
      }
      const mappedKeys = new Set(['template', 'description', 'agent', 'model', 'variant', 'subtask', 'subagent']);
      const extraFm: Record<string, unknown> = {};
      if (entryRaw.subagent !== undefined) extraFm.subagent = entryRaw.subagent;
      else if (entryRaw.subtask !== undefined) extraFm.subagent = entryRaw.subtask;
      if (model === undefined && variant !== undefined) extraFm.variant = variant;
      for (const [k, v] of Object.entries(entryRaw)) {
        if (mappedKeys.has(k)) continue;
        extraFm[k] = v;
      }
      setItemExtra(cmd, ADAPTER_ID, { frontmatter: extraFm });
      byName.set(name, cmd);
    }
  }
  bundle.commands.push(...sortByName([...byName.values()]));
}

function parseOpencodeModel(
  raw: unknown,
): { model?: string; modelObject?: Record<string, unknown> } {
  if (typeof raw === 'string') return { model: raw };
  if (isPlainObject(raw)) {
    const providerID = asString(raw.providerID);
    const model = asString(raw.model);
    if (providerID && model) {
      const variant = asString(raw.variant);
      return {
        model: `${providerID}/${model}${variant ? `#${variant}` : ''}`,
        modelObject: stripUndefinedDeep(raw) as Record<string, unknown>,
      };
    }
  }
  return {};
}

async function readAgents(root: string, scope: Scope, config: Record<string, unknown>, bundle: Bundle): Promise<void> {
  const byName = new Map<string, Agent>();
  // As for commands: only the same id replaces an agent.
  const taken = new Map<string, string>();
  const claim = (id: string, sourcePath: string): string => {
    const name = toKebab(id, 'agent');
    const unique = claimName(taken, name, id);
    if (unique !== name) bundle.diagnostics.push(renamedDiagnostic('agents', name, unique, sourcePath));
    return unique;
  };
  const dirs: { abs: string; label: string; mode?: 'primary' }[] =
    scope === 'user'
      ? [{ abs: path.join(root, '.config', 'opencode', 'agents'), label: '.config/opencode/agents' }]
      : [
          { abs: path.join(root, '.opencode', 'agent'), label: '.opencode/agent' },
          { abs: path.join(root, '.opencode', 'agents'), label: '.opencode/agents' },
          // V1 folders whose agents are primary agents (opencode.md:357).
          { abs: path.join(root, '.opencode', 'mode'), label: '.opencode/mode', mode: 'primary' as const },
          { abs: path.join(root, '.opencode', 'modes'), label: '.opencode/modes', mode: 'primary' as const },
        ];
  for (const dir of dirs) {
    const files = (await walkFiles(dir.abs)).filter((f) => f.toLowerCase().endsWith('.md'));
    for (const rel of files) {
      const text = (await readTextIfExists(path.join(dir.abs, ...rel.split('/')))) ?? '';
      const parsed = parseFrontmatter(text);
      const data = parsed.data;
      const fmName = asString(data.name);
      const rawId = rel.replace(/\.(md|markdown)$/i, '');
      const name = claim(fmName ?? rawId, `${dir.label}/${rel}`);
      if (parsed.error) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'agents', `Agent '${name}' has invalid frontmatter: ${parsed.error}`, name),
        );
      }
      const description = asString(data.description) ?? '';
      const agent: Agent = {
        name,
        scope,
        sourcePath: `${dir.label}/${rel}`,
        description,
        body: trimBody(parsed.body),
      };
      const mode = asString(data.mode);
      const mappedKeys = new Set(['name', 'description', 'mode', 'model', 'variant']);
      const extraFm: Record<string, unknown> = {};
      if (mode === 'primary' || mode === 'subagent' || mode === 'all') {
        agent.mode = mode;
      } else if (data.mode !== undefined) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'agents', `Agent '${name}' has invalid mode '${mode ?? ''}'; preserved as extra field`, name),
        );
        extraFm.mode = data.mode;
      }
      if (dir.mode !== undefined) agent.mode = dir.mode;
      const modelParsed = parseOpencodeModel(data.model);
      const variant = asString(data.variant);
      let modelValue = modelParsed.model;
      if (modelValue !== undefined && variant !== undefined && !modelValue.includes('#') && modelParsed.modelObject === undefined) {
        modelValue = `${modelValue}#${variant}`;
      }
      if (modelValue !== undefined) agent.model = modelValue;
      if (modelValue === undefined && variant !== undefined) extraFm.variant = variant;
      for (const [k, v] of Object.entries(data)) {
        if (mappedKeys.has(k)) continue;
        extraFm[k] = v;
      }
      const extra: Record<string, unknown> = { frontmatter: extraFm };
      if (modelParsed.modelObject !== undefined) extra.modelObject = modelParsed.modelObject;
      setItemExtra(agent, ADAPTER_ID, extra);
      byName.set(name, agent);
    }
  }

  const applyConfigAgent = (id: string, entryRaw: Record<string, unknown>, sourceLabel: string, forcePrimary: boolean): void => {
    const name = claim(id, `${sourceLabel}.${id}`);
    const existing = byName.get(name);
    const agent: Agent = existing ?? {
      name,
      scope,
      sourcePath: sourceLabel,
      description: '',
      body: '',
    };
    if (asString(entryRaw.name) !== undefined) {
      bundle.diagnostics.push(
        diag('warn', 'lossy', 'agents', `JSON agent '${name}' has an ignored 'name' field (the config key is the agent ID); not carried over`, name, 'name'),
      );
    }
    const description = asString(entryRaw.description);
    if (description !== undefined) agent.description = description;
    const bodyText = asString(entryRaw.system) ?? asString(entryRaw.prompt);
    if (bodyText !== undefined) agent.body = trimBody(bodyText);
    const [, promptFile] = /^\{file:([^}]+)\}$/.exec(agent.body) ?? [];
    if (promptFile !== undefined) {
      bundle.diagnostics.push(diag('warn', 'unverified', 'agents', `The prompt of agent '${name}' is a reference to the file '${promptFile}', which only OpenCode follows; copy its text by hand`, name));
    }
    const mode = asString(entryRaw.mode);
    if (mode === 'primary' || mode === 'subagent' || mode === 'all') {
      agent.mode = mode;
    } else if (entryRaw.mode !== undefined) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', `JSON agent '${name}' has invalid mode '${mode ?? ''}'; ignored`, name),
      );
    } else if (forcePrimary) {
      agent.mode = 'primary';
    }
    const modelParsed = parseOpencodeModel(entryRaw.model);
    const variant = asString(entryRaw.variant);
    let modelValue = modelParsed.model;
    if (modelValue !== undefined && variant !== undefined && !modelValue.includes('#') && modelParsed.modelObject === undefined) {
      modelValue = `${modelValue}#${variant}`;
    }
    if (modelValue !== undefined) agent.model = modelValue;
    const extra = isPlainObject(existing?.extra?.[ADAPTER_ID]) ? copyPlainObject(existing!.extra![ADAPTER_ID]) : {};
    const extraFm = isPlainObject(extra.frontmatter) ? copyPlainObject(extra.frontmatter) : {};
    if (modelParsed.modelObject !== undefined) extra.modelObject = modelParsed.modelObject;
    if (modelValue === undefined && variant !== undefined) extraFm.variant = variant;
    const mappedKeys = new Set(['name', 'description', 'mode', 'model', 'system', 'prompt', 'variant']);
    for (const [k, v] of Object.entries(entryRaw)) {
      if (mappedKeys.has(k)) continue;
      if (isPlainObject(v) && isPlainObject(extraFm[k])) {
        extraFm[k] = { ...(extraFm[k] as Record<string, unknown>), ...v };
      } else {
        extraFm[k] = v;
      }
    }
    extra.frontmatter = extraFm;
    setItemExtra(agent, ADAPTER_ID, extra);
    byName.set(name, agent);
  };

  // V1 config maps: deprecated `mode` map (primary agents) and `agent` map.
  for (const [configKey, sourceLabel, forcePrimary] of [
    ['mode', 'opencode.json#mode', true],
    ['agent', 'opencode.json#agent', false],
  ] as const) {
    const mapRaw = config[configKey];
    if (mapRaw === undefined) continue;
    if (!isPlainObject(mapRaw)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', `opencode config "${configKey}" is not an object; skipped`, configKey),
      );
      continue;
    }
    for (const [id, entryRaw] of Object.entries(mapRaw)) {
      if (!isPlainObject(entryRaw)) continue;
      applyConfigAgent(id, entryRaw, sourceLabel, forcePrimary);
    }
  }
  // V2 `agents` map.
  if (config.agents !== undefined) {
    if (!isPlainObject(config.agents)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', 'opencode config "agents" is not an object; skipped', 'agents'),
      );
    } else {
      for (const [id, entryRaw] of Object.entries(config.agents)) {
        if (!isPlainObject(entryRaw)) continue;
        applyConfigAgent(id, entryRaw, 'opencode.json#agents', false);
      }
    }
  }
  bundle.agents.push(...sortByName([...byName.values()]));
}

async function readMcp(
  _root: string,
  scope: Scope,
  config: Record<string, unknown>,
  bundle: Bundle,
): Promise<void> {
  if (config.mcp === undefined) return;
  if (!isPlainObject(config.mcp)) {
    bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', 'opencode config "mcp" is not an object; skipped', 'mcp'));
    return;
  }
  const mcp = config.mcp;
  if (mcp.timeout !== undefined) {
    bundle.extra ??= {};
    const existing = isPlainObject(bundle.extra[ADAPTER_ID]) ? copyPlainObject(bundle.extra[ADAPTER_ID]) : {};
    existing.mcpTimeout = mcp.timeout;
    bundle.extra[ADAPTER_ID] = existing;
  }
  const entries = new Map<string, unknown>();
  // V1 servers directly under mcp.<name>
  for (const [k, v] of Object.entries(mcp)) {
    if (k === 'servers' || k === 'timeout') continue;
    if (isPlainObject(v)) entries.set(k, v);
  }
  if (mcp.servers !== undefined) {
    if (!isPlainObject(mcp.servers)) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', 'opencode config "mcp.servers" is not an object; skipped', 'mcp.servers'));
    } else {
      for (const [k, v] of Object.entries(mcp.servers)) entries.set(k, v);
    }
  }
  const servers: McpServer[] = [];
  for (const [name, entryRaw] of entries) {
    if (!isPlainObject(entryRaw)) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `MCP server '${name}' is not an object; skipped`, name));
      continue;
    }
    const entry = entryRaw;
    const typeRaw = asString(entry.type);
    if (typeRaw === undefined) {
      bundle.diagnostics.push(
        diag('warn', 'dropped', 'mcp', `MCP server '${name}' has no type; OpenCode requires type local|remote; dropped`, name),
      );
      continue;
    }
    if (typeRaw !== 'local' && typeRaw !== 'remote') {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'mcp', `MCP server '${name}' has unknown type '${typeRaw}'; skipped`, name),
      );
      continue;
    }
    const server: McpServer = {
      name,
      scope,
      sourcePath: 'opencode.json',
      transport: typeRaw === 'local' ? 'stdio' : 'http',
    };
    const mappedKeys = new Set<string>();
    if (typeRaw === 'local') {
      mappedKeys.add('type');
      mappedKeys.add('command');
      mappedKeys.add('cwd');
      mappedKeys.add('environment');
      mappedKeys.add('disabled');
      mappedKeys.add('enabled');
      mappedKeys.add('timeout');
      const commandRaw = entry.command;
      if (Array.isArray(commandRaw) && commandRaw.length > 0 && commandRaw.every((c) => typeof c === 'string')) {
        server.command = commandRaw[0] as string;
        if (commandRaw.length > 1) server.args = commandRaw.slice(1) as string[];
      } else {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'mcp', `Local MCP server '${name}' has no valid command array; skipped`, name),
        );
        continue;
      }
      const cwd = asString(entry.cwd);
      if (cwd !== undefined) server.cwd = cwd;
      const environment = asStringRecord(entry.environment);
      if (environment !== undefined && Object.keys(environment).length > 0) server.env = environment;
    } else {
      mappedKeys.add('type');
      mappedKeys.add('url');
      mappedKeys.add('headers');
      mappedKeys.add('disabled');
      mappedKeys.add('enabled');
      mappedKeys.add('timeout');
      const url = asString(entry.url);
      if (url === undefined) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'mcp', `Remote MCP server '${name}' has no url; skipped`, name),
        );
        continue;
      }
      server.url = url;
      const headers = asStringRecord(entry.headers);
      if (headers !== undefined && Object.keys(headers).length > 0) server.headers = headers;
    }
    // V1 uses `enabled`; V2 uses `disabled`.
    if (typeof entry.enabled === 'boolean') server.enabled = entry.enabled;
    else if (typeof entry.disabled === 'boolean') server.enabled = !entry.disabled;
    if (entry.timeout !== undefined) {
      if (typeof entry.timeout === 'number' && Number.isFinite(entry.timeout) && entry.timeout >= 0) {
        server.timeoutMs = entry.timeout; // V1 single timeout (ms)
      } else if (isPlainObject(entry.timeout)) {
        // `startup` goes to startupTimeoutMs; `catalog` has no equivalent elsewhere.
        if (typeof entry.timeout.execution === 'number') server.timeoutMs = entry.timeout.execution;
      }
    }
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entry)) {
      if (mappedKeys.has(k)) continue;
      extra[k] = v;
    }
    if (isPlainObject(entry.timeout)) extra.timeoutObject = entry.timeout;
    promoteMcpFields(ADAPTER_ID, server, extra);
    setItemExtra(server, ADAPTER_ID, extra);
    servers.push(server);
  }
  bundle.mcpServers.push(...sortByName(servers));
}

function isValidEffect(v: unknown): v is Effect {
  return v === 'allow' || v === 'ask' || v === 'deny';
}

function readPermissions(config: Record<string, unknown>, bundle: Bundle): void {
  const ctx: ToolContext = { mcpServers: bundle.mcpServers.map((s) => s.name) };
  const ordered: NonNullable<Permissions['ordered']> = [];
  const permissions: Permissions = { allow: [], ask: [], deny: [], ordered };
  const add = (effect: Effect, rule: string): void => {
    permissions[effect].push(rule);
    ordered.push({ effect, rule });
  };
  const effectsSeen = new Set<Effect>();

  // V2 native ordered `permissions` array.
  if (config.permissions !== undefined) {
    if (!Array.isArray(config.permissions)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'permissions', 'opencode config "permissions" is not an array (V2 expects ordered rules); skipped', 'permissions'),
      );
    } else {
      for (const ruleRaw of config.permissions) {
        if (!isPlainObject(ruleRaw)) {
          bundle.diagnostics.push(diag('warn', 'parse-error', 'permissions', 'OpenCode permission rule is not an object; skipped', 'permissions'));
          continue;
        }
        const action = asString(ruleRaw.action);
        const resource = asString(ruleRaw.resource);
        const effect = ruleRaw.effect;
        if (action === undefined || resource === undefined || !isValidEffect(effect)) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'permissions', 'OpenCode permission rule needs string action, resource and effect allow|ask|deny; skipped', 'permissions'),
          );
          continue;
        }
        const item = `${action}(${resource})`;
        const canonicalAction = opencodeActionToCanonical(action, ctx, bundle.diagnostics, item);
        add(effect, formatRuleString(canonicalAction, resource));
        effectsSeen.add(effect);
      }
    }
    if (effectsSeen.size > 1) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'lossy',
          'permissions',
          'OpenCode ordered permission rules (last match wins) lose cross-effect ordering when grouped into canonical allow/ask/deny lists',
          'permissions',
          'order',
        ),
      );
    }
    bundle.permissions = permissions;
    return;
  }

  // V1 `permission`: string shorthand or tool -> action|pattern-object map.
  if (config.permission === undefined) return;
  const v1 = config.permission;
  if (typeof v1 === 'string') {
    if (isValidEffect(v1)) {
      add(v1, '*(*)');
      bundle.permissions = permissions;
    } else {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'permissions', `opencode config "permission" has invalid action '${v1}'; skipped`, 'permission'),
      );
    }
    return;
  }
  if (!isPlainObject(v1)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'permissions', 'opencode config "permission" is not an object or allow|ask|deny string; skipped', 'permission'),
    );
    return;
  }
  for (const [key, valueRaw] of Object.entries(v1)) {
    const canonicalKey = opencodeV1KeyToCanonical(key, ctx, bundle.diagnostics, key);
    if (typeof valueRaw === 'string') {
      if (!isValidEffect(valueRaw)) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'permissions', `OpenCode V1 permission '${key}' has invalid action '${valueRaw}'; skipped`, key),
        );
        continue;
      }
      add(valueRaw, formatRuleString(canonicalKey, '*'));
      effectsSeen.add(valueRaw);
      continue;
    }
    if (isPlainObject(valueRaw)) {
      for (const [pattern, effectRaw] of Object.entries(valueRaw)) {
        if (!isValidEffect(effectRaw)) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'permissions', `OpenCode V1 permission '${key}' pattern '${pattern}' has invalid action; skipped`, `${key}(${pattern})`),
          );
          continue;
        }
        add(effectRaw, formatRuleString(canonicalKey, pattern));
        effectsSeen.add(effectRaw);
      }
      continue;
    }
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'permissions', `OpenCode V1 permission '${key}' value is not an action string or pattern map; skipped`, key),
    );
  }
  if (effectsSeen.size > 1) {
    bundle.diagnostics.push(
      diag(
        'warn',
        'lossy',
        'permissions',
        'OpenCode V1 per-tool permission rules (last match wins) lose cross-effect ordering when grouped into canonical allow/ask/deny lists',
        'permissions',
        'order',
      ),
    );
  }
  bundle.permissions = permissions;
}

async function read(root: string, opts: { scope: Scope; kinds: ArtifactKind[] }): Promise<Bundle> {
  const bundle = createBundle(ADAPTER_ID);
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const scope = opts.scope;
  const config = await loadConfig(root, scope, bundle.diagnostics);

  if (wantKind(kinds, 'instructions')) await readInstructions(root, scope, config, bundle);
  if (wantKind(kinds, 'skills')) await readSkills(root, scope, bundle);
  if (wantKind(kinds, 'commands')) await readCommands(root, scope, config, bundle);
  if (wantKind(kinds, 'agents')) await readAgents(root, scope, config, bundle);
  if (wantKind(kinds, 'mcp')) await readMcp(root, scope, config, bundle);
  if (wantKind(kinds, 'permissions')) readPermissions(config, bundle);
  // hooks: OpenCode has no declarative hook config to read (plugins are runtime code).

  // Preserve unconsumed top-level config keys for round-trip fidelity.
  const consumed = new Set([
    'instructions',
    'commands',
    'command',
    'agents',
    'agent',
    'mode',
    'mcp',
    'permissions',
    'permission',
  ]);
  const configExtra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config)) {
    if (consumed.has(k)) continue;
    configExtra[k] = v;
  }
  if (Object.keys(configExtra).length > 0) {
    bundle.extra ??= {};
    const existing = isPlainObject(bundle.extra[ADAPTER_ID]) ? copyPlainObject(bundle.extra[ADAPTER_ID]) : {};
    existing.config = configExtra;
    bundle.extra[ADAPTER_ID] = existing;
  }
  return bundle;
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

const V1_TOP_LEVEL_KEYS = new Set([
  '$schema',
  'username',
  'model',
  'small_model',
  'default_agent',
  'shell',
  'logLevel',
  'share',
  'autoupdate',
  'snapshot',
  'instructions',
  'skills',
  'reference',
  'agent',
  'mode',
  'command',
  'provider',
  'disabled_providers',
  'enabled_providers',
  'mcp',
  'plugin',
  'permission',
  'tools',
  'formatter',
  'lsp',
  'experimental',
  'tool_output',
  'compaction',
  'watcher',
  'attachment',
  'server',
  'keybinds',
  'theme',
  'tui',
  'subagent_depth',
]);

const V2_ONLY_TOP_LEVEL_KEYS = new Set([
  'permissions',
  'agents',
  'commands',
  'plugins',
  'providers',
  'policies',
  'snapshots',
  'media',
  'update',
]);

function sanitizeConfigExtraForV1(
  configExtra: Record<string, unknown>,
  diagnostics: Diagnostic[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(configExtra)) {
    if (k === 'skills') {
      if (Array.isArray(v)) {
        const paths: string[] = [];
        const urls: string[] = [];
        let dropped = 0;
        for (const entry of v) {
          if (typeof entry !== 'string') {
            dropped += 1;
            continue;
          }
          if (/^https?:\/\//i.test(entry)) urls.push(entry);
          else paths.push(entry);
        }
        const converted: Record<string, unknown> = {};
        if (paths.length > 0) converted.paths = paths;
        if (urls.length > 0) converted.urls = urls;
        out.skills = converted;
        if (dropped > 0) {
          diagnostics.push(
            diag('warn', 'lossy', 'permissions', `Config field 'skills' has ${dropped} non-string entr${dropped === 1 ? 'y' : 'ies'} that cannot be converted to OpenCode V1 skills {paths, urls}; not carried over`, 'config.skills', 'config.skills'),
          );
        }
      } else if (isPlainObject(v)) {
        out.skills = v;
      } else {
        diagnostics.push(
          diag('warn', 'lossy', 'permissions', `Config field 'skills' has an unsupported shape for OpenCode V1; not carried over`, 'config.skills', 'config.skills'),
        );
      }
      continue;
    }
    if (k === 'snapshots' && typeof v === 'boolean') {
      out.snapshot = v;
      continue;
    }
    if (k === 'references') {
      out.reference = v;
      continue;
    }
    if (k === 'media' && isPlainObject(v)) {
      out.attachment = v;
      continue;
    }
    if (k === 'update') {
      out.autoupdate = v === 'disable' ? false : v === 'notify' ? 'notify' : true;
      continue;
    }
    if (k === 'compaction' && isPlainObject(v) && ('keep' in v || 'buffer' in v)) {
      const converted: Record<string, unknown> = {};
      if (v.auto !== undefined) converted.auto = v.auto;
      if (isPlainObject(v.keep)) {
        if (typeof v.keep.tokens === 'number') converted.preserve_recent_tokens = v.keep.tokens;
        const extraKeep = Object.keys(v.keep).filter((x) => x !== 'tokens');
        if (extraKeep.length > 0) {
          diagnostics.push(
            diag('warn', 'lossy', 'permissions', `Config field 'compaction.keep.${extraKeep.join('/')}' is V2-only and cannot be expressed in OpenCode V1; not carried over`, 'config.compaction', `config.compaction.keep.${extraKeep.join('/')}`),
          );
        }
      }
      if (typeof v.buffer === 'number') converted.reserved = v.buffer;
      else if (v.buffer !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'permissions', `Config field 'compaction.buffer' value cannot be expressed in OpenCode V1; not carried over`, 'config.compaction', 'config.compaction.buffer'),
        );
      }
      out.compaction = converted;
      continue;
    }
    if (V2_ONLY_TOP_LEVEL_KEYS.has(k)) {
      diagnostics.push(
        diag('warn', 'lossy', 'permissions', `Config field '${k}' is a V2-only OpenCode construct that cannot be expressed in OpenCode V1; not carried over`, `config.${k}`, `config.${k}`),
      );
      continue;
    }
    if (!V1_TOP_LEVEL_KEYS.has(k)) {
      diagnostics.push(
        diag('warn', 'lossy', 'permissions', `Config field '${k}' is not recognized by OpenCode V1; not carried over`, `config.${k}`, `config.${k}`),
      );
      continue;
    }
    out[k] = v;
  }
  return out;
}

const V1_MCP_KEYS: Record<'local' | 'remote', Set<string>> = {
  local: new Set(['type', 'command', 'cwd', 'environment', 'enabled', 'timeout']),
  remote: new Set(['type', 'url', 'enabled', 'headers', 'oauth', 'timeout']),
};

const V1_OAUTH_KEYS: Record<string, string> = {
  clientId: 'clientId',
  clientSecret: 'clientSecret',
  callbackPort: 'callbackPort',
  redirectUri: 'redirectUri',
  scope: 'scope',
  client_id: 'clientId',
  client_secret: 'clientSecret',
  callback_port: 'callbackPort',
  redirect_uri: 'redirectUri',
};

function convertOAuthForV1(value: unknown, serverName: string, diagnostics: Diagnostic[]): unknown {
  if (value === false) return false;
  if (!isPlainObject(value)) {
    diagnostics.push(
      diag('warn', 'lossy', 'mcp', `Remote MCP server '${serverName}' oauth value is not false/object and cannot be expressed in OpenCode V1; not carried over`, serverName, 'oauth'),
    );
    return undefined;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    const mapped = V1_OAUTH_KEYS[k];
    if (!mapped) {
      diagnostics.push(
        diag('warn', 'lossy', 'mcp', `Remote MCP server '${serverName}' oauth field '${k}' is V2-only and cannot be expressed in OpenCode V1; not carried over`, serverName, `oauth.${k}`),
      );
      continue;
    }
    out[mapped] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The tools of an agent with their patterns as OpenCode understands them; a tool whose pattern would get wider is left out. */
function openCodeTools(bundle: Bundle, name: string, tools: string[], diagnostics: Diagnostic[]): string[] {
  if (bundle.source === ADAPTER_ID) return tools;
  return tools.flatMap((tool) => {
    const { tool: base, specifier } = parseRuleString(tool);
    if (specifier === undefined) return [tool];
    const notes: Diagnostic[] = [];
    const globs = (portableRule(bundle, 'allow', tool) ?? []).flatMap((rule) => {
      if (OPENCODE_PATH_KEYS.has(base === 'write' ? 'edit' : base)) return withoutDirectories(parseRuleString(rule).specifier ?? '*').flatMap((glob) => crossingGlob('allow', formatRuleString(base, glob), 'OpenCode', notes) ?? []);
      return base === 'webfetch' ? urlGlobs('allow', rule, 'OpenCode', notes) : [parseRuleString(rule).specifier ?? '*'];
    });
    if (globs.length === 0) diagnostics.push(diag('warn', 'lossy', 'agents', `Agent tool '${tool}' left out: this pattern would cover more in OpenCode`, name, 'tools'));
    return globs.map((glob) => formatRuleString(base, glob));
  });
}

function convertV2AgentPermissionsToV1(
  rules: unknown,
  _ctx: ToolContext,
  diagnostics: Diagnostic[],
  agentName: string,
): Record<string, unknown> | undefined {
  if (!Array.isArray(rules)) return undefined;
  const mapped: OrderedV1Rule[] = [];
  for (const ruleRaw of rules) {
    if (!isPlainObject(ruleRaw)) continue;
    const action = asString(ruleRaw.action);
    const resource = asString(ruleRaw.resource) ?? '*';
    const effect = ruleRaw.effect;
    if (action === undefined || !isValidEffect(effect)) continue;
    const key = opencodeV2ActionToV1Key(action, diagnostics, agentName, 'agents', effect);
    if (!key) continue;
    const isFlat = OPENCODE_V1_FLAT_ONLY_KEYS.has(key) && effect !== 'allow' && resource !== '*';
    if (isFlat) diagnostics.push(diag('warn', 'lossy', 'agents', `OpenCode V1 has no patterns for '${key}'; '${resource}' (${effect}) of agent '${agentName}' now covers every use of it`, agentName, 'permissions'));
    mapped.push({ key, pattern: isFlat ? '*' : resource, effect, rule: formatRuleString(key, resource) });
  }
  const entries = new Map<string, V1PermissionEntry>();
  const ordered = withV1Order(mapped, diagnostics, 'agents');
  for (const rule of ordered) addV1PermissionRule(entries, rule.key, rule.pattern, v1Effect(ordered, rule, true), diagnostics, agentName, 'agents');
  return v1PermissionObjectFromEntries(entries);
}

function splitModelForV1(
  agentModel: string | undefined,
  modelObject: unknown,
): { model?: string; variant?: string } {
  if (isPlainObject(modelObject)) {
    const providerID = asString(modelObject.providerID);
    const model = asString(modelObject.model);
    if (providerID && model) {
      const variant = asString(modelObject.variant);
      return variant !== undefined ? { model: `${providerID}/${model}`, variant } : { model: `${providerID}/${model}` };
    }
  }
  if (agentModel !== undefined) return splitModelVariant(agentModel);
  return {};
}

function plan(
  bundle: Bundle,
  opts: PlanOptions,
): { files: PlannedFile[]; diagnostics: Diagnostic[] } {
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const files = plannedFileMap();
  const diagnostics: Diagnostic[] = [];
  const ctx: ToolContext = { mcpServers: bundle.mcpServers.map((s) => s.name) };
  const rawConfigVersion = opts.options?.opencode?.configVersion;
  const configVersion: 1 | 2 =
    rawConfigVersion === 2 || rawConfigVersion === '2' || rawConfigVersion === 'v2' ? 2 : 1;

  const allItems = [
    ...bundle.instructions,
    ...bundle.rules,
    ...bundle.skills,
    ...bundle.commands,
    ...bundle.agents,
    ...bundle.mcpServers,
    ...bundle.hooks,
  ];
  const useUserLayout = bundle.scope === 'user' || allItems.some((i) => i.scope === 'user');
  const configPath = useUserLayout ? '.config/opencode/opencode.json' : 'opencode.json';
  const projectPrefix = (scope: Scope, base: string): string =>
    scope === 'user' ? `.config/opencode/${base}` : `.opencode/${base}`;

  const ocBundleExtra = isPlainObject(bundle.extra?.[ADAPTER_ID])
    ? (bundle.extra[ADAPTER_ID] as Record<string, unknown>)
    : {};
  const configExtra = copyPlainObject(ocBundleExtra.config);
  const mcpTimeout = ocBundleExtra.mcpTimeout;

  if (wantKind(kinds, 'permissions')) {
    reportForeignBundleExtras(ADAPTER_ID, bundle, diagnostics);
  }

  const configOut: Record<string, unknown> =
    configVersion === 1 ? sanitizeConfigExtraForV1(configExtra, diagnostics) : { ...configExtra };
  const configInstructions: string[] = [];

  // ---- instructions -------------------------------------------------------
  const pending = new Map<string, PendingInstructionFile>();
  if (wantKind(kinds, 'instructions')) {
    for (const ins of bundle.instructions) {
      reportForeignExtras(ADAPTER_ID, 'instructions', ins.name, ins.extra, diagnostics, ['file', 'instructionsEntry']);
      const iExtra = isPlainObject(ins.extra?.[ADAPTER_ID]) ? ins.extra[ADAPTER_ID] : {};
      const entry = asString(iExtra.instructionsEntry);
      if (entry !== undefined) {
        configInstructions.push(entry);
        if (isSimpleLocalPath(entry) && ins.body.length > 0 && safeRelFile(entry)) {
          filesMapPut(files, { path: entry, content: ins.body });
        }
        continue;
      }
      const fileHint = asString(iExtra.file);
      let rel: string;
      if (ins.scope === 'user') {
        rel = '.config/opencode/AGENTS.md';
      } else {
        const fileName = fileHint && (fileHint === 'CLAUDE.md' || fileHint === 'AGENT.md') ? fileHint : 'AGENTS.md';
        rel = joinPath(ins.dir, fileName);
      }
      const p = ensurePendingInstructionFile(pending, rel);
      p.instructionBodies.push(ins.body);
      p.instructionNames.push(ins.name);
    }
    if (configInstructions.length > 0) configOut.instructions = configInstructions;
  }

  // ---- rules fallback -----------------------------------------------------
  if (wantKind(kinds, 'rules')) {
    for (const rule of bundle.rules) {
      reportForeignExtras(ADAPTER_ID, 'rules', rule.name, rule.extra, diagnostics);
    }
    const fallback = planRulesAsInstructionSections(bundle.rules, ADAPTER_ID, {
      allowNestedDirs: true,
      nestedFileName: 'AGENTS.md',
    });
    diagnostics.push(...fallback.diagnostics);
    const ruleScope: Scope = bundle.rules[0]?.scope ?? 'project';
    for (const [dir, sections] of fallback.sectionsByDir) {
      let rel: string;
      if (ruleScope === 'user') rel = '.config/opencode/AGENTS.md';
      else rel = joinPath(dir, 'AGENTS.md');
      const p = ensurePendingInstructionFile(pending, rel);
      p.ruleSections.push(...sections);
    }
  }

  for (const [rel, p] of pending) {
    const parts: string[] = [];
    if (p.instructionBodies.length > 1) {
      diagnostics.push(
        diag(
          'warn',
          'lossy',
          'instructions',
          `Multiple instructions (${p.instructionNames.join(', ')}) merged into ${rel}; OpenCode has one AGENTS.md per directory`,
          rel,
        ),
      );
    }
    for (const b of p.instructionBodies) if (b.trim().length > 0) parts.push(b.trim());
    for (const s of p.ruleSections) if (s.trim().length > 0) parts.push(s.trim());
    const content = parts.length > 0 ? parts.join('\n\n') + '\n' : '';
    filesMapPut(files, { path: rel, content });
  }

  // ---- skills -------------------------------------------------------------
  if (wantKind(kinds, 'skills')) {
    for (const skill of bundle.skills) {
      reportForeignExtras(ADAPTER_ID, 'skills', skill.name, skill.extra, diagnostics);
      reportSkillPathsDropped(ADAPTER_ID, skill, diagnostics);
      const sExtra = isPlainObject(skill.extra?.[ADAPTER_ID]) ? skill.extra[ADAPTER_ID] : {};
      const extraFm = copyPlainObject(sExtra.frontmatter);
      let folder = toKebab(skill.name, 'skill');
      if (folder !== skill.name && typeof sExtra.dirName !== 'string') {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill name '${skill.name}' normalized to '${folder}' for OpenCode skill ID`, skill.name, 'name'),
        );
      }
      const dirName = asString(sExtra.dirName);
      if (dirName && !/[\\/\0\u0000-\u001f\u007f]/.test(dirName) && dirName !== '.' && dirName !== '..' && Buffer.byteLength(dirName, 'utf8') <= 200) folder = dirName;
      const fm: Record<string, unknown> = { ...extraFm };
      const displayName = asString(sExtra.name);
      if (configVersion === 1) {
        // V1 requires name == directory and a non-empty description (<=1024).
        fm.name = folder;
        if (displayName !== undefined && displayName !== folder) {
          diagnostics.push(
            diag('warn', 'lossy', 'skills', `Skill display name '${displayName}' cannot be expressed in OpenCode V1 (name must match the skill directory '${folder}'); using '${folder}'`, skill.name, 'name'),
          );
        }
        let desc = skill.description;
        if (desc.trim().length === 0) {
          diagnostics.push(
            diag('warn', 'lossy', 'skills', `Skill '${skill.name}' has no description; OpenCode V1 requires a non-empty description (using skill name)`, skill.name, 'description'),
          );
          desc = skill.name;
        }
        if (desc.length > 1024) {
          diagnostics.push(
            diag('warn', 'lossy', 'skills', `Description for '${skill.name}' is ${desc.length} chars; truncated to OpenCode V1's 1024-char limit`, skill.name, 'description'),
          );
          desc = desc.slice(0, 1024);
        }
        fm.description = desc;
        if (skill.metadata !== undefined && Object.keys(skill.metadata).length > 0) {
          const md: Record<string, unknown> = { ...skill.metadata };
          if (Object.prototype.hasOwnProperty.call(md, 'opencode/autoinvoke')) {
            diagnostics.push(
              diag('warn', 'lossy', 'skills', `Skill '${skill.name}' metadata.opencode/autoinvoke is V2-only and has no effect in OpenCode V1; not carried over`, skill.name, 'metadata'),
            );
            delete md['opencode/autoinvoke'];
          }
          if (Object.keys(md).length > 0) fm.metadata = md;
          else delete fm.metadata;
        } else {
          delete fm.metadata;
        }
        if (skill.disableModelInvocation !== undefined) {
          diagnostics.push(
            diag('warn', 'lossy', 'skills', `Skill '${skill.name}' disableModelInvocation cannot be expressed in OpenCode V1 (V1 has no skill auto-invocation control); not carried over`, skill.name, 'disableModelInvocation'),
          );
        }
        delete fm['disable-model-invocation'];
      } else {
        if (displayName !== undefined) fm.name = displayName;
        if (skill.description.length > 0) fm.description = skill.description;
        else delete fm.description;
        if (skill.metadata !== undefined && Object.keys(skill.metadata).length > 0) {
          const md: Record<string, unknown> = { ...skill.metadata };
          if (md['opencode/autoinvoke'] === 'false') md['opencode/autoinvoke'] = false;
          else if (md['opencode/autoinvoke'] === 'true') md['opencode/autoinvoke'] = true;
          fm.metadata = md;
        } else {
          delete fm.metadata;
        }
        const hasAuto = skill.metadata !== undefined && Object.prototype.hasOwnProperty.call(skill.metadata, 'opencode/autoinvoke');
        if (!hasAuto && skill.disableModelInvocation !== undefined) {
          fm['disable-model-invocation'] = skill.disableModelInvocation;
        } else {
          delete fm['disable-model-invocation'];
        }
      }
      if (skill.license !== undefined) fm.license = skill.license;
      if (skill.compatibility !== undefined) fm.compatibility = skill.compatibility;
      if (skill.allowedTools !== undefined && skill.allowedTools.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'skills',
            `Skill allowedTools (${skill.allowedTools.join(', ')}) are not supported in OpenCode skill frontmatter; not carried over`,
            skill.name,
            'allowedTools',
          ),
        );
        delete fm['allowed-tools'];
      }
      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, openCodeSkillPlaceholders, 'skills', skill, diagnostics);
      const base = projectPrefix(skill.scope, 'skills');
      const content = serializeFrontmatter(fm, bodyText.trim());
      filesMapPut(files, { path: `${base}/${folder}/SKILL.md`, content });
      for (const f of skill.files) {
        if (!safeRelFile(f.path)) {
          diagnostics.push(diag('warn', 'lossy', 'skills', `Supporting file '${f.path}' has an unsafe path and is not carried over`, skill.name, 'files'));
          continue;
        }
        filesMapPut(files, { path: `${base}/${folder}/${f.path}`, content: f.content });
      }
    }
  }

  // ---- commands -----------------------------------------------------------
  if (wantKind(kinds, 'commands')) {
    for (const cmd of bundle.commands) {
      reportForeignExtras(ADAPTER_ID, 'commands', cmd.name, cmd.extra, diagnostics);
      const cExtra = isPlainObject(cmd.extra?.[ADAPTER_ID]) ? cmd.extra[ADAPTER_ID] : {};
      const extraFm = copyPlainObject(cExtra.frontmatter);
      const fm: Record<string, unknown> = { ...extraFm };
      if (cmd.description !== undefined) fm.description = cmd.description;
      else delete fm.description;
      if (cmd.agent !== undefined) fm.agent = cmd.agent;
      else delete fm.agent;
      if (configVersion === 1) {
        if (fm.subagent !== undefined) {
          const subagent = fm.subagent;
          delete fm.subagent;
          if (fm.subtask === undefined) fm.subtask = subagent;
          diagnostics.push(
            diag(
              'warn',
              'lossy',
              'commands',
              `Command '${cmd.name}' V2 'subagent' frontmatter mapped to OpenCode V1 'subtask' (V2 always-background subagent semantics differ slightly in V1)`,
              cmd.name,
              'frontmatter.subagent',
            ),
          );
        }
        if (fm.template !== undefined) {
          delete fm.template;
          diagnostics.push(
            diag('warn', 'lossy', 'commands', `Command '${cmd.name}' frontmatter 'template' is invalid in OpenCode V1 markdown commands (the body is the template); not carried over`, cmd.name, 'frontmatter.template'),
          );
        }
      }
      if (cmd.model !== undefined) {
        const model = resolveModel(
          ADAPTER_ID,
          'commands',
          cmd.name,
          cmd.model,
          opts.modelMap,
          diagnostics,
          `Model '${cmd.model}' for command '${cmd.name}' passed through verbatim; verify it is valid for OpenCode`,
        );
        if (configVersion === 1) {
          const split = splitModelVariant(model);
          fm.model = split.model;
          if (split.variant !== undefined) fm.variant = split.variant;
          else delete fm.variant;
        } else {
          fm.model = model;
        }
      } else {
        delete fm.model;
      }
      if (cmd.argumentHint !== undefined && cmd.argumentHint.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command argumentHint '${cmd.argumentHint}' is not supported in OpenCode commands; not carried over`, cmd.name, 'argumentHint'),
        );
      }
      if (cmd.allowedTools !== undefined && cmd.allowedTools.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command allowedTools (${cmd.allowedTools.join(', ')}) are not supported in OpenCode commands; not carried over`, cmd.name, 'allowedTools'),
        );
      }
      const safeName = toKebab(cmd.name, 'command');
      if (safeName !== cmd.name) {
        diagnostics.push(diag('warn', 'lossy', 'commands', `Command name '${cmd.name}' normalized to '${safeName}' for OpenCode command path`, cmd.name, 'name'));
      }
      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, openCodePlaceholders, 'commands', cmd, diagnostics);
      const content = serializeFrontmatter(fm, bodyText.trim());
      const base = projectPrefix(cmd.scope, 'commands');
      filesMapPut(files, { path: `${base}/${safeName}.md`, content });
    }
  }

  // ---- agents -------------------------------------------------------------
  if (wantKind(kinds, 'agents')) {
    for (const agent of bundle.agents) {
      reportForeignExtras(ADAPTER_ID, 'agents', agent.name, agent.extra, diagnostics);
      const aExtra = isPlainObject(agent.extra?.[ADAPTER_ID]) ? agent.extra[ADAPTER_ID] : {};
      const extraFm = copyPlainObject(aExtra.frontmatter);
      const safeName = toKebab(agent.name, 'agent');
      if (safeName !== agent.name) {
        diagnostics.push(diag('warn', 'lossy', 'agents', `Agent name '${agent.name}' normalized to '${safeName}' for OpenCode agent path`, agent.name, 'name'));
      }
      const fm: Record<string, unknown> = { ...extraFm };
      if (agent.description.length > 0) fm.description = agent.description;
      else delete fm.description;
      if (agent.mode !== undefined) {
        fm.mode = agent.mode;
      } else if (bundle.source !== ADAPTER_ID) {
        fm.mode = 'subagent';
        diagnostics.push(
          diag('warn', 'approximated', 'agents', `Agent '${agent.name}' mode defaulted to 'subagent' for OpenCode (source agents behave as subagents)`, agent.name, 'mode'),
        );
      } else {
        delete fm.mode;
      }
      const agentModel =
        agent.model === undefined
          ? undefined
          : resolveModel(
              ADAPTER_ID,
              'agents',
              agent.name,
              agent.model,
              opts.modelMap,
              diagnostics,
              `Model '${agent.model}' for agent '${agent.name}' passed through verbatim; verify it is valid for OpenCode`,
            );
      // The original model object only describes the model it was read with.
      const modelObject = agentModel === agent.model ? aExtra.modelObject : undefined;
      if (configVersion === 1) {
        if (fm.permissions !== undefined) {
          const converted = convertV2AgentPermissionsToV1(fm.permissions, ctx, diagnostics, agent.name);
          delete fm.permissions;
          if (converted !== undefined) {
            fm.permission = isPlainObject(fm.permission) ? { ...(fm.permission as Record<string, unknown>), ...converted } : converted;
          }
        }
        if (fm.request !== undefined) {
          delete fm.request;
          diagnostics.push(
            diag('warn', 'lossy', 'agents', `Agent '${agent.name}' field 'request' is V2-only and cannot be expressed in OpenCode V1; not carried over`, agent.name, 'request'),
          );
        }
        if (fm.system !== undefined) {
          delete fm.system;
          diagnostics.push(
            diag('warn', 'lossy', 'agents', `Agent '${agent.name}' frontmatter 'system' is V2-only (the Markdown body is the V1 prompt); not carried over`, agent.name, 'frontmatter.system'),
          );
        }
        if (fm.disabled !== undefined) {
          const disabled = fm.disabled;
          delete fm.disabled;
          if (fm.disable === undefined) fm.disable = disabled;
        }
        const split = splitModelForV1(agentModel, modelObject);
        if (split.model !== undefined) {
          fm.model = split.model;
          if (split.variant !== undefined) fm.variant = split.variant;
          else delete fm.variant;
        } else {
          delete fm.model;
        }
      } else {
        if (isPlainObject(modelObject)) {
          fm.model = modelObject;
        } else if (agentModel !== undefined) {
          fm.model = agentModel;
        } else {
          delete fm.model;
        }
      }
      if (configVersion === 1) {
        if (fm.permission === undefined) {
          const toolsPresent = agent.tools !== undefined;
          const disallowed = agent.disallowedTools ?? [];
          if (toolsPresent || disallowed.length > 0) {
            const entries = new Map<string, V1PermissionEntry>();
            interface MappedAgentPermission {
              key: string;
              pattern: string;
              rule: string;
            }
            if (agent.tools !== undefined) {
              addV1PermissionRule(entries, '*', '*', 'deny', diagnostics, agent.name, 'agents');
              const allowed = planPermissionEffect<MappedAgentPermission>(
                ADAPTER_ID,
                'allow',
                openCodeTools(bundle, agent.name, agent.tools, diagnostics),
                diagnostics,
                {
                  ctx,
                  roundTrip: bundle.source === ADAPTER_ID ? { keepUnknown: (parsed, rule) => ({ key: parsed.tool, pattern: '*', rule }) } : undefined,
                  extraTools: OPENCODE_V1_EXTRA_PERMISSION_TOOLS,
                  mapRule: (parsed, tool) => {
                    const key = opencodeV1KeyFromCanonical(parsed.tool, ctx, diagnostics, agent.name, 'agents', 'allow');
                    if (key === undefined) return undefined;
                    return { key, pattern: parsed.specifier ?? '*', rule: tool };
                  },
                  key: (mapped) => `${mapped.key}\u0000${mapped.pattern}`,
                },
              );
              for (const mapped of allowed) {
                addV1PermissionRule(entries, mapped.key, mapped.pattern, 'allow', diagnostics, mapped.rule, 'agents');
              }
            }
            const denied = planPermissionEffect<MappedAgentPermission>(
              ADAPTER_ID,
              'deny',
              disallowed,
              diagnostics,
              {
                ctx,
                roundTrip: bundle.source === ADAPTER_ID ? { keepUnknown: (parsed, rule) => ({ key: parsed.tool, pattern: '*', rule }) } : undefined,
                extraTools: OPENCODE_V1_EXTRA_PERMISSION_TOOLS,
                mapRule: (parsed) => {
                  const key = opencodeV1KeyFromCanonical(parsed.tool, ctx, diagnostics, agent.name, 'agents', 'deny');
                  if (key === undefined) return undefined;
                  return { key, pattern: parsed.specifier ?? '*', rule: parsed.tool };
                },
                key: (mapped) => `${mapped.key}\u0000${mapped.pattern}`,
              },
            );
            for (const mapped of denied) {
              addV1PermissionRule(entries, mapped.key, mapped.pattern, 'deny', diagnostics, mapped.rule, 'agents');
            }
            fm.permission = v1PermissionObjectFromEntries(entries);
            diagnostics.push(
              diag(
                'warn',
                'approximated',
                'agents',
                `Agent '${agent.name}' tools/disallowedTools approximated as OpenCode V1 permission rules`,
                agent.name,
                'tools/disallowedTools',
              ),
            );
          }
        }
      } else if (fm.permissions === undefined) {
        const toolsPresent = agent.tools !== undefined;
        const disallowed = agent.disallowedTools ?? [];
        if (toolsPresent || disallowed.length > 0) {
          interface MappedAgentRule {
            action: string;
            resource: string;
            effect: Effect;
          }
          const rules: MappedAgentRule[] = [];
          if (agent.tools !== undefined) {
            rules.push({ action: '*', resource: '*', effect: 'deny' });
            const allowed = planPermissionEffect<MappedAgentRule>(
              ADAPTER_ID,
              'allow',
              openCodeTools(bundle, agent.name, agent.tools, diagnostics),
              diagnostics,
              {
                ctx,
                roundTrip: bundle.source === ADAPTER_ID ? { keepUnknown: (parsed) => ({ action: parsed.tool, resource: '*', effect: 'allow' }) } : undefined,
                extraTools: [...OPENCODE_OPAQUE_ACTIONS],
                mapRule: (parsed) => {
                  const action = opencodeActionFromCanonical(parsed.tool, ctx, diagnostics, agent.name, 'agents', 'allow');
                  if (action === undefined) return undefined;
                  return { action, resource: parsed.specifier ?? '*', effect: 'allow' };
                },
                key: (mapped) => `${mapped.action}\u0000${mapped.resource}`,
              },
            );
            rules.push(...allowed);
          }
          const denied = planPermissionEffect<MappedAgentRule>(
            ADAPTER_ID,
            'deny',
            disallowed,
            diagnostics,
            {
              ctx,
              roundTrip: bundle.source === ADAPTER_ID ? { keepUnknown: (parsed) => ({ action: parsed.tool, resource: '*', effect: 'deny' }) } : undefined,
              extraTools: [...OPENCODE_OPAQUE_ACTIONS],
              mapRule: (parsed) => {
                const action = opencodeActionFromCanonical(parsed.tool, ctx, diagnostics, agent.name, 'agents', 'deny');
                if (action === undefined) return undefined;
                return { action, resource: parsed.specifier ?? '*', effect: 'deny' };
              },
              key: (mapped) => `${mapped.action}\u0000${mapped.resource}`,
            },
          );
          rules.push(...denied);
          fm.permissions = rules;
          diagnostics.push(
            diag(
              'warn',
              'approximated',
              'agents',
              `Agent '${agent.name}' tools/disallowedTools approximated as OpenCode agent permissions rules`,
              agent.name,
              'tools/disallowedTools',
            ),
          );
        }
      }
      const content = serializeFrontmatter(fm, agent.body.trim());
      const base = projectPrefix(agent.scope, 'agents');
      filesMapPut(files, { path: `${base}/${safeName}.md`, content });
    }
  }

  // ---- MCP ----------------------------------------------------------------
  const mcpOut: Record<string, unknown> = {};
  let mcpAny = false;
  if (wantKind(kinds, 'mcp')) {
    for (const server of portableMcpServers(ADAPTER_ID, bundle, diagnostics)) {
      reportForeignExtras(ADAPTER_ID, 'mcp', server.name, server.extra, diagnostics);
      const sExtra = nativeMcpFields(ADAPTER_ID, bundle, server, diagnostics);
      if (server.transport === 'sse') {
        diagnostics.push(
          diag('warn', 'dropped', 'mcp', `OpenCode has no SSE MCP transport; server '${server.name}' dropped`, server.name),
        );
        continue;
      }
      const timeoutObject = sExtra.timeoutObject;
      if (server.transport === 'stdio') {
        if (!server.command) {
          diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no command for stdio transport; dropped`, server.name));
          continue;
        }
      } else {
        if (!server.url) {
          diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no url for http transport; dropped`, server.name));
          continue;
        }
      }
      let entry: Record<string, unknown>;
      if (configVersion === 1) {
        // Native V1 entry: servers directly under `mcp.<name>`, `enabled`
        // instead of `disabled`, single numeric `timeout`, camelCase OAuth.
        entry = {};
        const allowedKeys = V1_MCP_KEYS[server.transport === 'stdio' ? 'local' : 'remote'];
        for (const [k, v] of Object.entries(sExtra)) {
          if (
            k === 'timeoutObject' ||
            k === 'enabled' ||
            k === 'disabled' ||
            k === 'timeout' ||
            k === 'type' ||
            k === 'command' ||
            k === 'cwd' ||
            k === 'environment' ||
            k === 'url' ||
            k === 'headers'
          ) {
            continue;
          }
          if (k === 'oauth') {
            if (server.transport !== 'stdio') {
              const oauth = convertOAuthForV1(v, server.name, diagnostics);
              if (oauth !== undefined) entry.oauth = oauth;
            } else {
              diagnostics.push(
                diag('warn', 'lossy', 'mcp', `Local MCP server '${server.name}' has oauth, which OpenCode V1 only supports on remote servers; not carried over`, server.name, 'oauth'),
              );
            }
            continue;
          }
          if (!allowedKeys.has(k)) {
            diagnostics.push(
              diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' field '${k}' is not representable in OpenCode V1; not carried over`, server.name, k),
            );
            continue;
          }
          entry[k] = v;
        }
        if (server.transport === 'stdio') {
          entry.type = 'local';
          entry.command = [server.command, ...(server.args ?? [])];
          if (server.cwd !== undefined) entry.cwd = server.cwd;
          if (server.env && Object.keys(server.env).length > 0) entry.environment = server.env;
        } else {
          entry.type = 'remote';
          entry.url = server.url;
          if (server.headers && Object.keys(server.headers).length > 0) entry.headers = server.headers;
          if (server.cwd !== undefined) {
            diagnostics.push(
              diag('warn', 'lossy', 'mcp', `Remote MCP server '${server.name}' has cwd, which OpenCode does not support; not carried over`, server.name, 'cwd'),
            );
          }
        }
        if (server.enabled !== undefined) entry.enabled = server.enabled;
        const isStartupWritten = isPlainObject(timeoutObject) && typeof timeoutObject.startup === 'number' && ['execution', 'catalog'].every((k) => typeof timeoutObject[k] !== 'number');
        if (timeoutObject !== undefined && isPlainObject(timeoutObject)) {
          const nums = ['startup', 'catalog', 'execution']
            .map((k) => timeoutObject[k])
            .filter((v): v is number => typeof v === 'number');
          const chosen =
            typeof timeoutObject.execution === 'number'
              ? timeoutObject.execution
              : typeof timeoutObject.catalog === 'number'
                ? timeoutObject.catalog
                : typeof timeoutObject.startup === 'number'
                  ? timeoutObject.startup
                  : undefined;
          if (chosen !== undefined) {
            entry.timeout = chosen;
            const extraKeys = Object.keys(timeoutObject).filter((k) => !['startup', 'catalog', 'execution'].includes(k));
            if (new Set(nums).size > 1 || extraKeys.length > 0) {
              diagnostics.push(
                diag(
                  'warn',
                  'lossy',
                  'mcp',
                  `MCP server '${server.name}' V2 timeout object collapsed to OpenCode V1 single timeout ${chosen}ms; per-purpose timeouts are lost`,
                  server.name,
                  'timeoutMs',
                ),
              );
            }
          }
        } else if (server.timeoutMs !== undefined) {
          entry.timeout = server.timeoutMs;
        }
        if (server.startupTimeoutMs !== undefined && !isStartupWritten) {
          diagnostics.push(
            diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has startupTimeoutMs, which OpenCode V1 has no separate field for; not carried over`, server.name, 'startupTimeoutMs'),
          );
        }
      } else {
        entry = { ...sExtra };
        delete entry.timeoutObject;
        if (server.transport === 'stdio') {
          entry.type = 'local';
          entry.command = [server.command, ...(server.args ?? [])];
          if (server.cwd !== undefined) entry.cwd = server.cwd;
          if (server.env && Object.keys(server.env).length > 0) entry.environment = server.env;
        } else {
          entry.type = 'remote';
          entry.url = server.url;
          if (server.headers && Object.keys(server.headers).length > 0) entry.headers = server.headers;
          if (server.cwd !== undefined) {
            diagnostics.push(diag('warn', 'lossy', 'mcp', `Remote MCP server '${server.name}' has cwd, which OpenCode does not support; not carried over`, server.name, 'cwd'));
          }
        }
        if (server.enabled !== undefined) entry.disabled = !server.enabled;
        if (timeoutObject !== undefined) {
          entry.timeout = timeoutObject;
        } else if (server.timeoutMs !== undefined || server.startupTimeoutMs !== undefined) {
          entry.timeout = stripUndefinedDeep({ startup: server.startupTimeoutMs, execution: server.timeoutMs });
          if (server.timeoutMs !== undefined) {
            diagnostics.push(
              diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' timeoutMs mapped to OpenCode timeout.execution`, server.name, 'timeoutMs'),
            );
          }
        }
      }
      if ((server.includeTools && server.includeTools.length > 0) || (server.excludeTools && server.excludeTools.length > 0)) {
        diagnostics.push(
          diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' uses includeTools/excludeTools, which OpenCode does not support; not carried over (use permission rules instead)`, server.name, 'includeTools/excludeTools'),
        );
      }
      const serialized = JSON.stringify({ env: server.env, headers: server.headers, command: server.command, args: server.args, url: server.url });
      if (/\$\{[A-Za-z_]/.test(serialized)) {
        diagnostics.push(
          diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' uses \${VAR} expansion; OpenCode uses {env:VAR} (defaults like \${VAR:-x} have no equivalent)`, server.name, 'value'),
        );
      }
      mcpOut[server.name] = entry;
      mcpAny = true;
    }
  }
  if (wantKind(kinds, 'mcp')) {
    if (configVersion === 1) {
      if (mcpAny) configOut.mcp = mcpOut;
      if (mcpTimeout !== undefined) {
        let timeoutNum: number | undefined;
        if (typeof mcpTimeout === 'number') {
          timeoutNum = mcpTimeout;
        } else if (isPlainObject(mcpTimeout)) {
          const nums = ['startup', 'catalog', 'execution']
            .map((k) => mcpTimeout[k])
            .filter((v): v is number => typeof v === 'number');
          timeoutNum =
            typeof mcpTimeout.execution === 'number'
              ? mcpTimeout.execution
              : typeof mcpTimeout.catalog === 'number'
                ? mcpTimeout.catalog
                : typeof mcpTimeout.startup === 'number'
                  ? mcpTimeout.startup
                  : undefined;
          const extraKeys = Object.keys(mcpTimeout).filter((k) => !['startup', 'catalog', 'execution'].includes(k));
          if (timeoutNum !== undefined && (new Set(nums).size > 1 || extraKeys.length > 0)) {
            diagnostics.push(
              diag(
                'warn',
                'lossy',
                'mcp',
                `Global mcp.timeout object collapsed to OpenCode V1 experimental.mcp_timeout ${timeoutNum}ms; other timeout purposes are lost`,
                'mcp.timeout',
                'mcp.timeout',
              ),
            );
          }
        }
        if (timeoutNum !== undefined) {
          const experimental = isPlainObject(configOut.experimental) ? { ...(configOut.experimental as Record<string, unknown>) } : {};
          experimental.mcp_timeout = timeoutNum;
          configOut.experimental = experimental;
        }
      }
    } else if (mcpAny || mcpTimeout !== undefined) {
      const mcp: Record<string, unknown> = {};
      if (Object.keys(mcpOut).length > 0) mcp.servers = mcpOut;
      if (mcpTimeout !== undefined) mcp.timeout = mcpTimeout;
      configOut.mcp = mcp;
    }
  }

  // ---- hooks (unsupported -> dropped) --------------------------------------
  if (wantKind(kinds, 'hooks')) {
    for (const hook of bundle.hooks) {
      reportForeignExtras(ADAPTER_ID, 'hooks', hookItemName(hook), hook.extra, diagnostics);
      diagnostics.push(
        diag(
          'warn',
          'dropped',
          'hooks',
          configVersion === 1
            ? `OpenCode has no declarative hook configuration; hook for event '${hook.event}' (${hook.type} handler) cannot be converted and was dropped (reimplement as an OpenCode plugin hook)`
            : `OpenCode has no declarative hook configuration; hook for event '${hook.event}' (${hook.type} handler) cannot be converted and was dropped (reimplement as a V2 plugin hook)`,
          hookItemName(hook),
        ),
      );
    }
  }

  // ---- permissions --------------------------------------------------------
  if (wantKind(kinds, 'permissions') && bundle.permissions !== undefined) {
    const perms = bundle.permissions;
    const foreign = bundle.source !== ADAPTER_ID;
    let distinctEffects = 0;
    // The last match wins: the order of the source, or else broad rules first and then the stricter ones last.
    const inOrder = <T extends { rule: string; effect: Effect }>(mapped: T[]): T[] => {
      const place = ({ rule, effect }: T): number => {
        const own = perms.ordered?.findLastIndex((entry) => entry.rule === rule && entry.effect === effect) ?? -1;
        return own >= 0 ? own : foreign ? Math.min(specificity(rule), 2) : 0;
      };
      return mapped.map((item) => [place(item), item] as const).sort((a, b) => a[0] - b[0]).map(([, item]) => item);
    };
    if (configVersion === 1) {
      const entries = new Map<string, V1PermissionEntry>();
      interface MappedV1Rule {
        key: string;
        pattern: string;
        rule: string;
      }
      const allRules: OrderedV1Rule[] = [];
      for (const effect of ['allow', 'ask', 'deny'] as const) {
        if (perms[effect].length > 0) distinctEffects += 1;
        const mappedRules = planPermissionEffect<MappedV1Rule>(
          ADAPTER_ID,
          effect,
          perms[effect],
          diagnostics,
          {
            ctx,
            roundTrip: bundle.source === ADAPTER_ID ? { keepUnknown: (parsed, rule) => ({ key: parsed.tool, pattern: parsed.specifier ?? '*', rule }) } : undefined,
            extraTools: OPENCODE_V1_EXTRA_PERMISSION_TOOLS,
            mapRule: (parsed, rule) => {
              const key = opencodeV1KeyFromCanonical(parsed.tool, ctx, diagnostics, rule, 'permissions', effect);
              if (key === undefined) return undefined;
              if (parsed.tool.startsWith('mcp:') && parsed.specifier === undefined) {
                diagnostics.push(
                  diag(
                    'warn',
                    'lossy',
                    'permissions',
                    `OpenCode permission rules require an explicit resource; MCP rule '${rule}' written with pattern '*'`,
                    rule,
                    'pattern',
                  ),
                );
              }
              if (!foreign && effect !== 'allow' && OPENCODE_V1_FLAT_ONLY_KEYS.has(key) && (parsed.specifier ?? '*') !== '*') {
                diagnostics.push(diag('warn', 'lossy', 'permissions', `OpenCode V1 has no patterns for '${key}'; '${rule}' (${effect}) now covers every use of it`, rule, 'pattern'));
                return { key, pattern: '*', rule };
              }
              const pattern = foreign && OPENCODE_PATH_KEYS.has(key) ? crossingGlob(effect, rule, 'OpenCode', diagnostics) : (parsed.specifier ?? '*');
              return pattern === undefined ? undefined : { key, pattern, rule };
            },
            key: (mapped) => `${mapped.key}\u0000${mapped.pattern}`,
          },
        );
        allRules.push(...mappedRules.map((mapped) => ({ ...mapped, effect })));
      }
      const ordered = withV1Order(inOrder(allRules), diagnostics);
      for (const mapped of ordered) {
        addV1PermissionRule(entries, mapped.key, mapped.pattern, v1Effect(ordered, mapped, !foreign), diagnostics, mapped.rule);
      }
      if (distinctEffects > 1 && perms.ordered === undefined) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'permissions',
            'OpenCode V1 permissions are per-tool last-match-wins; canonical allow/ask/deny rules were emitted in allow→ask→deny order to approximate deny>ask>allow precedence',
            'permissions',
            'order',
          ),
        );
      }
      configOut.permission = v1PermissionObjectFromEntries(entries);
    } else {
      const rulesOut: { action: string; resource: string; effect: Effect; rule: string }[] = [];
      for (const effect of ['allow', 'ask', 'deny'] as const) {
        if (perms[effect].length > 0) distinctEffects += 1;
        const mappedRules = planPermissionEffect<{ action: string; resource: string; effect: Effect; rule: string }>(
          ADAPTER_ID,
          effect,
          perms[effect],
          diagnostics,
          {
            ctx,
            roundTrip: bundle.source === ADAPTER_ID ? { keepUnknown: (parsed, rule) => ({ action: parsed.tool, resource: parsed.specifier ?? '*', effect, rule }) } : undefined,
            extraTools: [...OPENCODE_OPAQUE_ACTIONS],
            mapRule: (parsed, rule) => {
              const action = opencodeActionFromCanonical(parsed.tool, ctx, diagnostics, rule, 'permissions', effect);
              if (action === undefined) return undefined;
              if (parsed.tool.startsWith('mcp:') && parsed.specifier === undefined) {
                diagnostics.push(
                  diag(
                    'warn',
                    'lossy',
                    'permissions',
                    `OpenCode permission rules require an explicit resource; MCP rule '${rule}' written with resource '*'`,
                    rule,
                    'pattern',
                  ),
                );
              }
              const resource = foreign && OPENCODE_PATH_KEYS.has(action) ? crossingGlob(effect, rule, 'OpenCode', diagnostics) : (parsed.specifier ?? '*');
              return resource === undefined ? undefined : { action, resource, effect, rule };
            },
            key: (mapped) => `${mapped.action}\u0000${mapped.resource}`,
          },
        );
        // Another harness spells a web address as `domain:example.com`, which is no URL pattern here.
        rulesOut.push(
          ...mappedRules.flatMap((mapped) =>
            foreign && mapped.action === 'webfetch'
              ? urlGlobs(effect, formatRuleString('webfetch', mapped.resource), 'OpenCode', diagnostics).map((resource) => ({ ...mapped, resource }))
              : [mapped],
          ),
        );
      }
      if (distinctEffects > 1 && perms.ordered === undefined) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'permissions',
            'OpenCode permissions are ordered last-match-wins; canonical allow/ask/deny rules were emitted in allow→ask→deny order to approximate deny>ask>allow precedence',
            'permissions',
            'order',
          ),
        );
      }
      configOut.permissions = inOrder(rulesOut).map(({ action, resource, effect }) => ({ action, resource, effect }));
    }
  }

  if (Object.keys(configOut).length > 0) {
    const content = JSON.stringify(configOut, null, 2) + '\n';
    filesMapPut(files, { path: configPath, content, merge: 'json' });
  }

  return { files: [...files.values()], diagnostics };
}

// ---------------------------------------------------------------------------
// Adapter export
// ---------------------------------------------------------------------------

export const opencodeAdapter: Adapter = {
  id: ADAPTER_ID,
  displayName: 'OpenCode',
  status: 'active',
  supports: {
    instructions: 'full',
    rules: 'none',
    skills: 'partial',
    commands: 'full',
    agents: 'partial',
    mcp: 'partial',
    hooks: 'none',
    permissions: 'partial',
  },
  async detect(root: string): Promise<boolean> {
    return (
      (await pathExists(path.join(root, 'opencode.json'))) ||
      (await pathExists(path.join(root, 'opencode.jsonc'))) ||
      (await pathExists(path.join(root, '.opencode')))
    );
  },
  read,
  plan,
};

export default opencodeAdapter;
