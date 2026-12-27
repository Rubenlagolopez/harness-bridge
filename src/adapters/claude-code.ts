/**
 * Claude Code adapter (authoritative reference: docs/research-final/claude-code.md).
 *
 * Reads/writes:
 *  - CLAUDE.md (+ CLAUDE.local.md, .claude/CLAUDE.md, nested CLAUDE.md)
 *  - .claude/rules/**\/*.md (paths frontmatter)
 *  - .claude/skills/<name>/SKILL.md (+ supporting files)
 *  - .claude/commands/**\/*.md
 *  - .claude/agents/**\/*.md
 *  - .mcp.json (mcpServers)
 *  - .claude/settings.json (hooks + permissions + preserved unknown settings keys)
 */

import * as path from 'node:path';
import {
  ALL_KINDS,
  canonicalToolList,
  copyPlainObject,
  createBundle,
  diag,
  filesMapPut,
  firstNonEmptyLine,
  harnessToolList,
  hookItemName,
  isPlainObject,
  joinPath,
  kebabFromPath,
  normalizeMcpPart,
  permissionDropDiagnostic,
  planPermissionEffect,
  plannedFileMap,
  renderPlaceholders,
  reportForeignBundleExtras,
  reportForeignExtras,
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
import { domainPattern, withoutPattern, widened } from './permission-rules.js';
import { nativeMcpFields, portableMcpServers, promoteMcpFields } from './mcp.js';
import {
  claudeCodePlaceholders,
  isArgumentName,
  mapOutsideFences,
  replaceCanonicalPlaceholders,
} from '../ir/placeholders.js';
import {
  formatRuleString,
  fromCanonicalTool,
  isMcpCanonical,
  parseRuleString,
  registerToolMap,
  toCanonicalRule,
  type ToolContext,
} from '../ir/tools.js';
import { fromCanonicalEvent, registerEventMap, toCanonicalEvent } from '../ir/events.js';
import {
  asArguments,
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
// Tool & event map registration (see docs/ADAPTER_GUIDE.md)
// ---------------------------------------------------------------------------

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
      if (server === '*' && tool === '*') return 'mcp__*';
      return `mcp__${normalizeMcpPart(server)}__${tool}`;
    },
  },
});

registerEventMap(
  'claude-code',
  {
    sessionStart: 'SessionStart',
    sessionEnd: 'SessionEnd',
    userPromptSubmit: 'UserPromptSubmit',
    preToolUse: 'PreToolUse',
    postToolUse: 'PostToolUse',
    stop: 'Stop',
    subagentStart: 'SubagentStart',
    subagentStop: 'SubagentStop',
    preCompact: 'PreCompact',
    notification: 'Notification',
    fileSave: 'FileChanged',
  },
  {
    // docs/research-final/claude-code.md:568-570
    sessionStart: 'sessionStartReason',
    sessionEnd: 'sessionEndReason',
    preToolUse: 'toolName',
    postToolUse: 'toolName',
    subagentStart: 'agentType',
    subagentStop: 'agentType',
    preCompact: 'compactTrigger',
    notification: 'notificationType',
    fileSave: 'fileName',
  },
);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ADAPTER_ID = 'claude-code' as const;
const CTX_EMPTY: ToolContext = {};

function canonicalToolsFromClaude(
  value: unknown,
  kind: ArtifactKind,
  itemName: string,
  diagnostics: Diagnostic[],
  field?: string,
): string[] | undefined {
  return canonicalToolList(ADAPTER_ID, value, kind, itemName, diagnostics, CTX_EMPTY, field);
}

function claudeToolsFromCanonical(
  tools: string[],
  kind: ArtifactKind,
  itemName: string,
  diagnostics: Diagnostic[],
  ctx: ToolContext,
  field?: string,
): string[] {
  return harnessToolList(ADAPTER_ID, tools, kind, itemName, diagnostics, ctx, field);
}

