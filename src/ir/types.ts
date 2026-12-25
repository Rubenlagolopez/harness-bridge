/**
 * Canonical intermediate representation (IR) shared by every adapter.
 *
 * See docs/ARCHITECTURE.md section 3.  Adapters convert their on-disk format
 * to/from these types; conversion between harnesses always goes through the
 * IR and never directly from one harness format to another.
 */

export const HARNESS_IDS = [
  'claude-code',
  'opencode',
  'codex',
  'gemini-cli',
  'copilot',
  'cursor',
  'grok',
  'windsurf',
  'cline',
  'kiro',
  'roo-code',
  'zed',
  'aider',
  'agents-md',
] as const;

export type HarnessId = (typeof HARNESS_IDS)[number];

export const ARTIFACT_KINDS = [
  'instructions',
  'rules',
  'skills',
  'commands',
  'agents',
  'mcp',
  'hooks',
  'permissions',
] as const;

export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export type Scope = 'project' | 'user';

export type SupportLevel = 'full' | 'partial' | 'none';

export type CanonicalEvent =
  | 'sessionStart'
  | 'sessionEnd'
  | 'userPromptSubmit'
  | 'preToolUse'
  | 'postToolUse'
  | 'stop'
  | 'subagentStart'
  | 'subagentStop'
  | 'preCompact'
  | 'notification'
  | 'fileSave'
  | `other:${string}`;

export type DiagnosticLevel = 'info' | 'warn' | 'error';

export type DiagnosticCode =
  | 'dropped'
  | 'lossy'
  | 'approximated'
  | 'unverified'
  | 'parse-error'
  | 'model'
  | 'unsupported-kind';

export interface Diagnostic {
  level: DiagnosticLevel;
  code: DiagnosticCode;
  kind: ArtifactKind;
  item?: string;
  /**
   * Set only for field-level losses on an item that is still written (or a
   * config key group): e.g. `allowedTools`, `license`, `timeoutMs`,
   * `frontmatter.argument-hint`, `settings.$schema`.  Whole-item `dropped`
   * diagnostics never carry a field.
   */
  field?: string;
  /** Step of a chained conversion (`claude-code -> aider`), see `ConversionOptions.via`. */
  stage?: string;
  message: string;
}

export interface Bundle {
  source: HarnessId;
  /** `user` when the files of the user were read; permissions and settings have no scope of their own. */
  scope?: Scope;
  instructions: Instruction[];
  rules: Rule[];
  skills: Skill[];
  commands: Command[];
  agents: Agent[];
  mcpServers: McpServer[];
  hooks: Hook[];
  permissions?: Permissions;
  diagnostics: Diagnostic[];
  /**
   * Bundle-level unmapped data, keyed by harness id (extension to section 3).
   * Holds top-level config/settings keys that have no IR home so they can be
   * restored when writing back to the same harness (e.g. Claude settings
   * `defaultMode`, OpenCode config `policies`).  Adapters targeting another
   * harness report these as dropped diagnostics.
   */
  extra?: Record<string, Record<string, unknown>>;
}

export interface Base {
  /** kebab-case identifier */
  name: string;
  scope: Scope;
  /** relative path it was read from */
  sourcePath?: string;
  /**
   * Unmapped fields keyed by harness id, restored when writing back to the
   * same harness.  Adapters MUST emit dropped diagnostics when a foreign
   * harness's extra fields are not representable in the target.
   */
  extra?: Record<string, Record<string, unknown>>;
}

export interface Instruction extends Base {
  /** '' = root; nested AGENTS.md / CLAUDE.md keep their subdirectory */
  dir: string;
  body: string;
}

export interface Rule extends Base {
  description?: string;
  activation: 'always' | 'glob' | 'model' | 'manual';
  globs?: string[];
  body: string;
}

export interface SkillFile {
  /** path relative to the skill directory (e.g. `scripts/run.sh`) */
  path: string;
  content: Uint8Array;
  /** Set when the file can be run; the copy gets mode 0755. */
  executable?: boolean;
}

export interface Skill extends Base {
  description: string;
  body: string;
  /** scripts/, references/, assets/, ... copied verbatim (excluding SKILL.md) */
  files: SkillFile[];
  /** glob patterns scoping when the skill is surfaced (Claude/Cursor/Grok paths frontmatter) */
  paths?: string[];
  /** canonical tool names */
  allowedTools?: string[];
  /** named arguments in positional order, referenced as {{ARGNAME:name}} */
  arguments?: string[];
  disableModelInvocation?: boolean;
  license?: string;
  compatibility?: string;
  metadata?: Record<string, string>;
}

