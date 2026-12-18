/**
 * GitHub Copilot adapter (authoritative reference:
 * docs/research-final/github-copilot.md).
 *
 * Copilot harness (shared by VS Code Copilot, Copilot CLI, Copilot app):
 *  - instructions: .github/copilot-instructions.md, AGENTS.md (root + nested),
 *    root CLAUDE.md / GEMINI.md / .claude/CLAUDE.md; user
 *    ~/.copilot/copilot-instructions.md
 *  - rules: .github/instructions/**\/*.instructions.md (applyTo, description,
 *    excludeAgent, name); user ~/.copilot/instructions/**\/*.instructions.md
 *  - skills: .github/skills/<name>/SKILL.md (+ compatible .agents/skills,
 *    .claude/skills reads); user ~/.copilot/skills
 *  - commands: .github/prompts/*.prompt.md (legacy VS Code Local harness,
 *    deprecated and removed by Feb 2027).  Read + written with a warning
 *    diagnostic because the alternative (silently converting commands to
 *    skills) would drop description/model/agent/tools and break round-trips.
 *  - agents: .github/agents/*.agent.md (description required), legacy
 *    *.chatmode.md read as input; user ~/.copilot/agents
 *  - mcp: portable .mcp.json (`mcpServers`; .github/mcp.json and
 *    .vscode/mcp.json `servers` are read as input); user
 *    ~/.copilot/mcp-config.json
 *  - hooks: .github/hooks/*.json (`version: 1`, command/http/prompt handlers,
 *    camelCase events); user ~/.copilot/hooks/*.json
 *  - permissions: no portable file-based permission artifact -> dropped with
 *    diagnostics.
 */

import * as path from 'node:path';
import {
  ALL_KINDS,
  canonicalToolList,
  createBundle,
  diag,
  harnessToolList,
  hookItemName,
  isPlainObject,
  joinPath,
  kebabFromPath,
  plannedFileMap,
  reportForeignBundleExtras,
  reportSkillPathsDropped,
  reportForeignExtras,
  ruleSectionText,
  setItemExtra,
  sortByName,
  stripUndefinedDeep,
  toKebab,
  trimBody,
  wantKind,
} from './common.js';
import {
  mapOutsideFences,
  placeholderFallback,
  registerPlaceholderCodec,
  replaceCanonicalPlaceholders,
  type PlaceholderCodec,
} from '../ir/placeholders.js';
import {
  fromCanonicalMatcher,
  parseRuleString,
  registerMatcherMap,
  registerToolMap,
  toCanonicalMatcher,
  type ToolContext,
} from '../ir/tools.js';
import { fromCanonicalEvent, registerEventMap, toCanonicalEvent } from '../ir/events.js';
import {
  asBoolean,
  asString,
  asStringList,
  asStringRecord,
  parseFrontmatter,
  serializeFrontmatter,
} from '../util/frontmatter.js';
import {
  pathExists,
  readBytesIfExists,
  readJsonStrictIfExists,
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

// ---------------------------------------------------------------------------
// Tool, event and placeholder registration
// ---------------------------------------------------------------------------

registerToolMap('copilot', {
  toCanonical: {
    Read: 'read',
    read: 'read',
    NotebookRead: 'read',
    view: 'read',
    Write: 'write',
    write: 'write',
    create: 'write',
    Edit: 'edit',
    edit: 'edit',
    MultiEdit: 'edit',
    NotebookEdit: 'edit',
    apply_patch: 'edit',
    str_replace_editor: 'edit',
    Bash: 'bash',
    bash: 'bash',
    shell: 'bash',
    execute: 'bash',
    powershell: 'bash',
    PowerShell: 'bash',
    Grep: 'grep',
    grep: 'grep',
    rg: 'grep',
    search: 'grep',
    Glob: 'glob',
    glob: 'glob',
    WebFetch: 'webfetch',
    web_fetch: 'webfetch',
    web: 'webfetch',
    WebSearch: 'websearch',
    web_search: 'websearch',
    Agent: 'task',
    agent: 'task',
    Task: 'task',
    task: 'task',
    'custom-agent': 'task',
    TodoWrite: 'todo',
    todo: 'todo',
    update_todo: 'todo',
  },
  fromCanonical: {
    read: 'read',
    write: 'Write',
    edit: 'edit',
    bash: 'execute',
    grep: 'grep',
    glob: 'glob',
    webfetch: 'web',
    websearch: 'WebSearch',
    task: 'agent',
    todo: 'todo',
  },
  mcp: {
    toCanonical(raw: string): string | undefined {
      const m = /^([^/\s]+)\/(.+)$/.exec(raw);
      if (!m) return undefined;
      return `mcp:${m[1]}:${m[2]}`;
    },
    fromCanonical(server: string, tool: string): string {
      return `${server}/${tool}`;
    },
  },
});

// Hook matchers in Copilot are regexes tested against the runtime tool name
// reported by the hook payload (`bash`, `powershell`, `view`, `create`, `edit`,
// `apply_patch`, `grep`, `rg`, `glob`, ...), not the custom-agent tool aliases
// (`execute`, `read`, ...).  See docs/research-final/github-copilot.md
// ("Hooks" section) and the live hooks reference.
registerMatcherMap('copilot', {
  toCanonical: {
    bash: 'bash',
    powershell: 'bash',
    execute: 'bash',
    shell: 'bash',
    view: 'read',
    create: 'write',
    edit: 'edit',
    str_replace_editor: 'edit',
    apply_patch: 'edit',
    grep: 'grep',
    rg: 'grep',
    glob: 'glob',
    web_fetch: 'webfetch',
    web_search: 'websearch',
    task: 'task',
    update_todo: 'todo',
  },
  fromCanonical: {
    read: 'view',
    write: 'create',
    edit: 'edit|apply_patch',
    bash: 'bash|powershell',
    grep: 'grep|rg',
    glob: 'glob',
    webfetch: 'web_fetch',
    websearch: 'web_search',
    task: 'task',
    todo: 'update_todo',
  },
});

registerEventMap('copilot', {
  sessionStart: 'sessionStart',
  sessionEnd: 'sessionEnd',
  userPromptSubmit: 'userPromptSubmitted',
  preToolUse: 'preToolUse',
  postToolUse: 'postToolUse',
  stop: 'agentStop',
  subagentStart: 'subagentStart',
  subagentStop: 'subagentStop',
  preCompact: 'preCompact',
  notification: 'notification',
});

export const copilotPromptPlaceholders: PlaceholderCodec = {
  id: 'copilot',
  supports: { skills: [], commands: ['input'] },
  toCanonical(text: string): string {
    return mapOutsideFences(text, (chunk) =>
      chunk.replace(
        /(?<!\\)\$\{input:([^:}]+)(?::[^}]*)?\}/g,
        (_m, name: string) => `{{INPUT:${name.trim()}}}`,
      ),
    );
  },
  fromCanonical(text: string): { text: string; diagnostics: { code: 'lossy' | 'dropped'; message: string }[] } {
    const diagnostics: { code: 'lossy' | 'dropped'; message: string }[] = [];
    const out = replaceCanonicalPlaceholders(text, (token) => {
      if (token.type === 'input') return `\${input:${token.name}}`;
      diagnostics.push({
        code: 'lossy',
        message: `Copilot prompt files have no placeholder syntax for ${token.raw}; replaced with readable text`,
      });
      return placeholderFallback(token);
    });
    return { text: out, diagnostics };
  },
};

registerPlaceholderCodec('copilot', copilotPromptPlaceholders);

