/**
 * Cline adapter (authoritative reference: docs/research-final/cline.md).
 *
 * Configuration is unified under `.cline/` (project) and `~/.cline/` (global)
 * while legacy `.clinerules/` layouts are still read.  This adapter writes
 * the current `.cline/` layout:
 *
 *  - instructions: AGENTS.md (project root; global `~/.agents/AGENTS.md`)
 *  - rules: `.cline/rules/*.md` + legacy `.clinerules/*.md` / single
 *    `.clinerules` file / `.cursorrules` / `.windsurfrules` (`paths:` frontmatter)
 *  - skills: `.cline/skills/<name>/SKILL.md` + legacy `.clinerules/skills/`,
 *    `.claude/skills/`, `.agents/skills/`
 *  - commands: `.cline/workflows/*.md` + legacy `.clinerules/workflows/`
 *  - agents: none (file-based profiles have an UNVERIFIED schema) -> dropped
 *  - MCP: global-only (`~/.cline/data/settings/cline_mcp_settings.json`);
 *    written as `harness-bridge-out/cline/cline_mcp_settings.snippet.json`
 *  - hooks: executable files named after the event under `.cline/hooks/`
 *    (+ legacy `.clinerules/hooks/`) written with mode 0o755
 *  - permissions: none file-based -> dropped
 */

import * as path from 'node:path';
import {
  ALL_KINDS,
  createBundle,
  diag,
  hookItemName,
  isPlainObject,
  kebabFromPath,
  plannedFileMap,
  reportForeignBundleExtras,
  reportSkillPathsDropped,
  reportForeignExtras,
  setItemExtra,
  sortByName,
  stripUndefinedDeep,
  toKebab,
  trimBody,
  wantKind,
} from './common.js';
import {
  placeholderFallback,
  registerPlaceholderCodec,
  replaceCanonicalPlaceholders,
  type PlaceholderCodec,
} from '../ir/placeholders.js';
import { registerToolMap } from '../ir/tools.js';
import { fromCanonicalEvent, registerEventMap, toCanonicalEvent } from '../ir/events.js';
import {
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
  walkFiles,
} from '../util/fs.js';
import type {
  Adapter,
  ArtifactKind,
  Bundle,
  Command,
  Diagnostic,
  Hook,
  Instruction,
  McpServer,
  PlannedFile,
  Rule,
  Scope,
  Skill,
  SkillFile,
} from '../ir/types.js';

const ADAPTER_ID = 'cline' as const;

// ---------------------------------------------------------------------------
// Tool, event and placeholder map registration
// ---------------------------------------------------------------------------

registerToolMap('cline', {
  toCanonical: {
    read_file: 'read',
    read_files: 'read',
    write_to_file: 'write',
    write_file: 'write',
    editor: 'edit',
    apply_patch: 'edit',
    run_commands: 'bash',
    execute_command: 'bash',
    search_files: 'grep',
    list_files: 'list',
    list_code_definition_names: 'list',
    new_task: 'task',
    spawn_agent: 'task',
    skills: 'skill',
  },
  fromCanonical: {
    read: 'read_files',
    write: 'write_to_file',
    edit: 'editor',
    bash: 'run_commands',
    grep: 'search_files',
    glob: 'search_files',
    list: 'list_files',
    task: 'new_task',
    skill: 'skills',
  },
});

registerEventMap('cline', {
  sessionStart: 'TaskStart',
  sessionEnd: 'SessionShutdown',
  userPromptSubmit: 'UserPromptSubmit',
  preToolUse: 'PreToolUse',
  postToolUse: 'PostToolUse',
  stop: 'TaskComplete',
  preCompact: 'PreCompact',
});

