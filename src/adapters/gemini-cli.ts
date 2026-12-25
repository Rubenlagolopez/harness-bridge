/**
 * Google Gemini CLI adapter (authoritative reference:
 * docs/research-final/gemini-cli.md).
 *
 * Reads/writes:
 *  - instructions: GEMINI.md (+ nested, configured context.fileName names;
 *    user scope ~/.gemini/GEMINI.md; @imports kept as text)
 *  - rules: none native -> fallback sections in GEMINI.md / nested GEMINI.md
 *  - skills: .gemini/skills/<name>/SKILL.md (+ .agents/skills alias on read;
 *    only name + description are documented frontmatter fields)
 *  - commands: .gemini/commands/**\/*.toml (prompt + description; Gemini
 *    placeholders {{args}}, !{...}, @{...})
 *  - agents: .gemini/agents/*.md (local|remote, tools, inline mcpServers,
 *    model, temperature, max_turns, timeout_mins)
 *  - mcp: .gemini/settings.json mcpServers (command/url/httpUrl)
 *  - hooks: .gemini/settings.json hooks (array of groups per event; command
 *    handlers only)
 *  - permissions: .gemini/policies/*.toml policy rules (best effort) plus
 *    settings.json tools.allowed/confirmationRequired/exclude on read
 */

import * as path from 'node:path';
import { stringify as stringifyToml } from 'smol-toml';
import {
  ALL_KINDS,
  canonicalToolList,
  claimName,
  copyPlainObject,
  createBundle,
  diag,
  ensurePendingInstructionFile,
  filesMapPut,
  harnessToolList,
  hookItemName,
  isPlainObject,
  joinPath,
  kebabFromPath,
  mergeBundleExtra,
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
  resolveHookMatcher,
  resolveModel,
  safeRelFile,
  setItemExtra,
  sortByName,
  stripUndefinedDeep,
  toKebab,
  trimBody,
  wantKind,
  readHookMatcher,
} from './common.js';
import { BROAD_RULES_ARE_DEFAULTS, commandPattern, commandPrefix } from './permission-rules.js';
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
  registerToolMap,
  toCanonicalRule,
  toCanonicalTool,
  type ToolContext,
} from '../ir/tools.js';
import {
  fromCanonicalEvent,
  registerEventMap,
  toCanonicalEvent,
} from '../ir/events.js';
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
  readTomlIfExists,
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
  Permissions,
  PlannedFile,
  PlanOptions,
  Scope,
  Skill,
  SkillFile,
} from '../ir/types.js';

// ---------------------------------------------------------------------------
// Tool / event / placeholder registration
// ---------------------------------------------------------------------------

registerToolMap('gemini-cli', {
  toCanonical: {
    '*': '*',
    run_shell_command: 'bash',
    read_file: 'read',
    read_many_files: 'read',
    write_file: 'write',
    replace: 'edit',
    grep_search: 'grep',
    search_file_content: 'grep',
    glob: 'glob',
    list_directory: 'list',
    web_fetch: 'webfetch',
    google_web_search: 'websearch',
    write_todos: 'todo',
    activate_skill: 'skill',
  },
  fromCanonical: {
    '*': '*',
    read: 'read_file',
    write: 'write_file',
    edit: 'replace',
    bash: 'run_shell_command',
    grep: 'grep_search',
    glob: 'glob',
    list: 'list_directory',
    webfetch: 'web_fetch',
    websearch: 'google_web_search',
    todo: 'write_todos',
    skill: 'activate_skill',
  },
  mcp: {
    toCanonical(raw: string): string | undefined {
      if (raw === 'mcp_*') return 'mcp:*:*';
      const m = /^mcp_([^_]+)_(.+)$/.exec(raw);
      if (!m) return undefined;
      return `mcp:${m[1]}:${m[2]}`;
    },
    fromCanonical(server: string, tool: string): string {
      if (server === '*' && tool === '*') return 'mcp_*';
      return `mcp_${server}_${tool}`;
    },
  },
});

registerEventMap(
  'gemini-cli',
  {
    sessionStart: 'SessionStart',
    sessionEnd: 'SessionEnd',
    userPromptSubmit: 'BeforeAgent',
    preToolUse: 'BeforeTool',
    postToolUse: 'AfterTool',
    stop: 'AfterAgent',
    preCompact: 'PreCompress',
    notification: 'Notification',
  },
  {
    // docs/research-final/gemini-cli.md:382: matcher is a regex for tool
    // events (BeforeTool/AfterTool) and an exact string for lifecycle events.
    // Event-specific values are documented at lines 393-394 (SessionStart
    // source, SessionEnd reason, PreCompress trigger, notification_type).
    sessionStart: 'sessionStartReason',
    sessionEnd: 'sessionEndReason',
    preToolUse: 'toolName',
    postToolUse: 'toolName',
    preCompact: 'compactTrigger',
    notification: 'notificationType',
    userPromptSubmit: 'lifecycle',
    stop: 'lifecycle',
  },
);

