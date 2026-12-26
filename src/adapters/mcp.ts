/**
 * MCP server fields that several harnesses document with the same meaning
 * (roadmap C-5): OAuth client settings, startup timeout, auto-approved tools
 * and the header helper command.  Sources: docs/research-final/<harness>.md.
 *
 * Reading: `promoteMcpFields` copies them into the IR.  The harness's own
 * `extra` keeps the native spelling, so same-harness conversions stay exact.
 * Planning: adapters loop over `portableMcpServers` and start each entry from
 * `nativeMcpFields`; whatever the target cannot hold is diagnosed there.
 */

import { cursorEnvSyntax } from './cursor-shared.js';
import type { Bundle, Diagnostic, HarnessId, McpOAuth, McpServer } from '../ir/types.js';
import { copyPlainObject, diag, isPlainObject } from './common.js';
import { isHarnessVariable } from './harness-variables.js';

/** How a harness spells an OAuth scope list: one space-separated string or an array. */
type ScopeStyle = 'string' | 'list';

interface McpFieldNames {
  /** Paths below the server entry; `oauth.clientId` is a nested key. */
  oauth?: Partial<Record<Exclude<keyof McpOAuth, 'scopes'>, string>>;
  scopes?: [path: string, style: ScopeStyle];
  startupTimeout?: [key: string, unit: 'ms' | 's'];
  autoApproveTools?: string;
  headersHelper?: string;
}

const FIELD_NAMES: Partial<Record<HarnessId, McpFieldNames>> = {
  'claude-code': {
    oauth: {
      clientId: 'oauth.clientId',
      callbackPort: 'oauth.callbackPort',
      authServerMetadataUrl: 'oauth.authServerMetadataUrl',
    },
    scopes: ['oauth.scopes', 'string'],
    headersHelper: 'headersHelper',
  },
  // V2 names; `convertOAuthForV1` turns them into the V1 spelling.
  opencode: {
    oauth: {
      clientId: 'oauth.client_id',
      clientSecret: 'oauth.client_secret',
      callbackPort: 'oauth.callback_port',
      redirectUri: 'oauth.redirect_uri',
      authServerMetadataUrl: 'oauth.auth_server_metadata_url',
    },
    scopes: ['oauth.scope', 'string'],
  },
  codex: {
    oauth: {
      clientId: 'oauth.client_id',
      clientSecret: 'oauth.client_secret',
      callbackPort: 'oauth.callback_port',
      redirectUri: 'oauth.callback_url',
      resource: 'oauth_resource',
    },
    scopes: ['scopes', 'list'],
    startupTimeout: ['startup_timeout_sec', 's'],
    headersHelper: 'http_headers_helper',
  },
  'gemini-cli': {
    oauth: { clientId: 'oauth.clientId', clientSecret: 'oauth.clientSecret', redirectUri: 'oauth.redirectUri' },
    scopes: ['oauth.scopes', 'list'],
  },
  copilot: { oauth: { clientId: 'oauthClientId' } },
  cursor: {
    oauth: { clientId: 'auth.CLIENT_ID', clientSecret: 'auth.CLIENT_SECRET' },
    scopes: ['auth.scopes', 'list'],
  },
  grok: { startupTimeout: ['startup_timeout_sec', 's'] },
  windsurf: {
    oauth: { clientId: 'oauthClientId', clientSecret: 'oauthClientSecret', resource: 'oauthResource' },
    scopes: ['oauthScopes', 'list'],
  },
  cline: { autoApproveTools: 'autoApprove' },
  kiro: {
    oauth: { clientId: 'oauth.clientId', clientSecret: 'oauth.clientSecret', redirectUri: 'oauth.redirectUri' },
    scopes: ['oauthScopes', 'list'],
    startupTimeout: ['timeout', 'ms'],
    autoApproveTools: 'autoApprove',
  },
  'roo-code': { autoApproveTools: 'alwaysAllow' },
};

/** Other spellings a harness accepts when reading. */
const READ_ALIASES: Partial<Record<HarnessId, Record<string, string>>> = {
  opencode: {
    'oauth.clientId': 'oauth.client_id',
    'oauth.clientSecret': 'oauth.client_secret',
    'oauth.callbackPort': 'oauth.callback_port',
    'oauth.redirectUri': 'oauth.redirect_uri',
  },
  // kiro.md:365-366
  kiro: { 'oauth.oauthScopes': 'oauthScopes' },
};

