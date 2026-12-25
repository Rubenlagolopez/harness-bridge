/**
 * Cursor (now branded "Grok Build", Agents Window surface) adapter
 * (authoritative reference: docs/research-final/cursor.md).
 *
 *  - instructions: AGENTS.md root + nested (CLAUDE.md read as input too);
 *    legacy .cursorrules read as always-on input only (never emitted)
 *  - rules: .cursor/rules/**\/*.mdc with description/globs/alwaysApply -> the
 *    four activation modes; legacy .cursor/rules/<name>/RULE.md read as input
 *    only (unverified legacy format)
 *  - skills: .cursor/skills/**\/SKILL.md (+ compatible .agents/.claude/.codex
 *    skills reads); `paths`/`icon`/`color` preserved in extra frontmatter
 *  - commands: migrated to skills with disable-model-invocation: true
 *  - agents: .cursor/agents/*.md (name, description, model, readonly,
 *    is_background; no tools allowlist)
 *  - mcp: .cursor/mcp.json (`mcpServers`, env/headers/auth/envFile)
 *  - hooks: .cursor/hooks.json (version 1, camelCase events, command/prompt)
 *  - permissions: .cursor/permissions.json (JSONC; mcpAllowlist,
 *    terminalAllowlist, autoRun; no ask/deny lists)
 */

