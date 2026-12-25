/**
 * Zed adapter (authoritative reference: docs/research-final/zed.md).
 *
 * Reads/writes:
 *  - instructions: project first-match list (.rules, .cursorrules,
 *    .windsurfrules, .clinerules, .github/copilot-instructions.md, AGENT.md,
 *    AGENTS.md, CLAUDE.md, GEMINI.md) and personal ~/.config/zed/AGENTS.md
 *  - skills: flat .agents/skills/<name>/SKILL.md (+ supporting files)
 *  - agents: agent.profiles in .zed/settings.json / ~/.config/zed/settings.json
 *    (best effort: tool toggles + model + name; no prompt/persona field)
 *  - mcp: context_servers in .zed/settings.json (project) /
 *    ~/.config/zed/settings.json (user)
 *  - permissions: agent.tool_permissions (partial approximation)
 *  - rules: no native rules -> sections appended to AGENTS.md (approximated)
 *  - commands: no command files -> converted to manual-only Skills
 *  - hooks: no agent lifecycle hooks -> dropped with diagnostics
 */

import { readdir } from 'node:fs/promises';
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
  kebabFromPath,
  permissionDropDiagnostic,
  plannedFileMap,
  planPermissionEffect,
  planRulesAsInstructionSections,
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
  mergeBundleExtra,
} from './common.js';
import { commandPattern, domainOf, WEAKENED, withoutPattern } from './permission-rules.js';
import { mappedModel } from '../util/model-map.js';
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
  parseRuleString,
  registerToolMap,
  toCanonicalTool,
  type ToolContext,
} from '../ir/tools.js';
import {
  asArguments,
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
  Permissions,
  PlannedFile,
  PlanOptions,
  Scope,
  Skill,
  SkillFile,
} from '../ir/types.js';

// ---------------------------------------------------------------------------
// Tool map + placeholder codec registration
// ---------------------------------------------------------------------------

registerToolMap('zed', {
  toCanonical: {
    read_file: 'read',
    write_file: 'write',
    edit_file: 'edit',
    terminal: 'bash',
    grep: 'grep',
    find_path: 'glob',
    list_directory: 'list',
    fetch: 'webfetch',
    search_web: 'websearch',
    skill: 'skill',
    spawn_agent: 'task',
    delete_path: 'delete_path',
    move_path: 'move_path',
    copy_path: 'copy_path',
    create_directory: 'create_directory',
    diagnostics: 'diagnostics',
  },
  fromCanonical: {
    read: 'read_file',
    write: 'write_file',
    edit: 'edit_file',
    bash: 'terminal',
    grep: 'grep',
    glob: 'find_path',
    list: 'list_directory',
    webfetch: 'fetch',
    websearch: 'search_web',
    skill: 'skill',
    task: 'spawn_agent',
    delete_path: 'delete_path',
    move_path: 'move_path',
    copy_path: 'copy_path',
    create_directory: 'create_directory',
    diagnostics: 'diagnostics',
  },
  mcp: {
    toCanonical(raw: string): string | undefined {
      if (!raw.startsWith('mcp:')) return undefined;
      const rest = raw.slice(4);
      const idx = rest.indexOf(':');
      if (idx <= 0 || idx >= rest.length - 1) return undefined;
      return `mcp:${rest}`;
    },
    fromCanonical(server: string, tool: string): string {
      return `mcp:${server}:${tool}`;
    },
  },
});

export const zedPlaceholders: PlaceholderCodec = {
  id: 'zed',
  supports: { skills: [], commands: [] },
  toCanonical(text: string): string {
    // Zed documents no argument placeholder substitution.
    return text;
  },
  fromCanonical(text: string): { text: string; diagnostics: { code: 'lossy' | 'dropped'; message: string }[] } {
    const diagnostics: { code: 'lossy' | 'dropped'; message: string }[] = [];
    const out = replaceCanonicalPlaceholders(text, (token) => {
      diagnostics.push({
        code: 'lossy',
        message: `Zed skills/instructions have no argument placeholder substitution syntax; ${token.raw} replaced with readable text`,
      });
      return placeholderFallback(token);
    });
    return { text: out, diagnostics };
  },
};
registerPlaceholderCodec('zed', zedPlaceholders);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ADAPTER_ID = 'zed' as const;
const CTX_EMPTY: ToolContext = {};

const PROJECT_SETTINGS = '.zed/settings.json';
const USER_SETTINGS = '.config/zed/settings.json';
const USER_INSTRUCTION_FILE = '.config/zed/AGENTS.md';

const PROJECT_INSTRUCTION_ORDER = [
  '.rules',
  '.cursorrules',
  '.windsurfrules',
  '.clinerules',
  '.github/copilot-instructions.md',
  'AGENT.md',
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
];

const ZED_SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

async function listSubdirs(absDir: string): Promise<string[]> {
  try {
    const entries = await readdir(absDir, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() && !e.isSymbolicLink())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

async function readInstructions(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  if (scope === 'project') {
    let first: string | undefined;
    for (const rel of PROJECT_INSTRUCTION_ORDER) {
      if (await pathExists(path.join(root, ...rel.split('/')))) {
        first = rel;
        break;
      }
    }
    if (!first) return;
    const firstIndex = PROJECT_INSTRUCTION_ORDER.indexOf(first);
    for (let i = firstIndex + 1; i < PROJECT_INSTRUCTION_ORDER.length; i += 1) {
      const other = PROJECT_INSTRUCTION_ORDER[i]!;
      if (await pathExists(path.join(root, ...other.split('/')))) {
        bundle.diagnostics.push(
          diag(
            'warn',
            'lossy',
            'instructions',
            `Project instruction file '${other}' is shadowed by '${first}'; Zed loads only the first matching file in the compatibility list`,
            other,
          ),
        );
      }
    }
    const text = await readTextIfExists(path.join(root, ...first.split('/')));
    if (text === undefined) return;
    const ins: Instruction = {
      name: kebabFromPath(first, false),
      scope,
      sourcePath: first,
      dir: '',
      body: text,
    };
    setItemExtra(ins, ADAPTER_ID, { file: first });
    bundle.instructions.push(ins);
    return;
  }
  const text = await readTextIfExists(path.join(root, ...USER_INSTRUCTION_FILE.split('/')));
  if (text === undefined) return;
  const ins: Instruction = {
    name: kebabFromPath(USER_INSTRUCTION_FILE, false),
    scope,
    sourcePath: USER_INSTRUCTION_FILE,
    dir: '',
    body: text,
  };
  setItemExtra(ins, ADAPTER_ID, { file: USER_INSTRUCTION_FILE });
  bundle.instructions.push(ins);
}

async function readSkills(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const skillsRoot = path.join(root, '.agents', 'skills');
  // Flat layout only: nested skills are not discovered by Zed.
  const allFiles = await walkFiles(skillsRoot);
  for (const rel of allFiles) {
    const segs = rel.split('/');
    if (segs.length > 2 && segs[segs.length - 1] === 'SKILL.md') {
      bundle.diagnostics.push(
        diag(
          'warn',
          'unverified',
          'skills',
          `Nested skill '${rel}' is not discovered by Zed (flat .agents/skills/<name>/SKILL.md layout only)`,
          rel,
        ),
      );
    }
  }

  const skills: Skill[] = [];
  for (const folder of await listSubdirs(skillsRoot)) {
    const skillPath = path.join(skillsRoot, folder, 'SKILL.md');
    if (!(await pathExists(skillPath))) continue;
    const name = toKebab(folder, 'skill');
    const sourcePath = `.agents/skills/${folder}/SKILL.md`;
    const text = (await readTextIfExists(skillPath)) ?? '';
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'skills', `Skill '${name}' has invalid frontmatter: ${parsed.error}`, name),
      );
    }
    const data = parsed.data;
    const fmName = asString(data.name);
    if (fmName !== undefined && fmName !== folder) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'lossy',
          'skills',
          `Skill name '${fmName}' does not match directory '${folder}' (Zed requires valid names matching the folder)`,
          name,
          'name',
        ),
      );
    }
    if (fmName !== undefined && (fmName.length > 64 || !ZED_SKILL_NAME_RE.test(fmName))) {
      bundle.diagnostics.push(
        diag('warn', 'unverified', 'skills', `Skill name '${fmName}' is not a valid Zed skill name`, name),
      );
    }
    const description = asString(data.description) ?? '';
    if (description.trim().length === 0) {
      bundle.diagnostics.push(
        diag('warn', 'unverified', 'skills', `Skill '${name}' is missing the required description`, name),
      );
    } else if (description.length > 1024) {
      bundle.diagnostics.push(
        diag('warn', 'unverified', 'skills', `Skill '${name}' description exceeds Zed's recommended 1024 characters`, name),
      );
    }
    const skill: Skill = {
      name,
      scope,
      sourcePath,
      description,
      body: zedPlaceholders.toCanonical(trimBody(parsed.body)),
      files: [],
    };
    const disable = asBoolean(data['disable-model-invocation']);
    if (disable !== undefined) skill.disableModelInvocation = disable;

    const extraFm: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (k === 'name' || k === 'description' || k === 'disable-model-invocation') continue;
      extraFm[k] = v;
      bundle.diagnostics.push(
        diag(
          'warn',
          'unverified',
          'skills',
          `Frontmatter field '${k}' is not supported by Zed skills today and is ignored (preserved in extra)`,
          name,
        ),
      );
    }
    const extra: Record<string, unknown> = {};
    if (Object.keys(extraFm).length > 0) extra.frontmatter = extraFm;
    if (folder !== name) extra.dirName = folder;
    if (fmName !== undefined && fmName !== folder) extra.frontmatterName = fmName;
    setItemExtra(skill, ADAPTER_ID, extra);

    const files = await walkFiles(path.join(skillsRoot, folder));
    const supporting: SkillFile[] = [];
    for (const f of files) {
      if (f === 'SKILL.md') continue;
      if (!safeRelFile(f)) continue;
      const bytes = await readBytesIfExists(path.join(skillsRoot, folder, ...f.split('/')));
      if (bytes !== undefined) supporting.push({ path: f, content: bytes });
    }
    supporting.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    skill.files = supporting;
    skills.push(skill);
  }
  bundle.skills.push(...sortByName(skills));
}