/** Copilot agent skills document no placeholder substitution syntax. */
const copilotSkillPlaceholders: PlaceholderCodec = {
  id: 'copilot-skill',
  supports: { skills: [], commands: [] },
  toCanonical(text: string): string {
    return text;
  },
  fromCanonical(text: string): { text: string; diagnostics: { code: 'lossy' | 'dropped'; message: string }[] } {
    const diagnostics: { code: 'lossy' | 'dropped'; message: string }[] = [];
    const out = replaceCanonicalPlaceholders(text, (token) => {
      diagnostics.push({
        code: 'lossy',
        message: `Copilot agent skills have no placeholder substitution syntax; ${token.raw} replaced with readable text`,
      });
      return placeholderFallback(token);
    });
    return { text: out, diagnostics };
  },
};

// ---------------------------------------------------------------------------
// Constants & helpers
// ---------------------------------------------------------------------------

const ADAPTER_ID = 'copilot' as const;
const CTX_EMPTY: ToolContext = {};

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

function firstNonEmptyLine(body: string): string {
  for (const line of body.split(/\r?\n/)) {
    const t = line.trim();
    if (t.length > 0) return t;
  }
  return '';
}

function mergeBundleExtra(bundle: Bundle, patch: Record<string, unknown>): void {
  bundle.extra ??= {};
  const existing = isPlainObject(bundle.extra[ADAPTER_ID]) ? copyPlainObject(bundle.extra[ADAPTER_ID]) : {};
  bundle.extra[ADAPTER_ID] = { ...existing, ...patch };
}

function filesMapPut(map: Map<string, PlannedFile>, file: PlannedFile): void {
  map.set(file.path, file);
}

function defaultInstructionPath(scope: Scope, dir: string): string {
  if (scope === 'user') return '.copilot/copilot-instructions.md';
  if (dir.length > 0) return joinPath(dir, 'AGENTS.md');
  return '.github/copilot-instructions.md';
}

function stripAgentExt(rel: string): { base: string; chatmode: boolean } {
  const lower = rel.toLowerCase();
  if (lower.endsWith('.agent.md')) return { base: rel.slice(0, -'.agent.md'.length), chatmode: false };
  if (lower.endsWith('.chatmode.md')) return { base: rel.slice(0, -'.chatmode.md'.length), chatmode: true };
  if (lower.endsWith('.md')) return { base: rel.slice(0, -'.md'.length), chatmode: false };
  return { base: rel, chatmode: false };
}

function normalizeCopilotEvent(raw: string): string {
  const pascal: Record<string, string> = {
    SessionStart: 'sessionStart',
    SessionEnd: 'sessionEnd',
    UserPromptSubmit: 'userPromptSubmitted',
    UserPromptSubmitted: 'userPromptSubmitted',
    PreToolUse: 'preToolUse',
    PostToolUse: 'postToolUse',
    AgentStop: 'agentStop',
    Stop: 'agentStop',
    SubagentStart: 'subagentStart',
    SubagentStop: 'subagentStop',
    PreCompact: 'preCompact',
    Notification: 'notification',
  };
  return pascal[raw] ?? raw;
}

function hookSortKey(h: Hook): string {
  return [
    h.sourcePath ?? '',
    h.event,
    h.matcher ?? '',
    h.type,
    h.command ?? '',
    h.url ?? '',
    h.prompt ?? '',
    String(h.timeoutMs ?? ''),
  ].join('\u0000');
}

function sortHooks(hooks: Hook[]): Hook[] {
  return [...hooks].sort((a, b) => (hookSortKey(a) < hookSortKey(b) ? -1 : hookSortKey(a) > hookSortKey(b) ? 1 : 0));
}

function cursorEnvToCopilot(value: string): string {
  return value.replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, name: string) => `\${${name}}`);
}

const UNSUPPORTED_COPILOT_VAR_RE = /\$\{(workspaceFolder|workspaceFolderBasename|userHome|pathSeparator)\}/;

function transformCopilotValue(
  value: string,
  serverName: string,
  diagnostics: Diagnostic[],
  warned: Set<string>,
): string {
  const mapped = cursorEnvToCopilot(value);
  const m = UNSUPPORTED_COPILOT_VAR_RE.exec(value);
  if (m && !warned.has(m[1]!)) {
    warned.add(m[1]!);
    diagnostics.push(
      diag(
        'warn',
        'lossy',
        'mcp',
        `MCP server '${serverName}' uses variable \${${m[1]}} which the Copilot portable MCP schema does not support; left as literal text`,
        serverName,
      ),
    );
  }
  return mapped;
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

async function readInstructions(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const candidates: { dir: string; rel: string }[] = [];
  if (scope === 'project') {
    candidates.push({ dir: '', rel: '.github/copilot-instructions.md' });
    candidates.push({ dir: '', rel: 'AGENTS.md' });
    const dirs = await walkDirs(root, {
      skipDirs: ['.github', '.vscode', '.claude', '.agents', '.cursor', '.grok', 'dist', 'build', 'out', 'vendor', '.next'],
    });
    for (const dir of dirs) candidates.push({ dir, rel: joinPath(dir, 'AGENTS.md') });
    candidates.push({ dir: '', rel: 'CLAUDE.md' });
    candidates.push({ dir: '', rel: 'GEMINI.md' });
    candidates.push({ dir: '', rel: '.claude/CLAUDE.md' });
  } else {
    candidates.push({ dir: '', rel: '.copilot/copilot-instructions.md' });
  }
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
    if (c.rel !== defaultInstructionPath(scope, c.dir)) {
      setItemExtra(ins, ADAPTER_ID, { file: c.rel });
    }
    bundle.instructions.push(ins);
  }
}

async function readRules(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const rulesRootRel = scope === 'user' ? '.copilot/instructions' : '.github/instructions';
  const rulesRoot = path.join(root, ...rulesRootRel.split('/'));
  const files = (await walkFiles(rulesRoot)).filter((f) => f.toLowerCase().endsWith('.instructions.md'));
  const rules: Rule[] = [];
  for (const rel of files) {
    const sourcePath = `${rulesRootRel}/${rel}`;
    const stripped = rel.slice(0, -'.instructions.md'.length);
    const name = toKebab(stripped, 'rule');
    const text = (await readTextIfExists(path.join(rulesRoot, ...rel.split('/')))) ?? '';
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'rules', `Rule '${name}' has invalid frontmatter (${parsed.error}); treated as unscoped`, name),
      );
    }
    const data = parsed.data;
    const globsRaw = data.applyTo !== undefined ? asStringList(data.applyTo, { split: 'comma' }) : undefined;
    const globs = globsRaw && globsRaw.length > 0 ? globsRaw : undefined;
    const rawDesc = asString(data.description);
    const description = rawDesc !== undefined && rawDesc.trim().length > 0 ? rawDesc : undefined;
    let activation: Rule['activation'];
    if (globs) activation = 'glob';
    else if (description) activation = 'model';
    else activation = 'manual';
    const rule: Rule = {
      name,
      scope,
      sourcePath,
      activation,
      body: trimBody(parsed.body),
    };
    if (description !== undefined) rule.description = description;
    if (globs) rule.globs = globs;
    const extraFm: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (k === 'applyTo' || k === 'description') continue;
      extraFm[k] = v;
    }
    setItemExtra(rule, ADAPTER_ID, { frontmatter: extraFm });
    rules.push(rule);
  }
  bundle.rules.push(...sortByName(rules));
}

