/**
 * OpenAI Codex CLI adapter (authoritative reference: docs/research-final/codex.md).
 *
 * Reads/writes:
 *  - AGENTS.md / AGENTS.override.md (root, nested, configured fallback names;
 *    user scope ~/.codex/AGENTS.md)
 *  - rules: none native -> fallback sections in AGENTS.md / nested AGENTS.md
 *  - skills: .agents/skills/<name>/SKILL.md (+ supporting files and optional
 *    agents/openai.yaml metadata)
 *  - commands: deprecated prompts read from .codex/prompts/*.md; written as
 *    skills (deprecated prompts are global-only and not written)
 *  - agents: .codex/agents/<name>.toml
 *  - mcp: .codex/config.toml [mcp_servers.<name>] (stdio + Streamable HTTP)
 *  - hooks: .codex/hooks.json + inline config.toml [hooks] (command/mcp_tool)
 *  - permissions: experimental Starlark .rules prefix_rule (best effort) +
 *    config.toml approval/sandbox/permission-profile keys preserved in extra
 */

import * as path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { stringify as stringifyToml } from 'smol-toml';
import {
  ALL_KINDS,
  copyPlainObject,
  createBundle,
  diag,
  ensurePendingInstructionFile,
  filesMapPut,
  firstNonEmptyLine,
  hookItemName,
  isPlainObject,
  joinPath,
  kebabFromPath,
  mergeBundleExtra,
  type PendingInstructionFile,
  permissionDropDiagnostic,
  plannedFileMap,
  planPermissionEffect,
  planRulesAsInstructionSections,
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
  shellWord,
} from './common.js';
import { commandPrefix, hasOddSpaces, WEAKENED, widened } from './permission-rules.js';
import { nativeMcpFields, portableMcpServers, promoteMcpFields } from './mcp.js';
import {
  mapOutsideFences,
  placeholderFallback,
  registerPlaceholderCodec,
  replaceCanonicalPlaceholders,
  scanDollarPlaceholders,
  type PlaceholderCodec,
} from '../ir/placeholders.js';
import {
  formatRuleString,
  parseRuleString,
  registerToolMap,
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
import { parsePrefixRules, serializePrefixRule } from './codex-rules.js';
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

registerToolMap('codex', {
  toCanonical: {
    Bash: 'bash',
    shell: 'bash',
    exec_command: 'bash',
    apply_patch: 'edit',
    Edit: 'edit',
    Write: 'write',
    update_plan: 'todo',
    spawn_agent: 'task',
    Agent: 'task',
    WebSearch: 'websearch',
  },
  fromCanonical: {
    bash: 'Bash',
    edit: 'apply_patch',
    write: 'Write',
    todo: 'update_plan',
    task: 'spawn_agent',
    websearch: 'WebSearch',
  },
  mcp: {
    toCanonical(raw: string): string | undefined {
      const m = /^mcp__(.+?)__(.+)$/.exec(raw);
      if (!m) return undefined;
      return `mcp:${m[1]}:${m[2]}`;
    },
    fromCanonical(server: string, tool: string): string {
      return `mcp__${server.replace(/[^A-Za-z0-9_-]/g, '_')}__${tool}`;
    },
  },
});

registerEventMap(
  'codex',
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
  },
  {
    // docs/research-final/codex.md:575-590 (matcher support table)
    sessionStart: 'sessionStartReason',
    sessionEnd: 'sessionEndReason',
    preToolUse: 'toolName',
    postToolUse: 'toolName',
    subagentStart: 'agentType',
    subagentStop: 'agentType',
    preCompact: 'compactTrigger',
  },
);

// Codex skills have no placeholder substitution syntax; the codec is used for
// deprecated prompt bodies on read (to convert prompts into canonical
// commands) and for skills on write (lossy readable fallbacks).
export const codexPromptPlaceholders: PlaceholderCodec = {
  id: 'codex',
  // Codex renders both skills and converted commands as SKILL.md files, which
  // have no placeholder substitution syntax.
  supports: { skills: [], commands: [] },
  toCanonical(text: string): string {
    return mapOutsideFences(text, (chunk) =>
      scanDollarPlaceholders(
        chunk,
        (source, index) => {
          const rest = source.slice(index);
          let m = /^\$ARGUMENTS(?!\w)/.exec(rest);
          if (m) return { consumed: m[0].length, replacement: '{{ARGS}}' };
          m = /^\$([1-9])(?!\w)/.exec(rest);
          if (m) return { consumed: m[0].length, replacement: `{{ARG:${m[1]}}}` };
          m = /^\$([A-Z][A-Z0-9_]*)(?!\w)/.exec(rest);
          if (m) return { consumed: m[0].length, replacement: `{{INPUT:${m[1]}}}` };
          return undefined;
        },
        true,
      ),
    );
  },
  fromCanonical(text: string): { text: string; diagnostics: { code: 'lossy' | 'dropped'; message: string }[] } {
    const diagnostics: { code: 'lossy' | 'dropped'; message: string }[] = [];
    const out = replaceCanonicalPlaceholders(text, (token) => {
      diagnostics.push({
        code: 'lossy',
        message: `Codex skills have no placeholder substitution syntax; ${token.raw} replaced with readable text`,
      });
      return placeholderFallback(token);
    });
    return { text: out, diagnostics };
  },
};
registerPlaceholderCodec('codex', codexPromptPlaceholders);

const ADAPTER_ID = 'codex' as const;
const CTX_EMPTY: ToolContext = {};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function safeRelPathNoExt(rel: string): boolean {
  return safeRelFile(rel);
}

function splitShellWords(input: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false; // `""` is a word too
  let quote: string | null = null;
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
        i += 1;
        continue;
      }
      if (ch === '\\' && quote === '"' && i + 1 < input.length) {
        cur += input[i + 1]!;
        i += 2;
        continue;
      }
      cur += ch;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      quoted = true;
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur.length > 0 || quoted) {
        out.push(cur);
        cur = '';
        quoted = false;
      }
      i += 1;
      continue;
    }
    if (ch === '\\' && i + 1 < input.length) {
      cur += input[i + 1]!;
      i += 2;
      continue;
    }
    cur += ch;
    i += 1;
  }
  if (cur.length > 0 || quoted) out.push(cur);
  return out;
}

const GLOB_RE = /[*?[\]{}]/;