function claudeRuleFromCanonical(
  canonical: string,
  effect: 'allow' | 'ask' | 'deny',
  ctx: ToolContext,
  diagnostics: Diagnostic[],
  item: string,
  foreign: boolean,
): string | undefined {
  const parsed = parseRuleString(canonical);
  const conv = fromCanonicalTool(ADAPTER_ID, parsed.tool, ctx);
  if (!conv.known) {
    // Emitting the unknown tool verbatim (e.g. `*(*)` or `external_directory(*)`)
    // would produce a permission rule Claude Code cannot interpret.
    diagnostics.push(
      permissionDropDiagnostic(
        effect,
        item,
        `${conv.notes[0] ?? `No Claude Code equivalent for canonical tool '${parsed.tool}'`}; rule '${canonical}' dropped`,
      ),
    );
    return undefined;
  }
  if (foreign && effect === 'allow' && parsed.tool.startsWith('mcp:*:')) {
    diagnostics.push(permissionDropDiagnostic(effect, item, `Permission rule '${item}' (allow): Claude Code only allows MCP tools of a named server; dropped`)); // claude-code.md:656
    return undefined;
  }
  let spec = parsed.specifier;
  // MCP rules and WebSearch take no pattern (claude-code.md:521, 852), WebFetch only a domain.
  if (spec !== undefined && (isMcpCanonical(parsed.tool) || (foreign && parsed.tool === 'websearch'))) {
    if (!withoutPattern(effect, item, 'Claude Code', diagnostics)) return undefined;
    spec = undefined;
  }
  if (foreign && spec !== undefined && parsed.tool === 'webfetch') {
    spec = domainPattern(effect, item, 'Claude Code', diagnostics);
    if (spec === undefined) return undefined;
  }
  // Claude Code reads a final `:*` as ` *`: any arguments, but no other word.
  if (foreign && spec !== undefined && parsed.tool === 'bash' && spec.endsWith(':*')) {
    if (effect === 'allow') {
      diagnostics.push(widened(item, `Claude Code reads '${spec}' as '${spec.slice(0, -2)}' with any arguments`));
      return undefined;
    }
    spec = `${spec.slice(0, -2)}*`;
    diagnostics.push(diag('info', 'approximated', 'permissions', `Permission rule '${item}' (${effect}) written as 'Bash(${spec})', which covers a little more`, item));
  }
  return formatRuleString(conv.name, spec);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

async function readInstructions(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const candidates: { dir: string; rel: string }[] = [];
  if (scope === 'project') {
    candidates.push(
      { dir: '', rel: 'CLAUDE.md' },
      { dir: '', rel: 'CLAUDE.local.md' },
      { dir: '', rel: '.claude/CLAUDE.md' },
    );
    const dirs = await walkDirs(root, { skipDirs: ['.claude', 'dist', 'build', 'out', 'vendor', '.next'] });
    for (const dir of dirs) {
      candidates.push({ dir, rel: `${dir}/CLAUDE.md` }, { dir, rel: `${dir}/CLAUDE.local.md` });
    }
  } else {
    candidates.push({ dir: '', rel: '.claude/CLAUDE.md' });
  }
  for (const c of candidates) {
    const text = await readTextIfExists(path.join(root, c.rel));
    if (text === undefined) continue;
    const ins: Instruction = {
      name: kebabFromPath(c.rel, false),
      scope,
      sourcePath: c.rel,
      dir: c.dir,
      body: text,
    };
    setItemExtra(ins, ADAPTER_ID, { file: c.rel });
    bundle.instructions.push(ins);
  }
}

async function readRules(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const rulesRoot = path.join(root, '.claude', 'rules');
  const files = (await walkFiles(rulesRoot)).filter((f) => f.toLowerCase().endsWith('.md'));
  const rules: Rule[] = [];
  for (const rel of files) {
    const sourcePath = `.claude/rules/${rel}`;
    const name = kebabFromPath(rel);
    const text = (await readTextIfExists(path.join(rulesRoot, rel))) ?? '';
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'rules', `Rule '${name}' has invalid frontmatter (${parsed.error}); treated as unscoped`, name),
      );
    }
    const globs = asStringList(parsed.data.paths, { split: 'comma' });
    const rule: Rule = {
      name,
      scope,
      sourcePath,
      activation: globs && globs.length > 0 ? 'glob' : 'always',
      body: trimBody(parsed.body),
    };
    if (globs && globs.length > 0) rule.globs = globs;
    const extraFm: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(parsed.data)) {
      if (k === 'paths') continue;
      extraFm[k] = v;
    }
    setItemExtra(rule, ADAPTER_ID, { frontmatter: extraFm });
    rules.push(rule);
  }
  bundle.rules.push(...sortByName(rules));
}

/**
 * Named arguments from an item's `arguments` frontmatter (docs/research-final/
 * claude-code.md 4.2).  The raw value stays in the extra frontmatter so it is
 * written back in the form it was read.
 */
function readNamedArguments(
  value: unknown,
  kind: 'skills' | 'commands',
  itemName: string,
  diagnostics: Diagnostic[],
): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  const names = asStringList(value, { split: 'whitespace' });
  if (!names || (Array.isArray(value) && value.some((v) => typeof v === 'object'))) {
    diagnostics.push(diag('warn', 'lossy', kind, `'arguments' must be a space-separated string or a list of names; named arguments ignored`, itemName, 'arguments'));
    return undefined;
  }
  const unusable = names.filter((n, i) => !isArgumentName(n) || names.indexOf(n) !== i);
  if (unusable.length > 0) {
    diagnostics.push(diag('warn', 'lossy', kind, `Argument names ${unusable.map((n) => `'${n}'`).join(', ')} are invalid or repeated and cannot be told apart in the body`, itemName, 'arguments'));
  }
  return names.length > 0 ? names : undefined;
}

/**
 * Convert a body to canonical form.  In an item that declares arguments, an
 * undeclared `$name` is probably a typo: it stays literal and is reported.
 * ALL_CAPS names are environment variables and are not worth a report.
 */
function readBody(
  text: string,
  args: string[] | undefined,
  kind: 'skills' | 'commands',
  itemName: string,
  diagnostics: Diagnostic[],
): string {
  const body = claudeCodePlaceholders.toCanonical(text, { arguments: args });
  if (!args) return body;
  const undeclared = new Set<string>();
  mapOutsideFences(replaceCanonicalPlaceholders(body, () => ' '), (chunk) => {
    for (const [token, name] of chunk.matchAll(/(?<![\\\p{L}\p{N}_$])\$([\p{L}_][\p{L}\p{N}_-]*)/gu)) {
      if (name !== undefined && !args.includes(name) && /\p{Ll}/u.test(name)) undeclared.add(token);
    }
    return chunk;
  });
  if (undeclared.size > 0) {
    diagnostics.push(diag('info', 'lossy', kind, `${[...undeclared].join(', ')} not declared in 'arguments' (${args.join(', ')}); left as literal text`, itemName, 'body'));
  }
  return body;
}

/** Write `arguments`, keeping the form it was read in while it still says the same. */
function writeNamedArguments(fm: Record<string, unknown>, args: string[] | undefined): void {
  if (args === undefined) return;
  const current = asStringList(fm.arguments, { split: 'whitespace' });
  if (current?.join('\n') !== args.join('\n')) fm.arguments = args;
}