function zedPermissionKeyToCanonical(
  key: string,
  diagnostics: Diagnostic[],
  item: string,
): string {
  const conv = toCanonicalTool(ADAPTER_ID, key, CTX_EMPTY);
  if (!conv.known) {
    diagnostics.push(
      diag('warn', 'lossy', 'permissions', conv.notes[0] ?? `Unknown Zed tool key '${key}' passed through`, item),
    );
  }
  return conv.name;
}

function canonicalToolToZedPermissionKey(tool: string): string | undefined {
  if (tool.startsWith('mcp:')) return tool;
  switch (tool) {
    case 'bash':
      return 'terminal';
    case 'edit':
      return 'edit_file';
    case 'write':
      return 'write_file';
    case 'webfetch':
      return 'fetch';
    case 'websearch':
      return 'search_web';
    case 'skill':
      return 'skill';
    case 'delete_path':
    case 'move_path':
    case 'copy_path':
    case 'create_directory':
      return tool;
    default:
      return undefined;
  }
}

function readSettingsPermissions(
  toolPermissions: Record<string, unknown>,
  bundle: Bundle,
  settingsLabel: string,
): void {
  const permissions: Permissions = { allow: [], ask: [], deny: [] };
  const mapDefault = (value: string): 'allow' | 'ask' | 'deny' | undefined => {
    if (value === 'allow') return 'allow';
    if (value === 'confirm') return 'ask';
    if (value === 'deny') return 'deny';
    return undefined;
  };
  let any = false;

  if (toolPermissions.default !== undefined) {
    const def = asString(toolPermissions.default);
    const mapped = def === undefined ? undefined : mapDefault(def);
    if (mapped === undefined) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'parse-error',
          'permissions',
          `${settingsLabel} agent.tool_permissions.default has invalid value '${def ?? ''}'; skipped`,
          'agent.tool_permissions.default',
        ),
      );
    } else {
      permissions[mapped].push('*(*)');
      any = true;
    }
  }

  if (toolPermissions.tools !== undefined) {
    if (!isPlainObject(toolPermissions.tools)) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'parse-error',
          'permissions',
          `${settingsLabel} agent.tool_permissions.tools is not an object; skipped`,
          'agent.tool_permissions.tools',
        ),
      );
    } else {
      for (const [toolKey, entryRaw] of Object.entries(toolPermissions.tools)) {
        if (!isPlainObject(entryRaw)) {
          bundle.diagnostics.push(
            diag(
              'warn',
              'parse-error',
              'permissions',
              `Zed tool_permissions entry '${toolKey}' is not an object; skipped`,
              toolKey,
            ),
          );
          continue;
        }
        const canonicalTool = zedPermissionKeyToCanonical(toolKey, bundle.diagnostics, toolKey);
        const mappedFields = new Set(['default', 'always_allow', 'always_deny', 'always_confirm']);
        for (const k of Object.keys(entryRaw)) {
          if (!mappedFields.has(k)) {
            bundle.diagnostics.push(
              diag(
                'warn',
                'unverified',
                'permissions',
                `Unknown field '${k}' in Zed tool_permissions entry '${toolKey}' was ignored`,
                toolKey,
              ),
            );
          }
        }

        if (entryRaw.default !== undefined) {
          const def = asString(entryRaw.default);
          const mapped = def === undefined ? undefined : mapDefault(def);
          if (mapped === undefined) {
            bundle.diagnostics.push(
              diag(
                'warn',
                'parse-error',
                'permissions',
                `Zed tool_permissions entry '${toolKey}' has invalid default '${def ?? ''}'; skipped`,
                toolKey,
              ),
            );
          } else {
            permissions[mapped].push(
              canonicalTool.startsWith('mcp:') ? canonicalTool : formatRuleString(canonicalTool, '*'),
            );
            any = true;
          }
        }

        const fields: { raw: string; effect: 'allow' | 'ask' | 'deny' }[] = [
          { raw: 'always_deny', effect: 'deny' },
          { raw: 'always_confirm', effect: 'ask' },
          { raw: 'always_allow', effect: 'allow' },
        ];
        for (const { raw: field, effect } of fields) {
          const listRaw = entryRaw[field];
          if (listRaw === undefined) continue;
          if (!Array.isArray(listRaw)) {
            bundle.diagnostics.push(
              diag(
                'warn',
                'parse-error',
                'permissions',
                `Zed tool_permissions entry '${toolKey}'.${field} is not an array; skipped`,
                toolKey,
              ),
            );
            continue;
          }
          for (const itemRaw of listRaw) {
            if (!isPlainObject(itemRaw)) {
              bundle.diagnostics.push(
                diag(
                  'warn',
                  'parse-error',
                  'permissions',
                  `Zed tool_permissions entry '${toolKey}'.${field} contains a non-object item; skipped`,
                  toolKey,
                ),
              );
              continue;
            }
            const pattern = asString(itemRaw.pattern);
            if (pattern === undefined) {
              bundle.diagnostics.push(
                diag(
                  'warn',
                  'parse-error',
                  'permissions',
                  `Zed tool_permissions entry '${toolKey}'.${field} item has no pattern string; skipped`,
                  toolKey,
                ),
              );
              continue;
            }
            const rule = formatRuleString(canonicalTool, pattern);
            if (itemRaw.case_sensitive === true) {
              bundle.diagnostics.push(
                diag(
                  'warn',
                  'lossy',
                  'permissions',
                  `case_sensitive: true on Zed permission rule '${rule}' has no canonical representation; not carried over`,
                  rule,
                  'case_sensitive',
                ),
              );
            }
            permissions[effect].push(rule);
            any = true;
          }
        }
      }
    }
  }

  if (any) bundle.permissions = permissions;
}

