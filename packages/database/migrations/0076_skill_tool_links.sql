ALTER TABLE "user_installed_skills" ADD COLUMN IF NOT EXISTS "linked_tool_ids" jsonb NOT NULL DEFAULT '[]'::jsonb;
