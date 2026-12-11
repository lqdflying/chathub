// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AsyncTaskError,
  AsyncTaskErrorType,
  AsyncTaskStatus,
  AsyncTaskType,
} from '@/types/asyncTask';

import { asyncTasks, users } from '../../schemas';
import { LobeChatDatabase } from '../../type';
import { ASYNC_TASK_TIMEOUT, AsyncTaskModel } from '../asyncTask';
import { getTestDB } from './_util';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'async-task-model-test-user-id';
const asyncTaskModel = new AsyncTaskModel(serverDB, userId);

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }]);
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
});

describe('AsyncTaskModel', () => {
  describe('create', () => {
    it('should create a new async task', async () => {
      const params = {
        type: AsyncTaskType.Chunking,
        status: AsyncTaskStatus.Processing,
      };

      const taskId = await asyncTaskModel.create(params);

      const task = await serverDB.query.asyncTasks.findFirst({
        where: eq(asyncTasks.id, taskId),
      });
      expect(task).toMatchObject({ ...params, userId });
    });
  });

  describe('delete', () => {
    it('should delete an async task by id', async () => {
      const { id } = await serverDB
        .insert(asyncTasks)
        .values({
          type: AsyncTaskType.Chunking,
          status: AsyncTaskStatus.Processing,
          userId,
        })
        .returning()
        .then((res) => res[0]);

      await asyncTaskModel.delete(id);

      const task = await serverDB.query.asyncTasks.findFirst({
        where: eq(asyncTasks.id, id),
      });
      expect(task).toBeUndefined();
    });
  });

  describe('findById', () => {
    it('should find an async task by id', async () => {
      const { id } = await serverDB
        .insert(asyncTasks)
        .values({
          type: AsyncTaskType.Chunking,
          status: AsyncTaskStatus.Processing,
          userId,
        })
        .returning()
        .then((res) => res[0]);

      const task = await asyncTaskModel.findById(id);
      expect(task).toBeDefined();
      expect(task?.id).toBe(id);
    });
  });

  describe('update', () => {
    it('should update an async task', async () => {
      const { id } = await serverDB
        .insert(asyncTasks)
        .values({
          type: AsyncTaskType.Chunking,
          status: AsyncTaskStatus.Processing,
          userId,
        })
        .returning()
        .then((res) => res[0]);

      await asyncTaskModel.update(id, { status: AsyncTaskStatus.Success });

      const updatedTask = await serverDB.query.asyncTasks.findFirst({
        where: eq(asyncTasks.id, id),
      });
      expect(updatedTask?.status).toBe(AsyncTaskStatus.Success);
    });
  });

  describe('claimPendingTask', () => {
    it('should atomically claim a pending task for processing', async () => {
      const { id } = await serverDB
        .insert(asyncTasks)
        .values({
          type: AsyncTaskType.ImageGeneration,
          status: AsyncTaskStatus.Pending,
          userId,
        })
        .returning()
        .then((res) => res[0]);

      const claimed = await asyncTaskModel.claimPendingTask(id);

      const updatedTask = await serverDB.query.asyncTasks.findFirst({
        where: eq(asyncTasks.id, id),
      });
      expect(claimed).toBe(true);
      expect(updatedTask?.status).toBe(AsyncTaskStatus.Processing);
    });

    it.each([AsyncTaskStatus.Processing, AsyncTaskStatus.Error, AsyncTaskStatus.Success])(
      'should not claim a task with status %s',
      async (status) => {
        const { id } = await serverDB
          .insert(asyncTasks)
          .values({
            type: AsyncTaskType.ImageGeneration,
            status,
            userId,
          })
          .returning()
          .then((res) => res[0]);

        const claimed = await asyncTaskModel.claimPendingTask(id);

        const unchangedTask = await serverDB.query.asyncTasks.findFirst({
          where: eq(asyncTasks.id, id),
        });
        expect(claimed).toBe(false);
        expect(unchangedTask?.status).toBe(status);
      },
    );

    it('should not claim a pending task owned by another user', async () => {
      const otherUserId = 'other-async-task-model-test-user-id';
      await serverDB.insert(users).values([{ id: otherUserId }]);
      const { id } = await serverDB
        .insert(asyncTasks)
        .values({
          type: AsyncTaskType.ImageGeneration,
          status: AsyncTaskStatus.Pending,
          userId: otherUserId,
        })
        .returning()
        .then((res) => res[0]);

      const claimed = await asyncTaskModel.claimPendingTask(id);

      const unchangedTask = await serverDB.query.asyncTasks.findFirst({
        where: eq(asyncTasks.id, id),
      });
      expect(claimed).toBe(false);
      expect(unchangedTask?.status).toBe(AsyncTaskStatus.Pending);
    });
  });

  describe('updatePendingToError', () => {
    it('should update a pending task to error', async () => {
      const { id } = await serverDB
        .insert(asyncTasks)
        .values({
          type: AsyncTaskType.ImageGeneration,
          status: AsyncTaskStatus.Pending,
          userId,
        })
        .returning()
        .then((res) => res[0]);

      const updated = await asyncTaskModel.updatePendingToError(id, {
        error: new AsyncTaskError(AsyncTaskErrorType.TaskTriggerError, 'trigger failed'),
        status: AsyncTaskStatus.Error,
      });

      const updatedTask = await serverDB.query.asyncTasks.findFirst({
        where: eq(asyncTasks.id, id),
      });
      expect(updated).toBe(true);
      expect(updatedTask?.status).toBe(AsyncTaskStatus.Error);
      expect(updatedTask?.error).toBeDefined();
    });

    it('should not overwrite a processing task', async () => {
      const { id } = await serverDB
        .insert(asyncTasks)
        .values({
          type: AsyncTaskType.ImageGeneration,
          status: AsyncTaskStatus.Processing,
          userId,
        })
        .returning()
        .then((res) => res[0]);

      const updated = await asyncTaskModel.updatePendingToError(id, {
        error: new AsyncTaskError(AsyncTaskErrorType.TaskTriggerError, 'trigger failed'),
        status: AsyncTaskStatus.Error,
      });

      const updatedTask = await serverDB.query.asyncTasks.findFirst({
        where: eq(asyncTasks.id, id),
      });
      expect(updated).toBe(false);
      expect(updatedTask?.status).toBe(AsyncTaskStatus.Processing);
      expect(updatedTask?.error).toBeNull();
    });
  });

  describe('chat image task lifecycle', () => {
    const insertTask = async (
      status: AsyncTaskStatus = AsyncTaskStatus.Pending,
      metadata?: Record<string, unknown>,
    ) =>
      serverDB
        .insert(asyncTasks)
        .values({
          metadata,
          status,
          type: AsyncTaskType.ImageGeneration,
          userId,
        })
        .returning()
        .then((rows) => rows[0]);

    it('persists metadata supplied at creation', async () => {
      const id = await asyncTaskModel.create({
        id: crypto.randomUUID(),
        metadata: { chatImage: { stage: 'claimed' } },
        status: AsyncTaskStatus.Pending,
        type: AsyncTaskType.ImageGeneration,
      });

      expect(await asyncTaskModel.findById(id)).toMatchObject({
        metadata: { chatImage: { stage: 'claimed' } },
      });
    });

    it('claims a pending task once and stores the claim token and timing', async () => {
      const task = await insertTask();

      const claimed = await asyncTaskModel.claimPendingTaskWithToken(task.id, 'claim-1');
      const reclaimed = await asyncTaskModel.claimPendingTaskWithToken(task.id, 'claim-2');

      expect(claimed).toMatchObject({
        metadata: {
          chatImage: {
            claimToken: 'claim-1',
            heartbeatAt: expect.any(String),
            stage: 'claimed',
            startedAt: expect.any(String),
          },
        },
        status: AsyncTaskStatus.Processing,
      });
      expect(reclaimed).toBeUndefined();
    });

    it('touches only a processing task owned by the current claim token', async () => {
      const task = await insertTask();
      await asyncTaskModel.claimPendingTaskWithToken(task.id, 'claim-1');

      expect(await asyncTaskModel.touchChatImageTask(task.id, 'stale-claim')).toBe(false);
      expect(await asyncTaskModel.touchChatImageTask(task.id, 'claim-1')).toBe(true);
      expect(await asyncTaskModel.findById(task.id)).toMatchObject({
        metadata: { chatImage: { claimToken: 'claim-1', heartbeatAt: expect.any(String) } },
      });
    });

    it('transitions stages only from the expected stage with the current token', async () => {
      const task = await insertTask();
      await asyncTaskModel.claimPendingTaskWithToken(task.id, 'claim-1');

      expect(
        await asyncTaskModel.transitionChatImageTaskStage(
          task.id,
          'stale-claim',
          'claimed',
          'provider_started',
        ),
      ).toBe(false);
      expect(
        await asyncTaskModel.transitionChatImageTaskStage(
          task.id,
          'claim-1',
          'uploading',
          'persisting',
        ),
      ).toBe(false);
      expect(
        await asyncTaskModel.transitionChatImageTaskStage(
          task.id,
          'claim-1',
          'claimed',
          'provider_started',
        ),
      ).toBe(true);
      expect(await asyncTaskModel.findById(task.id)).toMatchObject({
        metadata: {
          chatImage: {
            claimToken: 'claim-1',
            providerStartedAt: expect.any(String),
            stage: 'provider_started',
          },
        },
      });
    });

    it('allows post-provider persistence stages after cancellation is requested', async () => {
      const task = await insertTask();
      await asyncTaskModel.claimPendingTaskWithToken(task.id, 'claim-1');
      await asyncTaskModel.transitionChatImageTaskStage(
        task.id,
        'claim-1',
        'claimed',
        'provider_started',
      );
      await asyncTaskModel.requestChatImageCancellation(task.id);

      expect(
        await asyncTaskModel.transitionChatImageTaskStage(
          task.id,
          'claim-1',
          'provider_started',
          'transforming',
        ),
      ).toBe(true);
    });

    it('records cancellation without overwriting a terminal task', async () => {
      const task = await insertTask();

      expect(await asyncTaskModel.requestChatImageCancellation(task.id)).toBe(true);
      expect(await asyncTaskModel.findById(task.id)).toMatchObject({
        metadata: { chatImage: { cancelRequestedAt: expect.any(String) } },
      });

      await asyncTaskModel.update(task.id, { status: AsyncTaskStatus.Success });
      expect(await asyncTaskModel.requestChatImageCancellation(task.id)).toBe(false);
    });

    it('reclaims stale claimed work but never provider-started work', async () => {
      const staleTask = await insertTask(AsyncTaskStatus.Processing, {
        chatImage: { claimToken: 'old-claim', stage: 'claimed' },
      });
      await serverDB
        .update(asyncTasks)
        .set({ updatedAt: new Date(Date.now() - 60_000) })
        .where(eq(asyncTasks.id, staleTask.id));

      const reclaimed = await asyncTaskModel.reclaimStaleChatImageTask(
        staleTask.id,
        'new-claim',
        new Date(),
      );
      expect(reclaimed).toMatchObject({
        metadata: { chatImage: { claimToken: 'new-claim', stage: 'claimed' } },
      });

      const providerTask = await insertTask(AsyncTaskStatus.Processing, {
        chatImage: { claimToken: 'old-claim', stage: 'provider_started' },
      });
      await serverDB
        .update(asyncTasks)
        .set({ updatedAt: new Date(Date.now() - 60_000) })
        .where(eq(asyncTasks.id, providerTask.id));
      expect(
        await asyncTaskModel.reclaimStaleChatImageTask(providerTask.id, 'new-claim', new Date()),
      ).toBeUndefined();
    });

    it('does not reclaim fresh or cancellation-requested work', async () => {
      const freshTask = await insertTask(AsyncTaskStatus.Processing, {
        chatImage: { stage: 'claimed' },
      });
      expect(
        await asyncTaskModel.reclaimStaleChatImageTask(freshTask.id, 'new-claim', new Date()),
      ).toBeUndefined();

      const cancelledTask = await insertTask(AsyncTaskStatus.Processing, {
        chatImage: { cancelRequestedAt: new Date().toISOString(), stage: 'claimed' },
      });
      await serverDB
        .update(asyncTasks)
        .set({ updatedAt: new Date(Date.now() - 60_000) })
        .where(eq(asyncTasks.id, cancelledTask.id));
      expect(
        await asyncTaskModel.reclaimStaleChatImageTask(cancelledTask.id, 'new-claim', new Date()),
      ).toBeUndefined();
    });

    it('terminalizes only with the active claim token', async () => {
      const task = await insertTask();
      await asyncTaskModel.claimPendingTaskWithToken(task.id, 'claim-1');

      expect(
        await asyncTaskModel.updateChatImageTaskTerminal(task.id, 'stale-claim', {
          status: AsyncTaskStatus.Success,
        }),
      ).toBe(false);
      expect(
        await asyncTaskModel.updateChatImageTaskTerminal(task.id, 'claim-1', {
          status: AsyncTaskStatus.Success,
        }),
      ).toBe(true);
      expect(await asyncTaskModel.findById(task.id)).toMatchObject({
        metadata: { chatImage: { claimToken: 'claim-1', terminalAt: expect.any(String) } },
        status: AsyncTaskStatus.Success,
      });
    });
  });

  describe('findByIds', () => {
    it('should find async tasks by ids and type', async () => {
      const tasks = await serverDB
        .insert(asyncTasks)
        .values([
          { type: AsyncTaskType.Chunking, status: AsyncTaskStatus.Processing, userId },
          { type: AsyncTaskType.Chunking, status: AsyncTaskStatus.Success, userId },
          { type: AsyncTaskType.Embedding, status: AsyncTaskStatus.Processing, userId },
        ])
        .returning();

      const chunkTasks = await asyncTaskModel.findByIds(
        tasks.map((t) => t.id),
        AsyncTaskType.Chunking,
      );

      expect(chunkTasks).toHaveLength(2);
      expect(chunkTasks.every((t) => t.type === AsyncTaskType.Chunking)).toBe(true);
    });
  });

  describe('checkTimeoutTasks', () => {
    it('should mark tasks as error if they timeout', async () => {
      // Create a task with old timestamp (beyond timeout)
      const timeoutDate = new Date(Date.now() - ASYNC_TASK_TIMEOUT - 1000);

      const { id } = await serverDB
        .insert(asyncTasks)
        .values({
          type: AsyncTaskType.Chunking,
          status: AsyncTaskStatus.Processing,
          userId,
          createdAt: timeoutDate,
        })
        .returning()
        .then((res) => res[0]);

      await asyncTaskModel.checkTimeoutTasks([id]);

      const updatedTask = await serverDB.query.asyncTasks.findFirst({
        where: eq(asyncTasks.id, id),
      });
      expect(updatedTask?.status).toBe(AsyncTaskStatus.Error);
      expect(updatedTask?.error).toBeDefined();
    });

    it('should not mark tasks as error if they are not timed out', async () => {
      // Create a task with recent timestamp (within timeout)
      const recentDate = new Date();

      const { id } = await serverDB
        .insert(asyncTasks)
        .values({
          type: AsyncTaskType.Chunking,
          status: AsyncTaskStatus.Processing,
          userId,
          createdAt: recentDate,
        })
        .returning()
        .then((res) => res[0]);

      await asyncTaskModel.checkTimeoutTasks([id]);

      const updatedTask = await serverDB.query.asyncTasks.findFirst({
        where: eq(asyncTasks.id, id),
      });
      expect(updatedTask?.status).toBe(AsyncTaskStatus.Processing);
      expect(updatedTask?.error).toBeNull();
    });
  });
});
