/**
 * Kiro adapter (authoritative reference: docs/research-final/kiro.md).
 *
 *  - instructions: AGENTS.md root + nested subdirectories (and
 *    `~/.kiro/steering/AGENTS.md` for user scope)
 *  - rules: `.kiro/steering/*.md` (`inclusion`: always/fileMatch/manual/auto,
 *    `fileMatchPattern` string | string[], `name` + `description` for auto)
 *  - skills: `.kiro/skills/<name>/SKILL.md` (+ `.agents/skills` cross-agent),
 *    Agent Skills fields name/description/license/compatibility/metadata
 *  - commands: CLI file prompts `.kiro/prompts/*.md` with `${1}`..`${10}`,
 *    `$ARGUMENTS`, `${@}` placeholders
 *  - agents: `.kiro/agents/<name>.md` or `<name>.json` (custom agents)
 *  - MCP: `.kiro/settings/mcp.json`
 *  - hooks: `.kiro/hooks/*.json` (version "v1", PascalCase triggers,
 *    command/agent actions)
 *  - permissions: agent-scoped / per-user only -> dropped with diagnostics
 */

import * as path from 'node:path';
import {
  ALL_KINDS,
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
  permissionDropDiagnostic,
  plannedFileMap,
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
  splitToolSpecList,
  toKebab,
  trimBody,
  wantKind,
  readHookMatcher,
} from './common.js';
import { nativeMcpFields, portableMcpServers, promoteMcpFields } from './mcp.js';
import {
  findCanonicalPlaceholders,
  mapOutsideFences,
  placeholderFallback,
  registerPlaceholderCodec,
  replaceCanonicalPlaceholders,
  scanDollarPlaceholders,
  type PlaceholderCodec,
} from '../ir/placeholders.js';
import {
  formatRuleString,
  fromCanonicalTool,
  parseRuleString,
  registerMatcherMap,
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
  pathExists,
  readBytesIfExists,
  readJsoncIfExists,
  readTextIfExists,
  walkDirs,
  walkFiles,
} from '../util/fs.js';
import { readNamedFile } from '../util/imports.js';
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

const ADAPTER_ID = 'kiro' as const;
const CTX_EMPTY: ToolContext = {};

// ---------------------------------------------------------------------------
// Tool, event and placeholder map registration
// ---------------------------------------------------------------------------

registerToolMap('kiro', {
  toCanonical: {
    '*': '*',
    read_file: 'read',
    read_code: 'read',
    read: 'read',
    list_directory: 'list',
    file_search: 'glob',
    glob: 'glob',
    grep_search: 'grep',
    grep: 'grep',
    fs_write: 'write',
    fs_append: 'write',
    write: 'write',
    str_replace: 'edit',
    edit: 'edit',
    delete_file: 'edit',
    execute_bash: 'bash',
    execute_pwsh: 'bash',
    shell: 'bash',
    control_bash_process: 'bash',
    control_pwsh_process: 'bash',
    get_process_output: 'bash',
    list_processes: 'bash',
    job_list: 'bash',
    job_cancel: 'bash',
    remote_web_search: 'websearch',
    web_search: 'websearch',
    web_fetch: 'webfetch',
    web: 'webfetch',
    invoke_sub_agent: 'task',
    subagent: 'task',
  },
  fromCanonical: {
    '*': '*',
    read: 'read_file',
    write: 'fs_write',
    edit: 'str_replace',
    bash: 'execute_bash',
    grep: 'grep_search',
    glob: 'file_search',
    list: 'list_directory',
    webfetch: 'web_fetch',
    websearch: 'remote_web_search',
    task: 'invoke_sub_agent',
  },
  mcp: {
    toCanonical(raw: string, ctx?: ToolContext): string | undefined {
      if (raw.startsWith('@')) {
        const rest = raw.slice(1);
        if (
          rest === '' ||
          rest === 'mcp' ||
          rest === 'powers' ||
          rest === 'builtin' ||
          rest === 'spec' ||
          rest === 'context' ||
          rest === 'web' ||
          rest === 'read' ||
          rest === 'write' ||
          rest === 'shell' ||
          rest === 'subagent'
        ) {
          return undefined;
        }
        const idx = rest.indexOf('/');
        if (idx > 0) {
          const server = rest.slice(0, idx);
          const tool = rest.slice(idx + 1);
          if (server.length > 0 && tool.length > 0) return `mcp:${server}:${tool}`;
        } else if (rest.length > 0) {
          return `mcp:${rest}:*`;
        }
        return undefined;
      }
      const servers = [...(ctx?.mcpServers ?? [])].sort((a, b) => b.length - a.length);
      for (const server of servers) {
        const norm = server.replace(/[^A-Za-z0-9_-]/g, '_');
        if (raw.startsWith(`mcp_${norm}_`) && raw.length > norm.length + 5) {
          return `mcp:${server}:${raw.slice(norm.length + 5)}`;
        }
      }
      return undefined;
    },
    fromCanonical(server: string, tool: string): string {
      return tool === '*' ? `@${server}` : `@${server}/${tool}`;
    },
  },
});

registerEventMap(
  'kiro',
  {
    sessionStart: 'SessionStart',
    sessionEnd: 'SessionEnd',
    userPromptSubmit: 'PromptSubmit',
    preToolUse: 'PreToolUse',
    postToolUse: 'PostToolUse',
    stop: 'AgentStop',
    subagentStop: 'SubagentStop',
    preCompact: 'PreCompact',
    fileSave: 'FileSave',
  },
  {
    // docs/research-final/kiro.md:422 (tool events by tool selector, file
    // events by path regex), :434 (compaction reason), :442 (SessionStart/
    // SessionEnd object matcher on session_type).  No matcher is documented
    // for PromptSubmit, AgentStop or SubagentStop.
    sessionStart: 'sessionType',
    sessionEnd: 'sessionType',
    preToolUse: 'toolName',
    postToolUse: 'toolName',
    preCompact: 'compactTrigger',
    fileSave: 'filePath',
  },
);

const KIRO_TAG_EXPANSIONS: Record<string, string[]> = {
  read: ['read', 'list', 'glob', 'grep'],
  write: ['write', 'edit'],
  shell: ['bash'],
  web: ['webfetch', 'websearch'],
  subagent: ['task'],
};