function geminiToCanonicalText(text: string): string {
  let out = '';
  let i = 0;
  let prevTokenEnd = -1;
  while (i < text.length) {
    const ch = text[i]!;
    if ((ch === '!' || ch === '@') && text[i + 1] === '{') {
      let depth = 0;
      let j = i + 1;
      let closed = -1;
      while (j < text.length) {
        const c = text[j]!;
        if (c === '{') depth += 1;
        else if (c === '}') {
          depth -= 1;
          if (depth === 0) {
            closed = j;
            break;
          }
        }
        j += 1;
      }
      if (closed !== -1) {
        const inner = text.slice(i + 2, closed);
        if (inner.includes('{{args}}') || (ch === '@' && /[{}]/.test(inner))) {
          // Canonical tokens cannot nest (e.g. !{grep -r {{args}} .}), so
          // preserve the block literally for same-harness round-trip.
          out += text.slice(i, closed + 1);
        } else if (ch === '!') {
          out += `{{SHELL:${inner}}}`;
        } else {
          out += `{{FILE:${inner}}}`;
        }
        i = closed + 1;
        prevTokenEnd = i;
        continue;
      }
    }
    if (text.startsWith('{{args}}', i)) {
      // Respect backslash escaping: `\{{args}}` stays literal.
      let backslashes = 0;
      for (let k = i - 1; k >= 0 && text[k] === '\\'; k -= 1) backslashes += 1;
      const prev = i > 0 ? text[i - 1] : undefined;
      const adjacent = i === prevTokenEnd;
      const prevIsWord = prev !== undefined && /[A-Za-z0-9_]/.test(prev);
      if (backslashes % 2 === 0 && (!prevIsWord || adjacent)) {
        out += '{{ARGS}}';
        i += '{{args}}'.length;
        prevTokenEnd = i;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

export const geminiCliPlaceholders: PlaceholderCodec = {
  id: 'gemini-cli',
  // Commands are TOML prompt templates; skills are plain SKILL.md files.
  supports: { skills: [], commands: ['args', 'shell', 'file'] },
  toCanonical(text: string): string {
    // Gemini CLI substitutes templates (including !{...}/@{...}/{{args}}) even
    // inside Markdown code fences, so unlike the other codecs we transform the
    // entire prompt text (the fixture /git:commit relies on this).
    return geminiToCanonicalText(text);
  },
  fromCanonical(text: string): { text: string; diagnostics: { code: 'lossy' | 'dropped'; message: string }[] } {
    const diagnostics: { code: 'lossy' | 'dropped'; message: string }[] = [];
    const out = replaceCanonicalPlaceholders(text, (token) => {
      switch (token.type) {
        case 'args':
          return '{{args}}';
        case 'arg':
          diagnostics.push({
            code: 'lossy',
            message: `Gemini CLI custom commands have a single {{args}} placeholder; positional ${token.raw} replaced with readable text`,
          });
          return placeholderFallback(token);
        case 'argname':
          diagnostics.push({
            code: 'lossy',
            message: `Gemini CLI custom commands have a single {{args}} placeholder; named ${token.raw} replaced with readable text`,
          });
          return placeholderFallback(token);
        case 'shell':
          return `!{${token.command}}`;
        case 'file':
          return `@{${token.path}}`;
        case 'input':
          diagnostics.push({
            code: 'lossy',
            message: `Gemini CLI has no named input placeholder for ${token.raw}; replaced with readable text`,
          });
          return placeholderFallback(token);
      }
    });
    return { text: out, diagnostics };
  },
};
registerPlaceholderCodec('gemini-cli', geminiCliPlaceholders);

const ADAPTER_ID = 'gemini-cli' as const;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function safeRelPathNoExt(rel: string): boolean {
  return safeRelFile(rel);
}

/** Gemini CLI skills document no placeholder substitution syntax. */
const geminiSkillPlaceholders: Pick<PlaceholderCodec, 'supports' | 'fromCanonical'> = {
  supports: { skills: [], commands: [] },
  fromCanonical(text: string) {
    const diagnostics: { code: 'lossy' | 'dropped'; message: string }[] = [];
    const out = replaceCanonicalPlaceholders(text, (token) => {
      diagnostics.push({
        code: 'lossy',
        message: `Gemini CLI skills have no placeholder substitution syntax; ${token.raw} replaced with readable text`,
      });
      return placeholderFallback(token);
    });
    return { text: out, diagnostics };
  },
};

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

async function loadSettings(root: string, bundle: Bundle): Promise<Record<string, unknown>> {
  const rel = '.gemini/settings.json';
  const res = await readJsonStrictIfExists(path.join(root, '.gemini', 'settings.json'));
  if (!res.exists) return {};
  if (res.error) {
    bundle.diagnostics.push(
      diag(
        'warn',
        'parse-error',
        'permissions',
        `${rel} is not valid JSON: ${res.error}; mcpServers, hooks and settings skipped`,
        rel,
      ),
    );
    return {};
  }
  if (!isPlainObject(res.value)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'permissions', `${rel} top-level value is not an object; skipped`, rel),
    );
    return {};
  }
  return res.value;
}

async function readInstructions(
  root: string,
  scope: Scope,
  settings: Record<string, unknown>,
  bundle: Bundle,
): Promise<void> {
  const context = isPlainObject(settings.context) ? settings.context : {};
  let names = asStringList(context.fileName, { split: 'comma' }) ?? [];
  names = names.filter((n) => n.length > 0 && !n.includes('/') && !n.includes('\\') && n !== '.' && n !== '..');
  if (names.length === 0) names = ['GEMINI.md'];
  const dedupedNames = [...new Set(names)];
  const instructions: Instruction[] = [];

  if (scope === 'user') {
    for (const name of dedupedNames) {
      const rel = `.gemini/${name}`;
      const text = await readTextIfExists(path.join(root, '.gemini', name));
      if (text === undefined) continue;
      const ins: Instruction = {
        name: kebabFromPath(rel, false),
        scope,
        sourcePath: rel,
        dir: '',
        body: text,
      };
      setItemExtra(ins, ADAPTER_ID, { file: rel });
      instructions.push(ins);
    }
  } else {
    const dirs = [
      '',
      ...(await walkDirs(root, {
        skipDirs: ['.gemini', '.agents', '.codex', '.claude', '.opencode', 'dist', 'build', 'out', 'vendor', '.next'],
      })),
    ];
    for (const dir of dirs) {
      for (const name of dedupedNames) {
        const rel = joinPath(dir, name);
        const text = await readTextIfExists(path.join(root, ...rel.split('/')));
        if (text === undefined) continue;
        const ins: Instruction = {
          name: kebabFromPath(rel, false),
          scope,
          sourcePath: rel,
          dir,
          body: text,
        };
        setItemExtra(ins, ADAPTER_ID, { file: rel });
        instructions.push(ins);
      }
    }
  }
  bundle.instructions.push(...instructions);
}

async function readSkills(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const roots = [
    { abs: path.join(root, '.gemini', 'skills'), label: '.gemini/skills' },
    { abs: path.join(root, '.agents', 'skills'), label: '.agents/skills' },
  ];
  const byName = new Map<string, Skill>();
  const taken = new Map<string, string>();
  for (const source of roots) {
    const files = await walkFiles(source.abs);
    const skillFiles = files.filter((rel) => {
      const segs = rel.split('/');
      return rel === 'SKILL.md' || (segs.length === 2 && segs[1] === 'SKILL.md');
    });
    for (const rel of skillFiles) {
      const inRoot = rel === 'SKILL.md'; // the skills folder itself is the skill (gemini-cli.md:109)
      const folderName = inRoot ? 'skills' : (rel.split('/')[0] ?? '');
      if (folderName.length === 0) continue;
      const sourcePath = `${source.label}/${rel}`;
      const text = (await readTextIfExists(path.join(source.abs, ...rel.split('/')))) ?? '';
      const parsed = parseFrontmatter(text);
      if (parsed.error) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'skills', `Skill '${folderName}' has invalid frontmatter: ${parsed.error}; skipped`, folderName),
        );
        continue;
      }
      const data = parsed.data;
      const rawName = asString(data.name);
      const description = asString(data.description);
      if (rawName === undefined || rawName.trim().length === 0 || description === undefined || description.trim().length === 0) {
        bundle.diagnostics.push(
          diag(
            'warn',
            'parse-error',
            'skills',
            `Skill '${folderName}' is missing required 'name' or 'description' frontmatter; skipped`,
            folderName,
          ),
        );
        continue;
      }
      const kebab = toKebab(rawName, 'skill');
      const name = claimName(taken, kebab, rawName);
      if (name !== kebab) bundle.diagnostics.push(renamedDiagnostic('skills', kebab, name, sourcePath));
      const skill: Skill = {
        name,
        scope,
        sourcePath,
        description,
        body: trimBody(parsed.body),
        files: [],
      };
      const extraFm: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(data)) {
        if (k === 'name' || k === 'description') continue;
        extraFm[k] = v;
      }
      const extra: Record<string, unknown> = { frontmatter: extraFm };
      if (!inRoot && folderName !== name) extra.dirName = folderName;
      if (inRoot ? rawName !== name : rawName !== folderName) extra.frontmatterName = rawName;
      setItemExtra(skill, ADAPTER_ID, extra);

      const prefix = `${folderName}/`;
      const supporting: SkillFile[] = [];
      for (const f of files) {
        if (inRoot || !f.startsWith(prefix)) continue;
        const inner = f.slice(prefix.length);
        if (inner === 'SKILL.md') continue;
        if (!safeRelFile(inner)) continue;
        const bytes = await readBytesIfExists(path.join(source.abs, ...f.split('/')));
        if (bytes !== undefined) supporting.push({ path: inner, content: bytes });
      }
      supporting.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      skill.files = supporting;
      if (byName.has(name) && source.label === '.agents/skills') {
        bundle.diagnostics.push(
          diag(
            'info',
            'lossy',
            'skills',
            `Skill '${name}' in .agents/skills overrides the earlier .gemini/skills entry (alias precedence)`,
            name,
          ),
        );
      }
      byName.set(name, skill);
    }
  }
  bundle.skills.push(...sortByName([...byName.values()]));
}

