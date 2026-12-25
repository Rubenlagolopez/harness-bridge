/**
 * Project configuration file (roadmap W-1).
 *
 * `.harness-bridge.json` or `.harness-bridge.jsonc` (comments are allowed in
 * both) holds defaults for `convert` and `check`.  It is data only: there is
 * no executable config, because running code that comes with a repository just
 * to convert its files would be a security risk.
 *
 * A config can come from an untrusted repository, so its paths must stay
 * inside the directory of the file, and it cannot turn on `--force`.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  ARTIFACT_KINDS,
  HARNESS_IDS,
  type AdapterOptions,
  type ArtifactKind,
  type Base,
  type Bundle,
  type Diagnostic,
  type HarnessId,
  type Scope,
} from './ir/types.js';
import { formatRuleString, parseRuleString, splitMcpCanonical } from './ir/tools.js';
import { SECRET_MODES, type SecretMode } from './secrets.js';
import { isPlainObject, normalizeMcpPart } from './adapters/common.js';
import { pathExists, readTextIfExists } from './util/fs.js';
import { parseJsonc } from './util/merge.js';

export const CONFIG_FILE_NAMES = ['.harness-bridge.json', '.harness-bridge.jsonc'] as const;

/** Kinds whose items have a name that ends up in the target. */
export const RENAMABLE_KINDS = ['rules', 'skills', 'commands', 'agents', 'mcp'] as const;
export type RenamableKind = (typeof RENAMABLE_KINDS)[number];
/** Old name -> new name, per kind. */
export type RenameMap = Partial<Record<RenamableKind, Record<string, string>>>;

/** Changes to the source artifacts, applied before any target is planned. */
export interface SourceOverrides {
  /** Path globs (`.claude/rules/**`) or `<kind>:<name glob>` (`mcp:internal-*`). */
  ignore?: string[];
  rename?: RenameMap;
}

export interface ProjectConfig extends SourceOverrides {
  from?: HarnessId | 'auto';
  to?: HarnessId[];
  kinds?: ArtifactKind[];
  scope?: Scope;
  /** Absolute; written relative to the config file. */
  src?: string;
  /** Absolute; written relative to the config file. */
  out?: string;
  options?: AdapterOptions;
  /** Source model -> target model, or `<harness id>:<source model>` for one target. */
  modelMap?: Record<string, string>;
  expandImports?: boolean;
  secrets?: SecretMode;
  copyHookScripts?: boolean;
}

/** Invalid configuration; the CLI reports it as bad usage (exit code 2). */
export class ConfigError extends Error {}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

type Validator<T> = (value: unknown, key: string) => T;

function fail(key: string, expected: string): never {
  throw new ConfigError(`'${key}' ${expected}`);
}

const list = (values: readonly (string | number)[]): string => values.join(', ');

function oneOf<T extends string | number>(...allowed: readonly T[]): Validator<T> {
  return (value, key) => allowed.find((v) => v === value) ?? fail(key, `must be one of: ${list(allowed)}`);
}

function text(value: unknown, key: string): string {
  return typeof value === 'string' && value.trim() !== '' ? value : fail(key, 'must be a non-empty string');
}

function flag(value: unknown, key: string): boolean {
  return typeof value === 'boolean' ? value : fail(key, 'must be true or false');
}

function listOf<T>(item: Validator<T>): Validator<T[]> {
  return (value, key) => {
    if (!Array.isArray(value) || value.length === 0) return fail(key, 'must be a non-empty list');
    return value.map((entry, i) => item(entry, `${key}[${i}]`));
  };
}

/** The entries of an object whose keys are all in `allowed` (any key when omitted). */
function entriesOf(value: unknown, key: string, allowed?: readonly string[]): [name: string, value: unknown, key: string][] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return fail(key || 'config', 'must be an object');
  return Object.entries(value).map(([name, entry]) => {
    const full = key === '' ? name : `${key}.${name}`;
    if (allowed && !allowed.includes(name)) fail(full, `is not a known key; expected one of: ${list(allowed)}`);
    return [name, entry, full];
  });
}

const OPTION_VALIDATORS: Record<string, Record<string, Validator<unknown>>> = {
  copilot: { legacyPrompts: flag },
  opencode: { configVersion: oneOf(1, 2) },
};

