import type OpenAI from 'openai';

import { GPT63_ASTRA_MODEL_PATTERN } from '../../const/models';
import {
  createModelCacheDiagnosticCallbacks,
  emitModelCacheRequest,
} from '../../core/cacheDiagnostics';
import { convertOpenAIResponseInputs } from '../../core/contextBuilders/openai';
import { OpenAIResponsesStream } from '../../core/streams';
import type { ChatMethodOptions, ChatStreamPayload, OpenAIChatMessage } from '../../types';
import { AgentRuntimeError } from '../../utils/createError';
import { StreamingResponse } from '../../utils/response';
import {
  classifyCodexMediaType,
  classifyCodexStreamSettled,
  createCodexStreamDiagnostics,
  describeOpenAICodexErrorClass,
  logOpenAICodexDebugSafe,
} from './codexDebug';
import {
  OPENAI_CODEX_BASE_URL,
  OPENAI_CODEX_ORIGINATOR,
  OPENAI_CODEX_USER_AGENT,
} from './codexConstants';

export type CodexResponsesRequest = {
  include: string[];
  input: unknown[];
  instructions?: string;
  model: string;
  prompt_cache_key?: string;
  reasoning?: { effort?: string };
  store: false;
  stream: true;
  text?: { verbosity?: 'high' | 'low' | 'medium' };
  tools?: Array<Record<string, unknown>>;
};

const messageText = (content: OpenAIChatMessage['content']): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && 'text' in part) {
        return typeof part.text === 'string' ? part.text : '';
      }
      return '';
    })
    .filter(Boolean)
    .join('\n');
};

export const buildCodexResponsesUrl = (baseURL = OPENAI_CODEX_BASE_URL) => {
  const normalized = baseURL.replace(/\/+$/, '');
  if (normalized.endsWith('/codex/responses')) return normalized;
  if (normalized.endsWith('/codex')) return `${normalized}/responses`;
  return `${normalized}/codex/responses`;
};

export const buildCodexResponsesHeaders = ({
  accessToken,
  accountId,
  requestId,
}: {
  accessToken: string;
  accountId: string;
  requestId?: string;
}): Record<string, string> => {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    'OpenAI-Beta': 'responses=experimental',
    'User-Agent': OPENAI_CODEX_USER_AGENT,
    accept: 'text/event-stream',
    'chatgpt-account-id': accountId,
    'content-type': 'application/json',
    originator: OPENAI_CODEX_ORIGINATOR,
  };

  if (requestId) {
    headers.session_id = requestId;
    headers['x-client-request-id'] = requestId;
  }

  return headers;
};

export const buildCodexResponsesPayload = async (
  payload: ChatStreamPayload,
  trustedPromptCacheKey?: string,
): Promise<CodexResponsesRequest> => {
  const messages = payload.messages ?? [];
  const instructionMessages = messages.filter(
    (message) => message.role === 'system' || message.role === 'developer',
  );
  const inputMessages = messages.filter(
    (message) => message.role !== 'system' && message.role !== 'developer',
  );
  const instructions =
    instructionMessages.map((message) => messageText(message.content)).filter(Boolean).join('\n\n') ||
    'You are a helpful assistant.';

  // GPT-6.3 Astra renders top-level instructions after the last cacheable input.
  const useDeveloperPrefix = GPT63_ASTRA_MODEL_PATTERN.test(payload.model);
  if (useDeveloperPrefix) {
    inputMessages.unshift({ content: instructions, role: 'developer' });
  }

  const input = await convertOpenAIResponseInputs(inputMessages, 'openai');
  const verbosity = payload.text?.verbosity || payload.verbosity;
  const effort = payload.reasoning?.effort || payload.reasoning_effort;
  const tools: CodexResponsesRequest['tools'] = (payload.tools ?? []).map((tool) => ({
    strict: false,
    type: tool.type,
    ...tool.function,
  }));
  if (payload.enabledSearch) tools.push({ external_web_access: true, type: 'web_search' });

  return {
    include: ['reasoning.encrypted_content'],
    input,
    ...(useDeveloperPrefix ? {} : { instructions }),
    model: payload.model,
    store: false,
    stream: true,
    ...(trustedPromptCacheKey ? { prompt_cache_key: trustedPromptCacheKey } : {}),
    ...(verbosity ? { text: { verbosity } } : {}),
    ...(effort ? { reasoning: { effort } } : {}),
    ...(tools.length ? { tools } : {}),
  };
};

