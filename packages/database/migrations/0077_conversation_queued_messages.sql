CREATE TABLE IF NOT EXISTS "conversation_queued_messages" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "lane" text NOT NULL,
  "anchor_message_id" text NOT NULL REFERENCES "messages"("id") ON DELETE CASCADE,
  "position" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
  "content" text NOT NULL,
  "file_ids" jsonb NOT NULL,
  "config" jsonb NOT NULL,
  "editing" boolean DEFAULT false NOT NULL,
  "revision" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_queue_lane_idx" ON "conversation_queued_messages" ("user_id", "lane", "position");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_queue_anchor_idx" ON "conversation_queued_messages" ("anchor_message_id");