import * as path from 'node:path';
import {
  ALL_KINDS,
  copyPlainObject,
  createBundle,
  diag,
  filesMapPut,
  firstNonEmptyLine,
  hookItemName,
  isPlainObject,
  joinPath,
  kebabFromPath,
  mergeBundleExtra,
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
  stripUndefinedDeep,
  toKebab,
  trimBody,
  wantKind,
  readHookMatcher,
} from './common.js';
import { commandPattern, widened } from './permission-rules.js';
import { nativeMcpFields, portableMcpServers, promoteMcpFields } from './mcp.js';
import {
  cursorEnvSyntax,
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
  registerMatcherMap,
  registerToolMap,
  splitMcpCanonical,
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

registerToolMap('cursor', {
  toCanonical: {
    Read: 'read',
    read: 'read',
    Shell: 'bash',
    shell: 'bash',
    Bash: 'bash',
    bash: 'bash',
    Write: 'write',
    write: 'write',
    Edit: 'edit',
    edit: 'edit',
    Delete: 'edit',
    Grep: 'grep',
    grep: 'grep',
    Glob: 'glob',
    glob: 'glob',
    Task: 'task',
    task: 'task',
    WebFetch: 'webfetch',
    web_fetch: 'webfetch',
    WebSearch: 'websearch',
    web_search: 'websearch',
  },
  fromCanonical: {
    read: 'Read',
    write: 'Write',
    edit: 'Write',
    bash: 'Shell',
    grep: 'Grep',
    glob: 'Glob',
    task: 'Task',
    webfetch: 'WebFetch',
    websearch: 'WebSearch',
  },
  mcp: {
    toCanonical(raw: string): string | undefined {
      if (raw.startsWith('MCP:')) {
        const rest = raw.slice(4);
        const idx = rest.indexOf(':');
        if (idx > 0) return `mcp:${rest.slice(0, idx)}:${rest.slice(idx + 1)}`;
        if (rest.length > 0) return `mcp:*:${rest}`;
        return undefined;
      }
      const idx = raw.indexOf(':');
      if (idx <= 0 || idx === raw.length - 1) return undefined;
      return `mcp:${raw.slice(0, idx)}:${raw.slice(idx + 1)}`;
    },
    fromCanonical(server: string, tool: string): string {
      return `${server}:${tool}`;
    },
  },
});

// Hook matchers name an MCP tool without its server (cursor.md:457).
registerMatcherMap('cursor', { toCanonical: {}, fromCanonical: {}, mcpFromCanonical: (_server, tool) => `MCP:${tool}` });

registerEventMap(
  'cursor',
  {
    sessionStart: 'sessionStart',
    sessionEnd: 'sessionEnd',
    userPromptSubmit: 'beforeSubmitPrompt',
    preToolUse: 'preToolUse',
    postToolUse: 'postToolUse',
    stop: 'stop',
    subagentStart: 'subagentStart',
    subagentStop: 'subagentStop',
    preCompact: 'preCompact',
    fileSave: 'afterFileEdit',
  },
  {
    // docs/research-final/cursor.md:457: tool events by tool type,
    // subagentStart/subagentStop by subagent type, afterFileEdit→Write.
    // No matcher semantics are documented for sessionStart, sessionEnd,
    // beforeSubmitPrompt, stop or preCompact.
    preToolUse: 'toolName',
    postToolUse: 'toolName',
    fileSave: 'fileEditTool',
    subagentStart: 'agentType',
    subagentStop: 'agentType',
  },
);

export const cursorPlaceholders = plainPlaceholderCodec('cursor', 'Cursor');
registerPlaceholderCodec('cursor', cursorPlaceholders);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ADAPTER_ID = 'cursor' as const;
const CTX_EMPTY: ToolContext = {};

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

async function readInstructions(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const instructions: Instruction[] = [];
  if (scope === 'project') {
    const dirs = ['', ...(await walkDirs(root, {
      skipDirs: ['.cursor', '.claude', '.agents', '.codex', '.grok', '.github', 'dist', 'build', 'out', 'vendor', '.next'],
    }))];
    for (const dir of dirs) {
      const rel = joinPath(dir, 'AGENTS.md');
      const text = await readTextIfExists(path.join(root, ...rel.split('/')));
      if (text !== undefined) {
        instructions.push({
          name: kebabFromPath(rel, false),
          scope,
          sourcePath: rel,
          dir,
          body: text,
        });
      }
    }
    const claudeText = await readTextIfExists(path.join(root, 'CLAUDE.md'));
    if (claudeText !== undefined) {
      instructions.push({
        name: kebabFromPath('CLAUDE.md', false),
        scope,
        sourcePath: 'CLAUDE.md',
        dir: '',
        body: claudeText,
      });
    }
    const legacy = await readTextIfExists(path.join(root, '.cursorrules'));
    if (legacy !== undefined) {
      instructions.push({
        name: kebabFromPath('.cursorrules', false),
        scope,
        sourcePath: '.cursorrules',
        dir: '',
        body: legacy,
      });
      bundle.diagnostics.push(
        diag(
          'warn',
          'lossy',
          'instructions',
          'Legacy .cursorrules was read as always-on project instructions; migrate to .cursor/rules/*.mdc (harness-bridge never emits .cursorrules)',
          'cursorrules',
        ),
      );
    }
  }
  bundle.instructions.push(...instructions);
}

async function readRules(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const rulesRoot = path.join(root, '.cursor', 'rules');
  const files = await walkFiles(rulesRoot);
  const rules: Rule[] = [];
  for (const rel of files) {
    const lower = rel.toLowerCase();
    let isMdc = lower.endsWith('.mdc');
    let isLegacyRuleMd = path.posix.basename(rel) === 'RULE.md';
    if (!isMdc && !isLegacyRuleMd) continue;
    let name: string;
    if (isMdc) {
      name = toKebab(rel.slice(0, -'.mdc'.length), 'rule');
    } else {
      const dir = path.posix.dirname(rel);
      name = toKebab(dir === '.' ? 'rule' : dir, 'rule');
    }
    const sourcePath = `.cursor/rules/${rel}`;
    const text = (await readTextIfExists(path.join(rulesRoot, ...rel.split('/')))) ?? '';
    if (isLegacyRuleMd) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'unverified',
          'rules',
          `Rule '${name}' uses the legacy folder RULE.md format; read with the same frontmatter schema as .mdc (current Cursor support is unverified)`,
          name,
        ),
      );
    }
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'rules', `Rule '${name}' has invalid frontmatter (${parsed.error}); treated as manual`, name),
      );
    }
    const data = parsed.data;
    const rawDesc = asString(data.description);
    const description = rawDesc !== undefined && rawDesc.trim().length > 0 ? rawDesc : undefined;
    const globsRaw = data.globs !== undefined ? asStringList(data.globs, { split: 'comma' }) : undefined;
    const globs = globsRaw && globsRaw.length > 0 ? globsRaw : undefined;
    const alwaysApply = asBoolean(data.alwaysApply) === true;
    let activation: Rule['activation'];
    if (alwaysApply) {
      activation = 'always';
      if (globs) {
        bundle.diagnostics.push(
          diag('warn', 'lossy', 'rules', `Rule '${name}' has globs but alwaysApply:true (Cursor ignores globs when alwaysApply is true); globs not carried over`, name, 'globs'),
        );
      }
    } else if (globs) activation = 'glob';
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
    if (activation === 'glob' && globs) rule.globs = globs;
    const extraFm: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (k === 'description' || k === 'globs' || k === 'alwaysApply') continue;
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
          { abs: path.join(root, '.cursor', 'skills'), label: '.cursor/skills' },
          { abs: path.join(root, '.agents', 'skills'), label: '.agents/skills' },
          { abs: path.join(root, '.claude', 'skills'), label: '.claude/skills' },
          { abs: path.join(root, '.codex', 'skills'), label: '.codex/skills' },
        ]
      : [
          { abs: path.join(root, '.cursor', 'skills'), label: '.cursor/skills' },
          { abs: path.join(root, '.agents', 'skills'), label: '.agents/skills' },
          { abs: path.join(root, '.claude', 'skills'), label: '.claude/skills' },
          { abs: path.join(root, '.codex', 'skills'), label: '.codex/skills' },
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
            `Skill name '${fmName}' does not match directory '${folderName}' (Cursor requires name == parent folder)`,
            name,
            'name',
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
        body: cursorPlaceholders.toCanonical(trimBody(parsed.body)),
        files: [],
      };
      const disable = asBoolean(data['disable-model-invocation']);
      if (disable !== undefined) skill.disableModelInvocation = disable;
      const paths = asStringList(data.paths, { split: 'comma' });
      if (paths !== undefined && paths.length > 0) skill.paths = paths;
      const metadata = asStringRecord(data.metadata);
      if (metadata !== undefined) skill.metadata = metadata;
      const mappedKeys = new Set(['name', 'description', 'disable-model-invocation', 'paths', 'metadata']);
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