/** Targets whose documentation has no way to switch off a server in the file we write. */
const NO_DISABLED_SWITCH: Partial<Record<HarnessId, string>> = {
  'claude-code': 'add it by hand together with an entry in `disabledMcpjsonServers` (.claude/settings.json) to keep it disabled',
  'gemini-cli': 'add it by hand together with an entry in `mcp.excluded` (.gemini/settings.json) to keep it disabled',
  copilot: 'add it when you want to use it',
  cursor: 'add it when you want to use it',
  grok: 'add it when you want to use it',
};

const BRACES = /\$\{[A-Za-z_]\w*\}/g;
/** Documented by Claude Code, Gemini CLI and Copilot only; OpenCode has its own message. */
const DEFAULTED_BRACES = /\$\{[A-Za-z_]\w*:-[^}]*\}/g;
const ENV_BRACES = /\$\{env:[^}]+\}/g;
const FILE_BRACES = /\$\{file:[^}]+\}/g;
const OPENCODE_BRACES = /(?<!\$)\{(?:env|file):[^}]+\}/g;

/**
 * Variable syntaxes each target expands in MCP env/header values, or whose
 * foreign form its adapter already converts or reports.  Targets that are not
 * listed document no expansion.
 */
const HANDLED_REFERENCES: Partial<Record<HarnessId, readonly RegExp[]>> = {
  'claude-code': [BRACES, DEFAULTED_BRACES],
  'gemini-cli': [BRACES, DEFAULTED_BRACES],
  opencode: [BRACES, DEFAULTED_BRACES, ENV_BRACES, FILE_BRACES, OPENCODE_BRACES],
  copilot: [BRACES, DEFAULTED_BRACES, ENV_BRACES],
  cursor: [BRACES, ENV_BRACES],
  grok: [BRACES, ENV_BRACES],
  windsurf: [BRACES, ENV_BRACES, FILE_BRACES],
  kiro: [BRACES, ENV_BRACES, FILE_BRACES],
};
/** The same for OAuth settings, which are only converted for Cursor. */
const OAUTH_REFERENCES: Partial<Record<HarnessId, readonly RegExp[]>> = {
  'gemini-cli': [BRACES],
  opencode: [OPENCODE_BRACES],
  cursor: [ENV_BRACES],
  windsurf: [ENV_BRACES, FILE_BRACES],
};

/** True when a value holds a variable reference in a syntax that is not in `handled`; harness variables have their own report. */
function hasForeignReference(value: string, source: HarnessId, handled: readonly RegExp[] = []): boolean {
  const ownReport = value.replace(/\$\{([^}]*)\}/g, (match, name: string) => (isHarnessVariable('mcp', name) ? '' : match));
  const rest = handled.reduce((text, known) => text.replace(known, ''), ownReport);
  // Only Gemini CLI expands bare `$NAME`, and `%NAME%` on Windows; elsewhere it is ordinary text.
  return /\$\{[A-Za-z_][^}]*\}|\{(?:env|file):[^}]+\}/.test(rest) || (source === 'gemini-cli' && /\$[A-Za-z_]|%[A-Za-z_]\w*%/.test(rest));
}

function getPath(entry: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => (isPlainObject(value) ? value[key] : undefined), entry);
}

function setPath(entry: Record<string, unknown>, path: string, value: unknown): void {
  const [head, tail] = path.split('.') as [string, string | undefined];
  if (tail === undefined) entry[head] = value;
  else entry[head] = { ...(isPlainObject(entry[head]) ? entry[head] : {}), [tail]: value };
}

function deletePath(entry: Record<string, unknown>, path: string): void {
  const [head, tail] = path.split('.') as [string, string | undefined];
  const parent = entry[head];
  if (tail === undefined) delete entry[head];
  else if (isPlainObject(parent)) {
    const { [tail]: _removed, ...rest } = parent;
    if (Object.keys(rest).length > 0) entry[head] = rest;
    else delete entry[head];
  }
}

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string');
const isDuration = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** One shared field found in a native entry: where it was and how to set it in the IR. */
interface FoundField {
  path: string;
  apply: (server: McpServer) => void;
}

