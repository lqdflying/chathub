import type {
  ChangeQueuedMessageInput,
  MessageQueueScope,
  SendMessageParams,
} from '@lobechat/types';
import { nanoid } from '@lobechat/utils';
import { TRPCClientError } from '@trpc/client';
import { t } from 'i18next';
import type { StateCreator } from 'zustand/vanilla';

import { message } from '@/components/AntdStaticMethods';
import { buildDurableConversationConfig } from '@/helpers/durableConversationGeneration';
import { getDurableImageGenerationSnapshot } from '@/helpers/durableImageGenerationSnapshot';
import { createGenerationDebugSpanId } from '@/libs/logger/generationDebugClient';
import { mutateAccountSWR } from '@/libs/swr';
import { conversationGenerationService } from '@/services/conversationGeneration';
import { captureAccountMutationSnapshot, isAccountMutationCurrent } from '@/store/accountMutation';
import { getAgentStoreState } from '@/store/agent';
import { agentChatConfigSelectors, agentSelectors } from '@/store/agent/slices/chat';
import { aiProviderSelectors, getAiInfraStoreState } from '@/store/aiInfra';
import type { ChatStore } from '@/store/chat/store';
import {
  laneScopedClearKey,
  resolveConversationClearGeneration,
} from '@/store/chat/utils/conversationClearGeneration';
import { currentQueueTarget, messageQueueKey } from '@/store/chat/utils/messageQueue';
import { globalHelpers } from '@/store/global/helpers';
import { draftNotebookScope } from '@/store/knowledgeBase/selection';
import { useUserStore } from '@/store/user';

export interface MessageQueueAction {
  changeQueuedMessage: (input: ChangeQueuedMessageInput) => Promise<boolean>;
  queueMessage: (
    input: Pick<SendMessageParams, 'activatedSkillIds' | 'files' | 'message'> & {
      operationId: string;
    },
  ) => Promise<boolean>;
}

const refreshQueue = (account: string, scope: MessageQueueScope) =>
  mutateAccountSWR(messageQueueKey(account, scope)).catch(console.error);

const showError = (error: unknown) => {
  const code = error instanceof TRPCClientError ? error.data?.code : undefined;
  const key =
    code === 'PRECONDITION_FAILED' ? 'unavailable' : code === 'CONFLICT' ? 'changed' : 'failed';
  message.error(t(`input.queue.${key}`, { ns: 'chat' }));
};

export const messageQueue: StateCreator<
  ChatStore,
  [['zustand/devtools', never]],
  [],
  MessageQueueAction
> = (set, get) => ({
  changeQueuedMessage: async (input) => {
    const account = captureAccountMutationSnapshot(useUserStore.getState());
    if (!account) return false;
    try {
      await conversationGenerationService.changeQueuedMessage(input);
      if (!isAccountMutationCurrent(useUserStore.getState(), account)) return false;
      if (input.change.type === 'sendNow') {
        const { sessionId, threadId, topicId } = input;
        void get().syncActiveConversationGenerations().catch(console.error);
        void get()
          .refreshMessages({
            clearGeneration: resolveConversationClearGeneration(
              get(),
              sessionId,
              topicId,
              threadId,
            ),
            generation: get().conversationNavigationGeneration,
            sessionId,
            threadId,
            topicId,
          })
          .catch(console.error);
      }
      return true;
    } catch (error) {
      if (isAccountMutationCurrent(useUserStore.getState(), account)) showError(error);
      return false;
    } finally {
      await refreshQueue(account.scope, input);
    }
  },

  queueMessage: async ({ activatedSkillIds, files, message: content, operationId }) => {
    const account = captureAccountMutationSnapshot(useUserStore.getState());
    const target = currentQueueTarget(get());
    if (!account || target?.operationId !== operationId || target.userScope !== account.scope)
      return false;
    const { sessionId, threadId, topicId } = target;
    const scope = { sessionId, threadId, topicId };
    const key = laneScopedClearKey(sessionId, topicId, threadId);
    if (get().queueSubmissions[key]) return false;
    const agent = getAgentStoreState();
    const agentConfig = agentSelectors.currentAgentConfig(agent);
    const { model, provider } = agentConfig;
    if (!model || !provider) return false;
    const chatConfig = agentChatConfigSelectors.currentChatConfig(agent);
    const config = buildDurableConversationConfig({
      activatedSkillIds,
      agentConfig: { ...agentConfig, model, provider },
      chatConfig,
      enableMemoryTool: chatConfig.enableAssistantMemory !== false,
      fetchOnClient: aiProviderSelectors.isProviderFetchOnClient(provider)(getAiInfraStoreState()),
      imageGeneration: getDurableImageGenerationSnapshot(agentConfig.plugins),
      locale: globalHelpers.getCurrentLanguage(),
      ragQuery: get().internal_shouldUseRAG() ? content : undefined,
      systemRole: agentSelectors.currentAgentSystemRole(agent),
    });
    const id = nanoid(24);
    set((s) => ({ queueSubmissions: { ...s.queueSubmissions, [key]: id } }));
    try {
      await conversationGenerationService.queueMessage({
        ...scope,
        config: {
          ...config,
          debugSpanId: createGenerationDebugSpanId(),
          knowledge: !topicId
            ? draftNotebookScope(account.scope, sessionId, agent.agentMap[sessionId])
            : undefined,
        },
        content,
        fileIds: files?.map((file) => file.id) ?? [],
        id,
        operationId,
      });
    } catch (error) {
      if (!isAccountMutationCurrent(useUserStore.getState(), account)) return false;
      if (error instanceof TRPCClientError && error.data?.code) {
        showError(error);
        return false;
      }
      // A lost acknowledgement can race the worker consuming this exact draft.
      const queued = await conversationGenerationService.listQueuedMessages(scope).catch(() => []);
      if (!isAccountMutationCurrent(useUserStore.getState(), account)) return false;
      if (!queued.some((item) => item.id === id)) {
        const sent = await conversationGenerationService
          .getOperationByIdempotencyKey(`chat-queue:${id}`)
          .catch(() => undefined);
        if (!sent) {
          if (isAccountMutationCurrent(useUserStore.getState(), account)) showError(error);
          return false;
        }
      }
    } finally {
      set((s) => {
        if (s.queueSubmissions[key] !== id) return s;
        const queueSubmissions = { ...s.queueSubmissions };
        delete queueSubmissions[key];
        return { queueSubmissions };
      });
      void refreshQueue(account.scope, scope);
    }
    return isAccountMutationCurrent(useUserStore.getState(), account);
  },
});
