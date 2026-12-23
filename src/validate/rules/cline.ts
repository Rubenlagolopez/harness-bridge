import { cite, isObject, maxLength, required, skillName, type FileRule, type Rule } from '../schema.js';

const doc = cite('cline.md');

const strings = (line: number): Rule => doc.map(line, doc.string(line));

const mcpServer: Rule = doc.object(
  207,
  { disabled: doc.boolean(217), autoApprove: doc.strings(218) },
  {
    variantOf: (server) => ('url' in server ? 'remote' : 'local'),
    variants: {
      local: doc.object(211, { command: required(doc.string(211)), args: doc.strings(212), env: strings(213) }),
      remote: doc.object(
        215,
        { type: doc.oneOf(214, ['streamableHttp', 'sse']), url: required(doc.string(215)), headers: strings(216) },
        {
          checks: [
            doc.check(214, 'info', "is read as the old SSE transport without a 'type'", (server) => isObject(server) && 'type' in server),
          ],
        },
      ),
    },
  },
);

export const clineFiles: FileRule[] = [
  {
    // Cline has no project file for servers, so a conversion writes a snippet to copy from.
    paths: ['.cline/data/settings/cline_mcp_settings.json', 'harness-bridge-out/cline/cline_mcp_settings.snippet.json'],
    format: 'jsonc',
    rule: doc.object(207, { mcpServers: required(doc.map(207, mcpServer)) }),
  },
  { paths: ['.cline/rules/**/*.md', '.clinerules/*.md'], format: 'frontmatter', rule: doc.object(75, { paths: doc.strings(79) }), frontmatterOptional: true },
  {
    paths: ['.cline/skills/**/SKILL.md', '.clinerules/skills/**/SKILL.md'],
    format: 'frontmatter',
    rule: doc.object(116, {
      name: required(skillName(doc, 120)),
      description: required(doc.string(121, { checks: [maxLength(doc, 121, 1024)] })),
    }),
  },
];