function buildPrefixPattern(specifier: string): {
  pattern?: string[];
  approximated: boolean;
  error?: string;
} {
  if (/[\\^$()|]/.test(specifier)) {
    return {
      approximated: false,
      error: 'pattern uses regex/shell metacharacters that cannot be expressed in a literal Codex prefix_rule pattern',
    };
  }
  const tokens = splitShellWords(specifier);
  if (tokens.length === 0) return { approximated: false, error: 'empty command pattern' };
  const pattern: string[] = [];
  let approximated = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (/[\\^$()|]/.test(tok)) {
      return {
        approximated,
        error: `pattern token '${tok}' uses regex/shell metacharacters that cannot be expressed in a literal Codex prefix_rule pattern`,
      };
    }
    if (!GLOB_RE.test(tok)) {
      pattern.push(tok);
      continue;
    }
    const isLast = i === tokens.length - 1;
    if (!isLast) {
      return { approximated, error: `wildcard token '${tok}' is not in the final position` };
    }
    if (tok === '*') {
      approximated = true;
      continue;
    }
    if (tok.endsWith(':*') && tok.length > 2) {
      const literal = tok.slice(0, -2);
      if (GLOB_RE.test(literal)) return { approximated, error: `unsupported glob token '${tok}'` };
      pattern.push(literal);
      approximated = true;
      continue;
    }
    if (tok.endsWith('*') && tok.length > 1) {
      const literal = tok.slice(0, -1);
      if (GLOB_RE.test(literal)) return { approximated, error: `unsupported glob token '${tok}'` };
      pattern.push(literal);
      approximated = true;
      continue;
    }
    return { approximated, error: `unsupported glob token '${tok}'` };
  }
  if (pattern.length === 0) return { approximated, error: 'pattern has no literal command tokens' };
  return { pattern, approximated };
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

async function loadConfig(root: string, bundle: Bundle): Promise<Record<string, unknown>> {
  const rel = '.codex/config.toml';
  const res = await readTomlIfExists(path.join(root, '.codex', 'config.toml'));
  if (!res.exists) return {};
  if (res.error) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'permissions', `${rel} is not valid TOML: ${res.error}; skipped`, rel),
    );
    return {};
  }
  if (!isPlainObject(res.value)) {
    bundle.diagnostics.push(diag('warn', 'parse-error', 'permissions', `${rel} top-level value is not a table; skipped`, rel));
    return {};
  }
  return res.value;
}

async function readInstructions(
  root: string,
  scope: Scope,
  config: Record<string, unknown>,
  bundle: Bundle,
): Promise<void> {
  const fallback = asStringList(config.project_doc_fallback_filenames) ?? [];
  const names: string[] = ['AGENTS.override.md', 'AGENTS.md'];
  for (const name of fallback) {
    if (typeof name === 'string' && name.length > 0 && !names.includes(name)) names.push(name);
  }
  // Only simple filenames are usable as fallback names.
  const namesSafe = names.filter((n) => !n.includes('/') && !n.includes('\\') && n !== '.' && n !== '..');
  const instructions: Instruction[] = [];

  // If the override file exists as well, Codex ignores AGENTS.md.
  const reportShadowed = async (dir: string, rel: string): Promise<void> => {
    const shadowedRel = joinPath(dir, 'AGENTS.md');
    if ((await readTextIfExists(path.join(root, ...shadowedRel.split('/')))) === undefined) return;
    bundle.diagnostics.push(
      diag('warn', 'lossy', 'instructions', `Instruction file '${shadowedRel}' is ignored because '${rel}' takes precedence in Codex`, shadowedRel),
    );
  };

  if (scope === 'user') {
    for (const name of namesSafe) {
      const rel = `.codex/${name}`;
      const text = await readTextIfExists(path.join(root, '.codex', name));
      if (text === undefined) continue;
      if (text.trim().length === 0) {
        bundle.diagnostics.push(
          diag('info', 'lossy', 'instructions', `Empty instruction file '${rel}' skipped (Codex ignores empty files)`, rel),
        );
        continue;
      }
      const ins: Instruction = {
        name: kebabFromPath(rel, false),
        scope,
        sourcePath: rel,
        dir: '',
        body: text,
      };
      setItemExtra(ins, ADAPTER_ID, { file: rel });
      instructions.push(ins);
      if (name === 'AGENTS.override.md') await reportShadowed('.codex', rel);
      break;
    }
  } else {
    const dirs = [
      '',
      ...(await walkDirs(root, {
        skipDirs: ['.codex', '.agents', '.claude', '.opencode', '.gemini', 'dist', 'build', 'out', 'vendor', '.next'],
      })),
    ];
    for (const dir of dirs) {
      for (const name of namesSafe) {
        const rel = joinPath(dir, name);
        const text = await readTextIfExists(path.join(root, ...rel.split('/')));
        if (text === undefined) continue;
        if (text.trim().length === 0) {
          bundle.diagnostics.push(
            diag('info', 'lossy', 'instructions', `Empty instruction file '${rel}' skipped (Codex ignores empty files)`, rel),
          );
          continue;
        }
        if (name === 'AGENTS.override.md') {
          await reportShadowed(dir, rel);
        }
        const ins: Instruction = {
          name: kebabFromPath(rel, false),
          scope,
          sourcePath: rel,
          dir,
          body: text,
        };
        setItemExtra(ins, ADAPTER_ID, { file: rel });
        instructions.push(ins);
        break;
      }
    }
  }
  bundle.instructions.push(...instructions);
}