interface LoadedSettings {
  exists: boolean;
  label: string;
  settings: Record<string, unknown>;
}

async function loadSettings(
  root: string,
  scope: Scope,
  bundle: Bundle,
): Promise<LoadedSettings> {
  const label = scope === 'user' ? USER_SETTINGS : PROJECT_SETTINGS;
  const res = await readJsoncIfExists(path.join(root, ...label.split('/')));
  if (!res.exists) return { exists: false, label, settings: {} };
  if (res.errors.length > 0) {
    bundle.diagnostics.push(
      diag(
        'warn',
        'parse-error',
        'permissions',
        `${label} has JSON(C) syntax errors (${res.errors.join('; ')}); parsed best-effort`,
        label,
      ),
    );
  }
  if (res.value === undefined) return { exists: true, label, settings: {} };
  if (!isPlainObject(res.value)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'permissions', `${label} top-level value is not an object; skipped`, label),
    );
    return { exists: true, label, settings: {} };
  }
  return { exists: true, label, settings: res.value };
}

async function readSettings(
  root: string,
  scope: Scope,
  kinds: ArtifactKind[],
  bundle: Bundle,
): Promise<void> {
  const loaded = await loadSettings(root, scope, bundle);
  if (!loaded.exists) return;
  const settings = loaded.settings;
  const label = loaded.label;
  const wantMcp = wantKind(kinds, 'mcp');
  const wantAgents = wantKind(kinds, 'agents');
  const wantPermissions = wantKind(kinds, 'permissions');

  const settingsExtra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(settings)) {
    if (k === 'context_servers' || k === 'agent') continue;
    settingsExtra[k] = v;
  }

  // ---- MCP context_servers ------------------------------------------------
  if (wantMcp && settings.context_servers !== undefined) {
    if (!isPlainObject(settings.context_servers)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'mcp', `${label} "context_servers" is not an object; skipped`, label),
      );
    } else {
      const servers: McpServer[] = [];
      const extensionServers: Record<string, unknown> = {};
      for (const [name, entryRaw] of Object.entries(settings.context_servers)) {
        if (!isPlainObject(entryRaw)) {
          bundle.diagnostics.push(diag('warn', 'parse-error', 'mcp', `MCP server '${name}' is not an object; skipped`, name));
          continue;
        }
        const url = asString(entryRaw.url);
        const command = asString(entryRaw.command);
        if (url !== undefined && command !== undefined) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'mcp', `Zed context server '${name}' has both command and url; skipped`, name),
          );
          continue;
        }
        if (url === undefined && command === undefined && isPlainObject(entryRaw.settings)) {
          // The extension supplies the command (zed.md:233).
          extensionServers[name] = entryRaw;
          bundle.diagnostics.push(diag('info', 'lossy', 'mcp', `Zed context server '${name}' belongs to an extension, which starts it; only Zed can use it`, name));
          continue;
        }
        if (url === undefined && command === undefined) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'mcp', `Zed context server '${name}' has neither command nor url; skipped`, name),
          );
          continue;
        }
        const server: McpServer = {
          name,
          scope,
          sourcePath: label,
          transport: url !== undefined ? 'http' : 'stdio',
        };
        if (url !== undefined) {
          server.url = url;
          const headers = asStringRecord(entryRaw.headers);
          if (headers !== undefined && Object.keys(headers).length > 0) server.headers = headers;
        } else {
          server.command = command;
          const args = asArguments(entryRaw.args);
          if (args !== undefined && args.length > 0) server.args = args;
          const env = asStringRecord(entryRaw.env);
          if (env !== undefined && Object.keys(env).length > 0) server.env = env;
        }
        if (typeof entryRaw.enabled === 'boolean') server.enabled = entryRaw.enabled;
        else if (entryRaw.enabled !== undefined) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'mcp', `Zed context server '${name}' has non-boolean enabled; ignored`, name),
          );
        }
        if (typeof entryRaw.timeout === 'number' && Number.isFinite(entryRaw.timeout)) {
          let seconds = entryRaw.timeout;
          if (seconds > 600) {
            bundle.diagnostics.push(
              diag('warn', 'lossy', 'mcp', `Zed context server '${name}' timeout ${seconds}s exceeds the 600s cap; clamped to 600s`, name, 'timeoutMs'),
            );
            seconds = 600;
          }
          server.timeoutMs = Math.round(seconds * 1000);
        } else if (entryRaw.timeout !== undefined) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'mcp', `Zed context server '${name}' has non-numeric timeout; ignored`, name),
          );
        }
        const mappedKeys = new Set(['command', 'args', 'env', 'url', 'headers', 'enabled', 'timeout']);
        const extraEntry: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(entryRaw)) {
          if (mappedKeys.has(k)) continue;
          extraEntry[k] = v;
        }
        promoteMcpFields(ADAPTER_ID, server, extraEntry);
        setItemExtra(server, ADAPTER_ID, extraEntry);
        servers.push(server);
      }
      bundle.mcpServers.push(...sortByName(servers));
      if (Object.keys(extensionServers).length > 0) mergeBundleExtra(bundle, ADAPTER_ID, { extensionServers });
    }
  }

  // ---- agent settings (profiles + tool_permissions + extras) --------------
  const agentCfgRaw = settings.agent;
  if (agentCfgRaw !== undefined && !isPlainObject(agentCfgRaw)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'permissions', `${label} "agent" is not an object; skipped`, label),
    );
  } else if (agentCfgRaw !== undefined) {
    const agentCfg = agentCfgRaw;
    const agentExtra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(agentCfg)) {
      if (k === 'profiles' || k === 'tool_permissions') continue;
      agentExtra[k] = v;
    }

    if (wantAgents && agentCfg.profiles !== undefined) {
      if (!isPlainObject(agentCfg.profiles)) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'agents', `${label} agent.profiles is not an object; skipped`, 'agent.profiles'),
        );
      } else {
        const agents: Agent[] = [];
        for (const [id, profileRaw] of Object.entries(agentCfg.profiles)) {
          if (!isPlainObject(profileRaw)) {
            bundle.diagnostics.push(
              diag('warn', 'parse-error', 'agents', `Zed profile '${id}' is not an object; skipped`, id),
            );
            continue;
          }
          const name = toKebab(id, 'agent');
          const rawName = profileRaw.name;
          let description = '';
          if (rawName !== undefined) {
            const s = asString(rawName);
            if (s === undefined) {
              bundle.diagnostics.push(
                diag('warn', 'parse-error', 'agents', `Zed profile '${id}' "name" is not a string; ignored`, name),
              );
            } else {
              description = s;
            }
          }

          const enabledTools: string[] = [];
          const disabledTools: string[] = [];
          if (profileRaw.tools !== undefined) {
            if (!isPlainObject(profileRaw.tools)) {
              bundle.diagnostics.push(
                diag('warn', 'parse-error', 'agents', `Zed profile '${id}' "tools" is not an object; ignored`, name),
              );
            } else {
              for (const [toolRaw, valueRaw] of Object.entries(profileRaw.tools)) {
                if (typeof valueRaw !== 'boolean') {
                  bundle.diagnostics.push(
                    diag('warn', 'parse-error', 'agents', `Zed profile '${id}' tool '${toolRaw}' is not boolean; ignored`, name),
                  );
                  continue;
                }
                const conv = toCanonicalTool(ADAPTER_ID, toolRaw, CTX_EMPTY);
                if (!conv.known) {
                  bundle.diagnostics.push(
                    diag('warn', 'lossy', 'agents', conv.notes[0] ?? `Unknown Zed tool '${toolRaw}' passed through`, name),
                  );
                }
                if (valueRaw) {
                  if (!enabledTools.includes(conv.name)) enabledTools.push(conv.name);
                } else if (!disabledTools.includes(conv.name)) {
                  disabledTools.push(conv.name);
                }
              }
            }
          }

          let model: string | undefined;
          if (profileRaw.default_model !== undefined) {
            if (!isPlainObject(profileRaw.default_model)) {
              bundle.diagnostics.push(
                diag('warn', 'parse-error', 'agents', `Zed profile '${id}' default_model is not an object; ignored`, name),
              );
            } else {
              const provider = asString(profileRaw.default_model.provider);
              const modelName = asString(profileRaw.default_model.model);
              if (provider && modelName) model = `${provider}/${modelName}`;
              else {
                bundle.diagnostics.push(
                  diag(
                    'warn',
                    'parse-error',
                    'agents',
                    `Zed profile '${id}' default_model needs string provider and model; ignored`,
                    name,
                  ),
                );
              }
            }
          }

          const profileExtra: Record<string, unknown> = {};
          if (profileRaw.enable_all_context_servers !== undefined) {
            if (typeof profileRaw.enable_all_context_servers === 'boolean') {
              profileExtra.enable_all_context_servers = profileRaw.enable_all_context_servers;
            } else {
              bundle.diagnostics.push(
                diag(
                  'warn',
                  'parse-error',
                  'agents',
                  `Zed profile '${id}' enable_all_context_servers is not boolean; ignored`,
                  name,
                ),
              );
            }
          }
          if (profileRaw.context_servers !== undefined) {
            if (isPlainObject(profileRaw.context_servers)) {
              if (Object.keys(profileRaw.context_servers).length > 0) {
                profileExtra.context_servers = stripUndefinedDeep(profileRaw.context_servers);
              }
            } else {
              bundle.diagnostics.push(
                diag('warn', 'parse-error', 'agents', `Zed profile '${id}' context_servers is not an object; ignored`, name),
              );
            }
          }
          const mappedProfileKeys = new Set([
            'name',
            'tools',
            'enable_all_context_servers',
            'context_servers',
            'default_model',
          ]);
          for (const [k, v] of Object.entries(profileRaw)) {
            if (mappedProfileKeys.has(k)) continue;
            profileExtra[k] = v;
          }

          const agent: Agent = {
            name,
            scope,
            sourcePath: `${label}#agent.profiles.${id}`,
            description,
            body: '',
            mode: 'primary',
          };
          if (enabledTools.length > 0) agent.tools = enabledTools;
          if (disabledTools.length > 0) agent.disallowedTools = disabledTools;
          if (model !== undefined) agent.model = model;

          const extra: Record<string, unknown> = {};
          if (id !== name) extra.profileId = id;
          if (Object.keys(profileExtra).length > 0) extra.profile = profileExtra;
          setItemExtra(agent, ADAPTER_ID, extra);
          agents.push(agent);
        }
        bundle.agents.push(...sortByName(agents));
      }
    }

    if (wantPermissions && agentCfg.tool_permissions !== undefined) {
      if (!isPlainObject(agentCfg.tool_permissions)) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'permissions', `${label} agent.tool_permissions is not an object; skipped`, 'agent.tool_permissions'),
        );
      } else {
        readSettingsPermissions(agentCfg.tool_permissions, bundle, label);
      }
    }

    if (Object.keys(agentExtra).length > 0) {
      bundle.extra ??= {};
      const existing = copyPlainObject(bundle.extra[ADAPTER_ID]);
      existing.agentSettings = stripUndefinedDeep(agentExtra);
      bundle.extra[ADAPTER_ID] = existing;
    }
  }

  if (Object.keys(settingsExtra).length > 0) {
    bundle.extra ??= {};
    const existing = copyPlainObject(bundle.extra[ADAPTER_ID]);
    existing.settings = stripUndefinedDeep(settingsExtra);
    bundle.extra[ADAPTER_ID] = existing;
  }
}