async function readSkills(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const sourceDirs =
    scope === 'user'
      ? [
          { abs: path.join(root, '.copilot', 'skills'), label: '.copilot/skills' },
          { abs: path.join(root, '.agents', 'skills'), label: '.agents/skills' },
        ]
      : [
          { abs: path.join(root, '.github', 'skills'), label: '.github/skills' },
          { abs: path.join(root, '.agents', 'skills'), label: '.agents/skills' },
          { abs: path.join(root, '.claude', 'skills'), label: '.claude/skills' },
        ];
  const seenFolders = new Set<string>();
  const skills: Skill[] = [];
  for (const source of sourceDirs) {
    const files = await walkFiles(source.abs);
    const skillMdFiles = files.filter((f) => path.posix.basename(f) === 'SKILL.md');
    for (const rel of skillMdFiles) {
      const skillDirRel = path.posix.dirname(rel);
      const folderName = skillDirRel === '.' ? '' : path.posix.basename(skillDirRel);
      if (!folderName || seenFolders.has(folderName)) continue;
      seenFolders.add(folderName);
      const name = toKebab(folderName, 'skill');
      const sourcePath = `${source.label}/${rel}`;
      const text = (await readTextIfExists(path.join(source.abs, ...rel.split('/')))) ?? '';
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
            `Skill name '${fmName}' does not match directory '${folderName}' (Copilot requires name == parent folder)`,
            name,
          ),
        );
      }
      const description = asString(data.description) ?? '';
      if (description.trim().length === 0) {
        bundle.diagnostics.push(
          diag('warn', 'unverified', 'skills', `Skill '${name}' is missing the required description`, name),
        );
      }
      const skill: Skill = {
        name,
        scope,
        sourcePath,
        description,
        body: copilotSkillPlaceholders.toCanonical(trimBody(parsed.body)),
        files: [],
      };
      const disable = asBoolean(data['disable-model-invocation']);
      if (disable !== undefined) skill.disableModelInvocation = disable;
      const license = asString(data.license);
      if (license !== undefined) skill.license = license;
      if (data['allowed-tools'] !== undefined) {
        const tools = canonicalToolList(ADAPTER_ID, data['allowed-tools'], 'skills', name, bundle.diagnostics, CTX_EMPTY);
        if (tools !== undefined) skill.allowedTools = tools;
      }
      const mappedKeys = new Set(['name', 'description', 'disable-model-invocation', 'license', 'allowed-tools']);
      const extraFm: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(data)) {
        if (!mappedKeys.has(k)) extraFm[k] = v;
      }
      const extra: Record<string, unknown> = { frontmatter: extraFm };
      if (name !== folderName) extra.dirName = folderName;
      setItemExtra(skill, ADAPTER_ID, extra);

      const dirRel = skillDirRel === '.' ? '' : skillDirRel;
      const prefix = dirRel ? `${dirRel}/` : '';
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
      skills.push(skill);
    }
  }
  bundle.skills.push(...sortByName(skills));
}

async function readCommands(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const baseRel = scope === 'user' ? '.copilot/prompts' : '.github/prompts';
  const baseAbs = path.join(root, ...baseRel.split('/'));
  const files = (await walkFiles(baseAbs)).filter((f) => f.toLowerCase().endsWith('.prompt.md'));
  const commands: Command[] = [];
  for (const rel of files) {
    const stripped = rel.slice(0, -'.prompt.md'.length);
    const text = (await readTextIfExists(path.join(baseAbs, ...rel.split('/')))) ?? '';
    const parsed = parseFrontmatter(text);
    const data = parsed.data;
    const fmName = asString(data.name);
    const name = toKebab(fmName ?? stripped, 'command');
    if (parsed.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'commands', `Prompt '${name}' has invalid frontmatter: ${parsed.error}`, name),
      );
    }
    if (/\$\{input:[^:}]+\s*:[^}]*\}/.test(parsed.body)) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'lossy',
          'commands',
          `Prompt '${name}' uses \${input:name:placeholder} fallback text, which has no canonical IR field; placeholder text dropped`,
          name,
        ),
      );
    }
    const cmd: Command = {
      name,
      scope,
      sourcePath: `${baseRel}/${rel}`,
      body: copilotPromptPlaceholders.toCanonical(trimBody(parsed.body)),
    };
    const description = asString(data.description);
    if (description !== undefined) cmd.description = description;
    const argumentHint = asString(data['argument-hint']);
    if (argumentHint !== undefined) cmd.argumentHint = argumentHint;
    const agent = asString(data.agent);
    if (agent !== undefined) cmd.agent = agent;
    const model = asString(data.model);
    if (model !== undefined) cmd.model = model;
    if (data.tools !== undefined) {
      const tools = canonicalToolList(ADAPTER_ID, data.tools, 'commands', name, bundle.diagnostics, CTX_EMPTY);
      if (tools !== undefined) cmd.allowedTools = tools;
    }
    const mappedKeys = new Set(['name', 'description', 'argument-hint', 'agent', 'model', 'tools']);
    const extraFm: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (!mappedKeys.has(k)) extraFm[k] = v;
    }
    setItemExtra(cmd, ADAPTER_ID, { frontmatter: extraFm });
    commands.push(cmd);
  }
  bundle.commands.push(...sortByName(commands));
}

async function readAgents(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const agentsRel = scope === 'user' ? '.copilot/agents' : '.github/agents';
  const agentsRoot = path.join(root, ...agentsRel.split('/'));
  const files = (await walkFiles(agentsRoot)).filter((f) => f.toLowerCase().endsWith('.md'));
  const agents: Agent[] = [];
  for (const rel of files) {
    const { base, chatmode } = stripAgentExt(rel);
    const name = toKebab(base, 'agent');
    const sourcePath = `${agentsRel}/${rel}`;
    const text = (await readTextIfExists(path.join(agentsRoot, ...rel.split('/')))) ?? '';
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', `Agent file '${rel}' has invalid frontmatter and was skipped: ${parsed.error}`, name),
      );
      continue;
    }
    const data = parsed.data;
    const rawDescription = asString(data.description);
    if (rawDescription === undefined || rawDescription.trim().length === 0) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', `Agent '${name}' is missing required description and was skipped`, name),
      );
      continue;
    }
    if (chatmode) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'lossy',
          'agents',
          `Agent '${name}' uses legacy .chatmode.md custom chat mode format; read as a custom agent (rename to .agent.md)`,
          name,
        ),
      );
    }
    const agent: Agent = {
      name,
      scope,
      sourcePath,
      description: rawDescription,
      body: trimBody(parsed.body),
    };
    if (data.tools !== undefined) {
      const tools = canonicalToolList(ADAPTER_ID, data.tools, 'agents', name, bundle.diagnostics, CTX_EMPTY);
      if (tools !== undefined) agent.tools = tools;
    }
    const model = asString(data.model);
    if (model !== undefined) agent.model = model;
    const mappedKeys = new Set(['description', 'tools', 'model']);
    const extraFm: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (!mappedKeys.has(k)) extraFm[k] = v;
    }
    setItemExtra(agent, ADAPTER_ID, { frontmatter: extraFm });
    agents.push(agent);
  }
  bundle.agents.push(...sortByName(agents));
}

interface McpFileOptions {
  variant: 'portable' | 'vscode';
  scope: Scope;
  rel: string;
  servers: Map<string, McpServer>;
}

function vscodeInputToEnv(value: string): { text: string; changed: boolean } {
  let changed = false;
  const text = value.replace(/\$\{input:([^}:]+)\}/g, (_m, name: string) => {
    changed = true;
    return `\${${name.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_')}}`;
  });
  return { text, changed };
}