function adapterOptions(value: unknown, key: string): AdapterOptions {
  const options: AdapterOptions = {};
  for (const [id, entry, idKey] of entriesOf(value, key, Object.keys(OPTION_VALIDATORS))) {
    const validators = OPTION_VALIDATORS[id]!;
    const fields = entriesOf(entry, idKey, Object.keys(validators));
    options[id] = Object.fromEntries(fields.map(([name, field, fieldKey]) => [name, validators[name]!(field, fieldKey)]));
  }
  return options;
}

const leavesDir = (relative: string): boolean =>
  relative === '..' || relative.startsWith('../') || relative.startsWith('..\\') || path.isAbsolute(relative);

/** Lexically safe relative path: no absolute path, drive letter or `..` that leaves the project. */
function relativePath(value: unknown, key: string): string {
  const raw = text(value, key);
  const relative = path.posix.normalize(raw.replaceAll('\\', '/'));
  if (raw.includes('\0') || relative.startsWith('/') || /^[A-Za-z]:/.test(raw) || leavesDir(relative)) {
    return fail(key, 'must be a relative path inside the directory of the config file');
  }
  return relative;
}

function ignorePattern(value: unknown, key: string): string {
  const raw = text(value, key);
  if (/[[\]{}!]/.test(raw)) return fail(key, 'only supports the wildcards *, ** and ?');
  const kind = /^([A-Za-z]+):(.*)$/s.exec(raw);
  if (!kind) return relativePath(raw, key).replace(/\/$/, '');
  if (kind[1] === 'permissions') return fail(key, "cannot select permissions by name; leave them out with 'kinds'");
  oneOf(...ARTIFACT_KINDS)(kind[1], `${key} kind`);
  text(kind[2], `${key} name`);
  return raw;
}

function newName(value: unknown, key: string): string {
  const name = text(value, key);
  if (/[\\\0-\x1f\x7f]/.test(name) || name.startsWith('/') || name.split('/').includes('..')) {
    return fail(key, 'must be a plain name');
  }
  return name;
}

/** Names that would end up in the same file on a case-insensitive file system count as equal. */
const nameKey = (name: string): string => name.toLowerCase();

function renameMap(value: unknown, key: string): RenameMap {
  const result: RenameMap = {};
  for (const [kind, names, kindKey] of entriesOf(value, key, RENAMABLE_KINDS)) {
    const taken = new Map<string, string>();
    // A Map keeps names such as `__proto__` harmless until the object is built.
    const renames = new Map<string, string>();
    for (const [from, to, nameKeyPath] of entriesOf(names, kindKey)) {
      const target = newName(to, nameKeyPath);
      const other = taken.get(nameKey(target));
      if (other !== undefined) fail(nameKeyPath, `gives '${from}' the same new name as '${other}'`);
      taken.set(nameKey(target), from);
      renames.set(from, target);
    }
    result[kind as RenamableKind] = Object.fromEntries(renames);
  }
  return result;
}

function modelMap(value: unknown, key: string): Record<string, string> {
  return Object.fromEntries(
    entriesOf(value, key).map(([from, to, entryKey]) => {
      const source = HARNESS_IDS.reduce((name, id) => (name.startsWith(`${id}:`) ? name.slice(id.length + 1) : name), from);
      if (source.trim() === '') fail(entryKey, 'must name a source model');
      return [from, text(to, entryKey)];
    }),
  );
}

const CONFIG_KEYS = ['from', 'to', 'kinds', 'scope', 'src', 'out', 'options', 'modelMap', 'expandImports', 'secrets', 'copyHookScripts', 'ignore', 'rename'] as const;

