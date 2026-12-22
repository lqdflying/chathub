/** @vitest-environment node */
import { LOADING_FLAT } from '@lobechat/const';
import { TRPCError } from '@trpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CONVERSATION_GENERATION_CLEANUP_PAGE_SIZE,
  CONVERSATION_GENERATION_SSE_REPLAY_GAP_MAX,
} from './constants';
import { resolveConversationRuntimePayload } from './credentials';
import {
  ConversationGenerationService,
  sweepPendingConversationGenerationJobs,
  sweepStaleConversationGenerationOperations,
} from './service';

const modelMocks = vi.hoisted(() => ({
  bumpRevision: vi.fn(),
  create: vi.fn(),
  finalizeActive: vi.fn(),
  findActiveByLane: vi.fn(),
  findById: vi.fn(),
  findByIdempotencyKey: vi.fn(),
  findMaxLaneGeneration: vi.fn(),
  insertEvent: vi.fn(),
  latestEventId: vi.fn(),
  latestPlanningPhaseEnteredAt: vi.fn(),
  listActiveByUser: vi.fn(),
  listEventsAfter: vi.fn(),
  listPendingWithoutJob: vi.fn(),
  listStaleCancelling: vi.fn(),
  listStaleProcessing: vi.fn(),
  listUncleanedFinished: vi.fn(),
  markPlaceholdersCleaned: vi.fn(),
  releaseIdempotencyKey: vi.fn(),
  requestCancel: vi.fn(),
  requeueStaleProcessing: vi.fn(),
  update: vi.fn(),
}));

const messageMocks = vi.hoisted(() => ({
  create: vi.fn(),
  findById: vi.fn(),
  findChatImageMessagesByOperation: vi.fn(),
  update: vi.fn(),
}));
const asyncTaskMocks = vi.hoisted(() => ({ requestChatImageCancellation: vi.fn() }));

const graphileMocks = vi.hoisted(() => ({
  makeWorkerUtils: vi.fn(),
}));
const toolMocks = vi.hoisted(() => ({
  findUnsupportedConversationTool: vi.fn(),
}));

const bindDbMethod = vi.hoisted(
  () => (fn: (...args: any[]) => unknown) =>
    async function (
      this: { db?: { ensureActive?: () => void; fail?: () => void } },
      ...args: any[]
    ) {
      this.db?.ensureActive?.();
      try {
        return await fn.call(this, ...args);
      } catch (error) {
        this.db?.fail?.();
        throw error;
      }
    },
);

vi.mock('@/database/models/conversationGeneration', () => ({
  ConversationGenerationModel: class {
    constructor(db?: { ensureActive?: () => void; fail?: () => void }) {
      this.db = db;
    }
    db?: { ensureActive?: () => void; fail?: () => void };
    create = bindDbMethod(modelMocks.create);
    bumpRevision = bindDbMethod(modelMocks.bumpRevision);
    finalizeActive = bindDbMethod(modelMocks.finalizeActive);
    findActiveByLane = bindDbMethod(modelMocks.findActiveByLane);
    findById = bindDbMethod(modelMocks.findById);
    findByIdempotencyKey = bindDbMethod(modelMocks.findByIdempotencyKey);
    findMaxLaneGeneration = bindDbMethod(modelMocks.findMaxLaneGeneration);
    insertEvent = bindDbMethod(modelMocks.insertEvent);
    releaseIdempotencyKey = bindDbMethod(modelMocks.releaseIdempotencyKey);
    latestEventId = bindDbMethod(modelMocks.latestEventId);
    latestPlanningPhaseEnteredAt = bindDbMethod(modelMocks.latestPlanningPhaseEnteredAt);
    listActiveByUser = bindDbMethod(modelMocks.listActiveByUser);
    listEventsAfter = bindDbMethod(modelMocks.listEventsAfter);
    listPendingWithoutJob = bindDbMethod(modelMocks.listPendingWithoutJob);
    listStaleCancelling = bindDbMethod(modelMocks.listStaleCancelling);
    listStaleProcessing = bindDbMethod(modelMocks.listStaleProcessing);
    listUncleanedFinished = bindDbMethod(modelMocks.listUncleanedFinished);
    markPlaceholdersCleaned = bindDbMethod(modelMocks.markPlaceholdersCleaned);
    requestCancel = bindDbMethod(modelMocks.requestCancel);
    requeueStaleProcessing = bindDbMethod(modelMocks.requeueStaleProcessing);
    update = bindDbMethod(modelMocks.update);
  },
}));

vi.mock('@/database/models/message', () => ({
  MessageModel: class {
    constructor(db?: { ensureActive?: () => void; fail?: () => void }) {
      this.db = db;
    }
    db?: { ensureActive?: () => void; fail?: () => void };
    create = bindDbMethod(messageMocks.create);
    findById = bindDbMethod(messageMocks.findById);
    findChatImageMessagesByOperation = bindDbMethod(messageMocks.findChatImageMessagesByOperation);
    update = bindDbMethod(messageMocks.update);
  },
}));
vi.mock('@/database/models/asyncTask', () => ({
  AsyncTaskModel: class {
    requestChatImageCancellation = asyncTaskMocks.requestChatImageCancellation;
  },
}));

vi.mock('@/server/services/conversationWriteLock', () => ({
  withConversationWriteLockOrThrow: vi.fn(),
}));

vi.mock('./credentials', () => ({
  resolveConversationRuntimePayload: vi.fn(),
}));
vi.mock('./tools', () => ({
  findUnsupportedConversationTool: toolMocks.findUnsupportedConversationTool,
}));

vi.mock('graphile-worker', () => ({
  makeWorkerUtils: graphileMocks.makeWorkerUtils,
}));