async function readMcp(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const rel = '.cursor/mcp.json';
  const abs = path.join(root, '.cursor', 'mcp.json');
  const res = await readJsoncIfExists(abs);
  if (!res.exists) return;
  if (res.errors.length > 0) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'mcp', `${rel} has JSON syntax errors (${res.errors.join('; ')}); parsed best-effort`, rel),
    );
  }
  if (res.value === undefined) return;
  if (!isPlainObject(res.value)) {
    bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `${rel} top-level value is not an object; skipped`, rel));
    return;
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
      bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `MCP server '${name}' is not an object; skipped`, name));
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
    const server: McpServer = { name, scope, sourcePath: rel, transport };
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
    const mappedKeys = new Set(['command', 'args', 'env', 'url', 'headers']);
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

async function readHooks(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const rel = '.cursor/hooks.json';
  const abs = path.join(root, '.cursor', 'hooks.json');
  const res = await readJsoncIfExists(abs);
  if (!res.exists) return;
  if (res.errors.length > 0) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'hooks', `${rel} has JSON syntax errors (${res.errors.join('; ')}); hooks skipped`, rel),
    );
    return;
  }
  if (res.value === undefined) return;
  if (!isPlainObject(res.value)) {
    bundle.diagnostics.push(diag('warn', 'parse-error', 'hooks', `${rel} top-level value is not an object; skipped`, rel));
    return;
  }
  const fileObj = res.value;
  if (fileObj.version !== 1) {
    bundle.diagnostics.push(
      diag(
        'warn',
        'parse-error',
        'hooks',
        `${rel} has unsupported or missing hooks schema version '${String(fileObj.version ?? '')}' (expected 1); hooks skipped`,
        rel,
      ),
    );
    return;
  }
  const hooksRaw = fileObj.hooks;
  if (hooksRaw === undefined) return;
  if (!isPlainObject(hooksRaw)) {
    bundle.diagnostics.push(diag('warn', 'parse-error', 'hooks', `${rel} "hooks" is not an object; skipped`, rel));
    return;
  }
  const hooks: Hook[] = [];
  for (const [eventRaw, entriesRaw] of Object.entries(hooksRaw)) {
    if (!Array.isArray(entriesRaw)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'hooks', `Hooks for event '${eventRaw}' in ${rel} are not an array; skipped`, eventRaw),
      );
      continue;
    }
    const canonicalEvent = toCanonicalEvent(ADAPTER_ID, eventRaw);
    for (const entryRaw of entriesRaw) {
      if (!isPlainObject(entryRaw)) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'hooks', `Hook entry for event '${eventRaw}' in ${rel} is not an object; skipped`, eventRaw),
        );
        continue;
      }
      const typeRaw = asString(entryRaw.type) ?? 'command';
      if (typeRaw !== 'command' && typeRaw !== 'prompt') {
        bundle.diagnostics.push(
          diag(
            'warn',
            'dropped',
            'hooks',
            `Hook handler type '${typeRaw}' for event '${eventRaw}' is not supported by Cursor hooks.json (only command/prompt); dropped`,
            eventRaw,
          ),
        );
        continue;
      }
      const hook: Hook = {
        event: canonicalEvent,
        type: typeRaw,
        scope,
        sourcePath: rel,
      };
      const matcher = asString(entryRaw.matcher);
      if (matcher !== undefined && matcher.length > 0) {
        hook.matcher = readHookMatcher(ADAPTER_ID, hook.event, matcher, CTX_EMPTY);
      }
      if (typeof entryRaw.timeout === 'number' && Number.isFinite(entryRaw.timeout)) {
        hook.timeoutMs = Math.round(entryRaw.timeout * 1000);
      }
      if (typeRaw === 'command') {
        const command = asString(entryRaw.command);
        if (command === undefined) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'hooks', `Command hook for event '${eventRaw}' in ${rel} has no command; skipped`, eventRaw),
          );
          continue;
        }
        hook.command = command;
      } else {
        const prompt = asString(entryRaw.prompt);
        if (prompt === undefined) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'hooks', `Prompt hook for event '${eventRaw}' in ${rel} has no prompt; skipped`, eventRaw),
          );
          continue;
        }
        hook.prompt = prompt;
      }
      const mappedKeys = new Set(['command', 'type', 'prompt', 'timeout', 'matcher']);
      const extraEntry: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(entryRaw)) {
        if (mappedKeys.has(k)) continue;
        extraEntry[k] = v;
      }
      setItemExtra(hook, ADAPTER_ID, extraEntry);
      hooks.push(hook);
    }
  }
  bundle.hooks.push(...sortHooks(hooks, { includeSourcePath: false }));
}