async function read(root: string, opts: { scope: Scope; kinds: ArtifactKind[] }): Promise<Bundle> {
  const bundle = createBundle(ADAPTER_ID);
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const scope = opts.scope;
  if (wantKind(kinds, 'instructions')) await readInstructions(root, scope, bundle);
  if (wantKind(kinds, 'skills')) await readSkills(root, scope, bundle);
  if (
    wantKind(kinds, 'mcp') ||
    wantKind(kinds, 'agents') ||
    wantKind(kinds, 'permissions')
  ) {
    await readSettings(root, scope, kinds, bundle);
  }
  // rules/commands/hooks are not native Zed artifacts.
  return bundle;
}

// ---------------------------------------------------------------------------
// Plan helpers
// ---------------------------------------------------------------------------

/** The regular expression for a host and its subdomains, in URLs with or without a scheme. */
function domainRegex(domain: string, effect: 'allow' | 'ask' | 'deny'): string {
  const host = domain.replace(/\./g, '\\.');
  // What comes before the host must not hold a character that ends the host part of a URL
  // (`https://evil.org/.example.com`); `user@` in front of the host is only let through where that is the safe side.
  const user = effect === 'allow' ? '' : '([^/?#\\\\]*@)?';
  return `^(https?://)?${user}([a-z0-9_-]+\\.)*${host}\\.?(:[0-9]*)?([/?#\\\\]|$)`;
}

/**
 * The Zed regular expression for a canonical glob.  Patterns that must catch
 * something (`ask`, `deny`) also match across line breaks; `allow` patterns do not.
 */