async function readSkills(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const skillsRoot = path.join(root, '.agents', 'skills');
  const files = await walkFiles(skillsRoot);
  const skillMdFiles = files.filter((f) => path.posix.basename(f) === 'SKILL.md');
  const skills: Skill[] = [];
  for (const rel of skillMdFiles) {
    const dirRel = path.posix.dirname(rel);
    if (dirRel === '.') continue;
    const folderName = path.posix.basename(dirRel);
    const rawNameGuess = toKebab(folderName, 'skill');
    const sourcePath = `.agents/skills/${rel}`;
    const text = (await readTextIfExists(path.join(skillsRoot, ...rel.split('/')))) ?? '';
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'skills', `Skill '${rawNameGuess}' has invalid frontmatter: ${parsed.error}`, rawNameGuess),
      );
    }
    const data = parsed.data;
    const fmName = asString(data.name);
    if (fmName === undefined) {
      bundle.diagnostics.push(
        diag('warn', 'lossy', 'skills', `Skill '${rawNameGuess}' is missing the required Codex 'name' field; using directory name`, rawNameGuess, 'name'),
      );
    }
    const rawName = fmName ?? folderName;
    const name = toKebab(rawName, 'skill');
    let description = asString(data.description);
    if (description === undefined) {
      bundle.diagnostics.push(
        diag('warn', 'lossy', 'skills', `Skill '${name}' is missing the required Codex 'description' field`, name, 'description'),
      );
      description = '';
    }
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
    if (folderName !== name) extra.dirName = folderName;
    if (rawName !== folderName) extra.frontmatterName = rawName;

    const openaiText = await readTextIfExists(path.join(skillsRoot, ...dirRel.split('/'), 'agents', 'openai.yaml'));
    if (openaiText !== undefined) {
      try {
        const parsedYaml: unknown = parseYaml(openaiText);
        if (isPlainObject(parsedYaml)) {
          extra.openaiYaml = stripUndefinedDeep(parsedYaml);
          if (isPlainObject(parsedYaml.policy)) {
            const allow = asBoolean(parsedYaml.policy.allow_implicit_invocation);
            if (allow !== undefined) skill.disableModelInvocation = !allow;
          }
        } else if (parsedYaml !== null && parsedYaml !== undefined) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'skills', `Skill '${name}' agents/openai.yaml is not a mapping; ignored`, name),
          );
        }
      } catch (err) {
        bundle.diagnostics.push(
          diag(
            'warn',
            'parse-error',
            'skills',
            `Skill '${name}' agents/openai.yaml has invalid YAML (${err instanceof Error ? err.message : String(err)}); ignored`,
            name,
          ),
        );
      }
    }
    setItemExtra(skill, ADAPTER_ID, extra);

    const prefix = `${dirRel}/`;
    const supporting: SkillFile[] = [];
    for (const f of files) {
      if (!f.startsWith(prefix)) continue;
      const inner = f.slice(prefix.length);
      if (inner === 'SKILL.md') continue;
      if (inner === 'agents/openai.yaml') continue;
      if (!safeRelFile(inner)) continue;
      const bytes = await readBytesIfExists(path.join(skillsRoot, ...f.split('/')));
      if (bytes !== undefined) supporting.push({ path: inner, content: bytes });
    }
    supporting.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    skill.files = supporting;
    skills.push(skill);
  }
  bundle.skills.push(...sortByName(skills));
}

async function readCommands(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const promptsRoot = path.join(root, '.codex', 'prompts');
  const files = (await walkFiles(promptsRoot)).filter(
    (f) => !f.includes('/') && f.toLowerCase().endsWith('.md'),
  );
  const commands: Command[] = [];
  for (const rel of files) {
    const rawName = rel.replace(/\.md$/i, '');
    const name = toKebab(rawName, 'command');
    const sourcePath = `.codex/prompts/${rel}`;
    const text = (await readTextIfExists(path.join(promptsRoot, rel))) ?? '';
    const parsed = parseFrontmatter(text);
    if (parsed.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'commands', `Prompt '${name}' has invalid frontmatter: ${parsed.error}`, name),
      );
    }
    const data = parsed.data;
    const cmd: Command = {
      name,
      scope,
      sourcePath,
      body: codexPromptPlaceholders.toCanonical(trimBody(parsed.body)),
    };
    const description = asString(data.description);
    if (description !== undefined) cmd.description = description;
    const argumentHint = asString(data['argument-hint']);
    if (argumentHint !== undefined) cmd.argumentHint = argumentHint;
    const extraFm: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (k === 'description' || k === 'argument-hint') continue;
      extraFm[k] = v;
    }
    setItemExtra(cmd, ADAPTER_ID, { frontmatter: extraFm });
    if (scope === 'project') {
      bundle.diagnostics.push(
        diag(
          'info',
          'lossy',
          'commands',
          `Deprecated Codex custom prompt '${rel}' is global-only (CODEX_HOME/prompts); read from .codex/prompts as a command`,
          name,
        ),
      );
    }
    commands.push(cmd);
  }
  bundle.commands.push(...sortByName(commands));
}

async function readAgents(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const agentsRoot = path.join(root, '.codex', 'agents');
  const files = (await walkFiles(agentsRoot)).filter((f) => f.toLowerCase().endsWith('.toml'));
  const agents: Agent[] = [];
  for (const rel of files) {
    const sourcePath = `.codex/agents/${rel}`;
    const res = await readTomlIfExists(path.join(agentsRoot, ...rel.split('/')));
    if (!res.exists) continue;
    if (res.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', `Agent file '${rel}' is not valid TOML: ${res.error}; skipped`, rel),
      );
      continue;
    }
    if (!isPlainObject(res.value)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', `Agent file '${rel}' top-level value is not a table; skipped`, rel),
      );
      continue;
    }
    const data = res.value;
    const rawName = asString(data.name);
    if (rawName === undefined || rawName.trim().length === 0) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'agents', `Agent file '${rel}' is missing required 'name'; skipped`, rel),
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
    const devInstructions = asString(data.developer_instructions);
    if (devInstructions === undefined) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'parse-error',
          'agents',
          `Agent '${rawName}' is missing required 'developer_instructions'; skipped`,
          rel,
        ),
      );
      continue;
    }
    const name = toKebab(rawName, 'agent');
    const agent: Agent = {
      name,
      scope,
      sourcePath,
      description,
      body: trimBody(devInstructions),
    };
    const model = asString(data.model);
    if (model !== undefined) agent.model = model;
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (k === 'name' || k === 'description' || k === 'developer_instructions' || k === 'model') continue;
      extra[k] = v;
    }
    if (rawName !== name) extra.originalName = rawName;
    const relNoExt = rel.replace(/\.toml$/i, '');
    if (relNoExt !== name) extra.fileName = relNoExt;
    setItemExtra(agent, ADAPTER_ID, extra);
    agents.push(agent);
  }
  bundle.agents.push(...sortByName(agents));
}

