import { AIChatModelCard } from '../types/aiModel';
import { openaiChatModels } from './openai';

export { GPT_IMAGE_2_SIZE_PRESETS, gptImage2CompatibleParamsSchema } from './openai';

const compatibleChatModelIds = ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.1-sol'];
const retiredCompatibleChatModelIds = ['gpt-6-astra', 'gpt-5.6-sol', 'gpt-5.5'];

const toCompatibleChatModel = (modelId: string): AIChatModelCard => {
  const sourceModel = openaiChatModels.find((model) => model.id === modelId)!;
  const settings = { ...sourceModel.settings };
  delete settings.searchProvider;

  return {
    ...sourceModel,
    abilities: {
      ...sourceModel.abilities,
      search: false,
    },
    enabled: true,
    settings,
  };
};

/**
 * Former fixed-list cards. Assistants that saved one of these ids keep its abilities, window,
 * gear params, and pricing through `findRetiredModelCard`; never list them as built-in models.
 */
export const openaicompatibleRetiredChatModels: AIChatModelCard[] =
  retiredCompatibleChatModelIds.map(toCompatibleChatModel);

const openaicompatibleModels: AIChatModelCard[] = compatibleChatModelIds.map(toCompatibleChatModel);

export default openaicompatibleModels;
