import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uuid,
} from 'drizzle-orm/pg-core';

import { timestamptz } from './_helpers';
import { agents } from './agent';
import { files } from './file';
import { chunks } from './rag';
import { users } from './user';

export const knowledgePages = pgTable(
  'knowledge_pages',
  {
    agentId: text('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    deleted: boolean('deleted').notNull().default(false),
    fingerprint: text('fingerprint'),
    id: text('id').primaryKey(),
    indexStatus: text('index_status').notNull().default('pending'),
    markdown: text('markdown').notNull().default(''),
    parentId: text('parent_id').references((): AnyPgColumn => knowledgePages.id, {
      onDelete: 'set null',
    }),
    revision: integer('revision').notNull().default(1),
    title: text('title').notNull(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [index('knowledge_pages_owner').on(t.userId, t.agentId, t.deleted)],
);

const pageId = () =>
  text('page_id')
    .notNull()
    .references(() => knowledgePages.id, { onDelete: 'cascade' });
export const knowledgeRevisions = pgTable(
  'knowledge_revisions',
  {
    markdown: text('markdown').notNull(),
    pageId: pageId(),
    revision: integer('revision').notNull(),
    savedAt: timestamptz('saved_at').notNull().defaultNow(),
    title: text('title').notNull(),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.revision] })],
);

export const knowledgePageFiles = pgTable(
  'knowledge_page_files',
  {
    fileId: text('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'restrict' }),
    pageId: pageId(),
  },
  (t) => [
    primaryKey({ columns: [t.pageId, t.fileId] }),
    index('knowledge_page_file_id').on(t.fileId),
  ],
);

export const knowledgePageLinks = pgTable(
  'knowledge_page_links',
  {
    pageId: pageId(),
    targetId: text('target_id')
      .notNull()
      .references(() => knowledgePages.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.targetId] })],
);

export const knowledgePageChunks = pgTable(
  'knowledge_page_chunks',
  {
    chunkId: uuid('chunk_id')
      .primaryKey()
      .references(() => chunks.id, { onDelete: 'cascade' }),
    pageId: pageId(),
    revision: integer('revision').notNull(),
  },
  (t) => [index('knowledge_page_chunks_page').on(t.pageId)],
);