async function readCommands(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const commandsRoot = path.join(root, '.gemini', 'commands');
  const files = (await walkFiles(commandsRoot)).filter((f) => f.toLowerCase().endsWith('.toml'));
  const commands: Command[] = [];
  for (const rel of files) {
    const rawPath = rel.replace(/\.toml$/i, '');
    const name = kebabFromPath(rawPath);
    const sourcePath = `.gemini/commands/${rel}`;
    const res = await readTomlIfExists(path.join(commandsRoot, ...rel.split('/')));
    if (!res.exists) continue;
    if (res.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'commands', `Command '${name}' is not valid TOML: ${res.error}; skipped`, name),
      );
      continue;
    }
    if (!isPlainObject(res.value)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'commands', `Command '${name}' top-level value is not a table; skipped`, name),
      );
      continue;
    }
    const data = res.value;
    const prompt = asString(data.prompt);
    if (prompt === undefined) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'commands', `Command '${name}' is missing required string 'prompt'; skipped`, name),
      );
      continue;
    }
    const [nested] = /[!@]\{[^{}]*\{\{args\}\}[^{}]*\}/.exec(prompt) ?? [];
    if (nested !== undefined) {
      bundle.diagnostics.push(diag('warn', 'lossy', 'commands', `Command '${name}' has arguments inside a block, '${nested}', which only Gemini CLI fills in; another harness gets it as text`, name, 'body'));
    }
    const cmd: Command = {
      name,
      scope,
      sourcePath,
      body: geminiCliPlaceholders.toCanonical(trimBody(prompt)),
    };
    const description = asString(data.description);
    if (description !== undefined) cmd.description = description;
    const extraFields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (k === 'prompt' || k === 'description') continue;
      extraFields[k] = v;
    }
    const extra: Record<string, unknown> = { fields: extraFields };
    if (rawPath !== name) extra.file = rawPath;
    setItemExtra(cmd, ADAPTER_ID, extra);
    commands.push(cmd);
  }
  bundle.commands.push(...sortByName(commands));
}

async function readAgents(
  root: string,
  scope: Scope,
  bundle: Bundle,
  ctx: ToolContext,
): Promise<void> {
  const agentsRoot = path.join(root, '.gemini', 'agents');
  const files = (await walkFiles(agentsRoot)).filter((f) => f.toLowerCase().endsWith('.md'));
  const agents: Agent[] = [];
  for (const rel of files) {
    const sourcePath = `.gemini/agents/${rel}`;
    const text = (await readTextIfExists(path.join(agentsRoot, ...rel.split('/')))) ?? '';
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', `Agent file '${rel}' has invalid frontmatter: ${parsed.error}; skipped`, rel),
      );
      continue;
    }
    const data = parsed.data;
    const rawName = asString(data.name);
    if (rawName === undefined || rawName.trim().length === 0) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', `Agent file '${rel}' is missing required frontmatter 'name'; skipped`, rel),
      );
      continue;
    }
    const description = asString(data.description);
    if (description === undefined) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', `Agent '${rawName}' is missing required 'description'; skipped`, rel),
      );
      continue;
    }
    const name = toKebab(rawName, 'agent');
    if (name !== rawName) {
      bundle.diagnostics.push(
        diag('warn', 'lossy', 'agents', `Agent name '${rawName}' normalized to kebab-case '${name}'`, rawName, 'name'),
      );
    }
    const agent: Agent = {
      name,
      scope,
      sourcePath,
      description,
      body: trimBody(parsed.body),
    };
    const extra: Record<string, unknown> = {};
    if (rawName !== name) extra.originalName = rawName;
    const relNoExt = rel.replace(/\.(md|markdown)$/i, '');
    if (relNoExt !== name) extra.fileName = relNoExt;

    const model = asString(data.model);
    if (model !== undefined) agent.model = model;

    if (data.kind !== undefined) {
      const kind = asString(data.kind);
      if (kind === 'local' || kind === 'remote') {
        extra.kind = kind;
      } else {
        bundle.diagnostics.push(
          diag(
            'warn',
            'parse-error',
            'agents',
            `Agent '${name}' has invalid kind '${kind ?? ''}' (expected local or remote); field skipped`,
            name,
          ),
        );
      }
    }

    if (data.tools !== undefined) {
      const tools = canonicalToolList(ADAPTER_ID, data.tools, 'agents', name, bundle.diagnostics, ctx, 'tools');
      if (tools !== undefined) agent.tools = tools;
      else {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'agents', `Agent '${name}' has an invalid 'tools' list; skipped`, name),
        );
      }
    }

    if (data.mcpServers !== undefined) {
      if (isPlainObject(data.mcpServers)) {
        extra.mcpServers = stripUndefinedDeep(data.mcpServers);
      } else {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'agents', `Agent '${name}' has a non-object 'mcpServers'; field skipped`, name),
        );
      }
    }

    for (const field of ['temperature', 'max_turns', 'timeout_mins'] as const) {
      if (data[field] === undefined) continue;
      if (typeof data[field] === 'number' && Number.isFinite(data[field])) {
        extra[field] = data[field];
      } else {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'agents', `Agent '${name}' has a non-numeric '${field}'; field skipped`, name),
        );
      }
    }

    const mappedKeys = new Set([
      'name',
      'description',
      'kind',
      'tools',
      'mcpServers',
      'model',
      'temperature',
      'max_turns',
      'timeout_mins',
    ]);
    const extraFm: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (mappedKeys.has(k)) continue;
      extraFm[k] = v;
    }
    if (Object.keys(extraFm).length > 0) extra.frontmatter = extraFm;
    setItemExtra(agent, ADAPTER_ID, extra);
    agents.push(agent);
  }
  bundle.agents.push(...sortByName(agents));
}

/** True when the global `mcp.excluded` / `mcp.allowed` lists switch the server off. */
function serverIsBlocked(settings: Record<string, unknown>, name: string): boolean {
  const mcp = isPlainObject(settings.mcp) ? settings.mcp : {};
  const allowed = asStringList(mcp.allowed);
  return asStringList(mcp.excluded)?.includes(name) === true || (allowed !== undefined && !allowed.includes(name));
}

function readMcp(scope: Scope, settings: Record<string, unknown>, bundle: Bundle): void {
  const raw = settings.mcpServers;
  if (raw === undefined) return;
  if (!isPlainObject(raw)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'mcp', '.gemini/settings.json "mcpServers" is not an object; skipped', 'mcpServers'),
    );
    return;
  }
  const servers: McpServer[] = [];
  for (const [name, entryRaw] of Object.entries(raw)) {
    if (!isPlainObject(entryRaw)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'mcp', `MCP server '${name}' is not an object; skipped`, name),
      );
      continue;
    }
    const entry = entryRaw;
    const httpUrl = asString(entry.httpUrl);
    const url = asString(entry.url);
    const command = asString(entry.command);
    let transport: McpServer['transport'];
    let primaryKey: 'httpUrl' | 'url' | 'command';
    if (httpUrl !== undefined && httpUrl.length > 0) {
      transport = 'http';
      primaryKey = 'httpUrl';
    } else if (url !== undefined && url.length > 0) {
      transport = 'sse';
      primaryKey = 'url';
    } else if (command !== undefined && command.length > 0) {
      transport = 'stdio';
      primaryKey = 'command';
    } else {
      bundle.diagnostics.push(
        diag(
          'warn',
          'parse-error',
          'mcp',
          `MCP server '${name}' has none of 'command', 'url' or 'httpUrl'; skipped`,
          name,
        ),
      );
      continue;
    }
    const server: McpServer = { name, scope, sourcePath: '.gemini/settings.json', transport };
    if (serverIsBlocked(settings, name)) server.enabled = false;
    const used = new Set<string>(['headers', 'timeout', 'includeTools', 'excludeTools']);
    if (transport === 'stdio') {
      server.command = command!;
      used.add('command');
      if (entry.args !== undefined) {
        const args = asArguments(entry.args);
        if (args && args.length > 0) server.args = args;
        used.add('args');
      }
      if (entry.env !== undefined) {
        const env = asStringRecord(entry.env);
        if (env && Object.keys(env).length > 0) server.env = env;
        used.add('env');
      }
      if (entry.cwd !== undefined) {
        const cwd = asString(entry.cwd);
        if (cwd !== undefined) server.cwd = cwd;
        used.add('cwd');
      }
    } else {
      server.url = transport === 'http' ? httpUrl! : url!;
      used.add(primaryKey);
    }
    if (entry.headers !== undefined) {
      const headers = asStringRecord(entry.headers);
      if (headers && Object.keys(headers).length > 0) server.headers = headers;
      used.add('headers');
    }
    if (typeof entry.timeout === 'number' && Number.isFinite(entry.timeout)) {
      server.timeoutMs = entry.timeout;
      used.add('timeout');
    }
    if (entry.includeTools !== undefined) {
      const list = asStringList(entry.includeTools, { split: 'comma' });
      if (list && list.length > 0) server.includeTools = list;
      used.add('includeTools');
    }
    if (entry.excludeTools !== undefined) {
      const list = asStringList(entry.excludeTools, { split: 'comma' });
      if (list && list.length > 0) server.excludeTools = list;
      used.add('excludeTools');
    }
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entry)) {
      if (used.has(k)) continue;
      extra[k] = v;
    }
    promoteMcpFields(ADAPTER_ID, server, extra);
    setItemExtra(server, ADAPTER_ID, extra);
    servers.push(server);
  }
  bundle.mcpServers.push(...sortByName(servers));
}

