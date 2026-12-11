import {
  AsyncTaskError,
  AsyncTaskErrorType,
  AsyncTaskStatus,
  AsyncTaskType,
} from '@lobechat/types';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';

import {
  AsyncTaskSelectItem,
  ChatImageTaskMetadata,
  NewAsyncTaskItem,
  asyncTasks,
} from '../schemas';
import { LobeChatDatabase } from '../type';

// set timeout to about 5 minutes, and give 2s padding time
export const ASYNC_TASK_TIMEOUT = 298 * 1000;

export type ChatImageTaskStage = NonNullable<ChatImageTaskMetadata['stage']>;

const chatImageMetadata = (patch: Record<string, unknown>) => sql`
  coalesce(${asyncTasks.metadata}, '{}'::jsonb) || jsonb_build_object(
    'chatImage', coalesce(${asyncTasks.metadata}->'chatImage', '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb
  )
`;

const chatImageField = (field: string) => sql`${asyncTasks.metadata}->'chatImage'->>${field}`;

export class AsyncTaskModel {
  private userId: string;
  private db: LobeChatDatabase;

  constructor(db: LobeChatDatabase, userId: string) {
    this.userId = userId;
    this.db = db;
  }

  create = async (
    params: Pick<NewAsyncTaskItem, 'id' | 'type' | 'status' | 'metadata'>,
  ): Promise<string> => {
    // an explicit id makes creation idempotent (write-first client
    // correlation): re-submitting the same id is a no-op insert, and the
    // pending-claim step downstream dedups execution
    const data = await this.db
      .insert(asyncTasks)
      .values({ ...params, userId: this.userId })
      .onConflictDoNothing()
      .returning();

    return data[0]?.id ?? (params.id as string);
  };

  delete = async (id: string) => {
    return this.db
      .delete(asyncTasks)
      .where(and(eq(asyncTasks.id, id), eq(asyncTasks.userId, this.userId)));
  };

  findById = async (id: string) => {
    return this.db.query.asyncTasks.findFirst({
      where: and(eq(asyncTasks.id, id), eq(asyncTasks.userId, this.userId)),
    });
  };

  update(taskId: string, value: Partial<AsyncTaskSelectItem>) {
    return this.db
      .update(asyncTasks)
      .set({ ...value, updatedAt: new Date() })
      .where(and(eq(asyncTasks.id, taskId), eq(asyncTasks.userId, this.userId)));
  }

  claimPendingTask = async (taskId: string): Promise<boolean> => {
    const claimed = await this.db
      .update(asyncTasks)
      .set({ status: AsyncTaskStatus.Processing, updatedAt: new Date() })
      .where(
        and(
          eq(asyncTasks.id, taskId),
          eq(asyncTasks.userId, this.userId),
          eq(asyncTasks.status, AsyncTaskStatus.Pending),
        ),
      )
      .returning({ id: asyncTasks.id });

    return claimed.length > 0;
  };

  claimPendingTaskWithToken = async (
    taskId: string,
    claimToken: string,
  ): Promise<AsyncTaskSelectItem | undefined> => {
    const now = new Date().toISOString();
    const [task] = await this.db
      .update(asyncTasks)
      .set({
        metadata: chatImageMetadata({
          claimToken,
          heartbeatAt: now,
          stage: 'claimed',
          startedAt: now,
        }),
        status: AsyncTaskStatus.Processing,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(asyncTasks.id, taskId),
          eq(asyncTasks.userId, this.userId),
          eq(asyncTasks.status, AsyncTaskStatus.Pending),
          sql`${chatImageField('cancelRequestedAt')} is null`,
        ),
      )
      .returning();

    return task;
  };

  reclaimStaleChatImageTask = async (
    taskId: string,
    claimToken: string,
    staleBefore: Date,
  ): Promise<AsyncTaskSelectItem | undefined> => {
    const now = new Date().toISOString();
    const [task] = await this.db
      .update(asyncTasks)
      .set({
        metadata: chatImageMetadata({
          claimToken,
          heartbeatAt: now,
          stage: 'claimed',
          startedAt: now,
        }),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(asyncTasks.id, taskId),
          eq(asyncTasks.userId, this.userId),
          eq(asyncTasks.status, AsyncTaskStatus.Processing),
          eq(chatImageField('stage'), 'claimed'),
          lt(asyncTasks.updatedAt, staleBefore),
          sql`${chatImageField('cancelRequestedAt')} is null`,
        ),
      )
      .returning();

    return task;
  };

  touchChatImageTask = async (taskId: string, claimToken: string): Promise<boolean> => {
    const now = new Date().toISOString();
    const updated = await this.db
      .update(asyncTasks)
      .set({ metadata: chatImageMetadata({ heartbeatAt: now }), updatedAt: new Date() })
      .where(
        and(
          eq(asyncTasks.id, taskId),
          eq(asyncTasks.userId, this.userId),
          eq(asyncTasks.status, AsyncTaskStatus.Processing),
          eq(chatImageField('claimToken'), claimToken),
        ),
      )
      .returning({ id: asyncTasks.id });

    return updated.length > 0;
  };