/** Validate a parsed config file. `src` and `out` stay relative; throws `ConfigError` naming the key. */
export function validateConfig(value: unknown): ProjectConfig {
  const config: ProjectConfig = {};
  const harness = oneOf(...HARNESS_IDS);
  for (const [name, entry, key] of entriesOf(value, '', CONFIG_KEYS)) {
    switch (name as (typeof CONFIG_KEYS)[number]) {
      case 'from':
        config.from = oneOf('auto' as const, ...HARNESS_IDS)(entry, key);
        break;
      case 'to':
        config.to = Array.isArray(entry) ? listOf(harness)(entry, key) : [harness(entry, key)];
        break;
      case 'kinds':
        config.kinds = listOf(oneOf(...ARTIFACT_KINDS))(entry, key);
        break;
      case 'scope':
        config.scope = oneOf('project' as const, 'user' as const)(entry, key);
        break;
      case 'src':
        config.src = relativePath(entry, key);
        break;
      case 'out':
        config.out = relativePath(entry, key);
        break;
      case 'options':
        config.options = adapterOptions(entry, key);
        break;
      case 'modelMap':
        config.modelMap = modelMap(entry, key);
        break;
      case 'expandImports':
        config.expandImports = flag(entry, key);
        break;
      case 'secrets':
        config.secrets = oneOf(...SECRET_MODES)(entry, key);
        break;
      case 'copyHookScripts':
        config.copyHookScripts = flag(entry, key);
        break;
      case 'ignore':
        config.ignore = listOf(ignorePattern)(entry, key);
        break;
      case 'rename':
        config.rename = renameMap(entry, key);
        break;
    }
  }
  return config;
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

export interface LoadedConfig {
  /** Absolute path of the file. */
  file: string;
  config: ProjectConfig;
}

/** Resolve a validated path, refusing one that leaves `root` through a symlink. */
async function resolveInside(root: string, relative: string, key: string): Promise<string> {
  const absolute = path.resolve(root, relative);
  let probe = absolute;
  // `lstat`, so that a link that leads nowhere is found as well.
  while (!(await fs.lstat(probe).catch(() => undefined)) && path.dirname(probe) !== probe) probe = path.dirname(probe);
  const real = await fs.realpath(probe).catch(() => undefined);
  if (real === undefined || leavesDir(path.relative(await fs.realpath(root), real))) {
    fail(key, 'leaves the directory of the config file through a symlink');
  }
  return absolute;
}

/** Find the config file in `dir`. Parent directories are not searched. */
export async function findConfigFile(dir: string): Promise<string | undefined> {
  const found: string[] = [];
  for (const name of CONFIG_FILE_NAMES) {
    const file = path.resolve(dir, name);
    if (await pathExists(file)) found.push(file);
  }
  if (found.length > 1) {
    throw new ConfigError(`Both ${CONFIG_FILE_NAMES.join(' and ')} exist in ${path.resolve(dir)}; keep only one`);
  }
  return found[0];
}

/** Read and validate a config file. Every problem is a `ConfigError` that names the file. */
export async function loadConfig(file: string): Promise<LoadedConfig> {
  const absolute = path.resolve(file);
  const root = path.dirname(absolute);
  try {
    const source = await readTextIfExists(absolute);
    if (source === undefined) throw new ConfigError('file not found');
    const parsed = parseJsonc(source);
    if (parsed.errors.length > 0) throw new ConfigError(`not valid JSON: ${parsed.errors.join('; ')}`);
    const config = validateConfig(parsed.value);
    if (config.src !== undefined) config.src = await resolveInside(root, config.src, 'src');
    if (config.out !== undefined) config.out = await resolveInside(root, config.out, 'out');
    return { file: absolute, config };
  } catch (err) {
    throw new ConfigError(`Invalid config ${absolute}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ---------------------------------------------------------------------------
// Ignore and rename
// ---------------------------------------------------------------------------

/** `*` and `?` stay within a path segment, `**` crosses them; a directory covers its content. */
function globToRegExp(pattern: string): RegExp {
  const source = pattern
    .split(/(\*\*\/|\*\*|\*|\?)/)
    .map((part) => {
      if (part === '**/') return '(?:.*/)?';
      if (part === '**') return '.*';
      if (part === '*') return '[^/]*';
      if (part === '?') return '[^/]';
      return part.replace(/[.+^$()|\\[\]{}]/g, '\\$&');
    })
    .join('');
  return new RegExp(`^${source}(?:/.*)?$`, 's');
}

/** The path patterns among `patterns` that leave out `file`. */
export function ignorePatternsFor(patterns: string[], file: string): string[] {
  return patterns.filter((pattern) => !/^[a-z]+:/.test(pattern) && globToRegExp(pattern).test(file));
}

interface SourceItem {
  name: string;
  sourcePath?: string;
}

/** Drop ignored items from `bundle`; returns the patterns that matched something. */
function applyIgnore(bundle: Bundle, patterns: string[]): Set<string> {
  const used = new Set<string>();
  const rules = patterns.map((pattern) => {
    const [, kind, name] = /^([a-z]+):(.*)$/s.exec(pattern) ?? [];
    return { pattern, kind, matches: globToRegExp(name ?? pattern) };
  });
  const keep = <T>(kind: ArtifactKind, items: T[], describe: (item: T) => SourceItem): T[] =>
    items.filter((item) => {
      const { name, sourcePath } = describe(item);
      // Some adapters add the place inside the file: `opencode.json#agents`.
      const file = sourcePath?.replace(/#.*$/, '') ?? '';
      const hits = rules.filter((rule) => (rule.kind === undefined ? rule.matches.test(file) : rule.kind === kind && rule.matches.test(name)));
      if (hits.length === 0) return true;
      for (const hit of hits) used.add(hit.pattern);
      const message = `Left out by the ignore pattern '${hits[0]!.pattern}'${sourcePath ? ` (${sourcePath})` : ''}`;
      const diagnostic: Diagnostic = { level: 'info', code: 'dropped', kind, item: name, message };
      bundle.diagnostics.push(diagnostic);
      return false;
    });
  const itself = (item: Base): SourceItem => item;
  bundle.instructions = keep('instructions', bundle.instructions, itself);
  bundle.rules = keep('rules', bundle.rules, itself);
  bundle.skills = keep('skills', bundle.skills, itself);
  bundle.commands = keep('commands', bundle.commands, itself);
  bundle.agents = keep('agents', bundle.agents, itself);
  bundle.mcpServers = keep('mcp', bundle.mcpServers, itself);
  bundle.hooks = keep('hooks', bundle.hooks, (hook) => ({ name: hook.event, sourcePath: hook.sourcePath }));
  return used;
}

/** Where adapters remember the original name or location of an item to restore it. */
const LOCATION_HINTS = ['dirName', 'file', 'fileName', 'frontmatterName', 'name', 'originalName', 'profileId', 'slug'];

function withoutLocationHints(extra: Base['extra']): Base['extra'] {
  if (!extra) return undefined;
  return Object.fromEntries(
    Object.entries(extra).map(([id, fields]) => [
      id,
      Object.fromEntries(Object.entries(fields).filter(([key]) => !LOCATION_HINTS.includes(key))),
    ]),
  );
}

/** Rename items and return the new list; collects the old names that were found. */
function renameItems<T extends Base>(kind: RenamableKind, items: T[], names: Map<string, string>, found: Set<string>): T[] {
  const owners = new Map<string, string>();
  // A conversion in place leaves the old file; the next one finds both, and the new one is only its copy.
  const content = ({ name: _name, sourcePath: _sourcePath, extra: _extra, ...rest }: T): unknown => rest;
  const isCopy = (item: T): boolean =>
    !names.has(item.name) && items.some((other) => nameKey(names.get(other.name) ?? '') === nameKey(item.name) && isDeepStrictEqual(content(other), content(item)));
  items = items.filter((item) => !isCopy(item));
  const renamed = items.map((item): T => {
    const name = names.get(item.name);
    if (name === undefined) return item;
    found.add(`${kind}.${item.name}`);
    // An MCP server is an entry of a config file: its extra holds real settings, no location.
    return kind === 'mcp' ? { ...item, name } : { ...item, name, sourcePath: undefined, extra: withoutLocationHints(item.extra) };
  });
  renamed.forEach((item, i) => {
    const original = items[i]!.name;
    const owner = owners.get(nameKey(item.name));
    if (owner !== undefined && owner !== original && (names.has(owner) || names.has(original))) {
      const culprit = names.has(original) ? original : owner;
      throw new ConfigError(
        `'rename.${kind}.${culprit}' collides: '${owner}' and '${original}' would both be named '${item.name}'`,
      );
    }
    owners.set(nameKey(item.name), original);
  });
  return renamed;
}

/** Follow a renamed MCP server into `mcp:<server>:<tool>` references. */
function renameServerInRule(rule: string, servers: ReadonlyMap<string, string>): string {
  const { tool, specifier } = parseRuleString(rule);
  // Claude Code's rule for a whole server has no tool: `mcp__github`.
  const [, whole] = /^mcp__((?:(?!__)[^*])+)$/.exec(tool) ?? [];
  if (whole !== undefined) {
    const [, renamed] = [...servers].find(([name]) => normalizeMcpPart(name) === whole) ?? [];
    return renamed === undefined ? rule : formatRuleString(`mcp__${normalizeMcpPart(renamed)}`, specifier);
  }
  const reference = splitMcpCanonical(tool);
  // Without the server definitions a rule still has the spelling of its harness: `git_hub` for `git.hub`.
  const alike = [...servers].filter(([name]) => normalizeMcpPart(name) === reference?.server);
  const name = reference && (servers.get(reference.server) ?? (alike.length === 1 ? alike[0]![1] : undefined));
  return reference && name !== undefined ? formatRuleString(`mcp:${name}:${reference.tool}`, specifier) : rule;
}

/** Native fields that hold names of MCP servers. */
const SERVER_LISTS = new Set(['disabledMcpjsonServers', 'enabledMcpjsonServers', 'mcpServers', 'excluded', 'allowed']);
const KIRO_TOOL_FIELDS = new Set(['rawTools', 'rawExcludedTools', 'rawMatcher', 'allowedTools', 'toolsSettings']);

/** Follow a renamed MCP server into the fields that only the source harness knows and that are kept as they are. */
function renameNativeReferences(bundle: Bundle, servers: ReadonlyMap<string, string>): void {
  if (servers.size === 0) return;
  const { source } = bundle;
  const serverName = (name: string): string => servers.get(name) ?? name;
  const withKeys = (value: Record<string, unknown>, rename: (key: string) => string): Record<string, unknown> => Object.fromEntries(Object.entries(value).map(([key, child]) => [rename(key), child]));
  /** `github_search` in OpenCode: the longest name that fits is the server. */
  const openCodeTool = (tool: string): string => {
    const names = new Set([...servers.keys(), ...bundle.mcpServers.map((server) => server.name)]);
    const [name] = [...names].filter((option) => tool.startsWith(`${normalizeMcpPart(option)}_`)).sort((a, b) => b.length - a.length);
    return name === undefined || !servers.has(name) ? tool : normalizeMcpPart(serverName(name)) + tool.slice(name.length);
  };
  const kiroTools = (value: unknown): unknown => {
    if (typeof value === 'string') return value.replace(/@([^/|,\s]+)/g, (_, name: string) => `@${serverName(name)}`);
    if (Array.isArray(value)) return value.map(kiroTools);
    return isPlainObject(value) ? withKeys(value, (key) => String(kiroTools(key))) : value;
  };
  const visit = (value: unknown, key: string): unknown => {
    if (source === 'kiro' && KIRO_TOOL_FIELDS.has(key)) return kiroTools(value);
    if (Array.isArray(value)) {
      if (source === 'opencode' && key === 'permissions') return value.map((rule: unknown) => (isPlainObject(rule) && typeof rule.action === 'string' ? { ...rule, action: openCodeTool(rule.action) } : rule));
      return value.map((item: unknown) => (typeof item === 'string' && SERVER_LISTS.has(key) ? serverName(item) : visit(item, '')));
    }
    if (!isPlainObject(value)) return value;
    if (source === 'opencode' && (key === 'permission' || key === 'tools')) return withKeys(value, openCodeTool);
    if (source === 'zed' && key === 'context_servers') return withKeys(value, serverName);
    // `mcpServers` of an agent can also define servers of its own; those are no references.
    return key === 'mcpServers' ? value : Object.fromEntries(Object.entries(value).map(([name, child]) => [name, visit(child, name)]));
  };
  if (source === 'opencode' && bundle.permissions) {
    // Without the server definitions its tools are names like any other.
    const update = (rule: string): string => {
      const { tool, specifier } = parseRuleString(rule);
      return formatRuleString(openCodeTool(tool), specifier);
    };
    const { allow, ask, deny, ordered } = bundle.permissions;
    bundle.permissions = { ...bundle.permissions, allow: allow.map(update), ask: ask.map(update), deny: deny.map(update), ...(ordered && { ordered: ordered.map((entry) => ({ ...entry, rule: update(entry.rule) })) }) };
  }
  for (const item of [bundle, ...bundle.agents, ...bundle.skills, ...bundle.commands, ...bundle.hooks]) {
    const own = item.extra?.[source];
    if (own) item.extra = { ...item.extra, [source]: visit(own, '') as Record<string, unknown> };
  }
}

/** Rename items in `bundle` and the references to them; returns the `<kind>.<old name>` that were found. */
function applyRename(bundle: Bundle, rename: RenameMap): Set<string> {
  const found = new Set<string>();
  const names = (kind: RenamableKind): Map<string, string> => new Map(Object.entries(rename[kind] ?? {}));
  bundle.rules = renameItems('rules', bundle.rules, names('rules'), found);
  bundle.skills = renameItems('skills', bundle.skills, names('skills'), found);
  bundle.commands = renameItems('commands', bundle.commands, names('commands'), found);
  bundle.agents = renameItems('agents', bundle.agents, names('agents'), found);
  bundle.mcpServers = renameItems('mcp', bundle.mcpServers, names('mcp'), found);

  const agents = names('agents');
  for (const command of bundle.commands) {
    if (command.agent !== undefined) command.agent = agents.get(command.agent) ?? command.agent;
  }

  // Permission rules and tool lists name MCP servers: a deny rule that still
  // used the old name would silently stop working.
  renameServerReferences(bundle, names('mcp'));
  renameNativeReferences(bundle, names('mcp'));
  return found;
}

/** Replace names of MCP servers in permission rules, tool lists and hooks. */
export function renameServerReferences(bundle: Bundle, servers: ReadonlyMap<string, string>): void {
  if (servers.size === 0) return;
  const update = (rules: string[]): string[] => rules.map((rule) => renameServerInRule(rule, servers));
  for (const item of [...bundle.skills, ...bundle.commands]) {
    if (item.allowedTools) item.allowedTools = update(item.allowedTools);
  }
  for (const agent of bundle.agents) {
    if (agent.tools) agent.tools = update(agent.tools);
    if (agent.disallowedTools) agent.disallowedTools = update(agent.disallowedTools);
  }
  for (const hook of bundle.hooks) {
    if (hook.matcher !== undefined) hook.matcher = update(hook.matcher.split('|')).join('|');
    if (hook.server !== undefined) hook.server = servers.get(hook.server) ?? hook.server;
  }
  if (bundle.permissions) {
    const { allow, ask, deny, unread, ordered } = bundle.permissions;
    bundle.permissions = {
      allow: update(allow),
      ask: update(ask),
      deny: update(deny),
      ...(unread && { unread: update(unread) }),
      ...(ordered && { ordered: ordered.map((entry) => ({ ...entry, rule: renameServerInRule(entry.rule, servers) })) }),
    };
  }
}

/**
 * Apply ignore patterns and then renames to `bundle` (in place).  Returns
 * warnings for entries that matched nothing, which are usually typos.
 */
export function applySourceOverrides(bundle: Bundle, overrides: SourceOverrides, kinds: ArtifactKind[]): string[] {
  const warnings: string[] = [];
  const ignore = overrides.ignore ?? [];
  const used = applyIgnore(bundle, ignore);
  for (const pattern of ignore) {
    const kind = /^([a-z]+):/.exec(pattern)?.[1];
    // A path may well belong to a kind that was not read.
    const wasRead = kind === undefined ? kinds.length === ARTIFACT_KINDS.length : (kinds as string[]).includes(kind);
    if (wasRead && !used.has(pattern)) warnings.push(`ignore pattern '${pattern}' matched nothing`);
  }
  const found = applyRename(bundle, overrides.rename ?? {});
  for (const [kind, names] of Object.entries(overrides.rename ?? {})) {
    if (!(kinds as string[]).includes(kind)) continue;
    for (const name of Object.keys(names)) {
      if (!found.has(`${kind}.${name}`)) warnings.push(`rename.${kind}: there is no '${name}' to rename`);
    }
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// Starter config
// ---------------------------------------------------------------------------

export interface StarterChoice {
  from: HarnessId | 'auto';
  /** Empty when no target could be guessed; the file then holds a commented example. */
  to: HarnessId[];
}

/** Guess a direction from the detected harnesses. AGENTS.md is shared by many tools, so it only counts alone. */
export function chooseStarter(detected: HarnessId[]): StarterChoice {
  const specific = detected.filter((id) => id !== 'agents-md');
  const [from, ...to] = specific.length > 0 ? specific : detected;
  return { from: from ?? 'auto', to };
}

export function starterConfig({ from, to }: StarterChoice): string {
  const example = from === 'opencode' ? 'claude-code' : 'opencode';
  const target = to.length > 0 ? `"to": ${JSON.stringify(to).replaceAll(',', ', ')},` : `// "to": ["${example}"],`;
  return `// Defaults for \`harness-bridge convert\` and \`harness-bridge check\`.
// Command line flags override this file. Paths are relative to it.
{
  // Harness to read, or "auto" to detect it.
  "from": "${from}",
  // Harnesses to write: ${HARNESS_IDS.join(', ')}.
  ${target}

  // More settings, with example values.
  // "scope": "project",
  // "src": ".",
  // "out": "converted",
  // "kinds": ["instructions", "rules", "skills", "commands", "agents", "mcp", "hooks", "permissions"],
  // "options": { "copilot": { "legacyPrompts": false }, "opencode": { "configVersion": 1 } },
  // "modelMap": { "sonnet": "claude-sonnet-5-5" },
  // "expandImports": false,
  // "secrets": "copy", // or "env", "strip"
  // "copyHookScripts": false,
  // "ignore": [".claude/rules/private/**", "mcp:internal-*"],
  // "rename": { "skills": { "old-name": "new-name" } },
}
`;
}