export const clinePlaceholders: PlaceholderCodec = {
  id: 'cline',
  supports: { skills: [], commands: [] },
  toCanonical(text: string): string {
    // Cline documents no workflow/skill/command argument placeholders.
    return text;
  },
  fromCanonical(text: string): { text: string; diagnostics: { code: 'lossy' | 'dropped'; message: string }[] } {
    const diagnostics: { code: 'lossy' | 'dropped'; message: string }[] = [];
    const out = replaceCanonicalPlaceholders(text, (token) => {
      diagnostics.push({
        code: 'lossy',
        message: `Cline documents no argument/placeholder syntax for workflows or skills; ${token.raw} replaced with readable text`,
      });
      return placeholderFallback(token);
    });
    return { text: out, diagnostics };
  },
};
registerPlaceholderCodec('cline', clinePlaceholders);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MCP_SNIPPET_PATH = 'harness-bridge-out/cline/cline_mcp_settings.snippet.json';
const HOOK_EXTENSIONS = new Set(['', '.sh', '.py', '.ts', '.bash']);
const CLINERULES_NON_RULE_DIRS = new Set(['skills', 'workflows', 'hooks', 'plugins', 'agents']);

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

function escapeSingleQuotes(cmd: string): string {
  return cmd.replace(/'/g, "'\\''");
}

function filesMapPut(
  map: Map<string, PlannedFile>,
  diagnostics: Diagnostic[],
  kind: ArtifactKind,
  item: string,
  file: PlannedFile,
): void {
  if (map.has(file.path)) {
    diagnostics.push(diag('warn', 'lossy', kind, `${item} overwrote an already-planned file at ${file.path}`, item));
  }
  map.set(file.path, file);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

async function readInstructions(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const rel = scope === 'user' ? '.agents/AGENTS.md' : 'AGENTS.md';
  const text = await readTextIfExists(path.join(root, ...rel.split('/')));
  if (text === undefined) return;
  const ins: Instruction = {
    name: kebabFromPath(rel, false),
    scope,
    sourcePath: rel,
    dir: '',
    body: text,
  };
  bundle.instructions.push(ins);
}

interface RuleCandidate {
  sourcePath: string;
  rel: string;
  scope: Scope;
}

async function readRules(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const candidates: RuleCandidate[] = [];
  if (scope === 'project') {
    const cwd = path.join(root, '.clinerules');
    for (const rel of await walkFiles(cwd)) {
      if (!rel.toLowerCase().endsWith('.md')) continue;
      const first = rel.split('/')[0] ?? '';
      if (CLINERULES_NON_RULE_DIRS.has(first)) continue;
      candidates.push({ sourcePath: `.clinerules/${rel}`, rel, scope });
    }
    for (const rel of await walkFiles(path.join(root, '.cline', 'rules'))) {
      if (!rel.toLowerCase().endsWith('.md')) continue;
      candidates.push({ sourcePath: `.cline/rules/${rel}`, rel, scope });
    }
    candidates.push({ sourcePath: '.clinerules', rel: '.clinerules', scope });
    candidates.push({ sourcePath: '.cursorrules', rel: '.cursorrules', scope });
    candidates.push({ sourcePath: '.windsurfrules', rel: '.windsurfrules', scope });
  } else {
    for (const rel of await walkFiles(path.join(root, '.cline', 'rules'))) {
      if (!rel.toLowerCase().endsWith('.md')) continue;
      candidates.push({ sourcePath: `.cline/rules/${rel}`, rel, scope });
    }
    for (const base of ['Documents/Cline/Rules', 'Cline/Rules']) {
      for (const rel of await walkFiles(path.join(root, ...base.split('/')))) {
        if (!rel.toLowerCase().endsWith('.md')) continue;
        candidates.push({ sourcePath: `${base}/${rel}`, rel, scope });
      }
    }
  }
  const seen = new Set<string>();
  const rules: Rule[] = [];
  for (const c of candidates) {
    const text = await readTextIfExists(path.join(root, ...c.sourcePath.split('/')));
    if (text === undefined) continue;
    let name = kebabFromPath(c.rel);
    if (seen.has(name)) {
      let unique = `${name}-legacy`;
      let i = 2;
      while (seen.has(unique)) {
        unique = `${name}-legacy-${i}`;
        i += 1;
      }
      bundle.diagnostics.push(
        diag('warn', 'lossy', 'rules', `Rule name '${name}' from ${c.sourcePath} collides with another rule and was renamed to '${unique}'`, name),
      );
      name = unique;
    }
    seen.add(name);
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'rules', `Rule '${name}' has invalid frontmatter (${parsed.error}); fail-open as always-active with raw content`, name),
      );
    }
    const data = parsed.data;
    let activation: Rule['activation'] = 'always';
    let globs: string[] | undefined;
    let emptyPaths = false;
    if (!parsed.error && data.paths !== undefined) {
      if (Array.isArray(data.paths)) {
        const list = asStringList(data.paths) ?? [];
        if (list.length === 0) {
          activation = 'manual';
          emptyPaths = true;
          bundle.diagnostics.push(
            diag('warn', 'lossy', 'rules', `Rule '${name}' has paths: [] (never activates in Cline); mapped to canonical manual activation`, name),
          );
        } else {
          activation = 'glob';
          globs = list;
        }
      } else if (typeof data.paths === 'string') {
        const list = asStringList(data.paths, { split: 'comma' }) ?? [];
        if (list.length > 0) {
          activation = 'glob';
          globs = list;
        } else {
          activation = 'manual';
          emptyPaths = true;
          bundle.diagnostics.push(
            diag('warn', 'lossy', 'rules', `Rule '${name}' has empty paths (never activates in Cline); mapped to canonical manual activation`, name),
          );
        }
      } else {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'rules', `Rule '${name}' has non-array/non-string paths; treated as always-active`, name),
        );
      }
    }
    const rule: Rule = {
      name,
      scope: c.scope,
      sourcePath: c.sourcePath,
      activation,
      body: parsed.error ? trimBody(text) : trimBody(parsed.body),
    };
    if (globs && globs.length > 0) rule.globs = globs;
    const extraFm: Record<string, unknown> = {};
    if (!parsed.error) {
      for (const [k, v] of Object.entries(data)) {
        if (k === 'paths') continue;
        extraFm[k] = v;
      }
    }
    const extraData: Record<string, unknown> = { frontmatter: extraFm };
    if (emptyPaths) extraData.emptyPaths = true;
    setItemExtra(rule, ADAPTER_ID, extraData);
    rules.push(rule);
  }
  bundle.rules.push(...sortByName(rules));
}