describe('sweepStaleConversationGenerationOperations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    modelMocks.listStaleCancelling.mockResolvedValue([]);
    modelMocks.listStaleProcessing.mockResolvedValue([]);
    modelMocks.insertEvent.mockResolvedValue({ id: 1 });
    modelMocks.update.mockResolvedValue({ id: 'operation-1' });
    modelMocks.findActiveByLane.mockResolvedValue(undefined);
    modelMocks.findByIdempotencyKey.mockResolvedValue(undefined);
    modelMocks.findMaxLaneGeneration.mockResolvedValue(0);
    modelMocks.listPendingWithoutJob.mockResolvedValue([]);
    modelMocks.listUncleanedFinished.mockResolvedValue([]);
    modelMocks.markPlaceholdersCleaned.mockResolvedValue({});
    messageMocks.findChatImageMessagesByOperation.mockResolvedValue([]);
    asyncTaskMocks.requestChatImageCancellation.mockResolvedValue(true);
    toolMocks.findUnsupportedConversationTool.mockResolvedValue(undefined);
  });

  it('atomically returns stale processing attempts to pending and re-enqueues them', async () => {
    const operation = {
      attempt: 2,
      id: 'operation-1',
      laneGeneration: 3,
      revision: 4,
      userId: 'user-1',
    };
    const db = { execute: vi.fn().mockResolvedValue([]) };
    modelMocks.listStaleProcessing.mockResolvedValue([operation]);
    modelMocks.requeueStaleProcessing.mockResolvedValue({
      ...operation,
      revision: 5,
      status: 'pending',
    });

    await sweepStaleConversationGenerationOperations(db as any);

    expect(modelMocks.requeueStaleProcessing).toHaveBeenCalledWith(
      operation.id,
      expect.any(Date),
      expect.objectContaining({ type: 'StaleProcessing' }),
    );
    expect(modelMocks.insertEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: operation.id,
        payload: expect.objectContaining({ status: 'pending' }),
        revision: 5,
        type: 'status',
      }),
    );
    expect(db.execute).toHaveBeenCalledTimes(1);
    expect(modelMocks.update).toHaveBeenCalledWith(operation.id, {
      workerJobId: `${operation.id}:recovery:5`,
    });
  });

  it('finalizes a stale cancelling operation without re-enqueueing it', async () => {
    const operation = {
      attempt: 1,
      id: 'operation-cancelling',
      laneGeneration: 1,
      revision: 2,
      userId: 'user-1',
    };
    const db = { execute: vi.fn() };
    modelMocks.listStaleCancelling.mockResolvedValue([operation]);
    modelMocks.finalizeActive.mockResolvedValue({
      ...operation,
      revision: 3,
      status: 'cancelled',
    });

    await sweepStaleConversationGenerationOperations(db as any);

    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(operation.id, 'cancelled', undefined, {
      attempt: 1,
      laneGeneration: 1,
    });
    expect(modelMocks.insertEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: operation.id,
        revision: 3,
        type: 'done',
      }),
    );
    expect(db.execute).not.toHaveBeenCalled();
  });

  it('fails a stale operation that exhausted its retry budget', async () => {
    const operation = {
      attempt: 8,
      id: 'operation-final-attempt',
      laneGeneration: 1,
      revision: 7,
      userId: 'user-1',
    };
    const db = { execute: vi.fn() };
    modelMocks.listStaleProcessing.mockResolvedValue([operation]);
    modelMocks.finalizeActive.mockResolvedValue({
      ...operation,
      revision: 8,
      status: 'failed',
    });

    await sweepStaleConversationGenerationOperations(db as any);

    expect(modelMocks.requeueStaleProcessing).not.toHaveBeenCalled();
    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(
      operation.id,
      'failed',
      expect.objectContaining({ type: 'StaleProcessing' }),
      { attempt: 8, laneGeneration: 1 },
    );
    expect(db.execute).not.toHaveBeenCalled();
  });

  it('clears tracked child placeholders when a stale cancelling operation is finalized', async () => {
    const child = { content: LOADING_FLAT, id: 'child-stale-cancel' };
    const operation = {
      attempt: 1,
      config: {
        model: 'test-model',
        provider: 'test-provider',
        supervisorChildMessageIds: [child.id],
      },
      id: 'operation-cancelling-children',
      laneGeneration: 1,
      revision: 2,
      userId: 'user-1',
    };
    modelMocks.listStaleCancelling.mockResolvedValue([operation]);
    modelMocks.finalizeActive.mockResolvedValue({
      ...operation,
      revision: 3,
      status: 'cancelled',
    });
    messageMocks.findById.mockImplementation(async (id) => (id === child.id ? child : undefined));
    messageMocks.update.mockImplementation(async (id, value) => {
      if (id === child.id) Object.assign(child, value);
    });

    await sweepStaleConversationGenerationOperations({ execute: vi.fn() } as any);

    expect(child.content).toBe('');
  });

  it('clears tracked child placeholders when a final-attempt stale operation fails', async () => {
    const child = { content: LOADING_FLAT, id: 'child-stale-fail' };
    const operation = {
      attempt: 8,
      config: {
        model: 'test-model',
        provider: 'test-provider',
        supervisorChildMessageIds: [child.id],
      },
      id: 'operation-final-attempt-children',
      laneGeneration: 1,
      revision: 7,
      userId: 'user-1',
    };
    modelMocks.listStaleProcessing.mockResolvedValue([operation]);
    modelMocks.finalizeActive.mockResolvedValue({
      ...operation,
      revision: 8,
      status: 'failed',
    });
    messageMocks.findById.mockImplementation(async (id) => (id === child.id ? child : undefined));
    messageMocks.update.mockImplementation(async (id, value) => {
      if (id === child.id) Object.assign(child, value);
    });

    await sweepStaleConversationGenerationOperations({ execute: vi.fn() } as any);

    expect(child.content).toBe('');
    expect(modelMocks.requeueStaleProcessing).not.toHaveBeenCalled();
  });

  it('clears leftover loading rows on unmarked finished operations after a crash', async () => {
    const pendingCancelChild = { content: LOADING_FLAT, id: 'child-pending-crash' };
    const staleFailChild = { content: LOADING_FLAT, id: 'child-stale-crash' };
    const rows: Record<string, { content: string; id: string }> = {
      [pendingCancelChild.id]: pendingCancelChild,
      [staleFailChild.id]: staleFailChild,
    };
    modelMocks.listUncleanedFinished.mockResolvedValueOnce([
      {
        assistantMessageId: null,
        config: {
          model: 'test-model',
          provider: 'test-provider',
          supervisorChildMessageIds: [pendingCancelChild.id],
        },
        finishedAt: new Date(),
        id: 'operation-pending-cancel-crash',
        status: 'cancelled',
        userId: 'user-1',
      },
      {
        assistantMessageId: null,
        config: {
          model: 'test-model',
          provider: 'test-provider',
          supervisorChildMessageIds: [staleFailChild.id],
        },
        finishedAt: new Date(),
        id: 'operation-stale-fail-crash',
        status: 'failed',
        userId: 'user-1',
      },
    ]);
    messageMocks.findById.mockImplementation(async (id) => rows[id]);
    messageMocks.update.mockImplementation(async (id, value) => {
      if (rows[id]) Object.assign(rows[id], value);
    });

    await sweepStaleConversationGenerationOperations({ execute: vi.fn() } as any);

    expect(modelMocks.finalizeActive).not.toHaveBeenCalled();
    expect(pendingCancelChild.content).toBe('');
    expect(staleFailChild.content).toBe('');
    expect(modelMocks.markPlaceholdersCleaned).toHaveBeenCalledWith(
      'operation-pending-cancel-crash',
    );
    expect(modelMocks.markPlaceholdersCleaned).toHaveBeenCalledWith('operation-stale-fail-crash');
  });

  it('pages through unmarked terminal jobs so the oldest leftover is still cleared', async () => {
    const leftover = { content: LOADING_FLAT, id: 'oldest-child' };
    const oldestFinishedAt = new Date('2026-01-01T00:00:00.000Z');
    const tiedFinishedAt = new Date('2026-06-01T00:00:00.000Z');
    const newestFinishedAt = new Date('2026-08-01T00:00:00.000Z');
    const oldest = {
      assistantMessageId: null,
      config: {
        model: 'test-model',
        provider: 'test-provider',
        supervisorChildMessageIds: [leftover.id],
      },
      finishedAt: oldestFinishedAt,
      id: 'operation-oldest',
      status: 'failed',
      userId: 'user-1',
    };
    const tied = Array.from({ length: 2 }, (_, index) => ({
      assistantMessageId: null,
      config: { model: 'test-model', provider: 'test-provider' },
      finishedAt: tiedFinishedAt,
      id: `operation-tied-${index}`,
      status: 'succeeded',
      userId: 'user-1',
    }));
    const newer = Array.from(
      { length: CONVERSATION_GENERATION_CLEANUP_PAGE_SIZE - 1 },
      (_, index) => ({
        assistantMessageId: null,
        config: { model: 'test-model', provider: 'test-provider' },
        finishedAt: new Date(newestFinishedAt.getTime() + index),
        id: `operation-new-${String(index).padStart(3, '0')}`,
        status: 'succeeded',
        userId: 'user-1',
      }),
    );
    const all = [oldest, ...tied, ...newer].sort((left, right) => {
      const time = left.finishedAt.getTime() - right.finishedAt.getTime();
      if (time !== 0) return time;
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    });
    expect(all).toHaveLength(CONVERSATION_GENERATION_CLEANUP_PAGE_SIZE + 2);

    modelMocks.listUncleanedFinished.mockImplementation(async ({ after, limit = 100 } = {}) => {
      const start = after
        ? all.findIndex(
            (row) =>
              row.finishedAt.getTime() > after.finishedAt.getTime() ||
              (row.finishedAt.getTime() === after.finishedAt.getTime() && row.id > after.id),
          )
        : 0;
      const from = start < 0 ? all.length : start;
      return all.slice(from, from + limit);
    });
    modelMocks.findById.mockImplementation(async (id) => all.find((row) => row.id === id));
    messageMocks.findById.mockImplementation(async (id) =>
      id === leftover.id ? leftover : undefined,
    );
    messageMocks.update.mockImplementation(async (id, value) => {
      if (id === leftover.id) Object.assign(leftover, value);
    });

    await sweepStaleConversationGenerationOperations({ execute: vi.fn() } as any);

    expect(modelMocks.listUncleanedFinished.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(modelMocks.listUncleanedFinished.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        after: undefined,
        limit: CONVERSATION_GENERATION_CLEANUP_PAGE_SIZE,
      }),
    );
    expect(modelMocks.listUncleanedFinished.mock.calls[1]?.[0]?.after).toEqual({
      finishedAt: all[CONVERSATION_GENERATION_CLEANUP_PAGE_SIZE - 1]?.finishedAt,
      id: all[CONVERSATION_GENERATION_CLEANUP_PAGE_SIZE - 1]?.id,
    });
    expect(leftover.content).toBe('');
    expect(modelMocks.markPlaceholdersCleaned).toHaveBeenCalledWith('operation-oldest');
    expect(modelMocks.markPlaceholdersCleaned).toHaveBeenCalledTimes(all.length);
  });

  const ABORTED_TRANSACTION_MESSAGE =
    'current transaction is aborted, commands ignored until end of transaction block';

  type AbortAwareHandle = {
    aborted: boolean;
    applyMutation: (apply: () => void, revert: () => void) => void;
    ensureActive: () => void;
    fail: () => void;
    rollbackMutations: () => void;
    transaction: <T>(callback: (trx: AbortAwareHandle) => Promise<T>) => Promise<T>;
  };

  const createAbortAwareHandle = (parent?: AbortAwareHandle): AbortAwareHandle => {
    const mutations: Array<() => void> = [];
    const handle: AbortAwareHandle = {
      aborted: false,
      applyMutation(apply, revert) {
        handle.ensureActive();
        apply();
        mutations.push(revert);
      },
      ensureActive() {
        if (handle.aborted || parent?.aborted) {
          throw new Error(ABORTED_TRANSACTION_MESSAGE);
        }
      },
      fail() {
        handle.aborted = true;
      },
      rollbackMutations() {
        while (mutations.length > 0) {
          mutations.pop()?.();
        }
      },
      async transaction(callback) {
        handle.ensureActive();
        const nested = createAbortAwareHandle(handle);
        try {
          const result = await callback(nested);
          if (nested.aborted) {
            nested.rollbackMutations();
            throw new Error(ABORTED_TRANSACTION_MESSAGE);
          }
          return result;
        } catch (error) {
          nested.aborted = true;
          nested.rollbackMutations();
          throw error;
        }
      },
    };
    return handle;
  };

  const createPoisonSweepRows = () => {
    const leftover = { content: LOADING_FLAT, id: 'later-child' };
    const poisonChild = { content: LOADING_FLAT, id: 'poison-child' };
    const oldestFinishedAt = new Date('2026-01-01T00:00:00.000Z');
    const newerFinishedAt = new Date('2026-08-01T00:00:00.000Z');
    const oldest = {
      assistantMessageId: null,
      config: {
        model: 'test-model',
        provider: 'test-provider',
        supervisorChildMessageIds: [poisonChild.id],
      },
      finishedAt: oldestFinishedAt,
      id: 'operation-oldest',
      status: 'failed',
      userId: 'user-1',
    };
    const newer = Array.from({ length: CONVERSATION_GENERATION_CLEANUP_PAGE_SIZE }, (_, index) => ({
      assistantMessageId: null,
      config:
        index === CONVERSATION_GENERATION_CLEANUP_PAGE_SIZE - 1
          ? {
              model: 'test-model',
              provider: 'test-provider',
              supervisorChildMessageIds: [leftover.id],
            }
          : { model: 'test-model', provider: 'test-provider' },
      finishedAt: new Date(newerFinishedAt.getTime() + index),
      id: `operation-new-${String(index).padStart(3, '0')}`,
      status: 'succeeded',
      userId: 'user-1',
    }));
    const all = [oldest, ...newer];
    return { all, laterId: newer.at(-1)?.id, leftover, oldest, poisonChild };
  };

  const mockUncleanedKeyset = (all: Array<{ finishedAt: Date; id: string }>) => {
    modelMocks.listUncleanedFinished.mockImplementation(async ({ after, limit = 100 } = {}) => {
      const start = after
        ? all.findIndex(
            (row) =>
              row.finishedAt.getTime() > after.finishedAt.getTime() ||
              (row.finishedAt.getTime() === after.finishedAt.getTime() && row.id > after.id),
          )
        : 0;
      const from = start < 0 ? all.length : start;
      return all.slice(from, from + limit);
    });
  };

  it('rolls a failed leftover read back to a savepoint so later page rows still commit', async () => {
    const { all, laterId, leftover, poisonChild } = createPoisonSweepRows();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    mockUncleanedKeyset(all);
    modelMocks.findById.mockImplementation(async (id) => all.find((row) => row.id === id));
    messageMocks.findById.mockImplementation(async (id) => {
      if (id === poisonChild.id) throw new Error('poison cleanup');
      return id === leftover.id ? leftover : undefined;
    });
    messageMocks.update.mockImplementation(async (id, value) => {
      if (id === leftover.id) Object.assign(leftover, value);
    });

    await expect(
      sweepStaleConversationGenerationOperations(createAbortAwareHandle() as any),
    ).resolves.toBeUndefined();

    expect(modelMocks.listUncleanedFinished.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(leftover.content).toBe('');
    expect(modelMocks.markPlaceholdersCleaned).not.toHaveBeenCalledWith('operation-oldest');
    expect(modelMocks.markPlaceholdersCleaned).toHaveBeenCalledWith(laterId);
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('rolls a failed leftover marker write back to a savepoint so later page rows still commit', async () => {
    const { all, laterId, leftover, poisonChild } = createPoisonSweepRows();
    const cleanedIds = new Set<string>();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    mockUncleanedKeyset(all);
    modelMocks.findById.mockImplementation(async (id) => all.find((row) => row.id === id));
    modelMocks.markPlaceholdersCleaned.mockImplementation(async function (
      this: { db?: AbortAwareHandle },
      id: string,
    ) {
      if (id === 'operation-oldest') throw new Error('marker write failed');
      const apply = () => cleanedIds.add(id);
      const revert = () => cleanedIds.delete(id);
      if (typeof this.db?.applyMutation === 'function') {
        this.db.applyMutation(apply, revert);
      } else {
        apply();
      }
      return { id };
    });
    messageMocks.findById.mockImplementation(async (id) => {
      if (id === poisonChild.id) return poisonChild;
      return id === leftover.id ? leftover : undefined;
    });
    messageMocks.update.mockImplementation(async function (
      this: { db?: AbortAwareHandle },
      id: string,
      value: { content?: string },
    ) {
      const target =
        id === leftover.id ? leftover : id === poisonChild.id ? poisonChild : undefined;
      if (!target) return;
      const previousContent = target.content;
      const apply = () => Object.assign(target, value);
      const revert = () => {
        target.content = previousContent;
      };
      if (typeof this.db?.applyMutation === 'function') {
        this.db.applyMutation(apply, revert);
      } else {
        apply();
      }
    });

    await expect(
      sweepStaleConversationGenerationOperations(createAbortAwareHandle() as any),
    ).resolves.toBeUndefined();

    expect(modelMocks.listUncleanedFinished.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(poisonChild.content).toBe(LOADING_FLAT);
    expect(cleanedIds.has('operation-oldest')).toBe(false);
    expect(leftover.content).toBe('');
    expect(cleanedIds.has(laterId!)).toBe(true);
    expect(modelMocks.markPlaceholdersCleaned).toHaveBeenCalledWith('operation-oldest');
    expect(modelMocks.markPlaceholdersCleaned).toHaveBeenCalledWith(laterId);
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe('ConversationGenerationService.enqueueInTransaction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    messageMocks.findChatImageMessagesByOperation.mockResolvedValue([]);
    modelMocks.findActiveByLane.mockResolvedValue(undefined);
    modelMocks.findByIdempotencyKey.mockReset();
    modelMocks.findByIdempotencyKey.mockResolvedValue(undefined);
    modelMocks.findMaxLaneGeneration.mockResolvedValue(0);
    modelMocks.listPendingWithoutJob.mockResolvedValue([]);
    modelMocks.releaseIdempotencyKey.mockReset();
    modelMocks.releaseIdempotencyKey.mockResolvedValue(undefined);
    modelMocks.create.mockReset();
    modelMocks.update.mockImplementation(async (id, value) => ({ id, ...value }));
  });

  const input = {
    config: { model: 'model-1', provider: 'provider-1', title: { topicId: 'topic-1' } },
    idempotencyKey: 'request-key-123',
    kind: 'topic_title' as const,
    sessionId: 'session-1',
    topicId: 'topic-1',
  };

  it('returns the existing operation from the locked transaction before writing', async () => {
    const existing = {
      ...input,
      id: 'operation-existing',
      lane: 'user-1:session:session-1:topic-1:main:topic_title',
      laneGeneration: 1,
      status: 'processing',
      userId: 'user-1',
    };
    const db = { execute: vi.fn() };
    modelMocks.findByIdempotencyKey.mockResolvedValue(existing);

    const result = await new ConversationGenerationService(
      db as any,
      'user-1',
    ).enqueueInTransaction(db as any, input);

    expect(result).toBe(existing);
    expect(modelMocks.create).not.toHaveBeenCalled();
    expect(db.execute).not.toHaveBeenCalled();
  });

  it('returns a terminal operation for the same request key', async () => {
    const existing = {
      ...input,
      id: 'operation-succeeded',
      lane: 'user-1:session:session-1:topic-1:main:topic_title',
      laneGeneration: 1,
      status: 'succeeded',
      userId: 'user-1',
    };
    const db = { execute: vi.fn() };
    modelMocks.findByIdempotencyKey.mockResolvedValue(existing);

    const result = await new ConversationGenerationService(
      db as any,
      'user-1',
    ).enqueueInTransaction(db as any, input);

    expect(result).toBe(existing);
    expect(modelMocks.create).not.toHaveBeenCalled();
  });

  it('retries memory_compaction after a failed idempotent key by retiring the old key', async () => {
    const compactionInput = {
      config: {
        compaction: {
          candidateMessageIds: ['m1'],
          expectedFingerprint: 'a'.repeat(64),
          expectedHistorySummary: '',
          trigger: 'token_threshold' as const,
        },
        model: 'deepseek-v4-flash',
        provider: 'deepseek',
      },
      idempotencyKey: 'compaction:topic-1:fpxxxxxxxx',
      kind: 'memory_compaction' as const,
      replaceActive: true,
      sessionId: 'session-1',
      topicId: 'topic-1',
    };
    const existing = {
      ...compactionInput,
      id: 'operation-failed',
      lane: 'user-1:session:session-1:topic-1:main:memory_compaction',
      laneGeneration: 1,
      status: 'failed',
      userId: 'user-1',
    };
    const db = { execute: vi.fn().mockResolvedValue([{ workerJobId: '77' }]) };
    modelMocks.findByIdempotencyKey.mockResolvedValueOnce(existing).mockResolvedValue(undefined);
    modelMocks.releaseIdempotencyKey.mockResolvedValue({
      ...existing,
      idempotencyKey: `${compactionInput.idempotencyKey}:retired:operation-failed`,
    });
    modelMocks.create.mockResolvedValue({
      ...compactionInput,
      id: 'operation-retry',
      lane: existing.lane,
      laneGeneration: 2,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    });

    const result = await new ConversationGenerationService(
      db as any,
      'user-1',
    ).enqueueInTransaction(db as any, compactionInput);

    expect(modelMocks.releaseIdempotencyKey).toHaveBeenCalledWith(
      'operation-failed',
      compactionInput.idempotencyKey,
    );
    expect(modelMocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: compactionInput.idempotencyKey,
        kind: 'memory_compaction',
      }),
    );
    expect(db.execute).toHaveBeenCalled();
    expect(result).toMatchObject({ id: 'operation-retry' });
  });

  it('still replays a succeeded memory_compaction for the same key', async () => {
    const compactionInput = {
      config: { model: 'deepseek-v4-flash', provider: 'deepseek' },
      idempotencyKey: 'compaction:topic-1:fpsuccess',
      kind: 'memory_compaction' as const,
      sessionId: 'session-1',
      topicId: 'topic-1',
    };
    const existing = {
      ...compactionInput,
      id: 'operation-ok',
      lane: 'user-1:session:session-1:topic-1:main:memory_compaction',
      laneGeneration: 1,
      status: 'succeeded',
      userId: 'user-1',
    };
    const db = { execute: vi.fn() };
    modelMocks.findByIdempotencyKey.mockResolvedValue(existing);

    const result = await new ConversationGenerationService(
      db as any,
      'user-1',
    ).enqueueInTransaction(db as any, compactionInput);

    expect(result).toBe(existing);
    expect(modelMocks.releaseIdempotencyKey).not.toHaveBeenCalled();
    expect(modelMocks.create).not.toHaveBeenCalled();
  });

  it('creates a new operation when a later action uses a different request key', async () => {
    const db = { execute: vi.fn().mockResolvedValue([{ workerJobId: '99' }]) };
    modelMocks.findByIdempotencyKey.mockResolvedValue(undefined);
    modelMocks.create.mockResolvedValue({
      ...input,
      id: 'operation-later',
      idempotencyKey: 'topic-title:topic-1:req-laterxxxxxxxx',
      lane: 'lane-1',
      laneGeneration: 2,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    });

    await new ConversationGenerationService(db as any, 'user-1').enqueueInTransaction(db as any, {
      ...input,
      idempotencyKey: 'topic-title:topic-1:req-laterxxxxxxxx',
    });

    expect(modelMocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: 'topic-title:topic-1:req-laterxxxxxxxx',
      }),
    );
    expect(db.execute).toHaveBeenCalled();
  });

  it('lets a transactional Graphile enqueue failure roll back without opening a fallback connection', async () => {
    const db = { execute: vi.fn().mockRejectedValue(new Error('transaction aborted')) };
    modelMocks.create.mockResolvedValue({
      ...input,
      attempt: 0,
      id: 'operation-new',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    });

    await expect(
      new ConversationGenerationService(db as any, 'user-1').enqueueInTransaction(db as any, input),
    ).rejects.toThrow('transaction aborted');

    expect(graphileMocks.makeWorkerUtils).not.toHaveBeenCalled();
    expect(modelMocks.update).not.toHaveBeenCalled();
  });

  it('records the real Graphile job id before the transaction completes', async () => {
    const db = { execute: vi.fn().mockResolvedValue([{ workerJobId: '42' }]) };
    modelMocks.create.mockResolvedValue({
      ...input,
      attempt: 0,
      id: 'operation-new',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    });

    const result = await new ConversationGenerationService(
      db as any,
      'user-1',
    ).enqueueInTransaction(db as any, input);

    expect(modelMocks.update).toHaveBeenCalledWith('operation-new', { workerJobId: '42' });
    expect(result).toMatchObject({ id: 'operation-new', workerJobId: '42' });
  });

  it('persists inbox sessionId as undefined so message queries match IS NULL rows', async () => {
    const db = { execute: vi.fn().mockResolvedValue([{ workerJobId: '45' }]) };
    modelMocks.create.mockImplementation(async (value) => ({
      ...value,
      attempt: 0,
      id: 'operation-inbox',
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    }));

    await new ConversationGenerationService(db as any, 'user-1').enqueueInTransaction(db as any, {
      ...input,
      sessionId: 'inbox',
    });

    expect(modelMocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: undefined,
      }),
    );
    expect(modelMocks.create.mock.calls[0][0].lane).toContain(':session:inbox:');
  });

  it('persists inbox assistant placeholders with sessionId null, never empty string', async () => {
    const db = { execute: vi.fn().mockResolvedValue([{ workerJobId: '46' }]) };
    messageMocks.create.mockResolvedValue({ id: 'asst-inbox' });
    modelMocks.create.mockImplementation(async (value) => ({
      ...value,
      attempt: 0,
      id: 'operation-inbox-chat',
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    }));

    await new ConversationGenerationService(db as any, 'user-1').enqueueInTransaction(db as any, {
      ...input,
      kind: 'chat',
      sessionId: 'inbox',
    });

    expect(messageMocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'assistant', sessionId: null }),
    );
    expect(messageMocks.create.mock.calls[0][0].sessionId).not.toBe('');
  });

  it('does not create an assistant placeholder for an image retry', async () => {
    const db = { execute: vi.fn().mockResolvedValue([{ workerJobId: '47' }]) };
    modelMocks.create.mockImplementation(async (value) => ({
      ...value,
      id: 'operation-image-retry',
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    }));

    const result = await new ConversationGenerationService(
      db as any,
      'user-1',
    ).enqueueInTransaction(db as any, {
      ...input,
      config: {
        ...input.config,
        imageRetry: { messageId: 'image-tool-1', toolCallId: 'image-call-1' },
      },
      kind: 'chat',
      parentMessageId: 'assistant-1',
    });

    expect(messageMocks.create).not.toHaveBeenCalled();
    expect(modelMocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        assistantMessageId: undefined,
        config: expect.objectContaining({
          imageRetry: { messageId: 'image-tool-1', toolCallId: 'image-call-1' },
        }),
        parentMessageId: 'assistant-1',
      }),
    );
    expect(result).toMatchObject({
      assistantMessageId: undefined,
      id: 'operation-image-retry',
      workerJobId: '47',
    });
  });

  it('cancels and advances the lane generation when replacement is requested', async () => {
    const db = { execute: vi.fn().mockResolvedValue([{ workerJobId: '43' }]) };
    modelMocks.findActiveByLane.mockResolvedValue({
      id: 'operation-active',
      laneGeneration: 4,
      status: 'processing',
    });
    modelMocks.findMaxLaneGeneration.mockResolvedValue(4);
    modelMocks.create.mockImplementation(async (value) => ({
      ...value,
      attempt: 0,
      id: 'operation-replacement',
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    }));

    const result = await new ConversationGenerationService(
      db as any,
      'user-1',
    ).enqueueInTransaction(db as any, { ...input, replaceActive: true });

    expect(modelMocks.requestCancel).toHaveBeenCalledWith('operation-active');
    expect(modelMocks.findMaxLaneGeneration).toHaveBeenCalled();
    expect(modelMocks.create).toHaveBeenCalledWith(expect.objectContaining({ laneGeneration: 5 }));
    expect(result).toMatchObject({ id: 'operation-replacement', workerJobId: '43' });
  });

  it('does not treat a cancelling predecessor as a blocking lane occupant', async () => {
    const db = { execute: vi.fn().mockResolvedValue([{ workerJobId: '44' }]) };
    modelMocks.findActiveByLane.mockResolvedValue(undefined);
    modelMocks.findMaxLaneGeneration.mockResolvedValue(6);
    modelMocks.create.mockImplementation(async (value) => ({
      ...value,
      attempt: 0,
      id: 'operation-after-cancel',
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    }));

    const result = await new ConversationGenerationService(
      db as any,
      'user-1',
    ).enqueueInTransaction(db as any, { ...input, replaceActive: true });

    expect(modelMocks.requestCancel).not.toHaveBeenCalled();
    expect(modelMocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'topic_title',
        lane: 'user-1:session:session-1:topic-1:main:topic_title',
        laneGeneration: 7,
      }),
    );
    expect(result).toMatchObject({ id: 'operation-after-cancel', workerJobId: '44' });
  });

  it('rejects reuse of an idempotency key for a different request', async () => {
    modelMocks.findByIdempotencyKey.mockResolvedValue({
      config: { model: 'different-model', provider: 'provider-1' },
      id: 'operation-existing',
      kind: 'topic_title',
      lane: 'user-1:session:session-1:topic-1:main:topic_title',
    });

    await expect(
      new ConversationGenerationService({} as any, 'user-1').enqueueInTransaction({} as any, input),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(modelMocks.create).not.toHaveBeenCalled();
  });
});

