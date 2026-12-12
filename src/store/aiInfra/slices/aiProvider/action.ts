import { getModelPropertyWithFallback } from '@lobechat/model-runtime';
import { uniqBy } from 'lodash-es';
import {
  AIImageModelCard,
  EnabledAiModel,
  LobeDefaultAiModelListItem,
  ModelAbilities,
  ModelProvider,
} from 'model-bank';
import { useEffect } from 'react';
import { SWRResponse } from 'swr';
import { StateCreator } from 'zustand/vanilla';

import { mutateAccountSWR, mutateAccountSWRByPredicate, useClientDataSWR } from '@/libs/swr';
import { aiProviderService } from '@/services/aiProvider';
import {
  captureAccountMutationSnapshot,
  isAccountMutationCurrent,
} from '@/store/accountMutation';
import type { AccountMutationSnapshot } from '@/store/accountMutation';
import { AiInfraStore } from '@/store/aiInfra/store';
import { useServerConfigStore } from '@/store/serverConfig';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';
import {
  AiProviderDetailItem,
  AiProviderListItem,
  AiProviderRuntimeState,
  AiProviderSortMap,
  AiProviderSourceEnum,
  CreateAiProviderParams,
  EnabledProvider,
  EnabledProviderWithModels,
  UpdateAiProviderConfigParams,
  UpdateAiProviderParams,
} from '@/types/aiProvider';
import { ModelProviderCard } from '@/types/llm';
import { ProviderConfig } from '@/types/user/settings';

export const getGuestEnabledProviders = (
  providers: ModelProviderCard[],
  aiProvider: Record<string, ProviderConfig>,
): EnabledProvider[] =>
  providers
    .filter(
      (provider) =>
        (provider.id === ModelProvider.OpenAIImage
          ? aiProvider[ModelProvider.OpenAIImage]?.enabled
          : provider.enabled) === true,
    )
    .map((item) => ({ id: item.id, name: item.name, source: AiProviderSourceEnum.Builtin }));

/**
 * Get models by provider ID and type, with proper formatting and deduplication
 */
export const getModelListByType = async (
  enabledAiModels: EnabledAiModel[],
  providerId: string,
  type: string,
) => {
  const filteredModels = enabledAiModels.filter(
    (model) => model.providerId === providerId && model.type === type,
  );

  const models = await Promise.all(
    filteredModels.map(async (model) => ({
      abilities: (model.abilities || {}) as ModelAbilities,
      contextWindowTokens: model.contextWindowTokens,
      displayName: model.displayName ?? '',
      id: model.id,
      ...(model.type === 'image' && {
        parameters:
          (model as AIImageModelCard).parameters ||
          (await getModelPropertyWithFallback(model.id, 'parameters')),
      }),
    })),
  );

  return uniqBy(models, 'id');
};

/**
 * Build provider model lists with proper async handling
 */
const buildProviderModelLists = async (
  providers: EnabledProvider[],
  enabledAiModels: EnabledAiModel[],
  type: 'chat' | 'image',
) => {
  return Promise.all(
    providers.map(async (provider) => ({
      ...provider,
      children: await getModelListByType(enabledAiModels, provider.id, type),
      name: provider.name || provider.id,
    })),
  );
};

enum AiProviderSwrKey {
  fetchAiProviderItem = 'FETCH_AI_PROVIDER_ITEM',
  fetchAiProviderList = 'FETCH_AI_PROVIDER',
  fetchAiProviderRuntimeState = 'FETCH_AI_PROVIDER_RUNTIME_STATE',
}

type AiProviderRuntimeStateWithBuiltinModels = AiProviderRuntimeState & {
  builtinAiModelList: LobeDefaultAiModelListItem[];
  enabledChatModelList?: EnabledProviderWithModels[];
  enabledImageModelList?: EnabledProviderWithModels[];
};

interface AiProviderMutationCheckpoint {
  accountMutationSnapshot: AccountMutationSnapshot;
  providerTarget: string;
  scopeGeneration: number;
}

interface AiProviderLoadingOperations {
  accountMutationSnapshot: AccountMutationSnapshot;
  operationIds: Set<symbol>;
  scopeGeneration: number;
  wasLoading: boolean;
}