function readHooks(
  scope: Scope,
  settings: Record<string, unknown>,
  bundle: Bundle,
  ctx: ToolContext,
): void {
  const hooksRaw = settings.hooks;
  if (hooksRaw === undefined) return;
  if (!isPlainObject(hooksRaw)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'hooks', '.gemini/settings.json "hooks" is not an object; skipped', '.gemini/settings.json'),
    );
    return;
  }
  for (const [eventRaw, groupsRaw] of Object.entries(hooksRaw)) {
    if (!Array.isArray(groupsRaw)) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'parse-error',
          'hooks',
          `Hooks for event '${eventRaw}' must be an array of hook groups; skipped`,
          eventRaw,
        ),
      );
      continue;
    }
    for (const groupRaw of groupsRaw) {
      if (!isPlainObject(groupRaw)) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'hooks', `Hook group for '${eventRaw}' is not an object; skipped`, eventRaw),
        );
        continue;
      }
      for (const k of Object.keys(groupRaw)) {
        if (k === 'matcher' || k === 'sequential' || k === 'hooks') continue;
        bundle.diagnostics.push(
          diag('warn', 'lossy', 'hooks', `Unknown hook group field '${k}' for event '${eventRaw}' not carried over`, eventRaw, k),
        );
      }
      const matcherRaw = asString(groupRaw.matcher);
      let sequential: boolean | undefined;
      if (groupRaw.sequential !== undefined) {
        sequential = asBoolean(groupRaw.sequential);
        if (sequential === undefined) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'hooks', `Hook group for '${eventRaw}' has non-boolean 'sequential'; ignored`, eventRaw),
          );
        }
      }
      if (!Array.isArray(groupRaw.hooks)) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'hooks', `Hook group for '${eventRaw}' has no hooks array; skipped`, eventRaw),
        );
        continue;
      }
      for (const handlerRaw of groupRaw.hooks) {
        if (!isPlainObject(handlerRaw)) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'hooks', `Hook handler for '${eventRaw}' is not an object; skipped`, eventRaw),
          );
          continue;
        }
        const typeRaw = asString(handlerRaw.type);
        if (typeRaw !== 'command') {
          bundle.diagnostics.push(
            diag(
              'warn',
              'dropped',
              'hooks',
              `Gemini CLI supports only 'command' hook handlers; handler type '${typeRaw ?? ''}' for event '${eventRaw}' dropped`,
              eventRaw,
            ),
          );
          continue;
        }
        const cmd = asString(handlerRaw.command);
        if (cmd === undefined) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'hooks', `Command hook for event '${eventRaw}' has no command; skipped`, eventRaw),
          );
          continue;
        }
        const hook: Hook = {
          event: toCanonicalEvent(ADAPTER_ID, eventRaw),
          type: 'command',
          command: cmd,
          scope,
          sourcePath: '.gemini/settings.json',
        };
        if (matcherRaw !== undefined) hook.matcher = readHookMatcher(ADAPTER_ID, hook.event, matcherRaw, ctx);
        if (typeof handlerRaw.timeout === 'number' && Number.isFinite(handlerRaw.timeout)) {
          hook.timeoutMs = handlerRaw.timeout;
        }
        const extra: Record<string, unknown> = {};
        if (sequential !== undefined) extra.sequential = sequential;
        const mapped = new Set(['type', 'command', 'timeout']);
        for (const [k, v] of Object.entries(handlerRaw)) {
          if (mapped.has(k)) continue;
          extra[k] = v;
        }
        setItemExtra(hook, ADAPTER_ID, extra);
        bundle.hooks.push(hook);
      }
    }
  }
}