async function readSkills(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const skillsRoot = path.join(root, '.claude', 'skills');
  const files = await walkFiles(skillsRoot);
  const skillMdFiles = files.filter((f) => path.posix.basename(f) === 'SKILL.md');
  const skills: Skill[] = [];
  for (const rel of skillMdFiles) {
    const skillDirRel = path.posix.dirname(rel);
    const folderName = skillDirRel === '.' ? '' : path.posix.basename(skillDirRel);
    const name = toKebab(folderName || 'skill', 'skill');
    const sourcePath = `.claude/skills/${rel}`;
    const text = (await readTextIfExists(path.join(skillsRoot, rel))) ?? '';
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'skills', `Skill '${name}' has invalid frontmatter: ${parsed.error}`, name));
    }
    const data = parsed.data;
    const rawBody = trimBody(parsed.body);
    const description = asString(data.description) ?? firstNonEmptyLine(rawBody);
    const args = readNamedArguments(data.arguments, 'skills', name, bundle.diagnostics);
    const body = readBody(rawBody, args, 'skills', name, bundle.diagnostics);
    const skill: Skill = {
      name,
      scope,
      sourcePath,
      description,
      body,
      files: [],
    };
    if (args !== undefined) skill.arguments = args;
    if (folderName && name !== folderName) setItemExtra(skill, ADAPTER_ID, { dirName: folderName });

    const disable = asBoolean(data['disable-model-invocation']);
    if (disable !== undefined) skill.disableModelInvocation = disable;
    const paths = asStringList(data.paths, { split: 'comma' });
    if (paths !== undefined && paths.length > 0) skill.paths = paths;
    const license = asString(data.license);
    if (license !== undefined) skill.license = license;
    const compatibility = asString(data.compatibility);
    if (compatibility !== undefined) skill.compatibility = compatibility;
    const metadata = asStringRecord(data.metadata);
    if (metadata !== undefined) skill.metadata = metadata;

    if (data['allowed-tools'] !== undefined) {
      const tools = canonicalToolsFromClaude(data['allowed-tools'], 'skills', name, bundle.diagnostics, 'allowedTools');
      if (tools !== undefined) skill.allowedTools = tools;
    }

    const mappedKeys = new Set([
      'name',
      'description',
      'disable-model-invocation',
      'paths',
      'license',
      'compatibility',
      'metadata',
      'allowed-tools',
    ]);
    const extraFm: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (!mappedKeys.has(k)) extraFm[k] = v;
    }
    const fmName = asString(data.name);
    const frontmatterName = fmName === folderName ? undefined : fmName;
    setItemExtra(skill, ADAPTER_ID, { ...(skill.extra?.[ADAPTER_ID] ?? {}), frontmatter: extraFm, frontmatterName });

    // Supporting files in the same skill directory, excluding SKILL.md.
    const dirRel = skillDirRel === '.' ? '' : skillDirRel;
    const prefix = dirRel ? `${dirRel}/` : '';
    const supporting: SkillFile[] = [];
    for (const f of files) {
      if (!f.startsWith(prefix)) continue;
      const inner = f.slice(prefix.length);
      if (inner === 'SKILL.md' || inner.startsWith('SKILL.md/')) continue;
      if (!safeRelFile(inner)) continue;
      const bytes = await readBytesIfExists(path.join(skillsRoot, f));
      if (bytes !== undefined) supporting.push({ path: inner, content: bytes });
    }
    supporting.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    skill.files = supporting;
    skills.push(skill);
  }
  bundle.skills.push(...sortByName(skills));
}

async function readCommands(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const commandsRoot = path.join(root, '.claude', 'commands');
  const files = (await walkFiles(commandsRoot)).filter((f) => f.toLowerCase().endsWith('.md'));
  const commands: Command[] = [];
  for (const rel of files) {
    const name = kebabFromPath(rel);
    const sourcePath = `.claude/commands/${rel}`;
    const text = (await readTextIfExists(path.join(commandsRoot, rel))) ?? '';
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'commands', `Command '${name}' has invalid frontmatter: ${parsed.error}`, name));
    }
    const data = parsed.data;
    const args = readNamedArguments(data.arguments, 'commands', name, bundle.diagnostics);
    const cmd: Command = {
      name,
      scope,
      sourcePath,
      body: readBody(trimBody(parsed.body), args, 'commands', name, bundle.diagnostics),
    };
    if (args !== undefined) cmd.arguments = args;
    const description = asString(data.description);
    if (description !== undefined) cmd.description = description;
    const argumentHint = asString(data['argument-hint']);
    if (argumentHint !== undefined) cmd.argumentHint = argumentHint;
    const model = asString(data.model);
    if (model !== undefined) cmd.model = model;
    const agent = asString(data.agent);
    if (agent !== undefined) cmd.agent = agent;
    if (data['allowed-tools'] !== undefined) {
      const tools = canonicalToolsFromClaude(data['allowed-tools'], 'commands', name, bundle.diagnostics, 'allowedTools');
      if (tools !== undefined) cmd.allowedTools = tools;
    }
    const mappedKeys = new Set(['description', 'argument-hint', 'model', 'agent', 'allowed-tools']);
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
  const agentsRoot = path.join(root, '.claude', 'agents');
  const files = (await walkFiles(agentsRoot)).filter((f) => f.toLowerCase().endsWith('.md'));
  const agents: Agent[] = [];
  for (const rel of files) {
    const sourcePath = `.claude/agents/${rel}`;
    const text = (await readTextIfExists(path.join(agentsRoot, rel))) ?? '';
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', `Agent file '${rel}' has invalid frontmatter and was skipped: ${parsed.error}`, rel),
      );
      continue;
    }
    const data = parsed.data;
    const rawName = asString(data.name);
    if (rawName === undefined || rawName.trim().length === 0) {
      // Missing name: treated as documentation by Claude Code.
      continue;
    }
    const description = asString(data.description);
    if (description === undefined) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', `Agent '${rawName}' is missing required description and was skipped`, rawName),
      );
      continue;
    }
    const name = toKebab(rawName, 'agent');
    const agent: Agent = {
      name,
      scope,
      sourcePath,
      description,
      body: trimBody(parsed.body),
      model: asString(data.model),
    };
    if (agent.model === undefined) delete agent.model;
    if (data.tools !== undefined) {
      const tools = canonicalToolsFromClaude(data.tools, 'agents', name, bundle.diagnostics, 'tools');
      if (tools !== undefined) agent.tools = tools;
    }
    if (data.disallowedTools !== undefined) {
      const disallowed = canonicalToolsFromClaude(data.disallowedTools, 'agents', name, bundle.diagnostics, 'disallowedTools');
      if (disallowed !== undefined) agent.disallowedTools = disallowed;
    }
    const mappedKeys = new Set(['name', 'description', 'tools', 'disallowedTools', 'model']);
    const extraFm: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (!mappedKeys.has(k)) extraFm[k] = v;
    }
    const extra: Record<string, unknown> = { frontmatter: extraFm };
    if (rawName !== name) extra.originalName = rawName;
    setItemExtra(agent, ADAPTER_ID, extra);
    agents.push(agent);
  }
  bundle.agents.push(...sortByName(agents));
}