// `@server/tool` with the wildcards `*` and `?` (kiro.md:506).
registerMatcherMap('kiro', {
  toCanonical: Object.fromEntries(Object.entries(KIRO_TAG_EXPANSIONS).map(([tag, tools]) => [tag, tools.join('|')])),
  fromCanonical: {},
  isGlob: true,
});

function kiroPlaceholderToCanonicalText(chunk: string): string {
  return scanDollarPlaceholders(chunk, (text, index) => {
    const rest = text.slice(index);
    let m = /^\$\{@\}/.exec(rest);
    if (m) return { consumed: m[0].length, replacement: '{{ARGS}}' };
    m = /^\$\{([1-9]|10)\}/.exec(rest);
    if (m) return { consumed: m[0].length, replacement: `{{ARG:${m[1]}}}` };
    m = /^\$ARGUMENTS(?!\w)/.exec(rest);
    if (m) return { consumed: m[0].length, replacement: '{{ARGS}}' };
    return undefined;
  });
}

export const kiroPlaceholders: PlaceholderCodec = {
  id: 'kiro',
  // Kiro CLI substitutes $ARGUMENTS/${N}; skill-body substitution is CLI-only
  // (IDE surfaces receive the literal tokens), so planning emits a CLI-only note.
  supports: { skills: ['args', 'arg'], commands: ['args', 'arg'] },
  toCanonical(text: string): string {
    return mapOutsideFences(text, kiroPlaceholderToCanonicalText);
  },
  fromCanonical(text: string): { text: string; diagnostics: { code: 'lossy' | 'dropped'; message: string }[] } {
    const diagnostics: { code: 'lossy' | 'dropped'; message: string }[] = [];
    const out = replaceCanonicalPlaceholders(text, (token) => {
      switch (token.type) {
        case 'args':
          return '$ARGUMENTS';
        case 'arg':
          if (token.index >= 1 && token.index <= 10) return '${' + String(token.index) + '}';
          diagnostics.push({
            code: 'lossy',
            message: `Kiro CLI prompts document positional arguments \${1}..\${10}; ${token.raw} replaced with readable text`,
          });
          return placeholderFallback(token);
        case 'argname':
          diagnostics.push({
            code: 'lossy',
            message: `Kiro CLI prompts have no named arguments; ${token.raw} replaced with readable text`,
          });
          return placeholderFallback(token);
        case 'shell':
          diagnostics.push({
            code: 'lossy',
            message: `Kiro documents no inline shell placeholder; ${token.raw} replaced with readable text`,
          });
          return placeholderFallback(token);
        case 'file':
          diagnostics.push({
            code: 'lossy',
            message: `Kiro CLI prompts document no @path placeholder substitution; ${token.raw} replaced with readable text`,
          });
          return placeholderFallback(token);
        case 'input':
          diagnostics.push({
            code: 'lossy',
            message: `Kiro has no named prompt input placeholder; ${token.raw} replaced with readable text`,
          });
          return placeholderFallback(token);
      }
    });
    return { text: out, diagnostics };
  },
};
registerPlaceholderCodec('kiro', kiroPlaceholders);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Convert Kiro tool selectors/tags/built-in IDs to canonical tool names. */
function kiroToolsToCanonical(
  value: unknown,
  kind: ArtifactKind,
  itemName: string,
  diagnostics: Diagnostic[],
  ctx: ToolContext,
): string[] | undefined {
  const raw = splitToolSpecList(value);
  if (!raw) return undefined;
  const out: string[] = [];
  for (const token of raw) {
    if (token === '*') {
      if (!out.includes('*')) out.push('*');
      continue;
    }
    const expansion = KIRO_TAG_EXPANSIONS[token];
    if (expansion) {
      for (const t of expansion) if (!out.includes(t)) out.push(t);
      continue;
    }
    if (token.startsWith('subagent/') && token.length > 'subagent/'.length) {
      const agentName = token.slice('subagent/'.length);
      const canonical = formatRuleString('task', agentName);
      if (!out.includes(canonical)) out.push(canonical);
      continue;
    }
    const conv = toCanonicalTool(ADAPTER_ID, token, ctx);
    if (!conv.known) {
      diagnostics.push(diag('warn', 'lossy', kind, conv.notes[0] ?? `Unknown Kiro tool '${token}' passed through`, itemName));
    }
    if (!out.includes(conv.name)) out.push(conv.name);
  }
  return out;
}

/** Convert canonical tool names to Kiro tool selectors (built-in IDs / @mcp / subagent). */
function kiroToolsFromCanonical(
  tools: string[],
  kind: ArtifactKind,
  itemName: string,
  diagnostics: Diagnostic[],
  ctx: ToolContext,
  field?: string,
): string[] {
  const out: string[] = [];
  for (const token of tools) {
    if (token === '*') {
      out.push('*');
      continue;
    }
    const parsed = parseRuleString(token);
    if (parsed.tool === 'task' && parsed.specifier !== undefined && parsed.specifier.length > 0) {
      out.push(`subagent/${parsed.specifier}`);
      continue;
    }
    const conv = fromCanonicalTool(ADAPTER_ID, parsed.tool, ctx);
    if (!conv.known) {
      diagnostics.push(diag('warn', 'lossy', kind, conv.notes[0] ?? `No Kiro equivalent for canonical tool '${token}'; passed through`, itemName, field));
    }
    if (parsed.specifier !== undefined && conv.known) {
      diagnostics.push(
        diag('warn', 'lossy', kind, `Kiro tool '${conv.name}' does not support a parenthesised specifier; '${token}' written without it`, itemName, field),
      );
    }
    out.push(conv.name);
  }
  return out;
}

