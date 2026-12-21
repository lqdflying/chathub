/* eslint-disable sort-keys-fix/sort-keys-fix , typescript-sort-keys/interface */
import { SkillMessageMetadata } from '../../skill';

export interface ModelTokensUsage {
  // Input tokens breakdown
  /**
   * user prompt input
   */
  // Input cache tokens
  inputCachedTokens?: number;
  inputCacheMissTokens?: number;
  inputWriteCacheTokens?: number;

  inputTextTokens?: number;
  /**
   * user prompt image
   */
  inputImageTokens?: number;
  inputAudioTokens?: number;
  /**
   * currently only pplx has citation_tokens
   */
  inputCitationTokens?: number;

  // Output tokens breakdown
  outputTextTokens?: number;
  outputImageTokens?: number;
  outputAudioTokens?: number;
  outputReasoningTokens?: number;

  // Prediction tokens
  acceptedPredictionTokens?: number;
  rejectedPredictionTokens?: number;

  // Total tokens
  // TODO: make all following fields required
  totalInputTokens?: number;
  totalOutputTokens?: number;
  totalTokens?: number;
}

export interface ModelUsage extends ModelTokensUsage {
  /**
   * dollar
   */
  cost?: number;
}

export interface ModelPerformance {
  /**
   * tokens per second
   */
  tps?: number;
  /**
   * time to first token (ms)
   */
  ttft?: number;
  /**
   * from output start to output finish (ms)
   */
  duration?: number;
  /**
   * from input start to output finish (ms)
   */
  latency?: number;
}

export interface ChatImageMessageItemMetadata {
  attempt: number;
  error?: { errorType: string; message?: string; provider?: string };
  imageId?: string;
  prompt: string;
  status: 'pending' | 'success' | 'error' | 'cancelled';
  taskId: string;
}

export interface ChatImageMessageMetadata {
  generation?: { model: string; parameters: Record<string, unknown>; provider: string };
  items: ChatImageMessageItemMetadata[];
  operationId: string;
  version: 1;
}

export interface MessageMetadata extends ModelUsage, ModelPerformance {
  chatImage?: ChatImageMessageMetadata;
  /** Marks tool messages executed by the server so clients receive status only. */
  serverExecuted?: boolean;
  /** Finished server-tool outcome for message reads that do not join plugin state. */
  serverToolSuccess?: boolean;
  knowledge?: { automatic: boolean; notebooks: string[] };
  skills?: SkillMessageMetadata;
}
