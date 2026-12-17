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
  createBundle,
  diag,
  isPlainObject,
  kebabFromPath,
  plannedFileMap,
  reportForeignBundleExtras,
  reportForeignExtras,
  setItemExtra,
  sortByName,
  stripUndefinedDeep,
  toKebab,
  trimBody,
  wantKind,
  joinPath,
  hookItemName,
  planRulesAsInstructionSections,
} from './common.js';
import { openCodePlaceholders } from '../ir/placeholders.js';
import {
  formatRuleString,
  parseRuleString,
  registerToolMap,
  splitMcpCanonical,
  toCanonicalTool,
  type ToolContext,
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
  Rule,
  Scope,
  Skill,
  SkillFile,
} from '../ir/types.js';

type Effect = 'allow' | 'ask' | 'deny';

// ---------------------------------------------------------------------------
// Tool map registration
// ---------------------------------------------------------------------------

function normalizeMcpName(server: string): string {
  return server.replace(/[^A-Za-z0-9_-]/g, '_');
}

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
        const norm = normalizeMcpName(server);
        if (raw.startsWith(norm + '_') && raw.length > norm.length + 1) {
          return `mcp:${server}:${raw.slice(norm.length + 1)}`;
        }
      }
      return undefined;
    },
    fromCanonical(server: string, tool: string): string {
      return `${normalizeMcpName(server)}_${tool}`;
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

function copyPlainObject(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? (stripUndefinedDeep(value) as Record<string, unknown>) : {};
}

function safeRelFile(rel: string): boolean {
  if (rel.length === 0 || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')) return false;
  if (/^[A-Za-z]:/.test(rel) || /[\u0000-\u001f\u007f]/.test(rel)) return false;
  return rel.split('/').every(
    (s) => s.length > 0 && s !== '.' && s !== '..' && Buffer.byteLength(s, 'utf8') <= 200,
  );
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

function firstNonEmptyLine(body: string): string {
  for (const line of body.split(/\r?\n/)) {
    const t = line.trim();
    if (t.length > 0) return t;
  }
  return '';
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
): string {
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
    if (parts) return `${normalizeMcpName(parts.server)}_${parts.tool}`;
  }
  if (OPENCODE_OPAQUE_ACTIONS.has(tool)) return tool;
  diagnostics.push(
    diag(
      'warn',
      'lossy',
      kind,
      `No OpenCode permission action for canonical tool '${tool}'; passed through verbatim`,
      item,
    ),
  );
  void ctx;
  return tool;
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

function mergeConfigObjects(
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

function filesMapPut(map: Map<string, PlannedFile>, file: PlannedFile): void {
  map.set(file.path, file);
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
    const rel = '.config/opencode/AGENTS.md';
    const text = await readTextIfExists(path.join(root, '.config', 'opencode', 'AGENTS.md'));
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
        if (isUrl(entry)) {
          bundle.diagnostics.push(
            diag('warn', 'unverified', 'instructions', `Remote instructions entry '${entry}' was not fetched; body left empty`, name),
          );
        } else if (isSimpleLocalPath(entry)) {
          const text = await readTextIfExists(path.join(root, ...entry.split('/')));
          if (text !== undefined) ins.body = text;
          else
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
        setItemExtra(ins, ADAPTER_ID, { instructionsEntry: entry });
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
        body: openCodePlaceholders.toCanonical(rawBody),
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
      const name = kebabFromPath(rel);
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
      if (model !== undefined) cmd.model = model;
      const mappedKeys = new Set(['description', 'agent', 'model']);
      const extraFm: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(data)) {
        if (!mappedKeys.has(k)) extraFm[k] = v;
      }
      setItemExtra(cmd, ADAPTER_ID, { frontmatter: extraFm });
      byName.set(name, cmd);
    }
  }

  // JSON/JSONC `commands` object.
  if (config.commands !== undefined) {
    if (!isPlainObject(config.commands)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'commands', 'opencode config "commands" is not an object; skipped', 'commands'),
      );
    } else {
      for (const [id, entryRaw] of Object.entries(config.commands)) {
        if (!isPlainObject(entryRaw)) continue;
        const template = asString(entryRaw.template);
        if (template === undefined) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'commands', `OpenCode JSON command '${id}' has no template; skipped`, id),
          );
          continue;
        }
        const name = toKebab(id, 'command');
        const cmd: Command = {
          name,
          scope,
          sourcePath: 'opencode.json#commands',
          body: openCodePlaceholders.toCanonical(trimBody(template)),
        };
        const description = asString(entryRaw.description);
        if (description !== undefined) cmd.description = description;
        const agent = asString(entryRaw.agent);
        if (agent !== undefined) cmd.agent = agent;
        const model = asString(entryRaw.model);
        if (model !== undefined) cmd.model = model;
        const mappedKeys = new Set(['template', 'description', 'agent', 'model']);
        const extraFm: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(entryRaw)) {
          if (!mappedKeys.has(k)) extraFm[k] = v;
        }
        setItemExtra(cmd, ADAPTER_ID, { frontmatter: extraFm });
        byName.set(name, cmd);
      }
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
  const dirs =
    scope === 'user'
      ? [{ abs: path.join(root, '.config', 'opencode', 'agents'), label: '.config/opencode/agents' }]
      : [
          { abs: path.join(root, '.opencode', 'agent'), label: '.opencode/agent' },
          { abs: path.join(root, '.opencode', 'agents'), label: '.opencode/agents' },
        ];
  for (const dir of dirs) {
    const files = (await walkFiles(dir.abs)).filter((f) => f.toLowerCase().endsWith('.md'));
    for (const rel of files) {
      const text = (await readTextIfExists(path.join(dir.abs, ...rel.split('/')))) ?? '';
      const parsed = parseFrontmatter(text);
      const data = parsed.data;
      const fmName = asString(data.name);
      const rawId = rel.replace(/\.(md|markdown)$/i, '');
      const name = toKebab(fmName ?? rawId, 'agent');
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
      const mappedKeys = new Set(['name', 'description', 'mode', 'model']);
      const extraFm: Record<string, unknown> = {};
      if (mode === 'primary' || mode === 'subagent' || mode === 'all') {
        agent.mode = mode;
      } else if (data.mode !== undefined) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'agents', `Agent '${name}' has invalid mode '${mode ?? ''}'; preserved as extra field`, name),
        );
        extraFm.mode = data.mode;
      }
      const modelParsed = parseOpencodeModel(data.model);
      if (modelParsed.model !== undefined) agent.model = modelParsed.model;
      if (modelParsed.modelObject !== undefined) {
        extraFm.modelObject = modelParsed.modelObject;
        // modelObject is stored separately below
        delete extraFm.modelObject;
      }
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

  if (config.agents !== undefined) {
    if (!isPlainObject(config.agents)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', 'opencode config "agents" is not an object; skipped', 'agents'),
      );
    } else {
      for (const [id, entryRaw] of Object.entries(config.agents)) {
        if (!isPlainObject(entryRaw)) continue;
        const name = toKebab(id, 'agent');
        const existing = byName.get(name);
        const agent: Agent = existing ?? {
          name,
          scope,
          sourcePath: 'opencode.json#agents',
          description: '',
          body: '',
        };
        if (asString(entryRaw.name) !== undefined) {
          bundle.diagnostics.push(
            diag('warn', 'lossy', 'agents', `JSON agent '${name}' has a V1 'name' field, which OpenCode V2 ignores; dropped`, name),
          );
        }
        const description = asString(entryRaw.description);
        if (description !== undefined) agent.description = description;
        const system = asString(entryRaw.system);
        if (system !== undefined) agent.body = trimBody(system);
        const mode = asString(entryRaw.mode);
        if (mode === 'primary' || mode === 'subagent' || mode === 'all') {
          agent.mode = mode;
        } else if (entryRaw.mode !== undefined) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'agents', `JSON agent '${name}' has invalid mode '${mode ?? ''}'; ignored`, name),
          );
        }
        const modelParsed = parseOpencodeModel(entryRaw.model);
        if (modelParsed.model !== undefined) agent.model = modelParsed.model;
        const extra = isPlainObject(existing?.extra?.[ADAPTER_ID]) ? copyPlainObject(existing!.extra![ADAPTER_ID]) : {};
        const extraFm = isPlainObject(extra.frontmatter) ? copyPlainObject(extra.frontmatter) : {};
        if (modelParsed.modelObject !== undefined) extra.modelObject = modelParsed.modelObject;
        const mappedKeys = new Set(['name', 'description', 'mode', 'model', 'system']);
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
        diag('warn', 'dropped', 'mcp', `MCP server '${name}' has no type; OpenCode V2 ignores entries without type; dropped`, name),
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
    if (typeof entry.disabled === 'boolean') server.enabled = !entry.disabled;
    if (entry.timeout !== undefined) {
      if (isPlainObject(entry.timeout)) {
        const candidate =
          typeof entry.timeout.execution === 'number'
            ? entry.timeout.execution
            : typeof entry.timeout.startup === 'number'
              ? entry.timeout.startup
              : typeof entry.timeout.catalog === 'number'
                ? entry.timeout.catalog
                : undefined;
        if (candidate !== undefined) server.timeoutMs = candidate;
      }
    }
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entry)) {
      if (mappedKeys.has(k)) continue;
      extra[k] = v;
    }
    if (isPlainObject(entry.timeout)) extra.timeoutObject = entry.timeout;
    setItemExtra(server, ADAPTER_ID, extra);
    servers.push(server);
  }
  bundle.mcpServers.push(...sortByName(servers));
}

