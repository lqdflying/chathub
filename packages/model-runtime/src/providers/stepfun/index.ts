import { ModelProvider } from 'model-bank';
import type OpenAI from 'openai';

import { createOpenAICompatibleRuntime } from '../../core/openaiCompatibleFactory';
import { MODEL_LIST_CONFIGS, processModelList } from '../../utils/modelParse';

/**
 * Official Chat Completions: https://platform.stepfun.ai/docs/en/api-reference/chat/chat-completion-create
 *
 * The generic factory needs no payload shaping. StepFun accepts the standard
 * OpenAI body, including `user`, `stream_options`, `tools`, `response_format`,
 * and `reasoning_effort`, and it ignores unknown fields. Stream deltas carry the
 * same text in `reasoning` and `reasoning_content`; the shared stream parser
 * reads `reasoning_content` first, so reasoning is not duplicated.
 *
 * Built-in `web_search` is not available on `step-5`, so the card has no
 * `searchImpl` and ChatHub browsing handles search.
 *
 * The default host is the international Step Plan subscription path. A
 * pay-as-you-go key needs `https://api.stepfun.ai/v1` (China:
 * `https://api.stepfun.com/v1`) as the base URL.
 */
const STEPFUN_NON_CHAT_ID = /stepaudio|dr-search/i;

const fetchStepfunModels = async ({ client }: { client: OpenAI }): Promise<any[]> => {
  try {
    const modelsPage = (await client.models.list()) as any;
    const modelList: Array<{ id: string; max_input_tokens?: number }> = modelsPage.data || [];
    const chatModels = modelList.filter((model) => !STEPFUN_NON_CHAT_ID.test(model.id));

    return processModelList(
      chatModels.map((model) => ({
        contextWindowTokens: model.max_input_tokens,
        id: model.id,
      })),
      MODEL_LIST_CONFIGS.stepfun,
      ModelProvider.Stepfun,
    );
  } catch (error) {
    console.warn('Failed to fetch StepFun models:', error);
    return [];
  }
};

export const LobeStepfunAI = createOpenAICompatibleRuntime({
  baseURL: 'https://api.stepfun.ai/step_plan/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_STEPFUN_CHAT_COMPLETION === '1',
  },
  models: fetchStepfunModels,
  provider: ModelProvider.Stepfun,
});