describe('ConversationGenerationService cancellation and event cursors', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    messageMocks.findChatImageMessagesByOperation.mockResolvedValue([]);
    asyncTaskMocks.requestChatImageCancellation.mockResolvedValue(true);
    modelMocks.insertEvent.mockResolvedValue({ id: 1 });
  });

  it('requests cancellation for every task correlated with the retry operation id', async () => {
    const pending = {
      attempt: 1,
      id: 'operation-images-retry',
      laneGeneration: 1,
      revision: 0,
      status: 'processing',
    };
    modelMocks.findById.mockResolvedValue(pending);
    modelMocks.requestCancel.mockResolvedValue({ ...pending, status: 'cancelling' });
    modelMocks.bumpRevision.mockResolvedValue({ ...pending, revision: 1, status: 'cancelling' });
    messageMocks.findChatImageMessagesByOperation.mockResolvedValue([
      {
        metadata: {
          chatImage: {
            items: [{ taskId: 'task-a-retry' }, { taskId: 'task-b-retry' }],
            operationId: pending.id,
          },
        },
      },
      {
        metadata: {
          chatImage: { items: [{ taskId: 'task-a-retry' }], operationId: pending.id },
        },
      },
    ]);

    await new ConversationGenerationService({} as any, 'user-1').cancel(pending.id);

    expect(messageMocks.findChatImageMessagesByOperation).toHaveBeenCalledWith(pending.id);
    expect(asyncTaskMocks.requestChatImageCancellation).toHaveBeenCalledTimes(2);
    expect(asyncTaskMocks.requestChatImageCancellation).toHaveBeenCalledWith('task-a-retry');
    expect(asyncTaskMocks.requestChatImageCancellation).toHaveBeenCalledWith('task-b-retry');
  });

  it('finalizes a pending cancellation immediately and emits done', async () => {
    const pending = {
      attempt: 0,
      id: 'operation-pending',
      laneGeneration: 2,
      revision: 0,
      status: 'pending',
    };
    modelMocks.findById.mockResolvedValue(pending);
    modelMocks.requestCancel.mockResolvedValue({ ...pending, status: 'cancelling' });
    modelMocks.finalizeActive.mockResolvedValue({
      ...pending,
      revision: 1,
      status: 'cancelled',
    });

    const result = await new ConversationGenerationService({} as any, 'user-1').cancel(pending.id);

    expect(modelMocks.finalizeActive).toHaveBeenCalledWith(pending.id, 'cancelled', undefined, {
      attempt: 0,
      laneGeneration: 2,
    });
    expect(modelMocks.insertEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'done' }));
    expect(result).toMatchObject({ status: 'cancelled' });
  });

  it('clears tracked child placeholders when a pending supervisor job is cancelled', async () => {
    const child = { content: LOADING_FLAT, id: 'child-pending-cancel' };
    const pending = {
      attempt: 1,
      config: {
        model: 'test-model',
        provider: 'test-provider',
        supervisorChildMessageIds: [child.id],
      },
      id: 'operation-pending-children',
      laneGeneration: 2,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    };
    modelMocks.findById.mockResolvedValue(pending);
    modelMocks.requestCancel.mockResolvedValue({ ...pending, status: 'cancelling' });
    modelMocks.finalizeActive.mockResolvedValue({
      ...pending,
      revision: 1,
      status: 'cancelled',
    });
    messageMocks.findById.mockImplementation(async (id) => (id === child.id ? child : undefined));
    messageMocks.update.mockImplementation(async (id, value) => {
      if (id === child.id) Object.assign(child, value);
    });

    await new ConversationGenerationService({} as any, 'user-1').cancel(pending.id);

    expect(child.content).toBe('');
  });

  it('resets an event cursor that is ahead of the retained stream', async () => {
    modelMocks.latestEventId.mockResolvedValue(10);

    await expect(
      new ConversationGenerationService({} as any, 'user-1').listEvents(11),
    ).resolves.toEqual({ cursor: 10, events: [], reset: true });
    expect(modelMocks.listEventsAfter).not.toHaveBeenCalled();
  });

  it('live-tails a missing Last-Event-ID instead of replaying history', async () => {
    modelMocks.latestEventId.mockResolvedValue(50);

    await expect(
      new ConversationGenerationService({} as any, 'user-1').listEvents(0),
    ).resolves.toEqual({ cursor: 50, events: [], reset: true });
    expect(modelMocks.listEventsAfter).not.toHaveBeenCalled();
  });

  it('resets when the resume gap exceeds the replay cap', async () => {
    const latest = CONVERSATION_GENERATION_SSE_REPLAY_GAP_MAX + 2;
    modelMocks.latestEventId.mockResolvedValue(latest);

    await expect(
      new ConversationGenerationService({} as any, 'user-1').listEvents(1),
    ).resolves.toEqual({ cursor: latest, events: [], reset: true });
    expect(modelMocks.listEventsAfter).not.toHaveBeenCalled();
  });

  it('pages events after a valid Last-Event-ID', async () => {
    modelMocks.latestEventId.mockResolvedValue(50);
    modelMocks.listEventsAfter.mockResolvedValue([{ id: 11, type: 'status' }]);

    await expect(
      new ConversationGenerationService({} as any, 'user-1').listEvents(10),
    ).resolves.toEqual({
      cursor: 11,
      events: [{ id: 11, type: 'status' }],
      reset: false,
    });
    expect(modelMocks.listEventsAfter).toHaveBeenCalledWith(10, 200);
  });

  it('can page from zero after an empty live-tail on the same connection', async () => {
    modelMocks.latestEventId.mockResolvedValue(3);
    modelMocks.listEventsAfter.mockResolvedValue([{ id: 1, type: 'status' }]);

    await expect(
      new ConversationGenerationService({} as any, 'user-1').listEvents(0, { liveTail: false }),
    ).resolves.toEqual({
      cursor: 1,
      events: [{ id: 1, type: 'status' }],
      reset: false,
    });
    expect(modelMocks.listEventsAfter).toHaveBeenCalledWith(0, 200);
  });
});

