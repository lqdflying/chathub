import type { BuiltinToolManifest } from '@lobechat/types';

export const SkillLoaderApiName = 'load_skill';
export const SkillCreateApiName = 'create_skill';
export const SkillUpdateApiName = 'update_skill';

const name = { description: 'Skill identifier in lowercase hyphenated form.', type: 'string' };
const fields = {
  description: { description: 'When to use this skill.', type: 'string' },
  instructions: {
    description: 'Complete Markdown instructions without frontmatter.',
    type: 'string',
  },
  name,
};

export const SkillLoaderManifest: BuiltinToolManifest = {
  api: [
    {
      description:
        'Read the full instructions of a skill listed in available_skills for this turn.',
      name: SkillLoaderApiName,
      parameters: {
        additionalProperties: false,
        properties: { name },
        required: ['name'],
        type: 'object',
      },
    },
    {
      description:
        'Propose a new skill for the user to approve. Cannot overwrite an existing skill.',
      name: SkillCreateApiName,
      parameters: {
        additionalProperties: false,
        properties: fields,
        required: ['name', 'description', 'instructions'],
        type: 'object',
      },
    },
    {
      description: 'Propose changes to a listed skill for approval. Omit unchanged fields.',
      name: SkillUpdateApiName,
      parameters: {
        additionalProperties: false,
        properties: fields,
        required: ['name'],
        type: 'object',
      },
    },
  ],
  identifier: 'lobe-skill-loader',
  meta: {
    avatar: '✨',
    title: 'Skills',
  },
  systemRole:
    'Check the available_skills list each turn. When a description matches the request, call load_skill with that name before answering, unless its instructions are already in activated_skills. Never guess unlisted skills. Only propose creating or editing skills when requested by the user. Read a skill before rewriting its instructions. A proposal is pending until the user approves it in the conversation.',
  type: 'builtin',
};