const aiProviderLoadingOperations = new Map<string, AiProviderLoadingOperations>();
const aiProviderConfigLoadingOperations = new Map<string, AiProviderLoadingOperations>();

const captureAiProviderMutationCheckpoint = (
  get: () => AiInfraStore,
  providerTarget: string,
): AiProviderMutationCheckpoint | undefined => {
  const accountMutationSnapshot = captureAccountMutationSnapshot(useUserStore.getState());
  if (!accountMutationSnapshot || !providerTarget) return;

  return {
    accountMutationSnapshot,
    providerTarget,
    scopeGeneration: get().scopeGeneration,
  };
};

const isAiProviderMutationCurrent = (
  get: () => AiInfraStore,
  checkpoint: AiProviderMutationCheckpoint,
): boolean =>
  isAccountMutationCurrent(useUserStore.getState(), checkpoint.accountMutationSnapshot) &&
  get().scopeGeneration === checkpoint.scopeGeneration;

const isSameAccountMutationSnapshot = (
  firstSnapshot: AccountMutationSnapshot,
  secondSnapshot: AccountMutationSnapshot,
): boolean =>
  firstSnapshot.scope === secondSnapshot.scope &&
  firstSnapshot.ownershipInvalidationGeneration ===
    secondSnapshot.ownershipInvalidationGeneration;

const beginAiProviderLoading = (
  get: () => AiInfraStore,
  checkpoint: AiProviderMutationCheckpoint,
  operationsByProvider: Map<string, AiProviderLoadingOperations>,
  loadingIds: string[],
  setLoading: (id: string, loading: boolean) => void,
): symbol => {
  const operationId = Symbol(checkpoint.providerTarget);
  const existingOperations = operationsByProvider.get(checkpoint.providerTarget);

  if (
    existingOperations?.scopeGeneration === checkpoint.scopeGeneration &&
    isSameAccountMutationSnapshot(
      existingOperations.accountMutationSnapshot,
      checkpoint.accountMutationSnapshot,
    )
  ) {
    existingOperations.operationIds.add(operationId);
    return operationId;
  }

  operationsByProvider.set(checkpoint.providerTarget, {
    accountMutationSnapshot: checkpoint.accountMutationSnapshot,
    operationIds: new Set([operationId]),
    scopeGeneration: checkpoint.scopeGeneration,
    wasLoading: loadingIds.includes(checkpoint.providerTarget),
  });
  setLoading(checkpoint.providerTarget, true);

  return operationId;
};

const finalizeAiProviderLoading = (
  get: () => AiInfraStore,
  checkpoint: AiProviderMutationCheckpoint,
  operationId: symbol,
  operationsByProvider: Map<string, AiProviderLoadingOperations>,
  setLoading: (id: string, loading: boolean) => void,
): void => {
  const operations = operationsByProvider.get(checkpoint.providerTarget);
  if (
    !operations ||
    operations.scopeGeneration !== checkpoint.scopeGeneration ||
    !isSameAccountMutationSnapshot(
      operations.accountMutationSnapshot,
      checkpoint.accountMutationSnapshot,
    ) ||
    !operations.operationIds.delete(operationId)
  )
    return;

  if (operations.operationIds.size > 0) return;

  operationsByProvider.delete(checkpoint.providerTarget);
  if (!isAiProviderMutationCurrent(get, checkpoint)) return;

  setLoading(checkpoint.providerTarget, operations.wasLoading);
};

const isRequestedScopeCurrent = (requestedScope: string | undefined): boolean => {
  const userState = useUserStore.getState();

  return (
    authSelectors.currentUserScope(userState) === requestedScope &&
    !authSelectors.hasActiveUserStateOwnerMismatch(userState)
  );
};