async function readPermissions(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const rel = '.cursor/permissions.json';
  const abs = path.join(root, '.cursor', 'permissions.json');
  const res = await readJsoncIfExists(abs);
  if (!res.exists) return;
  if (res.errors.length > 0) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'permissions', `${rel} has JSONC syntax errors (${res.errors.join('; ')}); skipped`, rel),
    );
    return;
  }
  if (res.value === undefined) return;
  if (!isPlainObject(res.value)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'permissions', `${rel} top-level value is not an object; skipped`, rel),
    );
    return;
  }
  const value = res.value;
  const permissions: Permissions = { allow: [], ask: [], deny: [] };
  const mappedKeys = new Set(['mcpAllowlist', 'terminalAllowlist', 'autoRun']);
  const extra: Record<string, unknown> = {};
  if (value.mcpAllowlist !== undefined) {
    if (!Array.isArray(value.mcpAllowlist)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'permissions', `${rel} "mcpAllowlist" is not an array; skipped`, rel),
      );
    } else {
      for (const rawEntry of value.mcpAllowlist) {
        if (typeof rawEntry !== 'string') continue;
        const entry = rawEntry.trim();
        if (entry.length === 0) continue;
        const idx = entry.indexOf(':');
        if (idx <= 0 || idx === entry.length - 1) {
          bundle.diagnostics.push(
            diag('warn', 'dropped', 'permissions', `Cursor mcpAllowlist entry '${entry}' has no ':' and is ignored by Cursor; dropped`, entry),
          );
          continue;
        }
        permissions.allow.push(`mcp:${entry.slice(0, idx)}:${entry.slice(idx + 1)}`);
      }
    }
  }
  if (value.terminalAllowlist !== undefined) {
    if (!Array.isArray(value.terminalAllowlist)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'permissions', `${rel} "terminalAllowlist" is not an array; skipped`, rel),
      );
    } else {
      for (const rawEntry of value.terminalAllowlist) {
        if (typeof rawEntry !== 'string') continue;
        const entry = rawEntry.trim();
        if (entry.length === 0) continue;
        permissions.allow.push(`bash(${entry})`);
      }
    }
  }
  if (value.autoRun !== undefined) {
    if (!isPlainObject(value.autoRun)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'permissions', `${rel} "autoRun" is not an object; skipped`, rel),
      );
    } else {
      extra.autoRun = stripUndefinedDeep(value.autoRun);
    }
  }
  const permissionsExtra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (!mappedKeys.has(k)) permissionsExtra[k] = v;
  }
  if (Object.keys(permissionsExtra).length > 0) extra.permissionsExtra = permissionsExtra;
  if (Object.keys(extra).length > 0) mergeBundleExtra(bundle, ADAPTER_ID, extra);
  bundle.permissions = permissions;
}

