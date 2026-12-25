import { cite, each, eachEvent, expected, isObject, required, type FileRule, type Rule } from '../schema.js';

const doc = cite('windsurf.md');

const strings = (line: number): Rule => doc.map(line, doc.string(line));
const permissions = (line: number): Rule => doc.object(line, each(['allow', 'deny', 'ask'], doc.strings(line)));

const hook: Rule = doc.object(
  324,
  { type: required(doc.oneOf(324, ['command', 'prompt'])), timeout: doc.number(324) },
  {
    variantOf: (entry) => String(entry.type),
    variants: {
      command: doc.object(324, { command: required(doc.string(324)) }),
      prompt: doc.object(324, { prompt: required(doc.string(324)) }),
    },
  },
);
const hooks = (line: number): Rule =>
  doc.object(line, eachEvent('windsurf', doc.list(323, doc.object(324, { matcher: doc.string(324), hooks: required(doc.list(324, hook)) }))));

const mcpServer: Rule = doc.object(
  264,
  { disabled: doc.boolean(265), disabledTools: doc.strings(266) },
  {
    variantOf: (server) => ('url' in server ? 'remote' : 'stdio'),
    variants: {
      stdio: doc.object(265, { command: required(doc.string(265)), args: doc.strings(265), env: strings(265) }),
      remote: doc.object(266, {
        url: required(doc.string(266)),
        transport: doc.oneOf(266, ['http', 'sse']),
        headers: strings(266),
        ...each(['oauthClientId', 'oauthClientSecret', 'oauthResource'], doc.string(266)),
        oauthScopes: doc.strings(266),
      }),
    },
  },
);

export const windsurfFiles: FileRule[] = [
  {
    paths: ['.devin/config.json', '.devin/config.local.json'],
    format: 'jsonc',
    // Every other option only works in the user's own config (line 387).
    rule: doc.object(387, { permissions: permissions(388), read_config_from: doc.openObject(387), hooks: hooks(387) }),
  },
  {
    paths: ['.config/devin/config.json'],
    format: 'jsonc',
    rule: doc.object(387, { permissions: permissions(388), read_config_from: doc.openObject(387), hooks: hooks(387) }, { unknownKeys: 'ignore' }),
  },
  { paths: ['.devin/hooks.v1.json'], format: 'jsonc', rule: hooks(318) },
  {
    paths: ['.devin/mcp_config.json', '.devin/mcp_config.local.json', '.config/devin/mcp_config.json'],
    format: 'jsonc',
    rule: doc.object(264, { mcpServers: expected(doc.map(264, mcpServer)) }),
  },
  {
    paths: ['.devin/rules/**/*.md'],
    format: 'frontmatter',
    rule: doc.object(
      85,
      {
        trigger: doc.oneOf(89, ['always_on', 'glob', 'model_decision', 'manual', 'agent']),
        globs: doc.string(90),
        description: doc.string(91),
      },
      {
        checks: [
          doc.check(90, 'error', "needs 'globs' with trigger: glob", (rule) => !isObject(rule) || rule.trigger !== 'glob' || Boolean(rule.globs)),
        ],
      },
    ),
  },
  {
    paths: ['.devin/skills/**/SKILL.md', '.config/devin/skills/**/SKILL.md'],
    format: 'frontmatter',
    rule: doc.object(136, {
      name: doc.string(140),
      description: doc.string(141),
      'argument-hint': doc.stringOrList(142),
      model: doc.string(143),
      subagent: doc.boolean(144),
      agent: doc.string(145),
      'allowed-tools': doc.strings(146),
      permissions: permissions(147),
      triggers: doc.list(148, doc.oneOf(148, ['user', 'model'])),
    }),
  },
  {
    paths: ['.devin/agents/**/*.md', '.config/devin/agents/**/*.md'],
    format: 'frontmatter',
    rule: doc.object(219, {
      name: doc.string(223),
      description: doc.string(224),
      model: doc.string(225),
      'allowed-tools': doc.strings(226),
      tools: doc.strings(226),
      'max-nesting': doc.integer(227),
    }),
  },
];