/** Find the shared fields of a native entry.  Values of an unexpected type are left alone. */
function findSharedFields(id: HarnessId, entry: Record<string, unknown>): FoundField[] {
  const names = FIELD_NAMES[id];
  if (!names) return [];
  const found: FoundField[] = [];
  const lookup = (canonicalPath: string): [path: string, value: unknown] => {
    const alias = Object.entries(READ_ALIASES[id] ?? {}).find(([, target]) => target === canonicalPath)?.[0];
    const value = getPath(entry, canonicalPath);
    return value === undefined && alias !== undefined ? [alias, getPath(entry, alias)] : [canonicalPath, value];
  };
  const setOAuth = (patch: McpOAuth) => (server: McpServer) => {
    server.oauth = { ...server.oauth, ...patch };
  };
  for (const [key, canonicalPath] of Object.entries(names.oauth ?? {})) {
    const [path, value] = lookup(canonicalPath);
    const expected = key === 'callbackPort' ? 'number' : 'string';
    if (typeof value === expected) found.push({ path, apply: setOAuth({ [key]: value }) });
  }
  if (names.scopes) {
    const [path, value] = lookup(names.scopes[0]);
    if (isStringList(value)) found.push({ path, apply: setOAuth({ scopes: value }) });
    else if (typeof value === 'string') {
      found.push({ path, apply: setOAuth({ scopes: value.split(/\s+/).filter((scope) => scope !== '') }) });
    }
  }
  if (names.startupTimeout) {
    const [key, unit] = names.startupTimeout;
    const value = entry[key];
    if (isDuration(value)) {
      const ms = unit === 's' ? Math.round(value * 1000) : value;
      found.push({ path: key, apply: (server) => void (server.startupTimeoutMs = ms) });
    } else if (id === 'codex' && isDuration(entry.startup_timeout_ms)) {
      const alias = entry.startup_timeout_ms;
      found.push({ path: 'startup_timeout_ms', apply: (server) => void (server.startupTimeoutMs = alias) });
    }
  }
  if (id === 'opencode') {
    const startup = getPath(entry, 'timeoutObject.startup');
    if (isDuration(startup)) {
      found.push({ path: 'timeoutObject.startup', apply: (server) => void (server.startupTimeoutMs = startup) });
    }
  }
  const approved = names.autoApproveTools === undefined ? undefined : entry[names.autoApproveTools];
  if (isStringList(approved)) {
    found.push({ path: names.autoApproveTools!, apply: (server) => void (server.autoApproveTools = approved) });
  }
  const helper = names.headersHelper === undefined ? undefined : entry[names.headersHelper];
  if (typeof helper === 'string') {
    found.push({ path: names.headersHelper!, apply: (server) => void (server.headersHelper = helper) });
  }
  return found;
}

/** Copy the shared fields of a native entry into the IR; `entry` itself is not changed. */
export function promoteMcpFields(id: HarnessId, server: McpServer, entry: Record<string, unknown>): void {
  for (const field of findSharedFields(id, entry)) field.apply(server);
}

const lost = (server: McpServer, field: string, message: string): Diagnostic =>
  diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' ${message}; not carried over`, server.name, field);

/**
 * The MCP servers to write to `targetId`.  Servers from the same harness come
 * back untouched.  Others lose the native copies of shared fields from `extra`
 * (they are in the IR and must not be reported as lost), and values that would
 * change meaning in the target are diagnosed.
 *
 * A disabled server is left out when the target entry has no switch for it:
 * writing it would start a command or contact a URL the user had turned off.
 * `staysDisabled` lets an adapter keep one that another setting it writes
 * keeps disabled.
 */
export function portableMcpServers(
  targetId: HarnessId,
  bundle: Bundle,
  diagnostics: Diagnostic[],
  staysDisabled: (name: string) => boolean = () => false,
): McpServer[] {
  const servers: McpServer[] = [];
  for (const source of bundle.mcpServers) {
    const hint = NO_DISABLED_SWITCH[targetId];
    if (source.enabled === false && hint !== undefined && !staysDisabled(source.name)) {
      diagnostics.push(
        diag(
          'warn',
          'dropped',
          'mcp',
          `MCP server '${source.name}' has enabled:false, which a ${targetId} server entry cannot express; left out so that it does not start: ${hint}`,
          source.name,
        ),
      );
      continue;
    }
    if (bundle.source === targetId) {
      servers.push(source);
      continue;
    }
    const server: McpServer = { ...source };
    const native = source.extra?.[bundle.source];
    if (native) {
      const rest = copyPlainObject(native);
      for (const { path } of findSharedFields(bundle.source, native)) deletePath(rest, path);
      // Already in `timeoutMs`.
      deletePath(rest, 'timeoutObject.execution');
      server.extra = { ...source.extra, [bundle.source]: rest };
    }
    if (server.timeoutMs === 0) {
      delete server.timeoutMs;
      diagnostics.push(lost(server, 'timeoutMs', `has timeoutMs 0 (no limit), which ${targetId} does not document`));
    } else if (targetId === 'claude-code' && server.timeoutMs !== undefined && server.timeoutMs < 1000) {
      diagnostics.push(
        diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' timeoutMs ${server.timeoutMs} raised to the Claude Code minimum of 1000`, server.name, 'timeoutMs'),
      );
      server.timeoutMs = 1000;
    }
    if (server.includeTools?.length === 0 && targetId !== 'copilot' && targetId !== 'cursor') {
      diagnostics.push(
        lost(server, 'includeTools', `has an empty includeTools list (no tool allowed), which ${targetId} does not document; all its tools will be available`),
      );
    }
    const values = [...Object.values(server.env ?? {}), ...Object.values(server.headers ?? {})];
    if (values.some((value) => hasForeignReference(value, bundle.source, HANDLED_REFERENCES[targetId]))) {
      diagnostics.push(
        diag(
          'warn',
          'lossy',
          'mcp',
          `MCP server '${server.name}' uses a variable reference that ${targetId} does not document expanding in env/headers; left as literal text`,
          server.name,
          'value',
        ),
      );
    }
    servers.push(server);
  }
  return servers;
}