function readPermissions(config: Record<string, unknown>, bundle: Bundle): void {
  if (config.permissions === undefined) return;
  if (!Array.isArray(config.permissions)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'permissions', 'opencode config "permissions" is not an array (V2 expects ordered rules); skipped', 'permissions'),
    );
    return;
  }
  const ctx: ToolContext = { mcpServers: bundle.mcpServers.map((s) => s.name) };
  const permissions: Record<Effect, string[]> = { allow: [], ask: [], deny: [] };
  const effectsSeen = new Set<Effect>();
  for (const ruleRaw of config.permissions) {
    if (!isPlainObject(ruleRaw)) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'permissions', 'OpenCode permission rule is not an object; skipped', 'permissions'));
      continue;
    }
    const action = asString(ruleRaw.action);
    const resource = asString(ruleRaw.resource);
    const effect = asString(ruleRaw.effect);
    if (action === undefined || resource === undefined || (effect !== 'allow' && effect !== 'ask' && effect !== 'deny')) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'permissions', 'OpenCode permission rule needs string action, resource and effect allow|ask|deny; skipped', 'permissions'),
      );
      continue;
    }
    const item = `${action}(${resource})`;
    const canonicalAction = opencodeActionToCanonical(action, ctx, bundle.diagnostics, item);
    permissions[effect].push(formatRuleString(canonicalAction, resource));
    effectsSeen.add(effect);
  }
  if (effectsSeen.size > 1) {
    bundle.diagnostics.push(
      diag(
        'warn',
        'lossy',
        'permissions',
        'OpenCode ordered permission rules (last match wins) lose cross-effect ordering when grouped into canonical allow/ask/deny lists',
        'permissions',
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
  const consumed = new Set(['instructions', 'commands', 'agents', 'mcp', 'permissions']);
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

interface PendingInstructionFile {
  instructionBodies: string[];
  instructionNames: string[];
  ruleSections: string[];
}

function plan(bundle: Bundle, opts: { kinds: ArtifactKind[] }): { files: PlannedFile[]; diagnostics: Diagnostic[] } {
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const files = plannedFileMap();
  const diagnostics: Diagnostic[] = [];
  const ctx: ToolContext = { mcpServers: bundle.mcpServers.map((s) => s.name) };

  const allItems = [
    ...bundle.instructions,
    ...bundle.rules,
    ...bundle.skills,
    ...bundle.commands,
    ...bundle.agents,
    ...bundle.mcpServers,
    ...bundle.hooks,
  ];
  const useUserLayout = allItems.some((i) => i.scope === 'user');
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

  const configOut: Record<string, unknown> = { ...configExtra };
  const configInstructions: string[] = [];

  // ---- instructions -------------------------------------------------------
  const pending = new Map<string, PendingInstructionFile>();
  const ensurePending = (rel: string): PendingInstructionFile => {
    let p = pending.get(rel);
    if (!p) {
      p = { instructionBodies: [], instructionNames: [], ruleSections: [] };
      pending.set(rel, p);
    }
    return p;
  };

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
      const p = ensurePending(rel);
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
      const p = ensurePending(rel);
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
      const sExtra = isPlainObject(skill.extra?.[ADAPTER_ID]) ? skill.extra[ADAPTER_ID] : {};
      const extraFm = copyPlainObject(sExtra.frontmatter);
      let folder = toKebab(skill.name, 'skill');
      if (folder !== skill.name && typeof sExtra.dirName !== 'string') {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill name '${skill.name}' normalized to '${folder}' for OpenCode skill ID`, skill.name),
        );
      }
      const dirName = asString(sExtra.dirName);
      if (dirName && !/[\\/\0\u0000-\u001f\u007f]/.test(dirName) && dirName !== '.' && dirName !== '..' && Buffer.byteLength(dirName, 'utf8') <= 200) folder = dirName;
      const fm: Record<string, unknown> = { ...extraFm };
      const displayName = asString(sExtra.name);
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
      if (skill.license !== undefined) fm.license = skill.license;
      if (skill.compatibility !== undefined) fm.compatibility = skill.compatibility;
      if (skill.allowedTools !== undefined && skill.allowedTools.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'skills',
            `Skill allowedTools (${skill.allowedTools.join(', ')}) are not supported in OpenCode skill frontmatter; dropped`,
            skill.name,
          ),
        );
        delete fm['allowed-tools'];
      }
      const ph = openCodePlaceholders.fromCanonical(skill.body);
      for (const d of ph.diagnostics) diagnostics.push(diag('warn', d.code, 'skills', d.message, skill.name));
      const base = projectPrefix(skill.scope, 'skills');
      const content = serializeFrontmatter(fm, ph.text.trim());
      filesMapPut(files, { path: `${base}/${folder}/SKILL.md`, content });
      for (const f of skill.files) {
        if (!safeRelFile(f.path)) {
          diagnostics.push(diag('warn', 'dropped', 'skills', `Supporting file '${f.path}' has an unsafe path and was dropped`, skill.name));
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
      if (cmd.model !== undefined) {
        fm.model = cmd.model;
        diagnostics.push(
          diag('warn', 'model', 'commands', `Model '${cmd.model}' for command '${cmd.name}' passed through verbatim; verify it is valid for OpenCode`, cmd.name),
        );
      } else {
        delete fm.model;
      }
      if (cmd.argumentHint !== undefined && cmd.argumentHint.length > 0) {
        diagnostics.push(
          diag('warn', 'dropped', 'commands', `Command argumentHint '${cmd.argumentHint}' is not supported in OpenCode commands; dropped`, cmd.name),
        );
      }
      if (cmd.allowedTools !== undefined && cmd.allowedTools.length > 0) {
        diagnostics.push(
          diag('warn', 'dropped', 'commands', `Command allowedTools (${cmd.allowedTools.join(', ')}) are not supported in OpenCode commands; dropped`, cmd.name),
        );
      }
      const safeName = toKebab(cmd.name, 'command');
      if (safeName !== cmd.name) {
        diagnostics.push(diag('warn', 'lossy', 'commands', `Command name '${cmd.name}' normalized to '${safeName}' for OpenCode command path`, cmd.name));
      }
      const ph = openCodePlaceholders.fromCanonical(cmd.body);
      for (const d of ph.diagnostics) diagnostics.push(diag('warn', d.code, 'commands', d.message, cmd.name));
      const content = serializeFrontmatter(fm, ph.text.trim());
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
        diagnostics.push(diag('warn', 'lossy', 'agents', `Agent name '${agent.name}' normalized to '${safeName}' for OpenCode agent path`, agent.name));
      }
      const fm: Record<string, unknown> = { ...extraFm };
      if (agent.description.length > 0) fm.description = agent.description;
      else delete fm.description;
      if (agent.mode !== undefined) {
        fm.mode = agent.mode;
      } else if (bundle.source !== ADAPTER_ID) {
        fm.mode = 'subagent';
        diagnostics.push(
          diag('warn', 'approximated', 'agents', `Agent '${agent.name}' mode defaulted to 'subagent' for OpenCode (source agents behave as subagents)`, agent.name),
        );
      } else {
        delete fm.mode;
      }
      const modelObject = aExtra.modelObject;
      if (isPlainObject(modelObject)) {
        fm.model = modelObject;
      } else if (agent.model !== undefined) {
        fm.model = agent.model;
      } else {
        delete fm.model;
      }
      if (agent.model !== undefined) {
        diagnostics.push(
          diag('warn', 'model', 'agents', `Model '${agent.model}' for agent '${agent.name}' passed through verbatim; verify it is valid for OpenCode`, agent.name),
        );
      }
      if (fm.permissions === undefined) {
        const toolsPresent = agent.tools !== undefined;
        const disallowed = agent.disallowedTools ?? [];
        if (toolsPresent || disallowed.length > 0) {
          const rules: { action: string; resource: string; effect: Effect }[] = [];
          if (agent.tools !== undefined) {
            rules.push({ action: '*', resource: '*', effect: 'deny' });
            for (const tool of agent.tools) {
              const action = opencodeActionFromCanonical(tool, ctx, diagnostics, agent.name, 'agents');
              rules.push({ action, resource: '*', effect: 'allow' });
            }
          }
          for (const tool of disallowed) {
            const action = opencodeActionFromCanonical(tool, ctx, diagnostics, agent.name, 'agents');
            rules.push({ action, resource: '*', effect: 'deny' });
          }
          fm.permissions = rules;
          diagnostics.push(
            diag(
              'warn',
              'approximated',
              'agents',
              `Agent '${agent.name}' tools/disallowedTools approximated as OpenCode agent permissions rules`,
              agent.name,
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
    for (const server of bundle.mcpServers) {
      reportForeignExtras(ADAPTER_ID, 'mcp', server.name, server.extra, diagnostics);
      const sExtra = copyPlainObject(server.extra?.[ADAPTER_ID]);
      if (server.transport === 'sse') {
        diagnostics.push(
          diag('warn', 'dropped', 'mcp', `OpenCode has no SSE MCP transport; server '${server.name}' dropped`, server.name),
        );
        continue;
      }
      const entry: Record<string, unknown> = { ...sExtra };
      const timeoutObject = entry.timeoutObject;
      delete entry.timeoutObject;
      if (server.transport === 'stdio') {
        if (!server.command) {
          diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no command for stdio transport; dropped`, server.name));
          continue;
        }
        entry.type = 'local';
        entry.command = [server.command, ...(server.args ?? [])];
        if (server.cwd !== undefined) entry.cwd = server.cwd;
        if (server.env && Object.keys(server.env).length > 0) entry.environment = server.env;
      } else {
        if (!server.url) {
          diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no url for http transport; dropped`, server.name));
          continue;
        }
        entry.type = 'remote';
        entry.url = server.url;
        if (server.headers && Object.keys(server.headers).length > 0) entry.headers = server.headers;
        if (server.cwd !== undefined) {
          diagnostics.push(diag('warn', 'dropped', 'mcp', `Remote MCP server '${server.name}' has cwd, which OpenCode does not support; dropped`, server.name));
        }
      }
      if (server.enabled !== undefined) entry.disabled = !server.enabled;
      if (timeoutObject !== undefined) {
        entry.timeout = timeoutObject;
      } else if (server.timeoutMs !== undefined) {
        entry.timeout = { execution: server.timeoutMs };
        diagnostics.push(
          diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' timeoutMs mapped to OpenCode timeout.execution`, server.name),
        );
      }
      if ((server.includeTools && server.includeTools.length > 0) || (server.excludeTools && server.excludeTools.length > 0)) {
        diagnostics.push(
          diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' uses includeTools/excludeTools, which OpenCode does not support; dropped (use permission rules instead)`, server.name),
        );
      }
      const serialized = JSON.stringify({ env: server.env, headers: server.headers, command: server.command, args: server.args, url: server.url });
      if (/\$\{[A-Za-z_]/.test(serialized)) {
        diagnostics.push(
          diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' uses \${VAR} expansion; OpenCode uses {env:VAR} (defaults like \${VAR:-x} have no equivalent)`, server.name),
        );
      }
      mcpOut[server.name] = entry;
      mcpAny = true;
    }
  }
  if (wantKind(kinds, 'mcp') && (mcpAny || mcpTimeout !== undefined)) {
    const mcp: Record<string, unknown> = {};
    if (Object.keys(mcpOut).length > 0) mcp.servers = mcpOut;
    if (mcpTimeout !== undefined) mcp.timeout = mcpTimeout;
    configOut.mcp = mcp;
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
          `OpenCode has no declarative hook configuration; hook for event '${hook.event}' (${hook.type} handler) cannot be converted and was dropped (reimplement as a V2 plugin hook)`,
          hookItemName(hook),
        ),
      );
    }
  }

  // ---- permissions --------------------------------------------------------
  if (wantKind(kinds, 'permissions') && bundle.permissions !== undefined) {
    const perms = bundle.permissions;
    const rulesOut: { action: string; resource: string; effect: Effect }[] = [];
    let distinctEffects = 0;
    for (const effect of ['allow', 'ask', 'deny'] as const) {
      if (perms[effect].length > 0) distinctEffects += 1;
      for (const rule of perms[effect]) {
        const parsed = parseRuleString(rule);
        const action = opencodeActionFromCanonical(parsed.tool, ctx, diagnostics, rule);
        if (parsed.tool.startsWith('mcp:') && parsed.specifier === undefined) {
          diagnostics.push(
            diag(
              'warn',
              'lossy',
              'permissions',
              `OpenCode permission rules require an explicit resource; MCP rule '${rule}' written with resource '*'`,
              rule,
            ),
          );
        }
        rulesOut.push({ action, resource: parsed.specifier ?? '*', effect });
      }
    }
    if (distinctEffects > 1) {
      diagnostics.push(
        diag(
          'warn',
          'lossy',
          'permissions',
          'OpenCode permissions are ordered last-match-wins; canonical allow/ask/deny rules were emitted in allow→ask→deny order to approximate deny>ask>allow precedence',
          'permissions',
        ),
      );
    }
    configOut.permissions = rulesOut;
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
