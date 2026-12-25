/**
 * Windsurf / Devin Desktop adapter
 * (authoritative reference: docs/research-final/windsurf.md).
 *
 * Windsurf is now Devin Desktop.  This adapter reads both the legacy
 * `.windsurf/` layout and the current `.devin/` layout (plus the AGENTS.md
 * standard files), and always writes the current Devin layout:
 *
 *  - instructions: AGENTS.md / AGENTS.local.md / AGENT.md / .windsurfrules /
 *    CLAUDE.md, `.devin/global_rules.md` (legacy `.windsurf/global_rules.md`
 *    fallback), nested AGENTS.md; user `~/.config/devin/AGENTS.md`, ...
 *  - rules: `.devin/rules/*.md` + legacy `.windsurf/rules/*.md`
 *    (`trigger`, `globs`, `description`)
 *  - skills: `.devin/skills/<name>/SKILL.md` + legacy `.windsurf/skills/`,
 *    `.agents/skills`
 *  - commands: legacy Cascade workflows (`.devin/workflows`, `.windsurf/workflows`)
 *    read; Devin Local has no workflows -> write fallback to skills
 *  - agents: `.devin/agents/<name>.md` or `<name>/AGENT.md`
 *  - MCP: `.devin/mcp_config.json` (+ `.local.json`), legacy
 *    `~/.codeium/windsurf/mcp_config.json` (read-only)
 *  - hooks: `.devin/hooks.v1.json` (event map, no wrapper), `hooks` key in
 *    `.devin/config*.json`, legacy `.windsurf/hooks.json` (read-only)
 *  - permissions: `.devin/config.json` permissions allow/ask/deny
 */

import * as path from 'node:path';
import {
  ALL_KINDS,
  canonicalToolList,
  claimName,
  copyPlainObject,
  createBundle,
  diag,
  filesMapPut,
  firstNonEmptyLine,
  hookItemName,
  isPlainObject,
  joinPath,
  kebabFromPath,
  normalizeMcpPart,
  permissionDropDiagnostic,
  plannedFileMap,
  planPermissionEffect,
  renamedDiagnostic,
  renderPlaceholders,
  reportForeignBundleExtras,
  reportForeignExtras,
  reportSkillPathsDropped,
  resolveHookMatcher,
  resolveModel,
  safeRelFile,
  setItemExtra,
  sortByName,
  toKebab,
  trimBody,
  wantKind,
  readHookMatcher,
} from './common.js';
import { commandPrefix, withoutPattern, isUrlPrefix } from './permission-rules.js';
import { nativeMcpFields, portableMcpServers, promoteMcpFields } from './mcp.js';
import {
  placeholderFallback,
  registerPlaceholderCodec,
  replaceCanonicalPlaceholders,
  type PlaceholderCodec,
} from '../ir/placeholders.js';
import {
  formatRuleString,
  fromCanonicalTool,
  isMcpCanonical,
  parseRuleString,
  registerToolMap,
  toCanonicalTool,
  type ToolContext,
} from '../ir/tools.js';
import { fromCanonicalEvent, registerEventMap, toCanonicalEvent } from '../ir/events.js';
import {
  asArguments,
  asString,
  asStringList,
  asStringRecord,
  parseFrontmatter,
  serializeFrontmatter,
} from '../util/frontmatter.js';
import {
  deepMerge,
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
  Hook,
  Instruction,
  McpServer,
  PlannedFile,
  PlanOptions,
  Rule,
  Scope,
  Skill,
  SkillFile,
} from '../ir/types.js';

const ADAPTER_ID = 'windsurf' as const;
const CTX_EMPTY: ToolContext = {};

// ---------------------------------------------------------------------------
// Tool, event and placeholder map registration
// ---------------------------------------------------------------------------

registerToolMap('windsurf', {
  toCanonical: {
    read: 'read',
    edit: 'edit',
    exec: 'bash',
    grep: 'grep',
    glob: 'glob',
    webfetch: 'webfetch',
    WebFetch: 'webfetch',
    websearch: 'websearch',
  },
  fromCanonical: {
    read: 'read',
    edit: 'edit',
    bash: 'exec',
    grep: 'grep',
    glob: 'glob',
    webfetch: 'webfetch',
    websearch: 'websearch',
  },
  mcp: {
    toCanonical(raw: string): string | undefined {
      if (raw === 'mcp__*') return 'mcp:*:*';
      const m = /^mcp__(.+?)__(.+)$/.exec(raw);
      if (!m) return undefined;
      const server = m[1] ?? '';
      const tool = m[2] ?? '';
      return `mcp:${server}:${tool}`;
    },
    fromCanonical(server: string, tool: string): string {
      if (server === '*' && tool === '*') return 'mcp__*';
      return `mcp__${normalizeMcpPart(server)}__${tool}`;
    },
  },
});

registerEventMap(
  'windsurf',
  {
    sessionStart: 'SessionStart',
    sessionEnd: 'SessionEnd',
    userPromptSubmit: 'UserPromptSubmit',
    preToolUse: 'PreToolUse',
    postToolUse: 'PostToolUse',
    stop: 'Stop',
    preCompact: 'PreCompact',
  },
  {
    // docs/research-final/windsurf.md:324: matcher applies only to tool events.
    preToolUse: 'toolName',
    postToolUse: 'toolName',
  },
);

export const windsurfPlaceholders: PlaceholderCodec = {
  id: 'windsurf',
  supports: { skills: [], commands: [] },
  toCanonical(text: string): string {
    // Devin/Windsurf documents no workflow/skill placeholder syntax.
    return text;
  },
  fromCanonical(text: string): { text: string; diagnostics: { code: 'lossy' | 'dropped'; message: string }[] } {
    const diagnostics: { code: 'lossy' | 'dropped'; message: string }[] = [];
    const out = replaceCanonicalPlaceholders(text, (token) => {
      diagnostics.push({
        code: 'lossy',
        message: `Devin/Windsurf documents no command/skill placeholder syntax; ${token.raw} replaced with readable text`,
      });
      return placeholderFallback(token);
    });
    return { text: out, diagnostics };
  },
};
registerPlaceholderCodec('windsurf', windsurfPlaceholders);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Canonicalize a Devin permission rule (`Read(**)`, `Exec(npm *)`, `mcp__s__t`, `edit`). */
function permissionRuleToCanonical(raw: string, diagnostics: Diagnostic[], item: string): string {
  const parsed = parseRuleString(raw);
  let tool: string;
  switch (parsed.tool) {
    case 'Read':
      tool = 'read';
      break;
    case 'Write':
      tool = 'write';
      break;
    case 'Exec':
      tool = 'bash';
      break;
    case 'Fetch':
      tool = 'webfetch';
      break;
    default: {
      const conv = toCanonicalTool(ADAPTER_ID, parsed.tool, CTX_EMPTY);
      if (!conv.known) {
        diagnostics.push(diag('warn', 'lossy', 'permissions', conv.notes[0] ?? `Unknown Devin permission tool '${parsed.tool}' passed through`, item, 'tool'));
      }
      tool = conv.name;
    }
  }
  return formatRuleString(tool, parsed.specifier);
}

