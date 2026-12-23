import { cite, each, eachEvent, isObject, required, type FileRule, type Rule } from '../schema.js';

const doc = cite('gemini-cli.md');

const strings = (line: number): Rule => doc.map(line, doc.string(line));

const mcpServer: Rule = doc.object(
  287,
  {
    command: doc.string(291),
    url: doc.string(292),
    httpUrl: doc.string(293),
    args: doc.strings(294),
    env: strings(295),
    cwd: doc.string(296),
    headers: strings(297),
    timeout: doc.number(298),
    trust: doc.boolean(299),
    description: doc.string(300),
    includeTools: doc.strings(301),
    excludeTools: doc.strings(302),
    oauth: doc.object(303, {
      ...each(
        ['clientId', 'clientSecret', 'authorizationUrl', 'issuer', 'tokenUrl', 'redirectUri', 'tokenParamName'],
        doc.string(303),
      ),
      ...each(['enabled', 'authorizationResponseIssParameterSupported', 'allowPrivateNetwork'], doc.boolean(303)),
      scopes: doc.strings(303),
      audiences: doc.any(303),
    }),
    authProviderType: doc.oneOf(304, ['dynamic_discovery', 'google_credentials', 'service_account_impersonation']),
    targetAudience: doc.string(305),
    targetServiceAccount: doc.string(305),
  },
  {
    checks: [
      doc.check(307, 'error', "needs 'command', 'url' or 'httpUrl'", (server) =>
        isObject(server) && ['command', 'url', 'httpUrl'].some((key) => key in server)),
    ],
  },
);

const hookGroup: Rule = doc.object(382, {
  matcher: doc.string(382),
  sequential: doc.boolean(383),
  hooks: required(
    doc.list(
      384,
      doc.object(385, {
        type: required(doc.oneOf(385, ['command'])),
        command: required(doc.string(386)),
        name: doc.string(387),
        timeout: doc.number(388),
        description: doc.string(389),
      }),
    ),
  ),
});

const settings: Rule = doc.object(
  27,
  {
    general: doc.object(414, { defaultApprovalMode: doc.oneOf(414, ['default', 'auto_edit', 'plan']) }, { unknownKeys: 'ignore' }),
    tools: doc.object(
      415,
      {
        allowed: doc.strings(415),
        confirmationRequired: doc.strings(415),
        core: doc.strings(415),
        exclude: doc.strings(415, { deprecated: 'is deprecated in favour of deny policy rules' }),
      },
      { unknownKeys: 'ignore' },
    ),
    context: doc.object(
      44,
      {
        fileName: doc.stringOrList(44),
        importFormat: doc.string(53),
        includeDirectoryTree: doc.boolean(53),
        includeDirectories: doc.strings(53),
        loadMemoryFromIncludeDirectories: doc.boolean(53),
        fileFiltering: doc.openObject(53),
        discoveryMaxDirs: doc.number(53),
        memoryBoundaryMarkers: doc.strings(53),
      },
      { unknownKeys: 'info' },
    ),
    mcpServers: doc.map(279, mcpServer, {
      checks: [
        doc.check(308, 'warn', 'has a server name with an underscore, which breaks the names of its tools in policies', (servers) =>
          !isObject(servers) || !Object.keys(servers).some((name) => name.includes('_'))),
      ],
    }),
    mcp: doc.object(284, { serverCommand: doc.string(284), allowed: doc.strings(284), excluded: doc.strings(284) }),
    hooks: doc.object(356, eachEvent('gemini-cli', doc.list(392, hookGroup))),
    hooksConfig: doc.object(353, { enabled: doc.boolean(353), disabled: doc.strings(353), notifications: doc.boolean(353) }),
    skills: doc.object(110, { enabled: doc.boolean(110), disabled: doc.strings(110) }),
    experimental: doc.openObject(224),
    security: doc.openObject(416),
    admin: doc.openObject(110),
    model: doc.openObject(520),
    adminPolicyPaths: doc.any(422),
  },
  // The research covers the settings that hold artifacts; the tool has many more.
  { unknownKeys: 'info' },
);

const policies: Rule = doc.object(418, {
  rule: doc.list(
    436,
    doc.object(
      436,
      {
        toolName: doc.stringOrList(437),
        subagent: doc.string(438),
        mcpName: doc.string(439),
        toolAnnotations: doc.openObject(440),
        argsPattern: doc.string(441),
        commandPrefix: doc.stringOrList(442),
        commandRegex: doc.string(442),
        decision: doc.oneOf(443, ['allow', 'deny', 'ask_user']),
        priority: doc.integer(444, {
          checks: [doc.check(444, 'warn', 'must be between 0 and 999', (n) => typeof n === 'number' && n >= 0 && n <= 999)],
        }),
        denyMessage: doc.string(445),
        modes: doc.list(446, doc.oneOf(446, ['default', 'autoEdit', 'plan', 'yolo'])),
        interactive: doc.boolean(447),
        allowRedirection: doc.boolean(448),
        allowCommandSubstitution: doc.boolean(448),
      },
      {
        checks: [
          doc.check(442, 'warn', "cannot have both 'commandPrefix' and 'commandRegex'", (rule) =>
            !isObject(rule) || !('commandPrefix' in rule && 'commandRegex' in rule)),
        ],
      },
    ),
  ),
});

export const geminiCliFiles: FileRule[] = [
  { paths: ['.gemini/settings.json'], format: 'jsonc', rule: settings },
  {
    paths: ['.gemini/commands/**/*.toml'],
    format: 'toml',
    rule: doc.object(165, { prompt: required(doc.string(170)), description: doc.string(171) }),
  },
  { paths: ['.gemini/policies/*.toml'], format: 'toml', rule: policies },
  {
    paths: ['.gemini/agents/*.md'],
    format: 'frontmatter',
    rule: doc.object(227, {
      name: required(
        doc.string(231, {
          checks: [doc.check(231, 'warn', 'must have lowercase letters, digits, hyphens and underscores only', (name) => typeof name === 'string' && /^[a-z0-9_-]+$/.test(name))],
        }),
      ),
      description: required(doc.string(232)),
      kind: doc.oneOf(233, ['local', 'remote']),
      tools: doc.strings(234),
      mcpServers: doc.map(235, mcpServer),
      model: doc.string(236),
      temperature: doc.number(237),
      max_turns: doc.number(238),
      timeout_mins: doc.number(239),
    }),
  },
  {
    // Skills that are nested deeper are not found (line 109).
    paths: ['.gemini/skills/*/SKILL.md'],
    format: 'frontmatter',
    rule: doc.object(111, { name: required(doc.string(118)), description: required(doc.string(119)) }),
  },
];
