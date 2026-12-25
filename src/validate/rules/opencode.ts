import { cite, each, expected, isObject, maxLength, required, type FileRule, type Rule } from '../schema.js';

/** Both dialects are accepted: V1 (section 13, the stable release) and V2 (the main text). */
const doc = cite('opencode.md');

const EFFECTS = ['allow', 'ask', 'deny'];
const strings = (line: number): Rule => doc.map(line, doc.string(line));

/** V2 `permissions`: ordered rules that need all three fields. */
const orderedRules = (line: number, effects: string[]): Rule =>
  doc.list(
    line,
    doc.object(678, {
      action: required(doc.string(682)),
      resource: required(doc.string(683)),
      effect: required(doc.oneOf(684, effects)),
    }),
  );

/** V1 `permission`: only these keys take a map of patterns; for the others OpenCode refuses the config. */
const flatEffect = (line: number): Rule => doc.oneOf(line, EFFECTS);
const patternEffects = (line: number): Rule => doc.any(line, { types: ['string', 'object'], values: EFFECTS, rest: doc.oneOf(line, EFFECTS) });
const permission = (line: number): Rule =>
  doc.any(line, {
    types: ['string', 'object'],
    values: EFFECTS,
    keys: {
      ...each(['read', 'edit', 'glob', 'grep', 'list', 'bash', 'task'], patternEffects(975)),
      ...each(['external_directory', 'lsp', 'skill'], patternEffects(976)),
      ...each(['webfetch', 'websearch'], flatEffect(972)),
      todowrite: flatEffect(971),
      ...each(['question', 'doom_loop'], flatEffect(972)),
    },
    rest: patternEffects(973),
  });

const timeouts = (line: number): Rule =>
  doc.any(line, { types: ['number', 'object'], keys: each(['startup', 'catalog', 'execution'], doc.integer(478)) });
const commonServerKeys: Record<string, Rule> = {
  enabled: doc.boolean(991),
  disabled: doc.boolean(476),
  codemode: doc.boolean(477),
  timeout: timeouts(478),
  protocol: doc.oneOf(479, ['auto', 'legacy', '2026-07-28']),
  pool: doc.boolean(480),
};
const mcpServer: Rule = doc.object(
  997,
  { ...commonServerKeys, type: required(doc.oneOf(496, ['local', 'remote'], { otherValues: 'error' })) },
  {
    variantOf: (server) => String(server.type),
    variants: {
      local: doc.object(990, {
        command: required(doc.strings(473)),
        cwd: doc.string(474),
        environment: strings(475),
      }),
      remote: doc.object(994, {
        url: required(doc.string(487)),
        headers: strings(488),
        oauth: doc.any(489, {
          types: ['boolean', 'object'],
          values: [false],
          keys: {
            ...each(['client_id', 'client_secret', 'scope', 'redirect_uri', 'auth_server_metadata_url'], doc.string(489)),
            callback_port: doc.integer(489),
            ...each(['clientId', 'clientSecret', 'redirectUri'], doc.string(995)),
            callbackPort: doc.integer(995),
          },
        }),
      }),
    },
  },
);

const model = (line: number): Rule =>
  doc.any(line, { types: ['string', 'object'], keys: each(['providerID', 'model', 'variant'], doc.string(372)) });

const agentKeys: Record<string, Rule> = {
  description: doc.string(370),
  mode: doc.oneOf(371, ['primary', 'subagent', 'all']),
  model: model(372),
  permissions: orderedRules(374, EFFECTS),
  steps: doc.integer(375),
  hidden: doc.boolean(376),
  color: doc.string(377),
  disabled: doc.boolean(378),
  request: doc.object(379, { headers: strings(379), body: doc.openObject(379) }),
  variant: doc.string(1002),
  options: doc.openObject(1003),
  permission: permission(1004),
  tools: doc.map(1004, doc.boolean(1004)),
  disable: doc.boolean(1004),
  temperature: doc.number(1005),
  top_p: doc.number(1005),
};
const V1_ONLY = ['prompt', 'temperature', 'top_p', 'permission', 'tools', 'disable', 'maxSteps', 'variant', 'options'];
const mixedDialects = doc.check(381, 'warn', 'mixes both formats: with permissions, request, system or disabled, OpenCode ignores the V1 fields', (value) =>
  !isObject(value) || !['permissions', 'request', 'system', 'disabled'].some((key) => key in value) || !V1_ONLY.some((key) => key in value));

