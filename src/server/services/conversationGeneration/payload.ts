import { INBOX_GUIDE_SYSTEMROLE, INBOX_SESSION_ID } from '@lobechat/const';
import {
  AgentMemoryProvider,
  ContextEngine,
  HistorySummaryProvider,
  HistoryTruncateProcessor,
  InboxGuideProvider,
  InputTemplateProcessor,
  MessageCleanupProcessor,
  MessageContentProcessor,
  PlaceholderVariablesProcessor,
  SkillInstructionsProvider,
  SystemRoleInjector,
  ToolCallProcessor,
  ToolMessageReorder,
  ToolNameResolver,
  ToolSystemRoleProvider,
  ToolsEngine,
  formatSkillInstructionsBlock,
} from '@lobechat/context-engine';
import type { LobeChatDatabase } from '@lobechat/database';
import { agentMemoryPrompt, historySummaryPrompt, pluginPrompts } from '@lobechat/prompts';
import type {
  ConversationGenerationConfigSnapshot,
  MemoryEntryOrigin,
  OpenAIChatMessage,
  UIChatMessage,
} from '@lobechat/types';
import type { LobeChatPluginManifest } from '@lobehub/chat-plugin-sdk';
import { ModelProvider, findRetiredModelCard } from 'model-bank';

import { serverFeatureFlags } from '@/config/featureFlags';
import { PluginModel } from '@/database/models/plugin';
import { SkillModel } from '@/database/models/skill';
import { getLLMConfig } from '@/envs/llm';
import { partitionMemoryByTrust } from '@/helpers/assistantMemory';
import {
  getListedModelMaxOutputTokens,
  getMessagesAfterHistorySummaryCursor,
} from '@/helpers/contextCompaction';
import { resolveTokenizerHistoryWindow } from '@/helpers/contextMessageTokens';
import { requestedCompletionCap, resolveInputBudgetTokens } from '@/helpers/inputBudget';
import { parseKnowledgeReferences } from '@/helpers/knowledgeReference';
import { loadKnowledgeReferences } from '@/server/services/knowledge/references';
import { appendTopicReferenceBlock } from '@/helpers/topicReference';
import {
  fingerprintAssistantRole,
  hashGenerationDebugValue,
  isGenerationDebugEnabled,
  logGenerationDebugSafe,
} from '@/libs/logger/generationDebug';
import { loadSavedAssistantRole } from '@/server/services/conversationTools';
import { FileService } from '@/server/services/file';
import { getUserSandboxManifests } from '@/server/services/sandbox/profiles/catalog';
import { loadTopicReferenceBlock } from '@/server/services/topicReference/load';
import { composeSystemRole } from '@/services/chat/composeSystemRole';
import { resolveOpenAICompatibleChatRoute } from '@/services/chat/openAICompatibleRoute';
import { buildModelExtendParams, resolveModelSearchConfig } from '@/services/chat/requestShaping';
import { trimMinimaxChatContext } from '@/services/chat/trimMinimaxContext';
import {
  finalizeSkillResults,
  latestUserSkillIds,
  prepareSkillContext,
  selectedSkillMetadata,
  summarizeSkillContext,
} from '@/services/skill/context';
import { enabledSkillToolIds } from '@/services/skill/tools';
import { builtinTools } from '@/tools';
import { RoleIdentifier, conversationToolIds } from '@/tools/conversation';
import { MemoryManifest } from '@/tools/memory';
import { isSandboxToolIdentifier, normalizeBuiltinToolIds } from '@/tools/sandbox/const';
import { SkillLoaderManifest } from '@/tools/skills';
import { WebBrowsingManifest } from '@/tools/web-browsing';

import type { ConversationRuntimeState } from './credentials';
import { resolveConversationInboxSessionId } from './inboxSession';
import { createServerPlaceholderGenerators } from './placeholders';

const WEBAPI_FILES_PREFIX = '/webapi/files/';

