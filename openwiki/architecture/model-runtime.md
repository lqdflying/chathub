# Model Runtime and Provider Adapters

The model runtime package is the main abstraction layer for talking to LLM providers. It owns provider initialization, OpenAI-compatible behavior, stream transformations, error normalization, and provider-specific tests.

## What it does

`packages/model-runtime` exports the runtime used by the server module in `src/server/modules/ModelRuntime/index.ts`. That server entrypoint resolves credentials and base URLs from the user payload and environment, then calls `ModelRuntime.initializeWithProvider(...)`. A base URL from the payload is used only with the payload's own key; the server `{PROVIDER}_API_KEY` is used only when the payload has no base URL. Managed OpenAI Image is the exception: it uses only its server environment pair and ignores browser credentials and endpoints.

The package itself contains the core pieces for provider execution:

- `core/ModelRuntime.ts` and `core/BaseAI.ts` — runtime abstractions
- `core/openaiCompatibleFactory/` — generic OpenAI-compatible provider factory and helpers
- `core/contextBuilders/` — provider-specific message/context conversion
- `core/streams/` — stream adapters, including OpenAI Responses handling
- `utils/handleOpenAIError.ts` — provider error normalization
- `providerTestUtils.ts` — shared test scaffolding for provider behavior

## Important runtime behavior

Recent git history shows active work around OpenAI-compatible and Anthropic-compatible behavior. Notable themes:

- response cache hints and cache-key derivation for OpenAI-compatible providers
- handling response streams and non-stream-to-stream conversion
- skipping undefined SSE chunks
- stripping volatile or provider-incompatible fields from messages
- provider-specific auth modes and base URL handling
- OpenAI SDK upgrade compatibility, including stable error normalization and Responses stream typing changes

These changes matter because provider integrations are not just thin API wrappers; they must normalize request shape, stream semantics, and provider-specific edge cases.

## 2026 built-in catalogue

Built-in model-bank cards with `releasedAt` before 2026-01-01 were removed from the picker (saved agent ids still go to the vendor). Cards whose official shutdown is already past were also dropped (for example OpenAI `gpt-5.2-chat-latest`). Missing `releasedAt` is filled from the vendor's current list rather than dropped.

Shipped counts (chat/image/embedding/TTS/STT/realtime as applicable):

- OpenAI: GPT-6.3 Astra, GPT-6.2 Astra, GPT-6 Astra, GPT-6.1 Sol, GPT-5.6 Sol/Terra/Luna, GPT-5.5 (+ Pro), GPT-5.4 family, GPT-5.2 / Pro, `gpt-5.3-codex`, `gpt-audio-1.5`, `gpt-image-2` + `gpt-image-1.5`, `gpt-transcribe`, `gpt-realtime-1.5`/`2.1`. Default chat `gpt-5.6-sol`; check model `gpt-5.6-luna`. **Utility exceptions:** `text-embedding-3-small`/`large`, `tts-1`/`tts-1-hd`/`gpt-4o-mini-tts`.
- OpenAI-compatible: chat-only clones `gpt-6.3-astra`, `gpt-6.2-astra`, and `gpt-6.1-sol`. Check model `gpt-6.1-sol`. The cards inherit the native defaults of 872,000 tokens for GPT-6.3 Astra and 1,050,000 for the other two models.
- OpenAI Image: managed `openaiimage` provider with the fixed image catalog `gpt-image-2`; no chat models or connection check.
- Anthropic: Anthropic's current lineup only: Claude Fable 5.1, Opus 5.5, Sonnet 5.5, Haiku 5.5. Check model `claude-sonnet-5-5`. Anthropic-compatible clones Sonnet 5.5 + Opus 5.5. Legacy Opus 5, Sonnet 5, Opus 4.8/4.7/4.6, and Sonnet 4.6 are out of the picker but kept as retired cards (see below). Haiku 5.5 pricing switches every unit to the higher rates when the prompt (uncached input + cache read + cache write) is over 100K tokens, through `Pricing.longPrompt`, which `computeChatCost` applies ([pricing](https://platform.claude.com/docs/en/about-claude/pricing)). Gemini cards still tier each unit by its own quantity.
- Google: Gemini 3.8–3.5 Flash/Lite, 3.1 Flash Lite/Pro preview, native 3.x image ids. Check model `gemini-3.5-flash-lite`. Flash/Lite time-varying tariffs omitted.
- Azure OpenAI / Azure AI: Foundry GPT-5.6 Sol/Terra/Luna, 5.5, 5.4 family, `gpt-image-2`. No `gpt-5.2` (Foundry version 2025-12-11). Azure pricing omitted.
- Moonshot: `kimi-k3`, `kimi-k2.6`, `kimi-k2.7-code`, `kimi-k2.7-code-highspeed`. Check model `kimi-k2.6`. K2.5 sunset 2026-08-31.
- Zhipu: seven GLM-5.x cards (no 4.7/4.6/4.5). MiniMax: M4, M3, M2.7, M2.5, M2-Her (no M2.1/M2-Stable). DeepSeek/MiMo already 2026-only.
- StepFun: `step-5` only. Check model `step-5`.

GPT-6 Astra reasoning effort is `low|medium|high|xhigh|max` (unset / `none` / `minimal` send `high`; official `none` is HTTP 400). GPT-6.3 Astra, GPT-6.2 Astra, and GPT-6.1 Sol use the same set, but unset / `none` / `minimal` send `xhigh`. GPT-5.6 Terra/Luna reasoning effort is `none|low|medium|high|xhigh|max` (default `medium`). GPT-5.6 Sol stays `high|xhigh|max`. Fetched OpenAI/Azure `gpt-5.*`, `gpt-6-astra*`, `gpt-6.1-sol*`, `gpt-6.2-astra*`, and `gpt-6.3-astra*` ids infer `gpt5ReasoningEffort` + `textVerbosity` at read time.