async function readPermissions(
  root: string,
  scope: Scope,
  settings: Record<string, unknown>,
  bundle: Bundle,
  ctx: ToolContext,
): Promise<void> {
  const permissions: Permissions = { allow: [], ask: [], deny: [] };
  let mappedRules = 0;
  const policiesRoot = path.join(root, '.gemini', 'policies');
  const files = (await walkFiles(policiesRoot)).filter((f) => f.toLowerCase().endsWith('.toml'));
  for (const rel of files) {
    const label = `.gemini/policies/${rel}`;
    const res = await readTomlIfExists(path.join(policiesRoot, ...rel.split('/')));
    if (!res.exists) continue;
    if (res.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'permissions', `${label} is not valid TOML: ${res.error}; skipped`, label),
      );
      continue;
    }
    if (!isPlainObject(res.value)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'permissions', `${label} top-level value is not a table; skipped`, label),
      );
      continue;
    }
    const rulesRaw = res.value.rule;
    if (rulesRaw === undefined) continue;
    if (!Array.isArray(rulesRaw)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'permissions', `${label} "rule" is not an array (expected [[rule]]); skipped`, label),
      );
      continue;
    }
    rulesRaw.forEach((ruleRaw, idx) => {
      const itemBase = `${label}#${idx + 1}`;
      if (!isPlainObject(ruleRaw)) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'permissions', `Policy rule in ${label} is not a table; skipped`, itemBase),
        );
        return;
      }
      const rule = ruleRaw;
      const decisionRaw = asString(rule.decision);
      if (decisionRaw !== 'allow' && decisionRaw !== 'deny' && decisionRaw !== 'ask_user') {
        bundle.diagnostics.push(
          diag(
            'warn',
            'parse-error',
            'permissions',
            `Policy rule in ${label} has invalid or missing decision '${decisionRaw ?? ''}'; skipped`,
            itemBase,
          ),
        );
        return;
      }
      let rawTools: string[] = [];
      if (rule.toolName !== undefined) {
        if (typeof rule.toolName === 'string') rawTools = [rule.toolName];
        else if (Array.isArray(rule.toolName) && rule.toolName.every((t) => typeof t === 'string')) {
          rawTools = rule.toolName as string[];
        } else {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'permissions', `Policy rule in ${label} has invalid 'toolName'; skipped`, itemBase),
          );
          return;
        }
      }
      const mcpName = asString(rule.mcpName);
      if (rawTools.length === 0 && mcpName !== undefined) rawTools = [`mcp_${mcpName}_*`];
      if (rawTools.length === 0) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'permissions', `Policy rule in ${label} has no 'toolName'; skipped`, itemBase),
        );
        return;
      }
      const effect: 'allow' | 'ask' | 'deny' =
        decisionRaw === 'allow' ? 'allow' : decisionRaw === 'ask_user' ? 'ask' : 'deny';
      const toCanonicalName = (rawTool: string): string =>
        mcpName !== undefined && !rawTool.startsWith('mcp_') ? `mcp:${mcpName}:${rawTool}` : toCanonicalTool(ADAPTER_ID, rawTool, ctx).name;
      const drop = (why: string): void => {
        bundle.diagnostics.push(permissionDropDiagnostic(effect, rawTools[0] ?? itemBase, `Policy rule for '${rawTools.join(', ')}' (${decisionRaw}) ${why}; dropped`));
        if (effect !== 'allow') permissions.unread = [...(permissions.unread ?? []), ...rawTools.map(toCanonicalName)];
      };
      if (rule.commandRegex !== undefined) return drop('uses commandRegex (RE2), which cannot be represented in canonical permission rules');
      if (rule.argsPattern !== undefined) return drop('uses argsPattern (RE2), which cannot be represented in canonical permission rules');
      // An `allow` for one mode or subagent must not become one for all.
      const conditions = ['modes', 'subagent', 'interactive', 'toolAnnotations'].filter((field) => rule[field] !== undefined);
      if (effect === 'allow' && conditions.length > 0) return drop(`only applies under a condition (${conditions.join(', ')}), which cannot be represented in canonical permission rules`);
      let prefixes: string[] | undefined;
      if (rule.commandPrefix !== undefined) {
        if (typeof rule.commandPrefix === 'string') prefixes = [rule.commandPrefix];
        else if (
          Array.isArray(rule.commandPrefix) &&
          rule.commandPrefix.length > 0 &&
          rule.commandPrefix.every((p) => typeof p === 'string')
        ) {
          prefixes = rule.commandPrefix as string[];
        } else {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'permissions', `Policy rule in ${label} has invalid 'commandPrefix'; skipped`, itemBase),
          );
          return;
        }
      }
      const ignoredFields: string[] = [];
      for (const field of [
        'priority',
        'modes',
        'denyMessage',
        'subagent',
        'interactive',
        'allowRedirection',
        'allowCommandSubstitution',
        'toolAnnotations',
      ]) {
        if (rule[field] !== undefined) ignoredFields.push(field);
      }
      let firstRuleString: string | undefined;
      for (const rawTool of rawTools) {
        let canonicalTool: string;
        if (mcpName !== undefined && !rawTool.startsWith('mcp_')) {
          canonicalTool = `mcp:${mcpName}:${rawTool}`;
        } else if (rawTool === 'mcp_*') {
          canonicalTool = 'mcp:*:*';
        } else {
          const conv = toCanonicalTool(ADAPTER_ID, rawTool, ctx);
          if (!conv.known) {
            bundle.diagnostics.push(
              diag('warn', 'lossy', 'permissions', conv.notes[0] ?? `Unknown Gemini tool '${rawTool}' passed through`, rawTool, 'tool'),
            );
          }
          canonicalTool = conv.name;
        }
        if (prefixes && prefixes.length > 0) {
          if (canonicalTool !== 'bash') {
            bundle.diagnostics.push(
              diag(
                'warn',
                'dropped',
                'permissions',
                `Policy commandPrefix for tool '${rawTool}' is only representable for run_shell_command; rule dropped`,
                rawTool,
              ),
            );
            continue;
          }
          for (const prefix of prefixes) {
            if (prefix.trim().length === 0) {
              bundle.diagnostics.push(
                diag('warn', 'parse-error', 'permissions', `Policy rule in ${label} has an empty commandPrefix; skipped`, itemBase),
              );
              continue;
            }
            const ruleStr = formatRuleString(canonicalTool, prefix);
            permissions[effect].push(ruleStr);
            mappedRules += 1;
            firstRuleString ??= ruleStr;
          }
        } else {
          const ruleStr = formatRuleString(canonicalTool, undefined);
          permissions[effect].push(ruleStr);
          mappedRules += 1;
          firstRuleString ??= ruleStr;
        }
      }
      if (ignoredFields.length > 0) {
        bundle.diagnostics.push(
          diag(
            'warn',
            'lossy',
            'permissions',
            `Policy rule fields (${ignoredFields.join(', ')}) are not representable in canonical permissions; not carried over`,
            firstRuleString ?? rawTools[0] ?? itemBase,
            ignoredFields.join(', '),
          ),
        );
      }
    });
  }

  if (isPlainObject(settings.tools)) {
    const tools = settings.tools;
    const mapping: { effect: 'allow' | 'ask' | 'deny'; key: string }[] = [
      { effect: 'allow', key: 'allowed' },
      { effect: 'ask', key: 'confirmationRequired' },
      { effect: 'deny', key: 'exclude' },
    ];
    for (const { effect, key } of mapping) {
      const rawList = tools[key];
      if (rawList === undefined) continue;
      if (!Array.isArray(rawList)) {
        bundle.diagnostics.push(
          diag('warn', 'parse-error', 'permissions', `.gemini/settings.json tools.${key} is not an array; skipped`, `tools.${key}`),
        );
        continue;
      }
      for (const entry of rawList) {
        if (typeof entry !== 'string') continue;
        const conv = toCanonicalRule(ADAPTER_ID, entry, ctx);
        if (!conv.known) {
          bundle.diagnostics.push(
            diag('warn', 'lossy', 'permissions', conv.notes[0] ?? `Unknown Gemini permission tool in '${entry}' passed through`, entry),
          );
        }
        permissions[effect].push(conv.rule);
        mappedRules += 1;
      }
    }
  }

  if (mappedRules > 0) bundle.permissions = permissions;
  void scope;
}

