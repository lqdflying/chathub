import { ModelProvider } from 'model-bank';

import { createOpenAICompatibleRuntime } from '../../core/openaiCompatibleFactory';
import { processMultiProviderModelList } from '../../utils/modelParse';

/** Official GPT-6 Astra plus dated snapshots (`gpt-6-astra-…`). */
const GPT6_ASTRA_MODEL_PATTERN = /^gpt-6-astra(?:-|$)/;

/** Official GPT-6.1 Sol plus dated snapshots (`gpt-6.1-sol-…`). */
const GPT61_SOL_MODEL_PATTERN = /^gpt-6\.1-sol(?:-|$)/;

/** Official GPT-6.2 Astra plus dated snapshots (`gpt-6.2-astra-…`). */
const GPT62_ASTRA_MODEL_PATTERN = /^gpt-6\.2-astra(?:-|$)/;

/** Official GPT-6.3 Astra plus dated snapshots (`gpt-6.3-astra-…`). */
const GPT63_ASTRA_MODEL_PATTERN = /^gpt-6\.3-astra(?:-|$)/;

// Gateways that translate Chat Completions to Responses map `system` messages to top-level
// `instructions`. GPT-6.2 and GPT-6.3 append `instructions` after the input, outside every cache boundary,
// so the system prompt would be billed uncached on every request. A `developer` message stays at
// the start of the input and stays cacheable.
// https://developers.openai.com/api/docs/guides/prompt-caching
const withCacheableSystemRole = (model: string, messages: any[]) =>
  GPT62_ASTRA_MODEL_PATTERN.test(model) || GPT63_ASTRA_MODEL_PATTERN.test(model)
    ? messages.map((message) =>
        message.role === 'system' ? { ...message, role: 'developer' } : message,
      )
    : messages;

const defaultBaseURL =
  process.env.OPENAICOMPATIBLE_PROXY_URL?.trim() || 'https://api.openai.com/v1';

export const LobeOpenAICompatibleAI = createOpenAICompatibleRuntime({
  baseURL: defaultBaseURL,
  chatCompletion: {
    handlePayload: (payload) => {
      // Explicit allowlist of fields forwarded to the gateway.
      // Internal routing/feature flags (enabledContextCaching, enabledSearch,
      // provider, openAICompatCache, openAICompatResponsesParams, responseMode, responseStateMode,
      // thinkingBudget, urlContext, reasoning_split) are intentionally stripped
      // so they never leak into the provider request body.
      // `debugToolCache` is retained only for the factory's internal diagnostics;
      // the factory removes it before constructing either upstream request body.
      //
      // `reasoning`, `text`, `verbosity`, and `truncation` are Responses API
      // fields. They are only forwarded into Responses mode, where the runtime
      // matrix can decide which compatibility shape to send upstream. Chat
      // Completions only understands `reasoning_effort`.
      const {
        apiMode,
        debugToolCache,
        frequency_penalty,
        max_output_tokens,
        max_tokens,
        messages,
        model,
        n,
        presence_penalty,
        reasoning,
        reasoning_effort,
        response_format,
        stop,
        stream,
        temperature,
        text,
        tool_choice,
        tools,
        top_p,
        truncation,
        verbosity,
      } = payload as any;

      const isResponses = apiMode === 'responses';
      const pruneSampling =
        isResponses ||
        GPT6_ASTRA_MODEL_PATTERN.test(model) ||
        GPT61_SOL_MODEL_PATTERN.test(model) ||
        GPT62_ASTRA_MODEL_PATTERN.test(model) ||
        GPT63_ASTRA_MODEL_PATTERN.test(model);

      const result: Record<string, any> = {
        model,
        stream: stream ?? true,
      };

      // Preserve apiMode for factory-level Responses/Chat routing; the factory
      // strips it before the request reaches the provider.
      if (apiMode !== undefined) result.apiMode = apiMode;
      if (debugToolCache !== undefined) result.debugToolCache = debugToolCache;

      // Responses conversion emits system prompts as `developer` input items on its own.
      if (messages !== undefined)
        result.messages = isResponses ? messages : withCacheableSystemRole(model, messages);
      if (!pruneSampling) {
        if (temperature !== undefined) result.temperature = temperature;
        if (top_p !== undefined) result.top_p = top_p;
        if (frequency_penalty !== undefined) result.frequency_penalty = frequency_penalty;
        if (presence_penalty !== undefined) result.presence_penalty = presence_penalty;
      }
      if (max_tokens !== undefined) result.max_tokens = max_tokens;
      if (n !== undefined) result.n = n;
      if (stop !== undefined) result.stop = stop;
      if (response_format !== undefined) result.response_format = response_format;
      if (tools !== undefined) result.tools = tools;
      if (tool_choice !== undefined) result.tool_choice = tool_choice;
      if (reasoning_effort !== undefined) result.reasoning_effort = reasoning_effort;

      if (isResponses) {
        if (reasoning !== undefined) result.reasoning = reasoning;
        if (max_output_tokens !== undefined) result.max_output_tokens = max_output_tokens;
        if (text !== undefined) result.text = text;
        if (verbosity !== undefined) result.verbosity = verbosity;
        if (truncation !== undefined) result.truncation = truncation;
      }

      return result as any;
    },
  },
  debug: {
    chatCompletion: () => process.env.DEBUG_OPENAICOMPATIBLE_CHAT_COMPLETION === '1',
    responses: () => process.env.DEBUG_OPENAICOMPATIBLE_RESPONSES === '1',
  },
  // generateObject builds its Chat Completions request without `chatCompletion.handlePayload`.
  generateObject: {
    handlePayload: (payload) => ({
      ...payload,
      messages: withCacheableSystemRole(payload.model, payload.messages),
    }),
  },
  models: async ({ client }) => {
    try {
      const modelsPage = (await client.models.list()) as any;
      const modelList: Array<{ id: string }> = modelsPage.data || [];
      return processMultiProviderModelList(modelList, ModelProvider.OpenAICompatible);
    } catch {
      return [];
    }
  },
  provider: ModelProvider.OpenAICompatible,
});
