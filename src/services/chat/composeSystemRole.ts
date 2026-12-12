import { OPERATIONAL_SYSTEM_RULES } from '@lobechat/prompts';

export const composeSystemRole = (
  generalInstruction?: string,
  assistantRole?: string,
): string => {
  const sections = [OPERATIONAL_SYSTEM_RULES, generalInstruction, assistantRole]
    .map((section) => section?.trim())
    .filter((section): section is string => section !== undefined && section !== '');

  return sections.join('\n\n');
};