async function read(root: string, opts: { scope: Scope; kinds: ArtifactKind[] }): Promise<Bundle> {
  const bundle = createBundle(ADAPTER_ID);
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const scope = opts.scope;
  const settings = await loadSettings(root, bundle);
  const ctx: ToolContext = {
    mcpServers: isPlainObject(settings.mcpServers) ? Object.keys(settings.mcpServers) : [],
  };

  if (wantKind(kinds, 'instructions')) await readInstructions(root, scope, settings, bundle);
  if (wantKind(kinds, 'skills')) await readSkills(root, scope, bundle);
  if (wantKind(kinds, 'commands')) await readCommands(root, scope, bundle);
  if (wantKind(kinds, 'agents')) await readAgents(root, scope, bundle, ctx);
  if (wantKind(kinds, 'mcp')) readMcp(scope, settings, bundle);
  if (wantKind(kinds, 'hooks')) readHooks(scope, settings, bundle, ctx);
  if (wantKind(kinds, 'permissions')) await readPermissions(root, scope, settings, bundle, ctx);

  // Preserve unconsumed settings keys for round-trip fidelity.
  const settingsExtra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(settings)) {
    if (k === 'mcpServers' || k === 'hooks') continue;
    if (k === 'tools' && isPlainObject(v)) {
      const rest = copyPlainObject(v);
      delete rest.allowed;
      delete rest.confirmationRequired;
      delete rest.exclude;
      if (Object.keys(rest).length > 0) settingsExtra.tools = rest;
      continue;
    }
    settingsExtra[k] = v;
  }
  if (Object.keys(settingsExtra).length > 0) {
    mergeBundleExtra(bundle, ADAPTER_ID, { settings: settingsExtra });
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
  const geminiExtra = isPlainObject(bundle.extra?.[ADAPTER_ID])
    ? copyPlainObject(bundle.extra![ADAPTER_ID])
    : {};

  // ---- instructions + rules fallback --------------------------------------
  const pending = new Map<string, PendingInstructionFile>();
  if (wantKind(kinds, 'instructions')) {
    for (const ins of bundle.instructions) {
      reportForeignExtras(ADAPTER_ID, 'instructions', ins.name, ins.extra, diagnostics, ['file']);
      const iExtra = isPlainObject(ins.extra?.[ADAPTER_ID]) ? copyPlainObject(ins.extra![ADAPTER_ID]) : {};
      const hint = asString(iExtra.file);
      let rel: string;
      if (hint && safeRelFile(hint)) {
        rel = hint;
      } else if (ins.scope === 'user') {
        rel = '.gemini/GEMINI.md';
      } else {
        rel = joinPath(ins.dir, 'GEMINI.md');
      }
      const p = ensurePendingInstructionFile(pending, rel);
      p.instructionBodies.push(ins.body);
      p.instructionNames.push(ins.name);
    }
  }

  if (wantKind(kinds, 'rules')) {
    for (const rule of bundle.rules) {
      reportForeignExtras(ADAPTER_ID, 'rules', rule.name, rule.extra, diagnostics);
    }
    const fallback = planRulesAsInstructionSections(bundle.rules, ADAPTER_ID, {
      allowNestedDirs: true,
      nestedFileName: 'GEMINI.md',
    });
    diagnostics.push(...fallback.diagnostics);
    const ruleScope: Scope = bundle.rules[0]?.scope ?? 'project';
    for (const [dir, sections] of fallback.sectionsByDir) {
      const rel = ruleScope === 'user' ? '.gemini/GEMINI.md' : joinPath(dir, 'GEMINI.md');
      const p = ensurePendingInstructionFile(pending, rel);
      p.ruleSections.push(...sections);
    }
  }

  for (const [rel, p] of pending) {
    if (p.instructionBodies.length > 1) {
      diagnostics.push(
        diag(
          'warn',
          'lossy',
          'instructions',
          `Multiple instructions (${p.instructionNames.join(', ')}) merged into ${rel}; Gemini CLI concatenates GEMINI.md files`,
          rel,
        ),
      );
    }
    const parts: string[] = [];
    for (const b of p.instructionBodies) if (b.trim().length > 0) parts.push(b.trim());
    for (const s of p.ruleSections) if (s.trim().length > 0) parts.push(s.trim());
    const content = parts.length > 0 ? parts.join('\n\n') + '\n' : '';
    filesMapPut(files, { path: rel, content });
  }

  // ---- skills -------------------------------------------------------------
  if (wantKind(kinds, 'skills')) {
    for (const skill of bundle.skills) {
      reportForeignExtras(ADAPTER_ID, 'skills', skill.name, skill.extra, diagnostics, ['dirName', 'frontmatterName']);
      reportSkillPathsDropped(ADAPTER_ID, skill, diagnostics);
      const sExtra = isPlainObject(skill.extra?.[ADAPTER_ID]) ? copyPlainObject(skill.extra![ADAPTER_ID]) : {};
      const extraFm = copyPlainObject(sExtra.frontmatter);
      let folder = toKebab(skill.name, 'skill');
      if (folder !== skill.name && typeof sExtra.dirName !== 'string') {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill name '${skill.name}' normalized to '${folder}' for Gemini CLI skill directory`, skill.name, 'name'),
        );
      }
      const dirName = asString(sExtra.dirName);
      if (dirName && !/[\\/\0\u0000-\u001f\u007f]/.test(dirName) && dirName !== '.' && dirName !== '..' && Buffer.byteLength(dirName, 'utf8') <= 200) folder = dirName;
      const fm: Record<string, unknown> = { ...extraFm };
      fm.name = asString(sExtra.frontmatterName) ?? folder;
      if (skill.description.length > 0) {
        fm.description = skill.description;
      } else {
        fm.description = '';
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill '${skill.name}' has no description; Gemini CLI requires a description`, skill.name, 'description'),
        );
      }
      if (skill.allowedTools !== undefined && skill.allowedTools.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill allowedTools (${skill.allowedTools.join(', ')}) are not documented by Gemini CLI SKILL.md; not carried over`, skill.name, 'allowedTools'),
        );
      }
      if (skill.license !== undefined) {
        diagnostics.push(diag('warn', 'lossy', 'skills', `Skill license '${skill.license}' is not documented by Gemini CLI SKILL.md; not carried over`, skill.name, 'license'));
      }
      if (skill.compatibility !== undefined) {
        diagnostics.push(diag('warn', 'lossy', 'skills', `Skill compatibility is not documented by Gemini CLI SKILL.md; not carried over`, skill.name, 'compatibility'));
      }
      if (skill.metadata !== undefined && Object.keys(skill.metadata).length > 0) {
        diagnostics.push(diag('warn', 'lossy', 'skills', `Skill metadata is not documented by Gemini CLI SKILL.md; not carried over`, skill.name, 'metadata'));
      }
      if (skill.disableModelInvocation !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill disableModelInvocation is not documented by Gemini CLI SKILL.md; not carried over`, skill.name, 'disableModelInvocation'),
        );
      }
      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, geminiSkillPlaceholders, 'skills', skill, diagnostics);
      const content = serializeFrontmatter(fm, bodyText.trim());
      filesMapPut(files, { path: `.gemini/skills/${folder}/SKILL.md`, content });
      for (const f of skill.files) {
        if (!safeRelFile(f.path)) {
          diagnostics.push(diag('warn', 'lossy', 'skills', `Supporting file '${f.path}' has an unsafe path and is not carried over`, skill.name, 'files'));
          continue;
        }
        filesMapPut(files, { path: `.gemini/skills/${folder}/${f.path}`, content: f.content });
      }
    }
  }

  // ---- commands -----------------------------------------------------------
  if (wantKind(kinds, 'commands')) {
    for (const cmd of bundle.commands) {
      reportForeignExtras(ADAPTER_ID, 'commands', cmd.name, cmd.extra, diagnostics, ['file']);
      const cExtra = isPlainObject(cmd.extra?.[ADAPTER_ID]) ? copyPlainObject(cmd.extra![ADAPTER_ID]) : {};
      const extraFields = copyPlainObject(cExtra.fields);
      const fileHint = asString(cExtra.file);
      let relNoExt = toKebab(cmd.name, 'command');
      if (relNoExt !== cmd.name) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command name '${cmd.name}' normalized to '${relNoExt}' for Gemini command file`, cmd.name, 'name'),
        );
      }
      if (fileHint && safeRelPathNoExt(fileHint)) relNoExt = fileHint;
      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, geminiCliPlaceholders, 'commands', cmd, diagnostics);
      const obj: Record<string, unknown> = {};
      if (cmd.description !== undefined) obj.description = cmd.description;
      obj.prompt = bodyText.trim();
      for (const [k, v] of Object.entries(extraFields)) {
        if (k === 'prompt' || k === 'description') continue;
        obj[k] = v;
      }
      const content = stringifyToml(obj);
      filesMapPut(files, {
        path: `.gemini/commands/${relNoExt}.toml`,
        content: content.endsWith('\n') ? content : content + '\n',
      });
      if (cmd.argumentHint !== undefined && cmd.argumentHint.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command argumentHint '${cmd.argumentHint}' is not supported in Gemini command TOML; not carried over`, cmd.name, 'argumentHint'),
        );
      }
      if (cmd.model !== undefined) {
        diagnostics.push(
          diag('warn', 'model', 'commands', `Model '${cmd.model}' for command '${cmd.name}' has no Gemini command TOML equivalent; dropped`, cmd.name),
        );
      }
      if (cmd.agent !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command agent '${cmd.agent}' is not supported in Gemini command TOML; not carried over`, cmd.name, 'agent'),
        );
      }
      if (cmd.allowedTools !== undefined && cmd.allowedTools.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command allowedTools (${cmd.allowedTools.join(', ')}) are not supported in Gemini command TOML; not carried over`, cmd.name, 'allowedTools'),
        );
      }
    }
  }

  // ---- agents -------------------------------------------------------------
  if (wantKind(kinds, 'agents')) {
    for (const agent of bundle.agents) {
      reportForeignExtras(ADAPTER_ID, 'agents', agent.name, agent.extra, diagnostics, ['fileName', 'originalName']);
      const aExtra = isPlainObject(agent.extra?.[ADAPTER_ID]) ? copyPlainObject(agent.extra![ADAPTER_ID]) : {};
      const originalName = asString(aExtra.originalName);
      const fileNameHint = asString(aExtra.fileName);
      const frontmatter = copyPlainObject(aExtra.frontmatter);
      const safeName = toKebab(agent.name, 'agent');
      if (safeName !== agent.name) {
        diagnostics.push(
          diag('warn', 'lossy', 'agents', `Agent name '${agent.name}' normalized to '${safeName}' for Gemini agent file`, agent.name, 'name'),
        );
      }
      let fileBase = safeName;
      if (fileNameHint && safeRelPathNoExt(fileNameHint)) fileBase = fileNameHint;
      const fm: Record<string, unknown> = { ...frontmatter };
      fm.name = originalName ?? safeName;
      if (agent.description.length > 0) fm.description = agent.description;
      else {
        fm.description = '';
        diagnostics.push(
          diag('warn', 'lossy', 'agents', `Agent '${agent.name}' has an empty description; Gemini CLI requires description`, agent.name, 'description'),
        );
      }
      if (aExtra.kind !== undefined) {
        const kind = asString(aExtra.kind);
        if (kind === 'local' || kind === 'remote') fm.kind = kind;
        else {
          diagnostics.push(
            diag('warn', 'lossy', 'agents', `Agent '${agent.name}' kind '${kind ?? ''}' is not local|remote; not carried over`, agent.name, 'kind'),
          );
        }
      }
      if (agent.tools !== undefined) {
        fm.tools = harnessToolList(ADAPTER_ID, agent.tools, 'agents', agent.name, diagnostics, ctx, 'tools', bundle.source === ADAPTER_ID ? 'keep' : 'whole');
      }
      if (isPlainObject(aExtra.mcpServers)) fm.mcpServers = aExtra.mcpServers;
      if (agent.model !== undefined) {
        fm.model = resolveModel(
          ADAPTER_ID,
          'agents',
          agent.name,
          agent.model,
          opts.modelMap,
          diagnostics,
          `Model '${agent.model}' for agent '${agent.name}' passed through verbatim; verify it is valid for Gemini CLI (or 'inherit')`,
        );
      }
      if (typeof aExtra.temperature === 'number') fm.temperature = aExtra.temperature;
      if (typeof aExtra.max_turns === 'number') fm.max_turns = aExtra.max_turns;
      if (typeof aExtra.timeout_mins === 'number') fm.timeout_mins = aExtra.timeout_mins;
      if (agent.disallowedTools !== undefined && agent.disallowedTools.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'agents',
            `Agent disallowedTools (${agent.disallowedTools.join(', ')}) are not supported by Gemini CLI subagents; not carried over`,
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
            `Agent mode '${agent.mode}' has no Gemini CLI subagent equivalent; not carried over`,
            agent.name,
            'mode',
          ),
        );
      }
      const content = serializeFrontmatter(fm, agent.body.trim());
      filesMapPut(files, { path: `.gemini/agents/${fileBase}.md`, content });
    }
  }

  // ---- MCP + hooks + settings (shared .gemini/settings.json) --------------
  const settingsOut: Record<string, unknown> = {};
  const wantPermissions = wantKind(kinds, 'permissions');
  if (wantPermissions) {
    Object.assign(settingsOut, copyPlainObject(geminiExtra.settings));
  }

  if (wantKind(kinds, 'mcp')) {
    const serversOut: Record<string, unknown> = {};
    let any = false;
    for (const server of portableMcpServers(ADAPTER_ID, bundle, diagnostics, (name) => serverIsBlocked(settingsOut, name))) {
      reportForeignExtras(ADAPTER_ID, 'mcp', server.name, server.extra, diagnostics);
      if (server.name.includes('_')) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'mcp',
            `MCP server name '${server.name}' contains an underscore; Gemini CLI recommends avoiding underscores (policy FQN parser splits on '_')`,
            server.name,
            'name',
          ),
        );
      }
      const sExtra = nativeMcpFields(ADAPTER_ID, bundle, server, diagnostics);
      const entry: Record<string, unknown> = { ...sExtra };
      for (const k of [
        'command',
        'args',
        'env',
        'cwd',
        'url',
        'httpUrl',
        'headers',
        'timeout',
        'includeTools',
        'excludeTools',
      ]) {
        delete entry[k];
      }
      if (server.transport === 'stdio') {
        if (!server.command) {
          diagnostics.push(
            diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no command for stdio transport; dropped`, server.name),
          );
          continue;
        }
        entry.command = server.command;
        if (server.args && server.args.length > 0) entry.args = server.args;
        if (server.env && Object.keys(server.env).length > 0) entry.env = server.env;
        if (server.cwd !== undefined) entry.cwd = server.cwd;
        if (server.headers && Object.keys(server.headers).length > 0) {
          diagnostics.push(
            diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has headers, which Gemini CLI stdio servers do not support; not carried over`, server.name, 'headers'),
          );
        }
      } else {
        if (!server.url) {
          diagnostics.push(
            diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no url for ${server.transport} transport; dropped`, server.name),
          );
          continue;
        }
        if (server.transport === 'http') entry.httpUrl = server.url;
        else entry.url = server.url;
        if (server.headers && Object.keys(server.headers).length > 0) entry.headers = server.headers;
        if (server.cwd !== undefined) {
          diagnostics.push(
            diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has cwd, which Gemini CLI HTTP/SSE servers do not support; not carried over`, server.name, 'cwd'),
          );
        }
        if (server.env && Object.keys(server.env).length > 0) {
          diagnostics.push(
            diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has env, which Gemini CLI HTTP/SSE servers do not support; not carried over`, server.name, 'env'),
          );
        }
        if (server.command || (server.args && server.args.length > 0)) {
          diagnostics.push(
            diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has stdio fields (command/args), which Gemini CLI HTTP/SSE servers do not support; not carried over`, server.name, 'command/args'),
          );
        }
      }
      if (server.timeoutMs !== undefined) entry.timeout = server.timeoutMs;
      if (server.includeTools && server.includeTools.length > 0) entry.includeTools = server.includeTools;
      if (server.excludeTools && server.excludeTools.length > 0) entry.excludeTools = server.excludeTools;
      serversOut[server.name] = entry;
      any = true;
    }
    if (any) settingsOut.mcpServers = serversOut;
  }

  if (wantKind(kinds, 'hooks')) {
    const hooksOut: Record<string, unknown[]> = {};
    for (const hook of bundle.hooks) {
      reportForeignExtras(ADAPTER_ID, 'hooks', hookItemName(hook), hook.extra, diagnostics);
      if (hook.type !== 'command') {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'hooks',
            `Gemini CLI supports only command hook handlers; '${hook.type}' hook for event '${hook.event}' dropped`,
            hookItemName(hook),
          ),
        );
        continue;
      }
      if (!hook.command) {
        diagnostics.push(
          diag('warn', 'dropped', 'hooks', `Command hook for event '${hook.event}' has no command; dropped`, hookItemName(hook)),
        );
        continue;
      }
      const eventName = fromCanonicalEvent(ADAPTER_ID, hook.event);
      if (!eventName) {
        diagnostics.push(
          diag('warn', 'dropped', 'hooks', `Hook event '${hook.event}' has no Gemini CLI event mapping; dropped`, hookItemName(hook)),
        );
        continue;
      }
      const hExtra = isPlainObject(hook.extra?.[ADAPTER_ID]) ? copyPlainObject(hook.extra![ADAPTER_ID]) : {};
      const sequential = hExtra.sequential;
      delete hExtra.sequential;
      delete hExtra.type;
      delete hExtra.command;
      delete hExtra.timeout;
      const handler: Record<string, unknown> = {};
      if (typeof hExtra.name === 'string') {
        handler.name = hExtra.name;
        delete hExtra.name;
      }
      handler.type = 'command';
      handler.command = hook.command;
      if (hook.timeoutMs !== undefined) handler.timeout = hook.timeoutMs;
      if (typeof hExtra.description === 'string') {
        handler.description = hExtra.description;
        delete hExtra.description;
      }
      for (const [k, v] of Object.entries(hExtra)) handler[k] = v;
      const group: Record<string, unknown> = {};
      const matcher = resolveHookMatcher(ADAPTER_ID, bundle.source, hook, diagnostics, ctx);
      if (matcher !== undefined) group.matcher = matcher;
      if (typeof sequential === 'boolean') group.sequential = sequential;
      group.hooks = [handler];
      const list = hooksOut[eventName] ?? [];
      list.push(group);
      hooksOut[eventName] = list;
    }
    if (Object.keys(hooksOut).length > 0) settingsOut.hooks = hooksOut;
  }

  if (Object.keys(settingsOut).length > 0) {
    filesMapPut(files, {
      path: '.gemini/settings.json',
      content: JSON.stringify(settingsOut, null, 2) + '\n',
      merge: 'json',
    });
  }

  // ---- permissions (policies TOML best effort) ----------------------------
  if (wantPermissions) {
    reportForeignBundleExtras(ADAPTER_ID, bundle, diagnostics);
    if (bundle.permissions !== undefined) {
      const policyRules: Record<string, unknown>[] = [];
      const foreign = bundle.source !== ADAPTER_ID;
      // The rule with the highest priority wins, so say that deny goes before ask and ask before allow.
      const priorities = { allow: 100, ask: 200, deny: 300 };
      for (const effect of ['allow', 'ask', 'deny'] as const) {
        const decision = effect === 'allow' ? 'allow' : effect === 'ask' ? 'ask_user' : 'deny';
        const mappedRules = planPermissionEffect<Record<string, unknown>>(
          ADAPTER_ID,
          effect,
          bundle.permissions[effect],
          diagnostics,
          {
            ctx,
            roundTrip: foreign
              ? undefined
              : { keepUnknown: ({ tool, specifier }) => ({ toolName: tool, ...(specifier === undefined ? {} : { commandPrefix: specifier }), decision }) },
            mapRule: (parsed, rule) => {
              const conv = fromCanonicalTool(ADAPTER_ID, parsed.tool, ctx);
              if (!conv.known) {
                diagnostics.push(
                  permissionDropDiagnostic(
                    effect,
                    rule,
                    `Permission rule '${rule}' (${effect}): tool '${parsed.tool}' has no Gemini CLI policy toolName mapping; dropped`,
                  ),
                );
                return undefined;
              }
              const gTool = conv.name;
              if (parsed.tool === 'bash') {
                if (parsed.specifier === undefined) return { toolName: gTool, decision };
                // Where the rest is denied, an `ask` rule is an exception, and as a prefix it would cover more.
                if (foreign && effect === 'ask' && BROAD_RULES_ARE_DEFAULTS.has(bundle.source) && commandPattern(parsed.specifier).kind !== 'prefix' && bundle.permissions!.deny.some((other) => other === '*' || other === 'bash')) {
                  const exact = commandPrefix(effect, rule, parsed.specifier, 'Gemini CLI', []);
                  if (exact !== undefined) {
                    diagnostics.push(diag('warn', 'approximated', 'permissions', `Permission rule '${rule}' (ask) written as deny: as a Gemini CLI command prefix it would cover more than the exception it is, and the rest is denied`, rule));
                    return { toolName: gTool, commandPrefix: exact, decision: 'deny' };
                  }
                }
                const prefix = foreign ? commandPrefix(effect, rule, parsed.specifier, 'Gemini CLI', diagnostics) : parsed.specifier.trim();
                if (prefix === undefined) return undefined;
                if (prefix.length === 0) {
                  diagnostics.push(
                    permissionDropDiagnostic(
                      effect,
                      rule,
                      `Permission rule '${rule}' (${effect}) has an empty shell pattern and cannot be written as a Gemini policy commandPrefix; dropped`,
                    ),
                  );
                  return undefined;
                }
                return { toolName: gTool, commandPrefix: prefix, decision };
              }
              if (parsed.specifier !== undefined) {
                diagnostics.push(
                  permissionDropDiagnostic(
                    effect,
                    rule,
                    `Permission rule '${rule}' (${effect}) uses a tool pattern specifier that cannot be expressed without a Gemini CLI argsPattern/commandPrefix; dropped`,
                  ),
                );
                return undefined;
              }
              return { toolName: gTool, decision };
            },
            key: (mappedRule) => `${String(mappedRule.toolName)}\u0000${String(mappedRule.commandPrefix ?? '')}`,
          },
        );
        // In OpenCode and Zed a rule for a whole tool is only the default, below its patterns, and one for all tools below that.
        const level = ({ toolName, commandPrefix: command }: Record<string, unknown>): number =>
          !BROAD_RULES_ARE_DEFAULTS.has(bundle.source) || command !== undefined ? 1 : toolName === '*' ? 0.01 : String(toolName).endsWith('*') ? 0.05 : 0.1;
        policyRules.push(...mappedRules.map((policy) => ({ ...policy, priority: Math.round(priorities[effect] * level(policy)) })));
      }
      if (policyRules.length > 0) {
        const content = stringifyToml({ rule: policyRules });
        filesMapPut(files, {
          path: '.gemini/policies/harness-bridge.toml',
          content: content.endsWith('\n') ? content : content + '\n',
        });
        const allItems = [
          ...bundle.instructions,
          ...bundle.skills,
          ...bundle.commands,
          ...bundle.agents,
          ...bundle.mcpServers,
          ...bundle.hooks,
        ];
        const hasUser = allItems.some((i) => i.scope === 'user');
        const hasProject = allItems.some((i) => i.scope === 'project');
        const isUserOnly = hasUser && !hasProject;
        if (!isUserOnly) {
          diagnostics.push(
            diag(
              'warn',
              'lossy',
              'permissions',
              'Gemini CLI workspace policy files (.gemini/policies) are currently non-functional (issue #18186); policies were written to .gemini/policies/harness-bridge.toml and must be copied to ~/.gemini/policies/ to take effect',
              '.gemini/policies/harness-bridge.toml',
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

export const geminiCliAdapter: Adapter = {
  id: ADAPTER_ID,
  displayName: 'Gemini CLI',
  status: 'active',
  supports: {
    instructions: 'full',
    rules: 'none',
    skills: 'partial',
    commands: 'partial',
    agents: 'partial',
    mcp: 'partial',
    hooks: 'partial',
    permissions: 'partial',
  },
  async detect(root: string): Promise<boolean> {
    return (
      (await pathExists(path.join(root, 'GEMINI.md'))) ||
      (await pathExists(path.join(root, '.gemini')))
    );
  },
  read,
  plan,
};

export default geminiCliAdapter;
