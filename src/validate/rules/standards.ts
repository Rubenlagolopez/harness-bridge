import { cite, maxLength, required, skillName, type FileRule, type Rule } from '../schema.js';

const doc = cite('standards.md');

/** Optional fields of the Agent Skills standard. */
export const optionalSkillKeys: Record<string, Rule> = {
  license: doc.string(119),
  compatibility: doc.string(120, { checks: [maxLength(doc, 120, 500)] }),
  metadata: doc.openObject(121),
  // A space-separated string in the standard; several tools write a list.
  'allowed-tools': doc.stringOrList(122),
};

export const agentsMdFiles: FileRule[] = [
  {
    paths: ['.agents/skills/**/SKILL.md'],
    format: 'frontmatter',
    rule: doc.object(107, {
      name: required(skillName(doc, 117)),
      description: required(doc.string(118, { checks: [maxLength(doc, 118, 1024)] })),
      ...optionalSkillKeys,
    }),
  },
];