export interface Command extends Base {
  description?: string;
  argumentHint?: string;
  /** placeholders in canonical form ({{ARGS}}, {{ARG:n}}, {{SHELL:cmd}}, ...) */
  body: string;
  /** named arguments in positional order, referenced as {{ARGNAME:name}} */
  arguments?: string[];
  model?: string;
  agent?: string;
  allowedTools?: string[];
}

export interface Agent extends Base {
  description: string;
  /** system prompt */
  body: string;
  /** canonical; undefined = inherit all */
  tools?: string[];
  disallowedTools?: string[];
  /** passed through verbatim + 'model' diagnostic */
  model?: string;
  mode?: 'primary' | 'subagent' | 'all';
}

/** OAuth client settings of a remote MCP server; only what several harnesses document. */
export interface McpOAuth {
  clientId?: string;
  clientSecret?: string;
  scopes?: string[];
  callbackPort?: number;
  redirectUri?: string;
  authServerMetadataUrl?: string;
  /** RFC 8707 resource parameter */
  resource?: string;
}

/**
 * `oauth`, `startupTimeoutMs`, `autoApproveTools` and `headersHelper` are used
 * when writing to another harness; the source harness's own `extra` keeps its
 * native fields for exact same-harness round trips.
 */
export interface McpServer extends Base {
  transport: 'stdio' | 'http' | 'sse';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  enabled?: boolean;
  /** limit for one tool call */
  timeoutMs?: number;
  /** limit for connecting to and initializing the server */
  startupTimeoutMs?: number;
  /** allow list: only these tools are available */
  includeTools?: string[];
  /** deny list: these tools are hidden */
  excludeTools?: string[];
  /** tools that run without asking; not a filter */
  autoApproveTools?: string[];
  /** command that prints a JSON object of extra HTTP headers */
  headersHelper?: string;
  oauth?: McpOAuth;
}

export interface Hook {
  event: CanonicalEvent;
  /** tool matcher, canonical tool names where possible */
  matcher?: string;
  type: 'command' | 'http' | 'prompt' | 'mcp_tool';
  command?: string;
  url?: string;
  prompt?: string;
  /** mcp_tool handler fields (Codex): configured MCP server + tool + template input */
  server?: string;
  tool?: string;
  input?: Record<string, unknown>;
  timeoutMs?: number;
  scope: Scope;
  sourcePath?: string;
  extra?: Base['extra'];
}

/** canonical "tool(pattern)" strings */
export interface Permissions {
  allow: string[];
  ask: string[];
  deny: string[];
  /**
   * What `ask` and `deny` rules that could not be read may have covered, as
   * rules without a pattern.  Another harness gets no `allow` rule that they
   * may have limited.
   */
  unread?: string[];
  /** All rules in the order of the file, for a harness where the last match wins (OpenCode). */
  ordered?: { effect: 'allow' | 'ask' | 'deny'; rule: string }[];
}

export interface PlannedFile {
  /** path relative to the output directory (always POSIX separators) */
  path: string;
  content: string | Uint8Array;
  /**
   * Shared config files are deep-merged into an existing file instead of
   * overwriting it (`json`/`jsonc`, `toml` and `yaml`), or appended
   * (`append-md`).
   */
  merge?: 'json' | 'toml' | 'yaml' | 'append-md';
  /**
   * Optional POSIX file mode (e.g. `0o755` for executable hook scripts).
   * Applied by the shared writer after the content is written.
   */
  mode?: number;
  /**
   * Set when secrets were not copied (`--secrets env|strip`): a merge then
   * reports literal secrets that the existing file still holds.
   */
  reportLiteralSecrets?: boolean;
  /** Set when the conversion reads from this very file: secrets that are replaced in it would be gone. */
  isSource?: boolean;
}

/** Adapter-scoped plan options, keyed by harness id (e.g. `{ copilot: { legacyPrompts: true } }`). */
export type AdapterOptions = Record<string, Record<string, unknown>>;

export interface PlanOptions {
  kinds: ArtifactKind[];
  options?: AdapterOptions;
  /**
   * Source model -> target model.  A `<harness id>:<model>` key applies to that
   * target only and wins over the plain key.  See `parseModelMap`.
   */
  modelMap?: Record<string, string>;
}

export interface Adapter {
  id: HarnessId;
  displayName: string;
  status: 'active' | 'legacy' | 'archived';
  supports: Record<ArtifactKind, SupportLevel>;
  detect(root: string): Promise<boolean>;
  read(root: string, opts: { scope: Scope; kinds: ArtifactKind[] }): Promise<Bundle>;
  plan(bundle: Bundle, opts: PlanOptions): { files: PlannedFile[]; diagnostics: Diagnostic[] };
}