describe('sweepPendingConversationGenerationJobs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    modelMocks.update.mockResolvedValue({ id: 'operation-pending' });
  });

  it('re-enqueues pending operations that lost their worker job id', async () => {
    modelMocks.listPendingWithoutJob.mockResolvedValue([
      { id: 'operation-pending', userId: 'user-1' },
    ]);
    const db = { execute: vi.fn().mockResolvedValue([{ workerJobId: '44' }]) };

    await sweepPendingConversationGenerationJobs(db as any);

    expect(db.execute).toHaveBeenCalledOnce();
    expect(modelMocks.update).toHaveBeenCalledWith('operation-pending', {
      workerJobId: '44',
    });
  });
});

describe('CHATHUB_GENERATION_DEBUG instrumentation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    modelMocks.findActiveByLane.mockResolvedValue(undefined);
    modelMocks.findByIdempotencyKey.mockResolvedValue(undefined);
    modelMocks.findMaxLaneGeneration.mockResolvedValue(0);
    modelMocks.update.mockImplementation(async (id, value) => ({ id, ...value }));
    vi.stubEnv('CHATHUB_GENERATION_DEBUG', '1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const findDebugCall = (spy: ReturnType<typeof vi.spyOn>, event: string) =>
    spy.mock.calls.find(([prefix]) => prefix === `[chathub-generation-debug:${event}]`);

  it('emits enqueue_persisted with the client span id and jobAdded true', async () => {
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const db = { execute: vi.fn().mockResolvedValue([{ workerJobId: '42' }]) };
    modelMocks.create.mockResolvedValue({
      attempt: 0,
      config: { model: 'model-1', provider: 'provider-1' },
      id: 'operation-new',
      kind: 'topic_title',
      lane: 'lane-1',
      laneGeneration: 1,
      revision: 0,
      status: 'pending',
      userId: 'user-1',
    });

    await new ConversationGenerationService(db as any, 'user-1').enqueueInTransaction(db as any, {
      config: { model: 'model-1', provider: 'provider-1' },
      debugSpanId: 'gd_0123456789abcdef',
      idempotencyKey: 'request-key-123',
      kind: 'topic_title' as const,
      sessionId: 'session-1',
      topicId: 'topic-1',
    });

    const persistedCall = findDebugCall(consoleLogSpy, 'enqueue_persisted');
    expect(persistedCall).toBeDefined();
    const record = JSON.parse(persistedCall![1] as string);
    expect(record).toMatchObject({
      idempotentReplay: false,
      jobAdded: true,
      kind: 'topic_title',
      side: 'server',
      spanId: 'gd_0123456789abcdef',
    });
    expect(record.laneHash).toMatch(/^[\da-f]{16}$/);
    expect(record.idempotencyKeyHash).toMatch(/^[\da-f]{16}$/);
    expect(modelMocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({ debugSpanId: 'gd_0123456789abcdef' }),
      }),
    );
  });

  it('logs fetch_on_client for an image credential deferral', async () => {
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    toolMocks.findUnsupportedConversationTool.mockResolvedValue({
      deferReason: 'fetch_on_client',
      identifier: 'lobe-image-designer',
      reason: 'Image generation credentials are only available in the browser.',
    });

    await expect(
      new ConversationGenerationService({} as any, 'user-1').enqueue({
        config: { model: 'model-1', provider: 'provider-1' },
        debugSpanId: 'gd_0123456789abcdef',
        kind: 'chat',
        sessionId: 'session-1',
      }),
    ).resolves.toEqual({
      deferred: true,
      reason: 'fetch_on_client',
      toolName: 'lobe-image-designer',
    });

    const rejectedCall = findDebugCall(consoleLogSpy, 'enqueue_rejected');
    expect(rejectedCall).toBeDefined();
    expect(JSON.parse(rejectedCall![1] as string)).toMatchObject({
      reason: 'fetch_on_client',
      spanId: 'gd_0123456789abcdef',
      toolName: 'lobe-image-designer',
    });
  });

  it('emits sweep_reenqueued with jobAdded false when the job cannot be added at all', async () => {
    // The reachable jobAdded:false path: the SQL add_job fails and the
    // worker-utils fallback also fails (no DATABASE_URL for makeWorkerUtils).
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('DATABASE_URL', '');
    modelMocks.listPendingWithoutJob.mockResolvedValue([
      {
        createdAt: new Date(Date.now() - 60_000),
        id: 'operation-orphan',
        kind: 'chat',
        status: 'pending',
        userId: 'user-1',
      },
    ]);
    const db = { execute: vi.fn().mockRejectedValue(new Error('add_job failed')) };

    await sweepPendingConversationGenerationJobs(db as any);

    const sweepCall = findDebugCall(consoleLogSpy, 'sweep_reenqueued');
    expect(sweepCall).toBeDefined();
    const record = JSON.parse(sweepCall![1] as string);
    expect(record).toMatchObject({
      jobAdded: false,
      kind: 'chat',
      reason: 'pending_without_job',
      status: 'pending',
    });
    expect(record.ageMs).toBeGreaterThanOrEqual(60_000);
    expect(record.operationHash).toMatch(/^[\da-f]{16}$/);
    expect(record.operationHash).not.toContain('operation-orphan');
    // Without a job id the operation must not be marked as having one.
    expect(modelMocks.update).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();
  });

  it('emits no generation debug records when the switch is off', async () => {
    vi.stubEnv('CHATHUB_GENERATION_DEBUG', '0');
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    modelMocks.listPendingWithoutJob.mockResolvedValue([
      { id: 'operation-pending', kind: 'chat', status: 'pending', userId: 'user-1' },
    ]);
    const db = { execute: vi.fn().mockResolvedValue([{ workerJobId: '44' }]) };

    await sweepPendingConversationGenerationJobs(db as any);

    expect(
      consoleLogSpy.mock.calls.some(([prefix]) =>
        String(prefix).startsWith('[chathub-generation-debug:'),
      ),
    ).toBe(false);
  });
});