  transitionChatImageTaskStage = async (
    taskId: string,
    claimToken: string,
    fromStage: ChatImageTaskStage,
    toStage: ChatImageTaskStage,
  ): Promise<boolean> => {
    const now = new Date().toISOString();
    const updated = await this.db
      .update(asyncTasks)
      .set({
        metadata: chatImageMetadata({
          heartbeatAt: now,
          stage: toStage,
          stageChangedAt: now,
          ...(toStage === 'provider_started' ? { providerStartedAt: now } : {}),
        }),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(asyncTasks.id, taskId),
          eq(asyncTasks.userId, this.userId),
          eq(asyncTasks.status, AsyncTaskStatus.Processing),
          eq(chatImageField('claimToken'), claimToken),
          eq(chatImageField('stage'), fromStage),
          ...(toStage === 'provider_started'
            ? [sql`${chatImageField('cancelRequestedAt')} is null`]
            : []),
        ),
      )
      .returning({ id: asyncTasks.id });

    return updated.length > 0;
  };

  requestChatImageCancellation = async (taskId: string): Promise<boolean> => {
    const updated = await this.db
      .update(asyncTasks)
      .set({
        metadata: chatImageMetadata({ cancelRequestedAt: new Date().toISOString() }),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(asyncTasks.id, taskId),
          eq(asyncTasks.userId, this.userId),
          inArray(asyncTasks.status, [AsyncTaskStatus.Pending, AsyncTaskStatus.Processing]),
        ),
      )
      .returning({ id: asyncTasks.id });

    return updated.length > 0;
  };

  updateChatImageTaskTerminal = async (
    taskId: string,
    claimToken: string,
    value: {
      error?: AsyncTaskSelectItem['error'];
      status: AsyncTaskStatus.Success | AsyncTaskStatus.Error;
    },
  ): Promise<boolean> => {
    const updated = await this.db
      .update(asyncTasks)
      .set({
        ...value,
        metadata: chatImageMetadata({ terminalAt: new Date().toISOString() }),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(asyncTasks.id, taskId),
          eq(asyncTasks.userId, this.userId),
          eq(asyncTasks.status, AsyncTaskStatus.Processing),
          eq(chatImageField('claimToken'), claimToken),
        ),
      )
      .returning({ id: asyncTasks.id });

    return updated.length > 0;
  };

  updatePendingToError = async (
    taskId: string,
    value: Pick<AsyncTaskSelectItem, 'error' | 'status'>,
  ): Promise<boolean> => {
    const updated = await this.db
      .update(asyncTasks)
      .set({ ...value, updatedAt: new Date() })
      .where(
        and(
          eq(asyncTasks.id, taskId),
          eq(asyncTasks.userId, this.userId),
          eq(asyncTasks.status, AsyncTaskStatus.Pending),
        ),
      )
      .returning({ id: asyncTasks.id });

    return updated.length > 0;
  };

  findByIds = async (taskIds: string[], type: AsyncTaskType): Promise<AsyncTaskSelectItem[]> => {
    let chunkTasks: AsyncTaskSelectItem[] = [];

    if (taskIds.length > 0) {
      await this.checkTimeoutTasks(taskIds);
      chunkTasks = await this.db.query.asyncTasks.findMany({
        where: and(
          inArray(asyncTasks.id, taskIds),
          eq(asyncTasks.type, type),
          eq(asyncTasks.userId, this.userId),
        ),
      });
    }

    return chunkTasks;
  };

  /**
   * make the task status to be `error` if the task is not finished in 20 seconds
   */
  checkTimeoutTasks = async (ids: string[]) => {
    const tasks = await this.db
      .select({ id: asyncTasks.id })
      .from(asyncTasks)
      .where(
        and(
          inArray(asyncTasks.id, ids),
          eq(asyncTasks.userId, this.userId),
          eq(asyncTasks.status, AsyncTaskStatus.Processing),
          lt(asyncTasks.createdAt, new Date(Date.now() - ASYNC_TASK_TIMEOUT)),
        ),
      );

    if (tasks.length > 0) {
      await this.db
        .update(asyncTasks)
        .set({
          error: new AsyncTaskError(
            AsyncTaskErrorType.Timeout,
            'task is timeout, please try again',
          ),
          status: AsyncTaskStatus.Error,
        })
        .where(
          and(
            inArray(
              asyncTasks.id,
              tasks.map((item) => item.id),
            ),
            eq(asyncTasks.userId, this.userId),
          ),
        );
    }
  };
}
