/**
 * `--secrets copy|env|strip` (roadmap S-3).
 *
 * `copy` leaves everything as it is.  `env` turns literal secrets into the
 * variable reference the target documents for that very field; `strip` leaves
 * them out.  Where a target documents no expansion, `env` leaves the value out
 * too: a reference that is never expanded would be sent as the credential.
 *
 * The rewrite works on the bundle, right before the target's `plan`, so
 * adapters need no knowledge of it.  Values never reach a message.
 */

import { createHash } from 'node:crypto';
import { ALL_KINDS, hookItemName, isPlainObject, wantKind } from './adapters/common.js';
import type { ArtifactKind, Base, Bundle, Diagnostic, HarnessId, McpServer, PlannedFile } from './ir/types.js';
import { makeDiagnostic } from './util/diagnostics.js';
import { findSecrets, secretArgument, secretsInUrl, SECRET_OBJECT_KEYS, SECRET_VALUE_KEYS } from './util/mask.js';
import { BARE_DOLLAR, GEMINI_REFERENCE, classifyValue, isSecretField } from './util/secret-values.js';

export const SECRET_MODES = ['copy', 'env', 'strip'] as const;
export type SecretMode = (typeof SECRET_MODES)[number];

/** An environment variable the converted config expects.  Never holds the value. */
export interface SecretVariable {
  name: string;
  /** Where it is used, e.g. `MCP server 'github' headers.Authorization`. */
  usedBy: string[];
  /** What exactly to put in it, when that is not the plain value. */
  note?: string;
}

export interface SecretRewrite {
  bundle: Bundle;
  diagnostics: Diagnostic[];
  variables: SecretVariable[];
}

// ---------------------------------------------------------------------------
// Where a value can live and how each target spells a reference there
// ---------------------------------------------------------------------------

/**
 * `env`, `header`, `oauth`: MCP server fields.  `serverField`: any other field
 * of the server entry.  `agentEnv`, `agentHeader`: MCP servers inside an agent.
 * `config`: a field of the main config file.  `other`: everything else.
 */
type Place = 'env' | 'header' | 'oauth' | 'serverField' | 'agentEnv' | 'agentHeader' | 'hookHeader' | 'config' | 'other';
type Reference = (name: string) => string;

const braces: Reference = (name) => `\${${name}}`;
const envBraces: Reference = (name) => `\${env:${name}}`;
const opencodeBraces: Reference = (name) => `{env:${name}}`;

/** Only what docs/research-final/ documents.  Codex has fields that name a variable instead, see `codexServer`. */
const REFERENCES: Partial<Record<HarnessId, Partial<Record<Place, Reference>>>> = {
  'claude-code': { env: braces, header: braces, hookHeader: braces },
  opencode: { env: opencodeBraces, header: opencodeBraces, oauth: opencodeBraces, serverField: opencodeBraces, config: opencodeBraces },
  'gemini-cli': { env: braces, header: braces, oauth: braces, serverField: braces, config: braces },
  copilot: { env: braces, header: braces, agentEnv: braces, agentHeader: braces },
  cursor: { env: envBraces, header: envBraces, oauth: envBraces },
  grok: { env: braces },
  windsurf: { env: envBraces, header: envBraces, oauth: envBraces, serverField: envBraces },
  kiro: { env: braces, header: braces, agentEnv: braces },
};

/** One value that may be a secret. */
interface Site {
  kind: ArtifactKind;
  item: string;
  /** Tells items with the same name apart. */
  origin?: string;
  /** The object it belongs to, for messages: `MCP server 'github'`. */
  owner: string;
  /** Path of the field, e.g. `['headers', 'Authorization']`. */
  path: string[];
  value: string;
  place: Place;
  /** Parts of a generated variable name. */
  nameParts: string[];
}

/** Returns the value to write, or undefined to leave the field out. */
type Visitor = (site: Site) => string | undefined;

// ---------------------------------------------------------------------------
// Walking a bundle
// ---------------------------------------------------------------------------