async function readMcpFile(root: string, bundle: Bundle, opts: McpFileOptions): Promise<void> {
  const abs = path.join(root, ...opts.rel.split('/'));
  const res = await readJsoncIfExists(abs);
  if (!res.exists) return;
  if (res.errors.length > 0) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'mcp', `${opts.rel} has JSON syntax errors (${res.errors.join('; ')}); parsed best-effort`, opts.rel),
    );
  }
  const value = res.value;
  if (!isPlainObject(value)) {
    if (res.value !== undefined) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `${opts.rel} top-level value is not an object; skipped`, opts.rel));
    }
    return;
  }
  let serversRaw: unknown;
  if (opts.variant === 'vscode') {
    serversRaw = value.servers;
    if (value.inputs !== undefined) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'dropped',
          'mcp',
          `VS Code MCP 'inputs' definitions in ${opts.rel} cannot be represented in the Copilot portable MCP format; dropped`,
          opts.rel,
        ),
      );
    }
    if (serversRaw === undefined) return;
    if (!isPlainObject(serversRaw)) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `${opts.rel} "servers" is not an object; skipped`, opts.rel));
      return;
    }
  } else if (value.mcpServers !== undefined) {
    serversRaw = value.mcpServers;
    if (!isPlainObject(serversRaw)) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `${opts.rel} "mcpServers" is not an object; skipped`, opts.rel));
      return;
    }
  } else {
    // Project-level `.mcp.json` also accepts a bare top-level server map.
    const bare: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k.startsWith('$')) continue;
      if (isPlainObject(v)) bare[k] = v;
    }
    serversRaw = bare;
  }
  const serversObj = serversRaw as Record<string, unknown>;
  for (const [name, entryRaw] of Object.entries(serversObj)) {
    if (!isPlainObject(entryRaw)) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `MCP server '${name}' is not an object; skipped`, name));
      continue;
    }
    const entry = entryRaw;
    const typeRaw = asString(entry.type)?.toLowerCase();
    const command = asString(entry.command);
    const url = asString(entry.url);
    let transport: McpServer['transport'];
    if (typeRaw === 'stdio' || typeRaw === 'local' || (typeRaw === undefined && command !== undefined)) transport = 'stdio';
    else if (typeRaw === 'http' || typeRaw === 'streamable-http') transport = 'http';
    else if (typeRaw === 'sse') transport = 'sse';
    else if (typeRaw === undefined && url !== undefined) transport = 'http';
    else {
      bundle.diagnostics.push(
        diag('warn', 'dropped', 'mcp', `MCP server '${name}' has unsupported or missing type '${typeRaw ?? ''}'; skipped`, name),
      );
      continue;
    }
    if (transport === 'stdio' && !command) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `MCP server '${name}' has no command for stdio transport; skipped`, name));
      continue;
    }
    if (transport !== 'stdio' && !url) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `MCP server '${name}' has no url for ${transport} transport; skipped`, name));
      continue;
    }

    let inputPromptMapped = false;
    const maybeTransform = (v: string): string => {
      if (opts.variant !== 'vscode') return v;
      const { text, changed } = vscodeInputToEnv(v);
      if (changed) inputPromptMapped = true;
      return cursorEnvToCopilot(text);
    };

    const server: McpServer = { name, scope: opts.scope, sourcePath: opts.rel, transport };
    if (transport === 'stdio') {
      server.command = maybeTransform(command!);
      const args = asStringList(entry.args, { split: 'comma' });
      if (args !== undefined && args.length > 0) server.args = args.map(maybeTransform);
      const env = asStringRecord(entry.env);
      if (env !== undefined && Object.keys(env).length > 0) {
        const mapped: Record<string, string> = {};
        for (const [k, v] of Object.entries(env)) mapped[k] = maybeTransform(v);
        server.env = mapped;
      }
      const cwd = asString(entry.cwd);
      if (cwd !== undefined) server.cwd = maybeTransform(cwd);
    } else {
      server.url = maybeTransform(url!);
      const headers = asStringRecord(entry.headers);
      if (headers !== undefined && Object.keys(headers).length > 0) {
        const mapped: Record<string, string> = {};
        for (const [k, v] of Object.entries(headers)) mapped[k] = maybeTransform(v);
        server.headers = mapped;
      }
    }
    if (entry.tools !== undefined) {
      const tools = asStringList(entry.tools);
      if (tools !== undefined) {
        if (!(tools.length === 1 && tools[0] === '*')) server.includeTools = tools;
      }
    }
    if (inputPromptMapped) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'lossy',
          'mcp',
          `MCP server '${name}' references \${input:...} prompt inputs in ${opts.rel}; prompt inputs do not migrate to the portable Copilot format (rewritten as \${ENV} references)`,
          name,
        ),
      );
    }

    const mappedKeys = new Set(['type', 'command', 'args', 'env', 'url', 'headers', 'cwd', 'tools']);
    if (opts.variant === 'portable') {
      const extraEntry: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(entry)) {
        if (!mappedKeys.has(k)) extraEntry[k] = v;
      }
      setItemExtra(server, ADAPTER_ID, extraEntry);
    } else {
      // .vscode/mcp.json fields not supported by the portable schema are
      // reported (never copied into the portable .mcp.json output).
      for (const k of Object.keys(entry)) {
        if (mappedKeys.has(k)) continue;
        bundle.diagnostics.push(
          diag(
            'warn',
            'dropped',
            'mcp',
            `MCP server '${name}' uses VS Code-only field '${k}' in ${opts.rel}; not migrated to the portable Copilot format`,
            name,
          ),
        );
      }
    }
    opts.servers.set(name, server);
  }
}

async function readMcp(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const servers = new Map<string, McpServer>();
  if (scope === 'user') {
    await readMcpFile(root, bundle, { variant: 'portable', scope, rel: '.copilot/mcp-config.json', servers });
  } else {
    await readMcpFile(root, bundle, { variant: 'vscode', scope, rel: '.vscode/mcp.json', servers });
    await readMcpFile(root, bundle, { variant: 'portable', scope, rel: '.github/mcp.json', servers });
    await readMcpFile(root, bundle, { variant: 'portable', scope, rel: '.mcp.json', servers });
  }
  bundle.mcpServers.push(...sortByName([...servers.values()]));
}

