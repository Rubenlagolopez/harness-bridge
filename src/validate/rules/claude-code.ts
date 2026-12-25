import { cite, each, eachEvent, expected, maxLength, required, type FileRule, type Rule } from '../schema.js';

const doc = cite('claude-code.md');

/** Frontmatter booleans may also be written as yes/no, on/off or 1/0 (line 202). */
const flag = (line: number): Rule => doc.any(line, { types: ['boolean', 'string', 'integer'] });

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

const onFailure = (line: number): Rule => doc.oneOf(line, ['continue', 'block']);
const promptHandler = (line: number): Rule =>
  doc.object(line, { prompt: required(doc.string(line)), model: doc.string(line) });

const handler: Rule = doc.object(
  552,
  {
    type: required(doc.oneOf(552, ['command', 'http', 'mcp_tool', 'prompt', 'agent'])),
    if: doc.string(553),
    timeout: doc.number(554),
    statusMessage: doc.string(555),
    once: doc.boolean(556),
  },
  {
    variantOf: (hook) => String(hook.type),
    variants: {
      command: doc.object(562, {
        command: required(doc.string(562)),
        args: doc.strings(562),
        async: doc.boolean(562),
        asyncRewake: doc.boolean(562),
        shell: doc.oneOf(562, ['bash', 'powershell']),
        onFailure: onFailure(562),
      }),
      http: doc.object(563, {
        url: required(doc.string(563)),
        headers: doc.map(563, doc.string(563)),
        allowedEnvVars: doc.strings(563),
        onFailure: onFailure(563),
      }),
      mcp_tool: doc.object(564, {
        server: required(doc.string(564)),
        tool: required(doc.string(564)),
        input: doc.openObject(564),
        onFailure: onFailure(564),
      }),
      prompt: promptHandler(565),
      agent: promptHandler(566),
    },
  },
);

const matcherGroups = doc.list(
  543,
  doc.object(543, { matcher: doc.string(546), hooks: required(doc.list(543, handler)) }),
);
const hooks = (line: number): Rule => doc.object(line, eachEvent('claude-code', { ...matcherGroups, source: doc.at(570) }));

const settings: Rule = doc.object(
  637,
  {
    $schema: doc.string(637),
    permissions: doc.object(684, {
      allow: doc.strings(645),
      ask: doc.strings(646),
      deny: doc.strings(647),
      additionalDirectories: doc.strings(648),
      defaultMode: doc.oneOf(649, ['default', 'manual', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'], {
        checks: [
          doc.check(707, 'info', 'has no effect with this mode in the settings of a project, only in your own', (mode, file) =>
            file.startsWith('.claude/') ? mode !== 'auto' && mode !== 'bypassPermissions' : true),
        ],
      }),
      disableBypassPermissionsMode: doc.oneOf(650, ['disable']),
      denyInsteadOfPrompting: doc.boolean(651),
      blockReadsOutsideWorkingDirectories: doc.boolean(652),
      blockWritesOutsideWorkingDirectories: doc.boolean(653),
    }),
    hooks: hooks(683),
    model: doc.string(680),
    effortLevel: doc.oneOf(681, EFFORTS),
    env: doc.map(682, doc.string(682)),
    sandbox: doc.openObject(685),
    autoMemoryEnabled: doc.boolean(686),
    autoMemoryDirectory: doc.string(687),
    claudeMd: doc.string(688),
    claudeMdExcludes: doc.strings(689),
    disableAllHooks: doc.boolean(690),
    allowManagedHooksOnly: doc.boolean(691),
    allowedHttpHookUrls: doc.strings(692),
    httpHookAllowedEnvVars: doc.strings(693),
    disableBundledSkills: doc.boolean(694),
    skillOverrides: doc.map(695, doc.oneOf(695, ['on', 'name-only', 'user-invocable-only', 'off'])),
    disableSkillShellExecution: doc.boolean(696),
    enabledPlugins: doc.map(697, doc.boolean(697)),
    extraKnownMarketplaces: doc.map(698, doc.openObject(698)),
    additionalMarketplaces: doc.map(698, doc.openObject(698)),
    pluginConfigs: doc.openObject(699),
    strictKnownMarketplaces: doc.list(700, doc.any(700)),
    ...each(
      ['statusLine', 'outputStyle', 'language', 'cleanupPeriodDays', 'includeGitInstructions', 'attribution', 'autoCompactWindow', 'defaultShell'],
      doc.any(701),
    ),
    enableAllProjectMcpServers: doc.boolean(510),
    enabledMcpjsonServers: doc.strings(510),
    disabledMcpjsonServers: doc.strings(510),
  },
  // Line 703 points to a longer list of keys that the research does not repeat.
  { unknownKeys: 'info' },
);