function readMcp(config: Record<string, unknown>, scope: Scope, bundle: Bundle): void {
  const raw = config.mcp_servers;
  if (raw === undefined) return;
  if (!isPlainObject(raw)) {
    bundle.diagnostics.push(
      diag('warn', 'parse-error', 'mcp', '.codex/config.toml "mcp_servers" is not a table; skipped', 'mcp_servers'),
    );
    return;
  }
  const servers: McpServer[] = [];
  for (const [name, entryRaw] of Object.entries(raw)) {
    if (!isPlainObject(entryRaw)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'mcp', `MCP server '${name}' is not a table; skipped`, name),
      );
      continue;
    }
    const entry = entryRaw;
    const url = asString(entry.url);
    const command = asString(entry.command);
    let transport: McpServer['transport'];
    if (url !== undefined && url.length > 0) transport = 'http';
    else if (command !== undefined && command.length > 0) transport = 'stdio';
    else {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'mcp', `MCP server '${name}' has neither 'command' nor 'url'; skipped`, name),
      );
      continue;
    }
    const server: McpServer = { name, scope, sourcePath: '.codex/config.toml', transport };
    const used = new Set<string>();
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
      server.url = url!;
      used.add('url');
    }
    if (entry.http_headers !== undefined && isPlainObject(entry.http_headers)) {
      const headers = asStringRecord(entry.http_headers);
      if (headers && Object.keys(headers).length > 0) server.headers = headers;
      used.add('http_headers');
    }
    if (typeof entry.enabled === 'boolean') {
      server.enabled = entry.enabled;
      used.add('enabled');
    }
    if (entry.enabled_tools !== undefined) {
      const list = asStringList(entry.enabled_tools, { split: 'comma' });
      if (list && list.length > 0) server.includeTools = list;
      used.add('enabled_tools');
    }
    if (entry.disabled_tools !== undefined) {
      const list = asStringList(entry.disabled_tools, { split: 'comma' });
      if (list && list.length > 0) server.excludeTools = list;
      used.add('disabled_tools');
    }
    if (typeof entry.tool_timeout_sec === 'number' && Number.isFinite(entry.tool_timeout_sec)) {
      server.timeoutMs = Math.round(entry.tool_timeout_sec * 1000);
      used.add('tool_timeout_sec');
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

function readHookGroups(
  eventRaw: string,
  groupsRaw: unknown,
  sourcePath: string,
  scope: Scope,
  bundle: Bundle,
): void {
  if (!Array.isArray(groupsRaw)) {
    bundle.diagnostics.push(
      diag(
        'warn',
        'parse-error',
        'hooks',
        `Hooks for event '${eventRaw}' in ${sourcePath} are not an array; skipped`,
        eventRaw,
      ),
    );
    return;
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
      if (typeRaw === 'prompt' || typeRaw === 'agent') {
        bundle.diagnostics.push(
          diag(
            'warn',
            'dropped',
            'hooks',
            `Codex parses but skips '${typeRaw}' hook handlers; handler for event '${eventRaw}' dropped`,
            eventRaw,
          ),
        );
        continue;
      }
      if (typeRaw !== 'command' && typeRaw !== 'mcp_tool') {
        bundle.diagnostics.push(
          diag(
            'warn',
            'dropped',
            'hooks',
            `Hook handler type '${typeRaw ?? ''}' for event '${eventRaw}' is not supported by Codex; dropped`,
            eventRaw,
          ),
        );
        continue;
      }
      const hook: Hook = {
        event: toCanonicalEvent(ADAPTER_ID, eventRaw),
        type: typeRaw,
        scope,
        sourcePath,
      };
      if (matcherRaw !== undefined) hook.matcher = readHookMatcher(ADAPTER_ID, hook.event, matcherRaw);
      const mapped = new Set(['type', 'timeout']);
      if (typeRaw === 'command') {
        mapped.add('command');
        const cmd = asString(handlerRaw.command);
        if (cmd === undefined) {
          bundle.diagnostics.push(
            diag(
              'warn',
              'parse-error',
              'hooks',
              `Command hook for event '${eventRaw}' has no command; skipped`,
              eventRaw,
            ),
          );
          continue;
        }
        hook.command = cmd;
      } else {
        mapped.add('server');
        mapped.add('tool');
        mapped.add('input');
        const server = asString(handlerRaw.server);
        const tool = asString(handlerRaw.tool);
        if (server === undefined || tool === undefined) {
          bundle.diagnostics.push(
            diag(
              'warn',
              'parse-error',
              'hooks',
              `mcp_tool hook for event '${eventRaw}' requires 'server' and 'tool'; skipped`,
              eventRaw,
            ),
          );
          continue;
        }
        hook.server = server;
        hook.tool = tool;
        if (handlerRaw.input !== undefined) {
          if (isPlainObject(handlerRaw.input)) {
            hook.input = stripUndefinedDeep(handlerRaw.input) as Record<string, unknown>;
          } else {
            bundle.diagnostics.push(
              diag('warn', 'parse-error', 'hooks', `mcp_tool hook 'input' for event '${eventRaw}' is not an object; ignored`, eventRaw),
            );
          }
        }
      }
      if (typeof handlerRaw.timeout === 'number' && Number.isFinite(handlerRaw.timeout)) {
        hook.timeoutMs = Math.round(handlerRaw.timeout * 1000);
      }
      const extra: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(handlerRaw)) {
        if (mapped.has(k)) continue;
        extra[k] = v;
      }
      setItemExtra(hook, ADAPTER_ID, extra);
      bundle.hooks.push(hook);
    }
  }
}

async function readHooks(
  root: string,
  scope: Scope,
  config: Record<string, unknown>,
  bundle: Bundle,
): Promise<void> {
  const hooksJson = await readJsonStrictIfExists(path.join(root, '.codex', 'hooks.json'));
  if (hooksJson.exists) {
    if (hooksJson.error) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'hooks', `.codex/hooks.json is not valid JSON: ${hooksJson.error}; skipped`, '.codex/hooks.json'),
      );
    } else if (!isPlainObject(hooksJson.value)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'hooks', '.codex/hooks.json top-level value is not an object; skipped', '.codex/hooks.json'),
      );
    } else {
      if (typeof hooksJson.value.description === 'string') {
        mergeBundleExtra(bundle, ADAPTER_ID, { hooksDescription: hooksJson.value.description });
      }
      if (hooksJson.value.hooks !== undefined) {
        if (!isPlainObject(hooksJson.value.hooks)) {
          bundle.diagnostics.push(
            diag('warn', 'parse-error', 'hooks', '.codex/hooks.json "hooks" is not an object; skipped', '.codex/hooks.json'),
          );
        } else {
          for (const [eventRaw, groupsRaw] of Object.entries(hooksJson.value.hooks)) {
            readHookGroups(eventRaw, groupsRaw, '.codex/hooks.json', scope, bundle);
          }
        }
      }
    }
  }

  // `codex_hooks` is the old name (codex.md:544).
  const features = isPlainObject(config.features) ? config.features : {};
  if (features.hooks === false || (features.hooks === undefined && features.codex_hooks === false)) bundle.hooksOffIn = '.codex/config.toml ([features] hooks)';

  if (config.hooks !== undefined) {
    if (!isPlainObject(config.hooks)) {
      bundle.diagnostics.push(
        diag('warn', 'parse-error', 'hooks', '.codex/config.toml "hooks" is not a table; skipped', '.codex/config.toml'),
      );
    } else {
      for (const [eventRaw, groupsRaw] of Object.entries(config.hooks)) {
        readHookGroups(eventRaw, groupsRaw, '.codex/config.toml', scope, bundle);
      }
    }
  }
}

