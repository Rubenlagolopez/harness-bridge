/**
 * Grok (Cursor Terminal UI surface) adapter
 * (authoritative reference: docs/research-final/cursor.md).
 *
 *  - instructions: AGENTS.md + Terminal UI compatibility names
 *    (Agents.md/AGENT.md/CLAUDE.md/Claude.md/CLAUDE.local.md) root + nested
 *  - rules: .grok/rules/*.md (plain markdown, no .mdc; frontmatter stripped,
 *    every rule loaded every session -> always activation)
 *  - skills: .grok/skills/**\/SKILL.md (+ .agents/skills compatibility);
 *    TUI frontmatter fields (paths, allowed-tools no-op, metadata, license,
 *    compatibility accepted but not applied, ...)
 *  - commands: migrated to skills with disable-model-invocation: true
 *  - agents: .grok/agents/*.md (shared subagent schema)
 *  - mcp + permissions: .grok/config.toml ([mcp_servers], [permission])
 *  - hooks: .grok/hooks/*.json (PascalCase events, nested matcher/hooks
 *    groups, command/http handlers, timeout seconds, failClosed)
 */

import * as path from 'node:path';
import { stringify as stringifyToml } from 'smol-toml';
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
  mergeBundleExtra,
  normalizeMcpPart,
  permissionDropDiagnostic,
  plannedFileMap,
  planPermissionEffect,
  renderPlaceholders,
  reportForeignBundleExtras,
  reportForeignExtras,
  resolveHookMatcher,
  safeRelFile,
  setItemExtra,
  sortByName,
  sortHooks,
  toKebab,
  trimBody,
  wantKind,
} from './common.js';
import { domainOf, WEAKENED, withoutPattern } from './permission-rules.js';
import { nativeMcpFields, portableMcpServers, promoteMcpFields } from './mcp.js';
import {
  bareEnvSyntax,
  hasCursorBuiltinVar,
  plainPlaceholderCodec,
  planSurfaceAgents,
  readSurfaceAgents,
} from './cursor-shared.js';
import { registerPlaceholderCodec } from '../ir/placeholders.js';
import {
  fromCanonicalEvent,
  registerEventMap,
  toCanonicalEvent,
} from '../ir/events.js';
import {
  formatRuleString,
  parseRuleString,
  registerToolMap,
  splitMcpCanonical,
  toCanonicalMatcher,
  type ToolContext,
} from '../ir/tools.js';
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
  readJsoncIfExists,
  readTextIfExists,
  readTomlIfExists,
  walkDirs,
  walkFiles,
} from '../util/fs.js';
import type {
  Adapter,
  Agent,
  ArtifactKind,
  Bundle,
  Diagnostic,
  Hook,
  Instruction,
  McpServer,
  Permissions,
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

registerToolMap('grok', {
  toCanonical: {
    Bash: 'bash',
    bash: 'bash',
    Shell: 'bash',
    shell: 'bash',
    Read: 'read',
    read: 'read',
    Edit: 'edit',
    edit: 'edit',
    Write: 'write',
    write: 'write',
    Grep: 'grep',
    grep: 'grep',
    Glob: 'glob',
    glob: 'glob',
    WebFetch: 'webfetch',
    webfetch: 'webfetch',
    WebSearch: 'websearch',
    websearch: 'websearch',
    Task: 'task',
    task: 'task',
    TodoWrite: 'todo',
    todo: 'todo',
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
    task: 'Task',
    todo: 'TodoWrite',
  },
  mcp: {
    toCanonical(raw: string, ctx?: ToolContext): string | undefined {
      const servers = [...(ctx?.mcpServers ?? [])].sort((a, b) => b.length - a.length);
      for (const server of servers) {
        if (raw.startsWith(`${server}__`) && raw.length > server.length + 2) {
          return `mcp:${server}:${raw.slice(server.length + 2)}`;
        }
      }
      const idx = raw.indexOf('__');
      if (idx > 0 && idx < raw.length - 2) return `mcp:${raw.slice(0, idx)}:${raw.slice(idx + 2)}`;
      return undefined;
    },
    fromCanonical(server: string, tool: string): string {
      return `${normalizeMcpPart(server)}__${tool}`;
    },
  },
});

registerEventMap(
  'grok',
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
  },
  {
    // docs/research-final/cursor.md:491 shows the Terminal UI PreToolUse
    // schema with a `matcher` (e.g. "Bash"); no matcher semantics are
    // documented for lifecycle events, so only tool events support matchers.
    preToolUse: 'toolName',
    postToolUse: 'toolName',
  },
);

export const grokPlaceholders = plainPlaceholderCodec('grok', 'Grok (Cursor Terminal UI)');
registerPlaceholderCodec('grok', grokPlaceholders);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ADAPTER_ID = 'grok' as const;
const CTX_EMPTY: ToolContext = {};

const UNSUPPORTED_GROK_VAR_RE = /\$\{(workspaceFolder|workspaceFolderBasename|userHome|pathSeparator)\}/;

function transformGrokValue(
  value: string,
  serverName: string,
  diagnostics: Diagnostic[],
  warned: Set<string>,
): string {
  const mapped = bareEnvSyntax(value);
  const m = UNSUPPORTED_GROK_VAR_RE.exec(value);
  if (m && !warned.has(m[1]!)) {
    warned.add(m[1]!);
    diagnostics.push(
      diag(
        'warn',
        'lossy',
        'mcp',
        `MCP server '${serverName}' uses variable \${${m[1]}} which Grok Terminal UI config.toml does not document supporting; left as literal text`,
        serverName,
        'value',
      ),
    );
  }
  return mapped;
}

