import { DOCUMENTED_EVENTS } from '../../ir/events.js';
import { cite, each, isObject, maxLength, required, skillName, type FileRule, type Rule } from '../schema.js';

const doc = cite('kiro.md');

const strings = (line: number): Rule => doc.map(line, doc.string(line));
const LEGACY = 'only works in Kiro CLI 2.x';

const mcpServer: Rule = doc.object(
  351,
  {
    env: strings(357),
    disabled: doc.boolean(360),
    autoApprove: doc.strings(361),
    disabledTools: doc.strings(362),
    requestTimeout: doc.number(363),
    timeout: doc.number(364),
    timeoutMs: doc.number(364),
  },
  {
    variantOf: (server) => ('url' in server ? 'remote' : 'local'),
    variants: {
      local: doc.object(355, { command: required(doc.string(355)), args: doc.strings(356) }),
      remote: doc.object(358, {
        type: doc.oneOf(284, ['http']),
        url: required(doc.string(358)),
        headers: strings(359),
        oauth: doc.object(365, {
          ...each(['clientId', 'clientSecret', 'issuer', 'redirectUri', 'clientMetadataUrl'], doc.string(365)),
          oauthScopes: doc.strings(365),
          mode: doc.oneOf(365, ['browser', 'enterprise', 'auto', 'client-credentials']),
        }),
        oauthScopes: doc.strings(366),
      }),
    },
  },
);

const hook: Rule = doc.object(418, {
  name: required(doc.string(419)),
  description: doc.string(420),
  trigger: required(doc.oneOf(421, DOCUMENTED_EVENTS.kiro ?? [])),
  // A regex or selector; Kiro CLI 3.12 also takes an object for sessions (line 442).
  matcher: doc.any(422, { types: ['string', 'object'], unknownKeys: 'ignore' }),
  action: required(
    doc.object(
      423,
      { type: required(doc.oneOf(423, ['command', 'agent'])) },
      {
        variantOf: (action) => String(action.type),
        variants: {
          command: doc.object(424, { command: required(doc.string(424)) }),
          agent: doc.object(425, { prompt: required(doc.string(425)) }),
        },
      },
    ),
  ),
  timeout: doc.number(426),
  enabled: doc.boolean(427),
  confirm: doc.openObject(428),
});

const agentKeys: Record<string, Rule> = {
  name: doc.string(281),
  description: doc.string(282),
  prompt: doc.string(283),
  mcpServers: doc.map(284, mcpServer),
  tools: doc.strings(285),
  excludedTools: doc.strings(286),
  resources: doc.list(287, doc.any(287, { types: ['string', 'object'], unknownKeys: 'ignore' })),
  includeMcpJson: doc.boolean(288),
  includePowers: doc.boolean(289),
  model: doc.string(290),
  permissions: doc.object(291, {
    rules: doc.list(
      291,
      doc.object(291, {
        capability: doc.oneOf(291, [
          'fs_read', 'fs_write', 'shell', 'web_fetch', 'web_search', 'mcp', 'subagent', 'skill', 'power', 'context',
          'diagnostics', 'sandbox_network', 'all', 'builtin', 'filesystem',
        ]),
        match: doc.strings(291),
        effect: doc.oneOf(291, ['allow', 'ask', 'deny']),
        exclude: doc.strings(291),
      }),
    ),
  }),
  hooks: doc.any(292, { types: ['array', 'object'], unknownKeys: 'ignore' }),
  welcomeMessage: doc.string(293),
  toolAliases: doc.openObject(294, { deprecated: LEGACY }),
  allowedTools: doc.strings(295, { deprecated: LEGACY }),
  toolsSettings: doc.openObject(296, { deprecated: LEGACY }),
  keyboardShortcut: doc.string(297, { deprecated: LEGACY }),
};

export const kiroFiles: FileRule[] = [
  { paths: ['.kiro/settings/mcp.json'], format: 'jsonc', rule: doc.object(351, { mcpServers: required(doc.map(351, mcpServer)), identityProvider: doc.openObject(368) }) },
  {
    paths: ['.kiro/hooks/*.json'],
    format: 'jsonc',
    rule: doc.object(399, {
      version: required(doc.oneOf(417, ['v1'])),
      hooks: required(doc.list(418, hook)),
    }),
  },
  {
    // AGENTS.md files in here are plain Markdown (line 54).
    paths: ['.kiro/steering/**/*.md'],
    format: 'frontmatter',
    frontmatterOptional: true,
    rule: doc.object(
      82,
      {
        inclusion: doc.oneOf(86, ['always', 'fileMatch', 'manual', 'auto']),
        fileMatchPattern: doc.stringOrList(87),
        name: doc.string(88),
        description: doc.string(89),
      },
      {
        checks: [
          doc.check(87, 'error', "needs 'fileMatchPattern' with inclusion: fileMatch", (file) =>
            !isObject(file) || file.inclusion !== 'fileMatch' || Boolean(file.fileMatchPattern)),
          doc.check(88, 'error', "needs 'name' and 'description' with inclusion: auto", (file) =>
            !isObject(file) || file.inclusion !== 'auto' || Boolean(file.name && file.description)),
        ],
      },
    ),
  },
  {
    paths: ['.kiro/skills/**/SKILL.md'],
    format: 'frontmatter',
    rule: doc.object(153, {
      name: required(skillName(doc, 157)),
      description: required(doc.string(158, { checks: [maxLength(doc, 158, 1024)] })),
      license: doc.string(159),
      compatibility: doc.string(160),
      metadata: doc.openObject(161),
    }),
  },
  { paths: ['.kiro/agents/**/*.md'], format: 'frontmatter', rule: doc.object(275, agentKeys) },
  { paths: ['.kiro/agents/**/*.json'], format: 'jsonc', rule: doc.object(275, agentKeys) },
];