export interface AiProviderAction {
  createNewAiProvider: (params: CreateAiProviderParams) => Promise<void>;
  deleteAiProvider: (id: string) => Promise<void>;
  internal_toggleAiProviderConfigUpdating: (id: string, loading: boolean) => void;
  internal_toggleAiProviderLoading: (id: string, loading: boolean) => void;
  refreshAiProviderDetail: (providerId?: string) => Promise<void>;
  refreshAiProviderList: () => Promise<void>;
  refreshAiProviderRuntimeState: () => Promise<void>;
  removeAiProvider: (id: string) => Promise<void>;
  toggleProviderEnabled: (id: string, enabled: boolean) => Promise<void>;
  updateAiProvider: (id: string, value: UpdateAiProviderParams) => Promise<void>;
  updateAiProviderConfig: (id: string, value: UpdateAiProviderConfigParams) => Promise<void>;
  updateAiProviderSort: (items: AiProviderSortMap[]) => Promise<void>;
  updateOpenAICodexConnected: (connected: boolean) => void;
  updateXaiOAuthConnected: (connected: boolean) => void;

  useFetchAiProviderItem: (id: string) => SWRResponse<AiProviderDetailItem | undefined>;
  useFetchAiProviderList: (params?: {
    enabled?: boolean;
    suspense?: boolean;
  }) => SWRResponse<AiProviderListItem[]>;
  /**
   * fetch provider keyVaults and user enabled model list
   * @param isLoginOnInit
   */
  useFetchAiProviderRuntimeState: (
    isLoginOnInit: boolean | undefined,
    userScope: string | undefined,
  ) => SWRResponse<AiProviderRuntimeStateWithBuiltinModels | undefined>;
}

export const createAiProviderSlice: StateCreator<
  AiInfraStore,
  [['zustand/devtools', never]],
  [],
  AiProviderAction