/** Render a canonical permission rule in Devin config syntax. */
function permissionRuleFromCanonical(
  canonical: string,
  effect: 'allow' | 'ask' | 'deny',
  diagnostics: Diagnostic[],
  foreign: boolean,
): string | undefined {
  const parsed = parseRuleString(canonical);
  const tool = parsed.tool;
  const spec = parsed.specifier;
  if (tool === 'read') return formatRuleString(spec !== undefined ? 'Read' : 'read', spec);
  if (tool === 'write') {
    if (spec !== undefined) return formatRuleString('Write', spec);
    diagnostics.push(
      diag('warn', 'lossy', 'permissions', `Devin has no bare 'write' permission tool; canonical rule '${canonical}' written as 'edit'`, canonical, 'tool'),
    );
    return 'edit';
  }
  if (tool === 'edit') {
    if (spec === undefined) return 'edit';
    // A bare `edit` would allow (or deny) every file.
    diagnostics.push(
      diag('warn', 'lossy', 'permissions', `Devin matches paths of edits with Write(...) only; '${canonical}' written as 'Write(${spec})', which also covers new files`, canonical, 'tool'),
    );
    return formatRuleString('Write', spec);
  }
  if (tool === 'bash') {
    if (spec === undefined) return 'exec';
    const command = foreign ? commandPrefix(effect, canonical, spec, 'Devin', diagnostics) : spec;
    return command === undefined ? undefined : formatRuleString('Exec', command);
  }
  if (tool === 'webfetch') {
    if (spec !== undefined && foreign && !spec.startsWith('domain:') && !isUrlPrefix(spec)) {
      diagnostics.push(permissionDropDiagnostic(effect, canonical, `Permission rule '${canonical}' (${effect}): Devin takes a URLPattern, which reads this pattern in another way; dropped`));
      return undefined;
    }
    if (spec !== undefined) return formatRuleString('Fetch', spec);
    diagnostics.push(
      diag('warn', 'lossy', 'permissions', `Devin Fetch() requires a pattern; canonical '${canonical}' written as 'Fetch(*)'`, canonical, 'specifier'),
    );
    return 'Fetch(*)';
  }
  if (isMcpCanonical(tool)) {
    const conv = fromCanonicalTool(ADAPTER_ID, tool, CTX_EMPTY);
    if (!conv.known) {
      diagnostics.push(
        permissionDropDiagnostic(
          effect,
          canonical,
          `No Devin equivalent for canonical MCP tool '${tool}'; '${canonical}' dropped`,
        ),
      );
      return undefined;
    }
    if (spec !== undefined && !withoutPattern(effect, canonical, 'Devin', diagnostics)) return undefined;
    return conv.name;
  }
  if (tool === 'grep' || tool === 'glob') {
    if (spec !== undefined && !withoutPattern(effect, canonical, 'Devin', diagnostics)) return undefined;
    return tool;
  }
  const conv = fromCanonicalTool(ADAPTER_ID, tool, CTX_EMPTY);
  if (!conv.known) {
    diagnostics.push(
      permissionDropDiagnostic(
        effect,
        canonical,
        `No Devin equivalent for canonical tool '${tool}'; '${canonical}' dropped`,
      ),
    );
    return undefined;
  }
  if (spec !== undefined && !withoutPattern(effect, canonical, 'Devin', diagnostics)) return undefined;
  return conv.name;
}

/**
 * Map canonical tools to Devin tool names for allowed-tools lists (specifiers unsupported).
 * The list of a skill approves tools, so there `bash(git log *)` must not become
 * all of `exec`; the list of a subagent only says which tools it has.
 */
function windsurfToolsFromCanonical(
  tools: string[],
  kind: ArtifactKind,
  item: string,
  diagnostics: Diagnostic[],
  ctx: ToolContext,
  field?: string,
): string[] {
  const out: string[] = [];
  for (const token of tools) {
    const parsed = parseRuleString(token);
    if (kind !== 'agents' && parsed.specifier !== undefined && parsed.specifier !== '*') {
      diagnostics.push(
        diag('warn', 'lossy', kind, `Pre-approved tool '${token}' left out: Devin tool lists have no patterns, so it would approve every use of '${parsed.tool}'`, item, field),
      );
      continue;
    }
    const conv = fromCanonicalTool(ADAPTER_ID, parsed.tool, ctx);
    if (!conv.known) {
      diagnostics.push(diag('warn', 'lossy', kind, conv.notes[0] ?? `Tool '${token}' passed through`, item, field));
    }
    if (parsed.specifier !== undefined) {
      diagnostics.push(
        diag('warn', 'lossy', kind, `Devin tool lists do not support parenthesised specifiers; '(${parsed.specifier})' in '${token}' not carried over`, item, field),
      );
    }
    out.push(conv.name);
  }
  return out;
}

function combineGlobs(ruleName: string, globs: string[], diagnostics: Diagnostic[]): string {
  if (globs.length === 1) return globs[0] ?? '';
  const simple = globs.every((g) => !/[{}]/.test(g) && !g.includes(','));
  if (simple) {
    const joined = `{${globs.join(',')}}`;
    diagnostics.push(
      diag(
        'warn',
        'lossy',
        'rules',
        `Rule '${ruleName}' has multiple globs (${globs.join(', ')}); combined into brace pattern '${joined}' because Devin has a single globs string`,
        ruleName,
        'globs',
      ),
    );
    return joined;
  }
  diagnostics.push(
    diag(
      'warn',
      'lossy',
      'rules',
      `Rule '${ruleName}' has multiple globs with brace/comma characters; joined with commas (multi-glob support in Devin is UNVERIFIED)`,
      ruleName,
      'globs',
    ),
  );
  return globs.join(',');
}

function legacyCascadeEventToCanonical(raw: string): string {
  switch (raw) {
    case 'pre_user_prompt':
      return 'userPromptSubmit';
    case 'pre_read_code':
    case 'pre_write_code':
    case 'pre_run_command':
    case 'pre_mcp_tool_use':
      return 'preToolUse';
    case 'post_read_code':
    case 'post_write_code':
    case 'post_run_command':
    case 'post_mcp_tool_use':
      return 'postToolUse';
    case 'post_cascade_response':
    case 'post_cascade_response_with_transcript':
      return 'stop';
    case 'post_setup_worktree':
      return 'other:post_setup_worktree';
    default:
      return `other:${raw}`;
  }
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

const INSTRUCTION_NAMES = ['AGENTS.md', 'AGENTS.local.md', 'AGENT.md', '.windsurfrules', 'CLAUDE.md'];
const SKIP_DIRS = ['.devin', '.windsurf', '.claude', '.opencode', '.agents', 'dist', 'build', 'out', 'vendor', '.next'];

async function readInstructions(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const candidates: { rel: string; dir: string }[] = [];
  if (scope === 'project') {
    for (const name of INSTRUCTION_NAMES) candidates.push({ rel: name, dir: '' });
    const devinGlobal = await readTextIfExists(path.join(root, '.devin', 'global_rules.md'));
    if (devinGlobal !== undefined) {
      candidates.push({ rel: '.devin/global_rules.md', dir: '' });
    } else {
      const legacy = await readTextIfExists(path.join(root, '.windsurf', 'global_rules.md'));
      if (legacy !== undefined) candidates.push({ rel: '.windsurf/global_rules.md', dir: '' });
    }
    const dirs = await walkDirs(root, { skipDirs: SKIP_DIRS });
    for (const dir of dirs) {
      for (const name of INSTRUCTION_NAMES) candidates.push({ rel: joinPath(dir, name), dir });
    }
  } else {
    for (const rel of [
      '.config/devin/AGENTS.md',
      '.config/devin/AGENT.md',
      '.devin/global_rules.md',
      '.windsurf/global_rules.md',
      '.claude/CLAUDE.md',
      '.codeium/windsurf/memories/global_rules.md',
    ]) {
      candidates.push({ rel, dir: '' });
    }
  }
  const instructions: Instruction[] = [];
  for (const c of candidates) {
    const text = await readTextIfExists(path.join(root, ...c.rel.split('/')));
    if (text === undefined) continue;
    const ins: Instruction = {
      name: kebabFromPath(c.rel, false),
      scope,
      sourcePath: c.rel,
      dir: c.dir,
      body: text,
    };
    setItemExtra(ins, ADAPTER_ID, { file: c.rel });
    instructions.push(ins);
  }
  bundle.instructions.push(...instructions);
}

async function readRules(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const ruleRoots =
    scope === 'user'
      ? ['.devin/rules', '.windsurf/rules']
      : ['.devin/rules', '.windsurf/rules'];
  const seen = new Set<string>();
  const rules: Rule[] = [];
  for (const ruleRoot of ruleRoots) {
    const files = (await walkFiles(path.join(root, ...ruleRoot.split('/')))).filter((f) => f.toLowerCase().endsWith('.md'));
    for (const rel of files) {
      const sourcePath = `${ruleRoot}/${rel}`;
      let name = kebabFromPath(rel);
      if (seen.has(name)) {
        const alt = `${name}-${ruleRoot.startsWith('.windsurf') ? 'windsurf' : 'devin'}`;
        let unique = alt;
        let i = 2;
        while (seen.has(unique)) {
          unique = `${alt}-${i}`;
          i += 1;
        }
        bundle.diagnostics.push(
          diag('warn', 'lossy', 'rules', `Rule name '${name}' from ${sourcePath} collides with another rule and was renamed to '${unique}'`, name),
        );
        name = unique;
      }
      seen.add(name);
      const text = (await readTextIfExists(path.join(root, ...sourcePath.split('/')))) ?? '';
      const parsed = parseFrontmatter(text);
      if (parsed.error) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'rules', `Rule '${name}' has invalid frontmatter (${parsed.error}); treated as always-on`, name),
        );
      }
      const data = parsed.data;
      const triggerRaw = asString(data.trigger)?.trim();
      let activation: Rule['activation'] = 'always';
      let globs: string[] | undefined;
      let rawTrigger: string | undefined;
      if (triggerRaw === 'always_on' || triggerRaw === undefined || triggerRaw === '') {
        activation = 'always';
      } else if (triggerRaw === 'glob') {
        if (Array.isArray(data.globs)) {
          globs = asStringList(data.globs);
        } else if (typeof data.globs === 'string' && data.globs.trim().length > 0) {
          globs = [data.globs.trim()];
        }
        if (globs && globs.length > 0) activation = 'glob';
        else {
          activation = 'always';
          bundle.diagnostics.push(
            diag('warn', 'lossy', 'rules', `Rule '${name}' has trigger 'glob' without a globs pattern; treated as always-on`, name),
          );
        }
      } else if (triggerRaw === 'model_decision') {
        activation = 'model';
      } else if (triggerRaw === 'agent') {
        activation = 'model';
        rawTrigger = triggerRaw;
        bundle.diagnostics.push(
          diag('warn', 'lossy', 'rules', `Rule '${name}' uses Devin trigger 'agent' (semantics UNVERIFIED); mapped to model-decided activation`, name),
        );
      } else if (triggerRaw === 'manual') {
        activation = 'manual';
      } else {
        activation = 'always';
        rawTrigger = triggerRaw;
        bundle.diagnostics.push(
          diag('warn', 'lossy', 'rules', `Rule '${name}' has unknown trigger '${triggerRaw}'; treated as always-on`, name),
        );
      }
      const rule: Rule = {
        name,
        scope,
        sourcePath,
        activation,
        body: trimBody(parsed.body),
      };
      if (globs && globs.length > 0 && activation === 'glob') rule.globs = globs;
      const description = asString(data.description);
      if (description !== undefined) rule.description = description;
      const mappedKeys = new Set(['trigger', 'globs', 'description']);
      const extraFm: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(data)) {
        if (mappedKeys.has(k)) continue;
        extraFm[k] = v;
      }
      if (data.globs !== undefined && activation !== 'glob') extraFm.globs = data.globs;
      const extraData: Record<string, unknown> = { frontmatter: extraFm };
      if (rawTrigger !== undefined) extraData.rawTrigger = rawTrigger;
      setItemExtra(rule, ADAPTER_ID, extraData);
      rules.push(rule);
    }
  }
  bundle.rules.push(...sortByName(rules));
}

