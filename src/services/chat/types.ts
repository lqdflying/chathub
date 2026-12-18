import { FetchSSEOptions } from '@lobechat/fetch-sse';
import {
  ContextExportJsonValue,
  ContextExportRequestContext,
  ContextExportRequestMetadata,
  TracePayload,
} from '@lobechat/types';

import type { JsonChatCompletionInspection } from './extractJsonChatCompletion';

export interface AgentMemoryPayload {
  dynamicMemory?: string;
  fixedMemory?: string;
  /** Provenance-tagged untrusted entries, rendered in a separate marked section */
  untrustedMemory?: string;
}

export interface FetchOptions extends FetchSSEOptions {
  activatedSkillIds?: string[];
  agentMemory?: AgentMemoryPayload;
  contextExportRequest?: ContextExportRequestContext;
  /** Include the implicit save-memory tool for this request */
  enableMemoryTool?: boolean;
  groupMemberId?: string;
  historySummary?: string;
  isWelcomeQuestion?: boolean;
  onContextEngineered?: (snapshot: {
    engineeredInput: ContextExportJsonValue;
    metadata: ContextExportRequestMetadata;
    request: ContextExportRequestContext;
  }) => void;
  /** Content-free completion shape used by short JSON preset tasks. */
  onJsonResponse?: (inspection: JsonChatCompletionInspection) => void;
  signal?: AbortSignal | undefined;
  trace?: TracePayload;
}