async function readSkills(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const sourceDirs =
    scope === 'user'
      ? ['.cline/skills', '.agents/skills']
      : ['.cline/skills', '.clinerules/skills', '.claude/skills', '.agents/skills'];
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
          diag(
            'warn',
            'lossy',
            'skills',
            `Skill name '${fmName}' does not match directory '${folderName}' (Cline requires name == directory name)`,
            name,
          ),
        );
      }
      const description = asString(data.description) ?? '';
      if (description.trim().length === 0) {
        bundle.diagnostics.push(
          diag('warn', 'unverified', 'skills', `Skill '${name}' is missing the required description (Cline requires name + description)`, name),
        );
      }
      const rawBody = trimBody(parsed.body);
      const skill: Skill = {
        name,
        scope,
        sourcePath,
        description,
        body: clinePlaceholders.toCanonical(rawBody),
        files: [],
      };
      const extraFm: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(data)) {
        if (k === 'name' || k === 'description') continue;
        extraFm[k] = v;
      }
      const extraData: Record<string, unknown> = { frontmatter: extraFm };
      if (fmName !== undefined && fmName !== folderName) extraData.frontmatterName = fmName;
      if (name !== folderName) extraData.dirName = folderName;
      setItemExtra(skill, ADAPTER_ID, extraData);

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
      byId.set(name, skill);
    }
  }
  bundle.skills.push(...sortByName([...byId.values()]));
}

async function readCommands(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const dirs =
    scope === 'user'
      ? ['.cline/workflows', 'Documents/Cline/Workflows']
      : ['.cline/workflows', '.clinerules/workflows'];
  const byName = new Map<string, Command>();
  for (const dir of dirs) {
    const absRoot = path.join(root, ...dir.split('/'));
    const files = (await walkFiles(absRoot)).filter((f) => f.toLowerCase().endsWith('.md'));
    for (const rel of files) {
      const name = kebabFromPath(rel);
      if (byName.has(name)) continue;
      const sourcePath = `${dir}/${rel}`;
      const text = (await readTextIfExists(path.join(absRoot, ...rel.split('/')))) ?? '';
      const cmd: Command = {
        name,
        scope,
        sourcePath,
        body: clinePlaceholders.toCanonical(trimBody(text)),
      };
      byName.set(name, cmd);
    }
  }
  bundle.commands.push(...sortByName([...byName.values()]));
}

