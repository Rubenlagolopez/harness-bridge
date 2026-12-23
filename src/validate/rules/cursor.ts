import { cite, each, eachEvent, required, skillName, type FileRule, type Rule } from '../schema.js';

/** The research covers both surfaces in one file: Cursor (Agents Window) and Grok (Terminal UI). */
const doc = cite('cursor.md');

const strings = (line: number): Rule => doc.map(line, doc.string(line));

const agent: Rule = doc.object(297, {
  name: doc.string(301),
  description: doc.string(302),
  model: doc.string(303),
  readonly: doc.boolean(304),
  is_background: doc.boolean(305),
});

// ---------------------------------------------------------------------------
// Cursor
// ---------------------------------------------------------------------------

const mcpServer: Rule = doc.object(
  348,
  { type: doc.oneOf(352, ['stdio']) },
  {
    variantOf: (server) => ('url' in server ? 'remote' : 'stdio'),
    variants: {
      stdio: doc.object(351, {
        command: required(doc.string(353)),
        args: doc.strings(354),
        env: strings(355),
        envFile: doc.string(356),
      }),
      remote: doc.object(357, {
        url: required(doc.string(358)),
        headers: strings(359),
        auth: doc.object(360, {
          CLIENT_ID: required(doc.string(360)),
          CLIENT_SECRET: doc.string(360),
          scopes: doc.strings(360),
        }),
      }),
    },
  },
);

const cursorHook: Rule = doc.object(
  440,
  {
    type: doc.oneOf(445, ['command', 'prompt']),
    timeout: doc.number(446),
    loop_limit: doc.any(447, { types: ['number', 'null'] }),
    failClosed: doc.boolean(448),
    matcher: doc.string(449),
  },
  {
    variantOf: (hook) => String(hook.type ?? 'command'),
    variants: {
      command: doc.object(444, { command: required(doc.string(444)) }),
      prompt: doc.object(450, { prompt: required(doc.string(450)), model: doc.string(450) }),
    },
  },
);

export const cursorFiles: FileRule[] = [
  {
    paths: ['.cursor/mcp.json'],
    format: 'jsonc',
    rule: doc.object(348, { mcpServers: required(doc.map(348, mcpServer)) }),
  },
  {
    paths: ['.cursor/hooks.json'],
    format: 'jsonc',
    rule: doc.object(438, {
      version: required(
        doc.integer(438, { checks: [doc.check(438, 'error', 'must be a positive integer', (n) => typeof n === 'number' && n > 0)] }),
      ),
      hooks: doc.object(438, {
        ...eachEvent('cursor', doc.list(453, cursorHook)),
        ...each(['beforeTabFileRead', 'afterTabFileEdit'], doc.list(454, cursorHook)),
        workspaceOpen: doc.list(455, cursorHook),
      }),
    }),
  },
  {
    paths: ['.cursor/permissions.json'],
    format: 'jsonc',
    rule: doc.object(503, {
      mcpAllowlist: doc.list(
        507,
        doc.string(507, { checks: [doc.check(507, 'warn', "is ignored without a ':'", (entry) => typeof entry !== 'string' || entry.includes(':'))] }),
      ),
      terminalAllowlist: doc.strings(508),
      autoRun: doc.object(509, { allow_instructions: doc.strings(509), block_instructions: doc.strings(509) }),
    }),
  },
  {
    paths: ['.cursor/rules/**/*.mdc'],
    format: 'frontmatter',
    rule: doc.object(119, { description: doc.string(106), globs: doc.stringOrList(107), alwaysApply: doc.boolean(108) }),
  },
  {
    paths: ['.cursor/skills/**/SKILL.md'],
    format: 'frontmatter',
    rule: doc.object(194, {
      name: required(skillName(doc, 198)),
      description: required(doc.string(199)),
      paths: doc.stringOrList(200),
      globs: doc.stringOrList(200, { deprecated: "is the old name of 'paths'" }),
      'disable-model-invocation': doc.boolean(201),
      icon: doc.string(202),
      color: doc.oneOf(203, ['default', 'green', 'cyan', 'blue', 'purple', 'magenta', 'orange', 'yellow', 'red', 'brand']),
      metadata: doc.openObject(204),
    }),
  },
  { paths: ['.cursor/agents/**/*.md'], format: 'frontmatter', rule: agent },
  {
    paths: ['.cursor/commands/**/*.md'],
    format: 'frontmatter',
    rule: doc.object(251, { name: doc.string(251), description: doc.string(251) }),
  },
];

// ---------------------------------------------------------------------------
// Grok
// ---------------------------------------------------------------------------

const grokHook: Rule = doc.object(
  491,
  {
    type: required(doc.oneOf(491, ['command', 'http'])),
    timeout: doc.number(491),
    failClosed: doc.boolean(491),
  },
  {
    variantOf: (hook) => String(hook.type),
    variants: {
      command: doc.object(491, { command: required(doc.string(491)) }),
      http: doc.object(491, { url: required(doc.string(491)) }),
    },
  },
);

const grokConfig: Rule = doc.object(535, {
  // The keys of a server are not listed, only these two are mentioned (line 645).
  mcp_servers: doc.map(
    535,
    doc.object(345, { startup_timeout_sec: doc.number(645), tool_timeout_sec: doc.number(645) }, { unknownKeys: 'ignore' }),
  ),
  plugins: doc.openObject(535),
  permission: doc.object(530, {
    rules: doc.list(
      530,
      doc.object(530, { action: doc.oneOf(530, ['allow', 'deny', 'ask']), tool: doc.string(530), pattern: doc.string(530) }),
    ),
    allow: doc.strings(530),
    deny: doc.strings(530),
    ask: doc.strings(530),
  }),
});

/** Grok lets frontmatter lists be written as text (line 206). */
const grokSkill: Rule = doc.object(206, {
  name: doc.string(206),
  description: doc.string(206),
  ...each(['when-to-use', 'when_to_use', 'argument-hint', 'model', 'effort', 'license', 'compatibility'], doc.string(206)),
  paths: doc.stringOrList(206),
  'allowed-tools': doc.stringOrList(206),
  'user-invocable': doc.boolean(206),
  'disable-model-invocation': doc.boolean(206),
  metadata: doc.openObject(206),
});

export const grokFiles: FileRule[] = [
  { paths: ['.grok/config.toml'], format: 'toml', rule: grokConfig },
  {
    paths: ['.grok/hooks/*.json'],
    format: 'jsonc',
    rule: doc.object(491, {
      hooks: required(
        doc.object(
          491,
          eachEvent('grok', doc.list(490, doc.object(491, { matcher: doc.string(491), hooks: required(doc.list(491, grokHook)) }))),
        ),
      ),
    }),
  },
  { paths: ['.grok/skills/**/SKILL.md'], format: 'frontmatter', rule: grokSkill },
  { paths: ['.grok/agents/**/*.md'], format: 'frontmatter', rule: agent },
];