async function readSkills(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const sourceDirs =
    scope === 'user'
      ? ['.config/devin/skills', '.agents/skills']
      : ['.devin/skills', '.windsurf/skills', '.agents/skills'];
  const byId = new Map<string, Skill>();
  for (const source of sourceDirs) {
    const absRoot = path.join(root, ...source.split('/'));
    const files = await walkFiles(absRoot);
    for (const rel of files) {
      const base = path.posix.basename(rel);
      if (base !== 'SKILL.md') continue;
      const dirRel = path.posix.dirname(rel);
      if (dirRel === '.') continue;
      const folderName = path.posix.basename(dirRel);
      const name = toKebab(folderName, 'skill');
      if (byId.has(name)) continue;
      const sourcePath = `${source}/${rel}`;
      const text = (await readTextIfExists(path.join(absRoot, ...rel.split('/')))) ?? '';
      const parsed = parseFrontmatter(text);
      if (parsed.error) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'skills', `Skill '${name}' has invalid frontmatter: ${parsed.error}`, name),
        );
      }
      const data = parsed.data;
      const rawBody = trimBody(parsed.body);
      const fmName = asString(data.name);
      const description = asString(data.description) ?? firstNonEmptyLine(rawBody);
      if (description.trim().length === 0) {
        bundle.diagnostics.push(
          diag('warn', 'unverified', 'skills', `Skill '${name}' has no description in frontmatter or body`, name),
        );
      }
      const skill: Skill = {
        name,
        scope,
        sourcePath,
        description,
        body: windsurfPlaceholders.toCanonical(rawBody),
        files: [],
      };
      if (data['allowed-tools'] !== undefined) {
        const tools = canonicalToolList(ADAPTER_ID, data['allowed-tools'], 'skills', name, bundle.diagnostics, CTX_EMPTY, 'allowedTools');
        if (tools !== undefined) skill.allowedTools = tools;
      }
      const extraData: Record<string, unknown> = {};
      if (data.triggers !== undefined) {
        const triggers = asStringList(data.triggers, { split: 'comma' });
        if (triggers !== undefined) {
          extraData.triggers = triggers;
          skill.disableModelInvocation = !triggers.includes('model');
        }
      }
      const mappedKeys = new Set(['name', 'description', 'allowed-tools', 'triggers']);
      const extraFm: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(data)) {
        if (mappedKeys.has(k)) continue;
        extraFm[k] = v;
      }
      extraData.frontmatter = extraFm;
      if (fmName !== undefined && fmName !== folderName) extraData.frontmatterName = fmName;
      if (name !== folderName) extraData.dirName = folderName;

      const prefix = `${dirRel}/`;
      const supporting: SkillFile[] = [];
      for (const f of files) {
        if (!f.startsWith(prefix)) continue;
        const inner = f.slice(prefix.length);
        if (inner === 'SKILL.md' || inner.startsWith('SKILL.md/')) continue;
        if (!safeRelFile(inner)) continue;
        const bytes = await readBytesIfExists(path.join(absRoot, ...f.split('/')));
        if (bytes !== undefined) supporting.push({ path: inner, content: bytes });
      }
      supporting.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      skill.files = supporting;
      setItemExtra(skill, ADAPTER_ID, extraData);
      byId.set(name, skill);
    }
  }
  bundle.skills.push(...sortByName([...byId.values()]));
}

const AGENT_DIR_VARIANTS = ['AGENT.md', 'AGENTS.md', 'agent.md', 'agents.md'];

async function readAgents(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const sourceDirs = scope === 'user' ? ['.config/devin/agents'] : ['.devin/agents', '.agents/agents'];
  const byName = new Map<string, Agent>();
  const taken = new Map<string, string>();
  for (const source of sourceDirs) {
    const absRoot = path.join(root, ...source.split('/'));
    const files = (await walkFiles(absRoot)).filter((f) => f.toLowerCase().endsWith('.md'));
    const dirCandidates = new Map<string, { rel: string; priority: number }>();
    const flatCandidates: { rel: string }[] = [];
    for (const rel of files) {
      if (!rel.includes('/')) {
        flatCandidates.push({ rel });
        continue;
      }
      const dirRel = path.posix.dirname(rel);
      const base = path.posix.basename(rel);
      const priority = AGENT_DIR_VARIANTS.indexOf(base);
      if (priority < 0) continue;
      const existing = dirCandidates.get(dirRel);
      if (!existing || priority < existing.priority) dirCandidates.set(dirRel, { rel, priority });
    }
    const candidates: { rel: string; derived: string }[] = [];
    for (const f of flatCandidates) {
      candidates.push({ rel: f.rel, derived: path.posix.basename(f.rel).replace(/\.md$/i, '') });
    }
    for (const [dirRel, c] of dirCandidates) {
      candidates.push({ rel: c.rel, derived: path.posix.basename(dirRel) });
    }
    for (const c of candidates) {
      const sourcePath = `${source}/${c.rel}`;
      const text = (await readTextIfExists(path.join(absRoot, ...c.rel.split('/')))) ?? '';
      const parsed = parseFrontmatter(text);
      if (parsed.error) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'agents', `Agent file '${sourcePath}' has invalid frontmatter and was skipped: ${parsed.error}`, c.rel),
        );
        continue;
      }
      const data = parsed.data;
      const rawName = asString(data.name);
      const identifier = rawName && rawName.trim().length > 0 ? rawName.trim() : c.derived;
      const kebab = toKebab(identifier, 'agent');
      const name = claimName(taken, kebab, identifier);
      if (byName.has(name)) continue;
      if (name !== kebab) bundle.diagnostics.push(renamedDiagnostic('agents', kebab, name, sourcePath));
      const agent: Agent = {
        name,
        scope,
        sourcePath,
        description: asString(data.description) ?? '',
        body: trimBody(parsed.body),
      };
      const model = asString(data.model);
      if (model !== undefined) agent.model = model;
      const toolsRaw = data['allowed-tools'] !== undefined ? data['allowed-tools'] : data.tools;
      if (toolsRaw !== undefined) {
        const tools = canonicalToolList(ADAPTER_ID, toolsRaw, 'agents', name, bundle.diagnostics, CTX_EMPTY, 'tools');
        if (tools !== undefined) agent.tools = tools;
      }
      const mappedKeys = new Set(['name', 'description', 'model', 'allowed-tools', 'tools']);
      const extraFm: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(data)) {
        if (mappedKeys.has(k)) continue;
        extraFm[k] = v;
      }
      const extraData: Record<string, unknown> = { frontmatter: extraFm };
      if (rawName !== undefined && rawName.trim().length > 0 && rawName !== name) extraData.originalName = rawName;
      setItemExtra(agent, ADAPTER_ID, extraData);
      byName.set(name, agent);
    }
  }
  bundle.agents.push(...sortByName([...byName.values()]));
}

