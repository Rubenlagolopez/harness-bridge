import { cite, each, maxLength, required, skillName, type FileRule, type Rule } from '../schema.js';

const doc = cite('zed.md');

const strings = (line: number): Rule => doc.map(line, doc.string(line));
const DECISIONS = ['confirm', 'allow', 'deny'];

const patterns = (line: number): Rule =>
  doc.list(line, doc.object(316, { pattern: required(doc.string(316)), case_sensitive: doc.boolean(316) }));
const toolPermissions: Rule = doc.object(290, {
  default: doc.oneOf(314, DECISIONS),
  tools: doc.map(
    315,
    doc.object(315, {
      default: doc.oneOf(315, DECISIONS),
      always_allow: patterns(316),
      always_deny: patterns(317),
      always_confirm: patterns(318),
    }),
  ),
});

const toolSwitches = (line: number): Rule => doc.map(line, doc.boolean(line));
const profile: Rule = doc.object(152, {
  name: doc.string(157),
  tools: toolSwitches(158),
  enable_all_context_servers: doc.boolean(159),
  context_servers: doc.map(160, doc.object(160, { tools: toolSwitches(160) })),
  default_model: doc.object(161, { provider: doc.string(161), model: doc.string(161) }, { unknownKeys: 'info' }),
});

const contextServer: Rule = doc.object(224, {
  command: doc.string(228),
  args: doc.strings(229),
  env: strings(230),
  url: doc.string(231),
  headers: strings(232),
  settings: doc.openObject(233),
  enabled: doc.boolean(234),
  timeout: doc.number(235, { checks: [doc.check(235, 'warn', 'is capped at 600 seconds', (n) => typeof n === 'number' && n <= 600)] }),
});

const settings: Rule = doc.object(
  289,
  {
    context_servers: doc.map(220, contextServer),
    context_server_timeout: doc.number(237),
    agent_servers: doc.map(324, doc.openObject(324)),
    agent: doc.object(
      324,
      {
        enabled: doc.boolean(324),
        profiles: doc.map(152, profile),
        default_profile: doc.string(152),
        tool_permissions: toolPermissions,
        single_file_review: doc.boolean(324),
        ...each(
          ['subagent_model', 'model_parameters', 'auto_compact', 'compaction_model', 'commit_message_model', 'thread_summary_model', 'inline_assistant_model', 'commit_message_instructions', 'inline_alternatives', 'skills'],
          doc.any(324),
        ),
      },
      { unknownKeys: 'info' },
    ),
  },
  // The rest of the file configures the editor, not the agent.
  { unknownKeys: 'ignore' },
);

export const zedFiles: FileRule[] = [
  { paths: ['.zed/settings.json', '.config/zed/settings.json'], format: 'jsonc', rule: settings },
  {
    // Skills that are nested deeper are not found (line 81).
    paths: ['.agents/skills/*/SKILL.md'],
    format: 'frontmatter',
    rule: doc.object(87, {
      name: required(skillName(doc, 91, 'error')),
      description: required(doc.string(92, { checks: [maxLength(doc, 92, 1024)] })),
      'disable-model-invocation': doc.boolean(93),
      // Not supported yet, but part of the standard that Zed follows.
      ...each(['license', 'compatibility'], doc.string(95)),
      metadata: doc.openObject(95),
      'allowed-tools': doc.stringOrList(95),
    }),
  },
];
