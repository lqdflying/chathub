import type { AIChatModelCard } from '../types/aiModel';

// https://platform.stepfun.ai/docs/en/guides/models/step-5
// https://platform.stepfun.ai/docs/en/guides/pricing/details
const stepfunChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      video: true,
      vision: true,
    },
    contextWindowTokens: 1_024_000,
    description:
      'Step 5 is StepFun’s flagship reasoning model: text, image, and video input with a 1M context window, function calling, and structured output.',
    displayName: 'Step 5',
    enabled: true,
    id: 'step-5',
    maxOutput: 64_000,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.7, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    settings: {
      extendParams: ['stepfunReasoningEffort'],
    },
    type: 'chat',
  },
];

export default stepfunChatModels;