function normalizeKiroTrigger(raw: string): Hook['event'] {
  if (raw === 'PreCompaction') return 'preCompact';
  if (raw === 'AgentSpawn' || raw === 'agentSpawn') return 'sessionStart';
  return toCanonicalEvent(ADAPTER_ID, raw);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

const SKIP_DIRS = ['.kiro', '.agents', '.claude', '.opencode', '.devin', '.windsurf', 'dist', 'build', 'out', 'vendor', '.next'];

async function readInstructions(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const candidates: { rel: string; dir: string }[] = [];
  if (scope === 'project') {
    candidates.push({ rel: 'AGENTS.md', dir: '' });
    const dirs = await walkDirs(root, { skipDirs: SKIP_DIRS });
    for (const dir of dirs) candidates.push({ rel: joinPath(dir, 'AGENTS.md'), dir });
  } else {
    candidates.push({ rel: '.kiro/steering/AGENTS.md', dir: '' });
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
  const steeringRoot = path.join(root, '.kiro', 'steering');
  const files = (await walkFiles(steeringRoot)).filter((f) => f.toLowerCase().endsWith('.md'));
  const rules: Rule[] = [];
  for (const rel of files) {
    if (path.posix.basename(rel) === 'AGENTS.md') continue;
    const name = kebabFromPath(rel);
    const sourcePath = `.kiro/steering/${rel}`;
    const text = (await readTextIfExists(path.join(steeringRoot, ...rel.split('/')))) ?? '';
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'rules', `Steering file '${name}' has invalid frontmatter (${parsed.error}); treated as always-on`, name),
      );
    }
    const data = parsed.data;
    const inclusionRaw = asString(data.inclusion)?.trim();
    let activation: Rule['activation'] = 'always';
    let globs: string[] | undefined;
    let rawInclusion: string | undefined;
    if (inclusionRaw === undefined || inclusionRaw === '' || inclusionRaw === 'always') {
      activation = 'always';
    } else if (inclusionRaw === 'fileMatch') {
      if (Array.isArray(data.fileMatchPattern)) {
        globs = asStringList(data.fileMatchPattern);
      } else if (typeof data.fileMatchPattern === 'string' && data.fileMatchPattern.trim().length > 0) {
        globs = [data.fileMatchPattern.trim()];
      }
      if (globs && globs.length > 0) activation = 'glob';
      else {
        activation = 'always';
        bundle.diagnostics.push(
          diag('warn', 'lossy', 'rules', `Steering '${name}' has inclusion 'fileMatch' without a fileMatchPattern; treated as always-on`, name),
        );
      }
    } else if (inclusionRaw === 'manual') {
      activation = 'manual';
    } else if (inclusionRaw === 'auto') {
      activation = 'model';
    } else {
      activation = 'always';
      rawInclusion = inclusionRaw;
      bundle.diagnostics.push(
        diag('warn', 'lossy', 'rules', `Steering '${name}' has unknown inclusion '${inclusionRaw}'; treated as always-on`, name),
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
    const mappedKeys = new Set(['inclusion', 'fileMatchPattern', 'description']);
    if (activation === 'model') mappedKeys.add('name');
    const extraFm: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (mappedKeys.has(k)) continue;
      extraFm[k] = v;
    }
    const extraData: Record<string, unknown> = { frontmatter: extraFm };
    if (rawInclusion !== undefined) extraData.rawInclusion = rawInclusion;
    const fmName = activation === 'model' ? asString(data.name) : undefined;
    if (fmName !== undefined && fmName !== name) extraData.frontmatterName = fmName;
    setItemExtra(rule, ADAPTER_ID, extraData);
    rules.push(rule);
  }
  bundle.rules.push(...sortByName(rules));
}