/** Commands one prefix_rule may stand for. */
const MAX_ALTERNATIVES = 100;

async function readPermissions(root: string, scope: Scope, bundle: Bundle): Promise<void> {
  const rulesRoot = path.join(root, '.codex', 'rules');
  const files = (await walkFiles(rulesRoot)).filter((f) => f.toLowerCase().endsWith('.rules'));
  if (files.length === 0) return;
  const permissions: Permissions = { allow: [], ask: [], deny: [] };
  const meta: { allow: Record<string, unknown>[]; ask: Record<string, unknown>[]; deny: Record<string, unknown>[] } = {
    allow: [],
    ask: [],
    deny: [],
  };
  let mappedRules = 0;
  for (const rel of files) {
    const text = (await readTextIfExists(path.join(rulesRoot, ...rel.split('/')))) ?? '';
    const parsed = parsePrefixRules(text);
    if (parsed.errors.length > 0) {
      bundle.diagnostics.push(
        diag(
          'warn',
          'parse-error',
          'permissions',
          `.codex/rules/${rel} has invalid Starlark prefix_rule syntax (${parsed.errors.join('; ')}); a rule that is left out for this ${WEAKENED} if it was a forbidden or prompt rule`,
          `.codex/rules/${rel}`,
        ),
      );
      // Any of them may have been a `forbidden` rule.
      permissions.unread = ['bash'];
    }
    parsed.rules.forEach((rule, index) => {
      const item = `.codex/rules/${rel}#${index + 1}`;
      const decision = rule.decision ?? 'allow';
      const effect = decision === 'allow' ? 'allow' : decision === 'prompt' ? 'ask' : 'deny';
      // `["git", ["push", "fetch"]]` is a rule for `git push` and one for `git fetch`.
      const commands = rule.pattern.reduce<string[][]>(
        (starts, words) => starts.slice(0, MAX_ALTERNATIVES + 1).flatMap((start) => (Array.isArray(words) ? words : [words]).map((word) => [...start, word])),
        [[]],
      );
      if (commands.length > MAX_ALTERNATIVES) {
        bundle.diagnostics.push(permissionDropDiagnostic(effect, item, `prefix_rule in ${item} has more than ${MAX_ALTERNATIVES} alternatives; dropped`));
        if (effect !== 'allow') permissions.unread = ['bash'];
        return;
      }
      if (commands.length > 1 && rule.match !== undefined) {
        bundle.diagnostics.push(diag('warn', 'lossy', 'permissions', `The 'match' examples of ${item} are not carried over: the rule has alternatives and becomes ${commands.length} rules`, item, 'match'));
      }
      for (const words of commands) {
        const canonical = formatRuleString('bash', words.map(shellWord).join(' '));
        permissions[effect].push(canonical);
        mappedRules += 1;
        const metaEntry: Record<string, unknown> = { rule: canonical };
        if (rule.justification !== undefined) metaEntry.justification = rule.justification;
        // Examples are for the rule as a whole and may not fit one alternative.
        if (commands.length === 1 && rule.match !== undefined) metaEntry.match = rule.match;
        if (rule.not_match !== undefined) metaEntry.not_match = rule.not_match;
        if (Object.keys(metaEntry).length > 1) meta[effect].push(metaEntry);
      }
    });
  }
  if (mappedRules > 0) {
    bundle.permissions = permissions;
    const metaPatch: Record<string, unknown> = {};
    for (const effect of ['allow', 'ask', 'deny'] as const) {
      if (meta[effect].length > 0) metaPatch[effect] = meta[effect];
    }
    if (Object.keys(metaPatch).length > 0) {
      mergeBundleExtra(bundle, ADAPTER_ID, { permissionRules: metaPatch });
    }
  }
  void scope;
}