/** Names in `disabledMcpjsonServers`, which blocks `.mcp.json` servers in every mode. */
function disabledServerNames(settings: unknown): string[] {
  return (isPlainObject(settings) ? asStringList(settings.disabledMcpjsonServers) : undefined) ?? [];
}

/** Lists merge across settings files, so a server is disabled when any of them names it. */
export async function readDisabledServers(root: string, bundle?: Bundle, readsSettings = false): Promise<Set<string>> {
  const names = new Set<string>();
  for (const file of ['settings.json', 'settings.local.json']) {
    const res = await readJsonStrictIfExists(path.join(root, '.claude', file));
    // `readSettings` reports a broken settings.json, when it runs.
    if (bundle && res.error && !(file === 'settings.json' && readsSettings)) {
      const rel = `.claude/${file}`;
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'mcp', `${rel} is not valid strict JSON (${res.error}); MCP servers it disables are treated as enabled`, rel),
      );
    }
    for (const name of disabledServerNames(res.value)) names.add(name);
  }
  return names;
}

async function readMcp(root: string, scope: Scope, bundle: Bundle, readsSettings: boolean): Promise<void> {
  if (scope === 'user') {
    // Its values stay unread: the file also holds the account.
    const { value } = await readJsonStrictIfExists(path.join(root, '.claude.json'));
    const count = isPlainObject(value) && isPlainObject(value.mcpServers) ? Object.keys(value.mcpServers).length : 0;
    if (count > 0) {
      bundle.diagnostics.push(diag('warn', 'dropped', 'mcp', `The ${count} MCP server(s) in ~/.claude.json are not converted; add them to the target by hand`, '.claude.json'));
    }
    return;
  }
  const filePath = path.join(root, '.mcp.json');
  const res = await readJsonStrictIfExists(filePath);
  if (!res.exists) return;
  if (res.error) {
    bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `.mcp.json is not valid JSON: ${res.error}`, '.mcp.json'));
    return;
  }
  if (!isPlainObject(res.value)) {
    bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', '.mcp.json top-level value is not an object', '.mcp.json'));
    return;
  }
  const serversRaw = res.value.mcpServers;
  if (serversRaw === undefined) return;
  if (!isPlainObject(serversRaw)) {
    bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', '.mcp.json "mcpServers" is not an object', '.mcp.json'));
    return;
  }
  const servers: McpServer[] = [];
  const disabled = await readDisabledServers(root, bundle, readsSettings);
  for (const [name, entryRaw] of Object.entries(serversRaw)) {
    if (!isPlainObject(entryRaw)) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `MCP server '${name}' is not an object; skipped`, name));
      continue;
    }
    const entry = entryRaw;
    const typeRaw = asString(entry.type)?.toLowerCase();
    const url = asString(entry.url);
    const command = asString(entry.command);
    if (url !== undefined && typeRaw === undefined) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'mcp', `MCP server '${name}' has a url but no type; Claude Code skips such entries`, name),
      );
      continue;
    }
    let transport: McpServer['transport'];
    if (typeRaw === 'stdio' || (typeRaw === undefined && command !== undefined)) transport = 'stdio';
    else if (typeRaw === 'http' || typeRaw === 'streamable-http') transport = 'http';
    else if (typeRaw === 'sse') transport = 'sse';
    else if (typeRaw === 'ws') {
      bundle.diagnostics.push(
        diag('warn', 'dropped', 'mcp', `MCP server '${name}' uses WebSocket transport ('ws'), which is not representable in the canonical IR; dropped`, name),
      );
      continue;
    } else {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'mcp', `MCP server '${name}' has unsupported or missing type '${typeRaw ?? ''}'; skipped`, name),
      );
      continue;
    }
    const server: McpServer = { name, scope, sourcePath: '.mcp.json', transport };
    if (disabled.has(name)) server.enabled = false;
    if (command !== undefined) server.command = command;
    const args = asArguments(entry.args);
    if (args !== undefined && args.length > 0) server.args = args;
    const env = asStringRecord(entry.env);
    if (env !== undefined && Object.keys(env).length > 0) server.env = env;
    if (url !== undefined) server.url = url;
    const headers = asStringRecord(entry.headers);
    if (headers !== undefined && Object.keys(headers).length > 0) server.headers = headers;
    if (typeof entry.timeout === 'number' && Number.isFinite(entry.timeout)) server.timeoutMs = entry.timeout;
    const mappedKeys = new Set(['type', 'command', 'args', 'env', 'url', 'headers', 'timeout']);
    const extraEntry: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entry)) {
      if (!mappedKeys.has(k)) extraEntry[k] = v;
    }
    promoteMcpFields(ADAPTER_ID, server, extraEntry);
    setItemExtra(server, ADAPTER_ID, extraEntry);
    servers.push(server);
  }
  bundle.mcpServers.push(...sortByName(servers));
}