GPT-5.5 Pro is Responses-only and does not support streaming ([model page](https://developers.openai.com/api/docs/models/gpt-5.5-pro)). ChatHub routes `gpt-5.5-pro` (and its dated snapshot) to `/v1/responses` with streaming disabled. GPT-5.4 Pro and GPT-5.2 Pro are also Responses-only but do stream.

Native OpenAI `gpt-6-astra` / `gpt-6-astra-*`, `gpt-6.1-sol` / `gpt-6.1-sol-*`, `gpt-6.2-astra` / `gpt-6.2-astra-*`, and `gpt-6.3-astra` / `gpt-6.3-astra-*` tool turns (non-empty `tools`, or messages with `tool_calls` / `role: tool` / `function_call`) are routed to `/v1/responses` inside `LobeOpenAI` `handlePayload`. Structured tool selection through `generateObject()` (group supervisors and tRPC structured output with tools) uses the same matchers via `generateObject.useResponseModels` because that path never runs chat `handlePayload`. This is native-adapter routing, not membership in `responsesAPIModels`. Tool-free native chats for those models stay on Chat Completions. The `openaicompatible` provider still defaults to Chat Completions and uses the user-facing API-mode radio. Browser `getChatCompletion` and Graphile `buildConversationChatPayload` share `resolveOpenAICompatibleChatRoute`; group-supervisor `generateObject` sets `responseApi: true` only when that radio is Responses. Official: [Using GPT-6.3](https://developers.openai.com/api/docs/guides/latest-model) (Chat Completions is supported; tool calling requires Responses for GPT-6 Astra, GPT-6.1 Sol, GPT-6.2 Astra, and GPT-6.3 Astra).

Azure OpenAI / Azure AI stay on Chat Completions. Microsoft requires `reasoning_effort: none` when GPT-5.6 Chat Completions includes function tools; otherwise the request is rejected. ChatHub forces `none` on those tool chats using the catalog id, not the outgoing deployment alias: the web API validates `trustedCatalogModel` server-side, and browser-direct (Browser Request) mode reuses the locally resolved catalog/deployment mapping. Tool-free effort is left unchanged. This is a documented quality tradeoff until Azure Responses is wired.

Anthropic thinking rules live in `packages/model-runtime/src/providers/anthropic/thinkingCapabilities.ts` ([effort](https://platform.claude.com/docs/en/build-with-claude/effort), [release notes](https://platform.claude.com/docs/en/release-notes/overview)):

- Fable 5.1, Opus 5.5, and Sonnet 5.5 are always-on adaptive thinking (no disable control). The runtime sends any `disabled` or leftover `enabled` value as `thinking: { type: "adaptive" }`, because the API rejects `disabled` on these models. Sonnet 5.5's `between_tools` mode is not exposed.
- Haiku 5.5, Opus 5, Sonnet 5, Opus 4.8, and Opus 4.7 are adaptive-only: leftover fixed budgets become adaptive plus `output_config.effort`. Haiku 5.5 off sends `thinking: { type: "disabled" }`, which the API accepts at `high` effort or below (the slider stops at `high`).
- Unset effort sends the model's API default (`getAnthropicDefaultEffort`): `medium` on Opus 5.5 and Haiku 5.5, `high` everywhere else. Browser and Graphile requests share this through `buildModelExtendParams`.
- Fable 5.1, Opus 5.5, Opus 5, Opus 4.8, Opus 4.7, Sonnet 5.5, Sonnet 5, and Haiku 5.5 return 400 for non-default `temperature` / `top_p`, or both together, whether or not thinking is on ([thinking](https://platform.claude.com/docs/en/build-with-claude/thinking)). `buildAnthropicPayload` omits both for `anthropicNoSamplingParamsModels`. This matters on Graphile turns, which forward saved agent `params`; the browser already strips them. Opus 4.6 and Sonnet 4.6 still get them.
- `generateObject` sends `tool_choice: { type: "auto" }` for Fable 5.1, Opus 5.5, and Sonnet 5.5 (`anthropicNoForcedToolChoiceModels`), which reject `any` and `tool` ([Sonnet 5.5 migration guide](https://platform.claude.com/docs/en/models/sonnet-5-5/migration-guide)). Those requests add a system line telling the model to answer with tool calls, `output_config.effort: "low"`, and `max_tokens` 16,000 because thinking shares the cap. Schema mode also marks the tool `strict: true` and adds `additionalProperties: false` to every object; tools mode (group supervisors) stays non-strict because caller schemas are not checked against the strict subset. Other models keep the forced choice. This covers group supervisors and tRPC structured output.
- Fable 5.1 and the 5.5 models check each replayed thinking block against the `system`, `tools`, and messages before it; an edit returns 400 on accounts created on or after 2026-08-31 ([preserved thinking](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking)). ChatHub edits that prefix (history window, History Compress, one signed block per turn although Sonnet 5.5 can return several), so `applyThinkingBlockBinding` sends `thinking.block_binding.prefix_mismatch_behavior: "drop_block"` with the `thinking-binding-controls-2026-08-01` beta header on native adaptive requests (`anthropicPrefixCheckedThinkingModels`). Anthropic Compatible requests (the gateway beta is undocumented) and Haiku 5.5 thinking-off requests (`block_binding` is adaptive-only) strip every earlier `thinking` / `redacted_thinking` block instead, which the API always accepts.
- Graphile `toError` keeps `ChatCompletionErrorPayload` objects thrown by provider runtimes (`provider: message`, full payload in `body`), so retry status, the final error, and the worker log no longer read `[object Object]`.
- History Compress, titles, and other simple completions send `thinking: { type: "adaptive", effort: "low" }` for the always-on models instead of `disabled` (`buildSimpleCompletionSampling`), so thinking does not use the summary cap. Haiku 5.5 keeps `disabled`.
- The legacy 2026 cards live in model-bank as `anthropicRetiredChatModels` (Anthropic Compatible: Sonnet 5 and Opus 5). `findRetiredModelCard` returns the last shipped card when an assistant still uses one of those ids and no enabled card exists. The browser selectors (`getEnabledModelById`), the Graphile payload builder, History Compress window sizing, `getModelPricing`, and `buildAnthropicPayload` max output use it, so those assistants keep tools, vision, window, gear params, and cost. Pre-2026 ids keep only hidden runtime `maxOutput` values in `anthropicSavedModelMaxOutput`.

Fetched `glm-4.7*` infers Preserved Thinking only (`enableReasoning` is not injected) because the Zhipu adapter forces thinking for that family.

## OpenAI-compatible path

The OpenAI-compatible factory is central to this repo's model support. Git history and the current implementation show it is used to support several compatible providers and variants, including the newer Responses API path.

The recent OpenAI SDK upgrade kept this path working by normalizing the new `Headers`-backed APIError shape and by adapting Responses-stream parsing where the SDK now types some annotation payloads as `unknown`.

Provider-specific cache hint combinations are documented in [OpenAI-compatible cache matrix](../integrations/openai-compatible-cache-matrix.md).

### Streaming handshake and keepalives

Streaming OpenAI-compatible Chat Completions and Responses requests do not wait for the SDK's upstream `create(...)` promise before returning ChatHub's `Response`. The runtime wraps that pending request as a deferred async iterable, opens the downstream SSE response with an immediate `: chathub-ping` comment, and sends the same comment after 10 seconds of idle time. This keeps the browser, reverse proxy, and load balancer connection active while a provider is preparing a slow post-tool continuation.

Keepalives are emitted only between complete SSE frames, never between an `id`, `event`, and `data` sequence. The response uses `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`; ChatHub's EventSource parser and `fetchSSE` leftover recovery both ignore comment-only frames, so a heartbeat-only body is not assistant text. Canceling the downstream body or the original request aborts the linked upstream request. If opening the deferred provider stream fails, its normalized provider metadata is converted into the normal terminal SSE error event instead of surfacing as an untyped browser `TypeError: Load failed`.

### Responses stream errors

Responses mode expects `/v1/responses` to return Server-Sent Events whose `data`
values are valid JSON. The OpenAI SDK parses each event while advancing its async
iterator. A provider, WAF, or reverse proxy that returns an HTML error page under a
successful streaming response can therefore fail with a `SyntaxError` beginning
with `Unexpected token '<'`.

ChatHub converts iterator failures from both the first read and later reads into a
terminal protocol error. HTML parse failures are reported as `html_response`;
other JSON syntax failures are reported as `invalid_json`. User-facing errors do
not include the raw HTML, malformed event body, or SDK stack. For
`html_response`, verify that the configured endpoint implements `/v1/responses`
streaming and inspect provider or reverse-proxy logs for the underlying response.

Responses success still requires an explicit `response.completed` event with
`status: completed`. If the transport closes normally without any Responses
terminal event, the strict SSE transformer emits the existing
`unexpected_end` error. This guard must not infer success from a clean TCP/HTTP
EOF because a gateway can truncate a valid stream after partial output.

Provider cache diagnostics classify terminal failures without changing the
user-visible SSE payload:

- `missing_terminal_event` covers strict EOF and uses
  `terminalReason=unexpected_end`.
- `upstream_iterator_exception` covers stream-open/read failures, including
  `html_response`, `invalid_json`, and other sanitized provider errors.
- `provider_terminal_event` covers explicit `response.failed`,
  `response.incomplete`, `error`, invalid completed statuses, and stream-chunk
  correlation/parsing failures.
- `request_cancelled` covers downstream consumer cancellation and uses
  `terminalReason=consumer_cancelled`.

Only allowlisted `terminalSource` and `terminalReason` values enter structured
diagnostics. Provider-specific codes may use the existing bounded `errorCode`
field; prompts, raw chunks, URLs, response IDs, messages, and stacks are never
copied into these fields. A repeated `unexpected_end` at a consistent elapsed
boundary usually points to a gateway, reverse-proxy, or upstream model timeout,
not ChatHub's terminal-event parser. ChatHub's SSE heartbeats keep only the
downstream browser connection active and cannot extend the upstream provider
request.

### Responses input sanitation and legacy function calls

`convertOpenAIResponseInputs`
(`packages/model-runtime/src/core/contextBuilders/openai.ts`) translates Chat
Completions history into Responses `input` items. Two guards keep the final
Responses request well-formed:

- Fully-empty textual items (an `EasyInputMessage` whose role is
  `user`/`assistant`/`system`/`developer` and whose content is an empty string
  or an empty part list) are dropped after conversion, because strict providers
  reject a Responses request that contains an empty message. Items carrying
  `function_call`, `function_call_output`, or reasoning are never dropped.
- Legacy Chat Completions function calling (an assistant `function_call` plus
  `function` result messages, which predate `tool_calls` and carry no call ids)
  is translated into paired Responses `function_call` / `function_call_output`
  items sharing a deterministic call id (`legacy_fc_N`, stable for the same
  message sequence so prompt-cache prefixes are unaffected). Without this, a
  legacy turn would serialize as an empty assistant item followed by a `user`
  item, losing the call/result pairing.

### Managed OpenAI Image

`openaiimage` is registered in `runtimeMap.ts` as `LobeOpenAIImageAI`. The adapter uses `createOpenAICompatibleRuntime` with `provider: ModelProvider.OpenAIImage`, an empty chat model list, and `OPENAIIMAGE_PROXY_URL` or `https://api.openai.com/v1` as its base URL. Its model bank clones native OpenAI's `gpt-image-2` image card, including parameters, resolutions, and pricing.

The catalog split is fixed in model-bank: `openaicompatible` is chat-only, while `openaiimage` owns the sole managed `gpt-image-2` card. The provider card has `chatModels: []`, no connection-check model, and disables model editing, model fetching, API-key and proxy fields, browser requests, and Connectivity Check. Both server global-config generators and the AI infrastructure repository treat `openaiimage` as a fixed list, so `OPENAIIMAGE_MODEL_LIST` and saved model rows cannot expand or replace the catalog.

Credential resolution in `src/server/modules/ModelRuntime/index.ts` has an explicit `OpenAIImage` branch using only `OPENAIIMAGE_API_KEY` and `OPENAIIMAGE_PROXY_URL`. Browser `apiKey` and `baseURL` are ignored, and `initModelRuntimeWithUserPayload` prevents `payload.runtimeProvider` from replacing the managed provider. `OPENAI_API_KEY`, `OPENAI_PROXY_URL`, and `OPENAICOMPATIBLE_*` are never fallbacks. Native OpenAI remains the default Image provider.

### Fixed OpenAI-compatible catalog

The `openaicompatible` provider intentionally uses a fixed, non-editable chat-only model list instead of exposing arbitrary model fetching. Its chat catalog clones `gpt-6.3-astra`, `gpt-6.2-astra`, and `gpt-6.1-sol` from the native OpenAI model bank, preserves their option settings, and disables the native-search ability so search remains an explicit compatible-provider option. Each compatible chat card inherits its native context window and `128_000` maximum output. The OpenAI API and Codex OAuth catalogs share the `gpt-6.3-astra` default of `872_000` tokens. A saved native OpenAI window takes precedence. Repository reads (`enforceOpenAICompatibleContextWindow` in `packages/database/src/repositories/aiInfra/index.ts`) set each compatible chat item's window from the built-in compatible card with the same id after merging saved model rows, so stale database values from older releases cannot override it. The former fixed-list cards (`gpt-6-astra`, `gpt-5.6-sol`, `gpt-5.5`) live in model-bank as `openaicompatibleRetiredChatModels`, cloned from the native cards with their 1,050,000-token windows. `findRetiredModelCard` returns them when a saved assistant still uses one of those ids, so it keeps tools, vision, window, gear params, and cost; they are never listed in the picker.

`gpt-6.1-sol` is the provider connection-check model.

On Chat Completions, `gpt-6.2-astra*` and `gpt-6.3-astra*` requests send system messages with role `developer` and drop sampling fields as GPT-6 Astra and GPT-6.1 Sol do. Gateways that translate Chat Completions to Responses map `system` to top-level `instructions`, which GPT-6.2 and GPT-6.3 append after the input outside every cache boundary ([prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)); a `developer` message stays at the start of the input and stays cacheable.

The shared Images API path, used by OpenAI Image, calls `/images/generations` for
text-to-image requests and `/images/edits` when reference images are present.
Edit defaults are model-aware: GPT Image 1 and GPT Image 1.5 default
`input_fidelity` to `high`, while GPT Image 2, GPT Image 1 Mini, and DALL·E
requests omit the field. GPT Image 2 always processes reference inputs at high
fidelity and rejects the parameter. Explicit stale `input_fidelity` values are
therefore stripped from model families that reject it. Base64 responses use the
response's `output_format` metadata when available, then the requested
`output_format`, and finally PNG, so JPEG and WebP bytes receive the correct data
URI MIME type. The fixed OpenAI Image card exposes the existing preset image
controls; flexible arbitrary resolutions and new output/moderation controls
require separate parameter meta-schema and UI work.

GPT-5 reasoning effort is normalized by model before the request reaches the runtime:

- `gpt-6.3-astra`: ChatHub exposes `low`, `medium`, `high`, `xhigh`, `max` (unset / `none` / `minimal` send `xhigh`)
- `gpt-6.2-astra`: ChatHub exposes `low`, `medium`, `high`, `xhigh`, `max` (unset / `none` / `minimal` send `xhigh`)
- `gpt-6-astra`: ChatHub exposes `low`, `medium`, `high`, `xhigh`, `max` (unset / `none` / `minimal` send `high`)
- `gpt-6.1-sol`: ChatHub exposes `low`, `medium`, `high`, `xhigh`, `max` (unset / `none` / `minimal` send `xhigh`)
- `gpt-5.6-sol`: ChatHub exposes `high`, `xhigh`, `max`
- GPT-5.6 Terra/Luna: ChatHub exposes `none`, `low`, `medium`, `high`, `xhigh`, `max` (default `medium`)
- GPT-5.5 family: ChatHub exposes `high`, `xhigh`
- Earlier leftover GPT-5 models: `minimal`, `low`, `medium`, `high`
- Lower, unset, or otherwise unsupported saved values for GPT-6 Astra, GPT-5.5, and GPT-5.6 Sol resolve to `high`; GPT-6.3 Astra, GPT-6.2 Astra, and GPT-6.1 Sol resolve those to `xhigh`. Terra/Luna and earlier GPT-5 models continue to fall back to `medium`

OpenAI's API accepts lower reasoning efforts for GPT-5.5 and GPT-5.6, but ChatHub deliberately applies a `high` quality floor to these model families. GPT-6.3 Astra, GPT-6.2 Astra, GPT-6 Astra, and GPT-6.1 Sol do not support `none` (HTTP 400). GPT-6.3 Astra keeps the GPT-6.2 Astra contract. GPT-6.1 Sol's official default and GPT-6.2 Astra's official starting point are `medium`; ChatHub sends `xhigh` for GPT-6.1 Sol, GPT-6.2 Astra, and GPT-6.3 Astra when effort is unset. Persisted lower values remain valid for backward compatibility and are normalized at display and request time. ChatHub sends the resolved floor explicitly when no effort was previously saved so the provider default cannot bypass it.

The internal request uses `reasoning_effort` for both compatible API modes. Chat Completions forwards it as the top-level `reasoning_effort` field. Responses removes that top-level field and merges it into `reasoning: { effort }`, preserving other documented reasoning options such as `summary`. This is fixed endpoint mapping, not a provider setting: the OpenAI-compatible provider has no separate “Responses reasoning effort” shape selector. Legacy saved selector values are discarded. This mapping permits the `max` value of GPT-6.3 Astra, GPT-6.2 Astra, and GPT-6.1 Sol without introducing a second upstream field.

### Moonshot Kimi K3

`kimi-k3` is an enabled Moonshot catalogue entry, not ChatHub's globally selected initial model. The global default remains the existing OpenAI model and provider. K3's built-in card advertises function calling, structured output, reasoning, vision, and video with a `1_048_576`-token context window and the documented maximum completion limit.

K3 always uses reasoning. The Moonshot adapter therefore sends the top-level `reasoning_effort: "max"` field, omits the K2.x `thinking` object, and strips mutable sampling fields (`temperature`, `top_p`, `n`, `presence_penalty`, and `frequency_penalty`) before the request reaches the provider. K3 has no model gear toggle because there is no supported user-selectable reasoning mode.

For multi-turn conversations and tool calls, the adapter replays the complete assistant message, including `tool_calls` and `reasoning_content`. Application tools and `tool_choice` remain available. ChatHub-managed browsing remains separate from Moonshot's `$web_search`: K3 does not receive the built-in Moonshot search tool because the current K3 documentation warns that web search is still being updated and is not recommended for near-term production workflows.

The default ChatHub Moonshot route is the China endpoint `https://api.moonshot.cn/v1`, with `MOONSHOT_PROXY_URL` and request/user-provider `baseURL` taking precedence. The global Kimi documentation uses `https://api.moonshot.ai/v1`; deployments targeting that endpoint must configure the base URL explicitly and should confirm that the account and endpoint expose K3.

### Zhipu GLM

`zhipu` is a first-class OpenAI-compatible provider built with the shared factory. Its default ChatHub route is the China endpoint `https://open.bigmodel.cn/api/paas/v4`; deployments targeting the international `https://api.z.ai/api/paas/v4/` endpoint must configure the base URL explicitly. `glm-5.3` and `glm-5.2` are enabled flagship text models with a `1_048_576`-token context window; `glm-5.3-flash` is the enabled native-multimodal sibling. Per the Zhipu API ref, GLM-5.3/5.3-Flash/5.2/5.1/5/5-turbo text models support 128K (131_072) max output, and GLM-5V-Turbo supports 128K (131_072); the shipped `maxOutput` values match. Official: [GLM-5.3](https://docs.z.ai/guides/llm/glm-5.3), [GLM-5.3-Flash](https://docs.z.ai/guides/vlm/glm-5.3-flash), [Deep Thinking](https://docs.z.ai/guides/capabilities/thinking).

The Zhipu adapter (`packages/model-runtime/src/providers/zhipu/index.ts`) is a single `buildZhipuPayload` function plus the factory registration. It translates the shared `ChatStreamPayload` into Zhipu's request body:

- **Gateway-safe thinking object** — the adapter never sends the literal `thinking.type: "enabled"` because some OpenAI-compatible GLM gateways (LiteLLM → vLLM) hard-reject that string with HTTP 400 (probe-verified 2026-08-06), while the official API defaults `thinking.type` to `enabled` anyway (https://docs.z.ai/guides/capabilities/thinking). The rejection is **path- and backend-dependent**: the same gateway returned 400 for `{type:"enabled"}` on plain (no-tools) requests but 200 on tool requests in one probe round, and 400 for both in an earlier round (its backend pool changed between rounds) — so the contract avoids the literal entirely rather than relying on observed leniency. The wire translation is: thinking **ON** → omit the `thinking` field entirely (behavior-identical upstream); thinking **OFF** → `{ type: 'disabled' }` (accepted on GLM-5.2 and older); **Preserved Thinking** → `{ clear_thinking: false }` with **no** `type` key (type defaults to enabled upstream; gateways accept the type-less object, verified plain + tools + a 2-turn replayed-`reasoning_content` conversation). Anthropic-style `budget_tokens` and Moonshot-style `keep` from the service layer are always stripped. GLM-4.7 forces thinking per Zhipu docs ("GLM-4.7 will think compulsorily"), so it ships **no** `enableReasoning` toggle — but `clear_thinking` is a documented GLM-4.5+ capability orthogonal to forced thinking, so `glm-4.7` ships `zhipuPreservedThinking` only; the service layer has a dedicated zhipu-only branch that attaches `thinking: { type: 'enabled', clear_thinking: false }` when Preserved Thinking is on, which the runtime then translates to the type-less form. **GLM-5.3 and GLM-5.3-Flash also force thinking**: `thinking.type: "disabled"` is an API error. Those cards ship `zhipuReasoningEffort` + `zhipuPreservedThinking` without `enableReasoning`. If a payload still asks for disabled (for example a leftover 5.2 chatConfig or a connectivity probe), `buildZhipuPayload` treats thinking as on and omits the field. Connectivity Check keeps `thinking.disabled` for glm-5.2 and older; for `glm-5.3*` it omits `thinking` and sends `reasoning_effort: "low"` (Checker already accepts reasoning-only output). Title, translation, History Compress, and assistant-memory simple completions (`buildSimpleCompletionSampling`) use the same `glm-5.3*` contract: they do not emit `thinking.disabled`; they send `reasoning_effort: "low"` so the vendor default `max` cannot consume the bounded summary budget.
- **reasoning_effort** — forwarded only on `glm-5.2` and above, and only when thinking is enabled. GLM-5.2: the chat service maps the UI `skip` value to the API **`none`** value (NOT `minimal` — the same gateways reject `minimal` with HTTP 400; `none` is probe-verified to skip thinking); the runtime forwards that value verbatim. GLM-5.3 / GLM-5.3-Flash: official values are only `low` | `high` | `max` (default `max`); any other value 400s. The gear shows Low/High/Max; leftover `skip`/`none`/`minimal` map to `low` (vendor migration: disabled → enabled + `low`). The runtime clamps 5.3 effort to that set before the wire.
- **do_sample** — set to `false` (greedy decoding) when `temperature === 0`; sampling params are then omitted because Zhipu ignores them when `do_sample` is false. Note: the chat service strips `temperature`/`top_p` from app-level payloads before the runtime, so this branch is only exercisable by direct consumers of the model-runtime package.
- **tool_stream** — never sent. Gateway backends reject it intermittently with HTTP 400 (`Extra inputs are not permitted, field: 'tool_stream'`) and the backend pool rotates between lenient and strict instances, so no model-id gating can be safe. The trade-off is accepted: tool-call arguments arrive as one chunk instead of being incrementally streamed (on native Zhipu too).
- **tool_choice** — coerced to `'auto'` when tools are present; Zhipu rejects `none`, `required`, and specific-function selection.
- **web_search tool** — injected into the `tools` array when `enabledSearch` is set, using `{ type: 'web_search', web_search: { search_engine: 'search_pro_jina', enable: true } }`. Reachability requires the model card to declare `settings.searchImpl: 'params'`; the shipped text cards (`glm-5.3`, `glm-5.2`, `glm-5.1`, `glm-5`, `glm-5-turbo`) set it; `glm-5.3-flash` and `glm-5v-turbo` do not (vision request schema has no `web_search` tool).
- **Thinking + search/JSON no longer forces disabled** — on `glm-5.2`, `enabledSearch` or `response_format: json_object` previously forced the wire thinking object to `{ type: 'disabled' }`. That exclusion was never documented by Zhipu (verified across the chat-completion API ref, thinking guide, thinking-mode guide, and web-search guide as of 2026-08-05) and is unproven on native — treated as a myth. It was also cache-hostile: the varying body broke the byte-stable prefix that GLM implicit caching matches on. The field is now omitted like normal thinking-ON; the gateway reasons regardless, and on native Zhipu thinking is default-on anyway.
- **Preserved Thinking history handling** — when Preserved Thinking is on (`clear_thinking: false` on the wire), the adapter keeps the internal `reasoning` field and any bare `reasoning_content` on assistant messages so the shared `convertOpenAIMessages` context builder replays them as `reasoning_content`; otherwise it strips **both** to match Zhipu's default behavior of discarding historical thinking (the shared builder checks `reasoning_content` first, then `reasoning.content`, so both shapes must be stripped on the clear path).

The shared `OpenAIStream` already extracts Zhipu's `delta.reasoning_content` (same field as DeepSeek/Moonshot) and Zhipu's `web_search` citations, so no custom stream handler is required.

Zhipu GLM-5.x/4.x use **implicit prefix caching** (https://docs.z.ai/guides/capabilities/cache): caching is automatic, requires no request parameter, and reports hits in `usage.prompt_tokens_details.cached_tokens`. The shared stream/usage converters already surface this as `inputCachedTokens`. Because matching is by byte-stable prefix ("minor formatting differences may affect cache effectiveness"), `PlaceholderVariablesProcessor` treats `zhipu` as cache-prefix-sensitive and skips volatile generators in system messages (see `CACHE_PREFIX_SENSITIVE_PROVIDERS`). Cache observability uses `DEBUG_ZHIPU_CACHE=1` under the shared `model-cache-debug` namespace; the provider is declared `cacheSupport: 'supported'`.

The default model list ships 7 GLM-5.x cards (`glm-5.3`, `glm-5.3-flash`, `glm-5.2`, `glm-5.1`, `glm-5`, `glm-5-turbo`, `glm-5v-turbo`). `glm-5.3` / `glm-5.3-flash` carry `zhipuReasoningEffort` + `zhipuPreservedThinking` (thinking forced, no `enableReasoning`); `glm-5.2` carries `enableReasoning` + `zhipuReasoningEffort` + `zhipuPreservedThinking`; the rest carry `enableReasoning` and `zhipuPreservedThinking`. Fetched leftover `glm-4.7*` still force thinking at runtime (`packages/model-runtime/src/providers/zhipu/index.ts`) and infer **Preserved Thinking only** (no `enableReasoning`). Fetched Zhipu models receive inferred `extendParams` at read time in `packages/database/src/repositories/aiInfra/index.ts` because the remote model table cannot persist `settings.extendParams`; fetched `glm-5.3*` ids get `['zhipuReasoningEffort', 'zhipuPreservedThinking']` only. Fetched `glm-5.3-flash` also gets vision/video from `MODEL_LIST_CONFIGS.zhipu` keywords.

### Xiaomi MiMo

`mimo` is a first-class OpenAI Chat Completions provider (`packages/model-runtime/src/providers/mimo/index.ts`). Default base URL is `https://api.xiaomimimo.com/v1`. Auth is Bearer `MIMO_API_KEY`. Token Plan uses `MIMO_PROXY_URL=https://token-plan-cn.xiaomimimo.com/v1` plus a `tp-...` key. `buildMimoPayload` is the single request shaper:

- **thinking** — always send `{ type: 'enabled' | 'disabled' }` when the gear toggle is present. Vendor default is enabled; ChatHub off sends `disabled`. While thinking is on, omit `temperature` and `top_p` (the API forces `1.0` / `0.95`); still forward `frequency_penalty` and `presence_penalty`.
- **max_completion_tokens** — official Chat Completions field; ChatHub maps `max_tokens` (including the 256-token connection probe) to it.
- **tool_choice** — coerced to `auto` (the only documented value).
- **structured output / generateObject** — Xiaomi documents `response_format.type: json_object` plus an explicit JSON instruction in messages ([structured output](https://mimo.mi.com/docs/en-US/quick-start/usage-guide/text-generation/structured-output)). ChatHub still advertises `structuredOutput` on the chat cards. `shapeMimoGenerateObjectRequest` omits `user`, rewrites `json_schema` to `json_object` with the schema in messages, and **translates the tools overload into the same JSON mode** (`{ tool_calls: [{ name, arguments }] }`) because Xiaomi only documents `tool_choice: auto` and a text reply is otherwise valid. The factory parses that JSON (or native `tool_calls`) and **validates names plus required arguments against the offered tools**. Xiaomi JSON mode guarantees syntax only, not schema compliance. Empty, malformed, invented, or mixed-invalid selections throw, so the group supervisor cannot finalize success from a no-op JSON object. `wait_for_user_input` remains the valid pause with zero child agents. Ordinary chat still coerces `tool_choice` to `auto`.
- **web_search** — on pay-as-you-go (`api.xiaomimimo.com`), when `enabledSearch` is set, append `{ type: 'web_search' }` to `tools`. Do not send `force_search` by default. Do not auto-disable thinking for search/tools. On Token Plan hosts (`token-plan*.xiaomimimo.com`) omit native `{ type: web_search }` (and strip it if already present) because Token Plan returns `400` `webSearchEnabled is false` until Xiaomi Console → Plugin Management enables Web Search; function/MCP tools still go through. Search routing forces `useModelSearch=false` for Token Plan whether the host comes from Settings `baseURL` or container `MIMO_PROXY_URL` (`serverConfig.mimoTokenPlanEnv` is a boolean hostname-class hint, not the URL). The search panel hides the native toggle in both cases. Pay-as-you-go native search stays available when Settings points at `api.xiaomimimo.com`.
- **error.param** — Token Plan 400 bodies use `message: Param Incorrect` plus `error.param` for the real reason. `resolveIteratorErrorMessage` folds `param` into the stream error message (UI). `execute_settled` logs only `errorParamClass` (known Xiaomi operational enums) and `errorParamHash`; raw `error.param` is not written to the PII-safe generation log.
- **reasoning_content** — when thinking is on, assistant tool-call turns must pass historical `reasoning_content`. Map ChatHub `message.reasoning.content` when present; inject `''` only when neither that nor a usable bare `reasoning_content` exists. An empty or null bare field must not overwrite stored reasoning.
- **Fetch** — `client.models.list()` plus `MODEL_LIST_CONFIGS.mimo`; drop tts/asr/voiceclone/voicedesign ids. `mimo-v2.6-pro`, `mimo-v2.6-flash`, `mimo-v2.6-pro-ultraspeed`, and exact `mimo-v2.5` get vision/video. `mimo-v2.5-pro` stays text-only. Xiaomi removes `mimo-v2.5-pro` and `mimo-v2.5` at 2026-10-21 10:00 UTC+8. Fetched V2.5 and V2.6 ids infer `enableReasoning` at read time.
- **Cache** — `cacheSupport: 'supported'` via `usage.prompt_tokens_details.cached_tokens`. Debug: `DEBUG_MIMO_CACHE=1`. Not in `CACHE_PREFIX_SENSITIVE_PROVIDERS`.
- **UI brand mark** — ChatHub provider id is `mimo`; `@lobehub/icons` v3+ uses `xiaomimimo`. While ChatHub pins icons 2.x, Settings/model pickers load vendored assets from `public/icons/providers/mimo*` via `resolveProviderLogoUrl` / `ProviderBrandIcon`.
- **Request whitelist** — `buildMimoPayload` emits only documented Chat Completions fields (Token Plan has returned `400 Invalid request parameters` for ChatHub-internal keys). Also `excludeUsage` / `noUserId` so `stream_options` and `user` are not sent. Temperature is clamped to `[0, 1.5]` and `top_p` to `[0.01, 1.0]`. Omit `frequency_penalty` / `presence_penalty` unless they are numbers — JSON `null` is a Token Plan 400 with empty `param`. A connectivity check can still pass while chat fails: the check body has no tools and no out-of-range sampling. Other Token Plan 400s include temperature `> 1.5` (`param=temperature must be within [0, 1.5]`) and native `web_search` without the plugin.

### StepFun

`stepfun` is a first-class OpenAI Chat Completions provider (`packages/model-runtime/src/providers/stepfun/index.ts`). It uses the generic factory without payload shaping, because StepFun accepts the standard OpenAI body (including `user` and `stream_options`) and ignores unknown fields. Auth is Bearer `STEPFUN_API_KEY`. Official: [Chat Completions](https://platform.stepfun.ai/docs/en/api-reference/chat/chat-completion-create).

- **Hosts** — the built-in default is the international Step Plan subscription path `https://api.stepfun.ai/step_plan/v1`. `STEPFUN_PROXY_URL` or the Settings base URL selects another host: international pay-as-you-go `https://api.stepfun.ai/v1`, China pay-as-you-go `https://api.stepfun.com/v1`, or China Step Plan `https://api.stepfun.com/step_plan/v1`. Keys are per region and per product. A Step Plan key returns HTTP 402 `quota_exceeded` on `/v1`.
- **Stream** — deltas carry the same text in `reasoning` and `reasoning_content`. The shared stream parser reads `reasoning_content` first, so reasoning is not duplicated. Every chunk carries a zero `usage` placeholder. The real usage arrives in a last chunk with empty `choices`, and the last usage event wins.
- **Search** — `step-5` has no built-in `web_search` tool ([tool call](https://platform.stepfun.ai/docs/en/api-reference/tool-call)). The card carries no `searchImpl`, so ChatHub browsing handles search.
- **Fetch** — `client.models.list()` plus `MODEL_LIST_CONFIGS.stepfun`. The fetcher drops `stepaudio-*` and `dr-search-api` and maps `max_input_tokens` to the context window. Fetched `step-5*` and `step-3*` ids get function calling and reasoning. `step-5*` and `step-3.7*` ids get vision. `step-5*` ids get video.
- **Reasoning effort** — the `step-5` card carries `stepfunReasoningEffort`, so the model gear shows a slider with `low|medium|high|xhigh|max` ([reasoning models](https://platform.stepfun.ai/docs/en/guides/developer/reasoning)). Unset resolves to `xhigh`, a ChatHub default above StepFun's recommended `medium`. `buildModelExtendParams` sends top-level `reasoning_effort` on every `step-5` chat request. Fetched `step-5` rows infer the same option at read time. Other StepFun ids get no option.
- **Cache** — StepFun caches the longest unchanged prompt prefix automatically ([prompt cache](https://platform.stepfun.ai/docs/en/guides/developer/prompt-cache)). `cacheSupport: 'supported'` via `usage.prompt_tokens_details.cached_tokens`. Debug: `DEBUG_STEPFUN_CACHE=1`. In `CACHE_PREFIX_SENSITIVE_PROVIDERS`, so volatile placeholders stay unexpanded in system messages. `convertOpenAIMessages` does not send earlier assistant reasoning back as `reasoning_content`. StepFun's request schema has no reasoning field for assistant messages, and StepFun bills replayed reasoning as uncached input.
- **Debug** — `DEBUG_STEPFUN_CHAT_COMPLETION=1`.

### MiniMax

`minimax` is a first-class OpenAI-compatible Chat Completions provider (`packages/model-runtime/src/providers/minimax/index.ts`). Default base URL is `https://api.minimax.io/v1`. Auth is Bearer `MINIMAX_API_KEY`. On this maintainer host, live probes use **`MINIMAX_API_KEY`** and **`MINIMAX_PROXY_URL`** from `~/.bashrc` (same names as ChatHub env; see `.cursor/rules/minimax-live-probe.mdc`). `buildMinimaxOpenAIChatPayload` is the request shaper:

- **reasoning_split** — output-format flag only (does **not** enable/disable thinking); defaults to `true` unless the payload sets `false`. MiniMax-M4 rejects `false`, so the adapter always sends `true` for that model, including when a saved agent config still requests `false`.
- **thinking** — MiniMax-M3 Chat Completions field: omit/`adaptive` keeps thinking on; `{ type: "disabled" }` skips thinking. MiniMax-M4 always thinks and returns HTTP 400 for `disabled`, so the adapter omits a disabled request and Connectivity Check leaves `thinking` unset for M4. The M3 check sends `thinking: { type: "disabled" }`, `stream: false`, `responseMode: "json"`, and leaves `reasoning_split` at the chat default. The browser reads `application/json` with `Response.json()` ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Response/json)); it must not wrap that completed MiniMax body as a few SSE frames. Safari iOS often throws `TypeError: Load failed` on that short `text/event-stream` without delivering bytes even when Axiom shows `finish_reason: stop` and hello text. Chat stays on SSE. Before transport, MiniMax's context guard uses the serialized request's UTF-8 byte count as a conservative proof that a short probe fits; this avoids starting the tokenizer worker for the one-message check because that worker may be unavailable in mobile Safari/PWA contexts. Larger requests retain exact/estimated token trimming and fall back conservatively to byte count if tokenization fails. A MiniMax check passes on assistant text, reasoning, or a successful terminal JSON envelope (`base_resp.status_code` zero plus a choice `finish_reason`); the last signal keeps connectivity semantics correct when a mobile client exposes no answer text. Failed empty JSON checks report only content-free shape metadata: baked client version, browser/server transport, media/value types, lengths, keys, finish reason, and provider status. Pre-transport failures include a content-free failure reason and error class. This also makes a stale mobile canary immediately visible without logging provider output. Runtimes that ignore `responseMode: json` (Anthropic Messages) still return SSE; the client falls back to `fetchSSE`. Checker still settles WebKit abort with text or reasoning-only output as pass when that fallback runs. M2.x cannot disable thinking. Official: [Chat Completions](https://platform.minimax.io/docs/api-reference/text-chat-openai).
- **Vision `detail`** — MiniMax documents `image_url.detail` / `video_url.detail` as `low` | `default` | `high` (default `default`). ChatHub's message processor stamps OpenAI `detail: auto` on every attached image. MiniMax rejects that with HTTP 400 `invalid params, invalid image detail: auto (2013)`. The adapter keeps `low` / `default` / `high` and **omits** `auto` and any other value so MiniMax applies `default`. Live-probed 2026-09-02: hello, stream, tools, and images without `auto` succeed; the same image with `detail: auto` fails in ~300ms. Official schema: [Chat Completions](https://platform.minimax.io/docs/api-reference/text-chat-openai). Error `2013`: [error codes](https://platform.minimaxi.com/docs/api-reference/errorcode.md).
- **max_tokens** — falls back to the model-bank `maxOutput` (131,072 on MiniMax-M4; 32,768 on MiniMax-M3) when omitted.

The full mobile Connectivity Check investigation, diagnostic decision tree,
and physical-device acceptance record are in
[MiniMax mobile Connectivity Check — end-to-end lesson](minimax-mobile-connectivity.md).

### DeepSeek

`deepseek` (`packages/model-runtime/src/providers/deepseek/index.ts`) uses two upstream routes. `LobeDeepSeekAI` sends ordinary turns through the OpenAI-compatible factory to Chat Completions (`buildDeepSeekPayload`). When `enabledSearch` is set, it sends the turn to DeepSeek's Anthropic Messages endpoint instead. That endpoint is `toDeepSeekAnthropicBaseURL(baseURL)`: the configured base URL with a trailing `/v1` removed and `/anthropic` appended. The turn runs on `DeepSeekAnthropicSearchAI`, a `LobeAnthropicAI` subclass with `id: deepseek`. The built-in search toggle defaults to on for providers `deepseek` and `anthropic` only: `resolveUseModelBuiltinSearch` (`src/helpers/modelNativeSearch.ts`) returns the saved `useModelBuiltinSearch`, or `true` for those two providers when nothing is saved. `anthropiccompatible` stays off because a third-party gateway may not run the `web_search` server tool. Request shaping, both browser send paths, and the search panel read it.

- **Why** — DeepSeek's built-in search is a server tool. Chat Completions rejects `tools[].type: web_search` with 400. The Responses API ignores it on `deepseek-flash`. Anthropic Messages with `web_search_20250305` runs it on both `deepseek-flash` and `deepseek-v4-pro` (live-probed 2026-11-07). DeepSeek runs the search and streams `server_tool_use` plus `web_search_tool_result` blocks. `AnthropicStream` passes those through as data, so the conversation loop never executes them.
- **Payload** — the shared Anthropic builder adds `web_search_20250305`. `shapeDeepSeekAnthropicParams` then adjusts the Claude-oriented output: it maps `reasoning_effort` to `output_config.effort` when thinking is on, and keeps the raw 0–2 `temperature` when thinking is off, because the builder halves it. It drops `max_tokens` when the caller sent none, so DeepSeek applies its default as it does on Chat Completions.
- **Not migrated** — model fetch, `generateObject`, and non-search chat stay on Chat Completions. `/anthropic/v1/models` returns 404. A forced `tool_choice`, which is how Anthropic `generateObject` gets structured output, returns 400 "Thinking mode does not support this tool_choice", because DeepSeek turns thinking on by default.
- **Citations** — DeepSeek ignores text-block `citations`, and `AnthropicStream` does not turn `web_search_tool_result` into grounding. A search answer therefore carries URLs only inline in its text.
- **Usage** — DeepSeek reports the search-result input tokens only in the final `message_delta.usage` (7,996 versus 300 at `message_start` in a probe), and its guide says to use that event as the request total. For `provider: 'deepseek'`, `convertAnthropicUsage` (`core/usageConverters/anthropic.ts`) takes input, cache, and output counts from that event instead of merging it into `message_start`. Other Anthropic-route providers keep the merge. The per-search fee is not in the cost.
- **Debug** — search turns log under `DEBUG_ANTHROPIC_CHAT_COMPLETION=1`, not `DEBUG_DEEPSEEK_CHAT_COMPLETION`. `ANTHROPIC_MAX_USES` also caps searches per DeepSeek search turn.

### Provider brand icons (all providers)

Standing policy: **always vendor brand marks into the repo** for first-class providers. Do not ship a letter fallback waiting on a CDN or an `@lobehub/icons` major bump. Preferred layout: `public/icons/providers/<id>.*` plus optional inline mono SVG for `currentColor` / dark mode; wire through `ProviderBrandIcon` / `ModelBrandIcon`. Agent rule: **`.cursor/rules/provider-icons.mdc`**.

Responses API and Anthropic Messages exist on the Xiaomi platform but are out of scope for this adapter.

## Model fetch normalization

Providers that expose `/models` can return new model ids before ChatHub's built-in model list is refreshed. The runtime still needs to normalize fetched ids through provider-specific capability rules so the UI can detect function calling, reasoning, vision, video, search, and image-output support.

DeepSeek, MiniMax, Moonshot, StepFun, Xiaomi MiMo, and Zhipu use provider-specific model fetchers rather than a raw generic list. The fetchers call the shared model parser with provider configs, and the database repository adds read-time-only `settings.extendParams` for fetched models where the remote model table cannot store option-panel settings. This keeps fetched DeepSeek V4, MiniMax M-series, Xiaomi MiMo V2.5 / V2.6, and OpenAI/Azure GPT-5.x models usable in the model option panel, while Moonshot Kimi K2.7 Code and Kimi K3 remain reasoning-capable without a toggle because the provider forces thinking/preserved reasoning. Fetched Zhipu GLM reasoning models infer `enableReasoning` + `zhipuPreservedThinking` (plus `zhipuReasoningEffort` for `glm-5.2` and above); fetched `glm-5.3*` ids get `zhipuReasoningEffort` + `zhipuPreservedThinking` only (thinking forced). Fetched leftover `glm-4.7*` infer Preserved Thinking only and still force thinking in the Zhipu adapter. Fetched `deepseek-flash` (and leftover `deepseek-v4-flash` / `deepseek-v4-flash-vision-exp`) gets vision from the DeepSeek `flash` / `vision` keywords. Fetched K3 / K2.7 variants receive reasoning, vision, and video capabilities from the Moonshot keyword normalizer when an exact built-in card is unavailable. Fetched leftover `kimi-k2.5` still infers `enableReasoning`.

Simple-completion sampling (`src/helpers/contextCompaction.ts`) reads `LOBE_DEFAULT_MODEL_LIST` independently of fetched DB cards. Native DeepSeek saved ids `deepseek-v4-flash` and `deepseek-v4-flash-vision-exp` reuse the `deepseek-flash` card for thinking-off and the 1M summarizer window; the request still sends the saved id. Foreign providers do not inherit that alias.

## Provider request debug

Moonshot, MiniMax, DeepSeek, Xiaomi MiMo, StepFun, Zhipu, and Anthropic-compatible troubleshooting can use provider-specific chat debug flags. In addition to the existing raw payload/stream logs, these flags emit a structured `[provider-debug:request]` summary with hashed endpoint origin/path, path depth, query-key names, upstream route, model, turn shape, tool count/fingerprint, and payload fingerprint. URL credentials, hosts, path segments, query values, authorization secrets, and tool names are omitted:

- `DEBUG_MOONSHOT_CHAT_COMPLETION=1`
- `DEBUG_MINIMAX_CHAT_COMPLETION=1`
- `DEBUG_DEEPSEEK_CHAT_COMPLETION=1`
- `DEBUG_MIMO_CHAT_COMPLETION=1`
- `DEBUG_STEPFUN_CHAT_COMPLETION=1`
- `DEBUG_ANTHROPICCOMPATIBLE_CHAT_COMPLETION=1`
- `DEBUG_ZHIPU_CHAT_COMPLETION=1`

Use this first for endpoint/path problems such as `url.not_found`, then inspect the full payload/stream logs only if the structured request shape is not enough. Those logs are one-record-per-line JSON: the request logs a `[requestPayload]` marker followed by the entire payload as a single compact JSON line, and streams log `[stream start]` / `[stream finished]` markers with delta chunks merged into one consolidated JSON record of the assembled response (id, model, finish reason, text, reasoning, tool calls, usage) — only chunks of unrecognized shape are logged individually. The full debug logs can include prompt and response content.

## Context export request boundary

The runtime exposes an isolated `onRequestPrepared` callback on chat and
structured-output options. Provider adapters invoke it immediately before the
SDK/client dispatch, after the provider-native semantic request has been built.
The callback receives the request object and logical API mode, but not request
options, credentials, headers, base URLs, abort signals, or transport metadata.

This boundary supports Context Export without changing normal generation. The
OpenAI-compatible factory covers Chat Completions and Responses requests;
Anthropic Messages, Google/Vertex `generateContent`, Azure OpenAI, and Azure AI
invoke the same callback in their provider-specific dispatch paths. DeepSeek,
MiniMax, and Moonshot builders remain upstream of the shared compatible runtime
boundary, so their native request fields are captured after those conversions.

For streamed chat routes, the sanitized snapshot is framed as a dedicated
`context_snapshot` SSE event before the first upstream content event. Browser
direct calls and server routes use the same event contract. A stream that ends
before request preparation closes without waiting for a snapshot. If dispatch
rejects after `onRequestPrepared`, browser-direct and server routes return an
`error` snapshot containing the sanitized prepared request. Structured-output
supervisor captures use the same rule through the capture-aware tRPC procedure:
the snapshot is delivered before the provider error is propagated to supervisor
handling.

The semantic request is intentionally not a byte-level HTTP dump. SDK
serialization, authentication, headers, endpoint selection, and network
transport happen after this callback. The client sanitizes the captured object
before storing it in transient Zustand state; raw snapshots are not logged,
traced, persisted, or written to message metadata. Sanitization redacts
provider-native inline media content in `inlineData.data`, `inline_data.data`,
`source.data`, and `inputAudio.data`, in addition to `data:` URLs. It does not
remove ordinary tool argument fields merely because they are named `data`.
JSON Schema name maps retain their keys so tool contracts are represented
faithfully, while sensitive request fields within schema values remain subject
to recursive sanitization. Browser-direct capture wrapping preserves the
original provider error classification alongside the exported error snapshot.
Capture metadata keeps the selected provider ID separate from the runtime
adapter used to execute the request.

Be careful when editing this area because it affects:

- streaming and non-streaming request behavior
- model selection for chat vs. non-chat models
- response cache hints and cache stability
- error translation and provider-specific fallbacks
- Responses API routing via `useResponse` and `useResponseModels`

## Change guidance

If you modify provider support, update the tests next to the implementation. The current repo already has provider-focused tests in:

- `packages/model-runtime/src/core/openaiCompatibleFactory/index.test.ts`
- `packages/model-runtime/src/core/streams/openai/responsesStream.test.ts`
- `packages/model-runtime/src/providers/openai/index.test.ts`
- `packages/model-runtime/src/providers/google/index.test.ts`
- `packages/model-runtime/src/providers/zhipu/index.test.ts`
- `packages/model-runtime/src/providerTestUtils.test.ts`

For changes tied to the OpenAI SDK upgrade path, pay special attention to error-shape assertions and any stream fixtures that depend on Responses annotations or usage payloads.

## Key source references

- `packages/model-runtime/package.json`
- `packages/model-runtime/src/core/openaiCompatibleFactory/index.ts`
- `packages/model-runtime/src/core/streams/openai/responsesStream.ts`
- `packages/model-runtime/src/core/contextBuilders/anthropic.ts`
- `packages/model-runtime/src/utils/handleOpenAIError.ts`
- `src/server/modules/ModelRuntime/index.ts`

Durable chat generation reuses this runtime from Graphile Worker. See
[Durable conversation generation](durable-conversation-generation.md).

Per-user ChatGPT / Codex subscription tokens and the unofficial
`chatgpt.com/backend-api/codex/responses` path are documented in
[OpenAI Codex OAuth](openai-codex-oauth.md).

Per-user SuperGrok device-code tokens and the unofficial
`cli-chat-proxy.grok.com` overlay are documented in
[xAI SuperGrok OAuth](xai-oauth.md).

Native provider balance, plan quota, and admin-key spend shown in Settings are
documented in [Provider balance and usage](provider-usage.md).

Native xAI `/v1/responses` uses `max_output_tokens`, not Chat Completions
`max_tokens` ([xAI comparison](https://docs.x.ai/developers/model-capabilities/text/comparison)).
The factory remaps the generic budget the same way as native OpenAI. Sending
`max_tokens` on xAI Responses is HTTP 400.