/**
 * The start of a native server entry: the harness's own extra fields, plus the
 * shared fields when the server comes from another harness.
 */
export function nativeMcpFields(
  targetId: HarnessId,
  bundle: Bundle,
  server: McpServer,
  diagnostics: Diagnostic[],
): Record<string, unknown> {
  const entry = copyPlainObject(server.extra?.[targetId]);
  if (bundle.source === targetId) return entry;
  const names = FIELD_NAMES[targetId] ?? {};
  const isRemote = server.transport !== 'stdio';
  const sourceNames = FIELD_NAMES[bundle.source] ?? {};
  const unsupported = (field: string, why = `which ${targetId} does not document`, nativeName?: string): void => {
    const spelling = nativeName === undefined || nativeName === field ? '' : ` (${nativeName} in ${bundle.source})`;
    diagnostics.push(lost(server, field, `has ${field}${spelling}, ${why}`));
  };

  const { scopes, ...oauth } = server.oauth ?? {};
  // Cursor requires CLIENT_ID in its `auth` object; without it the block is invalid.
  const usable = isRemote && !(targetId === 'cursor' && oauth.clientId === undefined);
  for (const [key, original] of Object.entries(oauth)) {
    if (original === undefined) continue; // left out by --secrets
    const value = targetId === 'cursor' && typeof original === 'string' ? cursorEnvSyntax(original) : original;
    const path = names.oauth?.[key as keyof typeof oauth];
    const nativeName = sourceNames.oauth?.[key as keyof typeof oauth];
    if (targetId === 'kiro' && key === 'clientSecret') {
      unsupported('oauth.clientSecret', 'which current Kiro versions only accept interactively', nativeName);
    } else if (usable && path !== undefined) {
      setPath(entry, path, value);
      if (typeof value === 'string' && hasForeignReference(value, bundle.source, OAUTH_REFERENCES[targetId])) {
        diagnostics.push(
          diag('warn', 'lossy', 'mcp', `MCP server '${server.name}' uses a variable reference in oauth.${key} that ${targetId} does not document expanding; left as literal text`, server.name, `oauth.${key}`),
        );
      }
    } else unsupported(`oauth.${key}`, undefined, nativeName);
  }
  if (scopes !== undefined) {
    if (usable && names.scopes) setPath(entry, names.scopes[0], names.scopes[1] === 'list' ? scopes : scopes.join(' '));
    else unsupported('oauth.scopes', undefined, sourceNames.scopes?.[0]);
  }
  if (server.headersHelper !== undefined) {
    if (isRemote && names.headersHelper !== undefined) entry[names.headersHelper] = server.headersHelper;
    else unsupported('headersHelper', undefined, sourceNames.headersHelper);
  }
  if (server.startupTimeoutMs !== undefined) {
    if (names.startupTimeout) {
      const [key, unit] = names.startupTimeout;
      entry[key] = unit === 's' ? server.startupTimeoutMs / 1000 : server.startupTimeoutMs;
    } else if (targetId !== 'opencode') unsupported('startupTimeoutMs', undefined, sourceNames.startupTimeout?.[0]); // depends on the config version there
  }
  if (server.autoApproveTools !== undefined && server.autoApproveTools.length > 0) {
    // Only Kiro documents `*` for "every tool"; from anywhere else it must not become that there.
    const tools = server.autoApproveTools.filter((tool) => tool !== '*');
    if (names.autoApproveTools !== undefined && tools.length > 0) entry[names.autoApproveTools] = tools;
    if (names.autoApproveTools === undefined) unsupported('autoApproveTools', undefined, sourceNames.autoApproveTools);
    else if (tools.length < server.autoApproveTools.length) unsupported('autoApproveTools', targetId === 'kiro' ? "with '*', which would approve every tool in kiro" : `with '*' for every tool, which ${targetId} does not document`);
  }
  return entry;
}