function grokVerboseRuleToCanonical(
  toolRaw: string,
  pattern: string | undefined,
  diagnostics: Diagnostic[],
): string {
  const t = toolRaw.trim().toLowerCase();
  if (t === 'mcp') {
    if (pattern !== undefined) {
      if (pattern.includes(':')) return `mcp:${pattern}`;
      const idx = pattern.indexOf('__');
      if (idx > 0 && idx < pattern.length - 2) {
        return `mcp:${pattern.slice(0, idx)}:${pattern.slice(idx + 2)}`;
      }
      diagnostics.push(
        diag(
          'warn',
          'lossy',
          'permissions',
          `Grok permission MCP pattern '${pattern}' does not use the documented <server>__<tool> form; mapped to mcp:*:${pattern}`,
          `mcp:${pattern}`,
        ),
      );
      return `mcp:*:${pattern}`;
    }
    return 'mcp:*:*';
  }
  const map: Record<string, string> = {
    any: '*',
    bash: 'bash',
    shell: 'bash',
    edit: 'edit',
    write: 'edit',
    read: 'read',
    grep: 'grep',
    webfetch: 'webfetch',
    websearch: 'websearch',
  };
  const canon = map[t];
  if (!canon) {
    const rule = formatRuleString(toolRaw, pattern);
    diagnostics.push(
      diag('warn', 'lossy', 'permissions', `Unknown Grok permission tool '${toolRaw}' in rule '${rule}' passed through`, rule),
    );
    return rule;
  }
  return formatRuleString(canon, pattern);
}

function grokCompactTokenToCanonical(
  token: string,
  diagnostics: Diagnostic[],
): string | undefined {
  const parsed = parseRuleString(token);
  const lower = parsed.tool.toLowerCase();
  if (lower === 'mcptool' || lower === 'mcp') {
    if (parsed.specifier === undefined) {
      diagnostics.push(
        diag(
          'warn',
          'lossy',
          'permissions',
          `Grok MCP permission token '${token}' has no <server>__<tool> pattern; mapped to mcp:*:*`,
          token,
        ),
      );
      return 'mcp:*:*';
    }
    const idx = parsed.specifier.indexOf('__');
    if (idx > 0 && idx < parsed.specifier.length - 2) {
      return `mcp:${parsed.specifier.slice(0, idx)}:${parsed.specifier.slice(idx + 2)}`;
    }
    diagnostics.push(
      diag(
        'warn',
        'lossy',
        'permissions',
        `Grok MCP permission token '${token}' does not use <server>__<tool>; mapped to mcp:*:${parsed.specifier}`,
        token,
      ),
    );
    return `mcp:*:${parsed.specifier}`;
  }
  const map: Record<string, string> = {
    bash: 'bash',
    shell: 'bash',
    read: 'read',
    write: 'write',
    edit: 'edit',
    grep: 'grep',
    glob: 'glob',
    webfetch: 'webfetch',
    websearch: 'websearch',
    task: 'task',
    todo: 'todo',
    any: '*',
  };
  const canon = map[lower];
  if (!canon) {
    diagnostics.push(
      diag('warn', 'lossy', 'permissions', `Unknown Grok permission token '${token}' passed through`, token),
    );
    return token;
  }
  return formatRuleString(canon, parsed.specifier);
}

function canonicalRuleToGrokCompact(
  rule: string,
  effect: 'allow' | 'ask' | 'deny',
  diagnostics: Diagnostic[],
  foreign: boolean,
): string | undefined {
  const parsed = parseRuleString(rule);
  const mcpParts = splitMcpCanonical(parsed.tool);
  if (mcpParts) {
    if (parsed.specifier !== undefined && !withoutPattern(effect, rule, 'Grok', diagnostics)) return undefined;
    return `MCPTool(${normalizeMcpPart(mcpParts.server)}__${mcpParts.tool})`;
  }
  const map: Record<string, string> = {
    read: 'Read',
    edit: 'Edit',
    bash: 'Bash',
    grep: 'Grep',
    webfetch: 'WebFetch',
    websearch: 'WebSearch',
  };
  let harnessName = map[parsed.tool];
  if (parsed.tool === 'write') {
    harnessName = 'Edit';
    diagnostics.push(
      diag(
        'warn',
        'lossy',
        'permissions',
        `Grok Terminal UI has no Write permission filter token; canonical '${rule}' mapped to 'Edit'`,
        rule,
        'tool',
      ),
    );
  }
  if (!harnessName) {
    diagnostics.push(
      permissionDropDiagnostic(
        effect,
        rule,
        `Permission rule '${rule}' has no Grok Terminal UI compact permission token for tool '${parsed.tool}'; dropped`,
      ),
    );
    return undefined;
  }
  if (foreign && parsed.tool === 'webfetch' && parsed.specifier !== undefined) {
    const pattern = domainOf(parsed.specifier) ?? parsed.specifier;
    const risk = effect === 'allow' ? '' : `; if it does not match, this ${WEAKENED}`;
    diagnostics.push(
      diag('warn', 'unverified', 'permissions', `Permission rule '${rule}' (${effect}) written as 'WebFetch(${pattern})', but Grok does not document what WebFetch patterns match${risk}`, rule),
    );
    return formatRuleString(harnessName, pattern);
  }
  return formatRuleString(harnessName, parsed.specifier);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

async function readInstructions(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const instructions: Instruction[] = [];
  if (scope === 'project') {
    const dirs = ['', ...(await walkDirs(root, {
      skipDirs: ['.grok', '.cursor', '.claude', '.agents', '.codex', '.github', 'dist', 'build', 'out', 'vendor', '.next'],
    }))];
    const names = ['AGENTS.md', 'Agents.md', 'AGENT.md', 'CLAUDE.md', 'Claude.md', 'CLAUDE.local.md'];
    for (const dir of dirs) {
      for (const fileName of names) {
        const rel = joinPath(dir, fileName);
        const text = await readTextIfExists(path.join(root, ...rel.split('/')));
        if (text === undefined) continue;
        instructions.push({
          name: kebabFromPath(rel, false),
          scope,
          sourcePath: rel,
          dir,
          body: text,
        });
      }
    }
  }
  bundle.instructions.push(...instructions);
}

async function readRules(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const rulesRoot = path.join(root, '.grok', 'rules');
  const files = (await walkFiles(rulesRoot)).filter((f) => f.toLowerCase().endsWith('.md'));
  const rules: Rule[] = [];
  for (const rel of files) {
    const name = toKebab(rel.slice(0, -'.md'.length), 'rule');
    const sourcePath = `.grok/rules/${rel}`;
    const text = (await readTextIfExists(path.join(rulesRoot, ...rel.split('/')))) ?? '';
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'rules', `Rule '${name}' has invalid frontmatter (${parsed.error}); frontmatter stripped`, name),
      );
    }
    if (Object.keys(parsed.data).length > 0) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'lossy',
          'rules',
          `Rule '${name}' has frontmatter (${Object.keys(parsed.data).join(', ')}); Grok Terminal UI strips rule frontmatter (no activation/glob fields)`,
          name,
          'frontmatter',
        ),
      );
    }
    rules.push({
      name,
      scope,
      sourcePath,
      activation: 'always',
      body: trimBody(parsed.body),
    });
  }
  bundle.rules.push(...sortByName(rules));
}