async function readCommands(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const dirs =
    scope === 'user'
      ? ['.codeium/windsurf/global_workflows', '.devin/workflows']
      : ['.devin/workflows', '.windsurf/workflows'];
  const byName = new Map<string, Command>();
  const taken = new Map<string, string>();
  for (const dir of dirs) {
    const absRoot = path.join(root, ...dir.split('/'));
    const files = (await walkFiles(absRoot)).filter((f) => f.toLowerCase().endsWith('.md'));
    for (const rel of files) {
      const name = claimName(taken, kebabFromPath(rel), rel);
      if (byName.has(name)) {
        if (dir === '.windsurf/workflows') {
          bundle.diagnostics.push(
            diag('warn', 'lossy', 'commands', `Legacy workflow '${dir}/${rel}' ignored because .devin/workflows has the preferred definition`, name),
          );
        }
        continue;
      }
      const sourcePath = `${dir}/${rel}`;
      if (name !== kebabFromPath(rel)) bundle.diagnostics.push(renamedDiagnostic('commands', kebabFromPath(rel), name, sourcePath));
      const text = (await readTextIfExists(path.join(absRoot, ...rel.split('/')))) ?? '';
      const parsed = parseFrontmatter(text);
      if (parsed.error) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'commands', `Workflow '${name}' has invalid frontmatter: ${parsed.error}`, name),
        );
      }
      const cmd: Command = {
        name,
        scope,
        sourcePath,
        body: trimBody(parsed.body),
      };
      const description = asString(parsed.data.description);
      if (description !== undefined) cmd.description = description;
      const mappedKeys = new Set(['description']);
      const extraFm: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(parsed.data)) {
        if (mappedKeys.has(k)) continue;
        extraFm[k] = v;
      }
      if (Object.keys(extraFm).length > 0) setItemExtra(cmd, ADAPTER_ID, { frontmatter: extraFm });
      byName.set(name, cmd);
    }
  }
  bundle.commands.push(...sortByName([...byName.values()]));
}

interface LoadedConfig {
  rel: string;
  value: Record<string, unknown>;
}

async function loadConfigs(root: string, scope: Scope, diagnostics: Diagnostic[]): Promise<LoadedConfig[]> {
  const rels = scope === 'user' ? ['.config/devin/config.json'] : ['.devin/config.json', '.devin/config.local.json'];
  const out: LoadedConfig[] = [];
  for (const rel of rels) {
    const res = await readJsoncIfExists(path.join(root, ...rel.split('/')));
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
    out.push({ rel, value: res.value });
  }
  return out;
}

function parseDevinHookMap(
  mapRaw: unknown,
  sourcePath: string,
  scope: Scope,
  bundle: Bundle,
  out: Hook[],
  kind: ArtifactKind,
): void {
  if (!isPlainObject(mapRaw)) {
    bundle.diagnostics.push(diag('warn', 'parse-error', kind, `${sourcePath} hook map is not an object; skipped`, sourcePath));
    return;
  }
  for (const [eventRaw, groupsRaw] of Object.entries(mapRaw)) {
    if (!Array.isArray(groupsRaw)) {
      bundle.diagnostics.push(diag('warn', 'parse-error', kind, `Hooks for event '${eventRaw}' in ${sourcePath} are not an array; skipped`, eventRaw));
      continue;
    }
    for (const groupRaw of groupsRaw) {
      if (!isPlainObject(groupRaw)) {
        bundle.diagnostics.push(diag('warn', 'parse-error', kind, `Hook matcher group for '${eventRaw}' in ${sourcePath} is not an object; skipped`, eventRaw));
        continue;
      }
      const matcherRaw = asString(groupRaw.matcher);
      const handlersRaw = groupRaw.hooks;
      if (!Array.isArray(handlersRaw)) {
        bundle.diagnostics.push(diag('warn', 'parse-error', kind, `Hook matcher group for '${eventRaw}' in ${sourcePath} has no hooks array; skipped`, eventRaw));
        continue;
      }
      const groupExtra: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(groupRaw)) {
        if (k === 'matcher' || k === 'hooks') continue;
        groupExtra[k] = v;
      }
      for (const handlerRaw of handlersRaw) {
        if (!isPlainObject(handlerRaw)) {
          bundle.diagnostics.push(diag('warn', 'parse-error', kind, `Hook handler for '${eventRaw}' in ${sourcePath} is not an object; skipped`, eventRaw));
          continue;
        }
        const typeRaw = asString(handlerRaw.type);
        if (typeRaw !== 'command' && typeRaw !== 'prompt') {
          bundle.diagnostics.push(
            diag('warn', 'dropped', kind, `Hook handler type '${typeRaw ?? ''}' for event '${eventRaw}' is not representable in Devin hooks (command|prompt only); dropped`, eventRaw),
          );
          continue;
        }
        const hook: Hook = {
          event: toCanonicalEvent(ADAPTER_ID, eventRaw),
          type: typeRaw,
          scope,
          sourcePath,
        };
        if (matcherRaw !== undefined) hook.matcher = readHookMatcher(ADAPTER_ID, hook.event, matcherRaw, CTX_EMPTY);
        if (typeRaw === 'command') {
          const cmd = asString(handlerRaw.command);
          if (cmd === undefined || cmd.length === 0) {
            bundle.diagnostics.push(diag('warn', 'parse-error', kind, `Command hook for '${eventRaw}' in ${sourcePath} has no command; skipped`, eventRaw));
            continue;
          }
          hook.command = cmd;
        } else {
          const prompt = asString(handlerRaw.prompt);
          if (prompt === undefined || prompt.length === 0) {
            bundle.diagnostics.push(diag('warn', 'parse-error', kind, `Prompt hook for '${eventRaw}' in ${sourcePath} has no prompt; skipped`, eventRaw));
            continue;
          }
          hook.prompt = prompt;
        }
        if (typeof handlerRaw.timeout === 'number' && Number.isFinite(handlerRaw.timeout)) {
          hook.timeoutMs = Math.round(handlerRaw.timeout * 1000);
        }
        const handlerExtra: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(handlerRaw)) {
          if (k === 'type' || k === 'command' || k === 'prompt' || k === 'timeout') continue;
          handlerExtra[k] = v;
        }
        const extraData: Record<string, unknown> = {};
        if (Object.keys(groupExtra).length > 0) extraData.groupExtra = groupExtra;
        if (Object.keys(handlerExtra).length > 0) extraData.handlerExtra = handlerExtra;
        setItemExtra(hook, ADAPTER_ID, extraData);
        out.push(hook);
      }
    }
  }
}

