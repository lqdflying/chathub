/* eslint-disable sort-keys-fix/sort-keys-fix  */
import { integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';

import { timestamps } from './_helpers';
import { users } from './user';

export interface ChatImageTaskMetadata {
  cancelRequestedAt?: string;
  claimToken?: string;
  heartbeatAt?: string;
  providerStartedAt?: string;
  stage?: 'claimed' | 'provider_started' | 'transforming' | 'uploading' | 'persisting';
  stageChangedAt?: string;
  startedAt?: string;
  terminalAt?: string;
}

export interface AsyncTaskMetadata {
  chatImage?: ChatImageTaskMetadata;
}

export const asyncTasks = pgTable('async_tasks', {
  id: uuid('id').defaultRandom().primaryKey(),
  type: text('type'),

  status: text('status'),
  error: jsonb('error'),
  metadata: jsonb('metadata').$type<AsyncTaskMetadata>(),

  userId: text('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  duration: integer('duration'),

  ...timestamps,
});

export type NewAsyncTaskItem = typeof asyncTasks.$inferInsert;
export type AsyncTaskSelectItem = typeof asyncTasks.$inferSelect;
