import {
  InstalledSkillItem,
  RemoteSkillSourceType,
  SkillRecord,
  SkillRegistryResult,
  SkillSourceType,
} from '@lobechat/types';

export interface InstallSkillParams {
  description?: string;
  identifier?: string;
  instructions: string;
  name?: string;
  sourceRef?: string;
  sourceType: Exclude<SkillSourceType, 'chat'>;
  sourceUrl?: string;
}

export interface UpdateSkillParams {
  description: string;
  identifier: string;
  instructions: string;
}

export interface SkillService {
  getInstalledSkills: () => Promise<InstalledSkillItem[]>;
  getSkill: (identifier: string) => Promise<SkillRecord | undefined>;
  installSkill: (params: InstallSkillParams) => Promise<string>;
  installSkillFromUrl: (params: {
    authorization?: string;
    expectedIdentifier?: string;
    sourceRef?: string;
    sourceType: RemoteSkillSourceType;
    sourceUrl: string;
  }) => Promise<string>;
  resolveSkills: (
    identifiers: string[],
  ) => Promise<
    Pick<SkillRecord, 'contentHash' | 'description' | 'identifier' | 'instructions' | 'name'>[]
  >;
  searchRegistry: (query?: string) => Promise<SkillRegistryResult>;
  setSkillToolLinks: (identifier: string, linkedToolIds: string[]) => Promise<void>;
  uninstallSkill: (identifier: string) => Promise<void>;
  updateSkill: (params: UpdateSkillParams) => Promise<void>;
}