async function readHooks(root: string, scope: Scope, configs: LoadedConfig[], bundle: Bundle): Promise<void> {
  const hooks: Hook[] = [];
  for (const cfg of configs) {
    if (cfg.value.hooks === undefined) continue;
    parseDevinHookMap(cfg.value.hooks, cfg.rel, scope, bundle, hooks, 'hooks');
  }
  const hooksV1Rel = scope === 'user' ? '.config/devin/hooks.v1.json' : '.devin/hooks.v1.json';
  const hooksV1 = await readJsoncIfExists(path.join(root, ...hooksV1Rel.split('/')));
  if (hooksV1.exists) {
    if (hooksV1.errors.length > 0) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'hooks', `${hooksV1Rel} has JSON(C) syntax errors (${hooksV1.errors.join('; ')}); parsed best-effort`, hooksV1Rel),
      );
    }
    if (hooksV1.value !== undefined) parseDevinHookMap(hooksV1.value, hooksV1Rel, scope, bundle, hooks, 'hooks');
  }

  // Legacy Cascade hooks: { "hooks": { "<event>": [ { command, powershell?, show_output?, working_directory? } ] } }
  const legacyRel = scope === 'user' ? '.codeium/windsurf/hooks.json' : '.windsurf/hooks.json';
  const legacy = await readJsoncIfExists(path.join(root, ...legacyRel.split('/')));
  if (legacy.exists) {
    if (legacy.errors.length > 0) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'hooks', `${legacyRel} has JSON(C) syntax errors (${legacy.errors.join('; ')}); parsed best-effort`, legacyRel),
      );
    }
    if (legacy.value !== undefined) {
      if (!isPlainObject(legacy.value) || !isPlainObject(legacy.value.hooks)) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'hooks', `${legacyRel} is not a { "hooks": { ... } } object; skipped`, legacyRel),
        );
      } else {
        for (const [eventRaw, entriesRaw] of Object.entries(legacy.value.hooks)) {
          if (!Array.isArray(entriesRaw)) {
            bundle.diagnostics.push(
              diag('warn', 'parse-error', 'hooks', `Legacy hooks for event '${eventRaw}' in ${legacyRel} are not an array; skipped`, eventRaw),
            );
            continue;
          }
          const canonicalEvent = legacyCascadeEventToCanonical(eventRaw);
          bundle.diagnostics.push(
            diag(
              'warn',
              'lossy',
              'hooks',
              `Legacy Cascade hook event '${eventRaw}' mapped to canonical event '${canonicalEvent}'`,
              eventRaw,
              'event',
            ),
          );
          for (const entryRaw of entriesRaw) {
            if (!isPlainObject(entryRaw)) {
              bundle.diagnostics.push(
                diag('warn', 'parse-error', 'hooks', `Legacy hook entry for '${eventRaw}' in ${legacyRel} is not an object; skipped`, eventRaw),
              );
              continue;
            }
            const command = asString(entryRaw.command);
            if (command === undefined || command.length === 0) {
              bundle.diagnostics.push(
                diag('warn', 'parse-error', 'hooks', `Legacy hook for '${eventRaw}' in ${legacyRel} has no command; skipped`, eventRaw),
              );
              continue;
            }
            const hook: Hook = {
              event: canonicalEvent as Hook['event'],
              type: 'command',
              command,
              scope,
              sourcePath: legacyRel,
            };
            const legacyFields: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(entryRaw)) {
              if (k === 'command') continue;
              legacyFields[k] = v;
            }
            if (Object.keys(legacyFields).length > 0) setItemExtra(hook, ADAPTER_ID, { legacyFields });
            hooks.push(hook);
          }
        }
      }
    }
  }

  hooks.sort((a, b) => {
    const ka = [a.event, a.matcher ?? '', a.type, a.command ?? '', a.prompt ?? '', String(a.timeoutMs ?? '')].join('\u0000');
    const kb = [b.event, b.matcher ?? '', b.type, b.command ?? '', b.prompt ?? '', String(b.timeoutMs ?? '')].join('\u0000');
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  bundle.hooks.push(...hooks);
}

function readPermissions(configs: LoadedConfig[], bundle: Bundle): void {
  const permissionsExtra: Record<string, unknown> = {};
  for (const cfg of configs) {
    const permsRaw = cfg.value.permissions;
    if (permsRaw === undefined) continue;
    if (!isPlainObject(permsRaw)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'permissions', `${cfg.rel} "permissions" is not an object; skipped`, cfg.rel),
      );
      continue;
    }
    const target = bundle.permissions ?? { allow: [] as string[], ask: [] as string[], deny: [] as string[] };
    for (const [k, v] of Object.entries(permsRaw)) {
      if (k === 'allow' || k === 'ask' || k === 'deny') continue;
      permissionsExtra[k] = v;
    }
    for (const effect of ['allow', 'ask', 'deny'] as const) {
      const rawList = permsRaw[effect];
      if (rawList === undefined) continue;
      if (!Array.isArray(rawList)) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'permissions', `${cfg.rel} permissions.${effect} is not an array; skipped`, cfg.rel),
        );
        continue;
      }
      for (const rawRule of rawList) {
        if (typeof rawRule !== 'string') continue;
        const canonical = permissionRuleToCanonical(rawRule, bundle.diagnostics, rawRule);
        if (!target[effect].includes(canonical)) target[effect].push(canonical);
      }
    }
    bundle.permissions = target;
  }
  if (Object.keys(permissionsExtra).length > 0) {
    bundle.extra ??= {};
    const existing = copyPlainObject(bundle.extra[ADAPTER_ID]);
    bundle.extra[ADAPTER_ID] = { ...existing, permissions: permissionsExtra };
  }
}

function parseMcpFile(
  value: Record<string, unknown>,
  rel: string,
  scope: Scope,
  bundle: Bundle,
  byName: Map<string, McpServer>,
): void {
  const serversRaw = value.mcpServers;
  if (serversRaw === undefined) return;
  if (!isPlainObject(serversRaw)) {
    bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `${rel} "mcpServers" is not an object; skipped`, rel));
    return;
  }
  for (const [name, entryRaw] of Object.entries(serversRaw)) {
    if (!isPlainObject(entryRaw)) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `MCP server '${name}' in ${rel} is not an object; skipped`, name));
      continue;
    }
    const entry = entryRaw;
    const command = asString(entry.command);
    const url = asString(entry.url) ?? asString(entry.serverUrl);
    let server: McpServer;
    let mappedKeys: Set<string>;
    if (command !== undefined && url === undefined) {
      if (command.trim().length === 0) {
        bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `MCP server '${name}' in ${rel} has an empty command; skipped`, name));
        continue;
      }
      server = { name, scope, sourcePath: rel, transport: 'stdio', command };
      const args = asArguments(entry.args);
      if (args !== undefined && args.length > 0) server.args = args;
      const env = asStringRecord(entry.env);
      if (env !== undefined && Object.keys(env).length > 0) server.env = env;
      mappedKeys = new Set(['command', 'args', 'env', 'disabled', 'disabledTools']);
    } else if (url !== undefined) {
      const transportRaw = asString(entry.transport)?.toLowerCase();
      if (transportRaw !== undefined && transportRaw !== 'http' && transportRaw !== 'sse') {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'mcp', `MCP server '${name}' in ${rel} has unknown transport '${transportRaw}'; skipped`, name),
        );
        continue;
      }
      const transport: McpServer['transport'] = transportRaw === 'sse' ? 'sse' : 'http';
      server = { name, scope, sourcePath: rel, transport, url };
      const headers = asStringRecord(entry.headers);
      if (headers !== undefined && Object.keys(headers).length > 0) server.headers = headers;
      mappedKeys = new Set(['url', 'serverUrl', 'transport', 'headers', 'disabled', 'disabledTools']);
    } else {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'mcp', `MCP server '${name}' in ${rel} has neither command nor url; skipped`, name),
      );
      continue;
    }
    if (typeof entry.disabled === 'boolean') server.enabled = !entry.disabled;
    const disabledTools = asStringList(entry.disabledTools, { split: 'comma' });
    if (disabledTools !== undefined && disabledTools.length > 0) server.excludeTools = disabledTools;
    const extraEntry: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entry)) {
      if (mappedKeys.has(k)) continue;
      extraEntry[k] = v;
    }
    promoteMcpFields(ADAPTER_ID, server, extraEntry);
    setItemExtra(server, ADAPTER_ID, extraEntry);
    byName.set(name, server);
  }
}

async function readMcp(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const rels =
    scope === 'user'
      ? ['.codeium/windsurf/mcp_config.json', '.config/devin/mcp_config.json']
      : ['.devin/mcp_config.json', '.devin/mcp_config.local.json'];
  const byName = new Map<string, McpServer>();
  for (const rel of rels) {
    const res = await readJsoncIfExists(path.join(root, ...rel.split('/')));
    if (!res.exists) continue;
    if (res.errors.length > 0) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'mcp', `${rel} has JSON(C) syntax errors (${res.errors.join('; ')}); parsed best-effort`, rel),
      );
    }
    if (res.value === undefined) continue;
    if (!isPlainObject(res.value)) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `${rel} top-level value is not an object; skipped`, rel));
      continue;
    }
    parseMcpFile(res.value, rel, scope, bundle, byName);
  }
  bundle.mcpServers.push(...sortByName([...byName.values()]));
}

