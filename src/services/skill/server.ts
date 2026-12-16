import { lambdaClient } from '@/libs/trpc/client';

import { InstallSkillParams, SkillService } from './type';

export class ServerSkillService implements SkillService {
  prepareSkillTool = (input: {
    apiName: string;
    args: unknown;
    selectedIds: string[];
    topicId?: string | null;
  }) => lambdaClient.skill.prepareSkillTool.mutate(input);
  decideSkillProposal = (messageId: string, proposalHash: string, approve: boolean) =>
    lambdaClient.skill.decideSkillProposal.mutate({ approve, messageId, proposalHash });
  getTopicSkills = (topicId: string) => lambdaClient.skill.getTopicSkills.query({ topicId });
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
  resolveSkills: SkillService['resolveSkills'] = (identifiers) =>
    lambdaClient.skill.resolveSkills.query({ identifiers });
  searchRegistry: SkillService['searchRegistry'] = (query) =>
    lambdaClient.skill.searchRegistry.query({ query });
  uninstallSkill = async (identifier: string) => {
    await lambdaClient.skill.removeSkill.mutate({ identifier });
  };
  updateSkill: SkillService['updateSkill'] = (params) =>
    lambdaClient.skill.updateSkill.mutate(params);
}