function firstParagraph(body: string): string {
  for (const block of body.split(/\n\s*\n/)) {
    const t = block.trim();
    if (t.length > 0) return t.split(/\r?\n/)[0]?.trim() ?? t;
  }
  return '';
}

async function readSkills(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const sourceDirs = [
    { abs: path.join(root, '.grok', 'skills'), label: '.grok/skills' },
    { abs: path.join(root, '.agents', 'skills'), label: '.agents/skills' },
  ];
  const seen = new Set<string>();
  const skills: Skill[] = [];
  for (const source of sourceDirs) {
    const files = await walkFiles(source.abs);
    const skillMdFiles = files.filter((f) => path.posix.basename(f) === 'SKILL.md');
    for (const rel of skillMdFiles) {
      const dirRel = path.posix.dirname(rel);
      const folderName = dirRel === '.' ? '' : path.posix.basename(dirRel);
      if (!folderName || seen.has(folderName)) continue;
      seen.add(folderName);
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
            `Skill name '${fmName}' does not match directory '${folderName}' (skills should match their parent folder)`,
            name,
            'name',
          ),
        );
      }
      const rawBody = trimBody(parsed.body);
      let description = asString(data.description);
      if (description === undefined || description.trim().length === 0) {
        description = firstParagraph(rawBody);
        if (description.length === 0) {
          bundle.diagnostics.push(
            diag('warn', 'unverified', 'skills', `Skill '${name}' has no description and the body starts empty`, name),
          );
        }
      }
      const skill: Skill = {
        name,
        scope,
        sourcePath,
        description,
        body: grokPlaceholders.toCanonical(rawBody),
        files: [],
      };
      const disable = asBoolean(data['disable-model-invocation']);
      if (disable !== undefined) skill.disableModelInvocation = disable;
      const paths = asStringList(data.paths, { split: 'comma' });
      if (paths !== undefined && paths.length > 0) skill.paths = paths;
      const metadata = asStringRecord(data.metadata);
      if (metadata !== undefined) skill.metadata = metadata;
      const license = asString(data.license);
      if (license !== undefined) skill.license = license;
      const compatibility = asString(data.compatibility);
      if (compatibility !== undefined) skill.compatibility = compatibility;
      if (data['allowed-tools'] !== undefined) {
        const tools = canonicalToolList(ADAPTER_ID, data['allowed-tools'], 'skills', name, bundle.diagnostics, CTX_EMPTY);
        if (tools !== undefined) skill.allowedTools = tools;
      }
      const mappedKeys = new Set([
        'name',
        'description',
        'disable-model-invocation',
        'paths',
        'metadata',
        'license',
        'compatibility',
        'allowed-tools',
      ]);
      const extraFm: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(data)) {
        if (!mappedKeys.has(k)) extraFm[k] = v;
      }
      const extra: Record<string, unknown> = { frontmatter: extraFm };
      if (name !== folderName) extra.dirName = folderName;
      setItemExtra(skill, ADAPTER_ID, extra);

      const prefix = dirRel === '.' ? '' : `${dirRel}/`;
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

async function readConfigToml(root: string, scope: Scope, bundle: Bundle): Promise<Record<string, unknown>> {
  const rel = '.grok/config.toml';
  const res = await readTomlIfExists(path.join(root, '.grok', 'config.toml'));
  if (!res.exists) return {};
  if (res.error) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'permissions', `${rel} is not valid TOML (${res.error}); MCP and permissions skipped`, rel),
    );
    return {};
  }
  if (!isPlainObject(res.value)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'permissions', `${rel} top-level value is not a table; skipped`, rel),
    );
    return {};
  }
  return res.value;
}