> = (set, get) => ({
  createNewAiProvider: async (params) => {
    const checkpoint = captureAiProviderMutationCheckpoint(get, params.id);
    if (!checkpoint || !isAiProviderMutationCurrent(get, checkpoint)) return;

    await aiProviderService.createAiProvider({ ...params, source: AiProviderSourceEnum.Custom });
    if (!isAiProviderMutationCurrent(get, checkpoint)) return;

    await get().refreshAiProviderList();
    if (!isAiProviderMutationCurrent(get, checkpoint)) return;
  },
  deleteAiProvider: async (id: string) => {
    const checkpoint = captureAiProviderMutationCheckpoint(get, id);
    if (!checkpoint || !isAiProviderMutationCurrent(get, checkpoint)) return;

    await aiProviderService.deleteAiProvider(id);
    if (!isAiProviderMutationCurrent(get, checkpoint)) return;

    await get().refreshAiProviderList();
    if (!isAiProviderMutationCurrent(get, checkpoint)) return;
  },
  internal_toggleAiProviderConfigUpdating: (id, loading) => {
    set(
      (state) => {
        if (loading) {
          if (state.aiProviderConfigUpdatingIds.includes(id)) return state;

          return { aiProviderConfigUpdatingIds: [...state.aiProviderConfigUpdatingIds, id] };
        }

        return {
          aiProviderConfigUpdatingIds: state.aiProviderConfigUpdatingIds.filter((i) => i !== id),
        };
      },
      false,
      'toggleAiProviderLoading',
    );
  },
  internal_toggleAiProviderLoading: (id, loading) => {
    set(
      (state) => {
        if (loading) {
          if (state.aiProviderLoadingIds.includes(id)) return state;

          return { aiProviderLoadingIds: [...state.aiProviderLoadingIds, id] };
        }

        return { aiProviderLoadingIds: state.aiProviderLoadingIds.filter((i) => i !== id) };
      },
      false,
      'toggleAiProviderLoading',
    );
  },
  refreshAiProviderDetail: async (providerId) => {
    const targetProviderId = providerId ?? get().activeAiProvider;
    if (!targetProviderId) return;
    const checkpoint = captureAiProviderMutationCheckpoint(get, targetProviderId);
    if (!checkpoint || !isAiProviderMutationCurrent(get, checkpoint)) return;

    await mutateAccountSWR([
      AiProviderSwrKey.fetchAiProviderItem,
      checkpoint.accountMutationSnapshot.scope,
      targetProviderId,
    ]);
    if (!isAiProviderMutationCurrent(get, checkpoint)) return;

    await get().refreshAiProviderRuntimeState();
    if (!isAiProviderMutationCurrent(get, checkpoint)) return;
  },
  refreshAiProviderList: async () => {
    const checkpoint = captureAiProviderMutationCheckpoint(get, 'provider-list');
    if (!checkpoint || !isAiProviderMutationCurrent(get, checkpoint)) return;

    await mutateAccountSWR([
      AiProviderSwrKey.fetchAiProviderList,
      checkpoint.accountMutationSnapshot.scope,
    ]);
    if (!isAiProviderMutationCurrent(get, checkpoint)) return;

    await get().refreshAiProviderRuntimeState();
    if (!isAiProviderMutationCurrent(get, checkpoint)) return;
  },
  refreshAiProviderRuntimeState: async () => {
    const userState = useUserStore.getState();
    const userScope = authSelectors.currentUserScope(userState);
    if (!userScope || authSelectors.hasActiveUserStateOwnerMismatch(userState)) return;

    if (get().runtimeStateInitializationFailure?.scope === userScope) {
      set(
        { runtimeStateInitializationFailure: undefined },
        false,
        'refreshAiProviderRuntimeState/start',
      );
    }

    await mutateAccountSWRByPredicate(
      userScope,
      (key) => key[0] === AiProviderSwrKey.fetchAiProviderRuntimeState,
    );
  },
  removeAiProvider: async (id) => {
    const checkpoint = captureAiProviderMutationCheckpoint(get, id);
    if (!checkpoint || !isAiProviderMutationCurrent(get, checkpoint)) return;

    await aiProviderService.deleteAiProvider(id);
    if (!isAiProviderMutationCurrent(get, checkpoint)) return;

    await get().refreshAiProviderList();
    if (!isAiProviderMutationCurrent(get, checkpoint)) return;
  },

  toggleProviderEnabled: async (id: string, enabled: boolean) => {
    const checkpoint = captureAiProviderMutationCheckpoint(get, id);
    if (!checkpoint || !isAiProviderMutationCurrent(get, checkpoint)) return;
    const loadingOperationId = beginAiProviderLoading(
      get,
      checkpoint,
      aiProviderLoadingOperations,
      get().aiProviderLoadingIds,
      get().internal_toggleAiProviderLoading,
    );

    try {
      if (!isAiProviderMutationCurrent(get, checkpoint)) return;
      await aiProviderService.toggleProviderEnabled(id, enabled);
      if (!isAiProviderMutationCurrent(get, checkpoint)) return;

      await get().refreshAiProviderList();
      if (!isAiProviderMutationCurrent(get, checkpoint)) return;
    } finally {
      finalizeAiProviderLoading(
        get,
        checkpoint,
        loadingOperationId,
        aiProviderLoadingOperations,
        get().internal_toggleAiProviderLoading,
      );
    }
  },

  updateAiProvider: async (id, value) => {
    const checkpoint = captureAiProviderMutationCheckpoint(get, id);
    if (!checkpoint || !isAiProviderMutationCurrent(get, checkpoint)) return;
    const loadingOperationId = beginAiProviderLoading(
      get,
      checkpoint,
      aiProviderLoadingOperations,
      get().aiProviderLoadingIds,
      get().internal_toggleAiProviderLoading,
    );

    try {
      if (!isAiProviderMutationCurrent(get, checkpoint)) return;
      await aiProviderService.updateAiProvider(id, value);
      if (!isAiProviderMutationCurrent(get, checkpoint)) return;

      await get().refreshAiProviderList();
      if (!isAiProviderMutationCurrent(get, checkpoint)) return;

      await get().refreshAiProviderDetail(id);
      if (!isAiProviderMutationCurrent(get, checkpoint)) return;
    } finally {
      finalizeAiProviderLoading(
        get,
        checkpoint,
        loadingOperationId,
        aiProviderLoadingOperations,
        get().internal_toggleAiProviderLoading,
      );
    }
  },

  updateAiProviderConfig: async (id, value) => {
    const checkpoint = captureAiProviderMutationCheckpoint(get, id);
    if (!checkpoint || !isAiProviderMutationCurrent(get, checkpoint)) return;
    const loadingOperationId = beginAiProviderLoading(
      get,
      checkpoint,
      aiProviderConfigLoadingOperations,
      get().aiProviderConfigUpdatingIds,
      get().internal_toggleAiProviderConfigUpdating,
    );

    try {
      if (!isAiProviderMutationCurrent(get, checkpoint)) return;
      await aiProviderService.updateAiProviderConfig(id, value);
      if (!isAiProviderMutationCurrent(get, checkpoint)) return;

      await get().refreshAiProviderDetail(id);
      if (!isAiProviderMutationCurrent(get, checkpoint)) return;
    } finally {
      finalizeAiProviderLoading(
        get,
        checkpoint,
        loadingOperationId,
        aiProviderConfigLoadingOperations,
        get().internal_toggleAiProviderConfigUpdating,
      );
    }
  },

  updateAiProviderSort: async (items) => {
    const providerTarget = items.map(({ id }) => id).join(',');
    const checkpoint = captureAiProviderMutationCheckpoint(get, providerTarget);
    if (!checkpoint || !isAiProviderMutationCurrent(get, checkpoint)) return;

    await aiProviderService.updateAiProviderOrder(items);
    if (!isAiProviderMutationCurrent(get, checkpoint)) return;

    await get().refreshAiProviderList();
    if (!isAiProviderMutationCurrent(get, checkpoint)) return;
  },

  updateOpenAICodexConnected: (connected) => {
    set({ openaiCodexConnected: connected }, false, 'updateOpenAICodexConnected');
  },

  updateXaiOAuthConnected: (connected) => {
    set({ xaiOAuthConnected: connected }, false, 'updateXaiOAuthConnected');
  },

  useFetchAiProviderItem: (id) => {
    const requestedScope = useUserStore(authSelectors.currentUserScope);
    const hasOwnerMismatch = useUserStore(authSelectors.hasActiveUserStateOwnerMismatch);

    return useClientDataSWR<AiProviderDetailItem | undefined>(
      requestedScope && !hasOwnerMismatch
        ? [AiProviderSwrKey.fetchAiProviderItem, requestedScope, id]
        : null,
      () => aiProviderService.getAiProviderById(id),
      {
        onSuccess: (data) => {
          if (!data) return;
          if (!isRequestedScopeCurrent(requestedScope)) return;

          set({ activeAiProvider: id, aiProviderDetail: data }, false, 'useFetchAiProviderItem');
        },
      },
    );
  },
  useFetchAiProviderList: (opts) => {
    const requestedScope = useUserStore(authSelectors.currentUserScope);
    const hasOwnerMismatch = useUserStore(authSelectors.hasActiveUserStateOwnerMismatch);

    return useClientDataSWR<AiProviderListItem[]>(
      opts?.enabled === false || !requestedScope || hasOwnerMismatch
        ? null
        : [AiProviderSwrKey.fetchAiProviderList, requestedScope],
      () => aiProviderService.getAiProviderList(),
      {
        fallbackData: [],
        onSuccess: (data) => {
          if (!isRequestedScopeCurrent(requestedScope)) return;

          if (!get().initAiProviderList) {
            set(
              { aiProviderList: data, initAiProviderList: true },
              false,
              'useFetchAiProviderList/init',
            );
            return;
          }

          set({ aiProviderList: data }, false, 'useFetchAiProviderList/refresh');
        },
      },
    );
  },

  useFetchAiProviderRuntimeState: (isLogin, userScope) => {
    const isAuthLoaded = authSelectors.isLoaded(useUserStore.getState());
    const hasOwnerMismatch = useUserStore(authSelectors.hasActiveUserStateOwnerMismatch);
    const openAIImageEnabled = useServerConfigStore(
      (state) => state.serverConfig.aiProvider?.openaiimage?.enabled === true,
    );
    const requestedScope = isLogin ? userScope : 'guest';
    useEffect(() => {
      if (get().runtimeStateRequestScope === requestedScope) return;

      set(
        {
          activeAiProvider: undefined,
          activeProviderModelList: [],
          aiProviderDetail: undefined,
          aiProviderList: [],
          aiProviderModelList: [],
          aiProviderRuntimeConfig: {},
          enabledAiModels: undefined,
          enabledAiProviders: undefined,
          enabledChatModelList: [],
          enabledImageModelList: [],
          initAiProviderList: false,
          isAiModelListInit: false,
          isInitAiProviderRuntimeState: false,
          openaiCodexConnected: false,
          runtimeStateInitializationFailure: undefined,
          runtimeStateRequestScope: requestedScope,
          runtimeStateScope: undefined,
          xaiOAuthConnected: false,
        },
        false,
        'resetAiProviderRuntimeStateScope',
      );
    }, [requestedScope]);

    // Only fetch when auth is loaded and login status is explicitly defined (true or false)
    // Prevents unnecessary requests when login state is null/undefined
    const shouldFetch =
      isAuthLoaded &&
      isLogin !== null &&
      isLogin !== undefined &&
      !hasOwnerMismatch &&
      !!requestedScope;
    return useClientDataSWR<AiProviderRuntimeStateWithBuiltinModels | undefined>(
      shouldFetch
        ? [AiProviderSwrKey.fetchAiProviderRuntimeState, requestedScope, openAIImageEnabled]
        : null,
      async () => {
        const [{ LOBE_DEFAULT_MODEL_LIST: builtinAiModelList }, { DEFAULT_MODEL_PROVIDER_LIST }] =
          await Promise.all([import('model-bank'), import('@/config/modelProviders')]);

        if (requestedScope !== 'guest') {
          const data = await aiProviderService.getAiProviderRuntimeState();

          // Build model lists with proper async handling
          const [enabledChatModelList, enabledImageModelList] = await Promise.all([
            buildProviderModelLists(data.enabledChatAiProviders, data.enabledAiModels, 'chat'),
            buildProviderModelLists(data.enabledImageAiProviders, data.enabledAiModels, 'image'),
          ]);

          return {
            ...data,
            builtinAiModelList,
            enabledChatModelList,
            enabledImageModelList,
          };
        }

        const enabledAiProviders = getGuestEnabledProviders(DEFAULT_MODEL_PROVIDER_LIST, {
          [ModelProvider.OpenAIImage]: { enabled: openAIImageEnabled },
        });

        const enabledChatAiProviders = enabledAiProviders.filter((provider) => {
          return builtinAiModelList.some(
            (model) => model.providerId === provider.id && model.type === 'chat',
          );
        });

        const enabledImageAiProviders = enabledAiProviders
          .filter((provider) => {
            return builtinAiModelList.some(
              (model) => model.providerId === provider.id && model.type === 'image',
            );
          })
          .map((item) => ({ id: item.id, name: item.name, source: AiProviderSourceEnum.Builtin }));

        // Build model lists for non-login state as well
        const enabledAiModels = builtinAiModelList.filter((m) => m.enabled);
        const [enabledChatModelList, enabledImageModelList] = await Promise.all([
          buildProviderModelLists(enabledChatAiProviders, enabledAiModels, 'chat'),
          buildProviderModelLists(enabledImageAiProviders, enabledAiModels, 'image'),
        ]);

        return {
          builtinAiModelList,
          enabledAiModels,
          enabledAiProviders,
          enabledChatAiProviders,
          enabledChatModelList,
          enabledImageAiProviders,
          enabledImageModelList,
          runtimeConfig: {},
        };
      },
      {
        onError: () => {
          if (get().runtimeStateRequestScope !== requestedScope) return;
          if (!isRequestedScopeCurrent(requestedScope)) return;
          if (
            get().isInitAiProviderRuntimeState &&
            get().runtimeStateScope === requestedScope
          ) {
            return;
          }

          set(
            {
              runtimeStateInitializationFailure: {
                reason: 'request-failed',
                scope: requestedScope,
              },
            },
            false,
            'useFetchAiProviderRuntimeState/error',
          );
        },
        onSuccess: (data) => {
          if (!data) return;
          if (get().runtimeStateRequestScope !== requestedScope) return;
          if (!isRequestedScopeCurrent(requestedScope)) return;

          set(
            {
              aiProviderRuntimeConfig: data.runtimeConfig,
              builtinAiModelList: data.builtinAiModelList,
              enabledAiModels: data.enabledAiModels,
              enabledAiProviders: data.enabledAiProviders,
              enabledChatModelList: data.enabledChatModelList || [],
              enabledImageModelList: data.enabledImageModelList || [],
              isInitAiProviderRuntimeState: true,
              runtimeStateInitializationFailure: undefined,
              runtimeStateScope: requestedScope,
            },
            false,
            'useFetchAiProviderRuntimeState',
          );
        },
      },
    );
  },
});