async function read(root: string, opts: { scope: Scope; kinds: ArtifactKind[] }): Promise<Bundle> {
  const bundle = createBundle(ADAPTER_ID);
  const kinds = opts.kinds.length > 0 ? opts.kinds : ALL_KINDS;
  const scope = opts.scope;
  const config = await loadConfig(root, bundle);

  if (wantKind(kinds, 'instructions')) await readInstructions(root, scope, config, bundle);
  if (wantKind(kinds, 'skills')) await readSkills(root, scope, bundle);
  if (wantKind(kinds, 'commands')) await readCommands(root, scope, bundle);
  if (wantKind(kinds, 'agents')) await readAgents(root, scope, bundle);
  if (wantKind(kinds, 'mcp')) readMcp(config, scope, bundle);
  if (wantKind(kinds, 'hooks')) await readHooks(root, scope, config, bundle);
  if (wantKind(kinds, 'permissions')) await readPermissions(root, scope, bundle);

  const configExtra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config)) {
    if (k === 'mcp_servers' || k === 'hooks') continue;
    configExtra[k] = v;
  }
  if (Object.keys(configExtra).length > 0) {
    mergeBundleExtra(bundle, ADAPTER_ID, { config: configExtra });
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
  const codexExtra = isPlainObject(bundle.extra?.[ADAPTER_ID])
    ? copyPlainObject(bundle.extra![ADAPTER_ID])
    : {};
  const configOut: Record<string, unknown> = {};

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
        rel = '.codex/AGENTS.md';
      } else {
        rel = joinPath(ins.dir, 'AGENTS.md');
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
      nestedFileName: 'AGENTS.md',
    });
    diagnostics.push(...fallback.diagnostics);
    const ruleScope: Scope = bundle.rules[0]?.scope ?? 'project';
    for (const [dir, sections] of fallback.sectionsByDir) {
      const rel = ruleScope === 'user' ? '.codex/AGENTS.md' : joinPath(dir, 'AGENTS.md');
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
          `Multiple instructions (${p.instructionNames.join(', ')}) merged into ${rel}; Codex reads at most one AGENTS.md per directory`,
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
          diag('warn', 'lossy', 'skills', `Skill name '${skill.name}' normalized to '${folder}' for Codex skill directory`, skill.name, 'name'),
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
          diag('warn', 'lossy', 'skills', `Skill '${skill.name}' has no description; Codex SKILL.md requires a description`, skill.name, 'description'),
        );
      }
      if (skill.allowedTools !== undefined && skill.allowedTools.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'skills', `Skill allowedTools (${skill.allowedTools.join(', ')}) are not supported by Codex SKILL.md; not carried over`, skill.name, 'allowedTools'),
        );
      }
      if (skill.license !== undefined) {
        diagnostics.push(diag('warn', 'lossy', 'skills', `Skill license '${skill.license}' is not supported by Codex SKILL.md; not carried over`, skill.name, 'license'));
      }
      if (skill.compatibility !== undefined) {
        diagnostics.push(diag('warn', 'lossy', 'skills', `Skill compatibility is not supported by Codex SKILL.md; not carried over`, skill.name, 'compatibility'));
      }
      if (skill.metadata !== undefined && Object.keys(skill.metadata).length > 0) {
        diagnostics.push(diag('warn', 'lossy', 'skills', `Skill metadata is not supported by Codex SKILL.md; not carried over`, skill.name, 'metadata'));
      }

      let openaiYaml = copyPlainObject(sExtra.openaiYaml);
      if (skill.disableModelInvocation !== undefined) {
        const policy = copyPlainObject(openaiYaml.policy);
        policy.allow_implicit_invocation = !skill.disableModelInvocation;
        openaiYaml = { ...openaiYaml, policy };
      }

      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, codexPromptPlaceholders, 'skills', skill, diagnostics);
      const content = serializeFrontmatter(fm, bodyText.trim());
      filesMapPut(files, { path: `.agents/skills/${folder}/SKILL.md`, content });
      if (Object.keys(openaiYaml).length > 0) {
        filesMapPut(files, {
          path: `.agents/skills/${folder}/agents/openai.yaml`,
          content: stringifyYaml(openaiYaml, { lineWidth: 0 }),
        });
      }
      for (const f of skill.files) {
        if (!safeRelFile(f.path)) {
          diagnostics.push(diag('warn', 'lossy', 'skills', `Supporting file '${f.path}' has an unsafe path and is not carried over`, skill.name, 'files'));
          continue;
        }
        filesMapPut(files, { path: `.agents/skills/${folder}/${f.path}`, content: f.content });
      }
    }
  }

  // ---- commands: deprecated prompts -> skills fallback --------------------
  if (wantKind(kinds, 'commands')) {
    for (const cmd of bundle.commands) {
      reportForeignExtras(ADAPTER_ID, 'commands', cmd.name, cmd.extra, diagnostics);
      const safeName = toKebab(cmd.name, 'command');
      if (safeName !== cmd.name) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command name '${cmd.name}' normalized to '${safeName}' for Codex skill directory`, cmd.name, 'name'),
        );
      }
      const bodyText = renderPlaceholders(ADAPTER_ID, bundle.source, codexPromptPlaceholders, 'commands', cmd, diagnostics);
      const rawDesc = (cmd.description ?? firstNonEmptyLine(bodyText)).trim();
      const description = rawDesc.length > 0 ? rawDesc : `Converted command '${cmd.name}'`;
      const fm: Record<string, unknown> = { name: safeName, description };
      const target = `.agents/skills/${safeName}/SKILL.md`;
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
      filesMapPut(files, {
        path: `.agents/skills/${safeName}/agents/openai.yaml`,
        content: stringifyYaml({ policy: { allow_implicit_invocation: false } }, { lineWidth: 0 }),
      });
      if (cmd.argumentHint !== undefined && cmd.argumentHint.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command argumentHint '${cmd.argumentHint}' is not representable in a Codex skill; not carried over`, cmd.name, 'argumentHint'),
        );
      }
      if (cmd.model !== undefined) {
        diagnostics.push(
          diag('warn', 'model', 'commands', `Model '${cmd.model}' for command '${cmd.name}' has no Codex skill equivalent; dropped`, cmd.name),
        );
      }
      if (cmd.agent !== undefined) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command agent '${cmd.agent}' is not representable in a Codex skill; not carried over`, cmd.name, 'agent'),
        );
      }
      if (cmd.allowedTools !== undefined && cmd.allowedTools.length > 0) {
        diagnostics.push(
          diag('warn', 'lossy', 'commands', `Command allowedTools (${cmd.allowedTools.join(', ')}) are not representable in a Codex skill; not carried over`, cmd.name, 'allowedTools'),
        );
      }
      diagnostics.push(
        diag(
          'warn',
          'approximated',
          'commands',
          `Command '${cmd.name}' converted to a Codex skill at ${target}; Codex custom prompts are deprecated and skills have no argument substitution (implicit invocation disabled via agents/openai.yaml)`,
          cmd.name,
        ),
      );
    }
  }

  // ---- agents: TOML custom agents -----------------------------------------
  if (wantKind(kinds, 'agents')) {
    for (const agent of bundle.agents) {
      reportForeignExtras(ADAPTER_ID, 'agents', agent.name, agent.extra, diagnostics, ['fileName', 'originalName']);
      const aExtra = isPlainObject(agent.extra?.[ADAPTER_ID]) ? copyPlainObject(agent.extra![ADAPTER_ID]) : {};
      const originalName = asString(aExtra.originalName);
      const fileNameHint = asString(aExtra.fileName);
      const safeName = toKebab(agent.name, 'agent');
      if (safeName !== agent.name) {
        diagnostics.push(
          diag('warn', 'lossy', 'agents', `Agent name '${agent.name}' normalized to '${safeName}' for Codex agent file`, agent.name, 'name'),
        );
      }
      let fileBase = safeName;
      if (fileNameHint && safeRelPathNoExt(fileNameHint)) fileBase = fileNameHint;

      const obj: Record<string, unknown> = {};
      obj.name = originalName ?? safeName;
      if (agent.description.length > 0) obj.description = agent.description;
      else {
        obj.description = '';
        diagnostics.push(
          diag('warn', 'lossy', 'agents', `Agent '${agent.name}' has an empty description; Codex requires description`, agent.name, 'description'),
        );
      }
      if (agent.model !== undefined) {
        obj.model = resolveModel(
          ADAPTER_ID,
          'agents',
          agent.name,
          agent.model,
          opts.modelMap,
          diagnostics,
          `Model '${agent.model}' for agent '${agent.name}' passed through verbatim; verify it is valid for Codex`,
        );
      }
      obj.developer_instructions = agent.body.trim();
      for (const [k, v] of Object.entries(aExtra)) {
        if (k === 'fileName' || k === 'originalName') continue;
        if (k === 'name' || k === 'description' || k === 'developer_instructions' || k === 'model') continue;
        obj[k] = v;
      }
      if (agent.tools !== undefined) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'agents',
            `Agent tools (${agent.tools.join(', ')}) are not supported by Codex custom agents (subagents inherit parent tools); not carried over`,
            agent.name,
            'tools',
          ),
        );
      }
      if (agent.disallowedTools !== undefined && agent.disallowedTools.length > 0) {
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'agents',
            `Agent disallowedTools (${agent.disallowedTools.join(', ')}) are not supported by Codex custom agents; not carried over`,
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
            `Agent mode '${agent.mode}' has no Codex custom agent equivalent (custom agents are subagents); not carried over`,
            agent.name,
            'mode',
          ),
        );
      }
      const content = stringifyToml(obj);
      filesMapPut(files, {
        path: `.codex/agents/${fileBase}.toml`,
        content: content.endsWith('\n') ? content : content + '\n',
      });
    }
  }

  // ---- MCP ----------------------------------------------------------------
  if (wantKind(kinds, 'mcp')) {
    const serversOut: Record<string, unknown> = {};
    let any = false;
    for (const server of portableMcpServers(ADAPTER_ID, bundle, diagnostics)) {
      reportForeignExtras(ADAPTER_ID, 'mcp', server.name, server.extra, diagnostics);
      if (server.transport === 'sse') {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'mcp',
            `Codex supports only stdio and Streamable HTTP MCP transports; SSE server '${server.name}' dropped`,
            server.name,
          ),
        );
        continue;
      }
      const sExtra = nativeMcpFields(ADAPTER_ID, bundle, server, diagnostics);
      const entry: Record<string, unknown> = { ...sExtra };
      const mappedKeys = [
        'command',
        'args',
        'env',
        'cwd',
        'url',
        'http_headers',
        'enabled',
        'enabled_tools',
        'disabled_tools',
        'tool_timeout_sec',
      ];
      for (const k of mappedKeys) delete entry[k];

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
            diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has headers, which Codex stdio MCP servers do not support; not carried over`, server.name, 'headers'),
          );
        }
      } else {
        if (!server.url) {
          diagnostics.push(
            diag('warn', 'dropped', 'mcp', `MCP server '${server.name}' has no url for http transport; dropped`, server.name),
          );
          continue;
        }
        entry.url = server.url;
        if (server.headers && Object.keys(server.headers).length > 0) entry.http_headers = server.headers;
        if (server.cwd !== undefined) {
          diagnostics.push(
            diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has cwd, which Codex HTTP MCP servers do not support; not carried over`, server.name, 'cwd'),
          );
        }
        if (server.env && Object.keys(server.env).length > 0) {
          diagnostics.push(
            diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has env, which Codex HTTP MCP servers do not support; not carried over`, server.name, 'env'),
          );
        }
        if (server.command || (server.args && server.args.length > 0)) {
          diagnostics.push(
            diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' has stdio fields (command/args), which Codex HTTP MCP servers do not support; not carried over`, server.name, 'command/args'),
          );
        }
      }
      if (server.enabled !== undefined) entry.enabled = server.enabled;
      if (server.timeoutMs !== undefined) {
        entry.tool_timeout_sec = server.timeoutMs / 1000;
        diagnostics.push(
          diag(
            'warn',
            'lossy',
            'mcp',
            `MCP server '${server.name}' timeoutMs mapped to Codex tool_timeout_sec (${server.timeoutMs / 1000}s)`,
            server.name,
            'timeoutMs',
          ),
        );
      }
      if (server.includeTools && server.includeTools.length > 0) entry.enabled_tools = server.includeTools;
      if (server.excludeTools && server.excludeTools.length > 0) entry.disabled_tools = server.excludeTools;
      serversOut[server.name] = entry;
      any = true;
    }
    if (any) configOut.mcp_servers = serversOut;
  }

  // ---- hooks --------------------------------------------------------------
  if (wantKind(kinds, 'hooks')) {
    const hooksDesc = typeof codexExtra.hooksDescription === 'string' ? codexExtra.hooksDescription : undefined;
    const eventMap: Record<string, unknown[]> = {};
    for (const hook of bundle.hooks) {
      reportForeignExtras(ADAPTER_ID, 'hooks', hookItemName(hook), hook.extra, diagnostics);
      const eventName = fromCanonicalEvent(ADAPTER_ID, hook.event);
      if (!eventName) {
        diagnostics.push(
          diag('warn', 'dropped', 'hooks', `Hook event '${hook.event}' has no Codex hook mapping; dropped`, hookItemName(hook)),
        );
        continue;
      }
      const hExtra = isPlainObject(hook.extra?.[ADAPTER_ID]) ? copyPlainObject(hook.extra![ADAPTER_ID]) : {};
      const handler: Record<string, unknown> = { ...hExtra };
      for (const k of ['type', 'command', 'server', 'tool', 'input', 'timeout']) delete handler[k];
      if (hook.type === 'command') {
        if (!hook.command) {
          diagnostics.push(
            diag('warn', 'dropped', 'hooks', `Command hook for event '${hook.event}' has no command; dropped`, hookItemName(hook)),
          );
          continue;
        }
        handler.type = 'command';
        handler.command = hook.command;
      } else if (hook.type === 'mcp_tool') {
        if (!hook.server || !hook.tool) {
          diagnostics.push(
            diag('warn', 'dropped', 'hooks', `mcp_tool hook for event '${hook.event}' requires server and tool; dropped`, hookItemName(hook)),
          );
          continue;
        }
        handler.type = 'mcp_tool';
        handler.server = hook.server;
        handler.tool = hook.tool;
        if (hook.input !== undefined) handler.input = hook.input;
      } else {
        diagnostics.push(
          diag(
            'warn',
            'dropped',
            'hooks',
            `Codex supports only command and mcp_tool hook handlers; '${hook.type}' hook for event '${hook.event}' dropped`,
            hookItemName(hook),
          ),
        );
        continue;
      }
      if (hook.timeoutMs !== undefined) handler.timeout = hook.timeoutMs / 1000;
      const group: Record<string, unknown> = {};
      const matcher = resolveHookMatcher(ADAPTER_ID, bundle.source, hook, diagnostics, ctx);
      if (matcher !== undefined) group.matcher = matcher;
      group.hooks = [handler];
      const list = eventMap[eventName] ?? [];
      list.push(group);
      eventMap[eventName] = list;
    }
    if (Object.keys(eventMap).length > 0 || hooksDesc !== undefined) {
      const out: Record<string, unknown> = {};
      if (hooksDesc !== undefined) out.description = hooksDesc;
      out.hooks = eventMap;
      filesMapPut(files, {
        path: '.codex/hooks.json',
        content: JSON.stringify(out, null, 2) + '\n',
        merge: 'json',
      });
    }
  }

  // ---- permissions + config.toml extras -----------------------------------
  const wantPermissions = wantKind(kinds, 'permissions');
  if (wantPermissions) {
    reportForeignBundleExtras(ADAPTER_ID, bundle, diagnostics);
  }

  if (wantPermissions) {
    const configExtra = copyPlainObject(codexExtra.config);
    for (const [k, v] of Object.entries(configExtra)) {
      if (k === 'mcp_servers' || k === 'hooks') continue;
      configOut[k] = v;
    }
    if (bundle.permissions !== undefined) {
      const metaRoot = isPlainObject(codexExtra.permissionRules) ? copyPlainObject(codexExtra.permissionRules) : {};
      const ruleBlocks: string[] = [];
      const usedMeta = new Set<string>();
      for (const effect of ['allow', 'ask', 'deny'] as const) {
        const metaList = Array.isArray(metaRoot[effect])
          ? (metaRoot[effect] as unknown[]).filter((m): m is Record<string, unknown> => isPlainObject(m))
          : [];
        const mappedBlocks = planPermissionEffect(ADAPTER_ID, effect, bundle.permissions[effect], diagnostics, {
          ctx,
          roundTrip: bundle.source === ADAPTER_ID ? {} : undefined,
          mapRule: (parsed, rule) => {
            if (parsed.tool !== 'bash') {
              diagnostics.push(
                permissionDropDiagnostic(
                  effect,
                  rule,
                  `Permission rule '${rule}' (${effect}) uses tool '${parsed.tool}', which Codex .rules execpolicy cannot represent; dropped`,
                ),
              );
              return undefined;
            }
            if (parsed.specifier === undefined || parsed.specifier.trim().length === 0) {
              diagnostics.push(
                permissionDropDiagnostic(
                  effect,
                  rule,
                  `Permission rule '${rule}' (${effect}) has no command pattern and cannot be written as a Codex prefix_rule; dropped`,
                ),
              );
              return undefined;
            }
            const command =
              bundle.source === ADAPTER_ID ? parsed.specifier : commandPrefix(effect, rule, parsed.specifier, 'Codex', diagnostics);
            if (command === undefined) return undefined;
            if (bundle.source !== ADAPTER_ID && effect === 'allow' && hasOddSpaces(command.replace(/"[^"\\]*"|'[^']*'/g, 'x'))) {
              diagnostics.push(widened(rule, 'Codex compares words, so it would also allow the command with other white space'));
              return undefined;
            }
            // Rules from Codex itself are literal words already.
            const built: ReturnType<typeof buildPrefixPattern> =
              bundle.source === ADAPTER_ID ? { pattern: splitShellWords(command), approximated: false } : buildPrefixPattern(command);
            if (!built.pattern) {
              diagnostics.push(
                permissionDropDiagnostic(
                  effect,
                  rule,
                  `Permission rule '${rule}' (${effect}) cannot be represented as a Codex prefix_rule pattern${built.error ? ` (${built.error})` : ''}; dropped`,
                ),
              );
              return undefined;
            }
            if (built.approximated) {
              diagnostics.push(
                diag(
                  'warn',
                  'approximated',
                  'permissions',
                  `Permission rule '${rule}' (${effect}) approximated as Codex prefix_rule pattern ${JSON.stringify(built.pattern)}`,
                  rule,
                ),
              );
            }
            const decision = effect === 'allow' ? 'allow' : effect === 'ask' ? 'prompt' : 'forbidden';
            const ruleObj: Record<string, unknown> = { pattern: built.pattern, decision };
            const metaEntry = metaList.find((m) => m.rule === rule && !usedMeta.has(`${effect}|${JSON.stringify(m)}`));
            if (metaEntry) {
              usedMeta.add(`${effect}|${JSON.stringify(metaEntry)}`);
              if (typeof metaEntry.justification === 'string') ruleObj.justification = metaEntry.justification;
              if (Array.isArray(metaEntry.match)) ruleObj.match = metaEntry.match;
              if (Array.isArray(metaEntry.not_match)) ruleObj.not_match = metaEntry.not_match;
            }
            return serializePrefixRule(ruleObj);
          },
          key: (block) => block,
        });
        ruleBlocks.push(...mappedBlocks);
      }
      if (ruleBlocks.length > 0) {
        filesMapPut(files, {
          path: '.codex/rules/harness-bridge.rules',
          content: ruleBlocks.join('\n\n') + '\n',
        });
      }
    }
  }

  if (Object.keys(configOut).length > 0) {
    const content = stringifyToml(configOut as Record<string, unknown>);
    filesMapPut(files, {
      path: '.codex/config.toml',
      content: content.endsWith('\n') ? content : content + '\n',
      merge: 'toml',
    });
  }

  return { files: [...files.values()], diagnostics };
}

// ---------------------------------------------------------------------------
// Adapter export
// ---------------------------------------------------------------------------

export const codexAdapter: Adapter = {
  id: ADAPTER_ID,
  displayName: 'Codex',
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
      (await pathExists(path.join(root, '.codex'))) ||
      (await pathExists(path.join(root, 'AGENTS.override.md')))
    );
  },
  read,
  plan,
};

export default codexAdapter;