export async function* parseCodexResponsesSse(
  response: Response,
): AsyncGenerator<OpenAI.Responses.ResponseStreamEvent> {
  if (!response.body) return;

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      if (done) buffer += decoder.decode();

      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = done ? '' : (parts.pop() ?? '');

      for (const part of parts) {
        const data = part
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .join('\n');
        if (!data || data === '[DONE]') continue;
        yield JSON.parse(data) as OpenAI.Responses.ResponseStreamEvent;
      }

      if (done) break;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

export const chatWithCodexResponses = async ({
  accessToken,
  accountId,
  payload,
  options,
  fetchFn = fetch,
}: {
  accessToken: string;
  accountId: string;
  fetchFn?: typeof fetch;
  options?: ChatMethodOptions;
  payload: ChatStreamPayload;
}): Promise<Response> => {
  const requestId = options?.trustedPromptCacheKey;
  const body = await buildCodexResponsesPayload(payload, requestId);
  const headers = buildCodexResponsesHeaders({ accessToken, accountId, requestId });
  const url = buildCodexResponsesUrl();
  const startedAt = Date.now();

  await options?.onRequestPrepared?.(body, { apiMode: 'responses' });

  const diagnostics = options?.cacheDiagnostics;
  const requestHash = emitModelCacheRequest(diagnostics, {
    apiType: 'responses',
    cacheMechanism: requestId ? 'request-key' : 'automatic',
    cachePolicy: { promptCacheKey: !!requestId, sessionAffinity: !!requestId, store: body.store },
    cacheSupport: 'supported',
    inputItemCount: body.input.length,
    model: body.model,
    requestFingerprintSource: body,
    stream: body.stream,
    toolCount: body.tools?.length ?? 0,
  });
  const cacheCallbacks = createModelCacheDiagnosticCallbacks(diagnostics, {
    apiType: 'responses',
    cacheSupport: 'supported',
    requestHash,
  });

  const streamDiagnostics = createCodexStreamDiagnostics(startedAt);
  let response: Response;
  try {
    const requestBody = JSON.stringify(body);
    if (streamDiagnostics) {
      logOpenAICodexDebugSafe('chat_request_started', {
        operation: 'chat',
        provider: 'openai',
        requestBytes: new TextEncoder().encode(requestBody).byteLength,
        requestHash,
        webSearchEnabled: !!body.tools?.some((tool) => tool.type === 'web_search'),
      });
    }
    response = await fetchFn(url, {
      body: requestBody,
      headers,
      method: 'POST',
      signal: options?.signal,
    });
  } catch (error) {
    logOpenAICodexDebugSafe('chat_request_settled', {
      durationMs: Date.now() - startedAt,
      errorClass: describeOpenAICodexErrorClass(error),
      outcome: 'transport_error',
      provider: 'openai',
      requestHash,
    });
    await cacheCallbacks?.onError?.(error);
    throw error;
  }

  const mediaType = classifyCodexMediaType(response.headers.get('content-type'));
  logOpenAICodexDebugSafe('chat_request_settled', {
    durationMs: Date.now() - startedAt,
    hasBody: !!response.body,
    httpStatus: response.status,
    mediaType,
    outcome: response.ok ? 'ok' : 'http_error',
    provider: 'openai',
    requestHash,
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    const error = AgentRuntimeError.chat({
      error: {
        message: errorText || `Codex responses failed (HTTP ${response.status}).`,
        status: response.status,
      },
      errorType: 'ProviderBizError',
      provider: 'openai',
    });
    await cacheCallbacks?.onError?.(error);
    throw error;
  }

  const streamStartedAt = Date.now();
  const caller = options?.callback;
  const streamState = {
    cancelled: false,
    logged: false,
    sseEventCount: 0,
    succeeded: false,
    terminalReason: undefined as string | undefined,
  };

  const settleStream = () => {
    if (streamState.logged) return;
    streamState.logged = true;
    const classified = classifyCodexStreamSettled({
      cancelled: streamState.cancelled,
      sseEventCount: streamState.sseEventCount,
      succeeded: streamState.succeeded,
      terminalReason: streamState.terminalReason,
    });
    logOpenAICodexDebugSafe('chat_stream_settled', {
      durationMs: Date.now() - streamStartedAt,
      outcome: classified.outcome,
      provider: 'openai',
      requestHash,
      ...(classified.reason ? { reason: classified.reason } : {}),
      sseEventCount: streamState.sseEventCount,
      ...streamDiagnostics?.summary(),
    });
  };

  async function* countedCodexSse() {
    for await (const event of parseCodexResponsesSse(response)) {
      streamState.sseEventCount += 1;
      streamDiagnostics?.observe(event);
      yield event;
    }
  }

  return StreamingResponse(
    OpenAIResponsesStream(
      countedCodexSse() as any,
      {
        callbacks: {
          ...caller,
          onCompletion: async (data) => {
            streamState.succeeded = true;
            await caller?.onCompletion?.(data);
          },
          onError: async (error, metadata) => {
            streamState.terminalReason = metadata?.terminalReason;
            await cacheCallbacks?.onError?.(error, metadata);
            await caller?.onError?.(error, metadata);
          },
          onFinal: async (data) => {
            try {
              await cacheCallbacks?.onFinal?.(data);
              await caller?.onFinal?.(data);
            } finally {
              settleStream();
            }
          },
        },
        payload: {
          model: payload.model,
          provider: 'openai',
        },
      },
      { requireTerminalEvent: true },
    ),
    {
      headers: options?.headers,
      onCancel: async (reason) => {
        streamState.cancelled = true;
        try {
          await caller?.onCancel?.(reason);
        } finally {
          settleStream();
        }
      },
    },
  );
};