async function read(root: string, opts: { scope: Scope; kinds: ArtifactKind[] }): Promise<Bundle> {
  const bundle = createBundle(ADAPTER_ID);
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const scope = opts.scope;

  if (wantKind(kinds, 'instructions')) await readInstructions(root, scope, bundle);
  if (wantKind(kinds, 'rules')) await readRules(root, scope, bundle);
  if (wantKind(kinds, 'skills')) await readSkills(root, scope, bundle);
  if (wantKind(kinds, 'agents')) {
    await readSurfaceAgents(root, scope, bundle, {
      adapterId: ADAPTER_ID,
      dirRel: '.cursor/agents',
      label: 'Cursor',
    });
  }
  if (wantKind(kinds, 'mcp')) await readMcp(root, scope, bundle);
  if (wantKind(kinds, 'hooks')) await readHooks(root, scope, bundle);
  if (wantKind(kinds, 'permissions')) await readPermissions(root, scope, bundle);

  return bundle;
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

interface PendingInstructionFile {
  instructionBodies: string[];
  instructionNames: string[];
}

/** A `terminalAllowlist` entry is a command prefix, or `command:glob` for its arguments (docs/research-final/cursor.md:508). */
function terminalPattern(rule: string, specifier: string, diagnostics: Diagnostic[]): string | undefined {
  const pattern = commandPattern(specifier);
  const [, command, args] = /^([^\s:*?]+) (\S.*)$/s.exec(specifier) ?? [];
  // `foo:bar` would be the command `foo` with the arguments `bar`.
  const isPrefix = pattern.kind === 'prefix' && !/^\s|^[^\s:]+:/.test(pattern.text);
  // The prefix `git` is a part of `git*`.
  const isStart = pattern.kind === 'start' && !/[\s:]/.test(pattern.text);
  const entry = isPrefix || isStart ? pattern.text : command === undefined ? undefined : `${command}:${args}`;
  diagnostics.push(
    entry === undefined
      ? widened(rule, 'Cursor terminalAllowlist entries are command prefixes, so it would also allow any arguments')
      : diag('info', 'approximated', 'permissions', `Permission rule '${rule}' (allow) written as the Cursor terminalAllowlist entry '${entry}'`, rule),
  );
  return entry;
}

function plan(bundle: Bundle, opts: PlanOptions): { files: PlannedFile[]; diagnostics: Diagnostic[] } {
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const files = plannedFileMap();
  const diagnostics: Diagnostic[] = [];
  const ctx: ToolContext = { mcpServers: bundle.mcpServers.map((s) => s.name) };

  // ---- instructions -------------------------------------------------------
  if (wantKind(kinds, 'instructions')) {
    const pending = new Map<string, PendingInstructionFile>();
    const ensure = (rel: string): PendingInstructionFile => {
      let p = pending.get(rel);
      if (!p) {
        p = { instructionBodies: [], instructionNames: [] };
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
            `Cursor has no documented user-global AGENTS.md (User Rules are account settings); instruction '${ins.name}' written to AGENTS.md under --out`,
            ins.name,
          ),
        );
      }
      const rel = joinPath(ins.dir, 'AGENTS.md');
      const p = ensure(rel);
      p.instructionBodies.push(ins.body);
      p.instructionNames.push(ins.name);
    }
    for (const [rel, p] of pending) {
      if (p.instructionBodies.length > 1) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'instructions',
            `Multiple instructions (${p.instructionNames.join(', ')}) merged into ${rel}; Cursor has one AGENTS.md per directory`,
            rel,
          ),
        );
      }
      let content: string;
      if (p.instructionBodies.length === 1) {
        content = p.instructionBodies[0] ?? '';
      } else {
        const parts = p.instructionBodies.map((b) => b.trim()).filter((b) => b.length > 0);
        content = parts.length > 0 ? parts.join('\n\n') + '\n' : '';
      }
      filesMapPut(files, { path: rel, content });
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
        diagnostics.push(diag('warn', 'lossy', 'rules', `Rule name '${rule.name}' normalized to '${safeName}' for file path`, rule.name));
      }
      const fm: Record<string, unknown> = { ...extraFm };
      delete fm.globs;
      delete fm.description;
      if (rule.activation === 'always') {
        fm.alwaysApply = true;
        if (rule.globs && rule.globs.length > 0) {
          diagnostics.push(
            diag('warn', 'lossy', 'rules', `Rule '${rule.name}' globs are ignored by Cursor when alwaysApply:true; not carried over`, rule.name, 'globs'),
          );
        }
        if (rule.description !== undefined && rule.description.length > 0) fm.description = rule.description;
      } else if (rule.activation === 'glob') {
        fm.alwaysApply = false;
        if (rule.globs && rule.globs.length > 0) fm.globs = rule.globs.join(', ');
        else {
          diagnostics.push(
            diag('warn', 'lossy', 'rules', `Rule '${rule.name}' has glob activation without glob patterns; written as a manual rule`, rule.name),
          );
        }
        if (rule.description !== undefined && rule.description.length > 0) fm.description = rule.description;
      } else if (rule.activation === 'model') {
        fm.alwaysApply = false;
        if (rule.description !== undefined && rule.description.length > 0) {
          fm.description = rule.description;
        } else {
          fm.description = rule.name;
          diagnostics.push(
            diag(
              'warn',
              'approximated',
              'rules',
              `Rule '${rule.name}' has description-driven activation without a description; synthesized description from the rule name`,
              rule.name,
            ),
          );
        }
      } else {
        // manual
        fm.alwaysApply = false;
        if (rule.description !== undefined && rule.description.length > 0) {
          diagnostics.push(
            diag(
              'warn',
              'lossy',
              'rules',
              `Rule description '${rule.description}' cannot be represented for a manual rule in Cursor; not carried over`,
              rule.name,
              'description',
            ),
          );
        }
      }
      const content = serializeFrontmatter(fm, rule.body.trim());
      filesMapPut(files, { path: `.cursor/rules/${safeName}.mdc`, content });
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
          diag('warn', 'lossy', 'skills', `Skill name '${skill.name}' normalized to '${folder}' for Cursor skill directory`, skill.name, 'name'),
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
          diag('warn', 'lossy', 'skills', `Skill '${skill.name}' has an empty description; Cursor requires description`, skill.name, 'description'),
        );
      }
      if (skill.paths !== undefined && skill.paths.length > 0) fm.paths = skill.paths;
      else delete fm.paths;
      if (skill.disableModelInvocation !== undefined) fm['disable-model-invocation'] = skill.disableModelInvocation;
      else delete fm['disable-model-invocation'];
      if (skill.metadata !== undefined) fm.metadata = skill.metadata;
      else delete fm.metadata;
      if (skill.allowedTools !== undefined && skill.allowedTools.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'skills',
            `Skill allowedTools (${skill.allowedTools.join(', ')}) are not supported in Cursor Agents Window skills; not carried over`,
            skill.name,
            'allowedTools',
          ),
        );
        delete fm['allowed-tools'];
      }
      if (skill.license !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill license '${skill.license}' is not supported by Cursor Agents Window skills; not carried over`, skill.name, 'license'),
        );
        delete fm.license;
      }
      if (skill.compatibility !== undefined) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'skills',
            `Skill compatibility '${skill.compatibility}' is not supported by Cursor Agents Window skills; not carried over`,
            skill.name,
            'compatibility',
          ),
        );
        delete fm.compatibility;
      }
      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, cursorPlaceholders, 'skills', skill, diagnostics);
      const content = serializeFrontmatter(fm, bodyText.trim());
      filesMapPut(files, { path: `.cursor/skills/${folder}/SKILL.md`, content });
      for (const f of skill.files) {
        if (!safeRelFile(f.path)) {
          diagnostics.push(
            diag('warn', 'lossy', 'skills', `Supporting file '${f.path}' has an unsafe path and is not carried over`, skill.name, 'files'),
          );
          continue;
        }
        filesMapPut(files, { path: `.cursor/skills/${folder}/${f.path}`, content: f.content });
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
          diag('warn', 'lossy', 'commands', `Command name '${cmd.name}' normalized to '${safeName}' for Cursor skill directory`, cmd.name, 'name'),
        );
      }
      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, cursorPlaceholders, 'commands', cmd, diagnostics);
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
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'commands',
            `Command argumentHint '${cmd.argumentHint}' is not supported in Cursor Agents Window skills; not carried over`,
            cmd.name,
            'argumentHint',
          ),
        );
      }
      if (cmd.model !== undefined) {
        diagnostics.push(
          diag('warn', 'model', 'commands', `Model '${cmd.model}' for command '${cmd.name}' has no Cursor Agents Window equivalent; dropped`, cmd.name),
        );
      }
      if (cmd.agent !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command agent '${cmd.agent}' is not representable in a Cursor skill; not carried over`, cmd.name, 'agent'),
        );
      }
      if (cmd.allowedTools !== undefined && cmd.allowedTools.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'commands',
            `Command allowedTools (${cmd.allowedTools.join(', ')}) are not supported in Cursor Agents Window skills; not carried over`,
            cmd.name,
            'allowedTools',
          ),
        );
      }
      const target = `.cursor/skills/${safeName}/SKILL.md`;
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
          `Command '${cmd.name}' converted to a Cursor skill at ${target} with disable-model-invocation: true (Cursor migrates commands to skills)`,
          cmd.name,
        ),
      );
    }
  }

  // ---- agents -------------------------------------------------------------
  if (wantKind(kinds, 'agents')) {
    planSurfaceAgents(bundle, files, diagnostics, {
      adapterId: ADAPTER_ID,
      dirRel: '.cursor/agents',
      label: 'Cursor',
    }, opts.modelMap);
  }

  // ---- MCP ----------------------------------------------------------------
  if (wantKind(kinds, 'mcp')) {
    const serversOut: Record<string, unknown> = {};
    let any = false;
    for (const server of portableMcpServers(ADAPTER_ID, bundle, diagnostics)) {
      reportForeignExtras(ADAPTER_ID, 'mcp', server.name, server.extra, diagnostics);
      const sExtra = nativeMcpFields(ADAPTER_ID, bundle, server, diagnostics);
      const entry: Record<string, unknown> = { ...sExtra };
      const tf = (v: string): string => cursorEnvSyntax(v);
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
              `MCP server '${server.name}' uses SSE transport; Cursor mcp.json url entries are Streamable HTTP — transport approximated as HTTP`,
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
            diag('warn', 'lossy', 'mcp', `Remote MCP server '${server.name}' has env, which Cursor mcp.json only supports on stdio servers; not carried over`, server.name, 'env'),
          );
        }
      }
      if (server.cwd !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has cwd, which Cursor mcp.json does not support; not carried over`, server.name, 'cwd'),
        );
      }
      if (server.timeoutMs !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has timeoutMs, which Cursor mcp.json does not support; not carried over`, server.name, 'timeoutMs'),
        );
      }
      if (server.excludeTools && server.excludeTools.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' uses excludeTools, which Cursor mcp.json does not support; not carried over`, server.name, 'excludeTools'),
        );
      }
      if (server.includeTools !== undefined) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'mcp',
            `MCP server '${server.name}' has a tools allowlist (${server.includeTools.join(', ')}), which Cursor mcp.json does not support; not carried over (consider permissions.json mcpAllowlist)`,
            server.name,
            'includeTools',
          ),
        );
      }
      serversOut[server.name] = entry;
      any = true;
    }
    if (any) {
      filesMapPut(files, {
        path: '.cursor/mcp.json',
        content: JSON.stringify({ mcpServers: serversOut }, null, 2) + '\n',
        merge: 'json',
      });
    }
  }

  // ---- hooks --------------------------------------------------------------
  if (wantKind(kinds, 'hooks')) {
    const hooksOut: Record<string, unknown[]> = {};
    for (const hook of bundle.hooks) {
      reportForeignExtras(ADAPTER_ID, 'hooks', hookItemName(hook), hook.extra, diagnostics);
      const hExtra = isPlainObject(hook.extra?.[ADAPTER_ID]) ? hook.extra[ADAPTER_ID] : {};
      const eventName = fromCanonicalEvent(ADAPTER_ID, hook.event);
      if (!eventName) {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'hooks',
            `Hook for event '${hook.event}' has no Cursor hook event mapping; dropped`,
            hookItemName(hook),
          ),
        );
        continue;
      }
      if (hook.type !== 'command' && hook.type !== 'prompt') {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'hooks',
            `${hook.type === 'http' ? 'HTTP' : hook.type} hook for event '${hook.event}' is not supported by Cursor hooks.json (only command/prompt handlers); dropped`,
            hookItemName(hook),
          ),
        );
        continue;
      }
      const entry: Record<string, unknown> = copyPlainObject(hExtra);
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
        if (!hook.prompt) {
          diagnostics.push(
            diag('warn', 'dropped', 'hooks', `Prompt hook for event '${hook.event}' has no prompt; dropped`, hookItemName(hook)),
          );
          continue;
        }
        entry.prompt = hook.prompt;
      }
      if (hook.timeoutMs !== undefined) entry.timeout = hook.timeoutMs / 1000;
      const mappedMatcher = resolveHookMatcher(ADAPTER_ID, bundle.source, hook, diagnostics, ctx);
      if (mappedMatcher !== undefined) {
        if (mappedMatcher !== hook.matcher && readHookMatcher(ADAPTER_ID, hook.event, mappedMatcher, ctx) !== hook.matcher) {
          diagnostics.push(
            diag(
              'warn',
              'lossy',
              'hooks',
              `Hook matcher '${hook.matcher}' for event '${hook.event}' approximated as '${mappedMatcher}' in Cursor hooks.json (Cursor has one name for edit and write, and leaves out the server of an MCP tool)`,
              hookItemName(hook),
              'matcher',
            ),
          );
        }
        entry.matcher = mappedMatcher;
      }
      const list = hooksOut[eventName] ?? [];
      list.push(entry);
      hooksOut[eventName] = list;
    }
    if (Object.keys(hooksOut).length > 0) {
      filesMapPut(files, {
        path: '.cursor/hooks.json',
        content: JSON.stringify({ version: 1, hooks: hooksOut }, null, 2) + '\n',
        merge: 'json',
      });
    }
  }

  // ---- permissions --------------------------------------------------------
  if (wantKind(kinds, 'permissions')) {
    reportForeignBundleExtras(ADAPTER_ID, bundle, diagnostics);
    const cursorExtra = isPlainObject(bundle.extra?.[ADAPTER_ID])
      ? (bundle.extra![ADAPTER_ID] as Record<string, unknown>)
      : {};
    const autoRun = cursorExtra.autoRun;
    const permsExtra = copyPlainObject(cursorExtra.permissionsExtra);
    const mcpAllow: string[] = [];
    const terminalAllow: string[] = [];
    if (bundle.permissions !== undefined) {
      interface CursorAllowRule {
        kind: 'mcp' | 'terminal';
        value: string;
      }
      const allowed = planPermissionEffect<CursorAllowRule>(
        ADAPTER_ID,
        'allow',
        bundle.permissions.allow,
        diagnostics,
        {
          ctx,
          roundTrip: bundle.source === ADAPTER_ID ? {} : undefined,
          mapRule: (parsed, rule) => {
            const mcpParts = splitMcpCanonical(parsed.tool);
            if (mcpParts && parsed.specifier === undefined) {
              return { kind: 'mcp', value: `${mcpParts.server}:${mcpParts.tool}` };
            }
            if (mcpParts && parsed.specifier !== undefined) {
              diagnostics.push(
                permissionDropDiagnostic(
                  'allow',
                  rule,
                  `Cursor mcpAllowlist entries cannot carry a parenthesised specifier; permission rule '${rule}' dropped`,
                ),
              );
              return undefined;
            }
            if (parsed.tool === 'bash') {
              if (parsed.specifier !== undefined && parsed.specifier.length > 0) {
                const value = bundle.source === ADAPTER_ID ? parsed.specifier : terminalPattern(rule, parsed.specifier, diagnostics);
                return value === undefined ? undefined : { kind: 'terminal', value };
              }
              diagnostics.push(
                permissionDropDiagnostic(
                  'allow',
                  rule,
                  `Cursor terminalAllowlist requires a command prefix; permission rule '${rule}' has no pattern and was dropped`,
                ),
              );
              return undefined;
            }
            diagnostics.push(
              permissionDropDiagnostic(
                'allow',
                rule,
                `Permission rule '${rule}' (allow) cannot be represented in Cursor permissions.json (only mcpAllowlist/terminalAllowlist allowlists exist); dropped`,
              ),
            );
            return undefined;
          },
          key: (mapped) => `${mapped.kind}\u0000${mapped.value}`,
        },
      );
      for (const mapped of allowed) {
        if (mapped.kind === 'mcp') mcpAllow.push(mapped.value);
        else terminalAllow.push(mapped.value);
      }
      for (const effect of ['ask', 'deny'] as const) {
        for (const rule of bundle.permissions[effect]) {
          diagnostics.push(
            permissionDropDiagnostic(
              effect,
              rule,
              `Permission rule '${rule}' (${effect}) cannot be represented in Cursor permissions.json (no ask/deny lists); dropped`,
            ),
          );
        }
      }
    }
    const out: Record<string, unknown> = { ...permsExtra };
    if (autoRun !== undefined) out.autoRun = autoRun;
    if (mcpAllow.length > 0) out.mcpAllowlist = mcpAllow;
    if (terminalAllow.length > 0) out.terminalAllowlist = terminalAllow;
    if (Object.keys(out).length > 0) {
      filesMapPut(files, {
        path: '.cursor/permissions.json',
        content: JSON.stringify(out, null, 2) + '\n',
        merge: 'json',
      });
    }
  }

  return { files: [...files.values()], diagnostics };
}

// ---------------------------------------------------------------------------
// Adapter export
// ---------------------------------------------------------------------------

export const cursorAdapter: Adapter = {
  id: ADAPTER_ID,
  displayName: 'Cursor',
  status: 'active',
  supports: {
    instructions: 'full',
    rules: 'full',
    skills: 'partial',
    commands: 'none',
    agents: 'partial',
    mcp: 'partial',
    hooks: 'partial',
    permissions: 'partial',
  },
  async detect(root: string): Promise<boolean> {
    return (
      (await pathExists(path.join(root, '.cursor'))) ||
      (await pathExists(path.join(root, '.cursorrules')))
    );
  },
  read,
  plan,
};

export default cursorAdapter;