function zedRegex(effect: 'allow' | 'ask' | 'deny', tool: string, specifier: string, isException = effect === 'allow'): string | undefined {
  if (tool === 'webfetch' && specifier.startsWith('domain:')) {
    const domain = domainOf(specifier);
    return domain === undefined ? undefined : domainRegex(domain, effect);
  }
  const literal = (text: string): string => text.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const flags = effect === 'allow' ? '' : '(?s)';
  const command = tool === 'bash' ? commandPattern(specifier) : undefined;
  // `\s` would let a line break and a second command into an `allow` pattern.
  if (command?.kind === 'prefix') return `${flags}^${literal(command.text)}(${isException ? ' ' : '\\s'}.*)?$`;
  // `git ?ush *` is also the bare command; an `allow` rule can do without that.
  if (command?.kind === 'glob' && effect !== 'allow' && / \*$/.test(specifier)) return zedRegex(effect, tool, specifier.slice(0, -2), isException)?.replace(/\$$/, isException ? '( .*)?$' : '(\\s.*)?$');
  const isPath = tool === 'edit' || tool === 'write';
  const text = isPath ? specifier.replace(/^\.\//, '') : specifier;
  const body = text
    .split(/(\*\*\/|\*+|\?)/)
    .map((part) => {
      if (part === '**/' && isPath) return '(.*/)?';
      if (part === '*' && isPath) return '[^/]*';
      if (/^\*+\/?$/.test(part)) return part.endsWith('/') ? '.*/' : '.*';
      return part === '?' ? (isPath ? '[^/]' : '.') : literal(part);
    })
    .join('');
  // Zed does not document the form of the path, so patterns that must catch something accept any directory in front.
  const start = !isPath || /^[/~]/.test(text) ? '^' : isException ? '^(\\./)?' : '(^|/)';
  return `${flags}${start}${body}$`;
}

interface PendingInstructionFile {
  bodies: string[];
  sections: string[];
}

function plan(bundle: Bundle, opts: PlanOptions): { files: PlannedFile[]; diagnostics: Diagnostic[] } {
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const files = plannedFileMap();
  const diagnostics: Diagnostic[] = [];

  const pending = new Map<string, PendingInstructionFile>();
  const ensurePending = (rel: string): PendingInstructionFile => {
    let p = pending.get(rel);
    if (!p) {
      p = { bodies: [], sections: [] };
      pending.set(rel, p);
    }
    return p;
  };

  const allScopedItems: { scope: Scope }[] = [
    ...bundle.instructions,
    ...bundle.skills,
    ...bundle.agents,
    ...bundle.mcpServers,
    ...bundle.rules,
    ...bundle.commands,
    ...bundle.hooks,
  ];
  const inferredScope: Scope = bundle.scope === 'user' || allScopedItems.some((i) => i.scope === 'user') ? 'user' : 'project';
  const primarySettingsRel = inferredScope === 'user' ? USER_SETTINGS : PROJECT_SETTINGS;

  // ---- instructions -------------------------------------------------------
  if (wantKind(kinds, 'instructions')) {
    const projectGroups = new Map<string, { ins: Instruction; ownHint: boolean }[]>();
    const userInstructions: { ins: Instruction; ownHint: boolean }[] = [];
    for (const ins of bundle.instructions) {
      reportForeignExtras(ADAPTER_ID, 'instructions', ins.name, ins.extra, diagnostics, ['file', 'instructionsEntry']);
      const hint = asString(ins.extra?.[ADAPTER_ID]?.file);
      if (ins.scope === 'user') {
        const ownHint = hint === USER_INSTRUCTION_FILE && ins.dir === '';
        userInstructions.push({ ins, ownHint });
        continue;
      }
      const allowedHint =
        hint !== undefined && PROJECT_INSTRUCTION_ORDER.includes(hint) && ins.dir === '' ? hint : undefined;
      let target = 'AGENTS.md';
      if (allowedHint) target = allowedHint;
      const ownHint = allowedHint !== undefined;
      const list = projectGroups.get(target) ?? [];
      list.push({ ins, ownHint });
      projectGroups.set(target, list);
    }

    for (const [rel, group] of projectGroups) {
      if (group.length > 1) {
        for (const { ins } of group) {
          diagnostics.push(
            diag(
              'warn',
              'lossy',
              'instructions',
              `Multiple instructions (${group.map((g) => g.ins.name).join(', ')}) merged into ${rel}; Zed loads only the first matching project instruction file`,
              ins.name,
            ),
          );
        }
        ensurePending(rel).bodies.push(...group.map((g) => g.ins.body));
      } else {
        const { ins, ownHint } = group[0]!;
        if (!ownHint) {
          diagnostics.push(
            diag(
              'warn',
              'approximated',
              'instructions',
              `Instruction '${ins.name}' written to ${rel}; Zed loads only the first matching project instruction file (.rules, .cursorrules, .windsurfrules, .clinerules, .github/copilot-instructions.md, AGENT.md, AGENTS.md, CLAUDE.md, GEMINI.md) — remove earlier-matching legacy files if present`,
              ins.name,
            ),
          );
        }
        if (ins.dir !== '') {
          diagnostics.push(
            diag(
              'warn',
              'lossy',
              'instructions',
              `Nested instruction '${ins.name}' from '${ins.dir}' flattened into ${rel}; Zed supports only one project instruction file`,
              ins.name,
            ),
          );
        }
        if (ins.body.trim().length === 0) {
          diagnostics.push(
            diag('warn', 'lossy', 'instructions', `Instruction '${ins.name}' is empty`, ins.name),
          );
        }
        ensurePending(rel).bodies.push(ins.body);
      }
    }

    if (userInstructions.length > 0) {
      if (userInstructions.length > 1) {
        for (const { ins } of userInstructions) {
          diagnostics.push(
            diag(
              'warn',
              'lossy',
              'instructions',
              `Multiple user instructions (${userInstructions.map((u) => u.ins.name).join(', ')}) merged into ${USER_INSTRUCTION_FILE}`,
              ins.name,
            ),
          );
        }
      } else {
        const { ins, ownHint } = userInstructions[0]!;
        if (!ownHint) {
          diagnostics.push(
            diag(
              'warn',
              'approximated',
              'instructions',
              `User instruction '${ins.name}' written to Zed's personal instruction file ${USER_INSTRUCTION_FILE}`,
              ins.name,
            ),
          );
        }
      }
      ensurePending(USER_INSTRUCTION_FILE).bodies.push(...userInstructions.map((u) => u.ins.body));
    }
  }

  // ---- rules fallback: sections appended to the instruction file ----------
  if (wantKind(kinds, 'rules')) {
    for (const rule of bundle.rules) {
      reportForeignExtras(ADAPTER_ID, 'rules', rule.name, rule.extra, diagnostics);
    }
    const projectRules = bundle.rules.filter((r) => r.scope === 'project');
    const userRules = bundle.rules.filter((r) => r.scope === 'user');
    if (projectRules.length > 0) {
      const fallback = planRulesAsInstructionSections(projectRules, ADAPTER_ID, {
        allowNestedDirs: false,
        nestedFileName: 'AGENTS.md',
      });
      diagnostics.push(...fallback.diagnostics);
      for (const sections of fallback.sectionsByDir.values()) {
        ensurePending('AGENTS.md').sections.push(...sections);
      }
    }
    if (userRules.length > 0) {
      const fallback = planRulesAsInstructionSections(userRules, ADAPTER_ID, {
        allowNestedDirs: false,
        nestedFileName: USER_INSTRUCTION_FILE,
      });
      diagnostics.push(...fallback.diagnostics);
      for (const sections of fallback.sectionsByDir.values()) {
        ensurePending(USER_INSTRUCTION_FILE).sections.push(...sections);
      }
    }
  }

  for (const [rel, p] of pending) {
    if (p.bodies.length === 1 && p.sections.length === 0) {
      filesMapPut(files, { path: rel, content: p.bodies[0] ?? '' });
      continue;
    }
    const parts: string[] = [];
    for (const b of p.bodies) if (b.trim().length > 0) parts.push(b.trim());
    for (const s of p.sections) if (s.trim().length > 0) parts.push(s.trim());
    const content = parts.length > 0 ? parts.join('\n\n') + '\n' : '';
    filesMapPut(files, { path: rel, content });
  }

  // ---- skills -------------------------------------------------------------
  if (wantKind(kinds, 'skills')) {
    for (const skill of bundle.skills) {
      reportForeignExtras(ADAPTER_ID, 'skills', skill.name, skill.extra, diagnostics, ['dirName', 'frontmatterName']);
      reportSkillPathsDropped(ADAPTER_ID, skill, diagnostics);
      const sExtra = isPlainObject(skill.extra?.[ADAPTER_ID]) ? skill.extra[ADAPTER_ID] : {};
      const extraFm = copyPlainObject(sExtra.frontmatter);
      let folder = toKebab(skill.name, 'skill');
      if (folder !== skill.name && typeof sExtra.dirName !== 'string') {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill name '${skill.name}' normalized to '${folder}' for Zed skills directory`, skill.name, 'name'),
        );
      }
      const dirName = asString(sExtra.dirName);
      if (dirName && ZED_SKILL_NAME_RE.test(dirName) && dirName.length <= 64) {
        folder = dirName;
      } else if (dirName && dirName.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill directory '${dirName}' is not valid for Zed; normalized to '${folder}'`, skill.name, 'name'),
        );
      }
      if (folder.length > 64) {
        const trimmed = folder.slice(0, 64).replace(/-+$/g, '');
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill directory '${folder}' exceeds Zed's 64-char limit; truncated to '${trimmed}'`, skill.name, 'name'),
        );
        folder = trimmed;
      }

      if (skill.allowedTools !== undefined && skill.allowedTools.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'skills',
            `Skill allowedTools (${skill.allowedTools.join(', ')}) are not supported by Zed skills today; not carried over`,
            skill.name,
            'allowedTools',
          ),
        );
      }
      if (skill.license !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill license '${skill.license}' is not supported by Zed skills today; not carried over`, skill.name, 'license'),
        );
      }
      if (skill.compatibility !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill compatibility is not supported by Zed skills today; not carried over`, skill.name, 'compatibility'),
        );
      }
      if (skill.metadata !== undefined && Object.keys(skill.metadata).length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill metadata is not supported by Zed skills today; not carried over`, skill.name, 'metadata'),
        );
      }

      const fm: Record<string, unknown> = { ...extraFm };
      fm.name = asString(sExtra.frontmatterName) ?? folder;
      if (skill.description.length === 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill '${skill.name}' has no description; Zed requires one`, skill.name, 'description'),
        );
      } else if (skill.description.length > 1024) {
        diagnostics.push(
          diag('warn', 'unverified', 'skills', `Skill '${skill.name}' description exceeds Zed's recommended 1024 characters`, skill.name),
        );
      }
      fm.description = skill.description;
      if (skill.disableModelInvocation !== undefined) {
        fm['disable-model-invocation'] = skill.disableModelInvocation;
      } else {
        delete fm['disable-model-invocation'];
      }
      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, zedPlaceholders, 'skills', skill, diagnostics);
      const content = serializeFrontmatter(fm, bodyText.trim());
      filesMapPut(files, { path: `.agents/skills/${folder}/SKILL.md`, content });
      for (const f of skill.files) {
        if (!safeRelFile(f.path)) {
          diagnostics.push(diag('warn', 'lossy', 'skills', `Supporting file '${f.path}' has an unsafe path and is not carried over`, skill.name, 'files'));
          continue;
        }
        filesMapPut(files, { path: `.agents/skills/${folder}/${f.path}`, content: f.content });
      }
    }
  }

  // ---- commands fallback: manual-only Skills ------------------------------
  if (wantKind(kinds, 'commands')) {
    for (const cmd of bundle.commands) {
      reportForeignExtras(ADAPTER_ID, 'commands', cmd.name, cmd.extra, diagnostics);
      const safeName = toKebab(cmd.name, 'command');
      if (safeName !== cmd.name) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command name '${cmd.name}' normalized to '${safeName}' for Zed skill directory`, cmd.name, 'name'),
        );
      }
      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, zedPlaceholders, 'commands', cmd, diagnostics);
      const rawDesc = cmd.description ?? firstNonEmptyLine(bodyText);
      const description = rawDesc && rawDesc.trim().length > 0 ? rawDesc : `Converted command '${cmd.name}'`;
      const fm: Record<string, unknown> = {
        name: safeName,
        description,
        'disable-model-invocation': true,
      };
      if (cmd.argumentHint !== undefined && cmd.argumentHint.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command argumentHint '${cmd.argumentHint}' has no Zed equivalent; not carried over`, cmd.name, 'argumentHint'),
        );
      }
      if (cmd.model !== undefined) {
        diagnostics.push(
          diag('warn', 'model', 'commands', `Model '${cmd.model}' for command '${cmd.name}' has no Zed command equivalent; dropped`, cmd.name),
        );
      }
      if (cmd.agent !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command agent '${cmd.agent}' is not representable in Zed; not carried over`, cmd.name, 'agent'),
        );
      }
      if (cmd.allowedTools !== undefined && cmd.allowedTools.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'commands',
            `Command allowedTools (${cmd.allowedTools.join(', ')}) are not supported in Zed skills; not carried over`,
            cmd.name,
            'allowedTools',
          ),
        );
      }
      const target = `.agents/skills/${safeName}/SKILL.md`;
      if (files.has(target)) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command '${cmd.name}' converted to a Skill at ${target}, which was already planned by another artifact and was not overwritten`, cmd.name),
        );
        continue;
      }
      const content = serializeFrontmatter(fm, bodyText.trim());
      filesMapPut(files, { path: target, content });
      diagnostics.push(
        diag(
          'warn',
          'approximated',
          'commands',
          `Command '${cmd.name}' has no Zed command file format; converted to a Skill at ${target} with disable-model-invocation: true (manual /skill-name invocation; argument substitution is lost)`,
          cmd.name,
        ),
      );
    }
  }

  // ---- agents -> profiles -------------------------------------------------
  const profilesProject: Record<string, unknown> = {};
  const profilesUser: Record<string, unknown> = {};
  if (wantKind(kinds, 'agents')) {
    for (const agent of sortByName(bundle.agents)) {
      reportForeignExtras(ADAPTER_ID, 'agents', agent.name, agent.extra, diagnostics);
      const aExtra = isPlainObject(agent.extra?.[ADAPTER_ID]) ? agent.extra[ADAPTER_ID] : {};
      const profileExtra = copyPlainObject(aExtra.profile);
      const profile: Record<string, unknown> = { ...profileExtra };

      const fromExtraId = asString(aExtra.profileId);
      let id = fromExtraId ?? toKebab(agent.name, 'agent');
      if (id.length === 0) id = toKebab(agent.name, 'agent');
      if (fromExtraId === undefined && id !== agent.name) {
        diagnostics.push(
          diag('warn', 'lossy', 'agents', `Agent name '${agent.name}' normalized to '${id}' for Zed profile key`, agent.name, 'name'),
        );
      }

      if (agent.description.length > 0) profile.name = agent.description;
      else delete profile.name;

      if (agent.body.trim().length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'agents',
            `Agent '${agent.name}' system prompt cannot be stored in a Zed Agent Profile (profiles have no prompt/persona field); not carried over`,
            agent.name,
            'body',
          ),
        );
      }

      const toolsMap: Record<string, boolean> = {};
      for (const tool of agent.tools ?? []) {
        const parsed = parseRuleString(tool);
        const conv = fromCanonicalTool(ADAPTER_ID, parsed.tool, CTX_EMPTY);
        if (!conv.known) {
          diagnostics.push(
            diag('warn', 'lossy', 'agents', conv.notes[0] ?? `Tool '${tool}' passed through for Zed profile`, agent.name, 'tools'),
          );
        }
        toolsMap[conv.name] = true;
        if (parsed.specifier !== undefined) {
          diagnostics.push(
            diag('warn', 'lossy', 'agents', `Tool specifier in '${tool}' cannot be represented in a Zed profile tool toggle; written as '${conv.name}': true`, agent.name, 'tools'),
          );
        }
      }
      for (const tool of agent.disallowedTools ?? []) {
        const parsed = parseRuleString(tool);
        const conv = fromCanonicalTool(ADAPTER_ID, parsed.tool, CTX_EMPTY);
        if (!conv.known) {
          diagnostics.push(
            diag('warn', 'lossy', 'agents', conv.notes[0] ?? `Tool '${tool}' passed through for Zed profile`, agent.name, 'disallowedTools'),
          );
        }
        toolsMap[conv.name] = false;
        if (parsed.specifier !== undefined) {
          diagnostics.push(
            diag('warn', 'lossy', 'agents', `Tool specifier in '${tool}' cannot be represented in a Zed profile tool toggle; written as '${conv.name}': false, which switches off the whole tool`, agent.name, 'disallowedTools'),
          );
        }
      }
      if (Object.keys(toolsMap).length > 0) profile.tools = toolsMap;

      if (agent.model !== undefined) {
        const wanted = mappedModel(opts.modelMap, ADAPTER_ID, agent.model) ?? agent.model;
        const m = /^([^/\s]+)\/(.+)$/.exec(wanted);
        if (m && m[1] && m[2]) {
          resolveModel(
            ADAPTER_ID,
            'agents',
            agent.name,
            agent.model,
            opts.modelMap,
            diagnostics,
            `Model '${agent.model}' for agent '${agent.name}' mapped to Zed profile.default_model; verify provider/model are valid for Zed`,
          );
          profile.default_model = { provider: m[1], model: m[2] };
        } else {
          const origin = wanted === agent.model ? '' : ` (mapped from '${agent.model}')`;
          diagnostics.push(
            diag(
              'warn',
              'model',
              'agents',
              `Model '${wanted}'${origin} for agent '${agent.name}' cannot be represented as Zed profile.default_model {provider, model}; dropped`,
              agent.name,
            ),
          );
        }
      }
      if (agent.mode !== undefined && agent.mode !== 'primary') {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'agents',
            `Agent mode '${agent.mode}' cannot be represented by a Zed Agent Profile (profiles are primary agent modes); omitted`,
            agent.name,
            'mode',
          ),
        );
      }

      const targetMap = agent.scope === 'user' ? profilesUser : profilesProject;
      if (Object.prototype.hasOwnProperty.call(targetMap, id)) {
        diagnostics.push(
          diag('warn', 'lossy', 'agents', `Agent '${agent.name}' overwrote another planned Zed profile with key '${id}'`, agent.name),
        );
      }
      targetMap[id] = profile;
    }
  }

  // ---- MCP context_servers ------------------------------------------------
  const serversProject: Record<string, unknown> = {};
  const serversUser: Record<string, unknown> = {};
  if (wantKind(kinds, 'mcp')) {
    Object.assign(inferredScope === 'user' ? serversUser : serversProject, copyPlainObject(bundle.extra?.[ADAPTER_ID]?.extensionServers));
    for (const server of sortByName(portableMcpServers(ADAPTER_ID, bundle, diagnostics))) {
      reportForeignExtras(ADAPTER_ID, 'mcp', server.name, server.extra, diagnostics);
      const sExtra = nativeMcpFields(ADAPTER_ID, bundle, server, diagnostics);
      const entry: Record<string, unknown> = { ...sExtra };
      for (const key of ['command', 'args', 'env', 'url', 'headers', 'enabled', 'timeout']) {
        delete entry[key];
      }
      if (server.transport === 'stdio') {
        if (!server.command) {
          diagnostics.push(diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no command for stdio transport; dropped`, server.name));
          continue;
        }
        entry.command = server.command;
        if (server.args && server.args.length > 0) entry.args = server.args;
        if (server.env && Object.keys(server.env).length > 0) entry.env = server.env;
      } else {
        if (!server.url) {
          diagnostics.push(
            diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no url for ${server.transport} transport; dropped`, server.name),
          );
          continue;
        }
        if (server.transport === 'sse') {
          diagnostics.push(
            diag(
              'warn',
              'lossy',
              'mcp',
              `Zed context_servers has no transport/type field; SSE server '${server.name}' written as a remote url (Zed uses MCP HTTP/Streamable HTTP)`,
              server.name,
              'transport',
            ),
          );
        }
        entry.url = server.url;
        if (server.headers && Object.keys(server.headers).length > 0) entry.headers = server.headers;
      }
      if (server.cwd !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has cwd, which Zed context_servers does not document; not carried over`, server.name, 'cwd'),
        );
      }
      if (server.enabled !== undefined) entry.enabled = server.enabled;
      if (server.timeoutMs !== undefined) {
        const seconds = server.timeoutMs / 1000;
        if (seconds > 600) {
          diagnostics.push(
            diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' timeout ${seconds}s exceeds Zed's 600s cap; clamped to 600s`, server.name, 'timeoutMs'),
          );
          entry.timeout = 600;
        } else {
          entry.timeout = seconds;
        }
      }
      if (server.includeTools && server.includeTools.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'mcp',
            `MCP server '${server.name}' includeTools (${server.includeTools.join(', ')}) are not supported by Zed context_servers; not carried over`,
            server.name,
            'includeTools',
          ),
        );
      }
      if (server.excludeTools && server.excludeTools.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'mcp',
            `MCP server '${server.name}' excludeTools (${server.excludeTools.join(', ')}) are not supported by Zed context_servers; not carried over`,
            server.name,
            'excludeTools',
          ),
        );
      }
      const target = server.scope === 'user' ? serversUser : serversProject;
      target[server.name] = entry;
    }
  }

  // ---- permissions -> agent.tool_permissions ------------------------------
  let toolPermissionsOut: Record<string, unknown> | undefined;
  if (wantKind(kinds, 'permissions')) {
    reportForeignBundleExtras(ADAPTER_ID, bundle, diagnostics);
    if (bundle.permissions !== undefined) {
      const perms = bundle.permissions;
      const tp: Record<string, unknown> = {};
      const defaultForEffect = (effect: 'allow' | 'ask' | 'deny'): 'allow' | 'confirm' | 'deny' =>
        effect === 'allow' ? 'allow' : effect === 'ask' ? 'confirm' : 'deny';
      const patternField = (effect: 'allow' | 'ask' | 'deny'): 'always_allow' | 'always_confirm' | 'always_deny' =>
        effect === 'allow' ? 'always_allow' : effect === 'ask' ? 'always_confirm' : 'always_deny';
      interface ZedPattern {
        pattern: string;
        case_sensitive?: true;
      }
      interface ToolPermEntry {
        default?: 'allow' | 'confirm' | 'deny';
        always_allow?: ZedPattern[];
        always_confirm?: ZedPattern[];
        always_deny?: ZedPattern[];
      }
      const toolEntries = new Map<string, ToolPermEntry>();
      const getEntry = (key: string): ToolPermEntry => {
        let entry = toolEntries.get(key);
        if (!entry) {
          entry = {};
          toolEntries.set(key, entry);
        }
        return entry;
      };

      type ZedPermissionMapping =
        | { kind: 'globalDefault'; value: 'allow' | 'confirm' | 'deny' }
        | { kind: 'toolDefault'; zedKey: string; value: 'allow' | 'confirm' | 'deny' }
        | {
            kind: 'pattern';
            zedKey: string;
            field: 'always_allow' | 'always_confirm' | 'always_deny';
            pattern: string;
            caseSensitive: boolean;
          };
      const foreign = bundle.source !== ADAPTER_ID;
      for (const effect of ['allow', 'ask', 'deny'] as const) {
        const mappedRules = planPermissionEffect<ZedPermissionMapping>(
          ADAPTER_ID,
          effect,
          perms[effect],
          diagnostics,
          {
            roundTrip: foreign
              ? undefined
              : {
                  keepUnknown: ({ tool, specifier }) =>
                    specifier === undefined || specifier === '*'
                      ? { kind: 'toolDefault', zedKey: tool, value: defaultForEffect(effect) }
                      : { kind: 'pattern', zedKey: tool, field: patternField(effect), pattern: specifier, caseSensitive: false },
                },
            extraTools: ['*'],
            mapRule: (parsed, rule) => {
              if (parsed.tool === '*') {
                const value = defaultForEffect(effect);
                diagnostics.push(
                  diag(
                    'warn',
                    'approximated',
                    'permissions',
                    `Permission rule '${rule}' (${effect}) approximated as Zed agent.tool_permissions.default '${value}'`,
                    rule,
                  ),
                );
                return { kind: 'globalDefault', value };
              }
              const zedKey = canonicalToolToZedPermissionKey(parsed.tool);
              if (!zedKey) {
                diagnostics.push(
                  permissionDropDiagnostic(
                    effect,
                    rule,
                    `Permission rule '${rule}' (${effect}) has no Zed tool_permissions key equivalent; dropped`,
                  ),
                );
                return undefined;
              }
              if (foreign && parsed.tool.startsWith('mcp:')) {
                if (/[*?]/.test(parsed.tool)) {
                  diagnostics.push(
                    permissionDropDiagnostic(effect, rule, `Permission rule '${rule}' (${effect}): Zed documents keys for single MCP tools only, no wildcards; dropped`),
                  );
                  return undefined;
                }
                if (parsed.specifier !== undefined && !withoutPattern(effect, rule, 'Zed', diagnostics)) return undefined;
              }
              if (parsed.tool.startsWith('mcp:') || parsed.specifier === undefined || parsed.specifier === '*') {
                const value = defaultForEffect(effect);
                if (parsed.specifier !== undefined) {
                  diagnostics.push(
                    diag(
                      'warn',
                      'approximated',
                      'permissions',
                      `Permission rule '${rule}' (${effect}) approximated as Zed tool_permissions.tools['${zedKey}'].default '${value}'${
                        parsed.tool.startsWith('mcp:') ? ' (MCP pattern rules match the empty string)' : ''
                      }`,
                      rule,
                    ),
                  );
                }
                return { kind: 'toolDefault', zedKey, value };
              }
              // Where everything else is denied, an `ask` rule is an exception and must not cover more either.
              const isException = effect === 'allow' || (effect === 'ask' && perms.deny.some((other) => other === '*' || other === parsed.tool));
              const pattern = foreign ? zedRegex(effect, parsed.tool, parsed.specifier, isException) : parsed.specifier;
              if (pattern === undefined) {
                diagnostics.push(permissionDropDiagnostic(effect, rule, `Permission rule '${rule}' (${effect}): this pattern has no Zed equivalent; dropped`));
                return undefined;
              }
              const field = patternField(effect);
              diagnostics.push(
                diag(
                  'warn',
                  'approximated',
                  'permissions',
                  `Permission rule '${rule}' (${effect}) approximated as Zed tool_permissions.tools['${zedKey}'].${field} regex '${pattern}'`,
                  rule,
                ),
              );
              if (foreign && zedKey === 'fetch') {
                const risk = effect === 'allow' ? '' : `; if it is not the URL, this ${WEAKENED}`;
                diagnostics.push(
                  diag('warn', 'unverified', 'permissions', `Permission rule '${rule}' (${effect}): Zed does not document what 'fetch' patterns are matched against${risk}`, rule),
                );
              }
              // Zed ignores case by default, so an `allow` pattern would match more than it did.
              return { kind: 'pattern', zedKey, field, pattern, caseSensitive: foreign && isException && !parsed.specifier.startsWith('domain:') };
            },
            key: (mapped) => {
              if (mapped.kind === 'globalDefault') return `global:${mapped.value}`;
              if (mapped.kind === 'toolDefault') return `tool:${mapped.zedKey}:default:${mapped.value}`;
              return `pattern:${mapped.zedKey}:${mapped.field}:${mapped.pattern}`;
            },
          },
        );
        for (const mapped of mappedRules) {
          if (mapped.kind === 'globalDefault') {
            tp.default = mapped.value;
          } else if (mapped.kind === 'toolDefault') {
            getEntry(mapped.zedKey).default = mapped.value;
          } else {
            const entry = getEntry(mapped.zedKey);
            entry[mapped.field] ??= [];
            entry[mapped.field]!.push({ pattern: mapped.pattern, ...(mapped.caseSensitive ? { case_sensitive: true } : {}) });
          }
        }
      }

      if (toolEntries.size > 0) {
        const toolsOut: Record<string, unknown> = {};
        for (const [key, entry] of toolEntries) {
          const out: Record<string, unknown> = {};
          if (entry.default !== undefined) out.default = entry.default;
          if (entry.always_deny !== undefined) out.always_deny = entry.always_deny;
          if (entry.always_confirm !== undefined) out.always_confirm = entry.always_confirm;
          if (entry.always_allow !== undefined) out.always_allow = entry.always_allow;
          toolsOut[key] = out;
        }
        tp.tools = toolsOut;
      }
      if (Object.keys(tp).length > 0) toolPermissionsOut = tp;
    }
  }

  // ---- settings files -----------------------------------------------------
  const zedBundleExtra = isPlainObject(bundle.extra?.[ADAPTER_ID]) ? bundle.extra[ADAPTER_ID] : {};
  const ownSettingsExtra = copyPlainObject(zedBundleExtra.settings);
  const ownAgentExtra = copyPlainObject(zedBundleExtra.agentSettings);
  const anySettingsKind =
    wantKind(kinds, 'mcp') || wantKind(kinds, 'agents') || wantKind(kinds, 'permissions');
  const settingsTargets = new Set<string>();
  if (Object.keys(profilesProject).length > 0 || Object.keys(serversProject).length > 0) {
    settingsTargets.add(PROJECT_SETTINGS);
  }
  if (Object.keys(profilesUser).length > 0 || Object.keys(serversUser).length > 0) {
    settingsTargets.add(USER_SETTINGS);
  }
  if (toolPermissionsOut !== undefined) settingsTargets.add(primarySettingsRel);
  if (
    anySettingsKind &&
    (Object.keys(ownSettingsExtra).length > 0 || Object.keys(ownAgentExtra).length > 0)
  ) {
    settingsTargets.add(primarySettingsRel);
  }

  for (const rel of settingsTargets) {
    const out: Record<string, unknown> = {};
    const isPrimary = rel === primarySettingsRel;
    if (isPrimary) Object.assign(out, ownSettingsExtra);
    let agentObj: Record<string, unknown> = {};
    if (isPrimary && isPlainObject(out.agent)) {
      agentObj = copyPlainObject(out.agent);
    }
    if (isPrimary) Object.assign(agentObj, ownAgentExtra);
    const profiles =
      rel === PROJECT_SETTINGS ? profilesProject : rel === USER_SETTINGS ? profilesUser : {};
    if (Object.keys(profiles).length > 0) agentObj.profiles = profiles;
    if (isPrimary && toolPermissionsOut !== undefined) agentObj.tool_permissions = toolPermissionsOut;
    if (Object.keys(agentObj).length > 0) out.agent = agentObj;
    const servers =
      rel === PROJECT_SETTINGS ? serversProject : rel === USER_SETTINGS ? serversUser : {};
    if (Object.keys(servers).length > 0) out.context_servers = servers;
    if (Object.keys(out).length === 0) continue;
    filesMapPut(files, {
      path: rel,
      content: JSON.stringify(stripUndefinedDeep(out), null, 2) + '\n',
      merge: 'json',
    });
  }

  // ---- hooks: not supported -> dropped ------------------------------------
  if (wantKind(kinds, 'hooks')) {
    for (const hook of bundle.hooks) {
      reportForeignExtras(ADAPTER_ID, 'hooks', hookItemName(hook), hook.extra, diagnostics);
      diagnostics.push(
        diag(
          'warn',
          'dropped',
          'hooks',
          `Zed has no user-facing agent lifecycle hook system; hook for event '${hook.event}' (${hook.type} handler) cannot be converted and was dropped`,
          hookItemName(hook),
        ),
      );
    }
  }

  return { files: [...files.values()], diagnostics };
}

// ---------------------------------------------------------------------------
// Adapter export
// ---------------------------------------------------------------------------

export const zedAdapter: Adapter = {
  id: ADAPTER_ID,
  displayName: 'Zed',
  status: 'active',
  supports: {
    instructions: 'partial',
    rules: 'none',
    skills: 'partial',
    commands: 'none',
    agents: 'partial',
    mcp: 'partial',
    hooks: 'none',
    permissions: 'partial',
  },
  async detect(root: string): Promise<boolean> {
    return (
      (await pathExists(path.join(root, '.zed'))) ||
      (await pathExists(path.join(root, '.rules')))
    );
  },
  read,
  plan,
};

export default zedAdapter;