async function readSettings(root: string, scope: Scope, bundle: Bundle, kinds: ArtifactKind[]): Promise<void> {
  const settingsPath = path.join(root, '.claude', 'settings.json');
  const res = await readJsonStrictIfExists(settingsPath);
  if (!res.exists) return;
  if (res.error) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'permissions', `.claude/settings.json is not valid strict JSON (${res.error}); hooks and permissions skipped`, '.claude/settings.json'),
    );
    return;
  }
  if (!isPlainObject(res.value)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'permissions', '.claude/settings.json top-level value is not an object', '.claude/settings.json'),
    );
    return;
  }
  const settings = res.value;
  const wantHooks = wantKind(kinds, 'hooks');
  const wantPermissions = wantKind(kinds, 'permissions');

  // Unmapped top-level settings keys (e.g. $schema, model, env, statusLine)
  const settingsExtra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(settings)) {
    if (k === 'hooks' || k === 'permissions') continue;
    settingsExtra[k] = v;
  }

  if (wantHooks && settings.hooks !== undefined) {
    if (!isPlainObject(settings.hooks)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'hooks', '.claude/settings.json "hooks" is not an object; skipped', '.claude/settings.json'),
      );
    } else {
      for (const [eventRaw, groupsRaw] of Object.entries(settings.hooks)) {
        if (!Array.isArray(groupsRaw)) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'hooks', `Hooks for event '${eventRaw}' are not an array; skipped`, eventRaw),
          );
          continue;
        }
        for (const groupRaw of groupsRaw) {
          if (!isPlainObject(groupRaw)) {
            bundle.diagnostics.push(
              diag('warn', 'parse-error', 'hooks', `Hook matcher group for '${eventRaw}' is not an object; skipped`, eventRaw),
            );
            continue;
          }
          const matcherRaw = asString(groupRaw.matcher);
          const handlersRaw = groupRaw.hooks;
          if (!Array.isArray(handlersRaw)) {
            bundle.diagnostics.push(
              diag('warn', 'parse-error', 'hooks', `Hook matcher group for '${eventRaw}' has no hooks array; skipped`, eventRaw),
            );
            continue;
          }
          for (const handlerRaw of handlersRaw) {
            if (!isPlainObject(handlerRaw)) {
              bundle.diagnostics.push(
                diag('warn', 'parse-error', 'hooks', `Hook handler for '${eventRaw}' is not an object; skipped`, eventRaw),
              );
              continue;
            }
            const typeRaw = asString(handlerRaw.type);
            if (typeRaw !== 'command' && typeRaw !== 'http' && typeRaw !== 'prompt') {
              bundle.diagnostics.push(
                diag(
                  'warn',
                  'dropped',
                  'hooks',
                  `Hook handler type '${typeRaw ?? ''}' for event '${eventRaw}' is not representable in the canonical IR; dropped`,
                  eventRaw,
                ),
              );
              continue;
            }
            const hook: Hook = {
              event: toCanonicalEvent(ADAPTER_ID, eventRaw),
              type: typeRaw,
              scope,
              sourcePath: '.claude/settings.json',
            };
            if (matcherRaw !== undefined) hook.matcher = readHookMatcher(ADAPTER_ID, hook.event, matcherRaw);
            if (typeRaw === 'command') {
              const cmd = asString(handlerRaw.command);
              if (cmd !== undefined) hook.command = cmd;
            } else if (typeRaw === 'http') {
              const url = asString(handlerRaw.url);
              if (url !== undefined) hook.url = url;
            } else {
              const prompt = asString(handlerRaw.prompt);
              if (prompt !== undefined) hook.prompt = prompt;
            }
            if (typeof handlerRaw.timeout === 'number' && Number.isFinite(handlerRaw.timeout)) {
              hook.timeoutMs = Math.round(handlerRaw.timeout * 1000);
            }
            const mappedKeys = new Set(['type', 'command', 'url', 'prompt', 'timeout']);
            const extraHandler: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(handlerRaw)) {
              if (!mappedKeys.has(k)) extraHandler[k] = v;
            }
            setItemExtra(hook, ADAPTER_ID, extraHandler);
            bundle.hooks.push(hook);
          }
        }
      }
    }
  }

  let permissionsExtra: Record<string, unknown> = {};
  if (wantPermissions && settings.permissions !== undefined) {
    if (!isPlainObject(settings.permissions)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'permissions', '.claude/settings.json "permissions" is not an object; skipped', '.claude/settings.json'),
      );
    } else {
      const perms = settings.permissions;
      for (const [k, v] of Object.entries(perms)) {
        if (k === 'allow' || k === 'ask' || k === 'deny') continue;
        permissionsExtra[k] = v;
      }
      const permissions = { allow: [] as string[], ask: [] as string[], deny: [] as string[] };
      for (const effect of ['allow', 'ask', 'deny'] as const) {
        const rawList = perms[effect];
        if (rawList === undefined) continue;
        if (!Array.isArray(rawList)) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'permissions', `permissions.${effect} is not an array; skipped`, '.claude/settings.json'),
          );
          continue;
        }
        for (const rawRule of rawList) {
          if (typeof rawRule !== 'string') continue;
          const conv = toCanonicalRule(ADAPTER_ID, rawRule, CTX_EMPTY);
          // `mcp__github` and `mcp__*` are rules for whole servers.
          if (!conv.known && !/^mcp__[^()]+$/.test(rawRule)) {
            bundle.diagnostics.push(
              diag('warn', 'lossy', 'permissions', conv.notes[0] ?? `Unknown permission tool in '${rawRule}' passed through`, rawRule),
            );
          }
          permissions[effect].push(conv.rule);
        }
      }
      bundle.permissions = permissions;
    }
  }

  if (Object.keys(settingsExtra).length > 0 || Object.keys(permissionsExtra).length > 0) {
    bundle.extra ??= {};
    const existing = isPlainObject(bundle.extra[ADAPTER_ID]) ? (bundle.extra[ADAPTER_ID] as Record<string, unknown>) : {};
    const updated: Record<string, unknown> = { ...existing };
    if (Object.keys(settingsExtra).length > 0) updated.settings = settingsExtra;
    if (Object.keys(permissionsExtra).length > 0) updated.permissions = permissionsExtra;
    bundle.extra[ADAPTER_ID] = updated;
  }
}

