import { ModelProvider } from 'model-bank';

import { createOpenAICompatibleRuntime } from '../../core/openaiCompatibleFactory';

const defaultBaseURL = process.env.OPENAIIMAGE_PROXY_URL?.trim() || 'https://api.openai.com/v1';

export const LobeOpenAIImageAI = createOpenAICompatibleRuntime({
  baseURL: defaultBaseURL,
  models: async () => [],
  provider: ModelProvider.OpenAIImage,
});