function readMcpFromConfig(config: Record<string, unknown>, scope: Scope, bundle: Bundle): void {
  const raw = config.mcp_servers;
  if (raw === undefined) return;
  if (!isPlainObject(raw)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'mcp', 'Grok config.toml "mcp_servers" is not a table; skipped', 'mcp_servers'),
    );
    return;
  }
  const servers: McpServer[] = [];
  for (const [name, entryRaw] of Object.entries(raw)) {
    if (!isPlainObject(entryRaw)) {
      bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `MCP server '${name}' is not a table; skipped`, name));
      continue;
    }
    const entry = entryRaw;
    const command = asString(entry.command);
    const url = asString(entry.url);
    let transport: McpServer['transport'];
    if (command !== undefined) transport = 'stdio';
    else if (url !== undefined) transport = 'http';
    else {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'mcp', `MCP server '${name}' has neither command nor url; skipped`, name),
      );
      continue;
    }
    const server: McpServer = { name, scope, sourcePath: '.grok/config.toml', transport };
    if (transport === 'stdio') {
      server.command = command!;
      const args = asArguments(entry.args);
      if (args !== undefined && args.length > 0) server.args = args;
      const env = asStringRecord(entry.env);
      if (env !== undefined && Object.keys(env).length > 0) server.env = env;
    } else {
      server.url = url!;
      const headers = asStringRecord(entry.headers);
      if (headers !== undefined && Object.keys(headers).length > 0) server.headers = headers;
    }
    if (typeof entry.tool_timeout_sec === 'number' && Number.isFinite(entry.tool_timeout_sec)) {
      server.timeoutMs = Math.round(entry.tool_timeout_sec * 1000);
    }
    const mappedKeys = new Set(['command', 'args', 'env', 'url', 'headers', 'tool_timeout_sec']);
    const extraEntry: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entry)) {
      if (mappedKeys.has(k)) continue;
      extraEntry[k] = v;
    }
    promoteMcpFields(ADAPTER_ID, server, extraEntry);
    setItemExtra(server, ADAPTER_ID, extraEntry);
    servers.push(server);
  }
  bundle.mcpServers.push(...sortByName(servers));
}

function readPermissionsFromConfig(config: Record<string, unknown>, bundle: Bundle): void {
  const raw = config.permission;
  if (raw === undefined) return;
  if (!isPlainObject(raw)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'permissions', 'Grok config.toml "permission" is not a table; skipped', 'permission'),
    );
    return;
  }
  const perm = raw;
  const permissions: Permissions = { allow: [], ask: [], deny: [] };
  if (perm.rules !== undefined) {
    if (!Array.isArray(perm.rules)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'permissions', 'Grok config.toml "permission.rules" is not an array; skipped', 'permission.rules'),
      );
    } else {
      for (const rawRule of perm.rules) {
        if (!isPlainObject(rawRule)) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'permissions', 'Grok permission rule is not a table; skipped', 'permission.rules'),
          );
          continue;
        }
        const action = asString(rawRule.action);
        const toolRaw = asString(rawRule.tool);
        const pattern = asString(rawRule.pattern);
        if ((action !== 'allow' && action !== 'ask' && action !== 'deny') || toolRaw === undefined) {
          bundle.diagnostics.push(
            diag(
              'warn',
              'parse-error',
              'permissions',
              'Grok permission rule needs action allow|ask|deny and tool; skipped',
              'permission.rules',
            ),
          );
          continue;
        }
        const canonical = grokVerboseRuleToCanonical(toolRaw, pattern, bundle.diagnostics);
        permissions[action].push(canonical);
      }
    }
  }
  for (const effect of ['allow', 'ask', 'deny'] as const) {
    const list = perm[effect];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'permissions', `Grok config.toml "permission.${effect}" is not an array; skipped`, `permission.${effect}`),
      );
      continue;
    }
    for (const tokenRaw of list) {
      if (typeof tokenRaw !== 'string') continue;
      const token = tokenRaw.trim();
      if (token.length === 0) continue;
      const canonical = grokCompactTokenToCanonical(token, bundle.diagnostics);
      if (canonical !== undefined) permissions[effect].push(canonical);
    }
  }
  const permExtra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(perm)) {
    if (k === 'rules' || k === 'allow' || k === 'ask' || k === 'deny') continue;
    permExtra[k] = v;
  }
  if (Object.keys(permExtra).length > 0) mergeBundleExtra(bundle, ADAPTER_ID, { permissionExtra: permExtra });
  bundle.permissions = permissions;
}