async function read(root: string, opts: { scope: Scope; kinds: ArtifactKind[] }): Promise<Bundle> {
  const bundle = createBundle(ADAPTER_ID);
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const scope = opts.scope;
  const needConfig = wantKind(kinds, 'hooks') || wantKind(kinds, 'permissions');
  const configs = needConfig ? await loadConfigs(root, scope, bundle.diagnostics) : [];

  if (wantKind(kinds, 'instructions')) await readInstructions(root, scope, bundle);
  if (wantKind(kinds, 'rules')) await readRules(root, scope, bundle);
  if (wantKind(kinds, 'skills')) await readSkills(root, scope, bundle);
  if (wantKind(kinds, 'commands')) await readCommands(root, scope, bundle);
  if (wantKind(kinds, 'agents')) await readAgents(root, scope, bundle);
  if (wantKind(kinds, 'mcp')) await readMcp(root, scope, bundle);
  if (wantKind(kinds, 'hooks')) await readHooks(root, scope, configs, bundle);
  if (wantKind(kinds, 'permissions')) readPermissions(configs, bundle);

  // Preserve unmapped top-level config keys (read_config_from, agent, sandbox, ...)
  if (configs.length > 0) {
    let configExtra: Record<string, unknown> = {};
    for (const cfg of configs) {
      const rest: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(cfg.value)) {
        if (k === 'permissions' || k === 'hooks') continue;
        rest[k] = v;
      }
      if (Object.keys(rest).length > 0) {
        const merged = deepMerge(configExtra, rest);
        if (isPlainObject(merged)) configExtra = merged;
      }
    }
    if (Object.keys(configExtra).length > 0) {
      bundle.extra ??= {};
      const existing = copyPlainObject(bundle.extra[ADAPTER_ID]);
      bundle.extra[ADAPTER_ID] = { ...existing, config: configExtra };
    }
  }
  return bundle;
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