const commonServerKeys = { timeout: doc.integer(473), alwaysLoad: doc.boolean(474) };
const mcpServer: Rule = doc.object(465, commonServerKeys, {
  // Without a `type` an entry is read as stdio, and one with a `url` is skipped.
  variantOf: (server) => (['http', 'streamable-http', 'sse', 'ws'].includes(String(server.type)) || (!server.type && 'url' in server) ? 'remote' : 'stdio'),
  variants: {
    stdio: doc.object(466, {
      type: doc.oneOf(465, ['stdio', 'http', 'streamable-http', 'sse', 'ws']),
      command: required(doc.string(466)),
      args: doc.strings(467),
      env: doc.map(468, doc.string(468)),
    }),
    remote: doc.object(469, {
      type: required(doc.oneOf(465, ['http', 'streamable-http', 'sse', 'ws'])),
      url: required(doc.string(469)),
      headers: doc.map(470, doc.string(470)),
      headersHelper: doc.string(471),
      oauth: doc.object(472, {
        clientId: doc.string(472),
        callbackPort: doc.integer(472),
        authServerMetadataUrl: doc.string(472),
        scopes: doc.string(472),
      }),
    }),
  },
});

const commandKeys: Record<string, Rule> = {
  description: doc.string(207),
  when_to_use: doc.string(208),
  // `[file]` without quotes is a YAML list, and that is how the docs write it (line 318).
  'argument-hint': doc.stringOrList(209),
  arguments: doc.stringOrList(210),
  'disable-model-invocation': flag(211),
  'user-invocable': flag(212),
  'allowed-tools': doc.stringOrList(213),
  'disallowed-tools': doc.stringOrList(214),
  model: doc.string(215),
  effort: doc.oneOf(216, EFFORTS),
  context: doc.oneOf(217, ['fork']),
  agent: doc.string(218),
  background: flag(219),
  hooks: hooks(220),
  shell: doc.oneOf(222, ['bash', 'powershell']),
  metadata: doc.openObject(223),
  license: doc.string(224),
  compatibility: doc.string(225, { checks: [maxLength(doc, 225, 500)] }),
};

const agent: Rule = doc.object(383, {
  name: required(
    doc.string(387, {
      checks: [
        doc.check(383, 'error', "must have at most 256 characters, no ':' and no '-' at the start", (name) =>
          typeof name === 'string' && name.length <= 256 && !name.includes(':') && !name.startsWith('-')),
      ],
    }),
  ),
  description: required(doc.string(388)),
  tools: doc.stringOrList(389),
  disallowedTools: doc.stringOrList(390),
  model: doc.string(391),
  permissionMode: doc.oneOf(392, ['default', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions', 'plan', 'manual']),
  maxTurns: doc.integer(393),
  autoCompactWindow: doc.integer(394, {
    checks: [doc.check(394, 'warn', 'must be at least 100000', (n) => typeof n === 'number' && n >= 100_000)],
  }),
  skills: doc.strings(395),
  mcpServers: doc.list(396, doc.any(396, { types: ['string', 'object'] })),
  hooks: hooks(397),
  memory: doc.oneOf(398, ['user', 'project', 'local']),
  background: flag(399),
  omitClaudeMd: flag(400),
  effort: doc.oneOf(401, EFFORTS),
  isolation: doc.oneOf(402, ['worktree']),
  color: doc.oneOf(403, ['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'cyan']),
  initialPrompt: doc.string(404),
  experimental: doc.object(405, { cacheTtl: doc.oneOf(405, ['5m', '1h']) }),
});

export const claudeCodeFiles: FileRule[] = [
  { paths: ['.claude/settings.json', '.claude/settings.local.json'], format: 'json', rule: settings },
  {
    paths: ['.mcp.json'],
    format: 'jsonc',
    rule: doc.object(461, { mcpServers: expected(doc.map(461, mcpServer)) }),
  },
  // Every field is optional: without a description the first line of the body is used (line 207).
  {
    paths: ['.claude/skills/**/SKILL.md'],
    format: 'frontmatter',
    rule: doc.object(202, { ...commandKeys, name: doc.string(206), paths: doc.stringOrList(221) }),
  },
  { paths: ['.claude/commands/**/*.md'], format: 'frontmatter', rule: doc.object(307, commandKeys) },
  { paths: ['.claude/agents/**/*.md'], format: 'frontmatter', rule: agent, frontmatterOptional: true },
  {
    paths: ['.claude/rules/**/*.md'],
    format: 'frontmatter',
    rule: doc.object(141, {
      paths: doc.stringOrList(146),
      ...each(['description', 'globs', 'alwaysApply', 'priority'], doc.any(142, { deprecated: 'is ignored by Claude Code' })),
    }),
  },
];