async function readHooks(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const dirs =
    scope === 'user'
      ? ['.cline/hooks', 'Documents/Cline/Hooks']
      : ['.cline/hooks', '.clinerules/hooks'];
  const seen = new Set<string>();
  const hooks: Hook[] = [];
  for (const dir of dirs) {
    const absRoot = path.join(root, ...dir.split('/'));
    const files = await walkFiles(absRoot);
    for (const rel of files) {
      const base = path.posix.basename(rel);
      const ext = path.posix.extname(base);
      if (!HOOK_EXTENSIONS.has(ext.toLowerCase())) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'hooks', `Hook file '${dir}/${rel}' has unsupported extension '${ext}'; skipped`, rel),
        );
        continue;
      }
      const eventName = ext.length > 0 ? base.slice(0, -ext.length) : base;
      if (eventName.length === 0) continue;
      if (seen.has(eventName)) {
        bundle.diagnostics.push(
          diag('warn', 'lossy', 'hooks', `Duplicate Cline hook for event '${eventName}' at '${dir}/${rel}' ignored (current .cline/hooks entry preferred)`, eventName),
        );
        continue;
      }
      seen.add(eventName);
      const sourcePath = `${dir}/${rel}`;
      const text = (await readTextIfExists(path.join(absRoot, ...rel.split('/')))) ?? '';
      const hook: Hook = {
        event: toCanonicalEvent(ADAPTER_ID, eventName),
        type: 'command',
        command: sourcePath,
        scope,
        sourcePath,
      };
      setItemExtra(hook, ADAPTER_ID, { script: text });
      hooks.push(hook);
    }
  }
  hooks.sort((a, b) => {
    const ka = [a.event, a.command ?? ''].join('\u0000');
    const kb = [b.event, b.command ?? ''].join('\u0000');
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  bundle.hooks.push(...hooks);
}

async function readMcp(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  if (scope !== 'user') return; // Cline documents no project-level MCP config file.
  const rel = '.cline/data/settings/cline_mcp_settings.json';
  const res = await readJsoncIfExists(path.join(root, ...rel.split('/')));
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
    const existing = copyPlainObject(bundle.extra[ADAPTER_ID]);
    bundle.extra[ADAPTER_ID] = { ...existing, mcpExtras: rest };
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
    let mappedKeys: Set<string>;
    if (command !== undefined && url === undefined) {
      if (command.trim().length === 0) {
        bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `MCP server '${name}' in ${rel} has an empty command; skipped`, name));
        continue;
      }
      server = { name, scope, sourcePath: rel, transport: 'stdio', command };
      const args = asStringList(entry.args, { split: 'comma' });
      if (args !== undefined && args.length > 0) server.args = args;
      const env = asStringRecord(entry.env);
      if (env !== undefined && Object.keys(env).length > 0) server.env = env;
      mappedKeys = new Set(['command', 'args', 'env', 'disabled', 'type']);
    } else if (url !== undefined) {
      const typeRaw = asString(entry.type)?.toLowerCase();
      let transport: McpServer['transport'];
      if (typeRaw === undefined) {
        transport = 'sse'; // Cline defaults to legacy SSE when type is omitted.
      } else if (typeRaw === 'streamablehttp' || typeRaw === 'http') {
        transport = 'http';
      } else if (typeRaw === 'sse') {
        transport = 'sse';
      } else {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'mcp', `MCP server '${name}' in ${rel} has unknown type '${typeRaw}'; skipped`, name),
        );
        continue;
      }
      server = { name, scope, sourcePath: rel, transport, url };
      const headers = asStringRecord(entry.headers);
      if (headers !== undefined && Object.keys(headers).length > 0) server.headers = headers;
      mappedKeys = new Set(['type', 'url', 'headers', 'disabled']);
    } else {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'mcp', `MCP server '${name}' in ${rel} has neither command nor url; skipped`, name),
      );
      continue;
    }
    if (typeof entry.disabled === 'boolean') server.enabled = !entry.disabled;
    const extraEntry: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entry)) {
      if (mappedKeys.has(k)) continue;
      extraEntry[k] = v; // preserves autoApprove and unmapped Cline fields
    }
    setItemExtra(server, ADAPTER_ID, extraEntry);
    servers.push(server);
  }
  bundle.mcpServers.push(...sortByName(servers));
}