/** The personal settings of one user are not converted; say so when that loses hooks or rules. */
async function reportLocalSettings(root: string, bundle: Bundle, kinds: ArtifactKind[]): Promise<void> {
  const rel = '.claude/settings.local.json';
  const { value } = await readJsonStrictIfExists(path.join(root, '.claude', 'settings.local.json'));
  if (!isPlainObject(value)) return;
  if (wantKind(kinds, 'hooks') && value.disableAllHooks === true && bundle.hooks.length > 0) {
    bundle.hooksOffIn = `${rel} (disableAllHooks)`;
    bundle.diagnostics.push(diag('warn', 'lossy', 'hooks', `All hooks are switched off in ${rel}; that is a personal setting and is not converted`, rel, 'disableAllHooks'));
  }
  if (wantKind(kinds, 'hooks') && isPlainObject(value.hooks) && Object.keys(value.hooks).length > 0) {
    bundle.diagnostics.push(diag('warn', 'dropped', 'hooks', `The hooks in ${rel} (${Object.keys(value.hooks).join(', ')}) are personal settings and are not converted`, rel));
  }
  if (!wantKind(kinds, 'permissions') || !isPlainObject(value.permissions)) return;
  const permissions = value.permissions;
  const counts = (['allow', 'ask', 'deny'] as const).flatMap((effect) => {
    const rules = permissions[effect];
    return Array.isArray(rules) && rules.length > 0 ? [[effect, rules.length] as const] : [];
  });
  if (counts.length === 0) return;
  const strictest = counts.at(-1)![0];
  const message = `The permission rules in ${rel} (${counts.map(([effect, count]) => `${count} ${effect}`).join(', ')}) are personal settings and are not converted`;
  bundle.diagnostics.push(permissionDropDiagnostic(strictest, rel, message));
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
  const readsSettings = wantKind(kinds, 'hooks') || wantKind(kinds, 'permissions');
  if (wantKind(kinds, 'mcp')) await readMcp(root, scope, bundle, readsSettings);
  if (readsSettings) await readSettings(root, scope, bundle, kinds);
  if (scope === 'project') await reportLocalSettings(root, bundle, kinds);

  return bundle;
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

/** The file an item of our own came from, unless it was renamed since; its normalized name may belong to two files. */
function ownPath(bundle: Bundle, folder: string, item: { name: string; sourcePath?: string }): string | undefined {
  const rel = item.sourcePath;
  if (bundle.source !== ADAPTER_ID || !rel?.startsWith(`${folder}/`) || !safeRelFile(rel)) return undefined;
  const name = kebabFromPath(rel.slice(folder.length + 1));
  return item.name === name || (item.name.startsWith(`${name}-`) && /^\d+$/.test(item.name.slice(name.length + 1))) ? rel : undefined;
}

function plan(bundle: Bundle, opts: PlanOptions): { files: PlannedFile[]; diagnostics: Diagnostic[] } {
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const files = plannedFileMap();
  const diagnostics: Diagnostic[] = [];
  const ctx: ToolContext = { mcpServers: bundle.mcpServers.map((s) => s.name) };
  const claudeExtra = isPlainObject(bundle.extra?.[ADAPTER_ID])
    ? (bundle.extra[ADAPTER_ID] as Record<string, unknown>)
    : {};

  // ---- instructions -------------------------------------------------------
  if (wantKind(kinds, 'instructions')) {
    const byPath = new Map<string, { bodies: string[]; names: string[] }>();
    for (const ins of bundle.instructions) {
      reportForeignExtras(ADAPTER_ID, 'instructions', ins.name, ins.extra, diagnostics, ['file']);
      const hint = asString(ins.extra?.[ADAPTER_ID]?.file);
      let rel: string;
      if (hint && safeRelFile(hint)) {
        rel = hint;
      } else if (ins.scope === 'user') {
        rel = '.claude/CLAUDE.md';
      } else if (ins.dir) {
        rel = joinPath(ins.dir, 'CLAUDE.md');
      } else {
        rel = 'CLAUDE.md';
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
            `Multiple instructions (${entry.names.join(', ')}) merged into ${rel}; Claude Code has one instruction file per path`,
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
      filesMapPut(files, { path: rel, content });
    }
  }

  // ---- rules --------------------------------------------------------------
  if (wantKind(kinds, 'rules')) {
    for (const rule of bundle.rules) {
      reportForeignExtras(ADAPTER_ID, 'rules', rule.name, rule.extra, diagnostics);
      if (rule.description !== undefined && rule.description.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'rules', `Rule description '${rule.description}' is not supported by Claude Code rules; not carried over`, rule.name, 'description'),
        );
      }
      if (rule.activation === 'model' || rule.activation === 'manual') {
        diagnostics.push(
          diag('warn', 'lossy', 'rules', `Rule activation '${rule.activation}' approximated as an always-loaded Claude Code rule`, rule.name, 'activation'),
        );
      }
      const safeName = toKebab(rule.name, 'rule');
      if (safeName !== rule.name) {
        diagnostics.push(diag('warn', 'lossy', 'rules', `Rule name '${rule.name}' normalized to '${safeName}' for file path`, rule.name, 'name'));
      }
      const extraFm = copyPlainObject(rule.extra?.[ADAPTER_ID]?.frontmatter);
      const fm: Record<string, unknown> = { ...extraFm };
      if (rule.activation === 'glob' && rule.globs && rule.globs.length > 0) fm.paths = rule.globs;
      else delete fm.paths;
      const content = serializeFrontmatter(fm, rule.body.trim());
      filesMapPut(files, { path: ownPath(bundle, '.claude/rules', rule) ?? `.claude/rules/${safeName}.md`, content });
    }
  }

  // ---- skills -------------------------------------------------------------
  if (wantKind(kinds, 'skills')) {
    for (const skill of bundle.skills) {
      reportForeignExtras(ADAPTER_ID, 'skills', skill.name, skill.extra, diagnostics, ['frontmatterName', 'dirName']);
      const sExtra = isPlainObject(skill.extra?.[ADAPTER_ID]) ? skill.extra[ADAPTER_ID] : {};
      let folder = toKebab(skill.name, 'skill');
      if (folder !== skill.name && typeof sExtra.dirName !== 'string') {
        diagnostics.push(diag('warn', 'lossy', 'skills', `Skill name '${skill.name}' normalized to '${folder}' for directory path`, skill.name, 'name'));
      }
      if (
        typeof sExtra.dirName === 'string' &&
        !/[\\/\0\u0000-\u001f\u007f]/.test(sExtra.dirName) &&
        sExtra.dirName !== '.' &&
        sExtra.dirName !== '..' &&
        Buffer.byteLength(sExtra.dirName, 'utf8') <= 200
      ) {
        folder = sExtra.dirName;
      }
      const extraFm = copyPlainObject(sExtra.frontmatter);
      const fm: Record<string, unknown> = { ...extraFm };
      fm.name = asString(sExtra.frontmatterName) ?? folder;
      if (skill.description.length > 0) fm.description = skill.description;
      if (skill.paths !== undefined && skill.paths.length > 0) fm.paths = skill.paths;
      else delete fm.paths;
      if (skill.disableModelInvocation !== undefined) fm['disable-model-invocation'] = skill.disableModelInvocation;
      else delete fm['disable-model-invocation'];
      if (skill.allowedTools !== undefined) {
        fm['allowed-tools'] = claudeToolsFromCanonical(skill.allowedTools, 'skills', skill.name, diagnostics, ctx, 'allowedTools').join(' ');
      } else {
        delete fm['allowed-tools'];
      }
      if (skill.license !== undefined) fm.license = skill.license;
      if (skill.compatibility !== undefined) fm.compatibility = skill.compatibility;
      if (skill.metadata !== undefined && Object.keys(skill.metadata).length > 0) fm.metadata = skill.metadata;
      writeNamedArguments(fm, skill.arguments);
      if (typeof fm.model === 'string') {
        fm.model = resolveModel(ADAPTER_ID, 'skills', skill.name, fm.model, opts.modelMap, diagnostics);
      }
      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, claudeCodePlaceholders, 'skills', skill, diagnostics);
      const content = serializeFrontmatter(fm, bodyText.trim());
      filesMapPut(files, { path: `.claude/skills/${folder}/SKILL.md`, content });
      for (const f of skill.files) {
        if (!safeRelFile(f.path)) {
          diagnostics.push(diag('warn', 'lossy', 'skills', `Supporting file '${f.path}' has an unsafe path and is not carried over`, skill.name, 'files'));
          continue;
        }
        filesMapPut(files, { path: `.claude/skills/${folder}/${f.path}`, content: f.content });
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
      if (cmd.argumentHint !== undefined) fm['argument-hint'] = cmd.argumentHint;
      writeNamedArguments(fm, cmd.arguments);
      if (cmd.model !== undefined) {
        fm.model = resolveModel(
          ADAPTER_ID,
          'commands',
          cmd.name,
          cmd.model,
          opts.modelMap,
          diagnostics,
          `Model '${cmd.model}' for command '${cmd.name}' passed through verbatim; verify it is valid for Claude Code`,
        );
      }
      if (cmd.agent !== undefined) fm.agent = cmd.agent;
      if (cmd.allowedTools !== undefined) {
        fm['allowed-tools'] = claudeToolsFromCanonical(cmd.allowedTools, 'commands', cmd.name, diagnostics, ctx, 'allowedTools').join(' ');
      }
      const safeName = toKebab(cmd.name, 'command');
      if (safeName !== cmd.name) {
        diagnostics.push(diag('warn', 'lossy', 'commands', `Command name '${cmd.name}' normalized to '${safeName}' for file path`, cmd.name, 'name'));
      }
      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, claudeCodePlaceholders, 'commands', cmd, diagnostics);
      const content = serializeFrontmatter(fm, bodyText.trim());
      filesMapPut(files, { path: ownPath(bundle, '.claude/commands', cmd) ?? `.claude/commands/${safeName}.md`, content });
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
      const fmName = asString(aExtra.originalName) ?? safeName;
      const fm: Record<string, unknown> = { ...extraFm };
      fm.name = fmName;
      if (agent.description.length > 0) fm.description = agent.description;
      else {
        fm.description = '';
        diagnostics.push(diag('warn', 'lossy', 'agents', `Agent '${agent.name}' has an empty description; Claude Code requires description`, agent.name, 'description'));
      }
      if (agent.tools !== undefined) {
        fm.tools = claudeToolsFromCanonical(agent.tools, 'agents', agent.name, diagnostics, ctx, 'tools').join(', ');
      }
      if (agent.disallowedTools !== undefined) {
        fm.disallowedTools = claudeToolsFromCanonical(agent.disallowedTools, 'agents', agent.name, diagnostics, ctx, 'disallowedTools').join(', ');
      }
      if (agent.model !== undefined) {
        fm.model = resolveModel(
          ADAPTER_ID,
          'agents',
          agent.name,
          agent.model,
          opts.modelMap,
          diagnostics,
          `Model '${agent.model}' for agent '${agent.name}' passed through verbatim; verify it is valid for Claude Code`,
        );
      }
      if (agent.mode !== undefined && agent.mode !== 'subagent') {
        diagnostics.push(
          diag('warn', 'lossy', 'agents', `Agent mode '${agent.mode}' has no Claude Code agent equivalent; omitted (custom agents are subagents)`, agent.name, 'mode'),
        );
      }
      const content = serializeFrontmatter(fm, agent.body.trim());
      filesMapPut(files, { path: `.claude/agents/${safeName}.md`, content });
    }
  }

  // ---- MCP ----------------------------------------------------------------
  if (wantKind(kinds, 'mcp')) {
    const serversOut: Record<string, unknown> = {};
    let any = false;
    // Written back with the settings below, so the servers it names stay disabled.
    const writesSettings = wantKind(kinds, 'permissions') || (wantKind(kinds, 'hooks') && bundle.hooks.length > 0);
    const disabledNames = writesSettings ? disabledServerNames(claudeExtra.settings) : [];
    for (const server of portableMcpServers(ADAPTER_ID, bundle, diagnostics, (name) => disabledNames.includes(name))) {
      reportForeignExtras(ADAPTER_ID, 'mcp', server.name, server.extra, diagnostics);
      if (server.scope === 'user') {
        diagnostics.push(
          diag('warn', 'lossy', 'mcp', `Claude Code user-scope MCP servers live in ~/.claude.json; server '${server.name}' written to .mcp.json under --out`, server.name, 'scope'),
        );
      }
      const sExtra = nativeMcpFields(ADAPTER_ID, bundle, server, diagnostics);
      const entry: Record<string, unknown> = { ...sExtra };
      if (server.transport === 'stdio') {
        if (!server.command) {
          diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no command for stdio transport; dropped`, server.name));
          continue;
        }
        entry.type = 'stdio';
        entry.command = server.command;
        if (server.args && server.args.length > 0) entry.args = server.args;
        if (server.env && Object.keys(server.env).length > 0) entry.env = server.env;
      } else {
        if (!server.url) {
          diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no url for ${server.transport} transport; dropped`, server.name));
          continue;
        }
        entry.type = server.transport;
        entry.url = server.url;
        if (server.headers && Object.keys(server.headers).length > 0) entry.headers = server.headers;
      }
      if (server.timeoutMs !== undefined) entry.timeout = server.timeoutMs;
      if (server.cwd !== undefined) {
        diagnostics.push(diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has cwd, which Claude Code .mcp.json does not support; not carried over`, server.name, 'cwd'));
      }
      if ((server.includeTools && server.includeTools.length > 0) || (server.excludeTools && server.excludeTools.length > 0)) {
        diagnostics.push(diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' uses includeTools/excludeTools, which Claude Code does not support; not carried over`, server.name, 'includeTools/excludeTools'));
      }
      serversOut[server.name] = entry;
      any = true;
    }
    if (any) {
      const content = JSON.stringify({ mcpServers: serversOut }, null, 2) + '\n';
      filesMapPut(files, { path: '.mcp.json', content, merge: 'json' });
    }
  }

  // ---- hooks + permissions (shared .claude/settings.json) ------------------
  const wantHooks = wantKind(kinds, 'hooks');
  const wantPermissions = wantKind(kinds, 'permissions');

  if (wantPermissions) {
    reportForeignBundleExtras(ADAPTER_ID, bundle, diagnostics);
  }

  let hooksOut: Record<string, unknown[]> | undefined;
  if (wantHooks && bundle.hooks.length > 0) {
    const map: Record<string, unknown[]> = {};
    for (const hook of bundle.hooks) {
      reportForeignExtras(ADAPTER_ID, 'hooks', hookItemName(hook), hook.extra, diagnostics);
      const eventName = fromCanonicalEvent(ADAPTER_ID, hook.event);
      if (!eventName) {
        diagnostics.push(diag('warn', 'dropped', 'hooks', `Hook event '${hook.event}' has no Claude Code event mapping; dropped`, hookItemName(hook)));
        continue;
      }
      const hExtra = copyPlainObject(hook.extra?.[ADAPTER_ID]);
      const handler: Record<string, unknown> = { ...hExtra };
      handler.type = hook.type;
      if (hook.type === 'command') {
        if (!hook.command) {
          diagnostics.push(diag('warn', 'dropped', 'hooks', `Command hook for '${hook.event}' has no command; dropped`, hookItemName(hook)));
          continue;
        }
        handler.command = hook.command;
      } else if (hook.type === 'http') {
        if (!hook.url) {
          diagnostics.push(diag('warn', 'dropped', 'hooks', `HTTP hook for '${hook.event}' has no url; dropped`, hookItemName(hook)));
          continue;
        }
        handler.url = hook.url;
      } else if (hook.type === 'mcp_tool') {
        diagnostics.push(diag('warn', 'dropped', 'hooks', `mcp_tool hook for '${hook.event}' is not converted to Claude Code; dropped`, hookItemName(hook)));
        continue;
      } else {
        if (!hook.prompt) {
          diagnostics.push(diag('warn', 'dropped', 'hooks', `Prompt hook for '${hook.event}' has no prompt; dropped`, hookItemName(hook)));
          continue;
        }
        handler.prompt = hook.prompt;
      }
      if (hook.timeoutMs !== undefined) handler.timeout = hook.timeoutMs / 1000;
      const group: Record<string, unknown> = {};
      const matcher = resolveHookMatcher(ADAPTER_ID, bundle.source, hook, diagnostics, ctx);
      if (matcher !== undefined) group.matcher = matcher;
      group.hooks = [handler];
      const list = map[eventName] ?? [];
      list.push(group);
      map[eventName] = list;
    }
    if (Object.keys(map).length > 0) hooksOut = map;
  }

  let permsOut: Record<string, unknown> | undefined;
  const permExtra = copyPlainObject(claudeExtra.permissions);
  if (wantPermissions && (bundle.permissions !== undefined || Object.keys(permExtra).length > 0)) {
    const perms: Record<string, unknown> = { ...permExtra };
    if (bundle.permissions) {
      for (const effect of ['allow', 'ask', 'deny'] as const) {
        const mapped = planPermissionEffect(ADAPTER_ID, effect, bundle.permissions[effect], diagnostics, {
          ctx,
          roundTrip: bundle.source === ADAPTER_ID ? { keepUnknown: (_parsed, rule) => rule } : undefined,
          mapRule: (_parsed, rule) => claudeRuleFromCanonical(rule, effect, ctx, diagnostics, rule, bundle.source !== ADAPTER_ID),
          key: (mappedRule) => mappedRule,
        });
        perms[effect] = mapped;
      }
    }
    if (Object.keys(perms).length > 0) permsOut = perms;
  }

  const settingsExtra = copyPlainObject(claudeExtra.settings);
  if (hooksOut !== undefined || permsOut !== undefined || (wantPermissions && Object.keys(settingsExtra).length > 0)) {
    const settings: Record<string, unknown> = { ...settingsExtra };
    if (hooksOut !== undefined) settings.hooks = hooksOut;
    if (permsOut !== undefined) settings.permissions = permsOut;
    if (Object.keys(settings).length > 0) {
      const content = JSON.stringify(settings, null, 2) + '\n';
      filesMapPut(files, { path: '.claude/settings.json', content, merge: 'json' });
    }
  }

  return { files: [...files.values()], diagnostics };
}

// ---------------------------------------------------------------------------
// Adapter export
// ---------------------------------------------------------------------------

export const claudeCodeAdapter: Adapter = {
  id: ADAPTER_ID,
  displayName: 'Claude Code',
  status: 'active',
  supports: {
    instructions: 'full',
    rules: 'full',
    skills: 'full',
    commands: 'full',
    agents: 'partial',
    mcp: 'partial',
    hooks: 'partial',
    permissions: 'full',
  },
  async detect(root: string): Promise<boolean> {
    return (
      (await pathExists(path.join(root, 'CLAUDE.md'))) ||
      (await pathExists(path.join(root, '.claude'))) ||
      (await pathExists(path.join(root, '.mcp.json')))
    );
  },
  read,
  plan,
};

export default claudeCodeAdapter;