async function readHooks(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const hooksAbs = path.join(root, '.grok', 'hooks');
  const files = (await walkFiles(hooksAbs)).filter((f) => f.toLowerCase().endsWith('.json'));
  const hooks: Hook[] = [];
  for (const rel of files) {
    const sourcePath = `.grok/hooks/${rel}`;
    const res = await readJsoncIfExists(path.join(hooksAbs, ...rel.split('/')));
    if (!res.exists) continue;
    if (res.errors.length > 0) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'hooks', `${sourcePath} has JSON syntax errors (${res.errors.join('; ')}); hooks skipped`, sourcePath),
      );
      continue;
    }
    if (res.value === undefined) continue;
    if (!isPlainObject(res.value)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'hooks', `${sourcePath} top-level value is not an object; skipped`, sourcePath),
      );
      continue;
    }
    const hooksRaw = res.value.hooks;
    if (hooksRaw === undefined) continue;
    if (!isPlainObject(hooksRaw)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'hooks', `${sourcePath} "hooks" is not an object; skipped`, sourcePath),
      );
      continue;
    }
    for (const [eventRaw, groupsRaw] of Object.entries(hooksRaw)) {
      if (!Array.isArray(groupsRaw)) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'hooks', `Hooks for event '${eventRaw}' in ${sourcePath} are not an array; skipped`, eventRaw),
        );
        continue;
      }
      const canonicalEvent = toCanonicalEvent(ADAPTER_ID, eventRaw);
      for (const groupRaw of groupsRaw) {
        if (!isPlainObject(groupRaw)) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'hooks', `Hook matcher group for '${eventRaw}' in ${sourcePath} is not an object; skipped`, eventRaw),
          );
          continue;
        }
        const matcherRaw = asString(groupRaw.matcher);
        const entriesRaw = groupRaw.hooks;
        if (!Array.isArray(entriesRaw)) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'hooks', `Hook matcher group for '${eventRaw}' in ${sourcePath} has no hooks array; skipped`, eventRaw),
          );
          continue;
        }
        for (const entryRaw of entriesRaw) {
          if (!isPlainObject(entryRaw)) {
            bundle.diagnostics.push(
              diag('warn', 'parse-error', 'hooks', `Hook entry for '${eventRaw}' in ${sourcePath} is not an object; skipped`, eventRaw),
            );
            continue;
          }
          const typeRaw = asString(entryRaw.type) ?? 'command';
          if (typeRaw !== 'command' && typeRaw !== 'http') {
            bundle.diagnostics.push(
              diag(
                'warn',
                'dropped',
                'hooks',
                `Hook handler type '${typeRaw}' for event '${eventRaw}' is not supported by Grok Terminal UI hooks (only command/http); dropped`,
                canonicalEvent,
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
          if (matcherRaw !== undefined && matcherRaw.length > 0) {
            hook.matcher = toCanonicalMatcher(ADAPTER_ID, matcherRaw, CTX_EMPTY);
          }
          if (typeof entryRaw.timeout === 'number' && Number.isFinite(entryRaw.timeout)) {
            hook.timeoutMs = Math.round(entryRaw.timeout * 1000);
          }
          if (typeRaw === 'command') {
            const command = asString(entryRaw.command);
            if (command === undefined) {
              bundle.diagnostics.push(
                diag('warn', 'parse-error', 'hooks', `Command hook for event '${eventRaw}' in ${sourcePath} has no command; skipped`, eventRaw),
              );
              continue;
            }
            hook.command = command;
          } else {
            const url = asString(entryRaw.url);
            if (url === undefined) {
              bundle.diagnostics.push(
                diag('warn', 'parse-error', 'hooks', `HTTP hook for event '${eventRaw}' in ${sourcePath} has no url; skipped`, eventRaw),
              );
              continue;
            }
            hook.url = url;
          }
          const mappedKeys = new Set(['type', 'command', 'url', 'timeout']);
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
  }
  bundle.hooks.push(...sortHooks(hooks, { includeSourcePath: true }));
}

async function read(root: string, opts: { scope: Scope; kinds: ArtifactKind[] }): Promise<Bundle> {
  const bundle = createBundle(ADAPTER_ID);
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const scope = opts.scope;
  const config = await readConfigToml(root, scope, bundle);

  if (wantKind(kinds, 'instructions')) await readInstructions(root, scope, bundle);
  if (wantKind(kinds, 'rules')) await readRules(root, scope, bundle);
  if (wantKind(kinds, 'skills')) await readSkills(root, scope, bundle);
  if (wantKind(kinds, 'agents')) {
    await readSurfaceAgents(root, scope, bundle, {
      adapterId: ADAPTER_ID,
      dirRel: '.grok/agents',
      label: 'Grok (Terminal UI)',
    });
  }
  if (wantKind(kinds, 'mcp')) readMcpFromConfig(config, scope, bundle);
  if (wantKind(kinds, 'permissions')) readPermissionsFromConfig(config, bundle);
  if (wantKind(kinds, 'hooks')) await readHooks(root, scope, bundle);

  const consumed = new Set(['mcp_servers', 'permission']);
  const configExtra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config)) {
    if (consumed.has(k)) continue;
    configExtra[k] = v;
  }
  if (Object.keys(configExtra).length > 0) mergeBundleExtra(bundle, ADAPTER_ID, { config: configExtra });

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
  const grokExtra = isPlainObject(bundle.extra?.[ADAPTER_ID])
    ? (bundle.extra[ADAPTER_ID] as Record<string, unknown>)
    : {};

  // ---- instructions -------------------------------------------------------
  if (wantKind(kinds, 'instructions')) {
    const pending = new Map<string, { bodies: string[]; names: string[] }>();
    const ensure = (rel: string): { bodies: string[]; names: string[] } => {
      let p = pending.get(rel);
      if (!p) {
        p = { bodies: [], names: [] };
        pending.set(rel, p);
      }
      return p;
    };
    for (const ins of bundle.instructions) {
      reportForeignExtras(ADAPTER_ID, 'instructions', ins.name, ins.extra, diagnostics, ['file']);
      if (ins.scope === 'user') {
        diagnostics.push(
          diag(
            'warn',
            'unverified',
            'instructions',
            `Grok Terminal UI has no documented user-global AGENTS.md; instruction '${ins.name}' written to AGENTS.md under --out`,
            ins.name,
          ),
        );
      }
      const rel = joinPath(ins.dir, 'AGENTS.md');
      const p = ensure(rel);
      p.bodies.push(ins.body);
      p.names.push(ins.name);
    }
    for (const [rel, p] of pending) {
      if (p.bodies.length > 1) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'instructions',
            `Multiple instructions (${p.names.join(', ')}) merged into ${rel}; Grok Terminal UI has one AGENTS.md per directory`,
            rel,
          ),
        );
      }
      let content: string;
      if (p.bodies.length === 1) {
        content = p.bodies[0] ?? '';
      } else {
        const parts = p.bodies.map((b) => b.trim()).filter((b) => b.length > 0);
        content = parts.length > 0 ? parts.join('\n\n') + '\n' : '';
      }
      filesMapPut(files, { path: rel, content });
    }
  }

  // ---- rules --------------------------------------------------------------
  if (wantKind(kinds, 'rules')) {
    for (const rule of bundle.rules) {
      reportForeignExtras(ADAPTER_ID, 'rules', rule.name, rule.extra, diagnostics);
      const safeName = toKebab(rule.name, 'rule');
      if (safeName !== rule.name) {
        diagnostics.push(diag('warn', 'lossy', 'rules', `Rule name '${rule.name}' normalized to '${safeName}' for Grok rule path`, rule.name, 'name'));
      }
      let bodyOut = rule.body.trim();
      if (rule.activation === 'glob' && rule.globs && rule.globs.length > 0) {
        const scopeLine = `Applies to files matching ${rule.globs.map((g) => `\`${g}\``).join(', ')}.`;
        bodyOut = bodyOut.length > 0 ? `${scopeLine}\n\n${bodyOut}` : scopeLine;
        diagnostics.push(
          diag(
            'warn',
            'approximated',
            'rules',
            `Rule '${rule.name}' has glob activation; Grok Terminal UI loads every .grok/rules/*.md every session (no globs/alwaysApply), so the glob scope is stated in prose`,
            rule.name,
            'activation',
          ),
        );
        if (rule.description !== undefined && rule.description.length > 0) {
          diagnostics.push(
            diag('warn', 'lossy', 'rules', `Rule description '${rule.description}' cannot be stored in Grok Terminal UI rules; not carried over`, rule.name, 'description'),
          );
        }
      } else if (rule.activation === 'model') {
        diagnostics.push(
          diag(
            'warn',
            'approximated',
            'rules',
            `Rule '${rule.name}' uses description-driven activation; Grok Terminal UI loads all .grok/rules/*.md every session`,
            rule.name,
            'activation',
          ),
        );
        if (rule.description !== undefined && rule.description.length > 0) {
          diagnostics.push(
            diag('warn', 'lossy', 'rules', `Rule description '${rule.description}' cannot be stored in Grok Terminal UI rules; not carried over`, rule.name, 'description'),
          );
        }
      } else if (rule.activation === 'manual') {
        diagnostics.push(
          diag(
            'warn',
            'approximated',
            'rules',
            `Rule '${rule.name}' is manual-only; Grok Terminal UI loads all .grok/rules/*.md every session`,
            rule.name,
            'activation',
          ),
        );
        if (rule.description !== undefined && rule.description.length > 0) {
          diagnostics.push(
            diag('warn', 'lossy', 'rules', `Rule description '${rule.description}' cannot be stored in Grok Terminal UI rules; not carried over`, rule.name, 'description'),
          );
        }
      } else if (rule.description !== undefined && rule.description.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'rules', `Rule description '${rule.description}' cannot be stored in Grok Terminal UI rules; not carried over`, rule.name, 'description'),
        );
      }
      const content = bodyOut.length > 0 ? bodyOut + '\n' : '';
      filesMapPut(files, { path: `.grok/rules/${safeName}.md`, content });
    }
  }

  // ---- skills -------------------------------------------------------------
  if (wantKind(kinds, 'skills')) {
    for (const skill of bundle.skills) {
      reportForeignExtras(ADAPTER_ID, 'skills', skill.name, skill.extra, diagnostics, ['dirName']);
      const sExtra = isPlainObject(skill.extra?.[ADAPTER_ID]) ? skill.extra[ADAPTER_ID] : {};
      const extraFm = copyPlainObject(sExtra.frontmatter);
      let folder = toKebab(skill.name, 'skill');
      if (folder !== skill.name && typeof sExtra.dirName !== 'string') {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill name '${skill.name}' normalized to '${folder}' for Grok skill directory`, skill.name, 'name'),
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
          diag('warn', 'lossy', 'skills', `Skill '${skill.name}' has an empty description`, skill.name, 'description'),
        );
      }
      if (skill.paths !== undefined && skill.paths.length > 0) fm.paths = skill.paths;
      else delete fm.paths;
      if (skill.disableModelInvocation !== undefined) fm['disable-model-invocation'] = skill.disableModelInvocation;
      else delete fm['disable-model-invocation'];
      if (skill.metadata !== undefined) fm.metadata = skill.metadata;
      else delete fm.metadata;
      if (skill.allowedTools !== undefined) {
        fm['allowed-tools'] = harnessToolList(ADAPTER_ID, skill.allowedTools, 'skills', skill.name, diagnostics, ctx, 'allowedTools');
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'skills',
            `Grok Terminal UI accepts allowed-tools but does not grant or restrict tools; written as a no-op field for '${skill.name}'`,
            skill.name,
            'allowedTools',
          ),
        );
      } else {
        delete fm['allowed-tools'];
      }
      if (skill.license !== undefined) {
        fm.license = skill.license;
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'skills',
            `Grok Terminal UI accepts license but does not apply it; written as a no-op field for '${skill.name}'`,
            skill.name,
            'license',
          ),
        );
      } else {
        delete fm.license;
      }
      if (skill.compatibility !== undefined) {
        fm.compatibility = skill.compatibility;
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'skills',
            `Grok Terminal UI accepts compatibility but does not apply it; written as a no-op field for '${skill.name}'`,
            skill.name,
            'compatibility',
          ),
        );
      } else {
        delete fm.compatibility;
      }
      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, grokPlaceholders, 'skills', skill, diagnostics);
      const content = serializeFrontmatter(fm, bodyText.trim());
      filesMapPut(files, { path: `.grok/skills/${folder}/SKILL.md`, content });
      for (const f of skill.files) {
        if (!safeRelFile(f.path)) {
          diagnostics.push(
            diag('warn', 'lossy', 'skills', `Supporting file '${f.path}' has an unsafe path and is not carried over`, skill.name, 'files'),
          );
          continue;
        }
        filesMapPut(files, { path: `.grok/skills/${folder}/${f.path}`, content: f.content });
      }
    }
  }

  // ---- commands fallback: -> skills ----------------------------------------
  if (wantKind(kinds, 'commands')) {
    for (const cmd of bundle.commands) {
      reportForeignExtras(ADAPTER_ID, 'commands', cmd.name, cmd.extra, diagnostics);
      const safeName = toKebab(cmd.name, 'command');
      if (safeName !== cmd.name) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command name '${cmd.name}' normalized to '${safeName}' for Grok skill directory`, cmd.name, 'name'),
        );
      }
      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, grokPlaceholders, 'commands', cmd, diagnostics);
      const description =
        cmd.description && cmd.description.trim().length > 0
          ? cmd.description
          : firstNonEmptyLine(bodyText) || `Converted command '${cmd.name}'`;
      const fm: Record<string, unknown> = {
        name: safeName,
        description,
        'disable-model-invocation': true,
      };
      if (cmd.argumentHint !== undefined && cmd.argumentHint.length > 0) {
        fm['argument-hint'] = cmd.argumentHint;
      }
      if (cmd.model !== undefined) {
        diagnostics.push(
          diag('warn', 'model', 'commands', `Model '${cmd.model}' for command '${cmd.name}' has no Grok Terminal UI command equivalent; dropped`, cmd.name),
        );
      }
      if (cmd.agent !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command agent '${cmd.agent}' is not representable in a Grok skill; not carried over`, cmd.name, 'agent'),
        );
      }
      if (cmd.allowedTools !== undefined && cmd.allowedTools.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'commands',
            `Command allowedTools (${cmd.allowedTools.join(', ')}) are not supported on converted Grok skills; not carried over`,
            cmd.name,
            'allowedTools',
          ),
        );
      }
      const target = `.grok/skills/${safeName}/SKILL.md`;
      if (files.has(target)) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'commands',
            `Command '${cmd.name}' converted to a skill at ${target}, which was already planned by another artifact and was not overwritten`,
            cmd.name,
          ),
        );
        continue;
      }
      filesMapPut(files, { path: target, content: serializeFrontmatter(fm, bodyText.trim()) });
      diagnostics.push(
        diag(
          'warn',
          'approximated',
          'commands',
          `Command '${cmd.name}' converted to a Grok Terminal UI skill at ${target} with disable-model-invocation: true`,
          cmd.name,
        ),
      );
    }
  }

  // ---- agents -------------------------------------------------------------
  if (wantKind(kinds, 'agents')) {
    planSurfaceAgents(bundle, files, diagnostics, {
      adapterId: ADAPTER_ID,
      dirRel: '.grok/agents',
      label: 'Grok (Terminal UI)',
    }, opts.modelMap);
  }

  // ---- config.toml: MCP + permissions (+ preserved config tables) ---------
  const configOut: Record<string, unknown> = { ...copyPlainObject(grokExtra.config) };
  if (wantKind(kinds, 'permissions')) {
    reportForeignBundleExtras(ADAPTER_ID, bundle, diagnostics);
  }

  if (wantKind(kinds, 'mcp') && bundle.mcpServers.length > 0) {
    const serversOut: Record<string, unknown> = {};
    let any = false;
    for (const server of portableMcpServers(ADAPTER_ID, bundle, diagnostics)) {
      reportForeignExtras(ADAPTER_ID, 'mcp', server.name, server.extra, diagnostics);
      const sExtra = nativeMcpFields(ADAPTER_ID, bundle, server, diagnostics);
      const entry: Record<string, unknown> = { ...sExtra };
      const warnedVars = new Set<string>();
      const tf = (value: string): string => transformGrokValue(value, server.name, diagnostics, warnedVars);
      if (server.transport === 'stdio') {
        if (!server.command) {
          diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no command for stdio transport; dropped`, server.name));
          continue;
        }
        entry.command = tf(server.command);
        if (server.args && server.args.length > 0) entry.args = server.args.map(tf);
        if (server.env && Object.keys(server.env).length > 0) {
          const mapped: Record<string, string> = {};
          for (const [k, v] of Object.entries(server.env)) mapped[k] = tf(v);
          entry.env = mapped;
        }
      } else {
        if (!server.url) {
          diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no url for ${server.transport} transport; dropped`, server.name));
          continue;
        }
        if (server.transport === 'sse') {
          diagnostics.push(
            diag(
              'warn',
              'lossy',
              'mcp',
              `MCP server '${server.name}' uses SSE transport; Grok config.toml url entries are Streamable HTTP — transport approximated as HTTP`,
              server.name,
              'transport',
            ),
          );
        }
        entry.url = tf(server.url);
        if (server.headers && Object.keys(server.headers).length > 0) {
          const mapped: Record<string, string> = {};
          for (const [k, v] of Object.entries(server.headers)) mapped[k] = tf(v);
          entry.headers = mapped;
        }
        if (server.env && Object.keys(server.env).length > 0) {
          diagnostics.push(
            diag('warn', 'lossy', 'mcp', `Remote MCP server '${server.name}' has env, which Grok config.toml mcp_servers only supports on stdio servers; not carried over`, server.name, 'env'),
          );
        }
      }
      if (server.timeoutMs !== undefined) entry.tool_timeout_sec = server.timeoutMs / 1000;
      if (server.cwd !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has cwd, which Grok config.toml mcp_servers does not document; not carried over`, server.name, 'cwd'),
        );
      }
      if ((server.includeTools && server.includeTools.length > 0) || (server.excludeTools && server.excludeTools.length > 0)) {
        diagnostics.push(
          diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' uses includeTools/excludeTools, which Grok config.toml does not support; not carried over`, server.name, 'includeTools/excludeTools'),
        );
      }
      const allText = [
        server.command ?? '',
        ...(server.args ?? []),
        ...Object.values(server.env ?? {}),
        server.url ?? '',
        ...Object.values(server.headers ?? {}),
      ];
      if (allText.some((v) => hasCursorBuiltinVar(v))) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'mcp',
            `MCP server '${server.name}' uses Cursor variable syntax (\${workspaceFolder}/\${userHome}) that Grok config.toml does not document supporting; left as literal text`,
            server.name,
            'value',
          ),
        );
      }
      serversOut[server.name] = entry;
      any = true;
    }
    if (any) configOut.mcp_servers = serversOut;
  }

  if (wantKind(kinds, 'permissions')) {
    const permOut: Record<string, unknown> = { ...copyPlainObject(grokExtra.permissionExtra) };
    if (bundle.permissions !== undefined) {
      for (const effect of ['allow', 'ask', 'deny'] as const) {
        const tokens = planPermissionEffect(ADAPTER_ID, effect, bundle.permissions[effect], diagnostics, {
          ctx,
          roundTrip: bundle.source === ADAPTER_ID ? { keepUnknown: (_parsed, rule) => rule } : undefined,
          mapRule: (_parsed, rule) => canonicalRuleToGrokCompact(rule, effect, diagnostics, bundle.source !== ADAPTER_ID),
          key: (token) => token,
        });
        if (tokens.length > 0) permOut[effect] = tokens;
      }
    }
    if (Object.keys(permOut).length > 0) configOut.permission = permOut;
  }

  if (Object.keys(configOut).length > 0) {
    let content = stringifyToml(configOut);
    if (!content.endsWith('\n')) content += '\n';
    filesMapPut(files, { path: '.grok/config.toml', content, merge: 'toml' });
  }

  // ---- hooks --------------------------------------------------------------
  if (wantKind(kinds, 'hooks')) {
    const groups = new Map<string, Record<string, unknown[]>>();
    const ensureGroup = (rel: string): Record<string, unknown[]> => {
      let g = groups.get(rel);
      if (!g) {
        g = {};
        groups.set(rel, g);
      }
      return g;
    };
    for (const hook of bundle.hooks) {
      reportForeignExtras(ADAPTER_ID, 'hooks', hookItemName(hook), hook.extra, diagnostics, ['file']);
      const hExtra = isPlainObject(hook.extra?.[ADAPTER_ID]) ? hook.extra[ADAPTER_ID] : {};
      const hint = asString(hExtra.file);
      const rel = hint && safeRelFile(hint) ? hint : '.grok/hooks/hooks.json';
      const eventName = fromCanonicalEvent(ADAPTER_ID, hook.event);
      if (!eventName) {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'hooks',
            `Hook for event '${hook.event}' has no Grok Terminal UI hook event mapping; dropped`,
            hookItemName(hook),
          ),
        );
        continue;
      }
      if (hook.type === 'prompt') {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'hooks',
            `Prompt hook for event '${hook.event}' is not supported by Grok Terminal UI hooks (only command/http); dropped`,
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
      } else {
        if (!hook.url) {
          diagnostics.push(
            diag('warn', 'dropped', 'hooks', `HTTP hook for event '${hook.event}' has no url; dropped`, hookItemName(hook)),
          );
          continue;
        }
        entry.url = hook.url;
      }
      if (hook.timeoutMs !== undefined) entry.timeout = hook.timeoutMs / 1000;
      const group: Record<string, unknown> = {};
      const matcher = resolveHookMatcher(ADAPTER_ID, bundle.source, hook, diagnostics, ctx);
      if (matcher !== undefined) group.matcher = matcher;
      group.hooks = [entry];
      const events = ensureGroup(rel);
      const list = events[eventName] ?? [];
      list.push(group);
      events[eventName] = list;
    }
    for (const [rel, events] of groups) {
      if (Object.keys(events).length === 0) continue;
      filesMapPut(files, {
        path: rel,
        content: JSON.stringify({ hooks: events }, null, 2) + '\n',
        merge: 'json',
      });
    }
  }

  return { files: [...files.values()], diagnostics };
}

// ---------------------------------------------------------------------------
// Adapter export
// ---------------------------------------------------------------------------

export const grokAdapter: Adapter = {
  id: ADAPTER_ID,
  displayName: 'Grok (Cursor Terminal UI)',
  status: 'active',
  supports: {
    instructions: 'full',
    rules: 'partial',
    skills: 'partial',
    commands: 'none',
    agents: 'partial',
    mcp: 'partial',
    hooks: 'partial',
    permissions: 'partial',
  },
  async detect(root: string): Promise<boolean> {
    return pathExists(path.join(root, '.grok'));
  },
  read,
  plan,
};

export default grokAdapter;