const agentEntry: Rule = doc.object(
  1018,
  { ...agentKeys, system: doc.string(373), prompt: doc.string(1019), maxSteps: doc.integer(1019), name: doc.string(369) },
  { checks: [mixedDialects] },
);

const commandKeys: Record<string, Rule> = {
  description: doc.string(274),
  agent: doc.string(275),
  model: doc.string(276),
  variant: doc.string(1025),
  subagent: doc.boolean(277),
  subtask: doc.boolean(278),
};
const commandEntry: Rule = doc.object(269, { ...commandKeys, template: required(doc.string(273)) });

const config: Rule = doc.object(
  664,
  {
    $schema: doc.string(664),
    model: doc.string(737),
    default_agent: doc.string(738),
    instructions: doc.strings(739),
    skills: doc.any(947, {
      types: ['array', 'object'],
      items: doc.string(740),
      keys: { paths: doc.strings(947), urls: doc.strings(947) },
    }),
    permission: permission(944),
    permissions: orderedRules(678, EFFECTS),
    policies: orderedRules(708, ['allow', 'deny']),
    agent: doc.map(941, agentEntry),
    agents: doc.map(741, agentEntry),
    mode: doc.map(941, agentEntry, { deprecated: "is deprecated in favour of 'agent'" }),
    command: doc.map(943, commandEntry),
    commands: doc.map(742, commandEntry),
    // V1 has the servers here, V2 below `servers` next to a global `timeout`.
    mcp: doc.object(
      945,
      { servers: doc.map(452, mcpServer), timeout: timeouts(452) },
      { rest: mcpServer },
    ),
    ...each(['plugin', 'provider', 'reference', 'snapshot', 'attachment'], doc.any(948)),
    autoupdate: doc.any(949),
    formatter: doc.any(747, { types: ['boolean', 'object'] }),
    snapshots: doc.boolean(748),
    compaction: doc.openObject(749),
    update: doc.oneOf(754, ['disable', 'notify', 'auto']),
    experimental: doc.openObject(946),
    ...each(
      ['shell', 'plugins', 'references', 'providers', 'media', 'watcher', 'worktree', 'username', 'warming', 'tool_output', 'websearch'],
      doc.any(673),
    ),
    lsp: doc.any(760),
    ...each(['logLevel', 'server', 'subagent_depth'], doc.any(761)),
  },
  {
    checks: [
      doc.check(920, 'info', "'permissions' is V2 only: OpenCode 1.x refuses the whole file", (value) => !isObject(value) || !('permissions' in value)),
    ],
  },
);

/** V2 has no rules for the name: it takes the id from the folder. */
const V1_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const skill: Rule = doc.object(
  180,
  {
    name: doc.string(184, {
      checks: [
        doc.check(1039, 'info', 'must be the lowercase name of the folder in OpenCode 1.x', (name, file) =>
          typeof name === 'string' && V1_NAME.test(name) && file.endsWith(`/${name}/SKILL.md`)),
      ],
    }),
    // Without a description the model is not told about the skill.
    description: expected(doc.string(185, { checks: [maxLength(doc, 1040, 1024)] })),
    metadata: doc.openObject(186),
    'disable-model-invocation': doc.boolean(187),
    license: doc.string(188),
    compatibility: doc.string(188),
  },
  { checks: [doc.check(1042, 'info', "needs a 'name' to be found by OpenCode 1.x", (value) => !isObject(value) || 'name' in value)] },
);

export const opencodeFiles: FileRule[] = [
  {
    paths: ['', '.opencode/', '.config/opencode/'].flatMap((dir) => [`${dir}opencode.json`, `${dir}opencode.jsonc`]),
    format: 'jsonc',
    rule: config,
  },
  {
    paths: ['.opencode/agents/**/*.md', '.opencode/agent/**/*.md', '.config/opencode/agents/**/*.md'],
    format: 'frontmatter',
    rule: doc.object(365, { ...agentKeys, name: doc.string(369) }, { checks: [mixedDialects] }),
  },
  {
    paths: ['.opencode/commands/**/*.md', '.opencode/command/**/*.md', '.config/opencode/commands/**/*.md'],
    format: 'frontmatter',
    rule: doc.object(269, commandKeys),
  },
  {
    paths: ['.opencode/skills/**/SKILL.md', '.opencode/skill/**/SKILL.md', '.config/opencode/skills/**/SKILL.md'],
    format: 'frontmatter',
    rule: skill,
  },
];