async function readHooks(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const hooksRel = scope === 'user' ? '.copilot/hooks' : '.github/hooks';
  const hooksAbs = path.join(root, ...hooksRel.split('/'));
  const files = (await walkFiles(hooksAbs)).filter((f) => f.toLowerCase().endsWith('.json'));
  const hooks: Hook[] = [];
  const hooksFilesMeta: Record<string, unknown> = {};
  for (const rel of files) {
    const sourcePath = `${hooksRel}/${rel}`;
    const abs = path.join(hooksAbs, ...rel.split('/'));
    const res = await readJsonStrictIfExists(abs);
    if (!res.exists) continue;
    if (res.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'hooks', `${sourcePath} is not valid JSON (${res.error}); hooks skipped`, sourcePath),
      );
      continue;
    }
    if (!isPlainObject(res.value)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'hooks', `${sourcePath} top-level value is not an object; skipped`, sourcePath),
      );
      continue;
    }
    const fileObj = res.value;
    if (fileObj.version !== 1) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'parse-error',
          'hooks',
          `${sourcePath} has unsupported or missing hooks schema version '${String(fileObj.version ?? '')}' (expected 1); skipped`,
          sourcePath,
        ),
      );
      continue;
    }
    if (fileObj.disableAllHooks !== undefined) {
      if (typeof fileObj.disableAllHooks === 'boolean') {
        hooksFilesMeta[sourcePath] = { disableAllHooks: fileObj.disableAllHooks };
      } else {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'hooks', `${sourcePath} "disableAllHooks" is not a boolean; ignored`, sourcePath),
        );
      }
    }
    const hooksRaw = fileObj.hooks;
    if (hooksRaw === undefined) continue;
    if (!isPlainObject(hooksRaw)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'hooks', `${sourcePath} "hooks" is not an object; skipped`, sourcePath),
      );
      continue;
    }
    for (const [eventRaw, entriesRaw] of Object.entries(hooksRaw)) {
      if (!Array.isArray(entriesRaw)) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'hooks', `Hooks for event '${eventRaw}' in ${sourcePath} are not an array; skipped`, eventRaw),
        );
        continue;
      }
      const canonicalEvent = toCanonicalEvent(ADAPTER_ID, normalizeCopilotEvent(eventRaw));
      for (const entryRaw of entriesRaw) {
        if (!isPlainObject(entryRaw)) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'hooks', `Hook entry for event '${eventRaw}' in ${sourcePath} is not an object; skipped`, eventRaw),
          );
          continue;
        }
        const typeRaw = asString(entryRaw.type) ?? 'command';
        if (typeRaw !== 'command' && typeRaw !== 'http' && typeRaw !== 'prompt') {
          bundle.diagnostics.push(
            diag(
              'warn',
              'dropped',
              'hooks',
              `Hook handler type '${typeRaw}' for event '${eventRaw}' in ${sourcePath} is not representable in the canonical IR; dropped`,
              eventRaw,
            ),
          );
          continue;
        }
        const hook: Hook = {
          event: canonicalEvent,
          type: typeRaw,
          scope,
          sourcePath,
        };
        const matcher = asString(entryRaw.matcher);
        if (matcher !== undefined && matcher.length > 0) {
          hook.matcher = toCanonicalMatcher(ADAPTER_ID, matcher, CTX_EMPTY);
        }
        const timeoutSec =
          typeof entryRaw.timeoutSec === 'number' && Number.isFinite(entryRaw.timeoutSec)
            ? entryRaw.timeoutSec
            : typeof entryRaw.timeout === 'number' && Number.isFinite(entryRaw.timeout)
              ? entryRaw.timeout
              : undefined;
        if (timeoutSec !== undefined) hook.timeoutMs = Math.round(timeoutSec * 1000);
        if (typeRaw === 'command') {
          const cmd =
            asString(entryRaw.command) ?? asString(entryRaw.bash) ?? asString(entryRaw.powershell) ?? asString(entryRaw.exec);
          if (cmd === undefined) {
            bundle.diagnostics.push(
              diag('warn', 'parse-error', 'hooks', `Command hook for event '${eventRaw}' in ${sourcePath} has no command; skipped`, eventRaw),
            );
            continue;
          }
          hook.command = cmd;
        } else if (typeRaw === 'http') {
          const url = asString(entryRaw.url);
          if (url === undefined) {
            bundle.diagnostics.push(
              diag('warn', 'parse-error', 'hooks', `HTTP hook for event '${eventRaw}' in ${sourcePath} has no url; skipped`, eventRaw),
            );
            continue;
          }
          hook.url = url;
        } else {
          const prompt = asString(entryRaw.prompt);
          if (prompt === undefined) {
            bundle.diagnostics.push(
              diag('warn', 'parse-error', 'hooks', `Prompt hook for event '${eventRaw}' in ${sourcePath} has no prompt; skipped`, eventRaw),
            );
            continue;
          }
          hook.prompt = prompt;
        }
        const mappedKeys = new Set(['type', 'command', 'url', 'prompt', 'timeoutSec', 'timeout', 'matcher']);
        const extraEntry: Record<string, unknown> = { file: sourcePath };
        for (const [k, v] of Object.entries(entryRaw)) {
          if (mappedKeys.has(k)) continue;
          extraEntry[k] = v;
        }
        setItemExtra(hook, ADAPTER_ID, extraEntry);
        hooks.push(hook);
      }
    }
  }
  bundle.hooks.push(...sortHooks(hooks));
  if (Object.keys(hooksFilesMeta).length > 0) {
    mergeBundleExtra(bundle, { hooksFiles: hooksFilesMeta });
  }
}

