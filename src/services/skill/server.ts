import { chunk } from 'lodash-es';

import { lambdaClient } from '@/libs/trpc/client';

import { InstallSkillParams, SkillService } from './type';

export class ServerSkillService implements SkillService {
  prepareSkillTool = (input: {
    apiName: string;
    args: unknown;
    parentId?: string | null;
    selectedIds: string[];
    topicId?: string | null;
  }) => lambdaClient.skill.prepareSkillTool.mutate(input);
  decideSkillProposal = (messageId: string, proposalHash: string, approve: boolean) =>
    lambdaClient.skill.decideSkillProposal.mutate({ approve, messageId, proposalHash });
  getTopicSkills = (topicId: string, includeLinked = false) =>
    lambdaClient.skill.getTopicSkills.query({ includeLinked, topicId });
  toggleTopicSkill = (
    topicId: string,
    identifier: string,
    enabled: boolean,
    debugSpanId?: string,
  ) => lambdaClient.skill.toggleTopicSkill.mutate({ debugSpanId, enabled, identifier, topicId });
  getInstalledSkills = () => lambdaClient.skill.getInstalledSkills.query();
  getSkill = (identifier: string) => lambdaClient.skill.getSkill.query({ identifier });
  installSkill = (params: InstallSkillParams) => lambdaClient.skill.installSkill.mutate(params);
  installSkillFromUrl: SkillService['installSkillFromUrl'] = (params) =>
    lambdaClient.skill.installSkillFromUrl.mutate(params);
  resolveSkills: SkillService['resolveSkills'] = async (identifiers) => {
    // Keep each GET below the tRPC URL budget even for 64-character names.
    const batches = chunk([...new Set(identifiers)], 20);
    const results = await Promise.all(
      batches.map((ids) => lambdaClient.skill.resolveSkills.query({ identifiers: ids })),
    );
    return results.flat();
  };
  searchRegistry: SkillService['searchRegistry'] = (query) =>
    lambdaClient.skill.searchRegistry.query({ query });
  setSkillToolLinks: SkillService['setSkillToolLinks'] = (identifier, linkedToolIds) =>
    lambdaClient.skill.setSkillToolLinks.mutate({ identifier, linkedToolIds });
  uninstallSkill = async (identifier: string) => {
    await lambdaClient.skill.removeSkill.mutate({ identifier });
  };
  updateSkill: SkillService['updateSkill'] = (params) =>
    lambdaClient.skill.updateSkill.mutate(params);
}