function plan(bundle: Bundle, opts: PlanOptions): { files: PlannedFile[]; diagnostics: Diagnostic[] } {
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const files = plannedFileMap();
  const diagnostics: Diagnostic[] = [];
  const ctx: ToolContext = { mcpServers: bundle.mcpServers.map((s) => s.name) };
  const wExtra = isPlainObject(bundle.extra?.[ADAPTER_ID])
    ? (bundle.extra[ADAPTER_ID] as Record<string, unknown>)
    : {};
  const configExtras = copyPlainObject(wExtra.config);
  const configPermExtras = copyPlainObject(wExtra.permissions);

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

  diagnostics.push(
    diag(
      'info',
      'approximated',
      'instructions',
      'Windsurf is now Devin Desktop: writing the current .devin/ layout (legacy .windsurf/ files are read-only inputs; Devin Local has no workflows)',
      'windsurf-layout',
    ),
  );

  const wantHooks = wantKind(kinds, 'hooks');
  const wantPermissions = wantKind(kinds, 'permissions');
  if (wantHooks || wantPermissions) {
    reportForeignBundleExtras(ADAPTER_ID, bundle, diagnostics, 'permissions');
  }

  // ---- instructions -------------------------------------------------------
  if (wantKind(kinds, 'instructions')) {
    const byPath = new Map<string, { bodies: string[]; names: string[] }>();
    for (const ins of bundle.instructions) {
      reportForeignExtras(ADAPTER_ID, 'instructions', ins.name, ins.extra, diagnostics, ['file']);
      const hint = asString(ins.extra?.[ADAPTER_ID]?.file);
      let rel: string;
      if (hint && safeRelFile(hint)) {
        rel = hint === '.windsurf/global_rules.md' ? '.devin/global_rules.md' : hint;
      } else if (ins.scope === 'user') {
        rel = '.config/devin/AGENTS.md';
      } else if (ins.dir) {
        rel = joinPath(ins.dir, 'AGENTS.md');
      } else {
        rel = 'AGENTS.md';
      }
      const entry = byPath.get(rel) ?? { bodies: [], names: [] };
      entry.bodies.push(ins.body);
      entry.names.push(ins.name);
      byPath.set(rel, entry);
    }
    for (const [rel, entry] of byPath) {
      let content: string;
      if (entry.bodies.length > 1) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'instructions',
            `Multiple instructions (${entry.names.join(', ')}) merged into ${rel}; Devin has one instruction file per path`,
            rel,
          ),
        );
        content = entry.bodies
          .map((b) => b.trim())
          .filter((b) => b.length > 0)
          .join('\n\n');
        if (content.length > 0) content += '\n';
      } else {
        content = entry.bodies[0] ?? '';
      }
      filesMapPut(files, diagnostics, 'instructions', rel, { path: rel, content });
    }
  }

  // ---- rules --------------------------------------------------------------
  if (wantKind(kinds, 'rules')) {
    for (const rule of bundle.rules) {
      reportForeignExtras(ADAPTER_ID, 'rules', rule.name, rule.extra, diagnostics);
      const rExtra = isPlainObject(rule.extra?.[ADAPTER_ID]) ? rule.extra[ADAPTER_ID] : {};
      const extraFm = copyPlainObject(rExtra.frontmatter);
      const safeName = toKebab(rule.name, 'rule');
      if (safeName !== rule.name) {
        diagnostics.push(
          diag('warn', 'lossy', 'rules', `Rule name '${rule.name}' normalized to '${safeName}' for file path`, rule.name, 'name'),
        );
      }
      const fm: Record<string, unknown> = { ...extraFm };
      const rawTrigger = asString(rExtra.rawTrigger);
      const trigger =
        rawTrigger ??
        (rule.activation === 'always'
          ? 'always_on'
          : rule.activation === 'glob'
            ? 'glob'
            : rule.activation === 'model'
              ? 'model_decision'
              : 'manual');
      fm.trigger = trigger;
      if (trigger === 'glob' || rule.activation === 'glob') {
        if (rule.globs && rule.globs.length > 0) {
          fm.globs = combineGlobs(rule.name, rule.globs, diagnostics);
        } else if (rule.activation === 'glob') {
          diagnostics.push(
            diag('warn', 'lossy', 'rules', `Rule '${rule.name}' has glob activation without globs; written as trigger: glob without globs`, rule.name, 'globs'),
          );
        }
      }
      if (rule.description !== undefined) fm.description = rule.description;
      else delete fm.description;
      const content = serializeFrontmatter(fm, rule.body.trim());
      if (content.length > 12000) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'rules',
            `Rule '${rule.name}' is ${content.length} characters (> 12,000 Cascade legacy rule limit; Devin .devin/rules limit is UNVERIFIED)`,
            rule.name,
          ),
        );
      }
      const target = `.devin/rules/${safeName}.md`;
      filesMapPut(files, diagnostics, 'rules', rule.name, { path: target, content });
    }
  }

  // ---- skills -------------------------------------------------------------
  if (wantKind(kinds, 'skills')) {
    for (const skill of bundle.skills) {
      reportForeignExtras(ADAPTER_ID, 'skills', skill.name, skill.extra, diagnostics, ['dirName', 'frontmatterName']);
      reportSkillPathsDropped(ADAPTER_ID, skill, diagnostics);
      const sExtra = isPlainObject(skill.extra?.[ADAPTER_ID]) ? skill.extra[ADAPTER_ID] : {};
      const extraFm = copyPlainObject(sExtra.frontmatter);
      let folder = toKebab(skill.name, 'skill');
      const dirName = asString(sExtra.dirName);
      if (folder !== skill.name && typeof dirName !== 'string') {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill name '${skill.name}' normalized to '${folder}' for Devin skill directory`, skill.name, 'name'),
        );
      }
      if (dirName && !/[\\/\0\u0000-\u001f\u007f]/.test(dirName) && dirName !== '.' && dirName !== '..' && Buffer.byteLength(dirName, 'utf8') <= 200) folder = dirName;
      const fm: Record<string, unknown> = { ...extraFm };
      fm.name = asString(sExtra.frontmatterName) ?? folder;
      fm.description = skill.description;
      if (skill.allowedTools !== undefined && skill.allowedTools.length > 0) {
        const approved = windsurfToolsFromCanonical(skill.allowedTools, 'skills', skill.name, diagnostics, ctx, 'allowedTools');
        if (approved.length > 0) fm['allowed-tools'] = approved;
        else delete fm['allowed-tools'];
        if (bundle.source !== ADAPTER_ID) {
          diagnostics.push(
            diag(
              'warn',
              'lossy',
              'skills',
              `Devin skill allowed-tools is an auto-approve list, not a tool restriction; allowedTools for '${skill.name}' may behave differently`,
              skill.name,
              'allowedTools',
            ),
          );
        }
      } else {
        delete fm['allowed-tools'];
      }
      const rawTriggers = Array.isArray(sExtra.triggers) ? asStringList(sExtra.triggers) : undefined;
      if (rawTriggers && rawTriggers.length > 0) {
        fm.triggers = rawTriggers;
      } else if (skill.disableModelInvocation !== undefined) {
        fm.triggers = skill.disableModelInvocation ? ['user'] : ['user', 'model'];
      } else {
        delete fm.triggers;
      }
      if (skill.license !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill license '${skill.license}' is not documented for Devin/Windsurf skills; not carried over`, skill.name, 'license'),
        );
      }
      if (skill.compatibility !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill compatibility '${skill.compatibility}' is not documented for Devin/Windsurf skills; not carried over`, skill.name, 'compatibility'),
        );
      }
      if (skill.metadata !== undefined && Object.keys(skill.metadata).length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill metadata is not documented for Devin/Windsurf skills; not carried over for '${skill.name}'`, skill.name, 'metadata'),
        );
      }
      if (typeof fm.model === 'string') {
        fm.model = resolveModel(ADAPTER_ID, 'skills', skill.name, fm.model, opts.modelMap, diagnostics);
      }
      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, windsurfPlaceholders, 'skills', skill, diagnostics);
      const base = skill.scope === 'user' ? '.config/devin/skills' : '.devin/skills';
      const content = serializeFrontmatter(fm, bodyText.trim());
      filesMapPut(files, diagnostics, 'skills', skill.name, { path: `${base}/${folder}/SKILL.md`, content });
      for (const f of skill.files) {
        if (!safeRelFile(f.path)) {
          diagnostics.push(diag('warn', 'lossy', 'skills', `Supporting file '${f.path}' has an unsafe path and is not carried over`, skill.name, 'files'));
          continue;
        }
        filesMapPut(files, diagnostics, 'skills', skill.name, { path: `${base}/${folder}/${f.path}`, content: f.content });
      }
    }
  }

  // ---- commands: legacy workflows have no Devin Local equivalent -> skills -
  if (wantKind(kinds, 'commands')) {
    for (const cmd of bundle.commands) {
      reportForeignExtras(ADAPTER_ID, 'commands', cmd.name, cmd.extra, diagnostics);
      const ownFm = isPlainObject(cmd.extra?.[ADAPTER_ID]?.frontmatter) ? cmd.extra[ADAPTER_ID].frontmatter : undefined;
      if (ownFm) {
        for (const k of Object.keys(ownFm)) {
          diagnostics.push(
            diag('warn', 'lossy', 'commands', `Workflow frontmatter field '${k}' has no Devin skill equivalent; not carried over`, cmd.name, `frontmatter.${k}`),
          );
        }
      }
      const safeName = toKebab(cmd.name, 'command');
      if (safeName !== cmd.name) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command name '${cmd.name}' normalized to '${safeName}' for Devin skill directory`, cmd.name, 'name'),
        );
      }
      const base = cmd.scope === 'user' ? '.config/devin/skills' : '.devin/skills';
      const target = `${base}/${safeName}/SKILL.md`;
      // Devin skills can otherwise be started by the model too (windsurf.md:148).
      const fm: Record<string, unknown> = { name: safeName, triggers: ['user'] };
      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, windsurfPlaceholders, 'commands', cmd, diagnostics);
      const rawDesc = cmd.description ?? firstNonEmptyLine(bodyText);
      fm.description = rawDesc.length > 0 ? rawDesc : `Converted command '${cmd.name}'`;
      if (cmd.argumentHint !== undefined && cmd.argumentHint.length > 0) fm['argument-hint'] = cmd.argumentHint;
      if (cmd.model !== undefined) {
        fm.model = resolveModel(
          ADAPTER_ID,
          'commands',
          cmd.name,
          cmd.model,
          opts.modelMap,
          diagnostics,
          `Model '${cmd.model}' for command '${cmd.name}' written to Devin skill 'model'; verify it is valid for Devin`,
        );
      }
      if (cmd.agent !== undefined) {
        fm.agent = cmd.agent;
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'commands',
            `Command agent '${cmd.agent}' written to Devin skill 'agent' (runs the skill as a subagent profile; semantics may differ)`,
            cmd.name,
            'agent',
          ),
        );
      }
      if (cmd.allowedTools !== undefined && cmd.allowedTools.length > 0) {
        const approved = windsurfToolsFromCanonical(cmd.allowedTools, 'commands', cmd.name, diagnostics, ctx, 'allowedTools');
        if (approved.length > 0) fm['allowed-tools'] = approved;
        else delete fm['allowed-tools'];
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'commands',
            `Command allowedTools mapped to Devin skill allowed-tools (auto-approve list, not a restriction) for '${cmd.name}'`,
            cmd.name,
            'allowedTools',
          ),
        );
      }
      if (files.has(target)) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command '${cmd.name}' converted to a Devin skill at ${target}, which was already planned by another artifact and was not overwritten`, cmd.name),
        );
        continue;
      }
      const content = serializeFrontmatter(fm, bodyText.trim());
      filesMapPut(files, diagnostics, 'commands', cmd.name, { path: target, content });
      diagnostics.push(
        diag(
          'warn',
          'approximated',
          'commands',
          `Command '${cmd.name}' converted to a Devin skill at ${target}; Devin Local has no workflows/custom commands (Cascade workflows are legacy)`,
          cmd.name,
        ),
      );
    }
  }

  // ---- agents -------------------------------------------------------------
  if (wantKind(kinds, 'agents')) {
    for (const agent of bundle.agents) {
      reportForeignExtras(ADAPTER_ID, 'agents', agent.name, agent.extra, diagnostics, ['originalName']);
      const aExtra = isPlainObject(agent.extra?.[ADAPTER_ID]) ? agent.extra[ADAPTER_ID] : {};
      const extraFm = copyPlainObject(aExtra.frontmatter);
      const safeName = toKebab(agent.name, 'agent');
      if (safeName !== agent.name) {
        diagnostics.push(diag('warn', 'lossy', 'agents', `Agent name '${agent.name}' normalized to '${safeName}'`, agent.name, 'name'));
      }
      const fm: Record<string, unknown> = { ...extraFm };
      fm.name = asString(aExtra.originalName) ?? safeName;
      if (agent.description.length > 0) fm.description = agent.description;
      else delete fm.description;
      if (agent.tools !== undefined) {
        fm['allowed-tools'] = windsurfToolsFromCanonical(agent.tools, 'agents', agent.name, diagnostics, ctx, 'tools');
        delete fm.tools;
      } else {
        delete fm['allowed-tools'];
      }
      if (agent.model !== undefined) {
        fm.model = resolveModel(
          ADAPTER_ID,
          'agents',
          agent.name,
          agent.model,
          opts.modelMap,
          diagnostics,
          `Model '${agent.model}' for agent '${agent.name}' passed through verbatim; verify it is valid for Devin`,
        );
      } else {
        delete fm.model;
      }
      if (agent.disallowedTools !== undefined && agent.disallowedTools.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'agents',
            `Agent '${agent.name}' disallowedTools (${agent.disallowedTools.join(', ')}) are not representable in Devin subagents; not carried over`,
            agent.name,
            'disallowedTools',
          ),
        );
      }
      if (agent.mode !== undefined && agent.mode !== 'subagent') {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'agents',
            `Agent mode '${agent.mode}' has no direct Devin equivalent; agent '${agent.name}' written as a custom subagent profile`,
            agent.name,
            'mode',
          ),
        );
      }
      const base = agent.scope === 'user' ? '.config/devin/agents' : '.devin/agents';
      const content = serializeFrontmatter(fm, agent.body.trim());
      filesMapPut(files, diagnostics, 'agents', agent.name, { path: `${base}/${safeName}.md`, content });
    }
  }

  // ---- MCP ----------------------------------------------------------------
  if (wantKind(kinds, 'mcp')) {
    const serversOut: Record<string, unknown> = {};
    let any = false;
    for (const server of portableMcpServers(ADAPTER_ID, bundle, diagnostics)) {
      reportForeignExtras(ADAPTER_ID, 'mcp', server.name, server.extra, diagnostics);
      const sExtra = nativeMcpFields(ADAPTER_ID, bundle, server, diagnostics);
      const entry: Record<string, unknown> = { ...sExtra };
      if (server.transport === 'stdio') {
        if (!server.command) {
          diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no command for stdio transport; dropped`, server.name));
          continue;
        }
        entry.command = server.command;
        if (server.args && server.args.length > 0) entry.args = server.args;
        else delete entry.args;
        if (server.env && Object.keys(server.env).length > 0) entry.env = server.env;
        else delete entry.env;
      } else {
        if (!server.url) {
          diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no url for ${server.transport} transport; dropped`, server.name));
          continue;
        }
        entry.url = server.url;
        entry.transport = server.transport === 'sse' ? 'sse' : 'http';
        if (server.headers && Object.keys(server.headers).length > 0) entry.headers = server.headers;
        else delete entry.headers;
        delete entry.command;
        delete entry.args;
        delete entry.env;
      }
      if (server.enabled !== undefined) entry.disabled = !server.enabled;
      if (server.excludeTools && server.excludeTools.length > 0) entry.disabledTools = server.excludeTools;
      else delete entry.disabledTools;
      if (server.cwd !== undefined) {
        diagnostics.push(diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has cwd, which Devin mcp_config.json does not support; not carried over`, server.name, 'cwd'));
      }
      if (server.timeoutMs !== undefined) {
        diagnostics.push(diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has timeoutMs, which Devin mcp_config.json does not support; not carried over`, server.name, 'timeoutMs'));
      }
      if ((server.includeTools && server.includeTools.length > 0) || (server.excludeTools && server.excludeTools.length > 0)) {
        if (server.includeTools && server.includeTools.length > 0) {
          diagnostics.push(
            diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' uses includeTools, which Devin does not support; not carried over`, server.name, 'includeTools'),
          );
        }
      }
      const serialized = JSON.stringify({ env: server.env, headers: server.headers, command: server.command, args: server.args, url: server.url });
      if (/\$\{(?!env:|file:)[A-Za-z_][^}]*\}/.test(serialized)) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'mcp',
            `MCP server '${server.name}' uses \${VAR}-style interpolation; Devin uses \${env:VAR} / \${file:path}`,
            server.name,
            'value',
          ),
        );
      }
      serversOut[server.name] = entry;
      any = true;
    }
    if (any) {
      const content = JSON.stringify({ mcpServers: serversOut }, null, 2) + '\n';
      const target = useUserLayout ? '.config/devin/mcp_config.json' : '.devin/mcp_config.json';
      filesMapPut(files, diagnostics, 'mcp', 'mcp_config.json', { path: target, content, merge: 'json' });
    }
  }

  // ---- config files: permissions + user hooks -----------------------------
  const configOut = new Map<Scope, Record<string, unknown>>();
  const ensureConfig = (scope: Scope): Record<string, unknown> => {
    let obj = configOut.get(scope);
    if (!obj) {
      obj = scope === (useUserLayout ? 'user' : 'project') ? { ...configExtras } : {};
      configOut.set(scope, obj);
    }
    return obj;
  };

  // ---- hooks --------------------------------------------------------------
  if (wantHooks) {
    const projectHooks: Record<string, unknown[]> = {};
    for (const hook of bundle.hooks) {
      reportForeignExtras(ADAPTER_ID, 'hooks', hookItemName(hook), hook.extra, diagnostics, ['legacyFields']);
      const hExtra = isPlainObject(hook.extra?.[ADAPTER_ID]) ? hook.extra[ADAPTER_ID] : {};
      const legacyFields = copyPlainObject(hExtra.legacyFields);
      for (const key of Object.keys(legacyFields)) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'hooks',
            `Legacy Cascade hook field '${key}' is not representable in Devin hooks.v1.json; not carried over`,
            hookItemName(hook),
            key,
          ),
        );
      }
      const eventName = fromCanonicalEvent(ADAPTER_ID, hook.event);
      if (!eventName) {
        diagnostics.push(
          diag('warn', 'dropped', 'hooks', `Hook event '${hook.event}' has no Devin hook mapping; dropped`, hookItemName(hook)),
        );
        continue;
      }
      if (hook.type !== 'command' && hook.type !== 'prompt') {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'hooks',
            `Hook handler type '${hook.type}' for event '${hook.event}' is not supported by Devin hooks (command|prompt only); dropped`,
            hookItemName(hook),
          ),
        );
        continue;
      }
      const handler: Record<string, unknown> = { ...copyPlainObject(hExtra.handlerExtra) };
      handler.type = hook.type;
      if (hook.type === 'command') {
        if (!hook.command) {
          diagnostics.push(
            diag('warn', 'dropped', 'hooks', `Command hook for event '${hook.event}' has no command; dropped`, hookItemName(hook)),
          );
          continue;
        }
        handler.command = hook.command;
      } else {
        if (!hook.prompt) {
          diagnostics.push(
            diag('warn', 'dropped', 'hooks', `Prompt hook for event '${hook.event}' has no prompt; dropped`, hookItemName(hook)),
          );
          continue;
        }
        handler.prompt = hook.prompt;
      }
      if (hook.timeoutMs !== undefined) handler.timeout = hook.timeoutMs / 1000;
      const group: Record<string, unknown> = { ...copyPlainObject(hExtra.groupExtra) };
      const matcher = resolveHookMatcher(ADAPTER_ID, bundle.source, hook, diagnostics, ctx);
      if (matcher !== undefined) group.matcher = matcher;
      group.hooks = [handler];
      const dest = hook.scope === 'user' ? ensureConfig('user') : undefined;
      const map = dest ? ensureHooksMap(dest) : projectHooks;
      const list = Array.isArray(map[eventName]) ? (map[eventName] as unknown[]) : [];
      list.push(group);
      map[eventName] = list;
    }
    if (Object.keys(projectHooks).length > 0) {
      const content = JSON.stringify(projectHooks, null, 2) + '\n';
      filesMapPut(files, diagnostics, 'hooks', '.devin/hooks.v1.json', {
        path: '.devin/hooks.v1.json',
        content,
        merge: 'json',
      });
    }
  }

  // ---- permissions --------------------------------------------------------
  if (wantPermissions) {
    if (bundle.permissions !== undefined) {
      const perms: Record<string, unknown> = { ...configPermExtras };
      for (const effect of ['allow', 'ask', 'deny'] as const) {
        perms[effect] = planPermissionEffect(ADAPTER_ID, effect, bundle.permissions[effect], diagnostics, {
          ctx,
          roundTrip: bundle.source === ADAPTER_ID ? { keepUnknown: (_parsed, rule) => rule } : undefined,
          extraTools: ['write'],
          mapRule: (_parsed, rule) => permissionRuleFromCanonical(rule, effect, diagnostics, bundle.source !== ADAPTER_ID),
          key: (mappedRule) => mappedRule,
        });
      }
      ensureConfig(useUserLayout ? 'user' : 'project').permissions = perms;
    } else if (Object.keys(configPermExtras).length > 0) {
      // own permission-level extras preserved even without rules
      const scope: Scope = useUserLayout ? 'user' : 'project';
      ensureConfig(scope).permissions = { ...configPermExtras };
    }
    if (Object.keys(configExtras).length > 0) {
      ensureConfig(useUserLayout ? 'user' : 'project');
    }
  }

  for (const [scope, cfg] of configOut) {
    if (Object.keys(cfg).length === 0) continue;
    const rel = scope === 'user' ? '.config/devin/config.json' : '.devin/config.json';
    const content = JSON.stringify(cfg, null, 2) + '\n';
    filesMapPut(files, diagnostics, 'permissions', rel, { path: rel, content, merge: 'json' });
  }

  return { files: [...files.values()], diagnostics };
}

function ensureHooksMap(config: Record<string, unknown>): Record<string, unknown[]> {
  if (!isPlainObject(config.hooks)) config.hooks = {};
  return config.hooks as Record<string, unknown[]>;
}

// ---------------------------------------------------------------------------
// Adapter export
// ---------------------------------------------------------------------------

export const windsurfAdapter: Adapter = {
  id: ADAPTER_ID,
  displayName: 'Windsurf / Devin Desktop',
  status: 'active',
  supports: {
    instructions: 'full',
    rules: 'full',
    skills: 'partial',
    commands: 'partial',
    agents: 'partial',
    mcp: 'partial',
    hooks: 'partial',
    permissions: 'full',
  },
  async detect(root: string): Promise<boolean> {
    return (
      (await pathExists(path.join(root, '.devin'))) ||
      (await pathExists(path.join(root, '.windsurf'))) ||
      (await pathExists(path.join(root, '.windsurfrules')))
    );
  },
  read,
  plan,
};

export default windsurfAdapter;