async function readSkills(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const sourceDirs = ['.kiro/skills', '.agents/skills'];
  const byId = new Map<string, Skill>();
  for (const source of sourceDirs) {
    const absRoot = path.join(root, ...source.split('/'));
    const files = await walkFiles(absRoot);
    for (const rel of files) {
      if (path.posix.basename(rel) !== 'SKILL.md') continue;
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
      const fmName = asString(data.name);
      if (fmName !== undefined && fmName !== folderName) {
        bundle.diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill name '${fmName}' does not match directory '${folderName}' (Kiro requires name == folder name)`, name, 'name'),
        );
      }
      const description = asString(data.description) ?? '';
      if (description.trim().length === 0) {
        bundle.diagnostics.push(
          diag('warn', 'unverified', 'skills', `Skill '${name}' is missing the required description (Kiro Agent Skills)`, name),
        );
      }
      const rawBody = trimBody(parsed.body);
      const skill: Skill = {
        name,
        scope,
        sourcePath,
        description,
        body: kiroPlaceholders.toCanonical(rawBody),
        files: [],
      };
      const license = asString(data.license);
      if (license !== undefined) skill.license = license;
      const compatibility = asString(data.compatibility);
      if (compatibility !== undefined) skill.compatibility = compatibility;
      const metadata = asStringRecord(data.metadata);
      if (metadata !== undefined && Object.keys(metadata).length > 0) skill.metadata = metadata;
      const mappedKeys = new Set(['name', 'description', 'license', 'compatibility', 'metadata']);
      const extraFm: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(data)) {
        if (mappedKeys.has(k)) continue;
        extraFm[k] = v;
      }
      const extraData: Record<string, unknown> = { frontmatter: extraFm };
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

async function readCommands(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const dir = path.join(root, '.kiro', 'prompts');
  const files = (await walkFiles(dir)).filter((f) => f.toLowerCase().endsWith('.md'));
  const commands: Command[] = [];
  for (const rel of files) {
    const name = kebabFromPath(rel);
    const sourcePath = `.kiro/prompts/${rel}`;
    const text = (await readTextIfExists(path.join(dir, ...rel.split('/')))) ?? '';
    commands.push({
      name,
      scope,
      sourcePath,
      body: kiroPlaceholders.toCanonical(trimBody(text)),
    });
  }
  bundle.commands.push(...sortByName(commands));
}

async function readAgents(root: string, scope: Scope, bundle: Bundle, ctx: ToolContext): Promise<void> {
  const dir = path.join(root, '.kiro', 'agents');
  const files = await walkFiles(dir);
  const byName = new Map<string, Agent>();
  const taken = new Map<string, string>();
  const promptFiles = new Set<string>();
  // JSON first: the Markdown files it uses as prompts are no agents of their own.
  const jsonFirst = [...files.filter((f) => /\.json$/i.test(f)), ...files.filter((f) => /\.md$/i.test(f))];
  for (const rel of jsonFirst) {
    const lower = rel.toLowerCase();
    if (promptFiles.has(`.kiro/agents/${rel}`)) continue;
    const sourcePath = `.kiro/agents/${rel}`;
    const abs = path.join(dir, ...rel.split('/'));
    const base = path.posix.basename(rel);
    const derived = base.replace(/\.(md|json)$/i, '');
    let data: Record<string, unknown>;
    let body: string;
    if (lower.endsWith('.json')) {
      const res = await readJsoncIfExists(abs);
      if (res.errors.length > 0) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'agents', `Agent '${rel}' has JSON(C) syntax errors (${res.errors.join('; ')}); skipped`, rel),
        );
        continue;
      }
      if (res.value === undefined) continue;
      if (!isPlainObject(res.value)) {
        bundle.diagnostics.push(diag('warn', 'parse-error', 'agents', `Agent file '${rel}' top-level value is not an object; skipped`, rel));
        continue;
      }
      data = res.value;
      const prompt = asString(data.prompt);
      body = prompt !== undefined ? trimBody(prompt) : '';
      if (body.startsWith('file://')) {
        const loaded = await readNamedFile(ADAPTER_ID, scope, root, sourcePath, body.slice('file://'.length));
        if ('text' in loaded) {
          promptFiles.add(loaded.file);
          body = trimBody(loaded.text);
        } else {
          bundle.diagnostics.push(
            diag('warn', 'lossy', 'agents', `The prompt '${body}' of agent '${rel}' was not read: ${loaded.problem}; the agent only has this address as its prompt`, rel, 'prompt'),
          );
        }
      }
    } else {
      const text = (await readTextIfExists(abs)) ?? '';
      const parsed = parseFrontmatter(text);
      if (parsed.error) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'agents', `Agent file '${rel}' has invalid frontmatter and was skipped: ${parsed.error}`, rel),
        );
        continue;
      }
      data = parsed.data;
      body = trimBody(parsed.body);
    }
    const rawName = asString(data.name);
    const identifier = rawName && rawName.trim().length > 0 ? rawName.trim() : derived;
    const kebab = toKebab(identifier, 'agent');
    const name = claimName(taken, kebab, identifier);
    if (byName.has(name)) continue;
    if (name !== kebab) bundle.diagnostics.push(renamedDiagnostic('agents', kebab, name, sourcePath));
    const agent: Agent = {
      name,
      scope,
      sourcePath,
      description: asString(data.description) ?? '',
      body,
    };
    const model = asString(data.model);
    if (model !== undefined) agent.model = model;
    if (data.tools !== undefined) {
      const tools = kiroToolsToCanonical(data.tools, 'agents', name, bundle.diagnostics, ctx);
      if (tools !== undefined) agent.tools = tools;
    }
    if (data.excludedTools !== undefined) {
      const excluded = kiroToolsToCanonical(data.excludedTools, 'agents', name, bundle.diagnostics, ctx);
      if (excluded !== undefined) agent.disallowedTools = excluded;
    }
    const mappedKeys = new Set(['name', 'description', 'model', 'tools', 'excludedTools']);
    if (lower.endsWith('.json')) mappedKeys.add('prompt');
    const extraFm: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (mappedKeys.has(k)) continue;
      extraFm[k] = v;
    }
    const extraData: Record<string, unknown> = { frontmatter: extraFm };
    if (data.tools !== undefined) extraData.rawTools = data.tools;
    if (data.excludedTools !== undefined) extraData.rawExcludedTools = data.excludedTools;
    if (rawName !== undefined && rawName.trim().length > 0 && rawName !== name) extraData.originalName = rawName;
    setItemExtra(agent, ADAPTER_ID, extraData);
    byName.set(name, agent);
  }
  bundle.agents.push(...sortByName([...byName.values()]));
}

async function readMcp(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const rel = '.kiro/settings/mcp.json';
  const res = await readJsoncIfExists(path.join(root, '.kiro', 'settings', 'mcp.json'));
  if (!res.exists) return;
  if (res.errors.length > 0) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'mcp', `${rel} has JSON(C) syntax errors (${res.errors.join('; ')}); parsed best-effort`, rel),
    );
  }
  if (res.value === undefined) return;
  if (!isPlainObject(res.value)) {
    bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `${rel} top-level value is not an object; skipped`, rel));
    return;
  }
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(res.value)) {
    if (k === 'mcpServers') continue;
    rest[k] = v;
  }
  if (Object.keys(rest).length > 0) {
    bundle.extra ??= {};
    const existing = isPlainObject(bundle.extra[ADAPTER_ID]) ? copyPlainObject(bundle.extra[ADAPTER_ID]) : {};
    bundle.extra[ADAPTER_ID] = { ...existing, mcpFileExtras: rest };
  }
  const serversRaw = res.value.mcpServers;
  if (serversRaw === undefined) return;
  if (!isPlainObject(serversRaw)) {
    bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `${rel} "mcpServers" is not an object; skipped`, rel));
    return;
  }
  const servers: McpServer[] = [];
  for (const [name, entryRaw] of Object.entries(serversRaw)) {
    if (!isPlainObject(entryRaw)) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `MCP server '${name}' in ${rel} is not an object; skipped`, name));
      continue;
    }
    const entry = entryRaw;
    const command = asString(entry.command);
    const url = asString(entry.url);
    let server: McpServer;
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
    } else if (url !== undefined) {
      server = { name, scope, sourcePath: rel, transport: 'http', url };
      const headers = asStringRecord(entry.headers);
      if (headers !== undefined && Object.keys(headers).length > 0) server.headers = headers;
    } else {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'mcp', `MCP server '${name}' in ${rel} has neither command nor url; skipped`, name),
      );
      continue;
    }
    if (typeof entry.disabled === 'boolean') server.enabled = !entry.disabled;
    const rt = typeof entry.requestTimeout === 'number' && Number.isFinite(entry.requestTimeout) ? entry.requestTimeout : undefined;
    const t = typeof entry.timeout === 'number' && Number.isFinite(entry.timeout) ? entry.timeout : undefined;
    if (rt !== undefined) server.timeoutMs = rt;
    else if (t !== undefined) {
      server.timeoutMs = t;
      bundle.diagnostics.push(
        diag('warn', 'lossy', 'mcp', `MCP server '${name}' uses Kiro connection timeout (${t}ms); mapped to canonical timeoutMs (tool-call timeout semantics may differ)`, name, 'timeoutMs'),
      );
    }
    const disabledTools = asStringList(entry.disabledTools, { split: 'comma' });
    if (disabledTools !== undefined && disabledTools.length > 0) server.excludeTools = disabledTools;
    const mappedKeys = new Set([
      'command',
      'args',
      'env',
      'url',
      'headers',
      'disabled',
      'disabledTools',
      'requestTimeout',
      'timeout',
    ]);
    const extraEntry: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entry)) {
      if (mappedKeys.has(k)) continue;
      extraEntry[k] = v; // autoApprove, oauth, oauthScopes, unknown fields
    }
    promoteMcpFields(ADAPTER_ID, server, t === undefined ? extraEntry : { ...extraEntry, timeout: t });
    setItemExtra(server, ADAPTER_ID, extraEntry);
    servers.push(server);
  }
  bundle.mcpServers.push(...sortByName(servers));
}

async function readHooks(root: string, scope: Scope, bundle: Bundle, ctx: ToolContext): Promise<void> {
  const dir = path.join(root, '.kiro', 'hooks');
  const files = (await walkFiles(dir)).filter((f) => f.toLowerCase().endsWith('.json'));
  const hooks: Hook[] = [];
  for (const rel of files) {
    const sourcePath = `.kiro/hooks/${rel}`;
    const res = await readJsoncIfExists(path.join(dir, ...rel.split('/')));
    if (res.errors.length > 0) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'hooks', `${sourcePath} has JSON(C) syntax errors (${res.errors.join('; ')}); parsed best-effort`, sourcePath),
      );
    }
    if (res.value === undefined) continue;
    if (!isPlainObject(res.value)) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'hooks', `${sourcePath} top-level value is not an object; skipped`, sourcePath));
      continue;
    }
    const version = asString(res.value.version);
    if (version !== 'v1') {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'hooks', `${sourcePath} has version '${version ?? ''}' (expected "v1"); parsed best-effort`, sourcePath),
      );
    }
    const hooksRaw = res.value.hooks;
    if (!Array.isArray(hooksRaw)) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'hooks', `${sourcePath} "hooks" is not an array; skipped`, sourcePath));
      continue;
    }
    for (let i = 0; i < hooksRaw.length; i += 1) {
      const hookRaw = hooksRaw[i];
      if (!isPlainObject(hookRaw)) {
        bundle.diagnostics.push(diag('warn', 'parse-error', 'hooks', `${sourcePath} hooks[${i}] is not an object; skipped`, sourcePath));
        continue;
      }
      const rawName = asString(hookRaw.name);
      const triggerRaw = asString(hookRaw.trigger);
      if (rawName === undefined || rawName.trim().length === 0 || triggerRaw === undefined || triggerRaw.trim().length === 0) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'hooks', `${sourcePath} hooks[${i}] is missing required name or trigger; skipped`, sourcePath),
        );
        continue;
      }
      const action = hookRaw.action;
      if (!isPlainObject(action)) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'hooks', `Hook '${rawName}' in ${sourcePath} has no action object; skipped`, rawName),
        );
        continue;
      }
      const actionType = asString(action.type);
      if (actionType !== 'command' && actionType !== 'agent') {
        bundle.diagnostics.push(
          diag('warn', 'dropped', 'hooks', `Hook '${rawName}' has unsupported action.type '${actionType ?? ''}' (Kiro supports command|agent); dropped`, rawName),
        );
        continue;
      }
      const hook: Hook = {
        event: normalizeKiroTrigger(triggerRaw),
        type: actionType === 'command' ? 'command' : 'prompt',
        scope,
        sourcePath,
      };
      if (actionType === 'command') {
        const command = asString(action.command);
        if (command === undefined || command.length === 0) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'hooks', `Command hook '${rawName}' in ${sourcePath} has no action.command; skipped`, rawName),
          );
          continue;
        }
        hook.command = command;
      } else {
        const prompt = asString(action.prompt);
        if (prompt === undefined || prompt.length === 0) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'hooks', `Agent hook '${rawName}' in ${sourcePath} has no action.prompt; skipped`, rawName),
          );
          continue;
        }
        hook.prompt = prompt;
      }
      const matcherRaw = asString(hookRaw.matcher);
      if (matcherRaw !== undefined && matcherRaw.length > 0) {
        hook.matcher = readHookMatcher(ADAPTER_ID, hook.event, matcherRaw, ctx);
      }
      if (typeof hookRaw.timeout === 'number' && Number.isFinite(hookRaw.timeout)) {
        hook.timeoutMs = Math.round(hookRaw.timeout * 1000);
      }
      const extraData: Record<string, unknown> = { name: rawName };
      // A tag stands for more tools than the names it is translated to.
      if (matcherRaw?.split(/[|,]/).some((part) => Object.hasOwn(KIRO_TAG_EXPANSIONS, part.trim()))) extraData.rawMatcher = matcherRaw;
      const description = asString(hookRaw.description);
      if (description !== undefined) extraData.description = description;
      if (typeof hookRaw.enabled === 'boolean') extraData.enabled = hookRaw.enabled;
      if (isPlainObject(hookRaw.confirm)) extraData.confirm = copyPlainObject(hookRaw.confirm);
      const extraFields: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(hookRaw)) {
        if (['name', 'description', 'trigger', 'matcher', 'action', 'timeout', 'enabled', 'confirm'].includes(k)) continue;
        extraFields[k] = v;
      }
      if (Object.keys(extraFields).length > 0) extraData.extra = extraFields;
      setItemExtra(hook, ADAPTER_ID, extraData);
      hooks.push(hook);
    }
  }
  bundle.hooks.push(...hooks);
}

/** `mcp_<server>_<tool>` can only be split with the names of the servers at hand. */
async function readServerNames(root: string): Promise<ToolContext> {
  const { value } = await readJsoncIfExists(path.join(root, '.kiro', 'settings', 'mcp.json'));
  return { mcpServers: isPlainObject(value) && isPlainObject(value.mcpServers) ? Object.keys(value.mcpServers) : [] };
}

async function read(root: string, opts: { scope: Scope; kinds: ArtifactKind[] }): Promise<Bundle> {
  const bundle = createBundle(ADAPTER_ID);
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const scope = opts.scope;
  if (wantKind(kinds, 'instructions')) await readInstructions(root, scope, bundle);
  if (wantKind(kinds, 'rules')) await readRules(root, scope, bundle);
  if (wantKind(kinds, 'skills')) await readSkills(root, scope, bundle);
  if (wantKind(kinds, 'commands')) await readCommands(root, scope, bundle);
  const ctx = wantKind(kinds, 'agents') || wantKind(kinds, 'hooks') ? await readServerNames(root) : CTX_EMPTY;
  if (wantKind(kinds, 'agents')) await readAgents(root, scope, bundle, ctx);
  if (wantKind(kinds, 'mcp')) await readMcp(root, scope, bundle);
  if (wantKind(kinds, 'hooks')) await readHooks(root, scope, bundle, ctx);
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
  const kExtra = isPlainObject(bundle.extra?.[ADAPTER_ID])
    ? (bundle.extra[ADAPTER_ID] as Record<string, unknown>)
    : {};

  const wantHooks = wantKind(kinds, 'hooks');
  const wantPermissions = wantKind(kinds, 'permissions');
  if (wantHooks || wantPermissions) {
    reportForeignBundleExtras(ADAPTER_ID, bundle, diagnostics, 'permissions');
  }

  // ---- instructions -------------------------------------------------------
  if (wantKind(kinds, 'instructions')) {
    const pending = new Map<string, { bodies: string[]; names: string[] }>();
    for (const ins of bundle.instructions) {
      reportForeignExtras(ADAPTER_ID, 'instructions', ins.name, ins.extra, diagnostics, ['file']);
      const hint = asString(ins.extra?.[ADAPTER_ID]?.file);
      let rel: string;
      if (hint && safeRelFile(hint)) rel = hint;
      else if (ins.scope === 'user') rel = '.kiro/steering/AGENTS.md';
      else if (ins.dir) rel = joinPath(ins.dir, 'AGENTS.md');
      else rel = 'AGENTS.md';
      const entry = pending.get(rel) ?? { bodies: [], names: [] };
      entry.bodies.push(ins.body);
      entry.names.push(ins.name);
      pending.set(rel, entry);
    }
    for (const [rel, entry] of pending) {
      let content: string;
      if (entry.bodies.length > 1) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'instructions',
            `Multiple instructions (${entry.names.join(', ')}) merged into ${rel}; Kiro has one AGENTS.md per directory`,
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

  // ---- rules (steering) ---------------------------------------------------
  if (wantKind(kinds, 'rules')) {
    let alwaysTotal = 0;
    for (const rule of bundle.rules) {
      reportForeignExtras(ADAPTER_ID, 'rules', rule.name, rule.extra, diagnostics);
      const rExtra = isPlainObject(rule.extra?.[ADAPTER_ID]) ? rule.extra[ADAPTER_ID] : {};
      const extraFm = copyPlainObject(rExtra.frontmatter);
      const safeName = toKebab(rule.name, 'rule');
      if (safeName !== rule.name) {
        diagnostics.push(
          diag('warn', 'lossy', 'rules', `Rule name '${rule.name}' normalized to '${safeName}' for Kiro steering path`, rule.name, 'name'),
        );
      }
      const fm: Record<string, unknown> = { ...extraFm };
      const rawInclusion = asString(rExtra.rawInclusion);
      const inclusion =
        rawInclusion ??
        (rule.activation === 'always'
          ? 'always'
          : rule.activation === 'glob'
            ? 'fileMatch'
            : rule.activation === 'model'
              ? 'auto'
              : 'manual');
      fm.inclusion = inclusion;
      if (inclusion === 'fileMatch') {
        if (rule.globs && rule.globs.length > 0) {
          fm.fileMatchPattern = rule.globs.length === 1 ? rule.globs[0] : rule.globs;
        } else {
          fm.fileMatchPattern = [];
          diagnostics.push(
            diag('warn', 'lossy', 'rules', `Rule '${rule.name}' has glob activation without globs; written with empty fileMatchPattern`, rule.name),
          );
        }
      } else {
        delete fm.fileMatchPattern;
      }
      if (inclusion === 'auto') {
        fm.name = asString(rExtra.frontmatterName) ?? safeName;
        let desc = rule.description;
        if (desc === undefined || desc.trim().length === 0) {
          desc = firstNonEmptyLine(rule.body) || rule.name;
          diagnostics.push(
            diag(
              'warn',
              'lossy',
              'rules',
              `Steering rule '${rule.name}' uses inclusion: auto, which requires a description; synthesized '${desc}'`,
              rule.name,
            ),
          );
        }
        fm.description = desc;
      } else if (rule.description !== undefined && rule.description.length > 0) {
        fm.description = rule.description;
      } else {
        delete fm.description;
      }
      const content = serializeFrontmatter(fm, rule.body.trim());
      if (inclusion === 'always') {
        alwaysTotal += content.length;
        if (content.length > 40000) {
          diagnostics.push(
            diag(
              'warn',
              'lossy',
              'rules',
              `Always-included steering file '${rule.name}' is ${content.length} chars (> 40,000 Kiro IDE warning threshold)`,
              rule.name,
            ),
          );
        }
      }
      filesMapPut(files, diagnostics, 'rules', rule.name, { path: `.kiro/steering/${safeName}.md`, content });
    }
    if (alwaysTotal > 100000) {
      diagnostics.push(
        diag(
          'warn',
          'lossy',
          'rules',
          `Total always-included steering content is ${alwaysTotal} chars (> 100,000 Kiro IDE warning threshold)`,
          'kiro-steering',
        ),
      );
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
          diag('warn', 'lossy', 'skills', `Skill name '${skill.name}' normalized to '${folder}' for Kiro skill directory`, skill.name, 'name'),
        );
      }
      if (dirName && !/[\\/\0\u0000-\u001f\u007f]/.test(dirName) && dirName !== '.' && dirName !== '..' && Buffer.byteLength(dirName, 'utf8') <= 200) folder = dirName;
      if (folder.length > 64) {
        const truncated = folder.slice(0, 64).replace(/-+$/g, '');
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill directory name '${folder}' exceeds Kiro's 64-char limit; truncated to '${truncated}'`, skill.name, 'name'),
        );
        folder = truncated;
      }
      const fm: Record<string, unknown> = { ...extraFm };
      fm.name = asString(sExtra.frontmatterName) ?? folder;
      let desc = skill.description;
      if (desc.length === 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill '${skill.name}' has no description; Kiro requires a non-empty description`, skill.name, 'description'),
        );
      }
      if (desc.length > 1024) {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Description for '${skill.name}' is ${desc.length} chars; truncated to Kiro's 1024-char limit`, skill.name, 'description'),
        );
        desc = desc.slice(0, 1024);
      }
      fm.description = desc;
      if (skill.license !== undefined) fm.license = skill.license;
      else delete fm.license;
      if (skill.compatibility !== undefined) fm.compatibility = skill.compatibility;
      else delete fm.compatibility;
      if (skill.metadata !== undefined && Object.keys(skill.metadata).length > 0) fm.metadata = skill.metadata;
      else delete fm.metadata;
      if (skill.allowedTools !== undefined && skill.allowedTools.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'skills',
            `Skill allowedTools (${skill.allowedTools.join(', ')}) are not part of the documented Kiro skill schema (Agent Skills allowed-tools is UNVERIFIED for Kiro); not carried over`,
            skill.name,
            'allowedTools',
          ),
        );
      }
      if (skill.disableModelInvocation !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `disableModelInvocation is not part of the documented Kiro skill schema; not carried over for '${skill.name}'`, skill.name, 'disableModelInvocation'),
        );
      }
      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, kiroPlaceholders, 'skills', skill, diagnostics);
      if (findCanonicalPlaceholders(skill.body).some((m) => ['args', 'arg', 'argname'].includes(m.token.type))) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'skills',
            `Skill '${skill.name}' keeps Kiro CLI placeholder tokens ($ARGUMENTS/\${n}); substitution into skill bodies is Kiro CLI-only — IDE and other surfaces receive the literal tokens`,
            skill.name,
            'body',
          ),
        );
      }
      const content = serializeFrontmatter(fm, bodyText.trim());
      filesMapPut(files, diagnostics, 'skills', skill.name, { path: `.kiro/skills/${folder}/SKILL.md`, content });
      for (const f of skill.files) {
        if (!safeRelFile(f.path)) {
          diagnostics.push(diag('warn', 'lossy', 'skills', `Supporting file '${f.path}' has an unsafe path and is not carried over`, skill.name, 'files'));
          continue;
        }
        filesMapPut(files, diagnostics, 'skills', skill.name, { path: `.kiro/skills/${folder}/${f.path}`, content: f.content });
      }
    }
  }

  // ---- commands (CLI prompts) ---------------------------------------------
  if (wantKind(kinds, 'commands')) {
    for (const cmd of bundle.commands) {
      reportForeignExtras(ADAPTER_ID, 'commands', cmd.name, cmd.extra, diagnostics);
      const safeName = toKebab(cmd.name, 'command');
      if (safeName !== cmd.name) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command name '${cmd.name}' normalized to '${safeName}' for Kiro prompt path`, cmd.name, 'name'),
        );
      }
      if (cmd.description !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command description '${cmd.description}' is not representable in Kiro CLI prompts (no documented frontmatter); not carried over`, cmd.name, 'description'),
        );
      }
      if (cmd.argumentHint !== undefined && cmd.argumentHint.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command argumentHint '${cmd.argumentHint}' is not representable in Kiro CLI prompts; not carried over`, cmd.name, 'argumentHint'),
        );
      }
      if (cmd.model !== undefined) {
        diagnostics.push(
          diag('warn', 'model', 'commands', `Model '${cmd.model}' for command '${cmd.name}' is not representable in Kiro CLI prompts; dropped`, cmd.name),
        );
      }
      if (cmd.agent !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command agent '${cmd.agent}' is not representable in Kiro CLI prompts; not carried over`, cmd.name, 'agent'),
        );
      }
      if (cmd.allowedTools !== undefined && cmd.allowedTools.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command allowedTools is not representable in Kiro CLI prompts; not carried over for '${cmd.name}'`, cmd.name, 'allowedTools'),
        );
      }
      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, kiroPlaceholders, 'commands', cmd, diagnostics);
      const trimmed = bodyText.trim();
      const content = trimmed.length > 0 ? trimmed + '\n' : '';
      filesMapPut(files, diagnostics, 'commands', cmd.name, { path: `.kiro/prompts/${safeName}.md`, content });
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
        diagnostics.push(diag('warn', 'lossy', 'agents', `Agent name '${agent.name}' normalized to '${safeName}' for Kiro agent path`, agent.name, 'name'));
      }
      const fm: Record<string, unknown> = { ...extraFm };
      fm.name = asString(aExtra.originalName) ?? safeName;
      if (agent.description.length > 0) fm.description = agent.description;
      else delete fm.description;
      if (agent.model !== undefined) {
        fm.model = resolveModel(
          ADAPTER_ID,
          'agents',
          agent.name,
          agent.model,
          opts.modelMap,
          diagnostics,
          `Model '${agent.model}' for agent '${agent.name}' passed through verbatim; verify it is a valid Kiro model ID`,
        );
      } else {
        delete fm.model;
      }
      if (aExtra.rawTools !== undefined) {
        fm.tools = aExtra.rawTools;
      } else if (agent.tools !== undefined) {
        fm.tools = kiroToolsFromCanonical(agent.tools, 'agents', agent.name, diagnostics, ctx, 'tools');
      } else {
        delete fm.tools;
      }
      if (aExtra.rawExcludedTools !== undefined) {
        fm.excludedTools = aExtra.rawExcludedTools;
      } else if (agent.disallowedTools !== undefined) {
        fm.excludedTools = kiroToolsFromCanonical(agent.disallowedTools, 'agents', agent.name, diagnostics, ctx, 'disallowedTools');
      } else {
        delete fm.excludedTools;
      }
      if (agent.mode !== undefined) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'agents',
            `Agent mode '${agent.mode}' has no Kiro agent field; custom agents can be used as slash commands and subagents`,
            agent.name,
            'mode',
          ),
        );
      }
      const content = serializeFrontmatter(fm, agent.body.trim());
      filesMapPut(files, diagnostics, 'agents', agent.name, { path: `.kiro/agents/${safeName}.md`, content });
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
        if (server.transport === 'sse') {
          diagnostics.push(
            diag(
              'warn',
              'lossy',
              'mcp',
              `MCP server '${server.name}' uses SSE transport; Kiro mcp.json has no transport field (url is treated as a remote HTTP endpoint); url written as-is`,
              server.name,
              'transport',
            ),
          );
        }
        if (server.headers && Object.keys(server.headers).length > 0) entry.headers = server.headers;
        else delete entry.headers;
        delete entry.command;
        delete entry.args;
        delete entry.env;
      }
      if (server.enabled !== undefined) entry.disabled = !server.enabled;
      if (server.excludeTools && server.excludeTools.length > 0) entry.disabledTools = server.excludeTools;
      else delete entry.disabledTools;
      if (server.timeoutMs !== undefined) {
        entry.requestTimeout = server.timeoutMs;
        if (bundle.source !== ADAPTER_ID) {
          diagnostics.push(
            diag(
              'warn',
              'lossy',
              'mcp',
              `MCP server '${server.name}' timeoutMs mapped to Kiro requestTimeout (per tool call, total + idle)`,
              server.name,
              'timeoutMs',
            ),
          );
        }
      } else {
        delete entry.requestTimeout;
      }
      if (server.startupTimeoutMs !== undefined) entry.timeout = server.startupTimeoutMs;
      if (server.cwd !== undefined) {
        diagnostics.push(diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has cwd, which Kiro mcp.json does not support; not carried over`, server.name, 'cwd'));
      }
      if (server.includeTools && server.includeTools.length > 0) {
        diagnostics.push(diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' uses includeTools, which Kiro does not support; not carried over`, server.name, 'includeTools'));
      }
      const serialized = JSON.stringify({ env: server.env, headers: server.headers, command: server.command, args: server.args, url: server.url });
      if (/\$\{(?:env|file):/.test(serialized)) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'mcp',
            `MCP server '${server.name}' uses \${env:...}/\${file:...} interpolation; Kiro expands \${VAR} env placeholders`,
            server.name,
            'value',
          ),
        );
      }
      serversOut[server.name] = entry;
      any = true;
    }
    if (any) {
      const rootObj: Record<string, unknown> = { ...copyPlainObject(kExtra.mcpFileExtras), mcpServers: serversOut };
      const content = JSON.stringify(rootObj, null, 2) + '\n';
      filesMapPut(files, diagnostics, 'mcp', 'mcp.json', { path: '.kiro/settings/mcp.json', content, merge: 'json' });
    }
  }

  // ---- hooks --------------------------------------------------------------
  if (wantHooks) {
    const hooksOut: Record<string, unknown>[] = [];
    for (const hook of bundle.hooks) {
      reportForeignExtras(ADAPTER_ID, 'hooks', hookItemName(hook), hook.extra, diagnostics);
      const hExtra = isPlainObject(hook.extra?.[ADAPTER_ID]) ? hook.extra[ADAPTER_ID] : {};
      const eventName = fromCanonicalEvent(ADAPTER_ID, hook.event);
      if (!eventName) {
        diagnostics.push(
          diag('warn', 'dropped', 'hooks', `Hook event '${hook.event}' has no Kiro hook trigger mapping; dropped`, hookItemName(hook)),
        );
        continue;
      }
      if (hook.type !== 'command' && hook.type !== 'prompt') {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'hooks',
            `Hook handler type '${hook.type}' for event '${hook.event}' is not supported by Kiro hooks (action.type command|agent only); dropped`,
            hookItemName(hook),
          ),
        );
        continue;
      }
      const def: Record<string, unknown> = { ...copyPlainObject(hExtra.extra) };
      const eventForName = hook.event.startsWith('other:') ? hook.event.slice('other:'.length) : hook.event;
      def.name = asString(hExtra.name) ?? `${toKebab(eventForName, 'hook')}-hook`;
      if (hExtra.description !== undefined) def.description = hExtra.description;
      def.trigger = eventName;
      const matcher = asString(hExtra.rawMatcher) ?? resolveHookMatcher(ADAPTER_ID, bundle.source, hook, diagnostics, ctx);
      if (matcher !== undefined && matcher.length > 0) {
        def.matcher = matcher;
      }
      if (hook.type === 'command') {
        if (!hook.command) {
          diagnostics.push(
            diag('warn', 'dropped', 'hooks', `Command hook for event '${hook.event}' has no command; dropped`, hookItemName(hook)),
          );
          continue;
        }
        def.action = { type: 'command', command: hook.command };
      } else {
        if (!hook.prompt) {
          diagnostics.push(
            diag('warn', 'dropped', 'hooks', `Prompt hook for event '${hook.event}' has no prompt; dropped`, hookItemName(hook)),
          );
          continue;
        }
        def.action = { type: 'agent', prompt: hook.prompt };
      }
      if (hook.timeoutMs !== undefined) def.timeout = hook.timeoutMs / 1000;
      if (typeof hExtra.enabled === 'boolean') def.enabled = hExtra.enabled;
      if (isPlainObject(hExtra.confirm)) def.confirm = copyPlainObject(hExtra.confirm);
      hooksOut.push(def);
    }
    if (hooksOut.length > 0) {
      const content = JSON.stringify({ version: 'v1', hooks: hooksOut }, null, 2) + '\n';
      filesMapPut(files, diagnostics, 'hooks', '.kiro/hooks/harness-bridge.json', {
        path: '.kiro/hooks/harness-bridge.json',
        content,
        merge: 'json',
      });
    }
  }

  // ---- permissions: none (agent-scoped / per-user outside repo) -> dropped -
  if (wantPermissions) {
    if (bundle.permissions !== undefined) {
      for (const effect of ['allow', 'ask', 'deny'] as const) {
        for (const rule of bundle.permissions[effect]) {
          diagnostics.push(
            permissionDropDiagnostic(
              effect,
              rule,
              `Kiro permission rules are per-user (~/.kiro/settings/permissions.yaml or workspace-roots) or agent-scoped (agent permissions.rules); bundle rule '${rule}' (${effect}) was dropped`,
            ),
          );
        }
      }
    }
  }

  return { files: [...files.values()], diagnostics };
}

// ---------------------------------------------------------------------------
// Adapter export
// ---------------------------------------------------------------------------

export const kiroAdapter: Adapter = {
  id: ADAPTER_ID,
  displayName: 'Kiro',
  status: 'active',
  supports: {
    instructions: 'full',
    rules: 'full',
    skills: 'partial',
    commands: 'partial',
    agents: 'partial',
    mcp: 'partial',
    hooks: 'partial',
    permissions: 'none',
  },
  async detect(root: string): Promise<boolean> {
    return pathExists(path.join(root, '.kiro'));
  },
  read,
  plan,
};

export default kiroAdapter;