function mapRecord(record: Record<string, string> | undefined, map: (key: string, value: string) => string | undefined): Record<string, string> | undefined {
  if (!record) return undefined;
  const entries = Object.entries(record).flatMap(([key, value]): [string, string][] => {
    const next = map(key, value);
    return next === undefined ? [] : [[key, next]];
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

type FieldSite = (path: string[], value: string) => Site;

/** Visit the secrets in unmapped native fields; undefined when nothing is left of `value`. */
function mapFields(value: unknown, path: string[], siteOf: FieldSite, visit: Visitor, secret = false): unknown {
  const key = path.at(-1) ?? '';
  if (key === 'env_http_headers') return value; // names of variables (codex.md)
  if (Array.isArray(value)) {
    const items = value.map((item) => mapFields(item, path, siteOf, visit, secret)).filter((item) => item !== undefined);
    return items.length === 0 && value.length > 0 ? undefined : items;
  }
  if (isPlainObject(value)) {
    const inside = secret || SECRET_OBJECT_KEYS.has(key);
    const entries = Object.entries(value).flatMap(([name, child]): [string, unknown][] => {
      const next = mapFields(child, [...path, name], siteOf, visit, inside || (!isScalar(child) && SECRET_VALUE_KEYS.test(name)));
      return next === undefined ? [] : [[name, next]];
    });
    return entries.length === 0 && Object.keys(value).length > 0 ? undefined : Object.fromEntries(entries);
  }
  const isSecret = secret ? (typeof value === 'string' || typeof value === 'number') && !isPermission(value) : isSecretField(key, value);
  if (!isSecret) return value;
  const next = visit(siteOf(path, String(value)));
  return next === String(value) ? value : next;
}

const isScalar = (value: unknown): boolean => value === null || typeof value !== 'object';
const isPermission = (value: unknown): boolean => value === 'allow' || value === 'ask' || value === 'deny';

/**
 * Copy `bundle` with every possible secret passed through `visit`.  `scope`:
 * the fields written to another harness, those written to the same one (which
 * include native `extra` fields), or both.
 */
function mapBundle(bundle: Bundle, kinds: ArtifactKind[], scope: 'foreign' | 'own' | 'all', visit: Visitor): Bundle {
  const id = bundle.source;
  const ownFields = scope !== 'foreign';
  const fields = <T extends { extra?: Base['extra'] }>(item: T, siteOf: FieldSite): T => {
    const own = ownFields ? item.extra?.[id] : undefined;
    if (own === undefined) return item;
    return { ...item, extra: { ...item.extra, [id]: (mapFields(own, [], siteOf, visit) ?? {}) as Record<string, unknown> } };
  };
  const plain =
    (kind: ArtifactKind, item: string, owner: string, place: (path: string[]) => Place = () => 'other', origin?: string): FieldSite =>
    (path, value) => ({ kind, item, origin, owner, path, value, place: place(path), nameParts: [item, ...path] });
  const items = <T extends Base>(kind: ArtifactKind, list: T[], place?: (path: string[]) => Place): T[] =>
    list.map((item) => fields(item, plain(kind, item.name, `${kind} '${item.name}'`, place, item.sourcePath)));

  const server = (source: McpServer): McpServer => {
    if (!wantKind(kinds, 'mcp')) return source;
    const owner = `MCP server '${source.name}'`;
    const site = (place: Place, path: string[], value: string): Site => ({ kind: 'mcp', item: source.name, owner, path, value, place, nameParts: [source.name, path.at(-1)!] });
    const mapped = { ...source };
    // Adapters write `env` for stdio servers and `headers` for remote ones only.
    if (source.transport === 'stdio') mapped.env = mapRecord(source.env, (key, value) => visit(site('env', ['env', key], value)));
    else mapped.headers = mapRecord(source.headers, (key, value) => visit(site('header', ['headers', key], value)));
    const clientSecret = source.oauth?.clientSecret;
    if (clientSecret !== undefined) {
      const secret = { ...site('oauth', ['oauth', 'clientSecret'], clientSecret), nameParts: [source.name, 'OAUTH_CLIENT_SECRET'] };
      // In a same-harness conversion the native field below is the one written.
      mapped.oauth = { ...source.oauth, clientSecret: scope === 'own' ? undefined : visit(secret) };
    }
    return fields(mapped, (path, value) => ({
      ...site(/^o?auth/i.test(path[0] ?? '') ? 'oauth' : 'serverField', path, value),
      nameParts: value === clientSecret ? [source.name, 'OAUTH_CLIENT_SECRET'] : [source.name, ...path],
    }));
  };

  const agentPlace = (path: string[]): Place => {
    if (!path.some((key) => /^mcp-?servers$/i.test(key))) return 'other';
    return path.at(-2) === 'env' ? 'agentEnv' : path.at(-2) === 'headers' ? 'agentHeader' : 'other';
  };
  const bundleSite = plain('permissions', 'config', `${id} config`, (path) => (path[0] === 'config' || path[0] === 'settings' ? 'config' : 'other'));
  return {
    ...fields(bundle, (path, value) => ({ ...bundleSite(path, value), item: path.slice(0, 2).join('.'), nameParts: [id, ...path.slice(1)] })),
    instructions: items('instructions', bundle.instructions),
    rules: items('rules', bundle.rules),
    skills: items('skills', bundle.skills).map((skill) => {
      const metadata = mapFields(skill.metadata, ['metadata'], plain('skills', skill.name, `skills '${skill.name}'`), visit);
      return { ...skill, metadata: metadata as Record<string, string> | undefined };
    }),
    commands: items('commands', bundle.commands),
    agents: items('agents', bundle.agents, agentPlace),
    mcpServers: bundle.mcpServers.map(server),
    hooks: bundle.hooks.map((hook, index) => {
      const name = hookItemName(hook);
      const place = (path: string[]): Place => (hook.type === 'http' && path[0] === 'headers' ? 'hookHeader' : 'other');
      return fields(hook, plain('hooks', name, `hook '${name}'`, place, String(index)));
    }),
  };
}

/** References without braces, in the places that have them. */
const bareReference = (source: HarnessId, place: Place): RegExp | undefined => (source === 'gemini-cli' ? GEMINI_REFERENCE : place === 'hookHeader' ? BARE_DOLLAR : undefined);

const classify = (source: HarnessId, site: Site): ReturnType<typeof classifyValue> =>
  classifyValue(site.path.at(-1)!, site.value, bareReference(source, site.place));

// ---------------------------------------------------------------------------
// Variable names
// ---------------------------------------------------------------------------

const siteKey = (site: Site): string => JSON.stringify([site.kind, site.item, site.origin ?? '', site.path]);

function slug(text: string): string {
  return text.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'X';
}

interface VariableNames {
  /** Holds the secret without its scheme prefix. */
  secret: string;
  /** Holds the complete value. */
  whole: string;
}

/**
 * Choose a variable for every literal secret.  An `env` value keeps its own
 * key as the name (what the server reads, and what users already export);
 * others get `MCP_<SERVER>_<FIELD>`.  When two different values would share a
 * name, or the name is already referenced for something else, all of them move
 * to a more specific one, so the result does not depend on their order.
 */
function assignNames(bundle: Bundle, kinds: ArtifactKind[]): Map<string, VariableNames> {
  const taken = new Set<string>();
  const claims: { key: string; use: keyof VariableNames; value: string; choices: string[] }[] = [];
  mapBundle(bundle, kinds, 'all', (site) => {
    const found = classify(bundle.source, site);
    if (found.kind !== 'literal') {
      for (const [, name] of site.value.matchAll(/\$?\{(?:env:)?([A-Za-z_]\w*)|\$([A-Za-z_]\w*)/g)) if (name) taken.add(name.toUpperCase());
      return site.value;
    }
    const field = site.path.at(-1)!;
    const isAgent = site.place === 'agentEnv' || site.place === 'agentHeader';
    // GitHub only passes variables with this prefix to agent-scoped servers.
    const prefix = bundle.source === 'copilot' && isAgent ? 'COPILOT_MCP' : 'MCP';
    const generated = [prefix, ...site.nameParts.map(slug)].join('_');
    const unique = `${generated}_${createHash('sha1').update(siteKey(site)).digest('hex').slice(0, 6).toUpperCase()}`;
    const own = site.place === 'env' && /^[A-Za-z_]\w*$/.test(field) ? [field] : [];
    const key = siteKey(site);
    if (found.scheme === '') {
      claims.push({ key, use: 'secret', value: found.secret, choices: [...own, generated, unique] });
    } else {
      claims.push({ key, use: 'secret', value: found.secret, choices: [generated, unique] });
      claims.push({ key, use: 'whole', value: site.value, choices: [...own, `${generated}_FULL`, `${unique}_FULL`] });
    }
    return site.value;
  });
  // References anywhere else, such as in arguments, addresses and commands.
  const everything = JSON.stringify([bundle.mcpServers, bundle.hooks, bundle.agents.map((agent) => agent.extra), bundle.extra]);
  for (const [, ...names] of everything.matchAll(/\$?\{(?:env:)?([A-Za-z_]\w*)|\$([A-Za-z_]\w*)|%([A-Za-z_]\w*)%/g)) for (const name of names) if (name) taken.add(name.toUpperCase());
  // Codex fields that name a variable.
  for (const { extra } of bundle.mcpServers) {
    const codex = extra?.codex ?? {};
    const headerNames = isPlainObject(codex.env_http_headers) ? Object.values(codex.env_http_headers) : [];
    const forwarded = Array.isArray(codex.env_vars) ? codex.env_vars.map((entry: unknown) => (isPlainObject(entry) ? entry.name : entry)) : [];
    for (const name of [codex.bearer_token_env_var, ...headerNames, ...forwarded]) if (typeof name === 'string') taken.add(name.toUpperCase());
  }

  for (let changed = true; changed; ) {
    changed = false;
    // Windows treats variable names that differ only in case as the same.
    const byName = new Map<string, typeof claims>();
    for (const claim of claims) {
      const name = claim.choices[0]!.toUpperCase();
      byName.set(name, [...(byName.get(name) ?? []), claim]);
    }
    for (const [name, group] of byName) {
      if (!taken.has(name) && new Set(group.map((claim) => claim.value)).size === 1) continue;
      for (const claim of group) {
        if (claim.choices.length === 1) continue;
        claim.choices.shift();
        changed = true;
      }
    }
  }
  const names = new Map<string, VariableNames>();
  for (const { key, use, choices } of claims) {
    const entry = names.get(key) ?? { secret: choices[0]!, whole: choices[0]! };
    names.set(key, { ...entry, [use]: choices[0]! });
  }
  return names;
}

// ---------------------------------------------------------------------------
// Rewriting
// ---------------------------------------------------------------------------

/** What happened to the values of one field (`env`, `headers`, ...) of one item. */
interface FieldOutcome {
  site: Site;
  replaced: string[];
  omitted: Map<string, string[]>;
}

const isLiteralSecret = (value: string): boolean => value !== '' && classifyValue('secret', value).kind !== 'safe';
const argumentSecrets = ({ command = '', args = [] }: McpServer): string[] => [...args.map((_, i) => secretArgument(args, i) ?? '').filter(isLiteralSecret), ...findSecrets([command, ...args].join('\n'))];
const addressSecrets = ({ url = '' }: McpServer): string[] => [...secretsInUrl(url).filter(isLiteralSecret), ...findSecrets(url)];

/** Bytes that are text, for looking into the scripts of a skill. */
function asText(content: string | Uint8Array): string {
  if (typeof content === 'string') return content;
  return content.includes(0) ? '' : Buffer.from(content).toString('utf8');
}

/** Say which secrets the plan still writes: those in commands, rules and text, which `env` and `strip` cannot rewrite. */
export function unwrittenSecrets(bundle: Bundle, mode: SecretMode, files: PlannedFile[]): Diagnostic[] {
  const texts = files.map(({ content }) => asText(content));
  const isWritten = (secret: string): boolean => texts.some((text) => text.includes(secret) || text.includes(JSON.stringify(secret).slice(1, -1)));
  const reported = new Set(bundle.mcpServers.flatMap((server) => [...argumentSecrets(server), ...addressSecrets(server)]));
  const diagnostics: Diagnostic[] = [];
  const look = (kind: ArtifactKind, item: string, label: string, text: string): void => {
    const found = findSecrets(text).filter(isWritten);
    if (found.length === 0) return;
    for (const secret of found) reported.add(secret);
    diagnostics.push(makeDiagnostic('warn', 'unverified', kind, `${label} may hold a secret; --secrets ${mode} does not rewrite commands and text, so it was copied as it is`, item));
  };
  for (const kind of ['instructions', 'rules', 'skills', 'commands', 'agents'] as const) {
    for (const item of bundle[kind]) {
      const supporting = kind === 'skills' ? (item as Bundle['skills'][number]).files.map((file) => asText(file.content)) : [];
      look(kind, item.name, `The text of ${kind} '${item.name}'`, ['description' in item ? (item.description ?? '') : '', item.body, ...supporting].join('\n'));
    }
  }
  for (const hook of bundle.hooks) look('hooks', hookItemName(hook), `Hook '${hookItemName(hook)}'`, [hook.command, hook.url, hook.prompt, JSON.stringify(hook.extra ?? {})].join('\n'));
  for (const effect of ['allow', 'ask', 'deny'] as const) {
    for (const rule of bundle.permissions?.[effect] ?? []) look('permissions', rule, `A permission rule (${effect})`, rule);
  }
  // Whatever is left, such as a command in the settings, or a known secret that is repeated elsewhere.
  const known: string[] = [];
  mapBundle(bundle, ALL_KINDS, 'all', (site) => {
    const found = classify(bundle.source, site);
    if (found.kind === 'literal' && found.secret.length >= 8) known.push(found.secret);
    return site.value;
  });
  files.forEach(({ path: file }, i) => {
    const text = texts[i]!;
    if (![...findSecrets(text), ...known.filter((secret) => text.includes(secret))].some((secret) => !reported.has(secret))) return;
    diagnostics.push(makeDiagnostic('warn', 'unverified', 'permissions', `${file} may hold a secret; --secrets ${mode} does not rewrite commands and text, so it was copied as it is`, file));
  });
  return diagnostics;
}

/** Say where an MCP command line or URL may hold a secret, which no mode rewrites. */
function commandLineWarnings(bundle: Bundle, mode: SecretMode): Diagnostic[] {
  return bundle.mcpServers.flatMap((server) => {
    const inArgs = argumentSecrets(server).length > 0;
    const inUrl = addressSecrets(server).length > 0;
    const places = [inArgs ? 'args' : '', inUrl ? 'url' : ''].filter((place) => place !== '');
    if (places.length === 0) return [];
    const message = `MCP server '${server.name}' may hold a secret in its ${places.join(' and ')}; --secrets ${mode} only covers env and headers, so it was copied as it is`;
    return [makeDiagnostic('warn', 'unverified', 'mcp', message, server.name)];
  });
}

/**
 * Codex documents no `${VAR}` expansion but has fields that name a variable:
 * `env_vars` (forwards a variable under its own name), `bearer_token_env_var`
 * and `env_http_headers` (the variable holds the complete header value).
 */
function codexField(server: Record<string, unknown>, site: Site, found: { scheme: string }, names: VariableNames): { name: string; whole: boolean } | undefined {
  const field = site.path.at(-1)!;
  if (site.place === 'env') {
    if (names.whole !== field) return undefined;
    const forwarded = Array.isArray(server.env_vars) ? (server.env_vars as unknown[]) : [];
    if (!forwarded.includes(field)) server.env_vars = [...forwarded, field];
    return { name: field, whole: true };
  }
  if (site.place !== 'header') return undefined;
  if (/^authorization$/i.test(field) && /^bearer\s/i.test(found.scheme) && server.bearer_token_env_var === undefined) {
    server.bearer_token_env_var = names.secret;
    return { name: names.secret, whole: false };
  }
  server.env_http_headers = { ...(isPlainObject(server.env_http_headers) ? server.env_http_headers : {}), [field]: names.whole };
  return { name: names.whole, whole: true };
}

/** Apply `mode` to a copy of `source` for one target. */
export function rewriteSecrets(source: Bundle, target: HarnessId, mode: SecretMode, kinds: ArtifactKind[]): SecretRewrite {
  if (mode === 'copy') return { bundle: source, diagnostics: [], variables: [] };
  const names = mode === 'env' ? assignNames(source, kinds) : new Map<string, VariableNames>();
  const variables = new Map<string, SecretVariable>();
  const outcomes = new Map<string, FieldOutcome>();
  const codexFields = new Map<string, Record<string, unknown>>();
  const hookVariables = new Map<string, string[]>();

  const visit = (site: Site): string | undefined => {
    const found = classify(source.source, site);
    if (found.kind === 'safe' && found.value === site.value) return site.value;
    const field = site.path.at(-1)!;
    const group = site.path.length > 1 ? site.path.slice(0, -1).join('.') : field;
    const outcomeKey = JSON.stringify([site.kind, site.item, group]);
    const outcome = outcomes.get(outcomeKey) ?? { site, replaced: [], omitted: new Map<string, string[]>() };
    outcomes.set(outcomeKey, outcome);
    const omit = (reason: string): undefined => {
      outcome.omitted.set(reason, [...(outcome.omitted.get(reason) ?? []), field]);
      return undefined;
    };
    if (found.kind === 'safe') {
      omit('they are the literal default of a reference; the reference itself is kept');
      return found.value;
    }
    if (mode === 'strip') return omit('--secrets strip');
    if (found.kind === 'mixed') return omit('they mix literal text with a variable reference; put the complete value in one variable');

    const own = names.get(siteKey(site))!;
    const use = (name: string, whole: boolean): void => {
      outcome.replaced.push(name === field ? name : `${field} (${name})`);
      const variable = variables.get(name) ?? { name, usedBy: [] };
      variable.usedBy.push(`${site.owner} ${site.path.join('.')}`);
      if (found.scheme !== '') variable.note = whole ? `the complete value, including '${found.scheme.trim()} '` : `only the part after '${found.scheme.trim()} '`;
      variables.set(name, variable);
    };
    if (target === 'codex' && (site.place === 'env' || site.place === 'header')) {
      const { env_vars, bearer_token_env_var, env_http_headers } = source.mcpServers.find((s) => s.name === site.item)?.extra?.codex ?? {};
      const native = codexFields.get(site.item) ?? { env_vars, bearer_token_env_var, env_http_headers };
      const written = codexField(native, site, found, own);
      if (!written) return omit('Codex can only forward a variable under its own name, and that name is needed for another value');
      codexFields.set(site.item, native);
      use(written.name, written.whole);
      return undefined;
    }
    const reference = REFERENCES[target]?.[site.place];
    if (!reference) return omit(`${target} documents no variable syntax for this field; set them by hand`);
    if (site.place === 'hookHeader') hookVariables.set(site.origin!, [...(hookVariables.get(site.origin!) ?? []), own.secret]);
    use(own.secret, false);
    return found.scheme + reference(own.secret);
  };

  const bundle = mapBundle(source, kinds, source.source === target ? 'own' : 'foreign', visit);
  bundle.mcpServers = bundle.mcpServers.map((server) => {
    const native = codexFields.get(server.name);
    return native ? { ...server, extra: { ...server.extra, codex: { ...server.extra?.codex, ...native } } } : server;
  });
  // Claude Code only expands header variables that the hook lists.
  bundle.hooks = bundle.hooks.map((hook, index) => {
    const used = hookVariables.get(String(index));
    const native = hook.extra?.[target];
    if (!used || !native) return hook;
    const allowed = Array.isArray(native.allowedEnvVars) ? (native.allowedEnvVars as unknown[]) : [];
    return { ...hook, extra: { ...hook.extra, [target]: { ...native, allowedEnvVars: [...new Set([...allowed, ...used])] } } };
  });

  const diagnostics = wantKind(kinds, 'mcp') ? commandLineWarnings(source, mode) : [];
  for (const { site, replaced, omitted } of outcomes.values()) {
    const field = site.kind === 'mcp' || site.path.length === 1 ? site.path[0]! : site.path.slice(0, -1).join('.');
    const add = (level: 'info' | 'warn', code: 'approximated' | 'lossy', text: string): void => {
      diagnostics.push(makeDiagnostic(level, code, site.kind, `${site.owner}: ${text}`, site.item, field));
    };
    if (replaced.length > 0) add('info', 'approximated', `literal ${field} values replaced by environment variables: ${replaced.join(', ')}`);
    for (const [reason, keys] of omitted) add('warn', 'lossy', `literal ${field} values left out (${reason}): ${keys.join(', ')}; not carried over`);
  }
  return { bundle, diagnostics, variables: [...variables.values()].sort((a, b) => (a.name < b.name ? -1 : 1)) };
}

/**
 * The messages and variables that apply to what the target really wrote: it
 * may drop a server as a whole, or a field it does not know.
 */
export function writtenRewrite(
  rewrite: SecretRewrite,
  plan: { files: PlannedFile[]; diagnostics: Diagnostic[] },
): Pick<SecretRewrite, 'diagnostics' | 'variables'> {
  const dropped = plan.diagnostics.filter((d) => d.code === 'dropped');
  const isDropped = (d: Diagnostic): boolean => dropped.some((other) => other.kind === d.kind && other.item === d.item);
  const droppedServers = dropped.filter((d) => d.kind === 'mcp').map((d) => `MCP server '${d.item}' `);
  const texts = plan.files.map((file) => (typeof file.content === 'string' ? file.content : ''));
  return {
    diagnostics: rewrite.diagnostics.filter((d) => !isDropped(d)),
    variables: rewrite.variables.flatMap((variable) => {
      const usedBy = variable.usedBy.filter((use) => !droppedServers.some((server) => use.startsWith(server)));
      return usedBy.length > 0 && texts.some((text) => text.includes(variable.name)) ? [{ ...variable, usedBy }] : [];
    }),
  };
}