describe('ConversationGenerationService.enqueue deferral', () => {
  const input = {
    config: { model: 'gpt-4o', provider: 'openai' },
    kind: 'chat' as const,
    sessionId: 's1',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    toolMocks.findUnsupportedConversationTool.mockResolvedValue(undefined);
    vi.mocked(resolveConversationRuntimePayload).mockResolvedValue({} as any);
  });

  it('returns a structured unsupported_tool deferral instead of throwing', async () => {
    toolMocks.findUnsupportedConversationTool.mockResolvedValue({
      identifier: 'lobe-image-designer',
      reason: 'browser runtime required',
    });

    await expect(
      new ConversationGenerationService({} as any, 'user-1').enqueue(input),
    ).resolves.toEqual({
      deferred: true,
      reason: 'unsupported_tool',
      toolName: 'lobe-image-designer',
    });
  });

  it('returns a structured fetch_on_client deferral instead of throwing', async () => {
    vi.mocked(resolveConversationRuntimePayload).mockRejectedValue(
      new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'No server-reachable credentials were found for provider "openai".',
      }),
    );

    await expect(
      new ConversationGenerationService({} as any, 'user-1').enqueue(input),
    ).resolves.toEqual({
      deferred: true,
      reason: 'fetch_on_client',
    });
  });
});