const extractKey = (url: string) => {
  const index = url.indexOf(WEBAPI_FILES_PREFIX);
  return index >= 0 ? url.slice(index + WEBAPI_FILES_PREFIX.length) : url;
};

const resolveProxyImageUrls = async (
  messages: UIChatMessage[],
  fileService: FileService,
): Promise<UIChatMessage[]> => {
  return Promise.all(
    messages.map(async (message) => {
      const imageList: any[] | undefined = (message as any).imageList;
      if (!imageList?.some((img) => img.url?.includes(WEBAPI_FILES_PREFIX))) return message;

      const resolvedImageList = await Promise.all(
        imageList.map(async (img) => {
          if (!img.url?.includes(WEBAPI_FILES_PREFIX)) return img;
          try {
            const resolvedUrl = await fileService.getFullFileUrl(extractKey(img.url));
            return { ...img, url: resolvedUrl || img.url };
          } catch {
            return img;
          }
        }),
      );
      return { ...message, imageList: resolvedImageList } as UIChatMessage;
    }),
  );
};

export const buildConversationChatPayload = async ({
  agentMemory,
  config,
  db,
  excludeTopicId,
  generalInstruction,
  groupMemberId,
  historySummary,
  messages,
  profile,
  runtimeState,
  savedSystemRole,
  sessionId,
  userId,
}: {
  agentMemory?: {
    dynamicMemory?: string;
    entryOrigins?: Record<string, MemoryEntryOrigin>;
    fixedMemory?: string;
  };
  config: ConversationGenerationConfigSnapshot;
  db: LobeChatDatabase;
  excludeTopicId?: string | null;
  generalInstruction?: string;
  groupMemberId?: string | null;
  historySummary?: string;
  messages: UIChatMessage[];
  profile?: {
    email?: string | null;
    fullName?: string | null;
    nickname?: string | null;
    username?: string | null;
  };
  runtimeState: ConversationRuntimeState;
  savedSystemRole?: string | null;
  sessionId?: string | null;
  userId: string;
}) => {
  const model = config.model;
  const provider = config.provider;
  const chatConfig = config.chatConfig;
  const pluginIds = normalizeBuiltinToolIds(config.plugins || []);
  const skillModel = new SkillModel(db, userId);
  const requested = config.activatedSkillIds ?? latestUserSkillIds(messages);
  const installed = await new PluginModel(db, userId).query();
  const pluginManifests = installed
    .map((item) => item.manifest)
    .filter(Boolean) as LobeChatPluginManifest[];
  // Sandbox tools come from the user's Sandbox Hub profiles. They go last,
  // where the single static Sandbox manifest used to be, so an existing
  // lobe-sandbox agent builds the same tools and system prompt bytes.
  const sandboxManifests = pluginIds.some((id) => isSandboxToolIdentifier(id))
    ? await getUserSandboxManifests(db, userId)
    : [];
  const activeBuiltins = [
    ...builtinTools.filter((tool) => !isSandboxToolIdentifier(tool.identifier)),
    ...sandboxManifests.map((manifest) => ({
      identifier: manifest.identifier,
      manifest,
      type: 'builtin' as const,
    })),
  ];
  const skillTools = enabledSkillToolIds(
    pluginIds,
    { builtinTools: activeBuiltins, installedPlugins: installed },
    serverFeatureFlags(userId),
  );
  const candidates = excludeTopicId
    ? await skillModel.queryTopicSkills(excludeTopicId, skillTools.length > 0)
    : requested.length || skillTools.length
      ? await skillModel.query()
      : [];
  const available = selectedSkillMetadata(
    excludeTopicId ? undefined : requested,
    candidates,
    skillTools,
  );
  const skillContext = await prepareSkillContext(
    messages,
    available,
    skillModel.resolveSkills,
    groupMemberId,
    (parentId) => loadSavedAssistantRole(db, userId, parentId),
  );
  const { messages: sanitizedMessages, roleDecision, skills } = skillContext;
  const modelCard =
    runtimeState.enabledAiModels?.find(
      (item) => item.id === model && item.providerId === provider,
    ) ?? findRetiredModelCard(model, provider);
  const providerRuntime = runtimeState.runtimeConfig?.[provider];
  const llmConfig = getLLMConfig() as Record<string, any>;
  const searchConfig = resolveModelSearchConfig({
    modelSearchImpl: modelCard?.settings?.searchImpl,
    provider,
    providerBaseURL:
      providerRuntime?.keyVaults?.baseURL ||
      (provider === ModelProvider.Mimo ? llmConfig.MIMO_PROXY_URL : undefined),
    providerHasBuiltinSearch: Boolean(providerRuntime?.settings?.searchMode),
    searchMode: chatConfig?.searchMode,
    useModelBuiltinSearch: chatConfig?.useModelBuiltinSearch,
  });
  const canUseFC = Boolean(modelCard?.abilities?.functionCall);
  const canUseVision = Boolean(modelCard?.abilities?.vision);
  const canUseVideo = Boolean(modelCard?.abilities?.video);
  const builtinManifests = activeBuiltins.map((tool) => tool.manifest as LobeChatPluginManifest);
  const defaultToolIds = [
    ...conversationToolIds,
    SkillLoaderManifest.identifier,
    ...(searchConfig.useApplicationBuiltinSearchTool ? [WebBrowsingManifest.identifier] : []),
    ...(config.enableMemoryTool ? [MemoryManifest.identifier] : []),
  ];
  const toolsEngine = new ToolsEngine({
    defaultToolIds,
    enableChecker: ({ pluginId }) => {
      if (pluginId === RoleIdentifier && roleDecision) return false;
      if (pluginId === SkillLoaderManifest.identifier || conversationToolIds.includes(pluginId))
        return true;
      if (pluginId === WebBrowsingManifest.identifier) {
        return searchConfig.useApplicationBuiltinSearchTool;
      }
      if (pluginId === MemoryManifest.identifier) return Boolean(config.enableMemoryTool);
      return pluginIds.includes(pluginId);
    },
    functionCallChecker: () => canUseFC,
    manifestSchemas: [...pluginManifests, ...builtinManifests],
  });
  const { tools, enabledToolIds } = toolsEngine.generateToolsDetailed({
    model,
    provider,
    toolIds: pluginIds,
  });
  const manifests = [...pluginManifests, ...builtinManifests];
  const toolNameResolver = new ToolNameResolver();
  const fileService = new FileService(db, userId);
  const messagesAfterSummary = getMessagesAfterHistorySummaryCursor(
    sanitizedMessages,
    config.historySummaryLastMessageId,
  );
  const resolvedMessages = await resolveProxyImageUrls(messagesAfterSummary, fileService);
  // Scan the full transcript, including turns already covered by this topic's
  // compaction summary, so a pasted reference still loads after those turns age out.
  const topicReferenceBlock = await loadTopicReferenceBlock({
    db,
    excludeTopicId,
    messages,
    userId,
  });
  // An approval can outlive the browser's config subscription. Group prompts already
  // contain the member's instructions and the supervisor's routing information.
  const approved = roleDecision?.status === 'approved';
  let assistantRole = config.systemRole;
  if (approved && !groupMemberId) {
    if (savedSystemRole !== undefined) assistantRole = savedSystemRole ?? '';
    else if (!sessionId && roleDecision.parentId) {
      const inboxRole = await loadSavedAssistantRole(db, userId, roleDecision.parentId);
      if (inboxRole !== undefined) assistantRole = inboxRole;
    }
  }
  const knowledgeRefs = parseKnowledgeReferences(messages, process.env.APP_URL);
  const userMessage = knowledgeRefs.length
    ? messages.findLast((row) => row.role === 'user')
    : undefined;
  const knowledgeBlock = userMessage?.id
    ? await loadKnowledgeReferences(
        db,
        userId,
        userMessage.id,
        knowledgeRefs,
        groupMemberId ?? undefined,
      )
    : '';
  const systemRole = appendTopicReferenceBlock(
    composeSystemRole(generalInstruction, assistantRole),
    [topicReferenceBlock, knowledgeBlock].filter(Boolean).join('\n\n'),
  );
  const historySummaryRaw = historySummary || config.historySummary || '';
  const agentMemoryBlock =
    chatConfig?.enableAssistantMemory === false
      ? ''
      : agentMemoryPrompt({
          dynamicMemory: agentMemory?.dynamicMemory,
          fixedMemory: agentMemory?.fixedMemory,
        });
  const toolsSystemRoleForOverhead = manifests
    .filter((manifest) => manifest && enabledToolIds?.includes(manifest.identifier))
    .map((manifest) => ({
      apis: (manifest.api || []).map((api) => ({
        desc: api.description,
        name: toolNameResolver.generate(manifest.identifier, api.name, manifest.type),
      })),
      identifier: manifest.identifier,
      name: manifest.identifier,
      systemRole: manifest.systemRole || '',
    }));
  const toolsString =
    (toolsSystemRoleForOverhead.length > 0
      ? pluginPrompts({ tools: toolsSystemRoleForOverhead })
      : '') + (tools?.map((item) => JSON.stringify(item)).join('') || '');
  const skillInstructions = formatSkillInstructionsBlock(skills);
  const requestedMaxTokens = requestedCompletionCap(
    chatConfig?.enableMaxTokens,
    config.agentParams?.max_tokens,
  );
  const historyInputBudget = resolveInputBudgetTokens({
    contextWindowTokens: modelCard?.contextWindowTokens,
    maxOutput: getListedModelMaxOutputTokens(model, provider),
    maxTokens: typeof requestedMaxTokens === 'number' ? requestedMaxTokens : undefined,
  });
  const effectiveHistory = await resolveTokenizerHistoryWindow({
    enableHistoryCount: chatConfig?.enableHistoryCount,
    historyCount: chatConfig?.historyCount,
    inputTemplate: chatConfig?.inputTemplate,
    maxTokens: historyInputBudget || modelCard?.contextWindowTokens,
    messages: resolvedMessages,
    modelId: model,
    overhead: {
      agentMemory: agentMemoryBlock,
      historySummaryRaw,
      skillInstructions,
      systemRole,
      toolsString,
    },
  });
  const pipeline = new ContextEngine({
    pipeline: [
      new HistoryTruncateProcessor({
        enableHistoryCount: effectiveHistory.enableHistoryCount,
        historyCount: effectiveHistory.historyCount,
      }),
      new SystemRoleInjector({ existingSystemRolePolicy: 'prepend', systemRole }),
      new AgentMemoryProvider({
        // Provenance partition (M2): untrusted entries render in a separate
        // marked section; with none, docs pass through byte-identical.
        ...(chatConfig?.enableAssistantMemory === false ? {} : partitionMemoryByTrust(agentMemory)),
        formatAgentMemory: agentMemoryPrompt,
      }),
      new SkillInstructionsProvider(skills),
      new InboxGuideProvider({
        inboxGuideSystemRole: INBOX_GUIDE_SYSTEMROLE,
        inboxSessionId: INBOX_SESSION_ID,
        isWelcomeQuestion: config.isWelcomeQuestion,
        sessionId: resolveConversationInboxSessionId(sessionId),
      }),
      new ToolSystemRoleProvider({
        getToolSystemRoles: (toolIds: string[]) => {
          const toolsSystemRole = manifests
            .filter((manifest) => manifest && toolIds.includes(manifest.identifier))
            .map((manifest) => ({
              apis: (manifest.api || []).map((api) => ({
                desc: api.description,
                name: toolNameResolver.generate(manifest.identifier, api.name, manifest.type),
              })),
              identifier: manifest.identifier,
              name: manifest.identifier,
              systemRole: manifest.systemRole || '',
            }));
          return toolsSystemRole.length > 0 ? pluginPrompts({ tools: toolsSystemRole }) : '';
        },
        isCanUseFC: () => canUseFC,
        model,
        provider,
        tools: enabledToolIds,
      }),
      new HistorySummaryProvider({
        formatHistorySummary: historySummaryPrompt,
        historySummary: historySummary || config.historySummary,
      }),
      new InputTemplateProcessor({ inputTemplate: chatConfig?.inputTemplate }),
      new PlaceholderVariablesProcessor({
        provider,
        variableGenerators: createServerPlaceholderGenerators(profile, config.locale),
      }),
      new MessageContentProcessor({
        fileContext: { enabled: true, includeFileUrl: true },
        isCanUseVideo: () => canUseVideo,
        isCanUseVision: () => canUseVision,
        model,
        provider,
      }),
      new ToolCallProcessor({
        genToolCallingName: toolNameResolver.generate.bind(toolNameResolver),
        isCanUseFC: () => canUseFC,
        model,
        provider,
      }),
      new ToolMessageReorder(),
      new MessageCleanupProcessor(),
    ],
  });

  const processed = await pipeline.process({ messages: resolvedMessages });
  // Match in-tab send: a saved max_tokens number stays in settings, but the
  // provider request omits it while the switch is off.
  const agentParams: Record<string, unknown> = { ...(config.agentParams || {}) };
  if (!chatConfig?.enableMaxTokens) delete agentParams.max_tokens;
  const sentMaxTokens =
    typeof agentParams.max_tokens === 'number' ? agentParams.max_tokens : undefined;

  const oaiMessages = await finalizeSkillResults(
    skillContext,
    processed.messages as OpenAIChatMessage[],
    provider === 'minimax'
      ? (messages) => trimMinimaxChatContext(messages, tools, model, sentMaxTokens)
      : undefined,
  );

  if (approved && isGenerationDebugEnabled()) {
    const loadedRole =
      groupMemberId && roleDecision.parentId
        ? await loadSavedAssistantRole(db, userId, roleDecision.parentId).catch(() => undefined)
        : assistantRole;
    const roleIncluded =
      !!loadedRole &&
      oaiMessages.some(
        (row) =>
          row.role === 'system' &&
          typeof row.content === 'string' &&
          row.content.includes(loadedRole),
      );
    logGenerationDebugSafe('role_context', {
      loadedRoleHash: fingerprintAssistantRole(roleDecision.messageId, loadedRole),
      messageHash: hashGenerationDebugValue(roleDecision.messageId),
      roleIncluded,
      roleToolEnabled: enabledToolIds.includes(RoleIdentifier),
      spanId: config.debugSpanId,
    });
  }

  if (
    (available.length || requested.length || skillContext.loadCount) &&
    isGenerationDebugEnabled()
  ) {
    logGenerationDebugSafe('skill_context', {
      ...summarizeSkillContext(skillContext, oaiMessages),
      spanId: config.debugSpanId,
      topicHash: excludeTopicId ? hashGenerationDebugValue(excludeTopicId) : undefined,
    });
  }

  const extendParams = {
    ...agentParams,
    ...buildModelExtendParams({
      chatConfig,
      model,
      modelExtendParams: modelCard?.settings?.extendParams,
      provider,
    }),
  };
  const openAICompatibleRoute = resolveOpenAICompatibleChatRoute({
    provider,
    providerConfig: providerRuntime?.config,
  });

  return {
    enabledToolIds,
    messages: oaiMessages,
    model,
    payload: {
      ...extendParams,
      ...openAICompatibleRoute,
      enabledSearch: searchConfig.enabledSearch && searchConfig.useModelSearch ? true : undefined,
      messages: oaiMessages,
      model,
      provider,
      tools,
    },
    tools,
  };
};
