import { cite, each, eachEvent, isObject, maxLength, required, skillName, type FileRule, type Rule } from '../schema.js';

const doc = cite('github-copilot.md');

const strings = (line: number): Rule => doc.map(line, doc.string(line));

const mcpServer: Rule = doc.object(
  349,
  {
    type: doc.oneOf(353, ['stdio', 'local', 'http', 'sse']),
    tools: doc.strings(358),
  },
  {
    variantOf: (server) => ('url' in server ? 'remote' : 'local'),
    variants: {
      local: doc.object(354, {
        command: required(doc.string(354)),
        args: doc.strings(354),
        env: strings(355),
        cwd: doc.string(356),
      }),
      remote: doc.object(357, { url: required(doc.string(357)), headers: strings(357), oauthClientId: doc.string(359) }),
    },
  },
);
const projectMcp: Rule = doc.object(
  348,
  {},
  {
    // Project files may also have the servers at the top level.
    variantOf: (file) => ('mcpServers' in file ? 'wrapped' : 'bare'),
    variants: { wrapped: doc.object(348, { mcpServers: doc.map(348, mcpServer) }), bare: doc.object(348, {}, { rest: { ...mcpServer, types: undefined } }) },
    unknownKeys: 'ignore',
  },
);

const hookEntry: Rule = doc.object(
  443,
  {
    type: doc.oneOf(444, ['command', 'http', 'prompt']),
    matcher: doc.string(447),
    timeoutSec: doc.number(444),
    timeout: doc.number(444),
  },
  {
    variantOf: (hook) => String(hook.type ?? 'command'),
    variants: {
      command: doc.object(
        444,
        {
          ...each(['command', 'bash', 'powershell', 'exec', 'cwd'], doc.string(444)),
          args: doc.strings(444),
          env: strings(444),
        },
        {
          checks: [
            doc.check(444, 'error', "needs 'command', 'bash', 'powershell' or 'exec'", (hook) =>
              isObject(hook) && ['command', 'bash', 'powershell', 'exec'].some((key) => key in hook)),
          ],
        },
      ),
      http: doc.object(445, { url: required(doc.string(445)), headers: strings(445), allowedEnvVars: doc.strings(445) }),
      prompt: doc.object(446, { prompt: required(doc.string(446)) }),
    },
  },
);
const hooks: Rule = doc.object(441, {
  ...eachEvent('copilot', doc.list(451, hookEntry)),
  // Aliases with the payload of VS Code.
  ...each(['PreToolUse', 'SessionStart', 'Stop', 'SubagentStop'], doc.list(453, hookEntry)),
});

const description = (line: number): Rule => required(doc.string(line, { checks: [maxLength(doc, line, 1024)] }));

const agent: Rule = doc.object(256, {
  name: doc.string(262),
  description: required(doc.string(263)),
  target: doc.oneOf(264, ['vscode', 'github-copilot']),
  tools: doc.stringOrList(265),
  model: doc.string(266),
  'disable-model-invocation': doc.boolean(267),
  'user-invocable': doc.boolean(268),
  infer: doc.boolean(269, { deprecated: "is retired; use 'disable-model-invocation' and 'user-invocable'" }),
  'mcp-servers': doc.openObject(270),
  metadata: doc.openObject(271),
  'argument-hint': doc.stringOrList(274),
  advancedOptions: doc.openObject(274),
  agents: doc.strings(274),
  'model-policy': doc.oneOf(274, ['preferred', 'required']),
  'reasoning-effort': doc.string(274),
  skills: doc.strings(274),
  ...each(['deferred-tool-loading', 'strict-tools-list', 'include-custom-instructions'], doc.boolean(274)),
  github: doc.openObject(274),
  handoffs: doc.list(274, doc.any(274)),
  hooks: doc.openObject(274),
});

export const copilotFiles: FileRule[] = [
  { paths: ['.mcp.json', '.github/mcp.json'], format: 'jsonc', rule: projectMcp },
  { paths: ['.copilot/mcp-config.json'], format: 'jsonc', rule: doc.object(347, { mcpServers: doc.map(347, mcpServer) }) },
  {
    paths: ['.github/hooks/*.json', '.copilot/hooks/*.json'],
    format: 'jsonc',
    rule: doc.object(441, {
      version: required(doc.oneOf(441, [1], { otherValues: 'error' })),
      hooks,
      disableAllHooks: doc.boolean(441),
    }),
  },
  {
    paths: ['.github/instructions/**/*.instructions.md', '.copilot/instructions/**/*.instructions.md'],
    format: 'frontmatter',
    rule: doc.object(106, {
      applyTo: doc.string(110),
      excludeAgent: doc.oneOf(111, ['code-review', 'cloud-agent']),
      name: doc.string(112),
      description: doc.string(113),
    }),
  },
  {
    paths: ['.github/skills/**/SKILL.md', '.copilot/skills/**/SKILL.md'],
    format: 'frontmatter',
    rule: doc.object(155, {
      name: required(skillName(doc, 161, 'error')),
      description: description(162),
      'argument-hint': doc.stringOrList(163),
      'user-invocable': doc.boolean(164),
      'disable-model-invocation': doc.boolean(165),
      context: doc.oneOf(166, ['fork']),
      license: doc.string(168),
      'allowed-tools': doc.stringOrList(168),
    }),
  },
  {
    paths: ['.github/prompts/*.prompt.md', '.copilot/prompts/*.prompt.md'],
    format: 'frontmatter',
    rule: doc.object(208, {
      description: doc.string(212),
      name: doc.string(213),
      'argument-hint': doc.stringOrList(214),
      agent: doc.string(215),
      model: doc.string(216),
      tools: doc.strings(217),
    }),
  },
  { paths: ['.github/agents/**/*.md', '.copilot/agents/**/*.md'], format: 'frontmatter', rule: agent },
];
