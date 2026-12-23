import { cite, maxLength, required, skillName, type FileRule, type Rule } from '../schema.js';

const doc = cite('roo-code.md');

const strings = (line: number): Rule => doc.map(line, doc.string(line));
const filled = (line: number): Rule =>
  required(doc.string(line, { checks: [doc.check(line, 'error', 'must not be empty', (value) => value !== '')] }));

const GROUPS = ['read', 'edit', 'command', 'mcp', 'modes', 'browser'];
const mode: Rule = doc.object(235, {
  slug: required(
    doc.string(239, {
      checks: [doc.check(239, 'error', 'must have letters, digits and hyphens only', (slug) => typeof slug === 'string' && /^[a-zA-Z0-9-]+$/.test(slug))],
    }),
  ),
  name: filled(240),
  roleDefinition: filled(241),
  groups: required(
    doc.list(
      242,
      // A group name, or a pair such as ["edit", { fileRegex, description }].
      doc.any(242, {
        types: ['string', 'array'],
        values: GROUPS,
        items: doc.any(242, { types: ['string', 'object'], values: GROUPS, keys: { fileRegex: doc.string(242), description: doc.string(242) } }),
      }),
    ),
  ),
  description: doc.string(243),
  whenToUse: doc.string(244),
  customInstructions: doc.string(245),
  source: doc.oneOf(246, ['global', 'project']),
  rulesFiles: doc.list(247, doc.object(247, { relativePath: required(doc.string(247)), content: doc.string(247) })),
});

const mcpServer: Rule = doc.object(
  304,
  {
    alwaysAllow: doc.strings(315),
    disabled: doc.boolean(316),
    timeout: doc.integer(317, {
      checks: [doc.check(317, 'warn', 'must be between 1 and 3600 seconds', (n) => typeof n === 'number' && n >= 1 && n <= 3600)],
    }),
    watchPaths: doc.strings(318),
    disabledTools: doc.strings(319),
  },
  {
    variantOf: (server) => ('url' in server ? 'remote' : 'stdio'),
    variants: {
      stdio: doc.object(308, {
        type: doc.oneOf(312, ['stdio']),
        command: required(doc.string(308)),
        args: doc.strings(309),
        cwd: doc.string(310),
        env: strings(311),
      }),
      remote: doc.object(313, {
        type: required(doc.oneOf(312, ['streamable-http', 'sse'])),
        url: required(doc.string(313)),
        headers: strings(314),
      }),
    },
  },
);

export const rooCodeFiles: FileRule[] = [
  // JSON is valid YAML, and Roo Code also tries YAML first (line 227).
  { paths: ['.roomodes'], format: 'yaml', rule: doc.object(235, { customModes: required(doc.list(235, mode)) }) },
  { paths: ['.roo/mcp.json'], format: 'jsonc', rule: doc.object(304, { mcpServers: required(doc.map(304, mcpServer)) }) },
  {
    paths: ['.roo/skills/**/SKILL.md', '.roo/skills-*/**/SKILL.md'],
    format: 'frontmatter',
    rule: doc.object(127, {
      name: required(skillName(doc, 131)),
      description: required(doc.string(132, { checks: [maxLength(doc, 132, 1024)] })),
    }),
  },
  {
    paths: ['.roo/commands/**/*.md'],
    format: 'frontmatter',
    rule: doc.object(176, { description: doc.string(180), 'argument-hint': doc.stringOrList(181), mode: doc.string(182) }),
  },
];