async function read(root: string, opts: { scope: Scope; kinds: ArtifactKind[] }): Promise<Bundle> {
  const bundle = createBundle(ADAPTER_ID);
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const scope = opts.scope;
  if (wantKind(kinds, 'instructions')) await readInstructions(root, scope, bundle);
  if (wantKind(kinds, 'rules')) await readRules(root, scope, bundle);
  if (wantKind(kinds, 'skills')) await readSkills(root, scope, bundle);
  if (wantKind(kinds, 'commands')) await readCommands(root, scope, bundle);
  if (wantKind(kinds, 'hooks')) await readHooks(root, scope, bundle);
  if (wantKind(kinds, 'mcp')) await readMcp(root, scope, bundle);
  return bundle;
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

function plan(bundle: Bundle, opts: { kinds: ArtifactKind[] }): { files: PlannedFile[]; diagnostics: Diagnostic[] } {
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const files = plannedFileMap();
  const diagnostics: Diagnostic[] = [];
  const cExtra = isPlainObject(bundle.extra?.[ADAPTER_ID])
    ? (bundle.extra[ADAPTER_ID] as Record<string, unknown>)
    : {};

  // ---- instructions -------------------------------------------------------
  if (wantKind(kinds, 'instructions')) {
    const pending = new Map<string, { bodies: string[]; names: string[] }>();
    for (const ins of bundle.instructions) {
      reportForeignExtras(ADAPTER_ID, 'instructions', ins.name, ins.extra, diagnostics, ['file']);
      const rel = ins.scope === 'user' ? '.agents/AGENTS.md' : 'AGENTS.md';
      if (ins.scope === 'project' && ins.dir.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'instructions',
            `Cline AGENTS.md is root-only (recursive discovery is UNVERIFIED/outdated); nested instruction '${ins.name}' (dir '${ins.dir}') merged into root AGENTS.md`,
            ins.name,
          ),
        );
      }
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
            `Multiple instructions (${entry.names.join(', ')}) merged into ${rel}; Cline has one instruction file per scope`,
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
      const emptyPaths = rExtra.emptyPaths === true;
      if (rule.description !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'rules', `Rule description '${rule.description}' is not supported by Cline rules; omitted (rule body written)`, rule.name),
        );
      }
      const fm: Record<string, unknown> = { ...extraFm };
      if (emptyPaths) {
        fm.paths = [];
      } else if (rule.activation === 'glob') {
        if (rule.globs && rule.globs.length > 0) fm.paths = rule.globs;
        else {
          diagnostics.push(
            diag('warn', 'lossy', 'rules', `Rule '${rule.name}' has glob activation without globs; written as always-active`, rule.name),
          );
          delete fm.paths;
        }
      } else if (rule.activation === 'always') {
        delete fm.paths;
      } else {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'rules',
            `Rule activation '${rule.activation}' has no Cline equivalent (Cline supports always-active rules or paths globs); rule '${rule.name}' written as always-active`,
            rule.name,
          ),
        );
        delete fm.paths;
      }
      const safeName = toKebab(rule.name, 'rule');
      if (safeName !== rule.name) {
        diagnostics.push(
          diag('warn', 'lossy', 'rules', `Rule name '${rule.name}' normalized to '${safeName}' for Cline rule path`, rule.name),
        );
      }
      const content = serializeFrontmatter(fm, rule.body.trim());
      filesMapPut(files, diagnostics, 'rules', rule.name, { path: `.cline/rules/${safeName}.md`, content });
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
          diag('warn', 'lossy', 'skills', `Skill name '${skill.name}' normalized to '${folder}' for Cline skill directory`, skill.name),
        );
      }
      if (dirName && !/[\\/\0\u0000-\u001f\u007f]/.test(dirName) && dirName !== '.' && dirName !== '..' && Buffer.byteLength(dirName, 'utf8') <= 200) folder = dirName;
      const fm: Record<string, unknown> = { ...extraFm };
      fm.name = asString(sExtra.frontmatterName) ?? folder;
      let desc = skill.description;
      if (desc.length === 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill '${skill.name}' has no description; Cline requires a non-empty description`, skill.name),
        );
      }
      if (desc.length > 1024) {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Description for '${skill.name}' is ${desc.length} chars; truncated to Cline's 1024-char limit`, skill.name),
        );
        desc = desc.slice(0, 1024);
      }
      fm.description = desc;
      if (skill.allowedTools !== undefined) {
        diagnostics.push(
          diag('warn', 'dropped', 'skills', `Skill allowedTools is not documented for Cline skills; dropped for '${skill.name}'`, skill.name),
        );
      }
      if (skill.disableModelInvocation !== undefined) {
        diagnostics.push(
          diag('warn', 'dropped', 'skills', `disableModelInvocation is not documented for Cline skills; dropped for '${skill.name}'`, skill.name),
        );
      }
      if (skill.license !== undefined) {
        diagnostics.push(
          diag('warn', 'dropped', 'skills', `Skill license '${skill.license}' is not documented for Cline skills; dropped`, skill.name),
        );
      }
      if (skill.compatibility !== undefined) {
        diagnostics.push(
          diag('warn', 'dropped', 'skills', `Skill compatibility '${skill.compatibility}' is not documented for Cline skills; dropped`, skill.name),
        );
      }
      if (skill.metadata !== undefined && Object.keys(skill.metadata).length > 0) {
        diagnostics.push(
          diag('warn', 'dropped', 'skills', `Skill metadata is not documented for Cline skills; dropped for '${skill.name}'`, skill.name),
        );
      }
      const ph = clinePlaceholders.fromCanonical(skill.body);
      for (const d of ph.diagnostics) diagnostics.push(diag('warn', d.code, 'skills', d.message, skill.name));
      const content = serializeFrontmatter(fm, ph.text.trim());
      filesMapPut(files, diagnostics, 'skills', skill.name, { path: `.cline/skills/${folder}/SKILL.md`, content });
      for (const f of skill.files) {
        if (!safeRelFile(f.path)) {
          diagnostics.push(diag('warn', 'dropped', 'skills', `Supporting file '${f.path}' has an unsafe path and was dropped`, skill.name));
          continue;
        }
        filesMapPut(files, diagnostics, 'skills', skill.name, { path: `.cline/skills/${folder}/${f.path}`, content: f.content });
      }
    }
  }

  // ---- commands (workflows) ----------------------------------------------
  if (wantKind(kinds, 'commands')) {
    for (const cmd of bundle.commands) {
      reportForeignExtras(ADAPTER_ID, 'commands', cmd.name, cmd.extra, diagnostics);
      if (cmd.description !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command description '${cmd.description}' is not representable in Cline workflows (no documented frontmatter); dropped`, cmd.name),
        );
      }
      if (cmd.argumentHint !== undefined && cmd.argumentHint.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command argumentHint '${cmd.argumentHint}' is not representable in Cline workflows; dropped`, cmd.name),
        );
      }
      if (cmd.model !== undefined) {
        diagnostics.push(
          diag('warn', 'model', 'commands', `Model '${cmd.model}' for command '${cmd.name}' is not representable in Cline workflows; dropped`, cmd.name),
        );
      }
      if (cmd.agent !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command agent '${cmd.agent}' is not representable in Cline workflows; dropped`, cmd.name),
        );
      }
      if (cmd.allowedTools !== undefined && cmd.allowedTools.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command allowedTools is not representable in Cline workflows; dropped for '${cmd.name}'`, cmd.name),
        );
      }
      const safeName = toKebab(cmd.name, 'command');
      if (safeName !== cmd.name) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command name '${cmd.name}' normalized to '${safeName}' for Cline workflow path`, cmd.name),
        );
      }
      const ph = clinePlaceholders.fromCanonical(cmd.body);
      for (const d of ph.diagnostics) diagnostics.push(diag('warn', d.code, 'commands', d.message, cmd.name));
      const trimmed = ph.text.trim();
      const content = trimmed.length > 0 ? trimmed + '\n' : '';
      filesMapPut(files, diagnostics, 'commands', cmd.name, { path: `.cline/workflows/${safeName}.md`, content });
      if (bundle.source !== ADAPTER_ID) {
        diagnostics.push(
          diag(
            'warn',
            'approximated',
            'commands',
            `Command '${cmd.name}' converted to a Cline workflow at .cline/workflows/${safeName}.md (no documented workflow frontmatter; argument/placeholder substitution unavailable)`,
            cmd.name,
          ),
        );
      }
    }
  }

  // ---- agents: no equivalent (schema UNVERIFIED) -> dropped ---------------
  if (wantKind(kinds, 'agents')) {
    for (const agent of bundle.agents) {
      reportForeignExtras(ADAPTER_ID, 'agents', agent.name, agent.extra, diagnostics);
      diagnostics.push(
        diag(
          'warn',
          'dropped',
          'agents',
          `Agent '${agent.name}' has no equivalent in Cline: file-based agent profiles (.cline/agents/) have an UNVERIFIED/undocumented schema and are not auto-generated; dropped`,
          agent.name,
        ),
      );
    }
  }

  // ---- MCP: global-only -> snippet file + warning -------------------------
  if (wantKind(kinds, 'mcp')) {
    const serversOut: Record<string, unknown> = {};
    let any = false;
    for (const server of bundle.mcpServers) {
      reportForeignExtras(ADAPTER_ID, 'mcp', server.name, server.extra, diagnostics);
      const sExtra = copyPlainObject(server.extra?.[ADAPTER_ID]);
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
        entry.type = server.transport === 'sse' ? 'sse' : 'streamableHttp';
        if (server.headers && Object.keys(server.headers).length > 0) entry.headers = server.headers;
        else delete entry.headers;
        delete entry.command;
        delete entry.args;
        delete entry.env;
      }
      if (server.enabled !== undefined) entry.disabled = !server.enabled;
      if (server.cwd !== undefined) {
        diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has cwd, which Cline MCP settings do not support; dropped`, server.name));
      }
      if (server.timeoutMs !== undefined) {
        diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has timeoutMs, which Cline MCP settings do not support; dropped`, server.name));
      }
      if (server.includeTools && server.includeTools.length > 0) {
        diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' uses includeTools, which Cline does not support; dropped`, server.name));
      }
      if (server.excludeTools && server.excludeTools.length > 0) {
        diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' uses excludeTools, which Cline does not support (autoApprove is not a filter); dropped`, server.name));
      }
      serversOut[server.name] = entry;
      any = true;
      diagnostics.push(
        diag(
          'warn',
          'approximated',
          'mcp',
          `Cline MCP servers are global-only (~/.cline/data/settings/cline_mcp_settings.json); server '${server.name}' written to ${MCP_SNIPPET_PATH} under --out — merge it manually into the global Cline MCP settings file`,
          server.name,
        ),
      );
    }
    if (any) {
      const rootObj: Record<string, unknown> = { ...copyPlainObject(cExtra.mcpExtras), mcpServers: serversOut };
      const content = JSON.stringify(rootObj, null, 2) + '\n';
      filesMapPut(files, diagnostics, 'mcp', 'cline_mcp_settings', { path: MCP_SNIPPET_PATH, content });
    }
  }

  // ---- hooks: executable files named per event ----------------------------
  if (wantKind(kinds, 'hooks')) {
    for (const hook of bundle.hooks) {
      reportForeignExtras(ADAPTER_ID, 'hooks', hookItemName(hook), hook.extra, diagnostics);
      const hExtra = isPlainObject(hook.extra?.[ADAPTER_ID]) ? hook.extra[ADAPTER_ID] : {};
      const eventName = fromCanonicalEvent(ADAPTER_ID, hook.event);
      if (!eventName) {
        diagnostics.push(
          diag('warn', 'dropped', 'hooks', `Hook event '${hook.event}' has no Cline file-hook mapping; dropped`, hookItemName(hook)),
        );
        continue;
      }
      if (hook.type !== 'command') {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'hooks',
            `Hook handler type '${hook.type}' for event '${hook.event}' is not representable as a Cline file hook (executable script only); dropped`,
            hookItemName(hook),
          ),
        );
        continue;
      }
      const targetPath = `.cline/hooks/${eventName}`;
      if (files.has(targetPath)) {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'hooks',
            `Another hook already maps to Cline file hook ${targetPath}; hook for event '${hook.event}' dropped (Cline supports one executable per event name)`,
            hookItemName(hook),
          ),
        );
        continue;
      }
      const ownScript = asString(hExtra.script);
      let script: string;
      if (ownScript !== undefined) {
        script = ownScript;
      } else {
        if (!hook.command) {
          diagnostics.push(
            diag('warn', 'dropped', 'hooks', `Command hook for event '${hook.event}' has no command; dropped`, hookItemName(hook)),
          );
          continue;
        }
        script =
          '#!/usr/bin/env bash\n' +
          `# Generated by harness-bridge from a ${bundle.source} hook (event: ${hook.event}).\n` +
          '# Cline file hooks receive event JSON on stdin and must print JSON on stdout.\n' +
          `exec /bin/sh -c '${escapeSingleQuotes(hook.command)}'\n`;
        diagnostics.push(
          diag(
            'warn',
            'approximated',
            'hooks',
            `Hook for event '${hook.event}' converted to a Cline file hook at ${targetPath}; Cline's JSON stdin/stdout contract differs from ${bundle.source} — verify the wrapper script`,
            hookItemName(hook),
          ),
        );
      }
      if (hook.matcher !== undefined && hook.matcher.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'hooks',
            `Hook matcher '${hook.matcher}' for event '${hook.event}' is not representable in a Cline file hook (no matcher field); the script must inspect the event JSON itself`,
            hookItemName(hook),
          ),
        );
      }
      if (hook.timeoutMs !== undefined) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'hooks',
            `Hook timeout ${hook.timeoutMs}ms for event '${hook.event}' cannot be configured in Cline file hooks (host timeout applies); dropped`,
            hookItemName(hook),
          ),
        );
      }
      if (hook.event === 'preCompact') {
        diagnostics.push(
          diag(
            'warn',
            'unverified',
            'hooks',
            'Cline file-hook event PreCompact is marked "coming soon" / not wired for file hooks in newer SDK runners; verify it fires',
            hookItemName(hook),
          ),
        );
      }
      filesMapPut(files, diagnostics, 'hooks', hook.event, {
        path: targetPath,
        content: script,
        mode: 0o755,
      });
    }
  }

  // ---- permissions: none file-based -> dropped ----------------------------
  if (wantKind(kinds, 'permissions')) {
    reportForeignBundleExtras(ADAPTER_ID, bundle, diagnostics);
    if (bundle.permissions !== undefined) {
      for (const effect of ['allow', 'ask', 'deny'] as const) {
        for (const rule of bundle.permissions[effect]) {
          diagnostics.push(
            diag(
              'warn',
              'dropped',
              'permissions',
              `Permission rule '${rule}' (${effect}) has no Cline equivalent (Cline permissions are settings/tool-policy level, not file-based); dropped`,
              rule,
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

export const clineAdapter: Adapter = {
  id: ADAPTER_ID,
  displayName: 'Cline',
  status: 'active',
  supports: {
    instructions: 'full',
    rules: 'full',
    skills: 'partial',
    commands: 'partial',
    agents: 'none',
    mcp: 'partial',
    hooks: 'partial',
    permissions: 'none',
  },
  async detect(root: string): Promise<boolean> {
    return (await pathExists(path.join(root, '.clinerules'))) || (await pathExists(path.join(root, '.cline')));
  },
  read,
  plan,
};

export default clineAdapter;
