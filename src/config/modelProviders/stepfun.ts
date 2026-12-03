import { ModelProviderCard } from '@/types/llm';

const Stepfun: ModelProviderCard = {
  chatModels: [],
  checkModel: 'step-5',
  description:
    'StepFun serves the Step model family over an OpenAI-compatible Chat Completions API. Step 5 is the flagship reasoning model with text, image, and video input, a 1M context window, function calling, and structured output.',
  disableBrowserRequest: true,
  id: 'stepfun',
  modelList: { showModelFetcher: true },
  modelsUrl: 'https://platform.stepfun.ai/docs/en/guides/models/overview',
  name: 'StepFun',
  settings: {
    disableBrowserRequest: true,
    proxyUrl: {
      placeholder: 'https://api.stepfun.ai/step_plan/v1',
    },
    responseAnimation: {
      speed: 2,
      text: 'smooth',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://platform.stepfun.ai/',
};

export default Stepfun;
