import { ModelProvider } from 'model-bank';

import { ModelProviderCard } from '@/types/llm';

const OpenAIImage: ModelProviderCard = {
  chatModels: [],
  description: 'Managed OpenAI image generation with a fixed GPT Image 2 catalog.',
  disableBrowserRequest: true,
  id: ModelProvider.OpenAIImage,
  modelList: { showModelFetcher: false },
  name: 'OpenAI Image',
  settings: {
    disableBrowserRequest: true,
    modelEditable: false,
    proxyUrl: false,
    sdkType: 'openai',
    showAddNewModel: false,
    showApiKey: false,
    showChecker: false,
    showModelFetcher: false,
  },
  url: 'https://platform.openai.com/docs/api-reference/images',
};

export default OpenAIImage;