describe('ConversationGenerationService.listActive', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    modelMocks.latestPlanningPhaseEnteredAt.mockResolvedValue(new Map());
  });

  it('returns the persisted planning clock instead of heartbeat updatedAt', async () => {
    modelMocks.listActiveByUser.mockResolvedValue([
      {
        config: { planningPhaseEnteredAt: '2026-09-18T08:00:00.000Z' },
        id: 'cgo_config',
        phase: 'planning',
        updatedAt: '2026-09-18T08:01:00.000Z',
      },
      {
        config: {},
        id: 'cgo_event',
        phase: 'planning',
        updatedAt: '2026-09-18T08:01:00.000Z',
      },
    ]);
    modelMocks.latestPlanningPhaseEnteredAt.mockResolvedValue(
      new Map([['cgo_event', '2026-09-18T07:59:00.000Z']]),
    );

    await expect(
      new ConversationGenerationService({} as any, 'user-1').listActive(),
    ).resolves.toEqual([
      expect.objectContaining({
        id: 'cgo_config',
        phaseEnteredAt: '2026-09-18T08:00:00.000Z',
      }),
      expect.objectContaining({
        id: 'cgo_event',
        phaseEnteredAt: '2026-09-18T07:59:00.000Z',
      }),
    ]);
    expect(modelMocks.latestPlanningPhaseEnteredAt).toHaveBeenCalledWith(['cgo_event']);
  });
});