async function read(root: string, opts: { scope: Scope; kinds: ArtifactKind[] }): Promise<Bundle> {
  const bundle = createBundle(ADAPTER_ID);
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const scope = opts.scope;

  if (wantKind(kinds, 'instructions')) await readInstructions(root, scope, bundle);
  if (wantKind(kinds, 'rules')) await readRules(root, scope, bundle);
  if (wantKind(kinds, 'skills')) await readSkills(root, scope, bundle);
  if (wantKind(kinds, 'commands')) await readCommands(root, scope, bundle);
  if (wantKind(kinds, 'agents')) await readAgents(root, scope, bundle);
  if (wantKind(kinds, 'mcp')) await readMcp(root, scope, bundle);
  if (wantKind(kinds, 'hooks')) await readHooks(root, scope, bundle);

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

function plan(bundle: Bundle, opts: PlanOptions): { files: PlannedFile[]; diagnostics: Diagnostic[] } {
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const files = plannedFileMap();
  const diagnostics: Diagnostic[] = [];
  const adapterOptions = isPlainObject(opts.options?.[ADAPTER_ID]) ? opts.options![ADAPTER_ID]! : {};
  const legacyPrompts = adapterOptions.legacyPrompts === true;
  const ctx: ToolContext = { mcpServers: bundle.mcpServers.map((s) => s.name) };
  const copilotExtra = isPlainObject(bundle.extra?.[ADAPTER_ID])
    ? (bundle.extra[ADAPTER_ID] as Record<string, unknown>)
    : {};

  // ---- instructions + rules ------------------------------------------------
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
      reportForeignExtras(ADAPTER_ID, 'instructions', ins.name, ins.extra, diagnostics, ['file']);
      const iExtra = isPlainObject(ins.extra?.[ADAPTER_ID]) ? ins.extra[ADAPTER_ID] : {};
      const hint = asString(iExtra.file);
      let rel: string;
      if (hint && safeRelFile(hint)) {
        rel = hint;
      } else if (ins.scope === 'user') {
        rel = '.copilot/copilot-instructions.md';
      } else if (ins.dir) {
        rel = joinPath(ins.dir, 'AGENTS.md');
      } else {
        rel = defaultInstructionPath(ins.scope, ins.dir);
      }
      const p = ensurePending(rel);
      p.instructionBodies.push(ins.body);
      p.instructionNames.push(ins.name);
    }
  }

  if (wantKind(kinds, 'rules')) {
    for (const rule of bundle.rules) {
      reportForeignExtras(ADAPTER_ID, 'rules', rule.name, rule.extra, diagnostics);
      const rExtra = isPlainObject(rule.extra?.[ADAPTER_ID]) ? rule.extra[ADAPTER_ID] : {};
      const extraFm = copyPlainObject(rExtra.frontmatter);
      if (rule.activation === 'always') {
        const rootRel = rule.scope === 'user' ? '.copilot/copilot-instructions.md' : '.github/copilot-instructions.md';
        const p = ensurePending(rootRel);
        p.ruleSections.push(ruleSectionText(rule));
        diagnostics.push(
          diag(
            'warn',
            'approximated',
            'rules',
            `Rule '${rule.name}' is always-on; Copilot has no always-on .instructions.md field, so it was appended to ${rootRel} as a section`,
            rule.name,
          ),
        );
        continue;
      }
      const safeName = toKebab(rule.name, 'rule');
      if (safeName !== rule.name) {
        diagnostics.push(
          diag('warn', 'lossy', 'rules', `Rule name '${rule.name}' normalized to '${safeName}' for file path`, rule.name),
        );
      }
      const fm: Record<string, unknown> = { ...extraFm };
      delete fm.applyTo;
      delete fm.description;
      if (rule.activation === 'glob') {
        if (rule.globs && rule.globs.length > 0) {
          fm.applyTo = rule.globs.join(', ');
        } else {
          diagnostics.push(
            diag('warn', 'lossy', 'rules', `Rule '${rule.name}' has glob activation without glob patterns; written as a manual rule`, rule.name),
          );
        }
        if (rule.description !== undefined && rule.description.length > 0) fm.description = rule.description;
      } else if (rule.activation === 'model') {
        const description = rule.description?.trim() || rule.name;
        if (rule.description === undefined || rule.description.trim().length === 0) {
          diagnostics.push(
            diag(
              'warn',
              'approximated',
              'rules',
              `Rule '${rule.name}' has model activation without a description; synthesized description from the rule name`,
              rule.name,
            ),
          );
        }
        fm.description = description;
        diagnostics.push(
          diag(
            'warn',
            'approximated',
            'rules',
            `Rule '${rule.name}' is description-driven; Copilot only supports on-demand instruction loading in the deprecated VS Code Local harness`,
            rule.name,
          ),
        );
      } else {
        // manual
        if (rule.description !== undefined && rule.description.length > 0) {
          diagnostics.push(
            diag(
              'warn',
              'dropped',
              'rules',
              `Rule description '${rule.description}' cannot be represented for a manual rule in Copilot .instructions.md; dropped`,
              rule.name,
            ),
          );
        }
        diagnostics.push(
          diag(
            'warn',
            'approximated',
            'rules',
            `Rule '${rule.name}' is manual/@-mention only in Copilot (available for manual attachment in VS Code Local; no applyTo/description)`,
            rule.name,
          ),
        );
      }
      const base = rule.scope === 'user' ? '.copilot/instructions' : '.github/instructions';
      const content = serializeFrontmatter(fm, rule.body.trim());
      filesMapPut(files, { path: `${base}/${safeName}.instructions.md`, content });
    }
  }

  for (const [rel, p] of pending) {
    if (p.instructionBodies.length > 1) {
      diagnostics.push(
        diag(
          'warn',
          'lossy',
          'instructions',
          `Multiple instructions (${p.instructionNames.join(', ')}) merged into ${rel}; Copilot has one instruction file per path`,
          rel,
        ),
      );
    }
    let content: string;
    if (p.instructionBodies.length === 1 && p.ruleSections.length === 0) {
      content = p.instructionBodies[0] ?? '';
    } else {
      const parts: string[] = [];
      for (const b of p.instructionBodies) if (b.trim().length > 0) parts.push(b.trim());
      for (const s of p.ruleSections) if (s.trim().length > 0) parts.push(s.trim());
      content = parts.length > 0 ? parts.join('\n\n') + '\n' : '';
    }
    filesMapPut(files, { path: rel, content });
  }

  // ---- skills -------------------------------------------------------------
  if (wantKind(kinds, 'skills')) {
    for (const skill of bundle.skills) {
      reportForeignExtras(ADAPTER_ID, 'skills', skill.name, skill.extra, diagnostics, ['dirName']);
      reportSkillPathsDropped(ADAPTER_ID, skill, diagnostics);
      const sExtra = isPlainObject(skill.extra?.[ADAPTER_ID]) ? skill.extra[ADAPTER_ID] : {};
      const extraFm = copyPlainObject(sExtra.frontmatter);
      let folder = toKebab(skill.name, 'skill');
      if (folder !== skill.name && typeof sExtra.dirName !== 'string') {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill name '${skill.name}' normalized to '${folder}' for Copilot skill directory`, skill.name),
        );
      }
      const dirName = asString(sExtra.dirName);
      if (dirName && !/[\\/\0\u0000-\u001f\u007f]/.test(dirName) && dirName !== '.' && dirName !== '..' && Buffer.byteLength(dirName, 'utf8') <= 200) folder = dirName;
      const fm: Record<string, unknown> = { ...extraFm };
      fm.name = folder;
      if (skill.description.length > 0) fm.description = skill.description;
      else {
        fm.description = '';
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill '${skill.name}' has an empty description; Copilot requires description`, skill.name),
        );
      }
      if (skill.disableModelInvocation !== undefined) fm['disable-model-invocation'] = skill.disableModelInvocation;
      else delete fm['disable-model-invocation'];
      if (skill.allowedTools !== undefined) {
        fm['allowed-tools'] = harnessToolList(ADAPTER_ID, skill.allowedTools, 'skills', skill.name, diagnostics, ctx).join(' ');
      } else {
        delete fm['allowed-tools'];
      }
      if (skill.license !== undefined) fm.license = skill.license;
      else delete fm.license;
      if (skill.compatibility !== undefined) {
        diagnostics.push(
          diag('warn', 'dropped', 'skills', `Skill compatibility '${skill.compatibility}' is not supported by Copilot skills; dropped`, skill.name),
        );
      }
      if (skill.metadata !== undefined && Object.keys(skill.metadata).length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'skills',
            `Skill metadata (${Object.keys(skill.metadata).join(', ')}) is not supported by Copilot skills; dropped`,
            skill.name,
          ),
        );
      }
      const ph = copilotSkillPlaceholders.fromCanonical(skill.body);
      for (const d of ph.diagnostics) diagnostics.push(diag('warn', d.code, 'skills', d.message, skill.name));
      const base = skill.scope === 'user' ? '.copilot/skills' : '.github/skills';
      const content = serializeFrontmatter(fm, ph.text.trim());
      filesMapPut(files, { path: `${base}/${folder}/SKILL.md`, content });
      for (const f of skill.files) {
        if (!safeRelFile(f.path)) {
          diagnostics.push(
            diag('warn', 'dropped', 'skills', `Supporting file '${f.path}' has an unsafe path and was dropped`, skill.name),
          );
          continue;
        }
        filesMapPut(files, { path: `${base}/${folder}/${f.path}`, content: f.content });
      }
    }
  }

  // ---- commands: default -> manual-only skills; --legacy-prompts -> prompt files
  if (wantKind(kinds, 'commands')) {
    for (const cmd of bundle.commands) {
      reportForeignExtras(ADAPTER_ID, 'commands', cmd.name, cmd.extra, diagnostics);
      const cExtra = isPlainObject(cmd.extra?.[ADAPTER_ID]) ? cmd.extra[ADAPTER_ID] : {};
      const extraFm = copyPlainObject(cExtra.frontmatter);
      const safeName = toKebab(cmd.name, 'command');
      if (safeName !== cmd.name) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'commands',
            `Command name '${cmd.name}' normalized to '${safeName}' for ${legacyPrompts ? 'prompt file' : 'skill directory'} path`,
            cmd.name,
          ),
        );
      }

      if (legacyPrompts) {
        // Legacy VS Code Local prompt files (`.prompt.md`); deprecated and not
        // read by the Copilot harness, Copilot CLI or GitHub.com.
        const fm: Record<string, unknown> = { ...extraFm };
        fm.name = safeName;
        if (cmd.description !== undefined) fm.description = cmd.description;
        else delete fm.description;
        if (cmd.argumentHint !== undefined) fm['argument-hint'] = cmd.argumentHint;
        else delete fm['argument-hint'];
        if (cmd.agent !== undefined) fm.agent = cmd.agent;
        else delete fm.agent;
        if (cmd.model !== undefined) {
          fm.model = cmd.model;
          diagnostics.push(
            diag(
              'warn',
              'model',
              'commands',
              `Model '${cmd.model}' for command '${cmd.name}' passed through verbatim; verify it is valid for Copilot prompt files`,
              cmd.name,
            ),
          );
        } else {
          delete fm.model;
        }
        if (cmd.allowedTools !== undefined) {
          fm.tools = harnessToolList(ADAPTER_ID, cmd.allowedTools, 'commands', cmd.name, diagnostics, ctx);
        } else {
          delete fm.tools;
        }
        const ph = copilotPromptPlaceholders.fromCanonical(cmd.body);
        for (const d of ph.diagnostics) diagnostics.push(diag('warn', d.code, 'commands', d.message, cmd.name));
        const base = cmd.scope === 'user' ? '.copilot/prompts' : '.github/prompts';
        const rel = `${base}/${safeName}.prompt.md`;
        const content = serializeFrontmatter(fm, ph.text.trim());
        filesMapPut(files, { path: rel, content });
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'commands',
            `Command '${cmd.name}' written as legacy VS Code Local prompt file ${rel}; prompt files are deprecated (Local harness removed by Feb 2027) and are not read by Copilot harness, CLI or GitHub.com — consider converting to a skill`,
            cmd.name,
          ),
        );
        continue;
      }

      // Default: Copilot agent skill with disable-model-invocation: true
      // (manual `/name` invocation only), following the official migration
      // guidance for deprecated prompt files.
      const description =
        cmd.description !== undefined && cmd.description.trim().length > 0
          ? cmd.description
          : firstNonEmptyLine(cmd.body) || `Converted command '${cmd.name}'`;
      for (const k of Object.keys(extraFm)) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'commands',
            `Prompt-file frontmatter field '${k}' on command '${cmd.name}' is not representable in a Copilot skill; dropped`,
            cmd.name,
          ),
        );
      }
      const fm: Record<string, unknown> = {
        name: safeName,
        description,
        'disable-model-invocation': true,
      };
      if (cmd.argumentHint !== undefined && cmd.argumentHint.length > 0) {
        fm['argument-hint'] = cmd.argumentHint;
      }
      if (cmd.agent !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command agent '${cmd.agent}' is not representable in a Copilot skill; dropped`, cmd.name),
        );
      }
      if (cmd.model !== undefined) {
        diagnostics.push(
          diag('warn', 'model', 'commands', `Model '${cmd.model}' for command '${cmd.name}' has no Copilot skill equivalent; dropped`, cmd.name),
        );
      }
      if (cmd.allowedTools !== undefined && cmd.allowedTools.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'commands',
            `Command tools selection (${cmd.allowedTools.join(', ')}) is dropped when converting a prompt file to a Copilot skill`,
            cmd.name,
          ),
        );
      }
      const ph = copilotSkillPlaceholders.fromCanonical(cmd.body);
      for (const d of ph.diagnostics) diagnostics.push(diag('warn', d.code, 'commands', d.message, cmd.name));
      const base = cmd.scope === 'user' ? '.copilot/skills' : '.github/skills';
      const rel = `${base}/${safeName}/SKILL.md`;
      if (files.has(rel)) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'commands',
            `Command '${cmd.name}' converts to skill ${rel}, which was already planned by another artifact and was not overwritten (use --legacy-prompts to emit a prompt file instead)`,
            cmd.name,
          ),
        );
        continue;
      }
      filesMapPut(files, { path: rel, content: serializeFrontmatter(fm, ph.text.trim()) });
      diagnostics.push(
        diag(
          'warn',
          'approximated',
          'commands',
          `Command '${cmd.name}' converted to a Copilot agent skill at ${rel} with disable-model-invocation: true (manual skill invocation; prompt-file argument substitution and agent/model/tools selection are lost)`,
          cmd.name,
        ),
      );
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
        diagnostics.push(diag('warn', 'lossy', 'agents', `Agent name '${agent.name}' normalized to '${safeName}' for Copilot agent path`, agent.name));
      }
      const fm: Record<string, unknown> = { ...extraFm };
      if (agent.description.trim().length > 0) fm.description = agent.description;
      else {
        fm.description = '';
        diagnostics.push(
          diag('warn', 'lossy', 'agents', `Agent '${agent.name}' has an empty description; Copilot requires description`, agent.name),
        );
      }
      if (agent.tools !== undefined) {
        fm.tools = harnessToolList(ADAPTER_ID, agent.tools, 'agents', agent.name, diagnostics, ctx);
      } else if (agent.disallowedTools !== undefined && agent.disallowedTools.length > 0) {
        const disallowed = new Set(agent.disallowedTools.map((t) => parseRuleString(t).tool));
        if (['bash', 'edit', 'write'].every((t) => disallowed.has(t))) {
          fm.tools = ['read', 'search'];
          diagnostics.push(
            diag(
              'warn',
              'approximated',
              'agents',
              `Agent '${agent.name}' restricts edit/execute tools; Copilot tools approximated as ['read', 'search']`,
              agent.name,
            ),
          );
        } else {
          diagnostics.push(
            diag(
              'warn',
              'dropped',
              'agents',
              `Agent '${agent.name}' disallowedTools (${agent.disallowedTools.join(', ')}) cannot be expressed in Copilot agent frontmatter; dropped`,
              agent.name,
            ),
          );
        }
      } else {
        delete fm.tools;
      }
      if (agent.tools !== undefined && agent.disallowedTools !== undefined && agent.disallowedTools.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'agents',
            `Agent '${agent.name}' disallowedTools (${agent.disallowedTools.join(', ')}) cannot be combined with a Copilot tools list; dropped`,
            agent.name,
          ),
        );
      }
      if (agent.model !== undefined) {
        fm.model = agent.model;
        diagnostics.push(
          diag(
            'warn',
            'model',
            'agents',
            `Model '${agent.model}' for agent '${agent.name}' passed through verbatim; verify it is valid for Copilot`,
            agent.name,
          ),
        );
      } else {
        delete fm.model;
      }
      if (agent.mode !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'agents', `Agent '${agent.name}' mode '${agent.mode}' has no Copilot custom agent equivalent; omitted`, agent.name),
        );
      }
      const content = serializeFrontmatter(fm, agent.body.trim());
      const base = agent.scope === 'user' ? '.copilot/agents' : '.github/agents';
      filesMapPut(files, { path: `${base}/${safeName}.agent.md`, content });
    }
  }

  // ---- MCP ----------------------------------------------------------------
  if (wantKind(kinds, 'mcp')) {
    const projectServersOut: Record<string, unknown> = {};
    const userServersOut: Record<string, unknown> = {};
    let projectAny = false;
    let userAny = false;
    for (const server of bundle.mcpServers) {
      const cursorExtra = isPlainObject(server.extra?.cursor) ? (server.extra!.cursor as Record<string, unknown>) : undefined;
      const reportSkip: string[] = [];
      let mappedOauthClientId: string | undefined;
      if (cursorExtra && isPlainObject(cursorExtra.auth)) {
        const auth = cursorExtra.auth;
        const cid = asString(auth.CLIENT_ID);
        if (cid !== undefined) mappedOauthClientId = cid;
        for (const k of Object.keys(auth)) {
          if (k === 'CLIENT_ID') continue;
          diagnostics.push(
            diag(
              'warn',
              'lossy',
              'mcp',
              `Cursor MCP auth.${k} for server '${server.name}' has no Copilot portable field; dropped`,
              server.name,
            ),
          );
        }
        reportSkip.push('auth');
      }
      reportForeignExtras(ADAPTER_ID, 'mcp', server.name, server.extra, diagnostics, reportSkip);
      const sExtra = copyPlainObject(server.extra?.[ADAPTER_ID]);
      if (mappedOauthClientId !== undefined && sExtra.oauthClientId === undefined) {
        sExtra.oauthClientId = mappedOauthClientId;
      }
      const entry: Record<string, unknown> = { ...sExtra };
      const warnedVars = new Set<string>();
      const tf = (value: string): string => transformCopilotValue(value, server.name, diagnostics, warnedVars);
      if (server.transport === 'stdio') {
        if (!server.command) {
          diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no command for stdio transport; dropped`, server.name));
          continue;
        }
        entry.type = 'stdio';
        entry.command = tf(server.command);
        if (server.args && server.args.length > 0) entry.args = server.args.map(tf);
        if (server.env && Object.keys(server.env).length > 0) {
          const mapped: Record<string, string> = {};
          for (const [k, v] of Object.entries(server.env)) mapped[k] = tf(v);
          entry.env = mapped;
        }
        if (server.cwd !== undefined) {
          if (server.scope === 'project') {
            diagnostics.push(
              diag(
                'warn',
                'dropped',
                'mcp',
                `MCP server '${server.name}' has cwd, which Copilot's workspace .mcp.json does not support; dropped (use user mcp-config.json for cwd)`,
                server.name,
              ),
            );
          } else {
            entry.cwd = tf(server.cwd);
          }
        }
      } else if (server.transport === 'sse' && server.scope === 'project') {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'mcp',
            `Copilot workspace .mcp.json supports only stdio and HTTP transports; SSE server '${server.name}' dropped (use user ~/.copilot/mcp-config.json for legacy SSE)`,
            server.name,
          ),
        );
        continue;
      } else {
        if (!server.url) {
          diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no url for ${server.transport} transport; dropped`, server.name));
          continue;
        }
        entry.type = server.transport;
        entry.url = tf(server.url);
        if (server.headers && Object.keys(server.headers).length > 0) {
          const mapped: Record<string, string> = {};
          for (const [k, v] of Object.entries(server.headers)) mapped[k] = tf(v);
          entry.headers = mapped;
        }
        if (server.cwd !== undefined) {
          diagnostics.push(
            diag('warn', 'dropped', 'mcp', `Remote MCP server '${server.name}' has cwd, which Copilot does not support; dropped`, server.name),
          );
        }
      }
      if (server.timeoutMs !== undefined) {
        diagnostics.push(
          diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has timeoutMs, which the Copilot portable MCP schema has no field for; dropped`, server.name),
        );
      }
      if (server.enabled === false) {
        diagnostics.push(
          diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has enabled:false, which Copilot MCP config cannot express; server will be enabled`, server.name),
        );
      }
      if (server.excludeTools && server.excludeTools.length > 0) {
        diagnostics.push(
          diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' uses excludeTools, which Copilot MCP config does not support; dropped`, server.name),
        );
      }
      entry.tools = server.includeTools !== undefined ? server.includeTools : ['*'];
      if (server.scope === 'user') {
        userServersOut[server.name] = entry;
        userAny = true;
      } else {
        projectServersOut[server.name] = entry;
        projectAny = true;
      }
    }
    if (projectAny) {
      filesMapPut(files, {
        path: '.mcp.json',
        content: JSON.stringify({ mcpServers: projectServersOut }, null, 2) + '\n',
        merge: 'json',
      });
    }
    if (userAny) {
      filesMapPut(files, {
        path: '.copilot/mcp-config.json',
        content: JSON.stringify({ mcpServers: userServersOut }, null, 2) + '\n',
        merge: 'json',
      });
    }
  }

  // ---- hooks --------------------------------------------------------------
  if (wantKind(kinds, 'hooks')) {
    interface HookFileGroup {
      hooks: Record<string, unknown[]>;
      disableAllHooks?: boolean;
    }
    const groups = new Map<string, HookFileGroup>();
    const ensureGroup = (rel: string): HookFileGroup => {
      let g = groups.get(rel);
      if (!g) {
        g = { hooks: {} };
        groups.set(rel, g);
      }
      return g;
    };
    const hooksFilesMeta = isPlainObject(copilotExtra.hooksFiles) ? copilotExtra.hooksFiles : {};
    for (const hook of bundle.hooks) {
      reportForeignExtras(ADAPTER_ID, 'hooks', hookItemName(hook), hook.extra, diagnostics, ['file']);
      const hExtra = isPlainObject(hook.extra?.[ADAPTER_ID]) ? hook.extra[ADAPTER_ID] : {};
      const hint = asString(hExtra.file);
      const defaultFile = hook.scope === 'user' ? '.copilot/hooks/hooks.json' : '.github/hooks/hooks.json';
      const rel = hint && safeRelFile(hint) ? hint : defaultFile;
      const eventName = fromCanonicalEvent(ADAPTER_ID, hook.event);
      if (!eventName) {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'hooks',
            `Hook for event '${hook.event}' has no Copilot hook event mapping; dropped`,
            hookItemName(hook),
          ),
        );
        continue;
      }
      // Copilot prompt hooks are only supported on `sessionStart` (Copilot CLI,
      // new interactive sessions).  Anywhere else the entry would be inert.
      if (hook.type === 'prompt' && eventName !== 'sessionStart') {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'hooks',
            `Copilot supports prompt hooks only on 'sessionStart'; prompt hook for event '${hook.event}' (${eventName}) dropped`,
            hookItemName(hook),
          ),
        );
        continue;
      }
      const entryExtra = copyPlainObject(hExtra);
      delete entryExtra.file;
      const entry: Record<string, unknown> = { ...entryExtra };
      entry.type = hook.type;
      if (hook.type === 'command') {
        if (!hook.command) {
          diagnostics.push(
            diag('warn', 'dropped', 'hooks', `Command hook for event '${hook.event}' has no command; dropped`, hookItemName(hook)),
          );
          continue;
        }
        entry.command = hook.command;
      } else if (hook.type === 'http') {
        if (!hook.url) {
          diagnostics.push(
            diag('warn', 'dropped', 'hooks', `HTTP hook for event '${hook.event}' has no url; dropped`, hookItemName(hook)),
          );
          continue;
        }
        entry.url = hook.url;
      } else {
        if (!hook.prompt) {
          diagnostics.push(
            diag('warn', 'dropped', 'hooks', `Prompt hook for event '${hook.event}' has no prompt; dropped`, hookItemName(hook)),
          );
          continue;
        }
        entry.prompt = hook.prompt;
      }
      if (hook.timeoutMs !== undefined) entry.timeoutSec = hook.timeoutMs / 1000;
      if (hook.matcher !== undefined) entry.matcher = fromCanonicalMatcher(ADAPTER_ID, hook.matcher, ctx);
      const group = ensureGroup(rel);
      const list = group.hooks[eventName] ?? [];
      list.push(entry);
      group.hooks[eventName] = list;
      const meta = isPlainObject(hooksFilesMeta[rel]) ? hooksFilesMeta[rel] : undefined;
      if (meta && typeof meta.disableAllHooks === 'boolean') group.disableAllHooks = meta.disableAllHooks;
    }
    for (const [rel, group] of groups) {
      if (Object.keys(group.hooks).length === 0) continue;
      const out: Record<string, unknown> = { version: 1 };
      if (group.disableAllHooks !== undefined) out.disableAllHooks = group.disableAllHooks;
      out.hooks = group.hooks;
      filesMapPut(files, { path: rel, content: JSON.stringify(out, null, 2) + '\n', merge: 'json' });
    }
  }

  // ---- permissions (not representable) ------------------------------------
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
              `Permission rule '${rule}' (${effect}) has no portable GitHub Copilot equivalent (use custom agent tools or preToolUse/permissionRequest hooks instead); dropped`,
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

export const copilotAdapter: Adapter = {
  id: ADAPTER_ID,
  displayName: 'GitHub Copilot',
  status: 'active',
  supports: {
    instructions: 'full',
    rules: 'partial',
    skills: 'partial',
    commands: 'partial',
    agents: 'partial',
    mcp: 'partial',
    hooks: 'partial',
    permissions: 'none',
  },
  async detect(root: string): Promise<boolean> {
    const paths = [
      '.github/copilot-instructions.md',
      '.github/instructions',
      '.github/prompts',
      '.github/agents',
      '.github/skills',
      '.github/hooks',
      '.github/mcp.json',
      '.copilot',
      '.vscode/mcp.json',
    ];
    for (const p of paths) {
      if (await pathExists(path.join(root, ...p.split('/')))) return true;
    }
    return false;
  },
  read,
  plan,
};

export default copilotAdapter;
