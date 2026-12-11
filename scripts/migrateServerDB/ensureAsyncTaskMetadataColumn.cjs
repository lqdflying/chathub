const ASYNC_TASK_METADATA_SQL =
  'ALTER TABLE "async_tasks" ADD COLUMN IF NOT EXISTS "metadata" jsonb';

/** @param {{ query: (sql: string) => Promise<unknown> }} client node-pg Pool or compatible */
const ensureAsyncTaskMetadataColumn = async (client) => {
  await client.query(ASYNC_TASK_METADATA_SQL);
};

module.exports = { ASYNC_TASK_METADATA_SQL, ensureAsyncTaskMetadataColumn };
