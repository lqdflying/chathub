import { z } from 'zod';

import { BaseDataModel } from '@/types/meta';

import { MAX_ACTIVE_SKILLS, isSkillName } from '../skill';

// 类型定义
export type TimeGroupId =
  'today' | 'yesterday' | 'week' | 'month' | `${number}-${string}` | `${number}`;

/* eslint-disable typescript-sort-keys/string-enum */
export enum TopicDisplayMode {
  ByTime = 'byTime',
  Flat = 'flat',
  // AscMessages = 'ascMessages',
  // DescMessages = 'descMessages',
}
/* eslint-enable */

export interface GroupedTopic {
  children: ChatTopic[];
  id: string;
  title?: string;
}

export type MemoryCompactionTrigger = 'manual' | 'message_count' | 'scheduled' | 'token_threshold';

export type MemoryCompactionStatus =
  | 'compacted'
  | 'enqueued'
  | 'failed'
  | 'ineligible'
  | 'not_needed'
  | 'target_unreachable';

export interface MemoryCompactionResult {
  estimatedTokensAfter?: number;
  estimatedTokensBefore?: number;
  highWatermark?: number;
  /** Usable input budget the high watermark was compared against. */
  inputBudget?: number;
  lowWatermark?: number;
  messageCountIncluded?: number;
  reason?: string;
  status: MemoryCompactionStatus;
}

export interface MemoryCompactionDebugEntry {
  at: number;
  compactedThroughMessageId?: string;
  estimatedTokensAfter?: number;
  estimatedTokensBefore?: number;
  highWatermark?: number;
  lowWatermark?: number;
  messageCountIncluded?: number;
  model?: string;
  provider?: string;
  reason?: string;
  status?: MemoryCompactionStatus;
  trigger: MemoryCompactionTrigger;
}

export interface SummaryHistoryOptions {
  estimatedTokensBefore?: number;
  trigger?: MemoryCompactionTrigger;
}

export interface TopicMemoryArchiveEntry {
  at: number;
  summaryExcerpt: string;
  trigger?: MemoryCompactionTrigger;
}

export interface ChatTopicMetadata {
  historySummaryLastMessageId?: string;
  memoryArchives?: TopicMemoryArchiveEntry[];
  memoryDebugLog?: MemoryCompactionDebugEntry[];
  model?: string;
  provider?: string;
  /**
   * Generation boundary for next-request token floors: newest remaining
   * assistant/group (or protected user) at compact time, including an in-flight
   * placeholder. Estimators resolve this id against the full topic, then
   * intersect with the HistoryTruncate window. A missing row fail-closes until
   * the id is rotated to remaining messages or, if none remain, the compaction
   * cursor. Compacted topics without this field persist a one-time migration
   * boundary from the remaining post-cursor window.
   */
  reportedInputTokenFloorAfterMessageId?: string;
  knowledge?: { automatic: boolean; notebooks: string[] };
  skillIds?: string[];
}

const memoryCompactionTriggerSchema = z.enum([
  'manual',
  'message_count',
  'scheduled',
  'token_threshold',
]);
const memoryCompactionStatusSchema = z.enum([
  'compacted',
  'enqueued',
  'failed',
  'ineligible',
  'not_needed',
  'target_unreachable',
]);

export const ChatTopicMetadataSchema = z.object({
  historySummaryLastMessageId: z.string().optional(),
  memoryArchives: z
    .array(
      z.object({
        at: z.number(),
        summaryExcerpt: z.string(),
        trigger: memoryCompactionTriggerSchema.optional(),
      }),
    )
    .optional(),
  memoryDebugLog: z
    .array(
      z.object({
        at: z.number(),
        compactedThroughMessageId: z.string().optional(),
        estimatedTokensAfter: z.number().optional(),
        estimatedTokensBefore: z.number().optional(),
        highWatermark: z.number().optional(),
        lowWatermark: z.number().optional(),
        messageCountIncluded: z.number().optional(),
        model: z.string().optional(),
        provider: z.string().optional(),
        reason: z.string().optional(),
        status: memoryCompactionStatusSchema.optional(),
        trigger: memoryCompactionTriggerSchema,
      }),
    )
    .optional(),
  model: z.string().optional(),
  provider: z.string().optional(),
  reportedInputTokenFloorAfterMessageId: z.string().min(1).optional(),
  knowledge: z.object({ automatic: z.boolean(), notebooks: z.array(z.string().min(1)) }).optional(),
  skillIds: z.array(z.string().refine(isSkillName)).max(MAX_ACTIVE_SKILLS).optional(),
}) satisfies z.ZodType<ChatTopicMetadata>;

export interface ChatTopicSummary {
  content: string;
  model: string;
  provider: string;
}

export interface ChatTopic extends Omit<BaseDataModel, 'meta'> {
  favorite?: boolean;
  historySummary?: string;
  lastActivityAt?: number;
  metadata?: ChatTopicMetadata;
  sessionId?: string;
  title: string;
}

export type ChatTopicMap = Record<string, ChatTopic>;

export interface TopicRankItem {
  count: number;
  id: string;
  sessionId: string | null;
  title: string | null;
}
